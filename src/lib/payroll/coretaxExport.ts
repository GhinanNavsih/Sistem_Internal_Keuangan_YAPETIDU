/**
 * Monthly PPh Pasal 21 for DJP Coretax: Bukti Pemotongan Bulanan Pegawai Tetap
 * (BPMP, PP No. 58/2023 & PMK No. 168/2023).
 *
 * The file formats themselves, taken from DJP's own converter, live in
 * `bpmpExport.ts`. This module turns the payroll's slips into rows for them and
 * says which rows Coretax would refuse and which deserve a second look.
 */

import { isImmutablePayrollStatus, readPayrollSlipLedger, type MoneyField, type PayrollSlipStateDocument } from './domain';
import {
  BPMP_FALLBACK_POSITION,
  bpmpRowProblems,
  generateBpmpXml,
  resolveBpmpWithholder,
  type BpmpRow,
  type BpmpWithholder,
} from './bpmpExport';
import { resolveEmployeeTin } from './employeeTaxIdentity';
import {
  extractTerCategoryFromTaxes,
  getTerRate,
  isTerCategory,
  resolveEmployeePtkpStatus,
  resolveTerCategory,
  savedTerPtkpStatus,
  sumMoneyFields,
} from './payrollTax';

export interface CoretaxBpmpRow {
  no: number;
  id: string;
  name: string;
  nik: string;
  npwp: string;
  ptkp: string;
  terCategory: 'A' | 'B' | 'C';
  /** The employee's job title ("Posisi"); blank falls back to "Pegawai". */
  position?: string;
  kodeObjekPajak?: string; // Default: '21-100-01' (Pegawai Tetap)
  penghasilanBruto: number;
  tarifPersen: number; // e.g. 1.5 for 1.5%
  pphDipotong: number;
}

export interface CoretaxExportParams {
  periodKey: string;      // e.g. "2026_11" or "2026-11"
  periodLabel: string;    // e.g. "November 2026"
  year: number;           // e.g. 2026
  month: number;          // 1 - 12
  /** ISO date the tax was withheld; the last day of the tax month when left out. */
  withholdingDate?: string;
  withholderNpwp?: string;
  withholderNitku?: string;
  withholderName?: string;
  rows: CoretaxBpmpRow[];
}

export function resolveCoretaxWithholding(
  employee: unknown,
  period: string,
  amounts: { earnings: MoneyField[]; taxes?: MoneyField[]; pph21Gross?: number },
  slip?: PayrollSlipStateDocument,
): Pick<CoretaxBpmpRow, 'ptkp' | 'terCategory' | 'penghasilanBruto' | 'pphDipotong' | 'tarifPersen'> {
  const final = slip && isImmutablePayrollStatus(slip.status) ? readPayrollSlipLedger(slip) : undefined;
  const taxes = final?.taxes ?? amounts.taxes;
  const ptkp = savedTerPtkpStatus(final ?? slip) ?? resolveEmployeePtkpStatus(employee, period);
  const terCategory = isTerCategory(final?.terCategory)
    ? final.terCategory
    : extractTerCategoryFromTaxes(taxes) ?? resolveTerCategory(ptkp);
  const penghasilanBruto = final
    ? final.pph21Gross ?? sumMoneyFields(final.earnings)
    : amounts.pph21Gross ?? slip?.pph21Gross ?? sumMoneyFields(amounts.earnings);
  const pphDipotong = Math.round(sumMoneyFields(taxes));
  const terRate = final?.taxMethod === 'ter' ? final.terRate : undefined;
  const tarifPersen = pphDipotong <= 0 || penghasilanBruto <= 0 ? 0
    : Number(((terRate ?? pphDipotong / penghasilanBruto) * 100).toFixed(2));
  return { ptkp, terCategory, penghasilanBruto, pphDipotong, tarifPersen };
}

export const DEFAULT_KODE_OBJEK_PAJAK_PEGAWAI_TETAP = '21-100-01';
export const DEFAULT_NPWP_PEMOTONG = '020075644602000';
export const DEFAULT_NAMA_PEMOTONG = 'PESANTREN TINGGI DARUL ULUM';
export const DEFAULT_NITKU_PEMOTONG = '0020075644602000000000';

