import { FieldPath, type QueryDocumentSnapshot } from 'firebase-admin/firestore';
import { adminDb } from '@/lib/firebase-admin';
import {
  isSettledPayrollPeriod,
  PAYROLL_HISTORY_START_PERIOD,
  resolveDashboardPeriodRoster,
  type DashboardPayrollPeriod,
  type DashboardRosterEmployee,
  type DashboardRosterSlip,
} from '@/lib/payroll/dashboardRoster';
import { buildDashboardSlipData } from '@/lib/payroll/dashboardSlipData';
import {
  groupDashboardVakasi,
  summarizeDashboardPeriod,
  type DashboardPeriodSummary,
} from '@/lib/payroll/dashboardSummary';
import { readPayrollSlipLedger } from '@/lib/payroll/domain';

/** What `readPayrollSlipLedger` and the tax resolver read; the rest of a slip is audit data. */
const LEDGER_FIELDS = [
  'earnings', 'deductions', 'taxes', 'taxApplied', 'taxMethod', 'ptkpStatus',
  'terCategory', 'terRate', 'pph21Gross', 'finalPph21', 'bpjsContributions',
];
const SLIP_FIELDS = [
  'status', 'employeeCollection', ...LEDGER_FIELDS, ...LEDGER_FIELDS.map(field => `lockedSnapshot.${field}`),
];

type SettledSlips = Record<string, DashboardRosterSlip>;

/**
 * Settled slips already read by this server instance. An entry is used only
 * while every slip of the month still has the write time it was read with, so
 * a correction, unlock or deletion is picked up by the next request.
 */
const settledSlipCache = new Map<string, { fingerprint: string; slips: SettledSlips }>();

function slipFingerprints(keys: readonly QueryDocumentSnapshot[]): Map<string, string> {
  const versions = new Map<string, string[]>();
  for (const doc of keys) {
    const period = doc.id.slice(0, 7);
    const list = versions.get(period) ?? [];
    list.push(`${doc.id}@${doc.updateTime.seconds}.${doc.updateTime.nanoseconds}`);
    versions.set(period, list);
  }
  return new Map([...versions].map(([period, list]) => [period, list.sort().join('|')]));
}

async function loadSettledSlips(period: string, fingerprint: string): Promise<SettledSlips> {
  const cached = settledSlipCache.get(period);
  if (cached?.fingerprint === fingerprint) return cached.slips;

  const snapshot = await adminDb.collection('PayrollSlipStates')
    .where(FieldPath.documentId(), '>=', `${period}_`)
    .where(FieldPath.documentId(), '<', `${period}_\uf8ff`)
    .select(...SLIP_FIELDS)
    .get();
  const slips: SettledSlips = {};
  for (const doc of snapshot.docs) {
    const { lockedSnapshot, ...slip } = readPayrollSlipLedger(doc.data()) as DashboardRosterSlip;
    void lockedSnapshot; // Already applied; keeping it would double the cache.
    slips[doc.id.slice(period.length + 1)] = slip;
  }
  settledSlipCache.set(period, { fingerprint, slips });
  return slips;
}

/**
 * Totals of every settled payroll month (imported months and closed months).
 * Open months are left out: the browser previews those from live inputs.
 */
export async function loadDashboardHistory(): Promise<Record<string, DashboardPeriodSummary>> {
  const [periodSnapshot, slipKeys, loyalisSnapshot, blueSnapshot, vakasiSnapshot] = await Promise.all([
    adminDb.collection('PayrollPeriods').select('attendanceStatus', 'payrollRosterSeal.employeeIds').get(),
    adminDb.collection('PayrollSlipStates').select().get(),
    adminDb.collection('Employees_Loyalis').get(),
    adminDb.collection('Employees_BlueCollar').get(),
    adminDb.collection('VakasiTambahan').select('period', 'eventName', 'eventWorkers', 'sourceKind', 'status').get(),
  ]);

  const payrollPeriods = new Map<string, DashboardPayrollPeriod>(
    periodSnapshot.docs.map(doc => [doc.id.replace('-', '_'), doc.data()]),
  );
  const fingerprints = slipFingerprints(slipKeys.docs);
  const settled = [...new Set([...payrollPeriods.keys(), ...fingerprints.keys()])].filter(period =>
    /^\d{4}_\d{2}$/.test(period) && period >= PAYROLL_HISTORY_START_PERIOD &&
    isSettledPayrollPeriod(period, payrollPeriods.get(period)));

  const employees = (docs: readonly QueryDocumentSnapshot[]) =>
    docs.map(doc => ({ ...doc.data(), id: doc.id }) as DashboardRosterEmployee);
  const loyalisEmployees = employees(loyalisSnapshot.docs);
  const blueEmployees = employees(blueSnapshot.docs);
  const vakasi = groupDashboardVakasi(vakasiSnapshot.docs.map(doc => doc.data()));

  const summaries = await Promise.all(settled.map(async period => {
    const slips = await loadSettledSlips(period, fingerprints.get(period) ?? '');
    const roster = resolveDashboardPeriodRoster({
      period, periodData: payrollPeriods.get(period), loyalisEmployees, blueEmployees, slips,
    });
    const [year, month] = period.split('_').map(Number);
    return summarizeDashboardPeriod({
      period,
      roster,
      vakasiEvents: vakasi[period]?.vakasiEvents ?? [],
      // A settled member always has saved earnings, so no live input is needed.
      slipDataFor: member => buildDashboardSlipData(member.employee, member.collar, member.slip, {
        targetDate: new Date(year, month - 1, 1),
        isClosed: true,
        salaryMatrix: {},
        uraianMap: {},
        vakasiTambahanMap: {},
        vakasiTambahanListMap: {},
        functionalAllowanceMap: {},
        kepangkatanAllowanceMap: {},
        koperasiDeductions: {},
        koperasiSavings: {},
        loyalisPresenceData: null,
      }),
    });
  }));
  return Object.fromEntries(summaries.map(summary => [summary.period, summary]));
}
