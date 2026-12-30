/* eslint-disable @typescript-eslint/no-require-imports -- CommonJS harness loads isolated esbuild bundles. */
/* Render the real SatKer page and exercise its bookkeeping and print actions. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test, before, after } = require('node:test');
const rootDir = path.resolve(__dirname, '..');
process.env.NODE_PATH = path.join(rootDir, 'node_modules');
require('node:module').Module._initPaths();
const { JSDOM } = require('jsdom');
const { build } = require('esbuild');
const dom = new JSDOM('<div id="app"></div>', { url: 'http://localhost', pretendToBeVisual: true });
Object.assign(globalThis, {
  window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement,
  Element: dom.window.Element, Node: dom.window.Node, NodeFilter: dom.window.NodeFilter, MutationObserver: dom.window.MutationObserver,
  getComputedStyle: dom.window.getComputedStyle.bind(dom.window), IS_REACT_ACT_ENVIRONMENT: true,
  requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window),
  cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window),
});
window.requestAnimationFrame = callback => { callback(); return 0; };
HTMLElement.prototype.scrollIntoView = () => {};
const React = require('react');
const { act } = React;
const { createRoot } = require('react-dom/client');
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'satker-finance-page-'));
const T = globalThis.__satkerPageTest = { writes: [], prints: [], receiptPrints: [], ledgerPrints: [], ledgerAppends: [], role: 'satker_head_loyalis' };
let Page, core, app;
const stub = contents => ({ contents, loader: 'js', resolveDir: rootDir });
before(async () => {
  await build({ entryPoints: [path.join(rootDir, 'src/lib/satker-finance/core.ts')], bundle: true,
    platform: 'node', format: 'cjs', outfile: path.join(directory, 'core.cjs') });
  core = require(path.join(directory, 'core.cjs'));
  await build({ entryPoints: [path.join(rootDir, 'src/app/dashboard/satker-finance/page.tsx')],
    bundle: true, packages: 'external', platform: 'node', format: 'cjs', jsx: 'automatic',
    outfile: path.join(directory, 'page.cjs'), tsconfig: path.join(rootDir, 'tsconfig.json'),
    plugins: [{ name: 'boundaries', setup(b) {
      const mocks = {
        '@/lib/AuthContext': `const T=globalThis.__satkerPageTest; const user={getIdToken:async()=> 'test-token'};
          exports.useAuth=()=>({user,profile:{uid:'head',role:T.role}});`,
        '@/components/LogoutConfirmProvider': 'exports.useConfirmLogout=()=>()=>{};',
        '@/components/AccountSwitcher': 'module.exports=()=>null;',
        'next/image': 'module.exports=()=>null;',
        '@/components/ui/select': `const React=require('react');
          exports.Select=({items,value,onValueChange,children,disabled})=>React.createElement('select',{
            'aria-labelledby':children[0]?.props?.['aria-labelledby'],value:value||'',disabled,
            onChange:e=>onValueChange(e.target.value)},
            ...(Array.isArray(items)?items:Object.entries(items).map(([value,label])=>({value,label}))).map(i=>React.createElement('option',{key:i.value,value:i.value},i.label)));
          for(const n of ['SelectTrigger','SelectValue','SelectContent','SelectItem'])exports[n]=()=>null;`,
        '@/components/ui/search-select': `const React=require('react'); const {SearchSelect}=require('./src/components/ui/search-select.tsx');
          exports.SearchSelect=({options,value,onValueChange,disabled,...props})=>globalThis.__satkerPageTest.realUnitPicker && props['aria-label']==='Satuan Kerja'
            ? React.createElement(SearchSelect,{options,value,onValueChange,disabled,...props})
            : React.createElement('select',{'aria-label':props['aria-label'],value,disabled,onChange:e=>onValueChange(e.target.value)},React.createElement('option',{value:''},'Pilih'),...options.map(i=>React.createElement('option',{key:i.value,value:i.value},i.label)));`,
        '@/components/ui/dialog': `const React=require('react');exports.Dialog=({open,children})=>open?React.createElement('section',null,children):null;
          for(const n of ['DialogContent','DialogFooter','DialogHeader'])exports[n]=({children})=>React.createElement('div',null,children);
          exports.DialogTitle=({children})=>React.createElement('h2',null,children);exports.DialogDescription=({children})=>React.createElement('p',null,children);`,
        '@/utils/generateSatkerCashFlowPdf': `exports.generateCashFlowStatementPdf=async options=>{globalThis.__satkerPageTest.prints.push(options);return {save:name=>globalThis.__satkerPageTest.savedPdf=name}};exports.generateCashFlowReceiptsPdf=async options=>{globalThis.__satkerPageTest.receiptPrints.push(options);return {missing:0,pdf:{save:name=>globalThis.__satkerPageTest.savedPdf=name}}};`,
        '@/utils/generateSatkerLedgerPdf': `exports.generateLedgerReportPdf=async options=>{globalThis.__satkerPageTest.ledgerPrints.push(options);return {missing:0,pdf:{save:name=>globalThis.__satkerPageTest.savedPdf=name}}};exports.appendLedgerReportPages=async(pdf,options,appendOptions)=>{globalThis.__satkerPageTest.ledgerAppends.push({pdf,options,appendOptions});return {missing:0}};`,
        '@/utils/satkerReceiptImages': 'exports.receiptPageImages=async()=>[];',
      };
      b.onResolve({ filter: /.*/ }, args => mocks[args.path] ? { path: args.path, namespace: 'test' } : undefined);
      b.onLoad({ filter: /.*/, namespace: 'test' }, args => stub(mocks[args.path]));
    }}] });
  Page = require(path.join(directory, 'page.cjs')).default;
});
after(() => { fs.rmSync(directory, { recursive: true, force: true }); dom.window.close(); });
function response(params) {
  const academicYear = params.get('academicYear');
  const monthIndex = params.get('month') === 'ANNUAL' ? 'ANNUAL' : Number(params.get('month'));
  const unit = { id: 'test-unit', name: T.unitName || 'Test SatKer', headName: 'Kepala Unit', adminName: '', editorUids: ['head'], revision: 1, ...(T.ledgerReceiptCategoryDigits ? { ledgerReceiptCategoryDigits: T.ledgerReceiptCategoryDigits } : {}) };
  const accounts = T.accounts || core.DEFAULT_ACCOUNTS;
  const unitId = params.get('unitId');
  if (!unitId) return { units: [unit], accounts, academicYear, unit: T.role === 'super_admin' ? { ...unit, id: '' } : undefined };
  const fiscalMonth = core.fiscalMonths(academicYear).find(m => m.monthIndex === (monthIndex === 'ANNUAL' ? 9 : monthIndex));
  const entry = { ...core.buildVoucher({ kind: 'EXPENSE', date: `${fiscalMonth.year}-${String(fiscalMonth.monthIndex).padStart(2, '0')}-02`, description: 'Biaya kantor', accountCode: '52101', paymentAccountCode: '10000', amount: 100 }, accounts),
    id: 'test-journal', satkerId: unit.id, academicYear, monthIndex: fiscalMonth.monthIndex, revision: 2, isBalanced: true, createdBy: 'head', receiptCount: 1 };
  const entries = T.extraEntries ? [entry, ...T.extraEntries(fiscalMonth, accounts)] : [entry];
  const openingBalances = T.openingBalances || { '10000': { debit: 1000, credit: 0 }, '30000': { debit: 0, credit: 1000 } };
  const statements = core.buildFinancialStatements({ accounts, opening: openingBalances, entries, academicYear, monthIndex });
  const signatureEmployees = [{ id: 'different-head', name: 'Ketua Pilihan', role: 'Ketua SatKer Pilihan' }, { id: 'warku', name: 'WarKu Test', role: 'Wakil Rektor Bid. Keuangan, SDM dan Umum' }];
  const cashFlowSignatures = T.signatures || { ketuaSatker: { name: 'Kepala Unit', title: 'Ketua SatKer' }, warku: { employeeId: 'warku', name: 'WarKu Test', title: signatureEmployees[1].role } };
  return { cashFlowSignatures, signatureEmployees, units: [unit], unit: params.get('unitId') === 'ALL' ? { ...unit, id: 'ALL' } : unit, accounts, academicYear,
    entries, statements, annualStatements: statements,
    // Feed legacy state too: the page must ignore it if an older response is cached.
    year: { status: 'CLOSED', revision: 4, openingSource: 'CARRIED_FORWARD', openingBalances },
    reports: [{ id: '09', monthIndex: 9, status: 'SUBMITTED', revision: 1 }],
    notifications: [{ id: 'old', title: 'Legacy approval notice' }], reportRevisions: [{ id: 'old' }],
    fixedAssets: [], reconciliations: [], events: [], monthlyTrial: [], unitSummaries: [{ unit, statements }],
  };
}
async function mount(role = 'satker_head_loyalis') {
  T.role = role; T.writes = []; T.prints = []; T.receiptPrints = []; T.ledgerPrints = []; T.ledgerAppends = []; T.signatures = null;
  globalThis.fetch = async (url, options = {}) => {
    if (options.method === 'POST') { const body = JSON.parse(options.body); T.writes.push(body); if (body.action === 'SAVE_CASH_FLOW_SIGNATURES') T.signatures = body.signatures; return { ok: true, json: async () => ({ ok: true }) }; }
    return { ok: true, json: async () => response(new URL(url, 'http://localhost').searchParams) };
  };
  app = createRoot(document.getElementById('app'));
  await act(async () => { app.render(React.createElement(Page)); });
  await settle();
}
async function settle() { for (let i = 0; i < 3; i++) await act(async () => new Promise(resolve => setTimeout(resolve, 10))); }
async function unmount() { if (app) await act(async () => app.unmount()); app = null; }
async function click(label) {
  const target = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === label || b.getAttribute('aria-label') === label);
  assert.ok(target, `button ${label}`); assert.equal(target.disabled, false, label);
  await act(async () => target.click()); await settle();
}
async function select(label, value) {
  const target = document.querySelector(`select[aria-labelledby="${label}"]`) || document.querySelector(`select[aria-label="${label}"]`);
  assert.ok(target, `select ${label}`);
  await act(async () => { target.value = value; target.dispatchEvent(new window.Event('change', { bubbles: true })); }); await settle();
}
const noWorkflow = () => assert.doesNotMatch(document.body.textContent, /Draf|Kirim laporan|Pengajuan & persetujuan|Menunggu BAK|Minta revisi|Legacy approval notice|Penutupan tahun buku|Riwayat versi laporan/);

