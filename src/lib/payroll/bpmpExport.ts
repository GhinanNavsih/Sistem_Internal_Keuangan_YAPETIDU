/**
 * The BPMP file formats Coretax takes for the monthly PPh Pasal 21 of permanent
 * employees (Bukti Pemotongan Bulanan Pegawai Tetap), taken from DJP's own
 * "BPMP Excel to XML v.3" converter (updated 17/04/2025) and its XML template
 * (7/11/2024): pajak.go.id, "Template XML dan Converter Excel ke XML",
 * Bupot PPh Pasal 21/26.
 *
 * - `BPMP_FIELDS` lists the converter's DATA columns in their order (column B
 *   onward, NPWP Pemotong in B1, header on row 4, one employee per row from row 5).
 * - `BPMP_XML_SEQUENCE` is the element order of the converter's embedded XSD
 *   (`MmPayrollBulk`). An `xsd:sequence` is strict about order, which differs from
 *   the column order: CounterpartPassport comes before CounterpartTin.
 *
 * The file holds no tax amount. Coretax takes `Gross` and `Rate` (a percentage,
 * 16 for 16%) and works out the PPh 21 itself, so `Rate` must be the TER rate.
 * The Pemotong identity is the one the BPA1 uses.
 */

import { escapeXml, isoDateToExcelSerial, resolveBpa1Withholder } from './bpa1Export';
import type { Bpa1Withholder, Bpa1WithholderInput } from './bpa1Export';

export type BpmpWithholder = Bpa1Withholder;
export type BpmpWithholderInput = Bpa1WithholderInput;
export const resolveBpmpWithholder = resolveBpa1Withholder;

/** "Posisi" is required; this stands in for an employee whose job title is not filled in. */
export const BPMP_FALLBACK_POSITION = 'Pegawai';

/** One employee's monthly withholding, in the terms of DJP's file. */
export interface BpmpRow {
  month: number;
  year: number;
  /** 16-digit NIK, or the NPWP as a TIN (15-digit NPWPs get a leading zero). */
  tin: string;
  ptkpStatus: string;
  position: string;
  taxObjectCode: string;
  /** Whole rupiah. */
  gross: number;
  /** Percent, e.g. 0.75 for 0.75%. */
  rate: number;
  /** ISO date, not earlier than the tax month. */
  withholdingDate: string;
}

type FieldKind = 'text' | 'integer' | 'amount' | 'decimal' | 'nil' | 'date';

export interface BpmpField {
  /** XML element name. */
  tag: string;
  /** Column header in the DJP converter's DATA sheet. */
  header: string;
  kind: FieldKind;
  value: (row: BpmpRow, withholder: BpmpWithholder) => string | number | null;
}

/** The converter's DATA columns, left to right. */
export const BPMP_FIELDS: readonly BpmpField[] = [
  { tag: 'TaxPeriodMonth', header: 'Masa Pajak', kind: 'integer', value: (row) => row.month },
  { tag: 'TaxPeriodYear', header: 'Tahun Pajak', kind: 'integer', value: (row) => row.year },
  { tag: 'CounterpartOpt', header: 'Status Pegawai', kind: 'text', value: () => 'Resident' },
  { tag: 'CounterpartTin', header: 'NPWP/NIK/TIN', kind: 'text', value: (row) => row.tin },
  { tag: 'CounterpartPassport', header: 'Nomor Passport', kind: 'nil', value: () => null },
  { tag: 'StatusTaxExemption', header: 'Status', kind: 'text', value: (row) => row.ptkpStatus },
  { tag: 'Position', header: 'Posisi', kind: 'text', value: (row) => row.position },
  { tag: 'TaxCertificate', header: 'Sertifikat/Fasilitas', kind: 'text', value: () => 'N/A' },
  { tag: 'TaxObjectCode', header: 'Kode Objek Pajak', kind: 'text', value: (row) => row.taxObjectCode },
  { tag: 'Gross', header: 'Penghasilan Kotor', kind: 'amount', value: (row) => row.gross },
  { tag: 'Rate', header: 'Tarif', kind: 'decimal', value: (row) => row.rate },
  { tag: 'IDPlaceOfBusinessActivity', header: 'ID TKU', kind: 'text', value: (_row, withholder) => withholder.nitku },
  { tag: 'WithholdingDate', header: 'Tgl Pemotongan', kind: 'date', value: (row) => row.withholdingDate },
];

/** Element order of the BPMP XSD (`xsd:sequence` of `MmPayroll`). */
export const BPMP_XML_SEQUENCE = [
  'TaxPeriodMonth',
  'TaxPeriodYear',
  'CounterpartOpt',
  'CounterpartPassport',
  'CounterpartTin',
  'StatusTaxExemption',
  'Position',
  'TaxCertificate',
  'TaxObjectCode',
  'Gross',
  'Rate',
  'IDPlaceOfBusinessActivity',
  'WithholdingDate',
] as const;

