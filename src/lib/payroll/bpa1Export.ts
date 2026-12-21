/**
 * The BPA1 file formats Coretax takes, taken from DJP's own "BPA1 Excel to XML"
 * converter and its XML template (pajak.go.id, "Template XML dan Converter
 * Excel ke XML", Bukti Pemotongan A1 (BPA1); template dated 2024-11-23).
 *
 * - `BPA1_FIELDS` lists the converter's DATA columns in their order (column B
 *   onward, header on row 3, NPWP Pemotong in C1).
 * - `BPA1_XML_SEQUENCE` is the element order of the converter's embedded XSD.
 *   An `xsd:sequence` is strict about order, which differs from the column
 *   order for Posisi, Kode Objek Pajak and Status Bukti Potong.
 *
 * Coretax computes the annual PPh 21 from these components, so the file holds
 * no tax amount of its own: `PPh Pasal 21*` is filled with 0 as the converter
 * instructs, and the monthly withholding is taken from the BPMP slips already
 * issued in Coretax.
 */

import type { Bpa1Row } from './bpa1';
import { BPA1_TAX_OBJECT_CODE } from './bpa1';
import { digitsOnly, npwpToTin } from './employeeTaxIdentity';

export interface Bpa1Withholder {
  /** 16-digit NPWP of the employer, equal to the NPWP that signs in to Coretax. */
  tin: string;
  /** 22-digit ID TKU (NITKU) of the employer's place of business. */
  nitku: string;
  name: string;
}

export interface Bpa1WithholderInput {
  npwp: string;
  nitku: string;
  name: string;
}

/** Turns what the operator typed into the identifiers the file needs, or says what is wrong. */
export function resolveBpa1Withholder(input: Bpa1WithholderInput): {
  withholder: Bpa1Withholder | null;
  problems: string[];
} {
  const problems: string[] = [];
  const tin = npwpToTin(digitsOnly(input.npwp));
  if (!tin) problems.push('NPWP pemotong harus 15 atau 16 digit.');
  const typedNitku = digitsOnly(input.nitku);
  const nitku = typedNitku || (tin ? `${tin}000000` : '');
  if (nitku && nitku.length !== 22) problems.push('NITKU pemotong harus 22 digit.');
  const name = input.name.trim();
  if (!name) problems.push('Nama pemotong belum diisi.');
  if (!tin || nitku.length !== 22 || !name) return { withholder: null, problems };
  return { withholder: { tin, nitku, name }, problems };
}

type FieldKind = 'text' | 'integer' | 'amount' | 'nil' | 'date';

export interface Bpa1Field {
  /** XML element name. */
  tag: string;
  /** Column header in the DJP converter's DATA sheet. */
  header: string;
  kind: FieldKind;
  value: (row: Bpa1Row, withholder: Bpa1Withholder) => string | number | null;
}

