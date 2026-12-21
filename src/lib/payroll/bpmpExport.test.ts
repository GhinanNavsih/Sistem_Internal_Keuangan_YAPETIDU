import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BPMP_DATE_COLUMN,
  BPMP_FIELDS,
  BPMP_FIRST_DATA_ROW,
  BPMP_XML_SEQUENCE,
  bpmpConverterSheet,
  bpmpRowProblems,
  generateBpmpXml,
  resolveBpmpWithholder,
  type BpmpRow,
} from './bpmpExport';

// Fictional people and a made-up employer number: never real data in a public repo.
const withholder = { tin: '0012345678901000', nitku: '0012345678901000000000', name: 'LEMBAGA CONTOH' };

const row: BpmpRow = {
  month: 11,
  year: 2026,
  tin: '3517101001900001',
  ptkpStatus: 'K/1',
  position: 'Staf Administrasi',
  taxObjectCode: '21-100-01',
  gross: 6_230_000,
  rate: 0.75,
  withholdingDate: '2026-11-30',
};

test('the converter columns and the XML sequence follow DJP, each in its own order', () => {
  // DJP's "BPMP Excel to XML v.3": the DATA table, left to right.
  assert.deepEqual(BPMP_FIELDS.map((field) => field.header), [
    'Masa Pajak', 'Tahun Pajak', 'Status Pegawai', 'NPWP/NIK/TIN', 'Nomor Passport', 'Status', 'Posisi',
    'Sertifikat/Fasilitas', 'Kode Objek Pajak', 'Penghasilan Kotor', 'Tarif', 'ID TKU', 'Tgl Pemotongan',
  ]);
  assert.deepEqual(BPMP_FIELDS.map((field) => field.tag), [
    'TaxPeriodMonth', 'TaxPeriodYear', 'CounterpartOpt', 'CounterpartTin', 'CounterpartPassport',
    'StatusTaxExemption', 'Position', 'TaxCertificate', 'TaxObjectCode', 'Gross', 'Rate',
    'IDPlaceOfBusinessActivity', 'WithholdingDate',
  ]);
  // The xsd:sequence of MmPayroll in the same converter: the passport precedes the TIN, unlike the columns.
  assert.deepEqual([...BPMP_XML_SEQUENCE], [
    'TaxPeriodMonth', 'TaxPeriodYear', 'CounterpartOpt', 'CounterpartPassport', 'CounterpartTin',
    'StatusTaxExemption', 'Position', 'TaxCertificate', 'TaxObjectCode', 'Gross', 'Rate',
    'IDPlaceOfBusinessActivity', 'WithholdingDate',
  ]);
  assert.deepEqual([...BPMP_XML_SEQUENCE].sort(), BPMP_FIELDS.map((field) => field.tag).sort());
});

test('generateBpmpXml writes the MmPayrollBulk document of DJP template', () => {
  assert.equal(generateBpmpXml(withholder, [row]), [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<MmPayrollBulk xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">',
    '\t<TIN>0012345678901000</TIN>',
    '\t<ListOfMmPayroll>',
    '\t\t<MmPayroll>',
    '\t\t\t<TaxPeriodMonth>11</TaxPeriodMonth>',
    '\t\t\t<TaxPeriodYear>2026</TaxPeriodYear>',
    '\t\t\t<CounterpartOpt>Resident</CounterpartOpt>',
    '\t\t\t<CounterpartPassport xsi:nil="true"/>',
    '\t\t\t<CounterpartTin>3517101001900001</CounterpartTin>',
    '\t\t\t<StatusTaxExemption>K/1</StatusTaxExemption>',
    '\t\t\t<Position>Staf Administrasi</Position>',
    '\t\t\t<TaxCertificate>N/A</TaxCertificate>',
    '\t\t\t<TaxObjectCode>21-100-01</TaxObjectCode>',
    '\t\t\t<Gross>6230000</Gross>',
    '\t\t\t<Rate>0.75</Rate>',
    '\t\t\t<IDPlaceOfBusinessActivity>0012345678901000000000</IDPlaceOfBusinessActivity>',
    '\t\t\t<WithholdingDate>2026-11-30</WithholdingDate>',
    '\t\t</MmPayroll>',
    '\t</ListOfMmPayroll>',
    '</MmPayrollBulk>',
    '',
  ].join('\n'));
});