const rupiah = (value: number) => `Rp${Math.round(value).toLocaleString('id-ID')}`;
const percent = (value: number) => `${String(Number(value.toFixed(4))).replace('.', ',')}%`;

/** The Pemotong identity from the export fields; a field that is left out takes the pesantren's default. */
export function resolveCoretaxWithholder(
  params: Pick<CoretaxExportParams, 'withholderNpwp' | 'withholderNitku' | 'withholderName'>,
): { withholder: BpmpWithholder | null; problems: string[] } {
  return resolveBpmpWithholder({
    npwp: params.withholderNpwp ?? DEFAULT_NPWP_PEMOTONG,
    nitku: params.withholderNitku ?? DEFAULT_NITKU_PEMOTONG,
    name: params.withholderName ?? DEFAULT_NAMA_PEMOTONG,
  });
}

/** ISO date of the last day of a tax month. */
export function lastDayOfMonthIso(year: number, month: number): string {
  const day = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export interface PreparedBpmpRow {
  source: CoretaxBpmpRow;
  /** The row as DJP's file takes it; null while `problems` is not empty. */
  row: BpmpRow | null;
  /** What makes Coretax refuse the row, which is then left out of both files. */
  problems: string[];
  /** Worth a look before uploading; the row is still exported. */
  notes: string[];
}

/** Why a row that Coretax would accept still needs a check: a rate off the TER table, or tax that is not gross × rate. */
function bpmpRowNotes(source: CoretaxBpmpRow, gross: number): string[] {
  const expected = Number((getTerRate(source.terCategory, gross) * 100).toFixed(4));
  if (Math.abs(source.tarifPersen - expected) > 0.005) {
    return [`Tarif ${percent(source.tarifPersen)} berbeda dari tabel TER kategori ${source.terCategory} (${percent(expected)}) untuk bruto ${rupiah(gross)}.`];
  }
  const product = gross * source.tarifPersen / 100;
  if (Math.abs(product - source.pphDipotong) >= 1) {
    return [`PPh pada slip ${rupiah(source.pphDipotong)} berbeda dari bruto × tarif (${rupiah(product)}).`];
  }
  return [];
}

/** Turns the slips' rows into DJP's rows, keeping the ones Coretax would refuse apart. */
export function prepareBpmpRows(
  params: Pick<CoretaxExportParams, 'year' | 'month' | 'withholdingDate' | 'rows'>,
): PreparedBpmpRow[] {
  const withholdingDate = params.withholdingDate ?? lastDayOfMonthIso(params.year, params.month);
  return params.rows.map((source) => {
    // DJP's converter asks for the NIK; an NPWP stands in when the NIK is missing or malformed.
    const identity = resolveEmployeeTin({ personal_info: { nik: source.nik, tax_id_npwp: source.npwp } });
    const gross = Math.round(source.penghasilanBruto);
    const row: BpmpRow = {
      month: params.month,
      year: params.year,
      tin: identity?.tin ?? '',
      ptkpStatus: source.ptkp,
      position: source.position?.trim() || BPMP_FALLBACK_POSITION,
      taxObjectCode: source.kodeObjekPajak || DEFAULT_KODE_OBJEK_PAJAK_PEGAWAI_TETAP,
      gross,
      rate: source.tarifPersen,
      withholdingDate,
    };
    const problems = bpmpRowProblems(row);
    return {
      source,
      row: problems.length ? null : row,
      problems,
      notes: problems.length ? [] : bpmpRowNotes(source, gross),
    };
  });
}

/** The `MmPayrollBulk` XML of DJP's BPMP template, for the rows Coretax would accept. */
export function generateCoretaxBpmpXml(params: CoretaxExportParams): string {
  const { withholder, problems } = resolveCoretaxWithholder(params);
  if (!withholder) throw new Error(problems.join(' '));
  const rows = prepareBpmpRows(params).flatMap((entry) => (entry.row ? [entry.row] : []));
  // The XSD wants at least one MmPayroll.
  if (!rows.length) throw new Error('Tidak ada pegawai yang bisa diekspor.');
  return generateBpmpXml(withholder, rows);
}