/** The converter's DATA columns, left to right. */
export const BPA1_FIELDS: readonly Bpa1Field[] = [
  { tag: 'WorkForSecondEmployer', header: 'Pemberi Kerja Selanjutnya', kind: 'text', value: () => 'No' },
  { tag: 'TaxPeriodMonthStart', header: 'Masa Pajak Awal', kind: 'integer', value: (row) => row.monthStart },
  { tag: 'TaxPeriodMonthEnd', header: 'Masa Pajak Akhir', kind: 'integer', value: (row) => row.monthEnd },
  { tag: 'TaxPeriodYear', header: 'Tahun Pajak', kind: 'integer', value: (row) => row.taxYear },
  { tag: 'CounterpartOpt', header: 'WNI/WNA', kind: 'text', value: () => 'Resident' },
  { tag: 'CounterpartPassport', header: 'No. Paspor', kind: 'nil', value: () => null },
  { tag: 'CounterpartTin', header: 'NPWP', kind: 'text', value: (row) => row.tin },
  { tag: 'TaxExemptOpt', header: 'Status PTKP', kind: 'text', value: (row) => row.ptkpStatus },
  { tag: 'CounterpartPosition', header: 'Posisi', kind: 'text', value: (row) => row.position },
  { tag: 'TaxObjectCode', header: 'Kode Objek Pajak', kind: 'text', value: () => BPA1_TAX_OBJECT_CODE },
  { tag: 'StatusOfWithholding', header: 'Status Bukti Potong', kind: 'text', value: (row) => row.status },
  // 0 for FullYear and PartialYear; only the "Annualized" status uses it.
  { tag: 'NumberOfMonths', header: 'Jumlah Bulan Bekerja', kind: 'integer', value: () => 0 },
  { tag: 'SalaryPensionJhtTht', header: 'Gaji', kind: 'amount', value: (row) => row.salary },
  { tag: 'GrossUpOpt', header: 'Opsi Gross Up', kind: 'text', value: () => 'No' },
  { tag: 'IncomeTaxBenefit', header: 'Tunjangan PPh', kind: 'amount', value: () => 0 },
  { tag: 'OtherBenefit', header: 'Tunjangan Lainnya / Lembur', kind: 'amount', value: (row) => row.otherBenefit },
  { tag: 'Honorarium', header: 'Honorarium', kind: 'amount', value: (row) => row.honorarium },
  { tag: 'InsurancePaidByEmployer', header: 'Asuransi', kind: 'amount', value: (row) => row.insurance },
  { tag: 'Natura', header: 'Natura', kind: 'amount', value: (row) => row.natura },
  { tag: 'TantiemBonusThr', header: 'Tantiem, Bonus, Gratifikasi, THR', kind: 'amount', value: (row) => row.bonus },
  {
    tag: 'PensionContributionJhtThtFee',
    header: 'Iuran Pensiun atau Biaya THT/JHT',
    kind: 'amount',
    value: (row) => row.pensionContribution,
  },
  { tag: 'Zakat', header: 'Zakat', kind: 'amount', value: (row) => row.zakat },
  { tag: 'PrevWhTaxSlip', header: 'Nomor Bukti Potong Sebelumnya', kind: 'nil', value: () => null },
  { tag: 'TaxCertificate', header: 'Fasilitas Pajak', kind: 'text', value: () => 'N/A' },
  // "DIISI 0": Coretax reads the withholding already done from the BPMP slips.
  { tag: 'Article21IncomeTax', header: 'PPh Pasal 21*', kind: 'amount', value: () => 0 },
  { tag: 'IDPlaceOfBusinessActivity', header: 'ID TKU Pemotong', kind: 'text', value: (_row, withholder) => withholder.nitku },
  { tag: 'WithholdingDate', header: 'Tanggal Pemotongan', kind: 'date', value: (row) => row.withholdingDate },
];

/** Element order of the BPA1 XSD (`xsd:sequence`). */
export const BPA1_XML_SEQUENCE = [
  'WorkForSecondEmployer',
  'TaxPeriodMonthStart',
  'TaxPeriodMonthEnd',
  'TaxPeriodYear',
  'CounterpartOpt',
  'CounterpartPassport',
  'CounterpartTin',
  'TaxExemptOpt',
  'StatusOfWithholding',
  'CounterpartPosition',
  'TaxObjectCode',
  'NumberOfMonths',
  'SalaryPensionJhtTht',
  'GrossUpOpt',
  'IncomeTaxBenefit',
  'OtherBenefit',
  'Honorarium',
  'InsurancePaidByEmployer',
  'Natura',
  'TantiemBonusThr',
  'PensionContributionJhtThtFee',
  'Zakat',
  'PrevWhTaxSlip',
  'TaxCertificate',
  'Article21IncomeTax',
  'IDPlaceOfBusinessActivity',
  'WithholdingDate',
] as const;

const FIELD_BY_TAG = new Map(BPA1_FIELDS.map((field) => [field.tag, field]));

