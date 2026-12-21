import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getTerRate } from './payrollTax';
import {
  DEFAULT_NPWP_PEMOTONG,
  generateCoretaxBpmpXml,
  lastDayOfMonthIso,
  prepareBpmpRows,
  resolveCoretaxWithholder,
  resolveCoretaxWithholding,
  type CoretaxBpmpRow,
  type CoretaxExportParams,
} from './coretaxExport';

test('Coretax reads finalized withholding and PTKP from the sealed slip', () => {
  const preview = { earnings: [{ label: 'Gaji Pokok', amount: 9_000_000 }], taxes: [], pph21Gross: 8_900_000 };
  const row = resolveCoretaxWithholding({ ptkp_status: 'TK/0' }, '2026_12', preview, {
    ...preview, status: 'locked', taxMethod: 'ter', ptkpStatus: 'TK/0', terRate: 0,
    lockedSnapshot: {
      earnings: [{ label: 'Gaji Pokok', amount: 8_175_000 }],
      pph21Gross: 8_125_000,
      deductions: [{ label: 'Tabungan', amount: 100_000 }],
      taxes: [{ label: 'Pajak Penghasilan PPh 21 (TER B 1%)', amount: 81_250 }],
      taxMethod: 'ter', ptkpStatus: 'K/2', terCategory: 'B', terRate: 0.01,
    },
  });
  assert.deepEqual(row, {
    ptkp: 'K/2', terCategory: 'B', penghasilanBruto: 8_125_000, pphDipotong: 81_250, tarifPersen: 1,
  });
});

