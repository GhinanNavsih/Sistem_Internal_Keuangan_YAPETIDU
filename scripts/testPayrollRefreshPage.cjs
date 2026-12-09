/* Actual refresh UI and dashboard handlers, with isolated persistence boundaries. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const childProcess = require('node:child_process');
const { test, before, after } = require('node:test');
const rootDir = path.resolve(__dirname, '..');
process.env.NODE_PATH = path.join(rootDir, 'node_modules');
require('node:module').Module._initPaths();
const { JSDOM } = require('jsdom');
const { build } = require('esbuild');
const dom = new JSDOM('<div id="app"></div>', { url: 'http://localhost' });
Object.assign(globalThis, { window: dom.window, document: dom.window.document,
  HTMLElement: dom.window.HTMLElement, Element: dom.window.Element, Node: dom.window.Node,
  ShadowRoot: dom.window.ShadowRoot, MutationObserver: dom.window.MutationObserver,
  getComputedStyle: dom.window.getComputedStyle.bind(dom.window), IS_REACT_ACT_ENVIRONMENT: true });
const React = require('react');
const { createRoot } = require('react-dom/client');
const { act } = React;
const T = globalThis.__payrollRefreshTest = {};
globalThis.alert = text => T.alerts.push(text);
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'payroll-refresh-test-'));
let PaySlipDialog, EmployeeBpjsEditor, BulkProbe, ClosePeriodProbe, app;
const fields = amount => [{ label: 'Gaji Pokok', amount }];
const clone = structuredClone;
function reset() { Object.assign(T, { writes: [], alerts: [], states: {}, changes: [], errors: {}, notification: null, closed: false, period: '2026_11', errorsUI: {}, gate: null }); }
const ui = `const React=require('react');const el=tag=>({children,variant,size,showCloseButton,asChild,finalFocus,render,...props})=>React.createElement(tag,props,children);
exports.Dialog=({open,children})=>open?React.createElement('section',{'data-dialog':true},children):null;
exports.DialogContent=el('div');exports.DialogHeader=el('header');exports.DialogTitle=el('h2');exports.DialogDescription=el('p');exports.DialogFooter=el('footer');
exports.Button=el('button');exports.Input=el('input');exports.Label=el('label');exports.Badge=el('span');`;
const sourceAtRevision = file => process.env.REFRESH_TEST_REVISION
  ? childProcess.execFileSync('git', ['show', `${process.env.REFRESH_TEST_REVISION}:${file}`], { cwd: rootDir, encoding: 'utf8' })
  : fs.readFileSync(path.join(rootDir, file), 'utf8');
const page = sourceAtRevision('src/app/dashboard/payroll/page.tsx');
const start = page.indexOf('  const handleToggleSelectEmployee =');
const end = page.indexOf('  const handleSlipRefresh =', start);
const dialogStart = page.indexOf('      {/* ─── Bulk Refresh Dialog');
const dialogEnd = page.indexOf('      {/* Bulk-operation failure report */}', dialogStart);
assert.ok(start > 0 && end > start);
before(async () => {
  await build({ stdin: { contents: sourceAtRevision('src/components/PaySlipDialog.tsx'), loader: 'tsx', resolveDir: rootDir },
    bundle: true, packages: 'external', platform: 'node', format: 'cjs', outfile: path.join(directory, 'dialog.cjs'),
    tsconfig: path.join(rootDir, 'tsconfig.json'), plugins: [{ name: 'boundaries', setup(b) {
      b.onResolve({ filter: /^@\/components\/ui\// }, args => ({ path: args.path, namespace: 'ui' }));
      b.onLoad({ filter: /.*/, namespace: 'ui' }, () => ({ contents: ui, loader: 'js', resolveDir: rootDir }));
      b.onResolve({ filter: /^@\/utils\/generatePaySlipPdf$/ }, args => ({ path: args.path, namespace: 'pdf' }));
      b.onLoad({ filter: /.*/, namespace: 'pdf' }, () => ({ contents: 'exports.generatePaySlipPdf=async()=>{};', loader: 'js' }));
    }}] });
  PaySlipDialog = require(path.join(directory, 'dialog.cjs')).default;
  await build({ stdin: { contents: sourceAtRevision('src/components/EmployeeBpjsEditor.tsx'), loader: 'tsx', resolveDir: rootDir },
    bundle: true, packages: 'external', platform: 'node', format: 'cjs', outfile: path.join(directory, 'benefits.cjs'),
    tsconfig: path.join(rootDir, 'tsconfig.json'), plugins: [{ name: 'benefits-fixture', setup(b) {
      b.onResolve({ filter: /^@\/components\/ui\// }, args => ({ path: args.path, namespace: 'ui' }));
      b.onLoad({ filter: /.*/, namespace: 'ui' }, () => ({ contents: ui, loader: 'js', resolveDir: rootDir }));
      b.onResolve({ filter: /^@\/lib\/payroll\/client$/ }, args => ({ path: args.path, namespace: 'client' }));
      b.onLoad({ filter: /.*/, namespace: 'client' }, () => ({
        contents: 'exports.authenticatedJson=(...args)=>globalThis.__payrollRefreshTest.bpjsRequest(...args);', loader: 'js',
      }));
    }}] });
  EmployeeBpjsEditor = require(path.join(directory, 'benefits.cjs')).default;
  await build({ stdin: { contents: `import React,{useState,useRef} from 'react';
    import {normalizeTaxFields} from '@/lib/payroll/payrollTax';
    import {applySlipRefresh,refreshFieldKey} from '@/lib/payroll/slipRefresh';
    import {Dialog,DialogContent,DialogHeader,DialogTitle,DialogDescription,DialogFooter} from '@/components/ui/dialog';
    import {Button} from '@/components/ui/button';
    import {RefreshCw,Loader2,CheckCheck} from 'lucide-react';
    const T=globalThis.__payrollRefreshTest;
    const formatIDR=value=>new Intl.NumberFormat('id-ID',{style:'currency',currency:'IDR',maximumFractionDigits:0}).format(value);
    const createFinancialRequestId=()=> 'refresh-fixture-request';
    const authenticatedJson=async(url,options)=>{const body=JSON.parse(options.body);T.writes.push(body);if(T.gate)await T.gate;if(T.errors[body.employeeId])throw new Error(T.errors[body.employeeId]);return {earnings:body.earnings,deductions:body.deductions,taxes:[],taxApplied:false,revision:2};};
    export default function BulkProbe(){
      const attendancePeriodStatus=T.closed?'closed':'open',targetDate=new Date(2026,10,1);
      const bulkRefreshInFlight=useRef(false),bulkRefreshPeriod=useRef(T.period||'2026_11');
      const refreshRequestId=()=>createFinancialRequestId();
      const [bulkRefreshErrors,setBulkRefreshErrors]=useState({});T.errorsUI=bulkRefreshErrors;
      const [slipStates,setSlipStates]=useState(T.states);
      const [bulkChanges,setBulkChanges]=useState(T.changes);
      const [selectedBulkRefreshEmployeeIds,setSelectedBulkRefreshEmployeeIds]=useState(new Set(T.changes.map(c=>c.employeeId)));
      const [selectedBulkRefreshFields,setSelectedBulkRefreshFields]=useState(Object.fromEntries(T.changes.map(c=>[c.employeeId,new Set(c.diffs.map(refreshFieldKey))])));
      const [refreshingBulk,setRefreshingBulk]=useState(false);
      const [bulkRefreshDialogOpen,setBulkRefreshDialogOpen]=useState(true);
      const setNotification=(value)=>{T.notification=typeof value==='function'?value(T.notification):value;};
      ${page.slice(start,end)}
      T.handlers={handleApplyBulkRefresh,handleToggleSelectField,handleToggleSelectEmployee,handleToggleSelectAll};T.localStates=slipStates;T.dialogOpen=bulkRefreshDialogOpen;T.selected=selectedBulkRefreshEmployeeIds;T.selectedFields=selectedBulkRefreshFields;
      return <>${page.slice(dialogStart, dialogEnd)}</>;
    }`, loader: 'tsx', resolveDir: rootDir }, bundle: true, packages: 'external', platform: 'node', format: 'cjs',
    outfile: path.join(directory, 'bulk.cjs'), tsconfig: path.join(rootDir, 'tsconfig.json'), plugins:[{name:'ui',setup(b){
      b.onResolve({filter:/^@\/components\/ui\//},args=>({path:args.path,namespace:'ui'}));
      b.onLoad({filter:/.*/,namespace:'ui'},()=>({contents:ui,loader:'js',resolveDir:rootDir}));
    }}] });
  BulkProbe = require(path.join(directory, 'bulk.cjs')).default;

  const take = (from, to) => {
    const first = page.indexOf(from);
    const last = page.indexOf(to, first);
    assert.ok(first >= 0 && last > first);
    return page.slice(first, last);
  };
  await build({ stdin: { contents: `import React,{useEffect,useRef,useState} from 'react';
    import {normalizeTaxFields} from '@/lib/payroll/payrollTax';
    import {Dialog,DialogContent,DialogHeader,DialogTitle,DialogDescription,DialogFooter} from '@/components/ui/dialog';
    import {Button} from '@/components/ui/button';
    import {AlertCircle,AlertTriangle,CalendarDays,CheckCheck,CheckCircle2,Loader2} from 'lucide-react';
    import {PayrollCloseJobProvider,usePayrollCloseJob} from '@/lib/PayrollCloseJobContext';
    import PayrollCloseGlobalUI from '@/components/PayrollCloseGlobalUI';
    const T = globalThis.__payrollRefreshTest;
    class ApiError extends Error { constructor(message, status, details) { super(message); this.status=status; this.details=details; } }
    const doc=()=>({}), db={}, invalidatePayrollPeriod=()=>{}, createFinancialRequestId=()=> 'close-fixture-request';
    const getDocFromServer=async()=>({data:()=>({attendanceStatus:T.dbPeriodStatus})});
    const loadSavedPayrollSlips=async()=>structuredClone(T.savedDrafts);
    const buildPayrollTargetDraftData=()=>({earnings:[{label:'Gaji Pokok',amount:2000000}],deductions:[]});
    const fetchPekaryaPreviews=async()=>T.previews;
    const replaceClientKoperasiDeduction=(deductions)=>deductions;
    const authenticatedJson=async(url,options)=>{
      const body=JSON.parse(options.body);
      T.writes.push(body);
      const concurrent=T.concurrentDrafts[body.employeeId];
      if (concurrent) T.savedDrafts[body.employeeId]=concurrent;
      if (T.savedDrafts[body.employeeId]) throw new ApiError('Draft already saved',409);
      const draft={status:'draft',revision:1,earnings:body.earnings,deductions:body.deductions};
      T.savedDrafts[body.employeeId]=draft;
      return draft;
    };
    const authenticatedProgressJson=async(url,options,onProgress)=>{
      T.periodWrites.push(JSON.parse(options.body));
      onProgress({completed:0,total:1,label:'Validasi draf'});
      if (T.closeGate) await T.closeGate;
      if (T.serverIssues) throw new ApiError('Validasi gagal.',409,T.serverIssues);
      T.dbPeriodStatus='closed';
      if (T.loseCloseResponse) throw new TypeError('Connection lost after commit');
      return {};
    };
    // The app-wide close provider calls the server through this fake.
    T.authenticatedProgressJson=authenticatedProgressJson;
    ${take('async function runWithConcurrency', 'function readPayrollSlipState')}
    function ClosePeriodPage(){
      const [attendancePeriodStatus,setAttendancePeriodStatus]=useState(T.dbPeriodStatus);
      const [closePeriodConfirmation,setClosePeriodConfirmation]=useState(null);
      const {job:closeJob,isPayrollCloseRunning,startPayrollCloseJob}=usePayrollCloseJob();
      const [slips,setSlipStates]=useState({});
      const [bulkLockConfirmation,setBulkLockConfirmation]=useState(null);
      const bulkLockInFlight=useRef(false);
      const [,setConfirmingBulk]=useState(false);
      const setBulkPayrollProgress=()=>{},setNotification=()=>{},showPayrollWarnings=()=>{},showPayrollFailures=()=>{};
      const isPayrollLockRunning=false,slipStates=T.savedDrafts;
      const missingPayrollDraftCount=T.targets.filter(target=>!slipStates[target.id]).length;
      const pendingPayrollLockCount=T.targets.filter(target=>!slipStates[target.id] || slipStates[target.id].status==='draft').length;
      const startPayrollLockJob=job=>{T.lockJobs.push(job);return true;};
      const getPayrollPeriod=()=> 'November 2026';
      const defaultPeriodResolvedRef=useRef(false);
      const allPayrollTargets=T.targets,effectivePekaryaPreviews=T.previews;
      const currentPekaryaPreviewPeriod='2026-11',targetDate=new Date(2026,10,1),loading=false,payrollPeriodDataReady=true;
      ${take('  const handleClosePeriod =', '  const handleOpenCalendarEditor =')}
      ${take('  const prepareMissingPayrollDrafts =', '  const showPayrollFailures =')}
      ${take('  const checkBulkLockReady =', '  // ─── Stats')}
      T.closeHandler=handleClosePeriod;T.localStates=slips;
      return <><button onClick={()=>setClosePeriodConfirmation(currentPekaryaPreviewPeriod)}>Tutup Permanen</button>
        <button disabled={attendancePeriodStatus!=='closed'} onClick={handleBulkVerifyAndLock}>Verifikasi &amp; Kunci Semua</button>
        ${take('      {/* ─── Permanent period close confirmation', '      {/* ─── Bulk Email Confirmation Dialog')}
      </>;
    }
    // The real app-wide provider and dialog, so leaving the page is testable.
    export default function ClosePeriodProbe(){
      const [showPage,setShowPage]=useState(true);T.setShowPage=setShowPage;
      return <PayrollCloseJobProvider>{showPage?<ClosePeriodPage/>:<p>Halaman lain</p>}<PayrollCloseGlobalUI/></PayrollCloseJobProvider>;
    }`, loader:'tsx', resolveDir:rootDir }, bundle:true, packages:'external', platform:'node', format:'cjs',
    outfile:path.join(directory,'close.cjs'), tsconfig:path.join(rootDir,'tsconfig.json'), plugins:[{name:'ui',setup(b){
      b.onResolve({filter:/^@\/components\/ui\/(button|dialog)$/},args=>({path:args.path,namespace:'ui'}));
      b.onLoad({filter:/.*/,namespace:'ui'},()=>({contents:ui,loader:'js',resolveDir:rootDir}));
    }},{name:'close-boundaries',setup(b){
      const stubs={
        '@/lib/firebase':'exports.db={};exports.auth={};',
        'firebase/firestore':"exports.doc=()=>({});exports.getDocFromServer=async()=>({data:()=>({attendanceStatus:globalThis.__payrollRefreshTest.dbPeriodStatus})});",
        '@/lib/AuthContext':"exports.useAuth=()=>({user:{uid:'tester'}});",
        '@/lib/payroll/client':'exports.authenticatedProgressJson=(...args)=>globalThis.__payrollRefreshTest.authenticatedProgressJson(...args);',
        '@/lib/queries/hooks':'exports.usePayrollCacheInvalidation=()=>({invalidatePayrollPeriod:async()=>{}});',
      };
      b.onResolve({filter:/^(@\/lib\/firebase|firebase\/firestore|@\/lib\/AuthContext|@\/lib\/payroll\/client|@\/lib\/queries\/hooks)$/},args=>({path:args.path,namespace:'close-stub'}));
      b.onLoad({filter:/.*/,namespace:'close-stub'},args=>({contents:stubs[args.path],loader:'js',resolveDir:rootDir}));
    }}] });
  ClosePeriodProbe = require(path.join(directory, 'close.cjs')).default;
});
after(() => fs.rmSync(directory, { recursive: true, force: true }));
async function mount(Component, props = {}) {
  app = createRoot(document.getElementById('app'));
  await act(async () => app.render(React.createElement(Component, props)));
}
async function unmount() { if (app) await act(async () => app.unmount()); app = null; }
/** Lets a background run (the period close) finish its awaited steps. */
async function settle() {
  for (let i = 0; i < 20; i += 1) await act(async () => new Promise(resolve => setTimeout(resolve, 0)));
}
async function click(text) {
  const button = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === text);
  assert.ok(button, `Button ${text} exists`);
  await act(async () => button.click());
}
function props(overrides = {}) {
  return { open: true, employee: { id: 'a', personal_info: { name: 'Test' } }, employeeNo: 1,
    gapok: 1000000, period: 'November 2026', periodToken: '2026-11', periodClosed: false,
    slipState: { status: 'draft', earnings: fields(1000000), deductions: [], taxes: [], revision: 1 },
    activeTab: 'loyalis', vakasiTambahanList: [], customColumns: [], actorRole: 'super_admin',
    onOpenChange: () => {}, onRefresh: async () => ({ earnings: fields(2000000), deductions: [] }),
    loadBpjsContributions: async () => null,
    onSave: async (employeeId, earnings, deductions) => { T.writes.push({ employeeId, earnings: clone(earnings), deductions: clone(deductions) }); },
    ...overrides };
}
function change(employeeId) {
  return { employeeId, employeeName: employeeId, expectedRevision: 1, isLocked: false, currentEarnings: fields(1000000), currentDeductions: [],
    freshEarnings: fields(2000000), freshDeductions: [],
    diffs: [{ type: 'earnings', label: 'Gaji Pokok', oldValue: 1000000, newValue: 2000000 }] };
}
test('Draft and locked slips put social contributions in the earning fields', async () => {
  reset();
  const earnings = [{ label: 'T. BPJS TK', amount: 207216 }];
  const load = [];
  const source = { effectiveFromPeriod: '2026-12',
    employment: { jkk: 7970, jkm: 9962, jht: 189283.9, jp: 99623.1, total: 306839 },
    healthShares: null, healthTotal: 166039, jkp: 'unknown' };
  const captured = { ...source, period: '2026-12', healthTotal: null };
  const split = [
    { label: 'Jaminan Kecelakaan Kerja', amount: 7970 },
    { label: 'Jaminan Kematian', amount: 9962 },
    { label: 'Jaminan Hari Tua', amount: 189284 },
    { label: 'Jaminan Pensiun', amount: 0 },
  ];
  const amounts = () => [...document.querySelectorAll('input[placeholder="0"]')].map((field) =>
    [field.getAttribute('aria-label') ?? field.parentElement.parentElement.querySelector('input[placeholder="Nama"]').value, field.value]);
  const input = props({
    period: 'Desember 2026', periodToken: '2026-12',
    slipState: { status: 'draft', earnings, deductions: [], revision: 1 },
    loadBpjsContributions: async (request) => {
      load.push(request);
      return source;
    },
  });
  try {
    await mount(PaySlipDialog, input);
    assert.deepEqual(amounts(), [
      ['Jaminan Kecelakaan Kerja', '7.970'],
      ['Jaminan Kematian', '9.962'],
      ['Jaminan Hari Tua', '189.284'],
      ['Jaminan Pensiun', ''],
    ]);
    assert.match(document.body.textContent, /Total Uraian.*207\.216/);
    assert.equal(document.querySelector('[aria-label="Rincian Iuran Jaminan Sosial"]'), null);
    assert.deepEqual(load, [{ employeeId: 'a', period: '2026-12', collar: 'loyalis' }]);
    await click('Simpan Perubahan');
    assert.deepEqual(T.writes, [{ employeeId: 'a', earnings: split, deductions: [] }]);
    await act(async () => app.render(React.createElement(PaySlipDialog, {
      ...input, slipState: { ...input.slipState, earnings: split, status: 'locked', revision: 2, bpjsContributions: captured },
    })));
    assert.equal(document.querySelector('[aria-label="Rincian Iuran Jaminan Sosial"]'), null);
    assert.ok(document.querySelector('input[aria-label="Jaminan Pensiun"]').disabled);
    await act(async () => app.render(React.createElement(PaySlipDialog, {
      ...input, slipState: { ...input.slipState, status: 'locked', revision: 1 },
    })));
    assert.equal(document.querySelector('[aria-label="Rincian Iuran Jaminan Sosial"]'), null, 'legacy lock does not fall back to live data');
    assert.deepEqual(amounts(), [['T. BPJS TK', '207.216']]);
    assert.equal(load.length, 1);
  } finally { await unmount(); }
});
test('An employee contribution edit saves zero separately from a missing share', async () => {
  reset();
  const source = { period: '2026-12', revision: 'v1', details: { effectiveFromPeriod: '2026-12',
    employment: { jkk: 7970, jkm: 9962, jht: 189283.9, jp: 99623.1, total: 306839 },
    healthShares: null, healthTotal: 166039, jkp: 'unknown' } };
  const requests = [];
  T.bpjsRequest = async (url, options) => {
    assert.match(url, /employeeId=BC_test&collar=pekarya&view=employee-profile/);
    if (options.method !== 'POST') return source;
    const payload = JSON.parse(options.body);
    requests.push(payload);
    return { ...source, details: payload.details, revision: 'v2' };
  };
  try {
    await mount(EmployeeBpjsEditor, { employeeId: 'BC_test', collar: 'pekarya' });
    const label = [...document.querySelectorAll('label')].find(el => el.textContent === 'Jaminan Pensiun');
    const input = document.getElementById(label.htmlFor);
    assert.equal(input.value, '99623.1');
    await act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set.call(input, '0');
      input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
    await click('Simpan rincian iuran');
    assert.equal(requests.length, 1);
    assert.equal(requests[0].details.employment.jp, 0);
    assert.equal(requests[0].details.healthShares.employee, null);
    assert.equal(requests[0].revision, 'v1');
    assert.match(document.body.textContent, /Rincian iuran disimpan/);
  } finally { await unmount(); }
});
test('Loyalis review previews automatic TER on old drafts and shows the saved amount after locking', async () => {
  reset();
  const employee = { id: 'a', personal_info: { name: 'Test' }, ptkp_status: 'K/2' };
  const slip = { earnings: fields(8_653_850), deductions: [], revision: 1 };
  const taxLabel = 'Pajak Penghasilan PPh 21 (TER B 1%)';
  try {
    await mount(PaySlipDialog, props({
      employee, period: 'Januari 2027', periodToken: '2027-01',
      slipState: { ...slip, status: 'draft', taxes: [] },
    }));
    assert.match(document.body.textContent, /86\.539/);
    assert.doesNotMatch(document.body.textContent, /Kenakan Pajak/);
    await act(async () => app.render(React.createElement(PaySlipDialog, props({
      employee, periodClosed: true,
      slipState: { ...slip, status: 'locked', taxMethod: 'ter', taxes: [{ label: taxLabel, amount: 81_250 }] },
    }))));
    assert.match(document.body.textContent, /81\.250/);
    assert.doesNotMatch(document.body.textContent, /86\.539/);
  } finally { await unmount(); }
});

test('Loyalis edits update TER live and submit the revision Finance reviewed', async () => {
  reset();
  const base = props({
    employee: { id: 'a', personal_info: { name: 'Test' }, ptkp_status: 'K/2' },
    period: 'Januari 2027', periodToken: '2027-01',
    slipState: {
      status: 'draft', revision: 1, taxMethod: 'ter', ptkpStatus: 'K/2',
      earnings: fields(6_000_000), deductions: [{ label: 'Tabungan', amount: 100_000 }],
    },
    onSave: async (employeeId, earnings, deductions, taxApplied, options) => {
      T.writes.push({ employeeId, earnings, deductions, taxApplied, options });
    },
  });
  const editAmount = async (index, value) => {
    const input = document.querySelectorAll('input[placeholder="0"]')[index];
    await act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set.call(input, value);
      input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
  };
  try {
    await mount(PaySlipDialog, base);
    await act(async () => app.render(React.createElement(PaySlipDialog, {
      ...base, slipState: { ...base.slipState, revision: 2, earnings: fields(6_100_000) },
    })));
    assert.equal(document.querySelector('input[placeholder="0"]').value, '6.100.000', 'unmodified review follows live drafts');
    await editAmount(0, '8600000');
    assert.match(document.body.textContent, /86\.000/);
    assert.match(document.body.textContent, /8\.414\.000/);
    await editAmount(1, '300000');
    assert.match(document.body.textContent, /86\.000/);
    assert.match(document.body.textContent, /8\.214\.000/);
    assert.equal(T.writes.length, 0, 'typing only changes the preview');

    await act(async () => app.render(React.createElement(PaySlipDialog, {
      ...base, slipState: { ...base.slipState, revision: 3, earnings: fields(9_100_000) },
    })));
    assert.equal(document.querySelector('input[placeholder="0"]').value, '8.600.000', 'a new revision preserves active edits');
    await click('Simpan Perubahan');
    assert.deepEqual(T.writes.map(({ options }) => options), [{ expectedRevision: 2 }]);
  } finally { await unmount(); }
});

test('December shows pending withholding, then saves reviewed annual figures and previews the refund', async () => {
  reset();
  const base = props({
    period: 'Desember 2026', periodToken: '2026-12',
    slipState: { status: 'draft', revision: 2, earnings: fields(8_000_000), deductions: [] },
    onSave: async (...args) => T.writes.push(args),
  });
  try {
    await mount(PaySlipDialog, base);
    assert.match(document.body.textContent, /Menunggu PPh 21/);
    assert.doesNotMatch(document.body.textContent, /Kenakan Pajak|tarif TER sebesar 0%/);
    const form = document.querySelector('fieldset');
    const choice = form.querySelector('select');
    await act(async () => {
      choice.value = 'TK/0';
      choice.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    });
    for (const [index, value] of ['12', '88000000', '1200000', '0', '2000000'].entries()) {
      await act(async () => {
        const input = form.querySelectorAll('input')[index];
        Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set.call(input, value);
        input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
      });
    }
    assert.match(document.body.textContent, /Pengembalian Lebih Potong PPh 21/);
    assert.match(document.body.textContent, /8\.200\.000/);
    await click('Simpan Perubahan');
    assert.deepEqual(T.writes[0][4], { expectedRevision: 2, finalPph21: {
      ptkpStatus: 'TK/0', monthsWorked: 12, priorGross: 88_000_000, retirementContributions: 1_200_000,
      eligibleZakat: 0, priorWithholding: 2_000_000,
    } });
  } finally { await unmount(); }
});

test('single refresh confirmation persists the approved amount without a second save', async () => {
  reset();
  try {
    await mount(PaySlipDialog, props());
    await click('Refresh');
    await click('Terapkan Perubahan');
    assert.equal(T.writes.length, 1, 'confirmation saves exactly once');
    assert.deepEqual(T.writes[0].earnings, fields(2000000));
  } finally { await unmount(); }
});
test('bulk refresh reports partial success and updates every successful local slip', async () => {
  reset();T.changes = ['a','b','c'].map(change);
  T.states = Object.fromEntries(['a','b','c'].map(id => [id,{ status: 'draft', earnings: fields(1000000), deductions: [], revision: 1 }]));
  T.errors.b = 'Slip ini sudah dikunci';
  try {
    await mount(BulkProbe);
    await act(async () => T.handlers.handleApplyBulkRefresh());
    assert.deepEqual(T.writes.map(w=>w.employeeId), ['a','b','c'], 'one failed employee must not abandon the rest');
    assert.deepEqual(T.localStates.a.earnings, fields(2000000));
    assert.deepEqual(T.localStates.b.earnings, fields(1000000));
    assert.deepEqual(T.localStates.c.earnings, fields(2000000));
    assert.equal(T.dialogOpen, true, 'failed employees remain available for review');
  } finally { await unmount(); }
});
test('bulk refresh can apply a listed change for a slip that is not saved yet', async () => {
  reset();T.changes=[{ ...change('new'), expectedRevision: null }];
  try {
    await mount(BulkProbe);
    await act(async () => T.handlers.handleApplyBulkRefresh());
    assert.equal(T.writes.length, 1, 'a change offered for confirmation must not be silently filtered out');
  } finally { await unmount(); }
});

test('a later Pekarya preview update does not dismiss the comparison or reset the reviewed form', async () => {
  reset();
  const preview = amount => ({ earnings: fields(amount), meta: { warnings: [], canCreateSlip: true } });
  const base = props({ activeTab: 'blue', pekaryaPreview: preview(1000000) });
  function Parent() {
    const [current, setCurrent] = React.useState(base.pekaryaPreview);
    T.replacePreview = () => setCurrent(preview(2500000));
    return React.createElement(PaySlipDialog, { ...base, pekaryaPreview: current, onRefresh: async () => {
      setCurrent(preview(2000000));
      return { earnings: fields(2000000), deductions: [], expectedRevision: 1 };
    } });
  }
  try {
    await mount(Parent);
    await click('Refresh');
    await act(async () => T.replacePreview());
    assert.ok(document.body.textContent.includes('Perbandingan Data Terbaru'));
    await click('Terapkan Perubahan');
    assert.equal(T.writes.length, 1);
    assert.deepEqual(T.writes[0].earnings, fields(2000000));
  } finally { await unmount(); }
});

test('a failed single save keeps the comparison open, explains the error, and can be retried', async () => {
  reset();let attempts=0;
  try {
    await mount(PaySlipDialog, props({ onSave: async () => { if (++attempts === 1) throw new Error('Koperasi sedang tidak tersedia'); } }));
    await click('Refresh');
    await click('Terapkan Perubahan');
    assert.match(document.querySelector('[role="alert"]').textContent, /Koperasi/);
    assert.ok(document.body.textContent.includes('Perbandingan Data Terbaru'));
    await click('Terapkan Perubahan');
    assert.equal(attempts, 2);
    assert.match(document.querySelector('[role="status"]').textContent, /telah disimpan/);
  } finally { await unmount(); }
});

test('rapid single confirmation clicks save once and keep the dialog busy until completion', async () => {
  reset();let finish;
  try {
    await mount(PaySlipDialog, props({ onSave: () => { T.writes.push('save'); return new Promise(resolve=>{finish=resolve;}); } }));
    await click('Refresh');
    const apply=[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Terapkan Perubahan');
    await act(async()=>{apply.click();apply.click();});
    assert.equal(T.writes.length,1);
    assert.equal(apply.disabled,true);
    await act(async()=>finish());
  } finally { await unmount(); }
});

test('unchecked bulk fields survive; field and employee selections stay aligned in Strict Mode', async () => {
  reset();
  const c=change('a');
  c.currentEarnings.push({label:'Manual',amount:500});
  c.diffs.push({type:'earnings',label:'Manual',oldValue:500,newValue:null});
  T.changes=[c];T.states={a:{status:'draft',earnings:clone(c.currentEarnings),deductions:[]}};
  const Strict=()=>React.createElement(React.StrictMode,null,React.createElement(BulkProbe));
  try {
    await mount(Strict);
    await act(async()=>T.handlers.handleToggleSelectField('a','earnings::manual'));
    assert.equal(T.selected.has('a'),true);
    assert.equal(T.selectedFields.a.has('earnings::manual'),false);
    await act(async()=>T.handlers.handleApplyBulkRefresh());
    assert.deepEqual(T.writes[0].earnings,[...fields(2000000),{label:'Manual',amount:500}]);
  } finally { await unmount(); }
});

test('bulk refresh refuses a closed or changed period without writing', async () => {
  for (const config of [{closed:true},{period:'2026_10'}]) {
    reset();Object.assign(T,config);T.changes=[change('a')];
    try { await mount(BulkProbe);await act(async()=>T.handlers.handleApplyBulkRefresh());
      assert.equal(T.writes.length,0);assert.ok(T.errorsUI._global);
    } finally { await unmount(); }
  }
});

test('clicking the actual bulk field label preserves unchecked manual rows', async () => {
  reset();const c=change('a');c.currentEarnings.push({label:'Manual',amount:500});
  c.diffs.push({type:'earnings',label:'Manual',oldValue:500,newValue:null});T.changes=[c];
  try {
    await mount(BulkProbe);
    const label=[...document.querySelectorAll('label')].find(l=>l.textContent.includes('Manual'));
    await act(async()=>label.click());
    await click('Terapkan Perubahan (1)');
    assert.deepEqual(T.writes[0].earnings,[...fields(2000000),{label:'Manual',amount:500}]);
  } finally { await unmount(); }
});

test('bulk confirmation cannot run twice and selection controls stay disabled while saving', async () => {
  reset();T.changes=[change('a')];let finish;T.gate=new Promise(resolve=>{finish=resolve;});
  try {
    await mount(BulkProbe);
    const button=[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Terapkan Perubahan (1)');
    await act(async()=>{button.click();button.click();});
    assert.equal(T.writes.length,1);
    assert.ok([...document.querySelectorAll('input[type="checkbox"]')].every(input=>input.disabled));
    await act(async()=>finish());
  } finally { T.gate=null;await unmount(); }
});

function resetClose() {
  reset();
  Object.assign(T, {
    savedDrafts:{saved:{status:'draft',revision:9,earnings:[{label:'Manual',amount:30}],deductions:[]}},
    targets:[{id:'saved',name:'Existing employee',collar:'loyalis'}, {id:'new',name:'New Loyalis',collar:'loyalis'}, {id:'pekarya',name:'Pekarya employee',collar:'pekarya'}],
    periodWrites:[], lockJobs:[], concurrentDrafts:{}, previews:{}, serverIssues:null, dbPeriodStatus:'open', loseCloseResponse:false,
  });
}

test('closing prepares missing drafts across both groups and resumes after a named blocker', async () => {
  resetClose();
  const saved = clone(T.savedDrafts.saved);
  try {
    await mount(ClosePeriodProbe);
    await click('Tutup Permanen');
    assert.match(document.body.textContent,/Tutup Periode Payroll.*2026-11/);
    assert.deepEqual(T.writes, []);
    await click('Batal');
    assert.equal(T.periodWrites.length, 0);
    assert.doesNotMatch(document.body.textContent,/Tutup Periode Payroll/);
    await click('Tutup Permanen');
    await act(async()=>Promise.all([T.closeHandler(),T.closeHandler()]));
    await settle();
    assert.deepEqual(T.writes.map(body=>body.employeeId), ['new']);
    assert.ok(T.writes.every(body=>body.action==='save_draft' && body.expectedRevision===null));
    assert.equal(T.periodWrites.length,0);
    assert.match(document.body.textContent,/Pekarya employee.*Pratinjau perhitungan Pekarya belum tersedia/);
    assert.ok(document.querySelector('button[disabled]').textContent.includes('Verifikasi'));

    await click('Tutup');
    T.previews.pekarya={meta:{canCreateSlip:true,warnings:[]}};
    await click('Tutup Permanen');
    await click('Tutup Periode');
    await settle();
    assert.deepEqual(T.writes.map(body=>body.employeeId), ['new','pekarya'], 'a retry saves only the remaining draft');
    assert.deepEqual(T.savedDrafts.saved,saved);
    assert.deepEqual(T.periodWrites,[{period:'2026-11',attendanceStatus:'closed'}]);
    assert.match(document.body.textContent,/Periode Berhasil Ditutup/);
    assert.equal(document.querySelector('button[disabled]'),null);
  } finally { await unmount(); }
});

test('closing preserves a concurrently saved draft and shows the server’s employee-specific validation error', async () => {
  resetClose();
  T.targets=T.targets.filter(({id})=>id!=='pekarya');
  T.concurrentDrafts.new={status:'draft',revision:2,earnings:[{label:'Manual',amount:70}],deductions:[]};
  T.serverIssues=[{employeeId:'new',name:'New Loyalis',message:'Rencana cicilan belum valid.'}];
  try {
    await mount(ClosePeriodProbe);
    await click('Tutup Permanen');
    await click('Tutup Periode');
    await settle();
    assert.equal(T.periodWrites.length,1,'the close request proceeds after a concurrent create');
    assert.deepEqual(T.localStates.new,T.concurrentDrafts.new);
    assert.match(document.body.textContent,/New Loyalis.*Rencana cicilan belum valid/);
    assert.equal(T.dbPeriodStatus,'open');
  } finally { await unmount(); }
});

test('a lost closure response is reconciled with the period saved in Firestore', async () => {
  resetClose();
  T.targets=T.targets.filter(({id})=>id==='saved');
  T.loseCloseResponse=true;
  try {
    await mount(ClosePeriodProbe);
    await click('Tutup Permanen');
    await click('Tutup Periode');
    await settle();
    assert.equal(T.periodWrites.length,1);
    assert.equal(T.writes.length,0);
    assert.match(document.body.textContent,/sudah ditutup; status telah diperiksa kembali/);
    assert.equal(document.querySelector('button[disabled]'),null);
  } finally { await unmount(); }
});

test('bulk lock shows its period and slip count before starting, and cancellation starts no job', async () => {
  resetClose();
  T.dbPeriodStatus='closed';
  T.targets=T.targets.filter(({id})=>id==='saved');
  try {
    await mount(ClosePeriodProbe);
    await click('Verifikasi & Kunci Semua');
    assert.match(document.body.textContent,/Periode 2026-11.*1 slip akan dikunci/);
    assert.deepEqual(T.lockJobs,[]);
    await click('Batal');
    assert.deepEqual(T.lockJobs,[]);
    await click('Verifikasi & Kunci Semua');
    await click('Verifikasi & Kunci');
    assert.deepEqual(T.lockJobs,[{
      periodToken:'2026-11',periodLabel:'November 2026',targets:[{id:'saved',name:'Existing employee'}],
    }]);
  } finally { await unmount(); }
});

test('a close sent to the background finishes and reports after the payroll page is left', async () => {
  resetClose();
  T.targets=T.targets.filter(({id})=>id==='saved');
  let release;
  T.closeGate=new Promise(resolve=>{release=resolve;});
  try {
    await mount(ClosePeriodProbe);
    await click('Tutup Permanen');
    await click('Tutup Periode');
    await settle();
    assert.match(document.body.textContent,/Menutup Periode Permanen.*Langkah 1 dari 1/);
    await click('Jalankan di Latar Belakang');
    assert.doesNotMatch(document.body.textContent,/Jalankan di Latar Belakang/);
    assert.match(document.body.textContent,/Menutup Periode Permanen.*2026-11/,'the floating bar keeps reporting');
    await act(async()=>T.setShowPage(false));
    assert.match(document.body.textContent,/Halaman lain/);
    release();
    await settle();
    assert.deepEqual(T.periodWrites,[{period:'2026-11',attendanceStatus:'closed'}]);
    assert.match(document.body.textContent,/Periode Berhasil Ditutup/);
    await act(async()=>document.querySelector('[aria-label="Lihat detail"]').click());
    await click('Selesai');
    assert.doesNotMatch(document.body.textContent,/Periode Berhasil Ditutup/);
  } finally { T.closeGate=null; await unmount(); }
});

test('a result that replaces the progress view under the pointer is kept in the bar, not cleared', async () => {
  resetClose();
  T.targets=T.targets.filter(({id})=>id==='saved');
  try {
    await mount(ClosePeriodProbe);
    await click('Tutup Permanen');
    await click('Tutup Periode');
    await settle();
    assert.match(document.body.textContent,/Periode Berhasil Ditutup/);
    await click('Selesai');
    assert.match(document.body.textContent,/Periode Berhasil Ditutup/,'a click meant for the running view keeps the result');
    assert.doesNotMatch(document.body.textContent,/Selesai/,'the result moved to the floating bar');
    await act(async()=>document.querySelector('[aria-label="Lihat detail"]').click());
    await click('Selesai');
    assert.doesNotMatch(document.body.textContent,/Periode Berhasil Ditutup/,'a result opened on purpose closes normally');
  } finally { await unmount(); }
});
