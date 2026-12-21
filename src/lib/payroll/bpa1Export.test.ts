import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Bpa1Row } from './bpa1';
import {
  BPA1_FIELDS,
  BPA1_XML_SEQUENCE,
  bpa1ConverterSheet,
  bpa1RowProblems,
  generateBpa1Xml,
  isoDateToExcelSerial,
  resolveBpa1Withholder,
  type Bpa1Withholder,
} from './bpa1Export';

const withholder: Bpa1Withholder = {
  tin: '0020075644602000',
  nitku: '0020075644602000000000',
  name: 'PESANTREN TINGGI DARUL ULUM',
};

const row = (overrides: Partial<Bpa1Row> = {}): Bpa1Row => ({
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
  warnings: [],
  ...overrides,
});

// Copied from the DJP converter "BPA1 Excel to XML.xlsx": DATA sheet, row 3, columns B–AB.
const OFFICIAL_HEADERS = [
  'Pemberi Kerja Selanjutnya', 'Masa Pajak Awal', 'Masa Pajak Akhir', 'Tahun Pajak', 'WNI/WNA', 'No. Paspor',
  'NPWP', 'Status PTKP', 'Posisi', 'Kode Objek Pajak', 'Status Bukti Potong', 'Jumlah Bulan Bekerja', 'Gaji',
  'Opsi Gross Up', 'Tunjangan PPh', 'Tunjangan Lainnya / Lembur', 'Honorarium', 'Asuransi', 'Natura',
  'Tantiem, Bonus, Gratifikasi, THR', 'Iuran Pensiun atau Biaya THT/JHT', 'Zakat', 'Nomor Bukti Potong Sebelumnya',
  'Fasilitas Pajak', 'PPh Pasal 21*', 'ID TKU Pemotong', 'Tanggal Pemotongan',
];

// The order of the converter's XSD (xl/xmlMaps.xml), which an xsd:sequence enforces.
const OFFICIAL_SEQUENCE = [
  'WorkForSecondEmployer', 'TaxPeriodMonthStart', 'TaxPeriodMonthEnd', 'TaxPeriodYear', 'CounterpartOpt',
  'CounterpartPassport', 'CounterpartTin', 'TaxExemptOpt', 'StatusOfWithholding', 'CounterpartPosition',
  'TaxObjectCode', 'NumberOfMonths', 'SalaryPensionJhtTht', 'GrossUpOpt', 'IncomeTaxBenefit', 'OtherBenefit',
  'Honorarium', 'InsurancePaidByEmployer', 'Natura', 'TantiemBonusThr', 'PensionContributionJhtThtFee', 'Zakat',
  'PrevWhTaxSlip', 'TaxCertificate', 'Article21IncomeTax', 'IDPlaceOfBusinessActivity', 'WithholdingDate',
];

describe('BPA1 withholder', () => {
  it('turns a 15-digit NPWP into a 16-digit TIN and derives the NITKU from it', () => {
    const { withholder: result, problems } = resolveBpa1Withholder({
      npwp: '02.007.564.4-602.000', nitku: '', name: ' Pesantren ',
    });
    assert.deepEqual(problems, []);
    assert.deepEqual(result, { tin: '0020075644602000', nitku: '0020075644602000000000', name: 'Pesantren' });
  });

  it('keeps a NITKU the operator typed', () => {
    const { withholder: result } = resolveBpa1Withholder({
      npwp: '0020075644602000', nitku: '0020075644602000000001', name: 'X',
    });
    assert.equal(result?.nitku, '0020075644602000000001');
  });

  it('says what is wrong instead of guessing', () => {
    const { withholder: result, problems } = resolveBpa1Withholder({ npwp: '123', nitku: '45', name: '' });
    assert.equal(result, null);
    assert.ok(problems.some((problem) => problem.includes('NPWP')));
    assert.ok(problems.some((problem) => problem.includes('Nama')));
  });

  it('rejects a NITKU that is not 22 digits', () => {
    const { withholder: result, problems } = resolveBpa1Withholder({
      npwp: '0020075644602000', nitku: '12345', name: 'X',
    });
    assert.equal(result, null);
    assert.deepEqual(problems, ['NITKU pemotong harus 22 digit.']);
  });
});

