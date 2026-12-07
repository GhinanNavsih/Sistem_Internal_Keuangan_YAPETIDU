import {
  BPJS_CONTRIBUTION_START_PERIOD,
  BPJS_PERIOD_PATTERN,
  totalContributionAmounts,
  type BpjsContributionDetails,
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

export async function loadPeriodBpjsContributions(
  employee: FirebaseFirestore.DocumentReference,
  period: string,
  transaction?: FirebaseFirestore.Transaction,
) {
  if (period < BPJS_CONTRIBUTION_START_PERIOD) return null;
  const query = bpjsContributionQuery(employee, period);
  const result = await (transaction ? transaction.get(query) : query.get());
  return readBpjsContributionSource(result.docs[0], employee);
}

function amount(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

export function readBpjsContributionSource(
  snapshot: FirebaseFirestore.QueryDocumentSnapshot | undefined,
  employee: FirebaseFirestore.DocumentReference,
): BpjsContributionDetails | null {
  const data = snapshot?.data();
  if (!snapshot || !data || !BPJS_PERIOD_PATTERN.test(snapshot.id) ||
    data.schemaVersion !== 1 || data.employeeId !== employee.id ||
    data.employeeCollection !== employee.parent.id || data.effectiveFromPeriod !== snapshot.id) return null;

  if (data.profileDetails) return data.profileDetails as BpjsContributionDetails;

  const labor = data.employmentContributions;
  const amounts = {
    jkk: amount(labor?.jkk),
    jkm: amount(labor?.jkm),
    jht: amount(labor?.jht?.total),
    jp: amount(labor?.jp?.total),
  };
  const total = amount(labor?.sourceTotal);
  const employment = total === totalContributionAmounts(amounts) && total !== null ? { ...amounts, total } : null;

  const healthTotal = amount(data.healthContributions?.sourceTotal);
  const estimated = data.healthContributions?.estimatedPpuBreakdown;
  const shares = {
    employer: amount(estimated?.statutoryEmployerShare),
    employee: amount(estimated?.statutoryEmployeeShare),
    additionalFamily: amount(estimated?.additionalFamilyShare),
  };
  const healthShares = healthTotal === totalContributionAmounts(shares) && healthTotal !== null ? shares : null;

  return { effectiveFromPeriod: snapshot.id, employment, healthTotal, healthShares, jkp: 'unknown' };
}