const FIELD_BY_TAG = new Map(BPMP_FIELDS.map((field) => [field.tag, field]));

const PTKP_OPTIONS = new Set(['TK/0', 'TK/1', 'TK/2', 'TK/3', 'K/0', 'K/1', 'K/2', 'K/3', 'HB/0', 'HB/1', 'HB/2', 'HB/3']);
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** What would make Coretax refuse this row; an exported row has none. */
export function bpmpRowProblems(row: BpmpRow): string[] {
  const problems: string[] = [];
  if (!/^\d{15,16}$/.test(row.tin)) problems.push('NIK (16 digit) atau NPWP (15/16 digit) belum valid.');
  if (!PTKP_OPTIONS.has(row.ptkpStatus)) problems.push('Status PTKP tidak dikenal Coretax.');
  if (!row.position.trim()) problems.push('Posisi kosong.');
  if (!row.taxObjectCode.trim()) problems.push('Kode objek pajak kosong.');
  const periodValid = Number.isInteger(row.month) && row.month >= 1 && row.month <= 12
    && Number.isInteger(row.year) && row.year >= 2000 && row.year <= 9999;
  if (!periodValid) problems.push('Masa pajak tidak valid.');
  // The XSD's Gross is a decimal strictly above zero.
  if (!Number.isFinite(row.gross) || row.gross <= 0) problems.push('Penghasilan kotor harus lebih dari 0.');
  if (!Number.isFinite(row.rate) || row.rate < 0) problems.push('Tarif tidak valid.');
  if (!ISO_DATE.test(row.withholdingDate)) {
    problems.push('Tanggal pemotongan tidak valid.');
  } else if (periodValid && row.withholdingDate < `${row.year}-${String(row.month).padStart(2, '0')}-01`) {
    // DJP's converter: "Tanggal pemotongan tidak boleh lebih rendah dari masa/tahun pajak".
    problems.push('Tanggal pemotongan tidak boleh sebelum masa pajak.');
  }
  return problems;
}

/** A plain decimal for the XML: 0.75, 1.5, 16 (never an exponent). */
function decimalString(value: number): string {
  return Number.isFinite(value) ? String(Number(value.toFixed(4))) : '0';
}

function xmlValue(field: BpmpField, value: string | number | null): string {
  if (field.kind === 'nil' || value === null) return `<${field.tag} xsi:nil="true"/>`;
  if (field.kind === 'integer') return `<${field.tag}>${Math.round(Number(value))}</${field.tag}>`;
  if (field.kind === 'amount') return `<${field.tag}>${Math.max(0, Math.round(Number(value)))}</${field.tag}>`;
  if (field.kind === 'decimal') return `<${field.tag}>${decimalString(Number(value))}</${field.tag}>`;
  return `<${field.tag}>${escapeXml(String(value))}</${field.tag}>`;
}

/** The `MmPayrollBulk` document Coretax e-Bupot imports under BPMP. */
export function generateBpmpXml(withholder: BpmpWithholder, rows: readonly BpmpRow[]): string {
  const entries = rows.map((row) => {
    const lines = BPMP_XML_SEQUENCE.map((tag) => {
      const field = FIELD_BY_TAG.get(tag)!;
      return `\t\t\t${xmlValue(field, field.value(row, withholder))}`;
    });
    return `\t\t<MmPayroll>\n${lines.join('\n')}\n\t\t</MmPayroll>`;
  });
  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<MmPayrollBulk xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">',
    `\t<TIN>${withholder.tin}</TIN>`,
    '\t<ListOfMmPayroll>',
    ...entries,
    '\t</ListOfMmPayroll>',
    '</MmPayrollBulk>',
    '',
  ].join('\n');
}

/** First data row of the converter's DATA sheet (1-based); the header is on the row above. */
export const BPMP_FIRST_DATA_ROW = 5;

/**
 * The cells of the converter's DATA sheet: NPWP Pemotong in A1/B1, the header on
 * row 4 and one employee per row below it, all starting at column B. Dates are
 * Excel serials; the caller gives that column a date format.
 */
export function bpmpConverterSheet(
  withholder: BpmpWithholder,
  rows: readonly BpmpRow[],
): (string | number | null)[][] {
  return [
    ['NPWP Pemotong', withholder.tin],
    [],
    [],
    [null, ...BPMP_FIELDS.map((field) => field.header)],
    ...rows.map((row) => [
      null,
      ...BPMP_FIELDS.map((field) => {
        const value = field.value(row, withholder);
        if (field.kind === 'date') return isoDateToExcelSerial(String(value));
        return value;
      }),
    ]),
  ];
}

/** Zero-based column of the date field inside `bpmpConverterSheet`. */
export const BPMP_DATE_COLUMN = BPMP_FIELDS.findIndex((field) => field.kind === 'date') + 1;
