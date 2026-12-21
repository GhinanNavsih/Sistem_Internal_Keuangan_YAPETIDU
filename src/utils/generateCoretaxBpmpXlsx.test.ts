import assert from 'node:assert/strict';
import test from 'node:test';
import * as XLSX from 'xlsx';
import type { CoretaxBpmpRow, CoretaxExportParams } from '@/lib/payroll/coretaxExport';
import { generateCoretaxBpmpExcel } from './generateCoretaxBpmpXlsx';

// Fictional people; the third has earned nothing, so Coretax would refuse the row.
const rows: CoretaxBpmpRow[] = [
  {
    no: 1, id: 'a', name: 'Contoh Satu Fiktif, S.Pd.', nik: '3517101001900001', npwp: '',
    position: 'Staf Administrasi', ptkp: 'TK/0', terCategory: 'A',
    penghasilanBruto: 6_300_001, tarifPersen: 1, pphDipotong: 63_000,
  },
  {
    no: 2, id: 'b', name: 'Contoh Dua Fiktif, M.Kom.', nik: '', npwp: '098765432109876',
    position: 'Dosen', ptkp: 'K/2', terCategory: 'B',
    penghasilanBruto: 14_000_000, tarifPersen: 5, pphDipotong: 650_000,
  },
  {
    no: 3, id: 'c', name: 'Contoh Tiga Fiktif, S.E.', nik: '3517101001900003', npwp: '',
    ptkp: 'K/3', terCategory: 'C', penghasilanBruto: 0, tarifPersen: 0, pphDipotong: 0,
  },
];

const params: CoretaxExportParams = {
  periodKey: '2026_11',
  periodLabel: 'November 2026',
  year: 2026,
  month: 11,
  withholderNpwp: '012345678901000',
  withholderNitku: '',
  withholderName: 'LEMBAGA CONTOH',
  rows,
};

const table = (sheet: XLSX.WorkSheet) => XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: '' });

test('the workbook has the converter DATA sheet, a check sheet and the TER summary', () => {
  const workbook = generateCoretaxBpmpExcel(params);
  assert.deepEqual(workbook.SheetNames, ['DATA', 'PEMERIKSAAN', 'REKAP_TER']);
});

test('DATA follows the converter: TIN in B1 as text, header on row 4, ready rows from row 5', () => {
  const data = generateCoretaxBpmpExcel(params).Sheets.DATA;
  assert.equal(data.A1.v, 'NPWP Pemotong');
  assert.deepEqual([data.B1.t, data.B1.v], ['s', '0012345678901000']);
  assert.equal(data.B4.v, 'Masa Pajak');
  assert.equal(data.E4.v, 'NPWP/NIK/TIN');
  assert.equal(data.N4.v, 'Tgl Pemotongan');

  assert.deepEqual([data.B5.t, data.B5.v, data.C5.v], ['n', 11, 2026]);
  assert.equal(data.D5.v, 'Resident');
  assert.deepEqual([data.E5.t, data.E5.v], ['s', '3517101001900001']);
  assert.equal(data.F5, undefined, 'no passport number');
  assert.deepEqual([data.G5.v, data.H5.v, data.I5.v, data.J5.v], ['TK/0', 'Staf Administrasi', 'N/A', '21-100-01']);
  assert.deepEqual([data.K5.t, data.K5.v, data.L5.t, data.L5.v], ['n', 6_300_001, 'n', 1]);
  // 22 digits do not survive as a number in Excel: the ID TKU is text.
  assert.deepEqual([data.M5.t, data.M5.v], ['s', '0012345678901000000000']);
  assert.deepEqual([data.N5.t, data.N5.z, data.N5.v], ['n', 'yyyy-mm-dd', Date.UTC(2026, 10, 30) / 86_400_000 + 25_569]);

  assert.equal(data.E6.v, '0098765432109876', 'a missing NIK falls back to the NPWP');
  assert.equal(data.H6.v, 'Dosen');
  assert.equal(data.B7, undefined, 'the zero-gross row is not in DATA');
  assert.equal(data['!ref'], 'A1:N6');
});

test('PEMERIKSAAN names every employee, holds back the refused ones and totals the exported ones', () => {
  const rowsOut = table(generateCoretaxBpmpExcel(params).Sheets.PEMERIKSAAN);
  const header = rowsOut.findIndex((row) => row[0] === 'No');
  assert.deepEqual(rowsOut[header].slice(0, 5), ['No', 'Nama', 'NIK/NPWP', 'Status PTKP', 'Kategori TER']);

  const [first, second, third, totals] = rowsOut.slice(header + 1);
  assert.deepEqual([first[1], first[2], first[9]], ['Contoh Satu Fiktif, S.Pd.', '3517101001900001', 'Siap']);
  assert.equal(first[10], '');
  assert.equal(second[9], 'Siap');
  assert.match(String(second[10]), /bruto × tarif/);
  assert.equal(third[9], 'Ditahan');
  assert.match(String(third[10]), /lebih dari 0/);
  // Gross, PPh on the slip and gross × rate, for the two exported rows only.
  assert.deepEqual([totals[0], totals[5], totals[7], totals[8]], ['JUMLAH (2 pegawai diekspor)', 20_300_001, 713_000, 763_000]);
});

test('REKAP_TER counts the exported rows by TER category and the held ones apart', () => {
  const summary = table(generateCoretaxBpmpExcel(params).Sheets.REKAP_TER);
  const count = (label: string) => summary.find((row) => String(row[0]).startsWith(label))?.[1];
  assert.equal(count('Kategori TER A'), 1);
  assert.equal(count('Kategori TER B'), 1);
  assert.equal(count('Kategori TER C'), 0);
  assert.equal(count('Total Pegawai Diekspor'), 2);
  assert.equal(count('Pegawai Ditahan'), 1);
});

test('the workbook is refused without a valid Pemotong', () => {
  assert.throws(() => generateCoretaxBpmpExcel({ ...params, withholderNpwp: '1' }), /NPWP pemotong/);
});
