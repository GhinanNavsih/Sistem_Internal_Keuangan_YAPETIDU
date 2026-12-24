import { socialEarningGroup } from './bpjsEarnings';
import type { MoneyField } from './domain';

/**
 * Groups a final slip's rows for the employee's yearly report.
 *
 * January to May 2026 slips keep the labels of the old Excel files, so one item
 * can have several names across the year. This only maps names for display: slips
 * are never rewritten, and every rupiah on the slip lands in exactly one row.
 * The mapping was confirmed by BAK on 2026-12-24.
 */

export type YearlyEarningGroup =
  | 'Gaji Pokok'
  | 'Tunjangan'
  | 'Presensi & Bonus'
  | 'Lembur & Piket'
  | 'Vakasi, SPJ & Kegiatan'
  | 'THR & Reward'
  | 'BPJS dari Lembaga'
  | 'Koreksi & Lain-lain';

export type YearlyDeductionGroup =
  | 'BPJS'
  | 'Koperasi UNIPDU'
  | 'Koperasi Rochmad'
  | 'Tabungan'
  | 'Tabungan Hari Tua'
  | 'Zakat Infaq Sodaqoh'
  | 'Pinlu/Tagihan'
  | 'Potongan Presensi'
  | 'Koreksi & Lain-lain';

export interface YearlySlipInput {
  /** `YYYY-MM` or `YYYY_MM`. */
  period: string;
  /** Pekarya job category, e.g. `TEKNISI`. */
  jobCategory?: string;
  earnings?: readonly MoneyField[];
  deductions?: readonly MoneyField[];
  taxes?: readonly MoneyField[];
}

export interface YearlySlipGroups {
  earnings: Partial<Record<YearlyEarningGroup, number>>;
  deductions: Partial<Record<YearlyDeductionGroup, number>>;
  /** Tax rows plus the PPh 21 that August to October 2026 slips list under Potongan. */
  tax: number;
  /** Pay already handed over in cash ("GAJI TUNAI"): received, not deducted. */
  cashPaid: number;
  totalEarnings: number;
  totalDeductions: number;
  /** Money the employee received: transfer plus cash. */
  netReceived: number;
}

/** The old files merged Beras with a second item; Beras was always this amount. */
const RICE_ALLOWANCE = 60_000;

const key = (label: string) => label.trim().toLowerCase().replace(/\s+/g, ' ');

const BASE_SALARY = /^(gaji pokok|gapok)$/;
const HOLIDAY_AND_REWARD = /^(thr|tunjangan hari raya|reward)\b/;
const CORRECTION =
  /^(revisi gaji|koreksi (gaji|presensi)|lain ?- ?lain$|distribusi subsidi$|bonus lainnya$|bonus rekomm?endasi$)/;
const OVERTIME_AND_STANDBY = /^(lembur\b|vakasi lembur$|piket$)/;
const ATTENDANCE =
  /^(presensi$|presensi harian$|tambahan presensi$|harian$|vakasi harian$|vakasi harian & lembur$|jum'?at$|jum'?at & libur$|libur$|bonus jum'?at$|finger$|bonus$|bonus (mutlak|finger|presensi|triwulan)\b)/;
const ALLOWANCE =
  /^(t\. ?\S|tunjangan\b|tunj\b|struktural\b|struktur satpam$|kepangkatan$|instruksional$|beras$|subsidi transport\b|transport dosen dan staf$|vak web devt)/;

export function yearlyEarningGroup(
  label: string,
  context: Pick<YearlySlipInput, 'period' | 'jobCategory'>,
): YearlyEarningGroup {
  const name = key(label);
  // Before SPJ had its own row (May 2026), Teknisi SPJ was filed as LEMBUR.
  if (name === 'lembur' && context.jobCategory?.trim().toUpperCase() === 'TEKNISI' &&
    context.period.replace('_', '-') < '2026-05') {
    return 'Vakasi, SPJ & Kegiatan';
  }
  if (BASE_SALARY.test(name)) return 'Gaji Pokok';
  if (HOLIDAY_AND_REWARD.test(name)) return 'THR & Reward';
  if (socialEarningGroup(label) || name === 'bpjs tk & bpjskes') return 'BPJS dari Lembaga';
  if (CORRECTION.test(name)) return 'Koreksi & Lain-lain';
  if (OVERTIME_AND_STANDBY.test(name)) return 'Lembur & Piket';
  if (ATTENDANCE.test(name)) return 'Presensi & Bonus';
  if (ALLOWANCE.test(name)) return 'Tunjangan';
  // SPJ, BLANGKO, and every vakasi event, whose row is named after the event.
  return 'Vakasi, SPJ & Kegiatan';
}

export function yearlyDeductionGroup(label: string): YearlyDeductionGroup | 'tax' | 'cash' {
  const name = key(label);
  if (/^(pph|pajak)\b/.test(name)) return 'tax';
  if (name === 'gaji tunai') return 'cash';
  if (/^bpjs\b/.test(name) || socialEarningGroup(label)) return 'BPJS';
  if (/\brochmad\b/.test(name)) return 'Koperasi Rochmad';
  // The old files give one amount for loan and iuran, so they stay together.
  if (/\bkop(\.|erasi\b)/.test(name)) return 'Koperasi UNIPDU';
  if (/^(tht$|tabungan hari tua)/.test(name)) return 'Tabungan Hari Tua';
  if (name === 'tabungan') return 'Tabungan';
  if (/^(ziz$|zakat)/.test(name)) return 'Zakat Infaq Sodaqoh';
  if (/^pinlu/.test(name)) return 'Pinlu/Tagihan';
  if (/^potongan (bonus )?presensi$/.test(name)) return 'Potongan Presensi';
  return 'Koreksi & Lain-lain';
}

function splitCombinedRice(row: MoneyField): { group: YearlyEarningGroup; amount: number }[] | null {
  const rest: YearlyEarningGroup | null = {
    'tunjangan beras & lain lain': 'Koreksi & Lain-lain' as const,
    'tunjangan beras & bonus jumlah blangko': 'Vakasi, SPJ & Kegiatan' as const,
  }[key(row.label)] ?? null;
  if (!rest) return null;
  const rice = Math.min(row.amount, RICE_ALLOWANCE);
  return [{ group: 'Tunjangan', amount: rice }, { group: rest, amount: row.amount - rice }];
}

export function groupYearlySlip(slip: YearlySlipInput): YearlySlipGroups {
  const result: YearlySlipGroups = {
    earnings: {}, deductions: {}, tax: 0, cashPaid: 0, totalEarnings: 0, totalDeductions: 0, netReceived: 0,
  };
  for (const row of slip.earnings ?? []) {
    if (!row.amount) continue;
    result.totalEarnings += row.amount;
    const parts = splitCombinedRice(row) ?? [{ group: yearlyEarningGroup(row.label, slip), amount: row.amount }];
    for (const { group, amount } of parts) {
      if (amount) result.earnings[group] = (result.earnings[group] ?? 0) + amount;
    }
  }
  for (const row of slip.deductions ?? []) {
    if (!row.amount) continue;
    const group = yearlyDeductionGroup(row.label);
    if (group === 'tax') result.tax += row.amount;
    else if (group === 'cash') result.cashPaid += row.amount;
    else {
      result.totalDeductions += row.amount;
      result.deductions[group] = (result.deductions[group] ?? 0) + row.amount;
    }
  }
  for (const row of slip.taxes ?? []) result.tax += row.amount || 0;
  result.netReceived = result.totalEarnings - result.totalDeductions - result.tax;
  return result;
}
