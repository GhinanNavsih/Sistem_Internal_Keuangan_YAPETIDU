const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');
const test = require('node:test');
const { JSDOM } = require('jsdom');
const { transformSync } = require('esbuild');

const sourcePath = path.join(__dirname, '../src/lib/mobileAdminTables.ts');
const compiled = transformSync(fs.readFileSync(sourcePath, 'utf8'), { loader: 'ts', format: 'cjs' }).code;
const moduleUnderTest = new Module(sourcePath, module);
moduleUnderTest.filename = sourcePath;
moduleUnderTest.paths = module.paths;
moduleUnderTest._compile(compiled, sourcePath);
const { prepareMobileAdminTable } = moduleUnderTest.exports;

function table(markup) {
  return new JSDOM(markup).window.document.querySelector('table');
}

test('labels records and keeps sorting, actions, detail rows and totals', () => {
  const subject = table(`<table>
    <thead><tr><th class="cursor-pointer">Nama</th><th>Total</th><th>Aksi</th></tr></thead>
    <tbody><tr><td>Contoh</td><td>123</td><td><button>Edit</button></td></tr>
    <tr><td colspan="3"><input aria-label="Detail"></td></tr></tbody>
    <tfoot><tr><td colspan="2">Jumlah</td><td>123</td></tr></tfoot>
  </table>`);
  const button = subject.querySelector('button');
  assert.equal(prepareMobileAdminTable(subject), true);
  assert.equal(subject.hasAttribute('data-mobile-cards'), true);
  assert.equal(subject.tHead.hasAttribute('data-mobile-header-controls'), true);
  assert.equal(subject.tHead.rows[0].cells[0].hasAttribute('data-mobile-header-control'), true);
  assert.deepEqual(Array.from(subject.tBodies[0].rows[0].cells, cell => cell.getAttribute('data-mobile-label')), ['Nama', 'Total', 'Aksi']);
  assert.equal(subject.tBodies[0].rows[1].cells[0].hasAttribute('data-mobile-label'), false);
  assert.deepEqual(Array.from(subject.tFoot.rows[0].cells, cell => cell.getAttribute('data-mobile-label')), [null, 'Aksi']);
  assert.equal(subject.querySelector('button'), button, 'existing action is not replaced');
  assert.ok(subject.querySelector('input[aria-label="Detail"]'));
});

test('updates labels after filters change the table headers', () => {
  const subject = table('<table><thead><tr><th>Nama</th><th>Peran</th></tr></thead><tbody><tr><td>A</td><td>B</td></tr></tbody></table>');
  prepareMobileAdminTable(subject);
  subject.tHead.rows[0].cells[1].textContent = 'Jabatan';
  prepareMobileAdminTable(subject);
  assert.equal(subject.tBodies[0].rows[0].cells[1].getAttribute('data-mobile-label'), 'Jabatan');
});

test('keeps grouped totals and extra row actions usable as cards', () => {
  const subject = table(`<table><thead><tr><th>Uraian</th><th>Qty</th><th>Jumlah</th></tr></thead>
    <tbody><tr><td><input></td><td>2</td><td>100</td><td><button>Hapus</button></td></tr>
    <tr><td colspan="2">Total</td><td>100</td></tr>
    <tr><td></td><td colspan="2"><button>Tambah</button></td></tr></tbody></table>`);
  assert.equal(prepareMobileAdminTable(subject), true);
  assert.equal(subject.tBodies[0].rows[0].cells[3].getAttribute('data-mobile-label'), 'Aksi');
  assert.equal(subject.tBodies[0].rows[1].cells[0].hasAttribute('data-mobile-label'), false);
  assert.equal(subject.tBodies[0].rows[1].cells[1].getAttribute('data-mobile-label'), 'Jumlah');
  assert.equal(subject.tBodies[0].rows[2].cells[0].hasAttribute('data-mobile-label'), false);
});

test('keeps row-spanning financial entries in their original layout after a dynamic change', () => {
  const subject = table('<table><thead><tr><th>Tanggal</th><th>Nilai</th></tr></thead><tbody><tr><td>A</td><td>1</td></tr></tbody></table>');
  assert.equal(prepareMobileAdminTable(subject), true);
  subject.tBodies[0].rows[0].cells[0].rowSpan = 2;
  assert.equal(prepareMobileAdminTable(subject), false);
  assert.equal(subject.hasAttribute('data-mobile-cards'), false);
});

test('labels grouped financial columns with their parent headings', () => {
  const subject = table('<table><thead><tr><th rowspan="2">Akun</th><th colspan="2">November</th></tr><tr><th>Debet</th><th>Kredit</th></tr></thead><tbody><tr><td>Kas</td><td>1</td><td>2</td></tr></tbody></table>');
  assert.equal(prepareMobileAdminTable(subject), true);
  assert.deepEqual(Array.from(subject.tBodies[0].rows[0].cells, cell => cell.getAttribute('data-mobile-label')), ['Akun', 'November · Debet', 'November · Kredit']);
});
