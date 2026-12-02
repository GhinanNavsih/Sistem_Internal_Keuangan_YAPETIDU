import assert from 'node:assert/strict';
import test from 'node:test';
import {
  evaluateForwardLeaveDateWindow,
  filterOpenPeriodsFromPrevious,
  fixedLeaveAllowedMonths,
  monthDateBounds,
  paidLeaveYearRange,
  shiftMonthPeriod,
} from './leavePeriodWindow';

test('shiftMonthPeriod and monthDateBounds handle month and year boundaries accurately', () => {
  assert.equal(shiftMonthPeriod('2026-12', -1), '2026-11');
  assert.equal(shiftMonthPeriod('2027-01', -1), '2026-12');
  assert.equal(shiftMonthPeriod('2026-12', 1), '2027-01');
  assert.deepEqual(monthDateBounds('2024-02'), {
    startDate: '2024-02-01',
    endDate: '2024-02-29',
  });
  assert.deepEqual(monthDateBounds('2026-11'), {
    startDate: '2026-11-01',
    endDate: '2026-11-30',
  });
});

test('fixedLeaveAllowedMonths allows only current month plus previous month when open', () => {
  // Older open months like 2026-09 or 2026-10 must not widen the submission window.
  const open = fixedLeaveAllowedMonths({
    currentMonth: '2026-12',
    openPeriods: ['2026-09', '2026-10', '2026-11', '2026-12', '2027-01'],
    includePreviousIfOpen: true,
  });
  assert.equal(open.previousMonth, '2026-11');
  assert.equal(open.previousMonthOpen, true);
  assert.deepEqual(Array.from(open.allowedMonths).sort(), ['2026-11', '2026-12']);
  assert.equal(open.minDate, '2026-11-01');
  assert.equal(open.maxDate, '2026-12-31');

  // When November is closed, even an open October does not unlock past months.
  const closed = fixedLeaveAllowedMonths({
    currentMonth: '2026-12',
    openPeriods: ['2026-10', '2026-12', '2027-01'],
    includePreviousIfOpen: true,
  });
  assert.equal(closed.previousMonthOpen, false);
  assert.deepEqual(Array.from(closed.allowedMonths), ['2026-12']);
  assert.equal(closed.minDate, '2026-12-01');
  assert.equal(closed.maxDate, '2026-12-31');

  // Non-leave correction mode ignores previous month even when open.
  const correctionOnly = fixedLeaveAllowedMonths({
    currentMonth: '2026-12',
    openPeriods: ['2026-11', '2026-12'],
    includePreviousIfOpen: false,
  });
  assert.deepEqual(Array.from(correctionOnly.allowedMonths), ['2026-12']);
});

test('evaluateForwardLeaveDateWindow enforces previous-month-only retrospective leaves', () => {
  const openWindow = {
    currentMonth: '2026-12',
    openPeriods: ['2026-10', '2026-11', '2026-12', '2027-01'],
    periodsLoaded: true,
  };
  assert.equal(evaluateForwardLeaveDateWindow({ ...openWindow, leaveDate: '2026-10-31' }).issue, 'before_previous_month');
  assert.equal(evaluateForwardLeaveDateWindow({ ...openWindow, leaveDate: '2026-11-15' }).allowed, true);
  assert.equal(evaluateForwardLeaveDateWindow({ ...openWindow, leaveDate: '2026-12-05' }).allowed, true);
  assert.equal(evaluateForwardLeaveDateWindow({ ...openWindow, leaveDate: '2027-06-10' }).allowed, true);

  const closedPrev = {
    currentMonth: '2026-12',
    openPeriods: ['2026-12', '2027-01'],
    periodsLoaded: true,
  };
  assert.equal(evaluateForwardLeaveDateWindow({ ...closedPrev, leaveDate: '2026-11-28' }).issue, 'previous_month_closed');
  assert.equal(evaluateForwardLeaveDateWindow({ ...closedPrev, leaveDate: '2026-12-10' }).allowed, true);

  // Explicit closed-periods list (used by Ganti Libur)
  assert.equal(
    evaluateForwardLeaveDateWindow({
      leaveDate: '2026-11-25',
      currentMonth: '2026-12',
      closedPeriods: ['2026-11'],
      periodsLoaded: true,
    }).issue,
    'previous_month_closed',
  );
  assert.equal(
    evaluateForwardLeaveDateWindow({
      leaveDate: '2026-11-25',
      currentMonth: '2026-12',
      closedPeriods: ['2026-10'],
      periodsLoaded: true,
    }).allowed,
    true,
  );
});

test('paidLeaveYearRange exposes previous year in January only when December is open', () => {
  const janWithOpenDec = paidLeaveYearRange({
    today: '2027-01-03',
    year: 2026,
    previousMonthOpen: true,
  });
  assert.deepEqual(janWithOpenDec.yearOptions, [2026, 2027, 2028]);
  assert.equal(janWithOpenDec.minDate, '2026-12-01');
  assert.equal(janWithOpenDec.maxDate, '2026-12-31');

  const janWithClosedDec = paidLeaveYearRange({
    today: '2027-01-03',
    year: 2027,
    previousMonthOpen: false,
  });
  assert.deepEqual(janWithClosedDec.yearOptions, [2027, 2028]);
  assert.equal(janWithClosedDec.minDate, '2027-01-01');

  const decWithOpenNov = paidLeaveYearRange({
    today: '2026-12-02',
    year: 2026,
    previousMonthOpen: true,
  });
  assert.deepEqual(decWithOpenNov.yearOptions, [2026, 2027]);
  assert.equal(decWithOpenNov.minDate, '2026-11-01');
  assert.equal(decWithOpenNov.maxDate, '2026-12-31');
});

test('filterOpenPeriodsFromPrevious drops stale open periods older than last month', () => {
  const filtered = filterOpenPeriodsFromPrevious(
    [
      { period: '2026-09' },
      { period: '2026-10' },
      { period: '2026-11' },
      { period: '2026-12' },
      { period: '2027-01' },
    ],
    '2026-12',
  );
  assert.deepEqual(
    filtered.map((item) => item.period),
    ['2026-11', '2026-12', '2027-01'],
  );
});
