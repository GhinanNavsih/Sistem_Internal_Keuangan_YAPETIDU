import type { firestore } from 'firebase-admin';
import { adminDb } from '@/lib/firebase-admin';
import { buildBpa1Report, parseBpa1Period, type Bpa1Report } from '@/lib/payroll/bpa1';
import { isImmutablePayrollStatus, type PayrollSlipStateDocument } from '@/lib/payroll/domain';

/**
 * Reads what the BPA1 report needs: the final-period slips of one tax year,
 * the same employees' earlier slips of that year, and every `Employees_Loyalis`
 * profile (the NIK/NPWP check covers all active Loyalis, not only those with a
 * final slip yet). Read-only. Server-only.
 */
const SLIPS_COLLECTION = 'PayrollSlipStates';
const PROFILES_COLLECTION = 'Employees_Loyalis';
const READ_CHUNK = 300;

/** What the income split needs from an earlier slip; the rest of the ledger stays in Firestore. */
const PRIOR_SLIP_FIELDS = [
  'employeeId', 'period', 'status', 'earnings', 'deductions', 'lockedSnapshot.earnings', 'lockedSnapshot.deductions',
];

const SLIP_ID = /^(\d{4}_\d{2})_(.+)$/;

function readSlip(doc: firestore.DocumentSnapshot): PayrollSlipStateDocument {
  const data = (doc.data() ?? {}) as PayrollSlipStateDocument;
  const match = SLIP_ID.exec(doc.id);
  return {
    ...data,
    employeeId: data.employeeId || match?.[2],
    period: data.period || match?.[1],
  };
}

async function readChunked(
  refs: firestore.DocumentReference[],
  fieldMask?: string[],
): Promise<firestore.DocumentSnapshot[]> {
  const snapshots: firestore.DocumentSnapshot[] = [];
  for (let start = 0; start < refs.length; start += READ_CHUNK) {
    const chunk = refs.slice(start, start + READ_CHUNK);
    snapshots.push(...(fieldMask ? await adminDb.getAll(...chunk, { fieldMask }) : await adminDb.getAll(...chunk)));
  }
  return snapshots;
}

/** Earlier months that count toward the year: from the first month worked up to the one before the final period. */
function earlierMonths(slip: PayrollSlipStateDocument, finalMonth: number): number[] {
  const monthsWorked = slip.finalPph21?.monthsWorked;
  const first = typeof monthsWorked === 'number' && Number.isSafeInteger(monthsWorked) &&
    monthsWorked >= 1 && monthsWorked <= finalMonth
    ? finalMonth - monthsWorked + 1
    : 1;
  const months: number[] = [];
  for (let month = first; month < finalMonth; month += 1) months.push(month);
  return months;
}

export async function loadBpa1Report(year: number): Promise<Bpa1Report> {
  const finalSnapshot = await adminDb.collection(SLIPS_COLLECTION).where('taxMethod', '==', 'pph21_final').get();
  const finalSlips = finalSnapshot.docs.map(readSlip).filter((slip) => parseBpa1Period(slip.period)?.year === year);

  const priorRefs: firestore.DocumentReference[] = [];
  for (const slip of finalSlips) {
    const parts = parseBpa1Period(slip.period);
    if (!parts || !slip.employeeId || !isImmutablePayrollStatus(slip.status)) continue;
    for (const month of earlierMonths(slip, parts.month)) {
      priorRefs.push(adminDb.collection(SLIPS_COLLECTION).doc(`${year}_${String(month).padStart(2, '0')}_${slip.employeeId}`));
    }
  }

  const [profileSnapshot, priorDocs] = await Promise.all([
    adminDb.collection(PROFILES_COLLECTION).get(),
    readChunked(priorRefs, PRIOR_SLIP_FIELDS),
  ]);

  const profiles = new Map<string, unknown>(profileSnapshot.docs.map((doc) => [doc.id, doc.data()]));
  const priorSlips = priorDocs.filter((doc) => doc.exists).map(readSlip);

  return buildBpa1Report({ year, finalSlips, priorSlips, profiles });
}
