import { employeeInPayrollPeriod } from '../employeeConversion';
import { PAYROLL_TIME_ZONE } from './domain';

export interface PayrollEmployeeData {
  name?: unknown;
  employment?: { status?: unknown; startDate?: unknown };
  employment_profile?: { date_of_hire?: unknown };
  flags?: { isActive?: unknown; isPayrollEligible?: unknown };
  personal_info?: { name?: unknown; status?: unknown };
  conversion?: unknown;
}

export type PayrollEmployeeCollection =
  | 'Employees_BlueCollar'
  | 'Employees_Loyalis';

export interface PayrollRosterSource {
  id: string;
  data: PayrollEmployeeData;
}

export interface PayrollRosterEntry {
  employeeId: string;
  employeeCollection: PayrollEmployeeCollection;
  name: string;
}

export interface PayrollRosterResult {
  entries: PayrollRosterEntry[];
  duplicateEmployeeIds: string[];
}

/**
 * The YYYY-MM of Mulai Kerja, or '' when it is not filled in. Some stored dates
 * are midnight in Jakarta (17:00 UTC the day before), so the month is read there.
 */
function employmentStartMonth(
  employeeCollection: PayrollEmployeeCollection,
  data: PayrollEmployeeData,
): string {
  const start = employeeCollection === 'Employees_Loyalis'
    ? data.employment_profile?.date_of_hire
    : data.employment?.startDate;
  if (typeof start === 'string') {
    return /^\d{4}-(0[1-9]|1[0-2])-\d{2}/.test(start) ? start.slice(0, 7) : '';
  }
  const date = start instanceof Date
    ? start
    : (start as { toDate?: () => Date } | null | undefined)?.toDate?.();
  if (!date || Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: PAYROLL_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
  }).format(date);
}

/** False only for a month that ends before Mulai Kerja; a blank date never excludes. */
export function hasStartedByPayrollPeriod(
  employeeCollection: PayrollEmployeeCollection,
  data: PayrollEmployeeData,
  period: string,
): boolean {
  return employmentStartMonth(employeeCollection, data) <= period.replace('_', '-');
}

/**
 * With a `period`, the employee must also have started by that month, and a
 * record converted from Pekarya to Loyalis has to be on its own side of the
 * conversion month (see `employeeInPayrollPeriod`).
 */
export function isPayrollEmployeeEligible(
  employeeCollection: PayrollEmployeeCollection,
  data: PayrollEmployeeData,
  period?: string,
): boolean {
  if (period && !(
    employeeInPayrollPeriod(employeeCollection, data, period) &&
    hasStartedByPayrollPeriod(employeeCollection, data, period)
  )) {
    return false;
  }
  if (employeeCollection === 'Employees_Loyalis') {
    return data.personal_info?.status === 'AKTIF';
  }

  return (
    data.employment?.status === 'active' &&
    data.flags?.isActive !== false &&
    data.flags?.isPayrollEligible !== false
  );
}

function payrollEmployeeName(
  employeeCollection: PayrollEmployeeCollection,
  data: PayrollEmployeeData,
): string {
  return String(
    employeeCollection === 'Employees_Loyalis'
      ? data.personal_info?.name || ''
      : data.name || '',
  ).trim();
}

export function buildPayrollRoster(
  blueEmployees: readonly PayrollRosterSource[],
  loyalisEmployees: readonly PayrollRosterSource[],
  period?: string,
): PayrollRosterResult {
  const entries = [
    ...blueEmployees
      .filter(({ data }) =>
        isPayrollEmployeeEligible('Employees_BlueCollar', data, period),
      )
      .map(({ id, data }) => ({
        employeeId: id,
        employeeCollection: 'Employees_BlueCollar' as const,
        name: payrollEmployeeName('Employees_BlueCollar', data),
      })),
    ...loyalisEmployees
      .filter(({ data }) =>
        isPayrollEmployeeEligible('Employees_Loyalis', data, period),
      )
      .map(({ id, data }) => ({
        employeeId: id,
        employeeCollection: 'Employees_Loyalis' as const,
        name: payrollEmployeeName('Employees_Loyalis', data),
      })),
  ].sort((left, right) =>
    left.employeeId.localeCompare(right.employeeId) ||
    left.employeeCollection.localeCompare(right.employeeCollection),
  );

  const counts = new Map<string, number>();
  for (const entry of entries) {
    counts.set(entry.employeeId, (counts.get(entry.employeeId) || 0) + 1);
  }

  return {
    entries,
    duplicateEmployeeIds: Array.from(counts.entries())
      .filter(([, count]) => count > 1)
      .map(([employeeId]) => employeeId)
      .sort(),
  };
}

export function missingPayrollRosterEntries(
  roster: readonly PayrollRosterEntry[],
  slipEmployeeIds: ReadonlySet<string>,
): PayrollRosterEntry[] {
  return roster.filter((entry) => !slipEmployeeIds.has(entry.employeeId));
}