// Fictional people. The grosses and rates are DJP's own sample rows from its BPMP converter.
const sampleRows: CoretaxBpmpRow[] = [
  {
    no: 1, id: 'Loyalis_001', name: 'Contoh Satu Fiktif, S.Pd.',
    nik: '3517101001900001', npwp: '012345678901000', position: 'Staf Administrasi',
    ptkp: 'TK/0', terCategory: 'A', penghasilanBruto: 6_300_001, tarifPersen: 1, pphDipotong: 63_000,
  },
  {
    no: 2, id: 'Loyalis_002', name: "Contoh Dua Fiktif, M.Kom. 'Lab'",
    nik: '', npwp: '098765432109876', position: 'Dosen',
    ptkp: 'K/2', terCategory: 'B', penghasilanBruto: 14_000_000, tarifPersen: 5, pphDipotong: 700_000,
  },
  {
    no: 3, id: 'Loyalis_003', name: 'Contoh Tiga Fiktif, S.E.',
    nik: '3517101001900003', npwp: '', position: '',
    ptkp: 'K/3', terCategory: 'C', penghasilanBruto: 40_000_000, tarifPersen: 15, pphDipotong: 6_000_000,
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
  rows: sampleRows,
};

test('the NIK is the identifier, an NPWP stands in with a leading zero, a blank position becomes Pegawai', () => {
  const prepared = prepareBpmpRows(params);
  assert.deepEqual(prepared.map((entry) => entry.row?.tin), ['3517101001900001', '0098765432109876', '3517101001900003']);
  assert.deepEqual(prepared.map((entry) => entry.row?.position), ['Staf Administrasi', 'Dosen', 'Pegawai']);
  assert.deepEqual(prepared.map((entry) => entry.problems), [[], [], []]);
  assert.deepEqual(prepared.map((entry) => entry.notes), [[], [], []]);
  assert.deepEqual(prepared[0].row, {
    month: 11, year: 2026, tin: '3517101001900001', ptkpStatus: 'TK/0', position: 'Staf Administrasi',
    taxObjectCode: '21-100-01', gross: 6_300_001, rate: 1, withholdingDate: '2026-11-30',
  });
});

test('rows Coretax would refuse are held back with the reason', () => {
  const held = prepareBpmpRows({
    ...params,
    rows: [
      { ...sampleRows[0], nik: '12345', npwp: '' },
      { ...sampleRows[1], penghasilanBruto: 0, tarifPersen: 0, pphDipotong: 0 },
      { ...sampleRows[2], ptkp: 'K/I/1' },
    ],
  });
  assert.ok(held.every((entry) => entry.row === null));
  assert.match(held[0].problems.join(' '), /NIK/);
  assert.match(held[1].problems.join(' '), /lebih dari 0/);
  assert.match(held[2].problems.join(' '), /PTKP/);
  assert.ok(held.every((entry) => entry.notes.length === 0), 'a held row carries no notes');
});

test('a rate off the TER table, or tax that is not gross × rate, is exported but noted', () => {
  const [offTable, offProduct, fine] = prepareBpmpRows({
    ...params,
    rows: [
      { ...sampleRows[0], tarifPersen: 5, pphDipotong: 315_000 },
      { ...sampleRows[1], pphDipotong: 650_000 },
      sampleRows[2],
    ],
  });
  assert.ok(offTable.row && offProduct.row && fine.row, 'noted rows are still exported');
  assert.match(offTable.notes[0], /Tarif 5% berbeda dari tabel TER kategori A \(1%\) untuk bruto Rp6\.300\.001/);
  assert.match(offProduct.notes[0], /PPh pada slip Rp650\.000 berbeda dari bruto × tarif \(Rp700\.000\)/);
  assert.deepEqual(fine.notes, []);
});

test('the withholding date defaults to the last day of the tax month', () => {
  assert.equal(lastDayOfMonthIso(2026, 11), '2026-11-30');
  assert.equal(lastDayOfMonthIso(2026, 12), '2026-12-31');
  assert.equal(lastDayOfMonthIso(2028, 2), '2028-02-29');
  assert.equal(lastDayOfMonthIso(2027, 2), '2027-02-28');
  assert.equal(prepareBpmpRows({ ...params, withholdingDate: '2026-12-05' })[0].row?.withholdingDate, '2026-12-05');
});

test('generateCoretaxBpmpXml writes DJP MmPayrollBulk for the rows Coretax would accept', () => {
  const xml = generateCoretaxBpmpXml({
    ...params,
    rows: [...sampleRows, { ...sampleRows[0], no: 4, nik: '3517101001900009', penghasilanBruto: 0 }],
  });
  assert.ok(xml.includes('<MmPayrollBulk xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">'));
  assert.ok(xml.includes('<TIN>0012345678901000</TIN>'));
  assert.ok(xml.includes('<IDPlaceOfBusinessActivity>0012345678901000000000</IDPlaceOfBusinessActivity>'));
  assert.equal((xml.match(/<MmPayroll>/g) ?? []).length, 3);
  assert.ok(!xml.includes('3517101001900009'), 'the zero-gross row stays out');
  assert.ok(xml.includes('<CounterpartTin>0098765432109876</CounterpartTin>'));
  assert.ok(xml.includes('<Gross>14000000</Gross>'));
  assert.ok(xml.includes('<Rate>15</Rate>'));
  assert.ok(xml.includes('<Position>Pegawai</Position>'));
  // The format this replaced was not DJP's: no such root or tax amount exists in the XSD.
  assert.ok(!/CoretaxDocument|DetailBPMP|PPhDipotong|NamaPemotong/.test(xml));
});

test('the XML is refused without a valid Pemotong or without anyone to report', () => {
  assert.throws(() => generateCoretaxBpmpXml({ ...params, withholderNpwp: '123' }), /NPWP pemotong/);
  assert.throws(() => generateCoretaxBpmpXml({ ...params, rows: [] }), /Tidak ada pegawai/);
  assert.throws(
    () => generateCoretaxBpmpXml({ ...params, rows: [{ ...sampleRows[0], penghasilanBruto: 0 }] }),
    /Tidak ada pegawai/,
  );
});

test('a Pemotong field that is left out takes the default, one that is cleared is a problem', () => {
  const defaults = resolveCoretaxWithholder({});
  assert.equal(defaults.withholder?.tin, `0${DEFAULT_NPWP_PEMOTONG}`);
  assert.equal(defaults.withholder?.nitku, `0${DEFAULT_NPWP_PEMOTONG}000000`);
  assert.equal(resolveCoretaxWithholder({ withholderNpwp: '' }).withholder, null);
  assert.equal(resolveCoretaxWithholder({ withholderName: '  ' }).withholder, null);
});

test('the TER tables reproduce the sample rows of the DJP BPMP converter', () => {
  // [gross, TER A, TER B, TER C] in percent, from the helper columns of the converter's DATA sheet.
  const samples: [number, number, number, number][] = [
    [6_300_001, 1, 0.25, 0],
    [14_000_000, 6, 5, 4],
    [15_000_000, 6, 6, 5],
    [5_700_000, 0.5, 0, 0],
    [6_900_000, 1.25, 0.75, 0.25],
    [40_000_000, 16, 15, 15],
  ];
  const percent = (category: 'A' | 'B' | 'C', gross: number) => Number((getTerRate(category, gross) * 100).toFixed(4));
  for (const [gross, a, b, c] of samples) {
    assert.equal(percent('A', gross), a, `TER A at ${gross}`);
    assert.equal(percent('B', gross), b, `TER B at ${gross}`);
    assert.equal(percent('C', gross), c, `TER C at ${gross}`);
  }
});
