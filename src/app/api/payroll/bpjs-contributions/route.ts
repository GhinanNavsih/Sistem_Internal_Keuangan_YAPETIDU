import { NextRequest } from 'next/server';
import admin, { adminDb } from '@/lib/firebase-admin';
import {
  BPJS_CONTRIBUTION_START_PERIOD,
  BPJS_PERIOD_PATTERN,
  EMPTY_BPJS_SELECTION,
  reviewVerifiedBpjs,
  type BpjsContributionReview,
  type BpjsVerificationSelection,
} from '@/lib/payroll/bpjsContributionDetails';
import { employeeInPayrollPeriod } from '@/lib/employeeConversion';
import { isImmutablePayrollStatus } from '@/lib/payroll/domain';
import { FINANCE_ROLES } from '@/lib/payroll/roles';
import { buildFinancialAuditRecord, newFinancialAuditRef } from '@/lib/server/audit';
import { errorResponse, HttpError, requireAuthenticatedProfile, requireRole } from '@/lib/server/auth';
import {
  BPJS_CONTRIBUTION_COLLECTIONS,
  bpjsContributionQuery,
  bpjsVerificationRef,
  readBpjsContributionSource,
  readBpjsVerification,
} from '@/lib/server/bpjsContributions';

export const dynamic = 'force-dynamic';

function readTarget(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const period = params.get('period') ?? '';
  const employeeId = params.get('employeeId') ?? '';
  const collar = params.get('collar');
  if (!BPJS_PERIOD_PATTERN.test(period) || !/^[a-zA-Z0-9_-]{1,128}$/.test(employeeId) ||
    (collar !== 'loyalis' && collar !== 'pekarya')) {
    throw new HttpError(400, 'Periode atau pegawai tidak valid.');
  }
  const collection = BPJS_CONTRIBUTION_COLLECTIONS[collar];
  return {
    employee: adminDb.collection(collection).doc(employeeId),
    slip: adminDb.collection('PayrollSlipStates').doc(period.replace('-', '_') + '_' + employeeId),
    verification: bpjsVerificationRef(employeeId, period),
    collection,
    period,
  };
}

function protectedSlip(slip: FirebaseFirestore.DocumentData | undefined): boolean {
  return Boolean(slip && (isImmutablePayrollStatus(slip.status) ||
    slip.status !== 'draft' || slip.lockedAt || slip.lockedSnapshotHash));
}

function assertPayrollEmployee(target: ReturnType<typeof readTarget>, employee: FirebaseFirestore.DocumentSnapshot) {
  if (!employee.exists || !employeeInPayrollPeriod(target.collection, employee.data()!, target.period)) {
    throw new HttpError(404, 'Pegawai tidak tersedia pada periode payroll ini.');
  }
}

function version(snapshot: FirebaseFirestore.DocumentSnapshot | undefined) {
  const updated = snapshot?.updateTime;
  return updated ? updated.seconds + '.' + updated.nanoseconds : '-';
}

function makeReview(
  target: ReturnType<typeof readTarget>,
  source: FirebaseFirestore.QueryDocumentSnapshot | undefined,
  verification: FirebaseFirestore.DocumentSnapshot,
): BpjsContributionReview {
  const data = verification.data();
  const verified = readBpjsVerification(data, target.employee, target.period);
  const sourceChanged = Boolean(verified && source && data?.sourceRevision !== version(source));
  return {
    source: readBpjsContributionSource(source, target.employee),
    verified,
    selection: verified && !sourceChanged ? data?.selection ?? EMPTY_BPJS_SELECTION : EMPTY_BPJS_SELECTION,
    revision: source ? version(source) + '/' + version(verification) : null,
    sourceChanged,
  };
}

function readSelection(data: Partial<BpjsVerificationSelection> | null | undefined): BpjsVerificationSelection {
  if (!data || typeof data.employment !== 'boolean' ||
    (data.health !== 'none' && data.health !== 'total' && data.health !== 'shares') ||
    (data.jkp !== 'active' && data.jkp !== 'inactive' && data.jkp !== 'unknown')) {
    throw new HttpError(400, 'Pilih rincian iuran yang sudah dicocokkan dengan tagihan BPJS.');
  }
  return { employment: data.employment, health: data.health, jkp: data.jkp };
}

function respond(review: BpjsContributionReview) {
  return Response.json(review, { headers: { 'Cache-Control': 'private, no-store' } });
}

const emptyReview: BpjsContributionReview = {
  source: null, verified: null, selection: EMPTY_BPJS_SELECTION, revision: null,
};

export async function GET(request: NextRequest) {
  try {
    requireRole(await requireAuthenticatedProfile(request), FINANCE_ROLES);
    const target = readTarget(request);
    if (target.period < BPJS_CONTRIBUTION_START_PERIOD) return respond(emptyReview);
    const [employee, slip, verification] = await adminDb.getAll(target.employee, target.slip, target.verification);
    if (protectedSlip(slip.data())) return respond(emptyReview);
    assertPayrollEmployee(target, employee);
    const source = await bpjsContributionQuery(target.employee, target.period).get();
    return respond(makeReview(target, source.docs[0], verification));
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const actor = await requireAuthenticatedProfile(request);
    requireRole(actor, FINANCE_ROLES);
    const target = readTarget(request);
    const body = await request.json().catch(() => null);
    const selection = readSelection(body?.selection);
    if (target.period < BPJS_CONTRIBUTION_START_PERIOD || typeof body?.revision !== 'string') {
      throw new HttpError(400, 'Periode atau versi rincian iuran tidak valid.');
    }

    const audit = newFinancialAuditRef();
    await adminDb.runTransaction(async (tx) => {
      const [employee, slip, verification] = await tx.getAll(target.employee, target.slip, target.verification);
      if (protectedSlip(slip.data())) throw new HttpError(409, 'Slip terkunci.');
      assertPayrollEmployee(target, employee);
      const matches = await tx.get(bpjsContributionQuery(target.employee, target.period));
      const review = makeReview(target, matches.docs[0], verification);
      if (!review.source || review.revision !== body.revision) {
        throw new HttpError(409, 'Data iuran berubah. Muat ulang rincian sebelum verifikasi.');
      }
      const source = review.source;
      if ((selection.employment && !source.employment) ||
        (selection.health !== 'none' && source.healthTotal === null) ||
        (selection.health === 'shares' && !source.healthShares)) {
        throw new HttpError(400, 'Rincian yang dipilih belum tersedia atau belum sesuai total iuran.');
      }
      const details = reviewVerifiedBpjs(source, target.period, selection);
      tx.set(target.verification, {
        employeePath: target.employee.path,
        period: target.period,
        sourceRevision: version(matches.docs[0]),
        details,
        selection,
        verifiedBy: actor.uid,
        verifiedAt: admin.firestore.FieldValue.serverTimestamp(),
      });
      tx.create(audit, buildFinancialAuditRecord(actor, {
        action: 'VERIFY_BPJS_CONTRIBUTIONS',
        entityType: 'PayrollBpjsVerification',
        entityId: target.verification.id,
        reason: 'Pencocokan rincian iuran dengan tagihan BPJS untuk periode payroll.',
        before: review.verified,
        after: details,
      }));
    });

    const [verification, matches] = await Promise.all([
      target.verification.get(), bpjsContributionQuery(target.employee, target.period).get(),
    ]);
    return respond(makeReview(target, matches.docs[0], verification));
  } catch (error) {
    return errorResponse(error);
  }
}
