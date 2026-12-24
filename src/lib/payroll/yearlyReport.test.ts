import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildYearlyReport } from './yearlyReport';

const slip = (period: string, extra: { label: string; amount: number }[] = []) => ({
  period,
  earnings: [{ label: 'Gaji Pokok', amount: 1_000_000 }, ...extra],
  deductions: [{ label: 'BPJS', amount: 100_000 }],
});

describe('buildYearlyReport', () => {
  it('adds the months up and keeps other years out', () => {
    const report = buildYearlyReport(2026, [slip('2026_03'), slip('2026_01'), slip('2026_02'), slip('2027_01')]);
    assert.ok(report);
    assert.deepEqual(report.months.map((month) => month.name), ['Januari', 'Februari', 'Maret']);
    assert.equal(report.coverage, 'Januari–Maret 2026');
    assert.equal(report.totalEarnings, 3_000_000);
    assert.equal(report.totalDeductions, 300_000);
    assert.equal(report.netReceived, 2_700_000);
    assert.equal(report.averageNet, 900_000);
    assert.deepEqual(report.deductions, [{ group: 'BPJS', amount: 300_000 }]);
  });

  it('names what made the best month stand out, not its largest row', () => {
    const report = buildYearlyReport(2026, [
      slip('2026_01'),
      slip('2026_02', [{ label: 'THR 1447 H - 2026', amount: 800_000 }]),
    ]);
    assert.deepEqual(report?.highest, { name: 'Februari', net: 1_700_000, reason: 'THR & Reward' });
  });

  it('lists months without a final slip inside the covered range only', () => {
    const report = buildYearlyReport(2026, [slip('2026_03'), slip('2026_06')]);
    assert.deepEqual(report?.missingMonths, ['April', 'Mei']);
  });

  it('has no best month for a single slip and no report without slips', () => {
    const report = buildYearlyReport(2026, [slip('2026_05')]);
    assert.equal(report?.coverage, 'Mei 2026');
    assert.equal(report?.highest, null);
    assert.equal(buildYearlyReport(2027, [slip('2026_05')]), null);
  });
});