const PTKP_OPTIONS = new Set(['TK/0', 'TK/1', 'TK/2', 'TK/3', 'K/0', 'K/1', 'K/2', 'K/3', 'HB/0', 'HB/1', 'HB/2', 'HB/3']);
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** What would make Coretax refuse this row; an exported row has none. */
export function bpa1RowProblems(row: Bpa1Row): string[] {
  const problems: string[] = [];
  if (!/^\d{15,16}$/.test(row.tin)) problems.push('NIK/NPWP harus 15 atau 16 digit.');
  if (!PTKP_OPTIONS.has(row.ptkpStatus)) problems.push('Status PTKP tidak dikenal Coretax.');
  if (!row.position.trim()) problems.push('Posisi kosong.');
  if (!ISO_DATE.test(row.withholdingDate)) problems.push('Tanggal pemotongan tidak valid.');
  if (row.status === 'FullYear' && (row.monthStart !== 1 || row.monthEnd !== 12)) {
    problems.push('FullYear wajib masa pajak 1–12.');
  }
  if (row.monthStart < 1 || row.monthEnd > 12 || row.monthStart > row.monthEnd) problems.push('Masa pajak tidak valid.');
  const amounts = [
    row.salary, row.otherBenefit, row.honorarium, row.insurance, row.natura, row.bonus,
    row.pensionContribution, row.zakat,
  ];
  if (amounts.some((amount) => !Number.isFinite(amount) || amount < 0)) problems.push('Nominal tidak boleh negatif.');
  const income = row.salary + row.otherBenefit + row.honorarium + row.insurance + row.natura + row.bonus;
  if (income !== row.grossTotal) problems.push('Jumlah kolom penghasilan tidak sama dengan bruto setahun.');
  return problems;
}

export const escapeXml = (value: string) => value
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&apos;');

function xmlValue(field: Bpa1Field, value: string | number | null): string {
  if (field.kind === 'nil' || value === null) return `<${field.tag} xsi:nil="true"/>`;
  if (field.kind === 'amount' || field.kind === 'integer') {
    const number = Math.round(Number(value));
    return `<${field.tag}>${field.kind === 'amount' ? Math.max(0, number) : number}</${field.tag}>`;
  }
  return `<${field.tag}>${escapeXml(String(value))}</${field.tag}>`;
}

/** The `A1Bulk` document Coretax e-Bupot imports under BP A1. */
export function generateBpa1Xml(withholder: Bpa1Withholder, rows: readonly Bpa1Row[]): string {
  const entries = rows.map((row) => {
    const lines = BPA1_XML_SEQUENCE.map((tag) => {
      const field = FIELD_BY_TAG.get(tag)!;
      return `\t\t\t${xmlValue(field, field.value(row, withholder))}`;
    });
    return `\t\t<A1>\n${lines.join('\n')}\n\t\t</A1>`;
  });
  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<A1Bulk xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">',
    `\t<TIN>${withholder.tin}</TIN>`,
    '\t<ListOfA1>',
    ...entries,
    '\t</ListOfA1>',
    '</A1Bulk>',
    '',
  ].join('\n');
}

/** Excel serial number of an ISO date, independent of the viewer's time zone. */
export function isoDateToExcelSerial(iso: string): number {
  const [year, month, day] = iso.split('-').map(Number);
  return Date.UTC(year, month - 1, day) / 86_400_000 + 25_569;
}

/**
 * The cells of the converter's DATA sheet: NPWP Pemotong in A1/C1, the header on
 * row 3 and one employee per row below it, all starting at column B. Dates are
 * Excel serials; the caller gives that column a date format.
 */
export function bpa1ConverterSheet(
  withholder: Bpa1Withholder,
  rows: readonly Bpa1Row[],
): (string | number | null)[][] {
  return [
    ['NPWP Pemotong', null, withholder.tin],
    [],
    [null, ...BPA1_FIELDS.map((field) => field.header)],
    ...rows.map((row) => [
      null,
      ...BPA1_FIELDS.map((field) => {
        const value = field.value(row, withholder);
        if (field.kind === 'date') return isoDateToExcelSerial(String(value));
        return value;
      }),
    ]),
  ];
}

/** Zero-based column of the date field inside `bpa1ConverterSheet`. */
export const BPA1_DATE_COLUMN = BPA1_FIELDS.findIndex((field) => field.kind === 'date') + 1;