test('a Kepala SatKer Loyalis on the book can delete an account after confirming; the Sekretariat editor cannot', async () => {
  const savedAccounts = T.accounts;
  const savedConfirm = window.confirm;
  T.accounts = core.DEFAULT_ACCOUNTS.map(account => ({ ...account, localAccountId: `base_${account.code}`, revision: 0 }));
  const row = code => [...document.querySelectorAll('tbody tr')].find(tr => tr.querySelector('td')?.textContent.trim() === code);
  const hapus = code => [...(row(code)?.querySelectorAll('button') || [])].find(button => button.textContent.trim() === 'Hapus');
  try {
    await mount(); await click('Akun');
    assert.ok(hapus('52101'), 'the Kepala SatKer Loyalis sees Hapus');
    window.confirm = () => false;
    const writes = T.writes.length;
    await act(async () => hapus('52101').click()); await settle();
    assert.equal(T.writes.length, writes, 'nothing is sent without confirmation');
    window.confirm = () => true;
    await act(async () => hapus('52101').click()); await settle();
    assert.deepEqual({ action: T.writes.at(-1).action, accountId: T.writes.at(-1).accountId }, { action: 'DELETE_UNIT_ACCOUNT', accountId: 'base_52101' });
    await unmount(); await mount('satker_finance_admin'); await click('Akun');
    assert.ok(row('52101'), 'the Akun table still lists the account');
    assert.equal(hapus('52101'), undefined, 'the Sekretariat editor cannot delete');
  } finally { window.confirm = savedConfirm; T.accounts = savedAccounts; await unmount(); }
});

