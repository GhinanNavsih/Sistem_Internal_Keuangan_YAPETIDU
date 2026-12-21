import assert from 'node:assert/strict';
import test from 'node:test';
import * as XLSX from 'xlsx';
import type { Bpa1Report, Bpa1Row } from '@/lib/payroll/bpa1';
import { BPA1_FIELDS, type Bpa1Withholder } from '@/lib/payroll/bpa1Export';
import { buildBpa1Workbook } from './generateBpa1Xlsx';

const withholder: Bpa1Withholder = {
  tin: '0020075644602000',
  nitku: '0020075644602000000000',
  name: 'PESANTREN TINGGI DARUL ULUM',
};

const row: Bpa1Row = {
  employeeId: 'emp-1',
  name: 'Ahmad Fauzi',
  tin: '3517101001900001',
  tinSource: 'nik',
  nik: '3517101001900001',
  npwp: '',
  position: 'Staf Administrasi',
  period: '2026_12',
  taxYear: 2026,
  monthStart: 1,
  monthEnd: 12,
  status: 'FullYear',
  ptkpStatus: 'K/1',
  salary: 118_150_000,
  otherBenefit: 300_000,
  honorarium: 400_000,
  insurance: 150_000,
  natura: 0,
  bonus: 1_000_000,
  grossTotal: 120_000_000,
  pensionContribution: 2_400_000,
  zakat: 0,
  withholdingDate: '2026-12-31',
  occupationalExpense: 6_000_000,
  taxableIncome: 48_600_000,
  annualTax: 2_430_000,
  withheldBefore: 1_000_000,
  finalBalance: 1_430_000,
  slipFinalTax: 1_430_000,
  warnings: [{ code: 'bpjs_pending', message: 'Rincian BPJS belum lengkap.' }],
};

const report: Bpa1Report = {
  year: 2026,
  rows: [row],
  pending: [{
    employeeId: 'emp-2', name: 'Budi Santoso', period: '2026_12', reason: 'identity_invalid', message: 'NIK harus 16 digit.',
  }],
  identity: { active: 2, nikReady: 1, npwpFilled: 0, issues: [] },
  defaultedLabels: [{ label: 'Seminar Nasional', amount: 400_000, employees: 1 }],
  totals: { employees: 1, grossTotal: 120_000_000, annualTax: 2_430_000, withheldBefore: 1_000_000, finalBalance: 1_430_000 },
};

test('buildBpa1Workbook has the converter DATA sheet, a check sheet and notes', () => {
  const { workbook, filename } = buildBpa1Workbook({ report, withholder });
  assert.equal(filename, 'BPA1_Tahun_Pajak_2026.xlsx');
  assert.deepEqual(workbook.SheetNames, ['DATA', 'PEMERIKSAAN', 'CATATAN']);
});

test('DATA sheet follows the DJP converter cell layout', () => {
  const { workbook } = buildBpa1Workbook({ report, withholder });
  const sheet = workbook.Sheets.DATA;
  assert.equal(sheet.A1.v, 'NPWP Pemotong');
  assert.equal(sheet.C1.v, '0020075644602000');
  assert.equal(sheet.C1.t, 's', 'a leading zero must survive as text');
  assert.equal(sheet.B3.v, 'Pemberi Kerja Selanjutnya');
  assert.equal(sheet.AB3.v, 'Tanggal Pemotongan');
  assert.equal(BPA1_FIELDS.length, 27);
  assert.equal(sheet.B4.v, 'No');
  assert.equal(sheet.H4.v, '3517101001900001');
  assert.equal(sheet.H4.t, 's', 'NIK stays text so Excel does not round it');
  assert.equal(sheet.N4.v, 118_150_000);
  assert.equal(sheet.AA4.v, '0020075644602000000000');
  assert.equal(sheet.AA4.t, 's');
});

test('the date column holds a real Excel date, shown as YYYY-MM-DD', () => {
  const { workbook } = buildBpa1Workbook({ report, withholder });
  const cell = workbook.Sheets.DATA.AB4;
  assert.equal(cell.t, 'n');
  assert.equal(cell.v, 46_387);
  assert.equal(cell.z, 'yyyy-mm-dd');
});

test('PEMERIKSAAN sheet restates the annual tax and totals it', () => {
  const { workbook } = buildBpa1Workbook({ report, withholder });
  const rows = XLSX.utils.sheet_to_json<unknown[]>(workbook.Sheets.PEMERIKSAAN, { header: 1, defval: '' });
  const header = rows[3] as string[];
  const data = rows[4] as (string | number)[];
  const total = rows[5] as (string | number)[];
  assert.equal(header[0], 'Nama');
  assert.equal(data[0], 'Ahmad Fauzi');
  assert.equal(data[header.indexOf('PKP')], 48_600_000);
  assert.equal(data[header.indexOf('PPh 21 Setahun')], 2_430_000);
  assert.equal(data[header.indexOf('Kurang / (Lebih) Potong')], 1_430_000);
  assert.equal(data[header.indexOf('Catatan')], 'Rincian BPJS belum lengkap.');
  assert.equal(total[0], 'JUMLAH (1 pegawai)');
  assert.equal(total[header.indexOf('Bruto Setahun')], 120_000_000);
});

test('CATATAN lists unknown labels and employees that could not be exported', () => {
  const { workbook } = buildBpa1Workbook({ report, withholder });
  const text = XLSX.utils.sheet_to_json<string[]>(workbook.Sheets.CATATAN, { header: 1, defval: '' })
    .map((line) => line[0])
    .join('\n');
  assert.match(text, /1 pegawai siap diunggah, 1 belum bisa diekspor/);
  assert.match(text, /Seminar Nasional: Rp400\.000 \(1 pegawai\)/);
  assert.match(text, /Budi Santoso: NIK\/NPWP belum valid\. NIK harus 16 digit\./);
});

test('an empty report still builds a workbook', () => {
  const empty: Bpa1Report = {
    year: 2026, rows: [], pending: [], defaultedLabels: [],
    identity: { active: 0, nikReady: 0, npwpFilled: 0, issues: [] },
    totals: { employees: 0, grossTotal: 0, annualTax: 0, withheldBefore: 0, finalBalance: 0 },
  };
  const { workbook } = buildBpa1Workbook({ report: empty, withholder });
  assert.deepEqual(workbook.SheetNames, ['DATA', 'PEMERIKSAAN', 'CATATAN']);
  assert.equal(workbook.Sheets.DATA.B3.v, 'Pemberi Kerja Selanjutnya');
  assert.equal(workbook.Sheets.DATA.B4, undefined);
});
