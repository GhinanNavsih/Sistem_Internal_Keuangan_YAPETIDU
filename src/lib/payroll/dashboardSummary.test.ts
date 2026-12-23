import assert from 'node:assert/strict';
import test from 'node:test';
import type { DashboardPeriodRoster, DashboardRosterMember } from './dashboardRoster';
import {
  combineDashboardSummaries,
  dashboardComparisonPeriods,
  dashboardGroupShares,
  groupDashboardVakasi,
  summarizeDashboardPeriod,
} from './dashboardSummary';

type Rows = [label: string, amount: number][];
const fields = (rows: Rows = []) => rows.map(([label, amount]) => ({ label, amount }));

const loyalis = (id: string, status = 'locked', extra = {}): DashboardRosterMember => ({
  collar: 'loyalis', employee: { id, employment_profile: { department_unit: 'REKTORAT' }, ...extra }, slip: { status } as any,
});
const pekarya = (id: string, status = 'locked'): DashboardRosterMember => ({
  collar: 'pekarya', employee: { id, employment: { jobCategory: 'SOPIR' } }, slip: { status } as any,
});

function month(
  period: string,
  rows: { member: DashboardRosterMember; earnings: Rows; deductions?: Rows; taxes?: Rows }[],
  vakasiEvents: string[] = [],
) {
  const roster: DashboardPeriodRoster = { source: 'saved_slips', closed: true, issues: [], members: rows.map(row => row.member) };
  return summarizeDashboardPeriod({
    period, roster, vakasiEvents,
    slipDataFor: member => {
      const row = rows.find(candidate => candidate.member === member)!;
      return { earnings: fields(row.earnings), deductions: fields(row.deductions), taxes: fields(row.taxes) };
    },
  });
}

const january = month('2026_01', [
  { member: loyalis('L1'), earnings: [['Gaji Pokok', 1000]], deductions: [['TABUNGAN', 100]] },
  { member: pekarya('P1'), earnings: [['Gaji Pokok', 500]], deductions: [['BPJS', 50]] },
]);
const february = month('2026_02', [
  { member: loyalis('L1'), earnings: [['Gaji Pokok', 1000], ['Wisuda', 300]], deductions: [['Tabungan', 100]], taxes: [['PPh 21', 20]] },
  { member: loyalis('L2', 'draft', { conversion: { fromEmployeeId: 'P1', effectivePeriod: '2026-02' } }), earnings: [['Gaji Pokok', 700]] },
], ['Wisuda']);

test('a year is the sum of its months, and net subtracts both potongan and tax', () => {
  const year = combineDashboardSummaries([january, february]);
  assert.equal(year.gross, 3500);
  assert.equal(year.deductions, 250);
  assert.equal(year.tax, 20);
  assert.equal(year.net, 3230);
  const months = [january, february].map(summary => combineDashboardSummaries([summary]));
  assert.equal(months.reduce((sum, item) => sum + item.net, 0), year.net);
});

test('a year counts people once, including a Pekarya who became Loyalis, but counts every slip', () => {
  const year = combineDashboardSummaries([january, february]);
  assert.equal(year.employeeCount, 2);
  assert.equal(year.slipCount, 4);
  assert.equal(year.confirmedCount, 3);
  assert.equal(year.taxedCount, 1);
});

test('collar and group filters only add up their own slips', () => {
  assert.equal(combineDashboardSummaries([january, february], { collar: 'pekarya' }).gross, 500);
  const rektorat = combineDashboardSummaries([january, february], { collar: 'loyalis', group: 'REKTORAT' });
  assert.equal(rektorat.gross, 3000);
  assert.equal(combineDashboardSummaries([january], { collar: 'pekarya', group: 'REKTORAT' }).gross, 0);
});

test('labels that differ only in capitals merge under the latest spelling', () => {
  assert.deepEqual(combineDashboardSummaries([february, january]).deductionRows, { Tabungan: 200, BPJS: 50 });
});

test('an event is Vakasi Tambahan only in the month that paid it', () => {
  const march = month('2026_03', [{ member: loyalis('L1'), earnings: [['Wisuda', 40], ['Struktural: Dekan', 60]] }]);
  assert.deepEqual(combineDashboardSummaries([february, march]).earnings, {
    'Gaji Pokok': 1700, 'Vakasi Tambahan': 300, Wisuda: 40, 'Tunjangan Struktural': 60,
  });
});

test('shares cover the selected collar and add up to 100%', () => {
  const shares = dashboardGroupShares([january, february]);
  assert.deepEqual(shares.map(share => [share.type, share.name, share.value]), [['loyalis', 'REKTORAT', 3000], ['pekarya', 'SOPIR', 500]]);
  assert.equal(Math.round(shares.reduce((sum, share) => sum + share.percentage, 0)), 100);
  assert.equal(dashboardGroupShares([january, february], 'pekarya')[0].percentage, 100);
});

test('a month compares with the month before; a running year with the same months a year earlier', () => {
  const available = ['2026_01', '2026_02', '2027_01'];
  assert.deepEqual(dashboardComparisonPeriods(['2026_02'], false, available), ['2026_01']);
  assert.equal(dashboardComparisonPeriods(['2026_01'], false, available), null);
  assert.deepEqual(dashboardComparisonPeriods(['2027_01'], true, available), ['2026_01']);
  assert.equal(dashboardComparisonPeriods(['2026_01', '2026_02'], true, available), null);
});

test('only payable events with a Loyalis recipient are grouped, by month', () => {
  const byPeriod = groupDashboardVakasi([
    { period: '2026-11', eventName: 'Seminar', status: 'approved', isEndOfMonth: true, eventWorkers: {
      L1: { payGiven: 100 }, P1: { payGiven: 900, employeeCollection: 'Employees_BlueCollar' },
    } },
    { period: '2026-11', eventName: 'Seminar 2', eventWorkers: { L1: { payGiven: 50 } } },
    { period: '2026-11', eventName: 'Ditolak', status: 'rejected', eventWorkers: { L1: { payGiven: 999 } } },
    { eventName: 'Tanpa periode', eventWorkers: { L1: { payGiven: 999 } } },
  ]);
  assert.deepEqual(Object.keys(byPeriod), ['2026_11']);
  assert.deepEqual(byPeriod['2026_11'].vakasiTambahanMap, { L1: 150 });
  assert.deepEqual(byPeriod['2026_11'].vakasiEvents, ['Seminar', 'Seminar 2']);
  assert.equal(byPeriod['2026_11'].vakasiTambahanListMap.L1.length, 2);
});
