import assert from 'node:assert/strict';
import test from 'node:test';
import { livePayrollPeriod } from './livePeriod';

const closed = (...periods: string[]) => (period: string) => periods.includes(period);
const jakarta = (local: string) => new Date(`${local}+07:00`);

test('days 1-5 stay on the previous month only while it is open', () => {
  assert.equal(livePayrollPeriod(jakarta('2026-12-03T10:00:00'), closed()), '2026-11');
  assert.equal(livePayrollPeriod(jakarta('2026-12-03T10:00:00'), closed('2026-11')), '2026-12');
});

test('from the cutoff day the current month is live', () => {
  assert.equal(livePayrollPeriod(jakarta('2026-12-06T00:10:00'), closed()), '2026-12');
});

test('the date is read in Jakarta, not in the server zone', () => {
  // 17:10 UTC on 31 December is already 1 January in Jakarta.
  assert.equal(livePayrollPeriod(new Date('2026-12-31T17:10:00Z'), closed('2026-12')), '2027-01');
});

test('a closed period is never returned', () => {
  assert.equal(livePayrollPeriod(jakarta('2026-12-20T10:00:00'), closed('2026-12')), undefined);
});
