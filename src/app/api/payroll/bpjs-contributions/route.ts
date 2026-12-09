import { isDeepStrictEqual } from 'node:util';
import { NextRequest } from 'next/server';
import admin, { adminDb } from '@/lib/firebase-admin';
import {
  BPJS_CONTRIBUTION_START_PERIOD,
  BPJS_PERIOD_PATTERN,
  emptyBpjsContributions,
  totalContributionAmounts,
  type BpjsContributionDetails,
  type BpjsContributionProfile,
} from '@/lib/payroll/bpjsContributionDetails';
import { employeeInPayrollPeriod } from '@/lib/employeeConversion';
import { isImmutablePayrollStatus, readPayrollSlipLedger, validateMoneyFields, type PayrollSlipStateDocument } from '@/lib/payroll/domain';
import { splitSocialAllowanceEarnings } from '@/lib/payroll/bpjsEarnings';
import { recalculateSlipAmounts, savedTerPtkpStatus, usesAutomaticLoyalisTer } from '@/lib/payroll/payrollTax';
import { canEditEmployeeProfiles, canVerifyPayroll, EMPLOYEE_PROFILE_EDITOR_ROLES } from '@/lib/payroll/roles';
import { buildFinancialAuditRecord, newFinancialAuditRef } from '@/lib/server/audit';
import { errorResponse, HttpError, requireAuthenticatedProfile, requireRole } from '@/lib/server/auth';
import { isPeriodClosed, jakartaToday } from '@/lib/server/payrollPeriod';
import {
  BPJS_CONTRIBUTION_COLLECTIONS,
  bpjsContributionQuery,
  readBpjsContributionSource,
} from '@/lib/server/bpjsContributions';

export const dynamic = 'force-dynamic';

function readTarget(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const employeeId = params.get('employeeId') ?? '';
  const collar = params.get('collar');
  const profileView = params.get('view') === 'employee-profile';
  const period = profileView ? jakartaToday().slice(0, 7) : params.get('period') ?? '';
  if (!BPJS_PERIOD_PATTERN.test(period) || !/^[a-zA-Z0-9_-]{1,128}$/.test(employeeId) ||
    (collar !== 'loyalis' && collar !== 'pekarya')) {
    throw new HttpError(400, 'Periode atau pegawai tidak valid.');
  }
  const collection = BPJS_CONTRIBUTION_COLLECTIONS[collar];
  return {
    employee: adminDb.collection(collection).doc(employeeId),
    slip: adminDb.collection('PayrollSlipStates').doc(period.replace('-', '_') + '_' + employeeId),
    collection, collar, period, profileView,
  };
}

function assertPayrollEmployee(target: ReturnType<typeof readTarget>, employee: FirebaseFirestore.DocumentSnapshot) {
  if (!employee.exists || !employeeInPayrollPeriod(target.collection, employee.data()!, target.period)) {
    throw new HttpError(404, 'Pegawai tidak tersedia pada periode payroll ini.');
  }
}

function readProfile(
  target: ReturnType<typeof readTarget>,
  snapshot?: FirebaseFirestore.QueryDocumentSnapshot,
  canConfirmTaxFunding = false,
): BpjsContributionProfile {
  const updated = snapshot?.updateTime;
  return {
    period: target.period,
    details: readBpjsContributionSource(snapshot, target.employee) ?? emptyBpjsContributions(target.period),
    revision: snapshot && updated ? snapshot.id + '/' + updated.seconds + '.' + updated.nanoseconds : null,
    canConfirmTaxFunding,
  };
}

function readAmount(value: unknown): number | null {
  if (value === null) return null;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1_000_000_000 ||
    Math.round(value * 100) / 100 !== value) {
    throw new HttpError(400, 'Masukkan nominal antara 0 dan 1.000.000.000 dengan maksimal dua angka desimal.');
  }
  return value;
}

