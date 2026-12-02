const MONTH_PERIOD_RE = /^(\d{4})-(\d{2})$/;

export interface OpenPeriodSummary {
  period: string;
  startDate: string;
  endDate: string;
}

export type ForwardLeaveDateIssue =
  | 'invalid_date'
  | 'before_previous_month'
  | 'previous_month_closed'
  | 'period_closed';

/** Today's YYYY-MM-DD date in the Asia/Jakarta timezone. */
export function jakartaTodayDate(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

/** Shifts a YYYY-MM period string by `offsetMonths` calendar months. */
export function shiftMonthPeriod(period: string, offsetMonths: number): string {
  const match = MONTH_PERIOD_RE.exec(period);
  if (!match || !Number.isInteger(offsetMonths)) {
    throw new Error('Periode wajib menggunakan format YYYY-MM.');
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const shifted = new Date(Date.UTC(year, month - 1 + offsetMonths, 1));
  return `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** First and last YYYY-MM-DD calendar date of a YYYY-MM period. */
export function monthDateBounds(period: string): { startDate: string; endDate: string } {
  const match = MONTH_PERIOD_RE.exec(period);
  if (!match) {
    throw new Error('Periode wajib menggunakan format YYYY-MM.');
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return {
    startDate: `${period}-01`,
    endDate: `${period}-${String(lastDay).padStart(2, '0')}`,
  };
}

/**
 * Allowed months for past/current-only workflows (Izin Sakit, Dinas Luar):
 * always the current month, plus the immediately preceding month ONLY when
 * that payroll period is still open. Older months are never included.
 */
export function fixedLeaveAllowedMonths(input: {
  currentMonth: string;
  openPeriods: readonly string[];
  includePreviousIfOpen: boolean;
}): {
  previousMonth: string;
  previousMonthOpen: boolean;
  allowedMonths: Set<string>;
  minDate: string;
  maxDate: string;
} {
  const previousMonth = shiftMonthPeriod(input.currentMonth, -1);
  const previousMonthOpen = input.openPeriods.includes(previousMonth);
  const allowedMonths = new Set<string>([input.currentMonth]);
  if (input.includePreviousIfOpen && previousMonthOpen) {
    allowedMonths.add(previousMonth);
  }
  const earliest = Array.from(allowedMonths).sort()[0];
  return {
    previousMonth,
    previousMonthOpen,
    allowedMonths,
    minDate: monthDateBounds(earliest).startDate,
    maxDate: monthDateBounds(input.currentMonth).endDate,
  };
}

/**
 * Validates dates for forward-capable leaves (Ambil Cuti, Ganti Libur):
 * - Before previous month -> disallowed (`before_previous_month`)
 * - Previous month -> allowed ONLY if that payroll period is still open
 * - Current month onward -> allowed unless that period is known to be closed
 */
export function evaluateForwardLeaveDateWindow(input: {
  leaveDate: string;
  currentMonth: string;
  openPeriods?: readonly string[];
  periodsLoaded: boolean;
  closedPeriods?: readonly string[];
}): {
  allowed: boolean;
  issue: ForwardLeaveDateIssue | null;
  previousMonth: string;
  previousMonthOpen: boolean;
} {
  const previousMonth = shiftMonthPeriod(input.currentMonth, -1);
  const nextMonth = shiftMonthPeriod(input.currentMonth, 1);
  const previousMonthOpen = input.closedPeriods
    ? !input.closedPeriods.includes(previousMonth)
    : Boolean(input.periodsLoaded && input.openPeriods?.includes(previousMonth));

  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.leaveDate)) {
    return { allowed: false, issue: 'invalid_date', previousMonth, previousMonthOpen };
  }

  const targetPeriod = input.leaveDate.slice(0, 7);
  if (targetPeriod < previousMonth) {
    return {
      allowed: false,
      issue: 'before_previous_month',
      previousMonth,
      previousMonthOpen,
    };
  }
  if (targetPeriod === previousMonth && !previousMonthOpen) {
    return {
      allowed: false,
      issue: 'previous_month_closed',
      previousMonth,
      previousMonthOpen,
    };
  }
  if (targetPeriod >= input.currentMonth) {
    const isClosedInClosedList = Boolean(input.closedPeriods?.includes(targetPeriod));
    const isClosedInOpenList = Boolean(
      !input.closedPeriods &&
        input.periodsLoaded &&
        targetPeriod <= nextMonth &&
        !input.openPeriods?.includes(targetPeriod),
    );
    if (isClosedInClosedList || isClosedInOpenList) {
      return {
        allowed: false,
        issue: 'period_closed',
        previousMonth,
        previousMonthOpen,
      };
    }
  }
  return { allowed: true, issue: null, previousMonth, previousMonthOpen };
}

/**
 * Year dropdown choices and input min/max bounds for `PaidLeavePanel`, so
 * December remains selectable in January if December's period is still open.
 */
export function paidLeaveYearRange(input: {
  today: string;
  year: number;
  previousMonthOpen: boolean;
}): {
  yearOptions: number[];
  minDate: string;
  maxDate: string;
  previousMonth: string;
} {
  const currentMonth = input.today.slice(0, 7);
  const previousMonth = shiftMonthPeriod(currentMonth, -1);
  const currentYear = Number(input.today.slice(0, 4));
  const previousYear = Number(previousMonth.slice(0, 4));
  const yearOptions = [
    ...(input.previousMonthOpen && previousYear < currentYear ? [previousYear] : []),
    currentYear,
    currentYear + 1,
  ];

  if (input.year < currentYear) {
    const bounds = monthDateBounds(previousMonth);
    return { yearOptions, minDate: bounds.startDate, maxDate: bounds.endDate, previousMonth };
  }
  if (input.year === currentYear) {
    const minMonth =
      input.previousMonthOpen && previousMonth.startsWith(`${currentYear}-`)
        ? previousMonth
        : currentMonth;
    return {
      yearOptions,
      minDate: monthDateBounds(minMonth).startDate,
      maxDate: `${input.year}-12-31`,
      previousMonth,
    };
  }
  return {
    yearOptions,
    minDate: `${input.year}-01-01`,
    maxDate: `${input.year}-12-31`,
    previousMonth,
  };
}

/**
 * Keeps only open periods starting from the immediately previous payroll period
 * relative to `currentPeriod`.
 */
export function filterOpenPeriodsFromPrevious<T extends Pick<OpenPeriodSummary, 'period'>>(
  openPeriods: readonly T[],
  currentPeriod: string,
): T[] {
  const previousPeriod = shiftMonthPeriod(currentPeriod, -1);
  return openPeriods.filter((item) => item.period >= previousPeriod);
}
