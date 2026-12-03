import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire, Module } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
import { createElement, act } from 'react';

const root = path.resolve(import.meta.dirname, '..');
const loadBundle = createRequire(import.meta.url);
process.env.NODE_PATH = path.join(root, 'node_modules');
Module._initPaths();
const dom = new JSDOM('<div id="app"></div>', { url: 'http://localhost' });
Object.assign(globalThis, {
  window: dom.window,
  document: dom.window.document,
  HTMLElement: dom.window.HTMLElement,
  Element: dom.window.Element,
  Node: dom.window.Node,
  ShadowRoot: dom.window.ShadowRoot,
  IS_REACT_ACT_ENVIRONMENT: true,
});

const { createRoot } = await import('react-dom/client');
const fixture = globalThis.__senamPagiFixture = {};
const stubs = {
  'next/navigation': 'exports.useSearchParams = () => new URLSearchParams({ month: globalThis.__senamPagiFixture.month, year: "2026" });',
  '@/lib/AuthContext': 'exports.useAuth = () => ({ profile: { role: "super_admin" } });',
  '@/lib/payroll/client': `
    exports.authenticatedJson = async (url, options) => {
      const fixture = globalThis.__senamPagiFixture;
      if (options) fixture.writes.push(options);
      return fixture.view;
    };
  `,
};
let directory;
let Page;

before(async () => {
  directory = await mkdtemp(path.join(tmpdir(), 'senam-pagi-page-'));
  const bundle = path.join(directory, 'page.cjs');
  await build({
    entryPoints: [path.join(root, 'src/app/dashboard/payroll/uraian/senam-pagi/page.tsx')],
    bundle: true,
    packages: 'external',
    platform: 'node',
    format: 'cjs',
    outfile: bundle,
    tsconfig: path.join(root, 'tsconfig.json'),
    plugins: [{
      name: 'page-fixtures',
      setup(plugin) {
        plugin.onResolve({ filter: /^(next\/navigation|@\/lib\/(AuthContext|payroll\/client)|@\/components\/ui\/dialog)$/ },
          ({ path: name }) => ({ path: name, namespace: 'fixture' }));
        plugin.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path: name }) => ({
          loader: 'js',
          resolveDir: root,
          contents: stubs[name] ?? `
            const React = require('react');
            exports.Dialog = ({ children, open }) => open ? React.createElement('section', { role: 'dialog' }, children) : null;
            exports.DialogTitle = ({ children }) => React.createElement('h2', null, children);
            exports.DialogContent = exports.DialogHeader = exports.DialogFooter = ({ children }) => React.createElement('div', null, children);
          `,
        }));
      },
    }],
  });
  Page = loadBundle(bundle).default;
});

after(async () => {
  dom.window.close();
  if (directory) await rm(directory, { recursive: true, force: true });
});

const employee = (employeeId, employeeName) => ({ employeeId, employeeName, nipy: '', unit: '' });
const roster = ['Ani', 'Bayu'].map((name) => ({
  ...employee(name.toLowerCase(), name),
  standing: { recorded: true, misses: 0, sessionCount: 2 },
  window: { complete: true, sessions: 2, misses: 0, failed: false, met: true },
}));
const archivedAttendees = [employee('citra', 'Citra')];
const archive = {
  period: '2026-09',
  periodClosed: true,
  readOnlyReason: 'Data bulan ini diambil dari arsip kertas.',
  month: {
    source: 'paper',
    noSessions: false,
    revision: 1,
    sessions: [
      { date: '2026-09-06', presentEmployeeIds: ['ani', 'citra'] },
      { date: '2026-09-20', presentEmployeeIds: ['bayu'] },
    ],
  },
  roster,
  archivedAttendees,
};

async function withPage(view, check) {
  Object.assign(fixture, { month: view.period.slice(5), view, writes: [] });
  const app = createRoot(document.getElementById('app'));
  try {
    await act(async () => app.render(createElement(Page)));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
    await check();
  } finally {
    await act(async () => app.unmount());
  }
}

const findButton = (container, pattern) =>
  [...container.querySelectorAll('button')].find((button) => pattern.test(button.textContent));
const sessionButton = (date) => document.querySelector(`time[datetime="${date}"]`)?.closest('button');

test('an archived month lists dated sessions and opens the complete read-only roll call', async () => {
  await withPage(archive, async () => {
    assert.match(document.body.textContent, /Sesi Bulan Ini/);
    const datedSession = sessionButton('2026-09-06');
    assert.ok(datedSession, 'the imported September 6 session is visible');
    assert.match(datedSession.textContent, /2 dari 3 hadir/);
    assert.equal(findButton(document, /Tambah sesi/), undefined);

    await act(async () => datedSession.click());
    const dialog = document.querySelector('[role="dialog"]');
    const rows = [...dialog.querySelectorAll('[role="checkbox"]')].map((entry) =>
      [entry.textContent, entry.getAttribute('aria-checked'), entry.disabled]);
    assert.deepEqual(rows, [['Ani', 'true', true], ['Bayu', 'false', true], ['Citra', 'true', true]]);
    assert.equal(findButton(dialog, /Simpan|Hapus sesi/), undefined);

    await act(async () => findButton(dialog, /^Tutup$/).click());
    const secondSession = sessionButton('2026-09-20');
    assert.match(secondSession.textContent, /1 dari 2 hadir/);
    await act(async () => secondSession.click());
    assert.doesNotMatch(document.querySelector('[role="dialog"]').textContent, /Citra/);
    assert.deepEqual(fixture.writes, []);
  });
});

test('an archive with monthly totals only describes the missing session details', async () => {
  await withPage({ ...archive, month: { ...archive.month, sessions: [] } }, async () => {
    assert.match(document.body.textContent, /Rincian per sesi belum tersedia/);
    assert.equal(findButton(document, /Tambah sesi/), undefined);
  });
});

test('an open SAKU month still offers session editing', async () => {
  await withPage({
    ...archive,
    period: '2026-11',
    readOnlyReason: null,
    periodClosed: false,
    month: { ...archive.month, source: 'saku', sessions: [{ date: '2026-11-01', presentEmployeeIds: ['ani'] }] },
    archivedAttendees: [],
  }, async () => {
    assert.ok(findButton(document, /Tambah sesi/));
    const button = sessionButton('2026-11-01');
    assert.ok(button);
    await act(async () => button.click());
    const dialog = document.querySelector('[role="dialog"]');
    assert.ok(findButton(dialog, /Simpan/));
    assert.ok(findButton(dialog, /Hapus sesi/));
  });
});