test('duplicate account numbers show a floating error and cannot be submitted', async () => {
  try {
    await mount(); await click('Akun'); await click('Buat akun baru');
    const code = document.querySelector('input[placeholder="contoh: 52199 atau 52199.1"]');
    const name = [...document.querySelectorAll('label')].find(label => label.textContent.startsWith('Nama akun')).querySelector('input');
    const setValue = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    await act(async () => { setValue.call(name, 'Akun baru'); name.dispatchEvent(new window.Event('input', { bubbles: true }));
      setValue.call(code, '10000'); code.dispatchEvent(new window.Event('input', { bubbles: true })); });
    await settle();
    const alert = document.querySelector('[role="alert"]');
    assert.match(alert.textContent, /Nomor akun sudah digunakan/);
    assert.match(alert.className, /fixed/);
    assert.equal([...document.querySelectorAll('button')].find(button => button.textContent.trim() === 'Buat akun').disabled, true);
    assert.equal(T.writes.length, 0);
    await act(async () => { setValue.call(code, '99999'); code.dispatchEvent(new window.Event('input', { bubbles: true })); });
    await settle();
    assert.equal(document.querySelector('[role="alert"]'), null);
    await click('Buat akun');
    assert.equal(T.writes.at(-1).code, '99999');
  } finally { await unmount(); }
});

