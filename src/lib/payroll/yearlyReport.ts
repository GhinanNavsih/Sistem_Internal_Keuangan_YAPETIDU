import {
  groupYearlySlip,
  type YearlyDeductionGroup,
  type YearlyEarningGroup,
  type YearlySlipGroups,
  type YearlySlipInput,
} from './yearlySlipGroups';

/** The employee's Rekap Penghasilan Tahunan, built from final slips only. */

const MONTHS = [
  'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
  'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember',
];

export interface YearlyReportMonth extends YearlySlipGroups {
  /** 1 to 12. */
  month: number;
  name: string;
}

export interface YearlyReportRow<Group extends string> {
  group: Group;
  amount: number;
}

export interface YearlyReport {
  year: number;
  /** The months the figures cover, e.g. "Januari–November 2026". */
  coverage: string;
  /** Months without a final slip between the first and the last one. */
  missingMonths: string[];
  months: YearlyReportMonth[];
  earnings: YearlyReportRow<YearlyEarningGroup>[];
  deductions: YearlyReportRow<YearlyDeductionGroup>[];
  totalEarnings: number;
  totalDeductions: number;
  tax: number;
  cashPaid: number;
  netReceived: number;
  averageNet: number;
  /** The best month, with the earning that stood out most; null for a single month. */
  highest: { name: string; net: number; reason: YearlyEarningGroup | null } | null;
}

const sumBy = <T>(items: readonly T[], read: (item: T) => number) =>
  items.reduce((total, item) => total + read(item), 0);

function totalRows<Group extends string>(
  parts: readonly Partial<Record<Group, number>>[],
): YearlyReportRow<Group>[] {
  const totals = new Map<Group, number>();
  for (const part of parts) {
    for (const [group, amount] of Object.entries(part) as [Group, number][]) {
      totals.set(group, (totals.get(group) ?? 0) + amount);
    }
  }
  return [...totals]
    .map(([group, amount]) => ({ group, amount }))
    .filter(({ amount }) => amount !== 0)
    .sort((left, right) => right.amount - left.amount);
}

/** The earning furthest above its own average over the other months. */
function standoutEarning(best: YearlyReportMonth, months: readonly YearlyReportMonth[]): YearlyEarningGroup | null {
  const others = months.filter((month) => month !== best);
  let standout: { group: YearlyEarningGroup; excess: number } | null = null;
  for (const [group, amount] of Object.entries(best.earnings) as [YearlyEarningGroup, number][]) {
    const excess = amount - sumBy(others, (month) => month.earnings[group] ?? 0) / others.length;
    if (excess > (standout?.excess ?? 0)) standout = { group, excess };
  }
  return standout?.group ?? null;
}

/** Returns null when the year has no final slip. Slips of other years are ignored. */
export function buildYearlyReport(year: number, slips: readonly YearlySlipInput[]): YearlyReport | null {
  const months = slips
    .map((slip) => ({ slip, match: /^(\d{4})[-_](\d{2})$/.exec(slip.period) }))
    .filter(({ match }) => Number(match?.[1]) === year)
    .map(({ slip, match }): YearlyReportMonth => {
      const month = Number(match?.[2]);
      return { month, name: MONTHS[month - 1], ...groupYearlySlip(slip) };
    })
    .sort((left, right) => left.month - right.month);
  if (months.length === 0) return null;

  const first = months[0];
  const last = months[months.length - 1];
  const present = new Set(months.map(({ month }) => month));
  const netReceived = sumBy(months, (month) => month.netReceived);
  const best = months.reduce((top, month) => (month.netReceived > top.netReceived ? month : top));

  return {
    year,
    coverage: first === last ? `${first.name} ${year}` : `${first.name}–${last.name} ${year}`,
    missingMonths: MONTHS.filter((_, index) =>
      index + 1 > first.month && index + 1 < last.month && !present.has(index + 1)),
    months,
    earnings: totalRows<YearlyEarningGroup>(months.map((month) => month.earnings)),
    deductions: totalRows<YearlyDeductionGroup>(months.map((month) => month.deductions)),
    totalEarnings: sumBy(months, (month) => month.totalEarnings),
    totalDeductions: sumBy(months, (month) => month.totalDeductions),
    tax: sumBy(months, (month) => month.tax),
    cashPaid: sumBy(months, (month) => month.cashPaid),
    netReceived,
    averageNet: Math.round(netReceived / months.length),
    highest: months.length > 1
      ? { name: best.name, net: best.netReceived, reason: standoutEarning(best, months) }
      : null,
  };
}