test('rates are plain decimals, the gross is whole rupiah and text is escaped', () => {
  const xml = generateBpmpXml(withholder, [
    { ...row, rate: 6, gross: 15_000_000.4, position: `Dosen & "Kepala" <Lab> 'A'` },
    { ...row, rate: 0, gross: 3_500_000 },
    { ...row, rate: 1.5 },
  ]);
  assert.equal((xml.match(/<MmPayroll>/g) ?? []).length, 3);
  assert.ok(xml.includes('<Rate>6</Rate>'));
  assert.ok(xml.includes('<Rate>0</Rate>'));
  assert.ok(xml.includes('<Rate>1.5</Rate>'));
  assert.ok(xml.includes('<Gross>15000000</Gross>'));
  assert.ok(xml.includes('<Position>Dosen &amp; &quot;Kepala&quot; &lt;Lab&gt; &apos;A&apos;</Position>'));
  assert.ok(!/\de[+-]\d/.test(xml), 'no exponent notation');
});

test('bpmpRowProblems names what Coretax would refuse', () => {
  assert.deepEqual(bpmpRowProblems(row), []);
  // A nil withholding (rate 0) on a positive gross is allowed by the XSD.
  assert.deepEqual(bpmpRowProblems({ ...row, rate: 0 }), []);
  assert.deepEqual(bpmpRowProblems({ ...row, tin: '012345678901234' }), []);

  const reasons = (patch: Partial<BpmpRow>) => bpmpRowProblems({ ...row, ...patch }).join(' ');
  assert.match(reasons({ tin: '' }), /NIK/);
  assert.match(reasons({ tin: '12345' }), /NIK/);
  assert.match(reasons({ ptkpStatus: 'K/I/1' }), /PTKP/);
  assert.match(reasons({ gross: 0 }), /lebih dari 0/);
  assert.match(reasons({ gross: -5 }), /lebih dari 0/);
  assert.match(reasons({ rate: -1 }), /Tarif/);
  assert.match(reasons({ rate: Number.NaN }), /Tarif/);
  assert.match(reasons({ position: '  ' }), /Posisi/);
  assert.match(reasons({ taxObjectCode: '' }), /objek pajak/);
  assert.match(reasons({ month: 13 }), /Masa pajak/);
  assert.match(reasons({ withholdingDate: '30/11/2026' }), /Tanggal pemotongan tidak valid/);
});

test('the withholding date may not fall before the tax month, but may fall after it', () => {
  assert.match(bpmpRowProblems({ ...row, withholdingDate: '2026-10-31' }).join(' '), /sebelum masa pajak/);
  assert.deepEqual(bpmpRowProblems({ ...row, withholdingDate: '2026-11-01' }), []);
  assert.deepEqual(bpmpRowProblems({ ...row, withholdingDate: '2026-12-05' }), []);
});

test('bpmpConverterSheet follows the converter: TIN in B1, header on row 4, data from row 5', () => {
  const cells = bpmpConverterSheet(withholder, [row]);
  assert.deepEqual(cells[0], ['NPWP Pemotong', '0012345678901000']);
  assert.deepEqual(cells[1], []);
  assert.deepEqual(cells[2], []);
  assert.deepEqual(cells[3], [null, ...BPMP_FIELDS.map((field) => field.header)]);

  const data = cells[BPMP_FIRST_DATA_ROW - 1];
  assert.equal(data[0], null, 'data starts in column B');
  assert.deepEqual(data.slice(1, 5), [11, 2026, 'Resident', '3517101001900001']);
  assert.equal(data[5], null, 'no passport number');
  assert.deepEqual(data.slice(6, 14), [
    'K/1', 'Staf Administrasi', 'N/A', '21-100-01', 6_230_000, 0.75, '0012345678901000000000',
    Date.UTC(2026, 10, 30) / 86_400_000 + 25_569,
  ]);
  assert.equal(BPMP_DATE_COLUMN, 13, 'Tgl Pemotongan is column N');
});

test('the Pemotong identity is the BPA1 one: 15-digit NPWPs get a leading zero', () => {
  const { withholder: resolved, problems } = resolveBpmpWithholder({ npwp: '012345678901000', nitku: '', name: 'LEMBAGA CONTOH' });
  assert.deepEqual(problems, []);
  assert.deepEqual(resolved, withholder);
  assert.ok(resolveBpmpWithholder({ npwp: '123', nitku: '', name: 'X' }).problems.length > 0);
});