test('past periods expose journal and opening actions without report status or closing locks', async () => {
  try {
    await mount();
    noWorkflow();
    await select('satker-period-label', '9');
    await click('Jurnal');
    const journalAccounts = document.querySelector('select[aria-label="Akun baris 1"]');
    assert.equal(journalAccounts.querySelector('option[value="40000"]').textContent, '40000 · PENDAPATAN');
    assert.equal(journalAccounts.querySelector('option[value="11004"]'), null);
    await click('Edit jurnal');
    await click('Simpan perubahan');
    assert.equal(T.writes[0].action, 'UPDATE_ENTRY');
    assert.equal(T.writes[0].expectedRevision, 2);
    assert.equal(T.writes[0].monthIndex, 9);
    await click('Akun');
    const openingInput = document.querySelector('input[aria-label="Saldo awal Debet 10000 KAS"]');
    assert.ok(openingInput); assert.equal(openingInput.disabled, false);
    await click('Simpan saldo awal');
    assert.equal(T.writes.at(-1).action, 'SAVE_OPENING');
    await select('satker-period-label', 'ANNUAL');
    await click('Ringkasan');
    noWorkflow();
  } finally { await unmount(); }
});
test('Arus Kas PDF uses the current books without digital approval', async () => {
  try {
    await mount(); await select('satker-period-label', '9'); await click('Arus Kas');
    await click('Unduh PDF Arus Kas');
    assert.equal(T.prints.length, 1);
    assert.equal(T.ledgerAppends.length, 1, 'appends the Buku Besar pages after Arus Kas');
    assert.equal(T.ledgerAppends[0].appendOptions.addPageFirst, true);
    assert.equal(T.ledgerAppends[0].options.unitName, 'Test SatKer');
    assert.equal(T.ledgerAppends[0].options.period, T.prints[0].period);
    assert.deepEqual(T.ledgerAppends[0].options.ledgers.map(item => item.code), ['10000', '52101']);
    assert.equal(T.ledgerAppends[0].options.ledgers.find(item => item.code === '10000').receipts, undefined);
    assert.deepEqual(T.ledgerAppends[0].options.ledgers.find(item => item.code === '52101').receipts.map(ref => ref.entryId), ['test-journal']);
    assert.equal(typeof T.ledgerAppends[0].options.loadReceipt, 'function');
    assert.equal(T.receiptPrints.length, 0, 'the Arus Kas PDF no longer carries the separate receipt dump');
    assert.equal([...document.querySelectorAll('button')].some(b => b.textContent.trim() === 'Unduh PDF bukti'), false, 'bukti button is removed');
    assert.equal(T.prints[0].unitName, 'Test SatKer');
    assert.equal(T.prints[0].openingCash, 1000);
    assert.equal(T.prints[0].signatures.ketuaSatker.name, 'Kepala Unit');
    assert.equal(T.prints[0].signatures.warku.name, 'WarKu Test');
    assert.deepEqual(Object.keys(T.prints[0].signatures).sort(), ['ketuaSatker', 'warku']);
    assert.match(T.savedPdf, /^Lap Arus Kas - TS - Sep\d{2}\.pdf$/);
    assert.equal(T.writes.length, 0);
  } finally { await unmount(); }
});
test('Arus Kas shows all accounts with non-zero debit or credit balance in page table and PDF', async () => {
  try {
    const customAccounts = core.DEFAULT_ACCOUNTS.map(a => {
      if (a.code === '11002') return { ...a, name: 'Rekening Universitas 1003253879', postable: true };
      return a;
    });
    customAccounts.push({
      id: 'custom_11003', code: '11003', name: 'Rekening Satker 7321428457', type: 'AKTIVA',
      normalBalance: 'DEBIT', reportTarget: 'BALANCE_SHEET', postable: true, cashEquivalent: true, cashFlowSection: null,
    });
    T.accounts = customAccounts;
    T.openingBalances = {
      '10000': { debit: 404_633, credit: 0 },
      '11000': { debit: 0, credit: 0 },
      '11001': { debit: 0, credit: 0 },
      '11002': { debit: 8_849_800, credit: 0 },
      'custom_11003': { debit: 3_716_650, credit: 0 },
      '30000': { debit: 0, credit: 12_971_083 },
    };
    await mount(); await select('satker-period-label', '9'); await click('Arus Kas');
    assert.match(document.body.textContent, /Rincian Saldo Kas dan Setara Kas Akhir Periode/);
    assert.match(document.body.textContent, /404\.533/);
    assert.match(document.body.textContent, /8\.849\.800/);
    assert.match(document.body.textContent, /3\.716\.650/);
    await click('Unduh PDF Arus Kas');
    assert.equal(T.prints.length, 1);
    const codes = T.prints[0].cashAccounts.map(a => a.code).sort();
    assert.deepEqual(codes, ['10000', '11002', '11003']);
    assert.equal(T.prints[0].cashAccounts.some(a => a.code === '11000' || a.code === '11001'), false);
  } finally {
    T.accounts = null; T.openingBalances = null;
    await unmount();
  }
});
test('consolidated monitoring has no submission-status columns', async () => {
  try {
    await mount('super_admin'); await select('Satuan Kerja', 'ALL');
    assert.match(document.body.textContent, /Pemantauan seluruh SatKer/);
    assert.equal([...document.querySelectorAll('th')].some(th => th.textContent === 'Status'), false);
    noWorkflow();
  } finally { await unmount(); }
});

