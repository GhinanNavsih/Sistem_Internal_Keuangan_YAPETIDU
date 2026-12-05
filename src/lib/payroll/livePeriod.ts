import { PAYROLL_TIME_ZONE } from './domain';
import { resolvePropagationPeriods } from './slipPropagation';

/**
 * "Periode berjalan": the month being compiled today in Jakarta, never a closed
 * one. Before the cutoff day that is the previous month only while it is still
 * open. `undefined` when no such period is open.
 */
export function livePayrollPeriod(
  now: Date,
  isPeriodClosed: (period: string) => boolean,
): string | undefined {
  // The server runs in UTC, so read the calendar date in the payroll zone.
  const [year, month, day] = new Intl.DateTimeFormat('en-CA', {
    timeZone: PAYROLL_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now).split('-').map(Number);
  return resolvePropagationPeriods(new Date(year, month - 1, day), isPeriodClosed)[0];
}
