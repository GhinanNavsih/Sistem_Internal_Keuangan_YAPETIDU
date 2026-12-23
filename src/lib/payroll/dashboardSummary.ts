import { readConversionFromLink } from '../employeeConversion';
import type { DashboardPeriodRoster, DashboardRosterMember } from './dashboardRoster';
import {
  sumSlipFields,
  type DashboardPayrollCollar,
  type DashboardSlipData,
  type DashboardVakasiItem,
} from './dashboardSlipData';
import { isImmutablePayrollStatus } from './domain';
import { isPayableVakasiTambahan, vakasiWorkerCollection } from './vakasiTambahan';

/**
 * Monthly payroll totals for the finance dashboard.
 *
 * Settled months are summarized on the server and open months in the browser,
 * both through `summarizeDashboardPeriod`. Cards, trend, breakdowns, drilldown
 * and the yearly view are all `combineDashboardSummaries` over these months, so
 * the points on the chart always add up to the yearly card.
 */

export interface DashboardGroupSummary {
  collar: DashboardPayrollCollar;
  /** SatKer for Loyalis, job category for Pekarya. */
  name: string;
  gross: number;
  deductions: number;
  tax: number;
  slipCount: number;
  confirmedCount: number;
  /** One id per person; a Pekarya who became Loyalis keeps the Pekarya id. */
  personIds: string[];
  taxedPersonIds: string[];
  earnings: Record<string, number>;
  deductionRows: Record<string, number>;
}

export interface DashboardPeriodSummary {
  period: string;
  source: DashboardPeriodRoster['source'];
  issues: string[];
  groups: DashboardGroupSummary[];
}

export interface DashboardTotals {
  gross: number;
  deductions: number;
  tax: number;
  net: number;
  slipCount: number;
  confirmedCount: number;
  /** Distinct people, so a year counts each employee once. */
  employeeCount: number;
  taxedCount: number;
  earnings: Record<string, number>;
  deductionRows: Record<string, number>;
}

export interface DashboardVakasiInputs {
  vakasiTambahanMap: Record<string, number>;
  vakasiTambahanListMap: Record<string, DashboardVakasiItem[]>;
  vakasiEvents: string[];
}

export function dashboardGroupName(member: DashboardRosterMember): string {
  return (member.collar === 'loyalis'
    ? member.employee.employment_profile?.department_unit
    : member.employee.employment?.jobCategory) || 'LAIN-LAIN';
}

/** Payable Loyalis Vakasi Tambahan, per payroll month (`YYYY_MM`). */
export function groupDashboardVakasi(records: readonly any[]): Record<string, DashboardVakasiInputs> {
  const byPeriod: Record<string, DashboardVakasiInputs> = {};
  for (const data of records) {
    if (!data.period || !isPayableVakasiTambahan(data)) continue;
    const period = String(data.period).replace('-', '_');
    if (!/^\d{4}_\d{2}$/.test(period)) continue;
    const inputs = byPeriod[period] ??= { vakasiTambahanMap: {}, vakasiTambahanListMap: {}, vakasiEvents: [] };
    let hasLoyalisRecipient = false;
    for (const [employeeId, worker] of Object.entries<any>(data.eventWorkers || {})) {
      if (vakasiWorkerCollection(worker) !== 'Employees_Loyalis') continue;
      hasLoyalisRecipient = true;
      const payGiven = worker.payGiven || 0;
      inputs.vakasiTambahanMap[employeeId] = (inputs.vakasiTambahanMap[employeeId] || 0) + payGiven;
      (inputs.vakasiTambahanListMap[employeeId] ??= []).push({
        eventName: data.eventName || '',
        payGiven,
        isEndOfMonth: !!data.isEndOfMonth,
      });
    }
    if (hasLoyalisRecipient && data.eventName) inputs.vakasiEvents.push(data.eventName);
  }
  return byPeriod;
}