test('a superadmin can clear the selected SatKer and choose a book again', async () => {
  T.realUnitPicker = true;
  try {
    await mount('super_admin');
    const picker = document.querySelector('input[aria-label="Satuan Kerja"]');
    const type = async (text, inputType) => {
      await act(async () => {
        picker.focus();
        Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(picker, text);
        picker.dispatchEvent(new window.InputEvent('input', { bubbles: true, inputType }));
      });
      await settle();
    };
    assert.equal(picker.value, 'Test SatKer');
    await click('Jurnal');
    await type('', 'deleteContentBackward');
    assert.equal(picker.value, '');
    assert.match(document.body.textContent, /Pilih SatKer/);
    assert.doesNotMatch(document.body.textContent, /Riwayat jurnal|Belum ada SatKer/);
    await select('satker-period-label', '9');
    assert.equal(picker.value, '');
    await type('Test Sat', 'insertText');
    const result = [...document.querySelectorAll('[role="option"]')].find(option => option.textContent.trim() === 'Test SatKer');
    assert.ok(result);
    await act(async () => result.click());
    await settle();
    assert.equal(picker.value, 'Test SatKer');
    assert.match(document.body.textContent, /Riwayat jurnal/);
    await type('', 'deleteContentBackward');
    await click('Pengaturan');
    assert.match(document.body.textContent, /Unit SatKer & pengelola/);
  } finally { await unmount(); T.realUnitPicker = false; }
});