function readDetails(value: Partial<BpjsContributionDetails> | undefined, period: string): BpjsContributionDetails {
  if (!value || (value.jkp !== 'active' && value.jkp !== 'inactive' && value.jkp !== 'unknown')) {
    throw new HttpError(400, 'Rincian iuran tidak valid.');
  }
  const employment = {
    jkk: readAmount(value.employment?.jkk), jkm: readAmount(value.employment?.jkm),
    jht: readAmount(value.employment?.jht), jp: readAmount(value.employment?.jp),
  };
  const employerPaidRetirement = value.employerPaidRetirement === undefined ? undefined : {
    jht: readAmount(value.employerPaidRetirement?.jht),
    jp: readAmount(value.employerPaidRetirement?.jp),
  };
  for (const key of ['jht', 'jp'] as const) {
    const paid = employerPaidRetirement?.[key];
    const total = employment[key];
    if (paid != null && (total === null || paid > total)) {
      throw new HttpError(400, 'Porsi pemberi kerja yang dikonfirmasi harus sesuai dengan total iuran JHT dan JP.');
    }
  }
  const healthShares = {
    employer: readAmount(value.healthShares?.employer),
    employee: readAmount(value.healthShares?.employee),
    additionalFamily: readAmount(value.healthShares?.additionalFamily),
  };
  const calculatedHealthTotal = totalContributionAmounts(healthShares);
  const healthTotal = calculatedHealthTotal ?? readAmount(value.healthTotal);
  const knownHealthCents = Object.values(healthShares).reduce<number>(
    (total, share) => total + Math.round((share ?? 0) * 100), 0,
  );
  if (healthTotal !== null && Math.round(healthTotal * 100) < knownHealthCents) {
    throw new HttpError(400, 'Total Jaminan Kesehatan tidak boleh lebih kecil dari jumlah porsi yang diisi.');
  }
  return {
    effectiveFromPeriod: period,
    employment: { ...employment, total: totalContributionAmounts(employment) },
    healthShares,
    healthTotal,
    ...(employerPaidRetirement ? { employerPaidRetirement } : {}),
    jkp: value.jkp,
  };
}

function respond(profile: BpjsContributionProfile | { details: BpjsContributionDetails | null }) {
  return Response.json(profile, { headers: { 'Cache-Control': 'private, no-store' } });
}