describe('BPA1 converter layout', () => {
  it('uses the converter headers in the converter order', () => {
    assert.deepEqual(BPA1_FIELDS.map((field) => field.header), OFFICIAL_HEADERS);
  });

  it('writes the XML elements in the XSD order, which is not the column order', () => {
    assert.deepEqual([...BPA1_XML_SEQUENCE], OFFICIAL_SEQUENCE);
    assert.deepEqual(
      [...BPA1_FIELDS.map((field) => field.tag)].sort(),
      [...OFFICIAL_SEQUENCE].sort(),
    );
  });

  it('lays the DATA sheet out like the converter: NPWP Pemotong in C1, header on row 3 from column B', () => {
    const sheet = bpa1ConverterSheet(withholder, [row()]);
    assert.deepEqual(sheet[0], ['NPWP Pemotong', null, '0020075644602000']);
    assert.deepEqual(sheet[1], []);
    assert.equal(sheet[2][0], null);
    assert.deepEqual(sheet[2].slice(1), OFFICIAL_HEADERS);
    assert.equal(sheet[3].length, OFFICIAL_HEADERS.length + 1);
  });

  it('fills one employee per row with the fixed values the converter expects', () => {
    const [, , , data] = bpa1ConverterSheet(withholder, [row()]);
    const byHeader = Object.fromEntries(OFFICIAL_HEADERS.map((header, index) => [header, data[index + 1]]));
    assert.equal(byHeader['Pemberi Kerja Selanjutnya'], 'No');
    assert.equal(byHeader['WNI/WNA'], 'Resident');
    assert.equal(byHeader['No. Paspor'], null);
    assert.equal(byHeader['NPWP'], '3517101001900001');
    assert.equal(byHeader['Kode Objek Pajak'], '21-100-01');
    assert.equal(byHeader['Status Bukti Potong'], 'FullYear');
    assert.equal(byHeader['Jumlah Bulan Bekerja'], 0);
    assert.equal(byHeader['Opsi Gross Up'], 'No');
    assert.equal(byHeader['Tunjangan PPh'], 0);
    assert.equal(byHeader['Fasilitas Pajak'], 'N/A');
    assert.equal(byHeader['PPh Pasal 21*'], 0);
    assert.equal(byHeader['ID TKU Pemotong'], '0020075644602000000000');
    assert.equal(byHeader['Gaji'], 118_150_000);
    assert.equal(byHeader['Tanggal Pemotongan'], 46_387);
  });

  it('converts an ISO date to the Excel serial without a time zone', () => {
    assert.equal(isoDateToExcelSerial('2026-12-31'), 46_387);
    assert.equal(isoDateToExcelSerial('2024-04-30'), 45_412);
  });
});

describe('BPA1 XML', () => {
  const xml = generateBpa1Xml(withholder, [row(), row({ name: 'Siti', tin: '0123456789012000', position: 'Dosen & Peneliti <S2>', status: 'PartialYear', monthStart: 3 })]);

  it('is an A1Bulk document with the withholder TIN', () => {
    assert.ok(xml.startsWith('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<A1Bulk xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">'));
    assert.ok(xml.includes('\t<TIN>0020075644602000</TIN>'));
    assert.equal((xml.match(/<A1>/g) ?? []).length, 2);
    assert.ok(xml.trimEnd().endsWith('</A1Bulk>'));
  });

  it('writes each A1 in the XSD element order', () => {
    const first = xml.slice(xml.indexOf('<A1>'), xml.indexOf('</A1>'));
    const tags = [...first.matchAll(/<(\w+)[ >/]/g)].map((match) => match[1]).filter((tag) => tag !== 'A1');
    assert.deepEqual(tags, OFFICIAL_SEQUENCE);
  });

  it('marks the passport and previous slip as nil', () => {
    assert.ok(xml.includes('<CounterpartPassport xsi:nil="true"/>'));
    assert.ok(xml.includes('<PrevWhTaxSlip xsi:nil="true"/>'));
  });

  it('writes whole-rupiah amounts and the fixed values', () => {
    assert.ok(xml.includes('<SalaryPensionJhtTht>118150000</SalaryPensionJhtTht>'));
    assert.ok(xml.includes('<Article21IncomeTax>0</Article21IncomeTax>'));
    assert.ok(xml.includes('<NumberOfMonths>0</NumberOfMonths>'));
    assert.ok(xml.includes('<StatusOfWithholding>PartialYear</StatusOfWithholding>'));
    assert.ok(xml.includes('<WithholdingDate>2026-12-31</WithholdingDate>'));
    assert.ok(xml.includes('<IDPlaceOfBusinessActivity>0020075644602000000000</IDPlaceOfBusinessActivity>'));
  });

  it('escapes text so a position cannot break the document', () => {
    assert.ok(xml.includes('<CounterpartPosition>Dosen &amp; Peneliti &lt;S2&gt;</CounterpartPosition>'));
  });

  it('never writes a negative amount', () => {
    const negative = generateBpa1Xml(withholder, [row({ salary: -5 })]);
    assert.ok(negative.includes('<SalaryPensionJhtTht>0</SalaryPensionJhtTht>'));
  });
});

describe('BPA1 row checks', () => {
  it('accepts a complete row', () => assert.deepEqual(bpa1RowProblems(row()), []));

  it('refuses what Coretax would refuse', () => {
    assert.ok(bpa1RowProblems(row({ tin: '123' })).length > 0);
    assert.ok(bpa1RowProblems(row({ position: ' ' })).length > 0);
    assert.ok(bpa1RowProblems(row({ withholdingDate: '31/12/2026' })).length > 0);
    assert.ok(bpa1RowProblems(row({ monthStart: 2 })).length > 0); // FullYear needs 1–12
    assert.ok(bpa1RowProblems(row({ zakat: -1 })).length > 0);
    assert.ok(bpa1RowProblems(row({ salary: 1 })).length > 0); // columns no longer add up to the gross
  });
});