test('Loyalis selection updates both signer fields, persists per SatKer, and reaches the PDF', async () => {
  try {
    await mount(); await select('satker-period-label', '9'); await click('Arus Kas');
    const search = document.querySelector('input[aria-label="Cari Loyalis Ketua SatKer"]');
    await act(async () => {
      search.focus();
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(search, 'Ketua Pilihan');
      search.dispatchEvent(new window.Event('input', { bubbles: true }));
    });
    await act(async () => search.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
    assert.equal(search.getAttribute('aria-expanded'), 'false');
    assert.equal(document.querySelector('[role="listbox"][aria-label="Loyalis Ketua SatKer"]'), null);
    assert.equal(document.querySelector('input[aria-label="Nama penandatangan Ketua SatKer"]').value, 'Ketua Pilihan');
    assert.equal(document.querySelector('input[aria-label="Jabatan penandatangan Ketua SatKer"]').value, 'Ketua SatKer Pilihan');
    await click('Unduh PDF Arus Kas');
    assert.equal(T.prints.at(-1).signatures.ketuaSatker.employeeId, 'different-head');
    assert.equal(T.prints.at(-1).signatures.warku.employeeId, 'warku');
    await click('Simpan konfigurasi tanda tangan');
    assert.equal(T.writes.at(-1).action, 'SAVE_CASH_FLOW_SIGNATURES');
    assert.equal(T.writes.at(-1).unitId, 'test-unit');
    assert.equal(T.writes.at(-1).expectedRevision, 1);
    await select('satker-period-label', '10');
    assert.equal(document.querySelector('input[aria-label="Nama penandatangan Ketua SatKer"]').value, 'Ketua Pilihan');
    await click('Kosongkan WarKu');
    await click('Unduh PDF Arus Kas');
    assert.equal(T.prints.at(-1).signatures.warku.name, '');
    assert.equal(T.prints.at(-1).signatures.warku.title, 'Wakil Rektor Bid. Keuangan, SDM dan Umum');
  } finally { await unmount(); }
});
test('financial reviewers can print saved signers but cannot change configuration', async () => {
  try {
    await mount('rector_finance'); await select('satker-period-label', '9'); await click('Arus Kas');
    assert.equal(document.querySelector('input[aria-label="Nama penandatangan Ketua SatKer"]').disabled, true);
    assert.equal([...document.querySelectorAll('button')].some(button => button.textContent.includes('Simpan konfigurasi')), false);
    await click('Unduh PDF Arus Kas');
    assert.equal(T.writes.length, 0);
  } finally { await unmount(); }
});

test('creating a unit account infers and locks its category from first digits 1-5', async () => {
  try {
    await mount(); await click('Akun'); await click('Buat akun baru');
    const code = document.querySelector('input[placeholder="contoh: 52199 atau 52199.1"]');
    const name = [...document.querySelectorAll('label')].find(label => label.textContent.startsWith('Nama akun')).querySelector('input');
    const typeSelect = document.querySelector('select[aria-labelledby="unit-account-type-label"]');
    const setValue = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    await act(async () => {
      setValue.call(name, 'Beban uji'); name.dispatchEvent(new window.Event('input', { bubbles: true }));
      setValue.call(code, '52199'); code.dispatchEvent(new window.Event('input', { bubbles: true }));
    });
    await settle();
    assert.equal(typeSelect.value, 'KELUAR');
    assert.equal(typeSelect.disabled, true);
    await act(async () => { setValue.call(code, '20009'); code.dispatchEvent(new window.Event('input', { bubbles: true })); });
    await settle();
    assert.equal(typeSelect.value, 'HUTANG');
    assert.equal(typeSelect.disabled, true);
    await click('Buat akun');
    assert.equal(T.writes.at(-1).code, '20009');
    assert.equal(T.writes.at(-1).type, 'HUTANG');
  } finally { await unmount(); }
});

test('Buku Besar PDF requests receipts only for categories 2, 4, and 5 and skips accounts with no transactions', async () => {
  T.openingBalances = { '10000': { debit: 1000, credit: 0 }, '11001': { debit: 500, credit: 0 }, '30000': { debit: 0, credit: 1500 } };
  T.extraEntries = (fiscalMonth, accounts) => {
    const date = `${fiscalMonth.year}-${String(fiscalMonth.monthIndex).padStart(2, '0')}-03`;
    return [
      { ...core.buildVoucher({ kind: 'INFLOW', date, description: 'Modal masuk', accountCode: '30000', paymentAccountCode: '10000', amount: 200 }, accounts),
        id: 'cap-journal', satkerId: 'test-unit', academicYear: '2026-2027', monthIndex: fiscalMonth.monthIndex, receiptCount: 1 },
      { ...core.buildVoucher({ kind: 'INFLOW', date, description: 'Pendapatan jasa', accountCode: '41000', paymentAccountCode: '10000', amount: 300 }, accounts),
        id: 'rev-journal', satkerId: 'test-unit', academicYear: '2026-2027', monthIndex: fiscalMonth.monthIndex, receiptCount: 1 },
      { ...core.buildVoucher({ kind: 'ADVANCED', date, description: 'Akrual hutang', lines: [{ accountCode: '52101', debit: 50, credit: 0 }, { accountCode: '20001', debit: 0, credit: 50 }] }, accounts),
        id: 'liab-journal', satkerId: 'test-unit', academicYear: '2026-2027', monthIndex: fiscalMonth.monthIndex, receiptCount: 1 },
    ];
  };
  try {
    await mount(); await select('satker-period-label', '9'); await click('Buku Besar');
    await click('Unduh PDF semua akun');
    assert.equal(T.ledgerPrints.length, 1);
    const ledgers = T.ledgerPrints[0].ledgers;
    const byCode = new Map(ledgers.map(item => [item.code, item]));
    assert.equal(byCode.has('11001'), false, 'account with opening balance but no transactions is omitted');
    assert.equal(byCode.get('10000').receipts, undefined);
    assert.equal(byCode.get('30000').receipts, undefined);
    assert.deepEqual(byCode.get('20001').receipts.map(ref => ref.entryId), ['liab-journal']);
    assert.deepEqual(byCode.get('41000').receipts.map(ref => ref.entryId), ['rev-journal']);
    assert.deepEqual(byCode.get('52101').receipts.map(ref => ref.entryId), ['test-journal', 'liab-journal']);
    assert.equal(typeof T.ledgerPrints[0].loadReceipt, 'function');
  } finally {
    T.openingBalances = null;
    T.extraEntries = null;
    await unmount();
  }
});

test('Buku Besar PDF includes category 1 receipts for PMB and when configured per SatKer', async () => {
  T.unitName = 'Penerimaan Mahasiswa Baru';
  try {
    await mount(); await select('satker-period-label', '9'); await click('Buku Besar');
    await click('Unduh PDF semua akun');
    const pmbPrint = T.ledgerPrints.at(-1);
    assert.deepEqual(pmbPrint.receiptCategoryDigits, ['1', '2', '4', '5']);
    assert.deepEqual(pmbPrint.ledgers.find(item => item.code === '10000').receipts.map(ref => ref.entryId), ['test-journal']);
    await unmount();

    T.unitName = 'Test SatKer';
    T.ledgerReceiptCategoryDigits = ['1', '2', '4', '5'];
    await mount(); await select('satker-period-label', '9'); await click('Buku Besar');
    await click('Unduh PDF semua akun');
    const configuredPrint = T.ledgerPrints.at(-1);
    assert.deepEqual(configuredPrint.receiptCategoryDigits, ['1', '2', '4', '5']);
    assert.deepEqual(configuredPrint.ledgers.find(item => item.code === '10000').receipts.map(ref => ref.entryId), ['test-journal']);
  } finally {
    T.unitName = null;
    T.ledgerReceiptCategoryDigits = null;
    await unmount();
  }
});