export function summarizeDashboardPeriod(input: {
  period: string;
  roster: DashboardPeriodRoster;
  /** That month's events: their slip rows are reported as one Vakasi Tambahan. */
  vakasiEvents: readonly string[];
  slipDataFor: (member: DashboardRosterMember) => DashboardSlipData;
}): DashboardPeriodSummary {
  const events = new Set(input.vakasiEvents);
  const earningLabel = (label: string) => {
    if (label.startsWith('Struktural:')) return 'Tunjangan Struktural';
    return events.has(label) ? 'Vakasi Tambahan' : label;
  };
  const groups = new Map<string, DashboardGroupSummary>();

  for (const member of input.roster.members) {
    const name = dashboardGroupName(member);
    const key = `${member.collar}:${name}`;
    let group = groups.get(key);
    if (!group) {
      group = {
        collar: member.collar, name, gross: 0, deductions: 0, tax: 0, slipCount: 0, confirmedCount: 0,
        personIds: [], taxedPersonIds: [], earnings: {}, deductionRows: {},
      };
      groups.set(key, group);
    }
    const data = input.slipDataFor(member);
    const tax = sumSlipFields(data.taxes);
    const personId = readConversionFromLink(member.employee)?.fromEmployeeId ?? member.employee.id;

    group.gross += sumSlipFields(data.earnings);
    group.deductions += sumSlipFields(data.deductions);
    group.tax += tax;
    group.slipCount++;
    if (isImmutablePayrollStatus(member.slip?.status)) group.confirmedCount++;
    group.personIds.push(personId);
    if (tax > 0) group.taxedPersonIds.push(personId);
    for (const field of data.earnings) {
      const label = earningLabel(field.label || 'Lain-lain');
      group.earnings[label] = (group.earnings[label] || 0) + (field.amount || 0);
    }
    for (const field of data.deductions) {
      const label = field.label || 'Lain-lain';
      group.deductionRows[label] = (group.deductionRows[label] || 0) + (field.amount || 0);
    }
  }

  return {
    period: input.period,
    source: input.roster.source,
    issues: input.roster.issues,
    groups: [...groups.values()],
  };
}

/** Imported slips write some labels in capitals; the latest spelling is shown. */
class LabelTotals {
  private readonly rows = new Map<string, { label: string; amount: number }>();

  add(source: Record<string, number>) {
    for (const [label, amount] of Object.entries(source)) {
      const key = label.trim().replace(/\s+/g, ' ').toLowerCase();
      this.rows.set(key, { label, amount: (this.rows.get(key)?.amount || 0) + amount });
    }
  }

  toRecord(): Record<string, number> {
    return Object.fromEntries([...this.rows.values()].map(row => [row.label, row.amount]));
  }
}

/** Adds up any set of months, optionally for one collar or one group. */
export function combineDashboardSummaries(
  summaries: readonly DashboardPeriodSummary[],
  filter: { collar?: DashboardPayrollCollar; group?: string } = {},
): DashboardTotals {
  const totals = { gross: 0, deductions: 0, tax: 0, slipCount: 0, confirmedCount: 0 };
  const people = new Set<string>();
  const taxedPeople = new Set<string>();
  const earnings = new LabelTotals();
  const deductionRows = new LabelTotals();

  for (const summary of [...summaries].sort((a, b) => a.period.localeCompare(b.period))) {
    for (const group of summary.groups) {
      if (filter.collar && group.collar !== filter.collar) continue;
      if (filter.group !== undefined && group.name !== filter.group) continue;
      totals.gross += group.gross;
      totals.deductions += group.deductions;
      totals.tax += group.tax;
      totals.slipCount += group.slipCount;
      totals.confirmedCount += group.confirmedCount;
      group.personIds.forEach(id => people.add(id));
      group.taxedPersonIds.forEach(id => taxedPeople.add(id));
      earnings.add(group.earnings);
      deductionRows.add(group.deductionRows);
    }
  }

  return {
    ...totals,
    net: totals.gross - totals.deductions - totals.tax,
    employeeCount: people.size,
    taxedCount: taxedPeople.size,
    earnings: earnings.toRecord(),
    deductionRows: deductionRows.toRecord(),
  };
}

/** Gross pay per SatKer / job category over a set of months, largest first. */
export function dashboardGroupShares(
  summaries: readonly DashboardPeriodSummary[],
  collar?: DashboardPayrollCollar,
): { name: string; type: DashboardPayrollCollar; value: number; percentage: number }[] {
  const shares = new Map<string, { name: string; type: DashboardPayrollCollar; value: number }>();
  let total = 0;
  for (const summary of summaries) {
    for (const group of summary.groups) {
      if (collar && group.collar !== collar) continue;
      const key = `${group.collar}:${group.name}`;
      const share = shares.get(key) ?? { name: group.name, type: group.collar, value: 0 };
      share.value += group.gross;
      total += group.gross;
      shares.set(key, share);
    }
  }
  return [...shares.values()]
    .map(share => ({ ...share, percentage: total > 0 ? (share.value / total) * 100 : 0 }))
    .sort((a, b) => b.value - a.value);
}

/**
 * The months a selection is compared with: the previous month, or for a year
 * the same months one year earlier. Null while any of them has no data, so a
 * running year is never compared with a full one.
 */
export function dashboardComparisonPeriods(
  selectedPeriods: readonly string[],
  isYear: boolean,
  availablePeriods: readonly string[],
): string[] | null {
  if (selectedPeriods.length === 0) return null;
  const available = new Set(availablePeriods);
  const comparison = isYear
    ? selectedPeriods.map(period => `${Number(period.slice(0, 4)) - 1}${period.slice(4)}`)
    : [...available].filter(period => period < selectedPeriods[0]).sort().slice(-1);
  return comparison.length > 0 && comparison.every(period => available.has(period)) ? comparison : null;
}
