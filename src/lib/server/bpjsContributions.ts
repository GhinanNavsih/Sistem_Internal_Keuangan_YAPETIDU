import { adminDb } from '@/lib/firebase-admin';
import {
  BPJS_CONTRIBUTION_START_PERIOD,
  BPJS_PERIOD_PATTERN,
  type BpjsContributionDetails,
  type BpjsHealthShares,
  type VerifiedBpjsContributions,
} from '@/lib/payroll/bpjsContributionDetails';

export const BPJS_CONTRIBUTION_COLLECTIONS = {
  loyalis: 'Employees_Loyalis',
  pekarya: 'Employees_BlueCollar',
} as const;

export function bpjsContributionQuery(employee: FirebaseFirestore.DocumentReference, period: string) {
  return employee.collection('BpjsContributions')
    .where('effectiveFromPeriod', '>=', BPJS_CONTRIBUTION_START_PERIOD)
    .where('effectiveFromPeriod', '<=', period)
    .orderBy('effectiveFromPeriod', 'desc')
    .limit(1);
}

export function bpjsVerificationRef(employeeId: string, period: string) {
  return adminDb.collection('PayrollBpjsVerifications').doc(period + '_' + employeeId);
}

function amount(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function cents(value: number): number {
  return Math.round(value * 100);
}

export function readBpjsContributionSource(
  snapshot: FirebaseFirestore.QueryDocumentSnapshot | undefined,
  employee: FirebaseFirestore.DocumentReference,
): BpjsContributionDetails | null {
  const data = snapshot?.data();
  if (!snapshot || !data || !BPJS_PERIOD_PATTERN.test(snapshot.id) ||
    data.schemaVersion !== 1 || data.employeeId !== employee.id ||
    data.employeeCollection !== employee.parent.id || data.effectiveFromPeriod !== snapshot.id) return null;

  const labor = data.employmentContributions;
  const jkk = amount(labor?.jkk);
  const jkm = amount(labor?.jkm);
  const jht = amount(labor?.jht?.total);
  const jp = amount(labor?.jp?.total);
  const total = amount(labor?.sourceTotal);
  const employment = jkk !== null && jkm !== null && jht !== null && jp !== null && total !== null &&
    cents(jkk) + cents(jkm) + cents(jht) + cents(jp) === cents(total)
    ? { jkk, jkm, jht, jp, total }
    : null;

  const healthTotal = amount(data.healthContributions?.sourceTotal);
  const estimated = data.healthContributions?.estimatedPpuBreakdown;
  const employer = amount(estimated?.statutoryEmployerShare);
  const employeeShare = amount(estimated?.statutoryEmployeeShare);
  const additionalFamily = amount(estimated?.additionalFamilyShare);
  const healthShares: BpjsHealthShares | null = healthTotal !== null &&
    employer !== null && employeeShare !== null && additionalFamily !== null &&
    cents(employer) + cents(employeeShare) + cents(additionalFamily) === cents(healthTotal)
    ? { employer, employee: employeeShare, additionalFamily }
    : null;

  return {
    effectiveFromPeriod: snapshot.id, employment, healthTotal, healthShares, jkp: 'unknown',
  };
}

export function readBpjsVerification(
  data: FirebaseFirestore.DocumentData | undefined,
  employee: FirebaseFirestore.DocumentReference,
  period: string,
): VerifiedBpjsContributions | null {
  const details = data?.details as VerifiedBpjsContributions | null | undefined;
  if (data?.employeePath !== employee.path || details?.period !== period) return null;
  return details;
}