export async function GET(request: NextRequest) {
  try {
    const actor = await requireAuthenticatedProfile(request);
    const target = readTarget(request);
    const finance = canVerifyPayroll(actor.role);
    const ownPekarya = target.collar === 'pekarya' &&
      (actor.role === 'honorer' || actor.role === 'ketua_shift_satpam') && actor.linkedEmployeeId === target.employee.id;
    if (target.profileView ? !canEditEmployeeProfiles(actor.role) : !finance && !ownPekarya) {
      throw new HttpError(403, 'Anda tidak memiliki akses ke rincian iuran ini.');
    }
    if (target.period < BPJS_CONTRIBUTION_START_PERIOD) return respond({ details: null });

    const [employee, slip] = await adminDb.getAll(target.employee, target.slip);
    if (!target.profileView && isImmutablePayrollStatus(slip.get('status'))) {
      const ledger = readPayrollSlipLedger<PayrollSlipStateDocument>(slip.data()!);
      return respond({ details: ledger.bpjsContributions ?? null });
    }
    assertPayrollEmployee(target, employee);
    const source = await bpjsContributionQuery(target.employee, target.period).get();
    const profile = readProfile(target, source.docs[0], finance && target.collar === 'loyalis');
    return respond(target.profileView ? profile : { details: profile.details });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const actor = await requireAuthenticatedProfile(request);
    requireRole(actor, EMPLOYEE_PROFILE_EDITOR_ROLES);
    const target = readTarget(request);
    const body = await request.json().catch(() => null);
    if (!target.profileView || target.period < BPJS_CONTRIBUTION_START_PERIOD || body?.period !== target.period ||
      (body.revision !== null && typeof body.revision !== 'string')) {
      throw new HttpError(400, 'Periode atau versi rincian iuran tidak valid. Muat ulang data karyawan.');
    }
    const canConfirmTaxFunding = canVerifyPayroll(actor.role) && target.collar === 'loyalis';
    if (body.details?.employerPaidRetirement !== undefined && !canConfirmTaxFunding) {
      throw new HttpError(403, 'Hanya petugas payroll yang dapat mengonfirmasi porsi pemberi kerja untuk pajak Loyalis.');
    }
    const audit = newFinancialAuditRef();
    const ref = target.employee.collection('BpjsContributions').doc(target.period);

    await adminDb.runTransaction(async (tx) => {
      const [employee, period, slip] = await tx.getAll(
        target.employee, adminDb.collection('PayrollPeriods').doc(target.period), target.slip,
      );
      assertPayrollEmployee(target, employee);
      const eligible = await tx.get(bpjsContributionQuery(target.employee, target.period));
      const existing = eligible.docs[0];
      const before = readProfile(target, existing);
      const details = readDetails({
        ...body.details,
        employerPaidRetirement: body.details?.employerPaidRetirement ?? before.details.employerPaidRetirement,
      }, target.period);
      if (existing?.id === target.period && isDeepStrictEqual(existing.get('profileDetails'), details)) return;
      if (before.revision !== body.revision) {
        throw new HttpError(409, 'Rincian iuran telah berubah. Muat ulang data karyawan sebelum menyimpan.');
      }
      const taxFundingChanged = !isDeepStrictEqual(before.details.employerPaidRetirement, details.employerPaidRetirement);
      const draft = slip.data() as PayrollSlipStateDocument | undefined;
      if (taxFundingChanged && draft?.status === 'draft' && !isPeriodClosed(period.data()) &&
          target.collar === 'loyalis' && usesAutomaticLoyalisTer(target.period)) {
        const earnings = splitSocialAllowanceEarnings(validateMoneyFields(draft.earnings, 'earnings'), details);
        const deductions = validateMoneyFields(draft.deductions, 'deductions');
        const amounts = recalculateSlipAmounts(draft, earnings, deductions, {
          employee: employee.data(), period: target.period, ptkpStatus: savedTerPtkpStatus(draft), bpjs: details,
        });
        const updated = {
          ...amounts,
          bpjsContributions: { ...details, period: target.period },
          revision: Number(draft.revision || 0) + 1,
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
          updatedBy: actor.uid,
        };
        tx.update(target.slip, updated);
        tx.create(newFinancialAuditRef(), buildFinancialAuditRecord(actor, {
          action: 'UPDATE_LOYALIS_PPH21_BPJS',
          entityType: 'PayrollSlipState',
          entityId: target.slip.id,
          reason: 'Konfirmasi porsi iuran pemberi kerja untuk PPh 21 Loyalis.',
          before: draft,
          after: { ...draft, ...updated },
        }));
      }
      tx.set(ref, {
        schemaVersion: 1,
        employeeId: target.employee.id,
        employeeCollection: target.collection,
        effectiveFromPeriod: target.period,
        profileDetails: details,
        updatedBy: actor.uid,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      }, { merge: true });
      tx.create(audit, buildFinancialAuditRecord(actor, {
        action: 'UPDATE_EMPLOYEE_BPJS_COMPONENTS',
        entityType: 'EmployeeBpjsContributions',
        entityId: target.employee.id,
        reason: 'Pembaruan rincian iuran pada data karyawan.',
        before: before.details,
        after: details,
        metadata: { employeeCollection: target.collection, period: target.period },
      }));
    });
    const eligible = await bpjsContributionQuery(target.employee, target.period).get();
    return respond(readProfile(target, eligible.docs[0], canConfirmTaxFunding));
  } catch (error) {
    return errorResponse(error);
  }
}
