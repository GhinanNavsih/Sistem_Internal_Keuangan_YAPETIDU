import { createHash } from 'node:crypto';
import { NextRequest } from 'next/server';
import {
  autoLeaveStateRef,
  markAutoLeaveDirty,
  prepareAutomaticLeaveRefund,
  writeAutomaticLeaveRefund,
} from '@/lib/server/automaticLeavePosting';
import { ensurePekaryaAutoLeave } from '@/lib/server/pekaryaAutoLeave';
import { propagateUraianToDraftSlips } from '@/lib/server/uraianSlipPropagation';
import admin, { adminDb } from '@/lib/firebase-admin';
import { jobCategoryForPayrollPeriod } from '@/lib/payroll/blueCollarCategory';
import { ACTIVITY_REVIEW_ROLES } from '@/lib/payroll/roles';
import {
  activityReportId,
  analyzeSatpamShiftSubmission,
  assertRequestId,
  getRegularSatpamPayType,
  getShiftIsoBounds,
  guardDutyIndexId,
  hasSatpamShiftEnded,
  isImmutablePayrollStatus,
  payrollPeriodForDutyDate,
  SATPAM_POSTS,
  satpamPayTypeIssue,
  satpamRatesForDutyDate,
  satpamRateVersionForDutyDate,
  satpamShiftTimes,
  type SatpamPostId,
  type SatpamShiftName,
  SatpamPayType,
} from '@/lib/payroll/domain';
import { getSatpamShiftForTeam } from '@/utils/satpamRotation';
import { periodCalendarFromData } from '@/lib/payroll/calendar';
import { buildFinancialAuditRecord, newFinancialAuditRef } from '@/lib/server/audit';
import {
  errorResponse,
  HttpError,
  requireAuthenticatedProfile,
  requireRole,
  type AuthenticatedProfile,
} from '@/lib/server/auth';
import {
  assertPeriodAcceptsInput,
  buildPeriodMaterialization,
} from '@/lib/server/payrollPeriod';
import {
  classifySatpamDutyAssignments,
  isSatpamDutyPlanRequired,
  satpamDutyKey,
  satpamDutyPlanId,
  type SatpamDutyPlanDay,
} from '@/lib/payroll/satpamDutyPlan';
import { satpamAttendanceReportType } from '@/lib/payroll/satpamAttendance';
import {
  ensureCurrentSatpamDutyPlans,
  SATPAM_ABSENCE_REQUESTS_COLLECTION,
  SATPAM_DUTY_PLANS_COLLECTION,
  syncSatpamDutyReconciliation,
} from '@/lib/server/satpamDutyPlan';
import {
  ANNUAL_PAID_LEAVE_REQUESTS_COLLECTION,
  annualPaidLeaveDocumentId,
} from '@/lib/server/annualPaidLeave';

import { GANTI_LIBUR_REQUESTS_COLLECTION } from '@/lib/server/gantiLibur';
import { satpamDayPos9, satpamReportRoster } from '@/lib/satpamTeams';

export const dynamic = 'force-dynamic';

type ShiftDecisionAction = 'approve' | 'decline';

interface ShiftDecision {
  reportId: string;
  action: ShiftDecisionAction;
  reason?: string;
}

interface ShiftReviewCommand {
  requestId: string;
  occurrenceId: string;
  reason: string;
  decisions: ShiftDecision[];
  confirmPayClassificationWarnings: boolean;
  confirmCalendarMismatch?: boolean;
}

type PayClassificationWarningKind = 'calendar' | 'assignment';

interface PayClassificationWarningDetail {
  kind: PayClassificationWarningKind;
  reportId: string;
  employeeName: string;
  postId: string;
  dutyDate: string;
  actualPayType: string;
  expectedPayType: string;
}

class PayClassificationWarningError extends HttpError {
  readonly code = 'SATPAM_PAY_CLASSIFICATION_WARNING';

  constructor(readonly warnings: PayClassificationWarningDetail[]) {
    const first = warnings[0];
    super(
      409,
      `Kategori upah ${first?.employeeName || 'petugas'} belum sesuai kalender atau jenis penugasannya. Konfirmasi diperlukan.`,
    );
    this.name = 'PayClassificationWarningError';
  }
}

interface AuditorEditAssignment {
  reportId?: string;
  assignmentKind: 'primary' | 'extra';
  postId: SatpamPostId;
  employeeId: string;
  shiftType: Exclude<SatpamPayType, 'Off-Duty'>;
  coveredEmployeeId?: string;
  overtimeReason?: string;
}

interface AuditorExpectedReport {
  reportId: string;
  status: 'pending' | 'approved' | 'declined';
  employeeId: string;
  shiftType: string;
  coveredEmployeeId: string;
  fee: number;
}

interface AuditorEditCommand {
  requestId: string;
  occurrenceId: string;
  expectedRevision: number;
  dutyDate: string;
  shiftName: SatpamShiftName;
  reason: string;
  assignments: AuditorEditAssignment[];
  expectedReports?: AuditorExpectedReport[];
}

function parseCommand(raw: unknown): ShiftReviewCommand {
  if (!raw || typeof raw !== 'object') {
    throw new HttpError(400, 'Perintah audit shift tidak valid.');
  }
  const value = raw as Partial<ShiftReviewCommand>;
  if (typeof value.requestId !== 'string') {
    throw new HttpError(400, 'requestId wajib diisi.');
  }
  try {
    assertRequestId(value.requestId);
  } catch (error) {
    throw new HttpError(400, error instanceof Error ? error.message : 'requestId tidak valid.');
  }
  if (
    typeof value.occurrenceId !== 'string' ||
    !/^[A-Za-z0-9_-]{1,180}$/.test(value.occurrenceId)
  ) {
    throw new HttpError(400, 'ID shift tidak valid.');
  }
  const reason = typeof value.reason === 'string' ? value.reason.trim() : '';
  if (reason.length > 500) {
    throw new HttpError(400, 'Catatan audit maksimal 500 karakter.');
  }
  if (!Array.isArray(value.decisions) || value.decisions.length < 1 || value.decisions.length > 20) {
    throw new HttpError(400, 'Audit shift harus memuat 1 sampai 20 penugasan.');
  }
  const decisions = value.decisions.map((decision) => {
    if (
      !decision ||
      typeof decision !== 'object' ||
      typeof decision.reportId !== 'string' ||
      !/^[A-Za-z0-9_-]{1,180}$/.test(decision.reportId) ||
      (decision.action !== 'approve' && decision.action !== 'decline')
    ) {
      throw new HttpError(400, 'Keputusan audit penugasan tidak valid.');
    }
    const itemReason = typeof decision.reason === 'string' ? decision.reason.trim() : '';
    if (decision.action === 'decline' && itemReason.length > 500) {
      throw new HttpError(400, 'Alasan penolakan maksimal 500 karakter.');
    }
    if (decision.action !== 'decline' && itemReason.length > 500) {
      throw new HttpError(400, 'Alasan penolakan maksimal 500 karakter.');
    }
    return { reportId: decision.reportId, action: decision.action, reason: itemReason };
  });
  if (new Set(decisions.map((decision) => decision.reportId)).size !== decisions.length) {
    throw new HttpError(400, 'Penugasan audit tidak boleh duplikat.');
  }
  if (
    decisions.some(
      (decision) =>
        decision.action === 'decline' &&
        (decision.reason || reason).trim().length < 8,
    )
  ) {
    throw new HttpError(400, 'Alasan penolakan wajib diisi sekurang-kurangnya 8 karakter.');
  }
  return {
    requestId: value.requestId,
    occurrenceId: value.occurrenceId,
    reason,
    decisions,
    // Accept the old field during rollout so an older review page can still
    // confirm a warning returned by this version of the API.
    confirmPayClassificationWarnings:
      value.confirmPayClassificationWarnings === true || value.confirmCalendarMismatch === true,
  };
}

function parseAuditorEditCommand(raw: unknown): AuditorEditCommand {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new HttpError(400, 'Perubahan auditor tidak valid.');
  }
  const value = raw as Record<string, unknown>;
  if (typeof value.requestId !== 'string') {
    throw new HttpError(400, 'requestId wajib diisi.');
  }
  try {
    assertRequestId(value.requestId);
  } catch (error) {
    throw new HttpError(400, error instanceof Error ? error.message : 'requestId tidak valid.');
  }
  if (
    typeof value.occurrenceId !== 'string' ||
    !/^[A-Za-z0-9_-]{1,180}$/.test(value.occurrenceId) ||
    !Number.isInteger(value.expectedRevision) ||
    Number(value.expectedRevision) < 1
  ) {
    throw new HttpError(400, 'ID shift atau revisi auditor tidak valid.');
  }
  if (typeof value.dutyDate !== 'string') {
    throw new HttpError(400, 'Tanggal dinas wajib diisi.');
  }
  try {
    const [year, month, day] = value.dutyDate.split('-').map(Number);
    const date = new Date(Date.UTC(year, month - 1, day));
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(value.dutyDate) ||
      date.getUTCFullYear() !== year ||
      date.getUTCMonth() !== month - 1 ||
      date.getUTCDate() !== day
    ) {
      throw new Error('invalid');
    }
  } catch {
    throw new HttpError(400, 'Tanggal dinas tidak valid.');
  }
  if (!['Pagi', 'Sore', 'Malam'].includes(String(value.shiftName))) {
    throw new HttpError(400, 'Nama shift tidak valid.');
  }
  const reason = typeof value.reason === 'string' ? value.reason.trim() : '';
  if (reason.length < 8 || reason.length > 500) {
    throw new HttpError(400, 'Alasan edit auditor wajib diisi antara 8 dan 500 karakter.');
  }
  if (!Array.isArray(value.assignments) || value.assignments.length < 1 || value.assignments.length > 20) {
    throw new HttpError(400, 'Edit auditor harus memuat 1 sampai 20 penugasan.');
  }
  const validPosts = new Set<string>(SATPAM_POSTS.map((post) => post.id));
  const validPayTypes = new Set<string>([
    'Harian',
    'Jumat & Libur',
    'Lembur Sendiri',
    'Lembur Cover',
  ]);
  const assignments = value.assignments.map((rawAssignment) => {
    if (!rawAssignment || typeof rawAssignment !== 'object' || Array.isArray(rawAssignment)) {
      throw new HttpError(400, 'Baris edit auditor tidak valid.');
    }
    const assignment = rawAssignment as Record<string, unknown>;
    if (
      assignment.reportId !== undefined &&
      (typeof assignment.reportId !== 'string' ||
        !/^[A-Za-z0-9_-]{1,180}$/.test(assignment.reportId))
    ) {
      throw new HttpError(400, 'ID penugasan edit tidak valid.');
    }
    if (
      !['primary', 'extra'].includes(String(assignment.assignmentKind)) ||
      typeof assignment.postId !== 'string' ||
      !validPosts.has(assignment.postId) ||
      typeof assignment.employeeId !== 'string' ||
      !assignment.employeeId.trim() ||
      typeof assignment.shiftType !== 'string' ||
      !validPayTypes.has(assignment.shiftType)
    ) {
      throw new HttpError(400, 'Pos, petugas, atau kategori upah edit tidak valid.');
    }
    return {
      ...(typeof assignment.reportId === 'string'
        ? { reportId: assignment.reportId }
        : {}),
      assignmentKind: assignment.assignmentKind as 'primary' | 'extra',
      postId: assignment.postId as SatpamPostId,
      employeeId: assignment.employeeId.trim(),
      shiftType: assignment.shiftType as Exclude<SatpamPayType, 'Off-Duty'>,
      ...(typeof assignment.coveredEmployeeId === 'string' &&
      assignment.coveredEmployeeId.trim()
        ? { coveredEmployeeId: assignment.coveredEmployeeId.trim() }
        : {}),
      ...(typeof assignment.overtimeReason === 'string'
        ? { overtimeReason: assignment.overtimeReason.trim().slice(0, 500) }
        : {}),
    };
  });
  if (assignments.filter((assignment) => assignment.assignmentKind === 'extra').length > 1) {
    throw new HttpError(400, 'Edit auditor hanya dapat memuat satu petugas tambahan.');
  }
  // A petugas tambahan is always paid as Lembur Sendiri.
  const lemburSendiriIssue = assignments.some(
    (assignment) =>
      assignment.assignmentKind === 'extra' ||
      assignment.shiftType === 'Lembur Sendiri',
  )
    ? satpamPayTypeIssue(value.dutyDate, 'Lembur Sendiri')
    : null;
  if (lemburSendiriIssue) throw new HttpError(400, lemburSendiriIssue);
  const providedReportIds = assignments.flatMap((assignment) =>
    assignment.reportId ? [assignment.reportId] : [],
  );
  if (new Set(providedReportIds).size !== providedReportIds.length) {
    throw new HttpError(400, 'ID penugasan edit tidak boleh duplikat.');
  }
  let expectedReports: AuditorExpectedReport[] | undefined;
  if (value.expectedReports !== undefined) {
    if (!Array.isArray(value.expectedReports) || value.expectedReports.length > 20) {
      throw new HttpError(400, 'Kondisi laporan sebelumnya tidak valid.');
    }
    expectedReports = value.expectedReports.map((rawReport) => {
      if (!rawReport || typeof rawReport !== 'object' || Array.isArray(rawReport)) {
        throw new HttpError(400, 'Kondisi laporan sebelumnya tidak valid.');
      }
      const report = rawReport as Record<string, unknown>;
      if (
        typeof report.reportId !== 'string' || !/^[A-Za-z0-9_-]{1,180}$/.test(report.reportId) ||
        !['pending', 'approved', 'declined'].includes(String(report.status)) ||
        typeof report.employeeId !== 'string' || !report.employeeId ||
        typeof report.shiftType !== 'string' ||
        typeof report.coveredEmployeeId !== 'string' ||
        typeof report.fee !== 'number' || !Number.isFinite(report.fee)
      ) {
        throw new HttpError(400, 'Kondisi laporan sebelumnya tidak valid.');
      }
      return {
        reportId: report.reportId,
        status: report.status as AuditorExpectedReport['status'],
        employeeId: report.employeeId,
        shiftType: report.shiftType,
        coveredEmployeeId: report.coveredEmployeeId,
        fee: report.fee,
      };
    });
    if (new Set(expectedReports.map((report) => report.reportId)).size !== expectedReports.length) {
      throw new HttpError(400, 'Kondisi laporan sebelumnya tidak boleh duplikat.');
    }
  }
  return {
    requestId: value.requestId,
    occurrenceId: value.occurrenceId,
    expectedRevision: Number(value.expectedRevision),
    dutyDate: value.dutyDate,
    shiftName: value.shiftName as SatpamShiftName,
    reason,
    assignments,
    ...(expectedReports ? { expectedReports } : {}),
  };
}

async function reconcileSatpamPeriodAfterShiftChange(
  period: string,
  actor: AuthenticatedProfile,
  changedEmployeeIds: readonly string[],
): Promise<void> {
  const autoLeaveSummary = await ensurePekaryaAutoLeave(
    period,
    actor,
    ['SATPAM'],
    changedEmployeeIds,
  );
  // ensurePekaryaAutoLeave's refreshDerived already invokes
  // syncSatpamDutyReconciliation when SATPAM auto-leave is dirty. Only run it
  // explicitly for pre-2026-09 periods or if dirty remained true.
  const needsExplicitSync =
    !autoLeaveSummary.applicable ||
    (await autoLeaveStateRef(period, 'SATPAM').get()).data()?.dirty === true;
  if (needsExplicitSync) {
    await syncSatpamDutyReconciliation(period, actor.uid);
  }
}

export async function POST(request: NextRequest) {
  try {
    const actor = await requireAuthenticatedProfile(request);
    requireRole(actor, ACTIVITY_REVIEW_ROLES);
    if (actor.role === 'satker_head' && !actor.permittedCategories.includes('SATPAM')) {
      throw new HttpError(403, 'Anda tidak memiliki akses kategori SATPAM.');
    }

    const command = parseCommand(await request.json());
    // A report filed before this month's plan existed must still be approvable.
    await ensureCurrentSatpamDutyPlans();
    const requestHash = createHash('sha256').update(JSON.stringify(command)).digest('hex');

    const result = await adminDb.runTransaction(async (transaction) => {
      const idempotencyRef = adminDb
        .collection('FinancialIdempotencyKeys')
        .doc(`${actor.uid}__${command.requestId}`);
      const occurrenceRef = adminDb.collection('ShiftOccurrences').doc(command.occurrenceId);
      const reportRefs = command.decisions.map((decision) =>
        adminDb.collection('ActivityReports').doc(decision.reportId),
      );

      const [idempotencySnapshot, occurrenceSnapshot, ...reportSnapshots] = await Promise.all([
        transaction.get(idempotencyRef),
        transaction.get(occurrenceRef),
        ...reportRefs.map((reference) => transaction.get(reference)),
      ]);

      if (idempotencySnapshot.exists) {
        const previous = idempotencySnapshot.data()!;
        if (previous.requestHash !== requestHash) {
          throw new HttpError(409, 'requestId sudah digunakan untuk audit berbeda.');
        }
        return {
          occurrenceId: command.occurrenceId,
          approved: previous.approvedCount || 0,
          declined: previous.declinedCount || 0,
          period: String(occurrenceSnapshot.data()?.payrollPeriod || ''),
          idempotent: true,
        };
      }
      if (!occurrenceSnapshot.exists) {
        throw new HttpError(404, 'Shift tidak ditemukan.');
      }
      const occurrence = occurrenceSnapshot.data()!;
      if (!['pending_review', 'under_review'].includes(String(occurrence.status))) {
        throw new HttpError(409, 'Shift ini sudah pernah diaudit atau memakai alur lama.');
      }
      // reviewOwnerUid is still stamped below for its historical "who last
      // touched this" value, but it no longer gates who may act: any
      // super_admin/satker_head auditor eligible to reach this route (per
      // requireRole above) may approve/decline a shift regardless of who
      // opened or previously edited it. A single-owner claim meant to avoid
      // concurrent edits instead let one auditor touching a shift lock every
      // other eligible auditor out of it, including for a plain approval.
      const expectedReportIds = Array.isArray(occurrence.pendingReportIds)
        ? occurrence.pendingReportIds.filter(
            (reportId: unknown): reportId is string =>
              typeof reportId === 'string',
          )
        : Array.isArray(occurrence.reportIds)
          ? occurrence.reportIds.filter(
            (reportId: unknown): reportId is string =>
              typeof reportId === 'string',
          )
          : [];
      const decidedReportIds = new Set(
        command.decisions.map((decision) => decision.reportId),
      );
      if (
        expectedReportIds.length !== decidedReportIds.size ||
        expectedReportIds.some((reportId: string) => !decidedReportIds.has(reportId))
      ) {
        throw new HttpError(
          409,
          'Semua penugasan yang masih menunggu harus diberi keputusan.',
        );
      }
      const hasApprovals = command.decisions.some(
        (decision) => decision.action === 'approve',
      );
      if (
        hasApprovals &&
        !hasSatpamShiftEnded(
          String(occurrence.dutyDate || ''),
          String(occurrence.reportedShiftName || occurrence.shiftName || '') as SatpamShiftName,
        )
      ) {
        throw new HttpError(
          409,
          'Waktu dinas belum selesai. Laporan belum dapat disetujui.',
        );
      }

      const reports = reportSnapshots.map((snapshot, index) => {
        if (!snapshot.exists) {
          throw new HttpError(404, `Laporan ${command.decisions[index].reportId} tidak ditemukan.`);
        }
        return snapshot.data()!;
      });

      const period = String(occurrence.payrollPeriod || '');
      const periodRef = adminDb.collection('PayrollPeriods').doc(period);
      const slipRefs = reports.map((report) =>
        adminDb
          .collection('PayrollSlipStates')
          .doc(`${period.replace('-', '_')}_${report.employeeId}`),
      );
      const employeeRefs = reports.map((report) =>
        adminDb.collection('Employees_BlueCollar').doc(String(report.employeeId || '')),
      );
      const holidayRef = adminDb
        .collection('PayrollHolidayCalendars')
        .doc(String(occurrence.dutyDate || '').slice(0, 4));
      const guardIndexRefs = reports.map((report) =>
        adminDb
          .collection('GuardDutyIndexes')
          .doc(
            guardDutyIndexId(
              String(occurrence.dutyDate || ''),
              String(occurrence.reportedShiftName || occurrence.shiftName || '') as SatpamShiftName,
              String(report.employeeId || ''),
            ),
          ),
      );
      const dutyPlanRef = adminDb
        .collection(SATPAM_DUTY_PLANS_COLLECTION)
        .doc(
          String(occurrence.dutyPlanId || '') ||
            satpamDutyPlanId(period, String(occurrence.teamId || '')),
        );
      const absenceRefs = reports.map((report) =>
        adminDb
          .collection(SATPAM_ABSENCE_REQUESTS_COLLECTION)
          .doc(
            satpamDutyKey(
              String(report.employeeId || ''),
              String(occurrence.dutyDate || ''),
            ).replaceAll('-', ''),
          ),
      );
      const annualPaidLeaveRefs = reports.map((report) =>
        adminDb
          .collection(ANNUAL_PAID_LEAVE_REQUESTS_COLLECTION)
          .doc(
            annualPaidLeaveDocumentId(
              String(report.employeeId || ''),
              String(occurrence.dutyDate || ''),
            ),
          ),
      );
      const gantiLiburSnapshot = await transaction.get(
        adminDb.collection(GANTI_LIBUR_REQUESTS_COLLECTION).where('dayOffPeriod', '==', period),
      );
      const secondarySnapshots = await Promise.all([
        transaction.get(periodRef),
        ...slipRefs.map((reference) => transaction.get(reference)),
        ...employeeRefs.map((reference) => transaction.get(reference)),
        transaction.get(holidayRef),
        ...guardIndexRefs.map((reference) => transaction.get(reference)),
        transaction.get(dutyPlanRef),
        ...absenceRefs.map((reference) => transaction.get(reference)),
        ...annualPaidLeaveRefs.map((reference) => transaction.get(reference)),
      ]);
      const periodSnapshot = secondarySnapshots[0];
      const slipSnapshots = secondarySnapshots.slice(1, 1 + reports.length);
      const employeeSnapshots = secondarySnapshots.slice(
        1 + reports.length,
        1 + reports.length * 2,
      );
      const holidaySnapshot = secondarySnapshots[1 + reports.length * 2];
      const guardIndexStart = 2 + reports.length * 2;
      const guardIndexSnapshots = secondarySnapshots.slice(
        guardIndexStart,
        guardIndexStart + reports.length,
      );
      const dutyPlanSnapshot =
        secondarySnapshots[guardIndexStart + reports.length];
      const absenceSnapshots = secondarySnapshots.slice(
        guardIndexStart + reports.length + 1,
        guardIndexStart + reports.length + 1 + reports.length,
      );
      const annualPaidLeaveSnapshots = secondarySnapshots.slice(
        guardIndexStart + reports.length + 1 + reports.length,
      );
      const automaticRefunds = await Promise.all(reports.map((report, index) =>
        command.decisions[index].action === 'approve'
          ? prepareAutomaticLeaveRefund(transaction, String(report.employeeId), String(occurrence.dutyDate))
          : Promise.resolve(null)));

      assertPeriodAcceptsInput(periodSnapshot.data());
      let latestPlanDay: SatpamDutyPlanDay | null = null;
      if (
        hasApprovals &&
        isSatpamDutyPlanRequired(period, periodSnapshot.data() || null)
      ) {
        if (!dutyPlanSnapshot.exists) {
          throw new HttpError(
            409,
            'Rencana dinas belum tersedia. Laporan boleh disimpan tetapi belum dapat disetujui.',
          );
        }
        const latestPlanData = dutyPlanSnapshot.data()!;
        const occurrenceDateIsStale =
          Array.isArray(latestPlanData.staleDates) &&
          latestPlanData.staleDates.includes(occurrence.dutyDate);
        latestPlanDay = Array.isArray(latestPlanData.generatedDays)
          ? latestPlanData.generatedDays.find(
              (day: SatpamDutyPlanDay) =>
                day.dutyDate === occurrence.dutyDate,
            ) || null
          : null;
        const plannedDayChanged =
          Boolean(occurrence.plannedAssignmentSnapshot) &&
          JSON.stringify(latestPlanDay || null) !==
          JSON.stringify(occurrence.plannedAssignmentSnapshot || null);
        if (
          Number(latestPlanData.revision || 0) !==
            Number(occurrence.dutyPlanRevision || 0) &&
          (occurrenceDateIsStale || plannedDayChanged)
        ) {
          throw new HttpError(
            409,
            'Rencana dinas telah berubah. Edit auditor diperlukan sebelum persetujuan.',
          );
        }
      }
      const annualHolidayDates =
        holidaySnapshot?.exists && Array.isArray(holidaySnapshot.data()?.dates)
          ? holidaySnapshot
              .data()!
              .dates.filter((date: unknown): date is string => typeof date === 'string')
          : [];
      const periodCalendar = periodCalendarFromData(
        period,
        periodSnapshot.exists ? periodSnapshot.data()! : null,
        annualHolidayDates,
      );
      // An approval may be the first money committed against a month that was
      // never explicitly opened. Freeze its calendar before rating the shift.
      if (hasApprovals) {
        const periodMaterialization = buildPeriodMaterialization({
          period,
          periodData: periodSnapshot.exists ? periodSnapshot.data()! : null,
          annualDates: annualHolidayDates,
          actorUid: actor.uid,
          reason: `Kalender periode dibekukan saat persetujuan shift Satpam ${period}`,
        });
        if (periodMaterialization) {
          transaction.set(periodRef, periodMaterialization, { merge: true });
        }
      }
      if (
        hasApprovals &&
        Number(occurrence.calendarRevision || periodCalendar.revision) !==
          periodCalendar.revision
      ) {
        throw new HttpError(
          409,
          'Kalender periode telah berubah. Simpan ulang koreksi auditor sebelum menyetujui.',
        );
      }
      const approvedEmployeeIds = reports.flatMap((report, index) =>
        command.decisions[index].action === 'approve'
          ? [String(report.employeeId || '')]
          : [],
      );
      if (new Set(approvedEmployeeIds).size !== approvedEmployeeIds.length) {
        throw new HttpError(
          409,
          'Satu petugas tidak boleh menerima dua pembayaran pada shift yang sama. Edit atau tolak salah satu penugasan.',
        );
      }
      const rawAnomalyCodes = Array.isArray(occurrence.anomalyCodes)
        ? occurrence.anomalyCodes.filter((code: unknown): code is string => typeof code === 'string')
        : [];
      const planDayAvailable = Boolean(dutyPlanSnapshot.exists && latestPlanDay);
      const activeAnomalyCodes = rawAnomalyCodes.filter((code) => {
        if (
          planDayAvailable &&
          (code === 'DUTY_PLAN_MISSING' || code === 'DUTY_PLAN_CHANGED_AFTER_REPORT')
        ) {
          return false;
        }
        return true;
      });

      if (planDayAvailable && latestPlanDay) {
        const primaryReports = reports.filter((r) => r.assignmentKind !== 'extra');
        const extraReports = reports.filter((r) => r.assignmentKind === 'extra');
        if (extraReports.length > 0) {
          const distinctPosts = new Set(primaryReports.map((r) => r.postId));
          const distinctGuards = new Set(primaryReports.map((r) => r.employeeId));
          if (distinctPosts.size !== 9 || distinctGuards.size !== 9) {
            if (!activeAnomalyCodes.includes('EXTRA_WITH_INCOMPLETE_PRIMARY_ROSTER')) {
              activeAnomalyCodes.push('EXTRA_WITH_INCOMPLETE_PRIMARY_ROSTER');
            }
          }
          if (extraReports[0].employeeId !== latestPlanDay.offDutyEmployeeId) {
            if (!activeAnomalyCodes.includes('EXTRA_NOT_OFF_DUTY')) {
              activeAnomalyCodes.push('EXTRA_NOT_OFF_DUTY');
            }
          }
        }
      }

      const financiallyBlockingPlanAnomaly = activeAnomalyCodes.find((code) =>
        [
          'DUTY_PLAN_MISSING',
          'DUTY_PLAN_STALE',
          'EXTRA_NOT_OFF_DUTY',
          'EXTRA_WITH_INCOMPLETE_PRIMARY_ROSTER',
          'ABSENCE_WORK_CONFLICT',
          'DUTY_PLAN_CHANGED_AFTER_REPORT',
        ].includes(code),
      );
      if (hasApprovals && financiallyBlockingPlanAnomaly) {
        throw new HttpError(
          409,
          `Klasifikasi rencana dinas belum selesai (${financiallyBlockingPlanAnomaly}). Periksa kesesuaian rencana dinas.`,
        );
      }

      const now = admin.firestore.FieldValue.serverTimestamp();
      let approvedCount = 0;
      markAutoLeaveDirty(transaction, period, 'SATPAM');
      let declinedCount = 0;
      const payClassificationWarnings: PayClassificationWarningDetail[] = [];
      const existingApprovedCount = Number(occurrence.approvedAssignmentCount || 0);
      const existingDeclinedCount = Number(occurrence.declinedAssignmentCount || 0);

      reports.forEach((before, index) => {
        const decision = command.decisions[index];
        if (String(before.jobCategory || '') !== 'SATPAM') {
          throw new HttpError(409, 'Audit ini hanya berlaku untuk laporan SATPAM.');
        }
        if (String(before.sourceOccurrenceId || '') !== command.occurrenceId) {
          throw new HttpError(409, 'Laporan tidak termasuk dalam shift yang diaudit.');
        }
        if (before.status !== 'pending') {
          throw new HttpError(409, `Laporan ${decision.reportId} sudah pernah diaudit.`);
        }
        // Fees are server-derived from the rate table, never client supplied.
        const payType = String(before.shiftType || '') as SatpamPayType;
        const rate = satpamRatesForDutyDate(String(occurrence.dutyDate || ''))[payType];
        const isKetuaPrimary =
          before.assignmentKind !== 'extra' &&
          String(before.employeeId || '') === String(occurrence.ketuaShiftId || '');
        const isDesignatedPos9Primary =
          before.assignmentKind !== 'extra' &&
          String(before.postId || '') === 'Pos 9' &&
          ['cross_team_pos9', 'designated_pos9'].includes(
            String(before.scheduleRelation || ''),
          );
        const isSelfPayAllowed = isKetuaPrimary || isDesignatedPos9Primary;
        if (decision.action === 'approve') {
          const employee = employeeSnapshots[index]?.data();
          if (
            !employeeSnapshots[index]?.exists ||
            jobCategoryForPayrollPeriod(employee || {}, period) !== 'SATPAM' ||
            (employee?.employment?.status !== 'active' &&
              employee?.flags?.isActive !== true)
          ) {
            throw new HttpError(
              409,
              `Status aktif atau kategori ${String(before.employeeName || before.employeeId)} belum sesuai.`,
            );
          }
          if (
            absenceSnapshots[index]?.data()?.status === 'approved' &&
            satpamAttendanceReportType(
              absenceSnapshots[index]?.data() || {},
            ) === 'izin_resmi'
          ) {
            throw new HttpError(
              409,
              `${String(before.employeeName || before.employeeId)} memiliki izin disetujui yang menjadi dasar pembayaran pada tanggal ini. Tolak atau hapus petugas dari laporan shift.`,
            );
          }
          if (gantiLiburSnapshot.docs.some((doc) => doc.data().status === 'approved' &&
            doc.data().employeeId === before.employeeId && doc.data().dayOffDate === occurrence.dutyDate)) {
            throw new HttpError(409, 'Petugas memiliki ganti libur disetujui pada tanggal ini.');
          }
          if (annualPaidLeaveSnapshots[index]?.data()?.status === 'approved' && !automaticRefunds[index]) {
            throw new HttpError(
              409,
              `${String(before.employeeName || before.employeeId)} memiliki cuti tahunan berbayar pada tanggal ini.`,
            );
          }
          if (
            slipSnapshots[index]?.exists &&
            isImmutablePayrollStatus(slipSnapshots[index]?.data()?.status)
          ) {
            throw new HttpError(409, 'Slip pegawai sudah dikunci; gunakan alur koreksi.');
          }
          if (typeof rate !== 'number') {
            throw new HttpError(409, `Tipe upah ${payType} tidak dikenal.`);
          }
          const payTypeIssue = satpamPayTypeIssue(
            String(occurrence.dutyDate || ''),
            payType,
          );
          if (payTypeIssue) throw new HttpError(409, payTypeIssue);
          if (
            (before.assignmentKind === 'extra' &&
              payType !== 'Lembur Sendiri') ||
            (before.assignmentKind !== 'extra' &&
              (payType === 'Off-Duty' ||
                (payType === 'Lembur Sendiri' && !isSelfPayAllowed)))
          ) {
            payClassificationWarnings.push({
              kind: 'assignment',
              reportId: decision.reportId,
              employeeName: String(before.employeeName || before.employeeId || 'Petugas'),
              postId: String(before.postId || before.postName || 'Pos'),
              dutyDate: String(occurrence.dutyDate || ''),
              actualPayType: payType,
              expectedPayType:
                before.assignmentKind === 'extra'
                  ? 'Lembur Sendiri'
                  : 'Harian atau Jumat & Libur',
            });
          }
          if (
            payType === 'Lembur Cover' &&
            !String(before.coveredEmployeeId || '').trim()
          ) {
            throw new HttpError(
              409,
              `Petugas yang digantikan oleh ${String(before.employeeName || '')} belum ditentukan.`,
            );
          }
        }
        if (
          decision.action === 'approve' &&
          before.assignmentKind !== 'extra' &&
          (payType === 'Harian' || payType === 'Jumat & Libur')
        ) {
          // The payroll dashboard's calendar editor writes the frozen period
          // calendar. Once a period has one, it is authoritative over the
          // annual holiday accumulator; using holidaySnapshot here can rate a
          // manually marked holiday as Harian during approval.
          const holidayDates = new Set<string>(periodCalendar.premiumDates);
          const expectedPayType = getRegularSatpamPayType(
            String(occurrence.dutyDate || ''),
            holidayDates,
          );
          if (payType !== expectedPayType && !isSelfPayAllowed) {
            payClassificationWarnings.push({
              kind: 'calendar',
              reportId: decision.reportId,
              employeeName: String(before.employeeName || before.employeeId || 'Petugas'),
              postId: String(before.postId || before.postName || 'Pos'),
              dutyDate: String(occurrence.dutyDate || ''),
              actualPayType: payType,
              expectedPayType,
            });
          }
        }
        if (
          decision.action === 'approve' &&
          guardIndexSnapshots[index]?.exists &&
          guardIndexSnapshots[index]?.data()?.occurrenceId !== command.occurrenceId
        ) {
          throw new HttpError(
            409,
            `${String(before.employeeName || before.employeeId)} sudah memiliki pembayaran pada shift yang sama.`,
          );
        }

        const cleanedReportAnomalyCodes = (
          Array.isArray(before.anomalyCodes) ? before.anomalyCodes : []
        ).filter(
          (code: unknown) =>
            code !== 'DUTY_PLAN_MISSING' &&
            code !== 'DUTY_PLAN_CHANGED_AFTER_REPORT',
        );

        const after =
          decision.action === 'approve'
            ? {
                ...before,
                status: 'approved',
                fee: rate!,
                declineReason: '',
                anomalyCodes: cleanedReportAnomalyCodes,
                ...(dutyPlanSnapshot.exists
                  ? {
                      dutyPlanId: dutyPlanRef.id,
                      dutyPlanRevision: Number(dutyPlanSnapshot.data()?.revision || 0),
                    }
                  : {}),
                reviewedAt: now,
                reviewedBy: actor.uid,
                reviewedByRole: actor.role,
                approvedAt: now,
                approvedBy: actor.uid,
                reviewRevision: Number(before.reviewRevision || 0) + 1,
              }
            : {
                ...before,
                status: 'declined',
                fee: 0,
                declineReason: decision.reason || command.reason,
                reviewedAt: now,
                reviewedBy: actor.uid,
                reviewedByRole: actor.role,
                reviewRevision: Number(before.reviewRevision || 0) + 1,
              };

        writeAutomaticLeaveRefund(transaction, automaticRefunds[index], actor);
        transaction.set(reportRefs[index], after);

        if (decision.action === 'approve') {
          approvedCount += 1;
          transaction.set(
            guardIndexRefs[index],
            {
              employeeId: before.employeeId,
              occurrenceId: command.occurrenceId,
              reportId: decision.reportId,
              dutyDate: occurrence.dutyDate,
              shiftName: occurrence.reportedShiftName || occurrence.shiftName,
              startsAt: occurrence.startsAt || before.startsAt || null,
              endsAt: occurrence.endsAt || before.endsAt || null,
              approvedAt: now,
            },
            { merge: true },
          );
          // Ledger posting is deferred to approval so a declined post never
          // leaves a payable trace behind.
          transaction.create(
            adminDb.collection('PayrollLedgerEntries').doc(decision.reportId),
            {
              employeeId: before.employeeId,
              payrollPeriod: period,
              sourceType: 'satpam_shift',
              sourceId: decision.reportId,
              sourceOccurrenceId: command.occurrenceId,
              payType,
              amount: rate!,
              currency: 'IDR',
              status: 'posted',
              rateVersion: before.rateVersion || null,
              dutyDate: before.dutyDate || before.activityDate || null,
              startsAt: before.startsAt || null,
              endsAt: before.endsAt || null,
              approvedBy: actor.uid,
              createdAt: now,
              schemaVersion: 1,
            },
          );
        } else {
          declinedCount += 1;
        }

        transaction.create(
          newFinancialAuditRef(),
          buildFinancialAuditRecord(actor, {
            action:
              decision.action === 'approve'
                ? 'SATPAM_SHIFT_ASSIGNMENT_APPROVED'
                : 'SATPAM_SHIFT_ASSIGNMENT_DECLINED',
            entityType: 'ActivityReport',
            entityId: decision.reportId,
            reason: decision.reason || command.reason,
            requestId: command.requestId,
            before,
            after,
            metadata: {
              employeeId: before.employeeId,
              occurrenceId: command.occurrenceId,
              postId: before.postId || before.postName || null,
              hasPhoto: Boolean(before.photoUrl),
              period,
            },
          }),
        );
      });

      if (
        payClassificationWarnings.length > 0 &&
        !command.confirmPayClassificationWarnings
      ) {
        throw new PayClassificationWarningError(payClassificationWarnings);
      }

      const totalApprovedCount = existingApprovedCount + approvedCount;
      const totalDeclinedCount = existingDeclinedCount + declinedCount;
      const cleanedOccurrenceAnomalyCodes = (
        Array.isArray(occurrence.anomalyCodes) ? occurrence.anomalyCodes : []
      ).filter(
        (code: unknown) =>
          code !== 'DUTY_PLAN_MISSING' &&
          code !== 'DUTY_PLAN_CHANGED_AFTER_REPORT' &&
          code !== 'DUTY_PLAN_STALE',
      );
      transaction.update(occurrenceRef, {
        status: 'reviewed',
        reviewStatus:
          totalDeclinedCount === 0
            ? 'approved'
            : totalApprovedCount === 0
              ? 'declined'
              : 'partially_approved',
        pendingReportIds: [],
        pendingAssignmentCount: 0,
        approvedAssignmentCount: totalApprovedCount,
        declinedAssignmentCount: totalDeclinedCount,
        reviewedAt: now,
        reviewedBy: actor.uid,
        reviewedByRole: actor.role,
        auditorActionAt: occurrence.auditorActionAt || now,
        reviewOwnerUid: occurrence.reviewOwnerUid || actor.uid,
        reviewNote: command.reason,
        ...(dutyPlanSnapshot.exists
          ? {
              dutyPlanId: dutyPlanRef.id,
              dutyPlanRevision: Number(dutyPlanSnapshot.data()?.revision || 0),
              plannedAssignmentSnapshot:
                latestPlanDay || occurrence.plannedAssignmentSnapshot || null,
              dutyPlanStale: false,
            }
          : {}),
        anomalyCodes: cleanedOccurrenceAnomalyCodes,
      });

      transaction.create(
        newFinancialAuditRef(),
        buildFinancialAuditRecord(actor, {
          action: 'SATPAM_SHIFT_REVIEWED',
          entityType: 'ShiftOccurrence',
          entityId: command.occurrenceId,
          reason: command.reason,
          requestId: command.requestId,
          after: {
            approvedAssignmentCount: totalApprovedCount,
            declinedAssignmentCount: totalDeclinedCount,
            dutyDate: occurrence.dutyDate,
            shiftName: occurrence.shiftName,
          },
          metadata: {
            period,
            payClassificationWarnings,
            calendarMismatchWarnings: payClassificationWarnings.filter(
              (warning) => warning.kind === 'calendar',
            ),
            calendarMismatchConfirmed:
              payClassificationWarnings.some((warning) => warning.kind === 'calendar') &&
              command.confirmPayClassificationWarnings,
            payClassificationWarningsConfirmed:
              payClassificationWarnings.length > 0 &&
              command.confirmPayClassificationWarnings,
          },
        }),
      );

      transaction.create(idempotencyRef, {
        actorUid: actor.uid,
        requestId: command.requestId,
        requestHash,
        entityType: 'ShiftOccurrence',
        entityId: command.occurrenceId,
        approvedCount: totalApprovedCount,
        declinedCount: totalDeclinedCount,
        createdAt: now,
      });

      const changedEmployeeIds = Array.from(
        new Set(
          reports
            .map((report) => String(report.employeeId || ''))
            .filter(Boolean),
        ),
      );
      return {
        occurrenceId: command.occurrenceId,
        approved: totalApprovedCount,
        declined: totalDeclinedCount,
        period,
        changedEmployeeIds,
        idempotent: false,
      };
    });

    if (result.period && !result.idempotent) {
      await reconcileSatpamPeriodAfterShiftChange(
        result.period,
        actor,
        result.changedEmployeeIds || [],
      );
    }
    return Response.json(result, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    if (error instanceof PayClassificationWarningError) {
      return Response.json(
        {
          error: error.message,
          code: error.code,
          warnings: error.warnings,
        },
        { status: error.status },
      );
    }
    return errorResponse(error);
  }
}

export async function GET(request: NextRequest) {
  try {
    const actor = await requireAuthenticatedProfile(request);
    requireRole(actor, ACTIVITY_REVIEW_ROLES);
    if (actor.role === 'satker_head' && !actor.permittedCategories.includes('SATPAM')) {
      throw new HttpError(403, 'Anda tidak memiliki akses kategori SATPAM.');
    }
    const occurrenceId = request.nextUrl.searchParams.get('occurrenceId') || '';
    if (occurrenceId && !/^[A-Za-z0-9_-]{1,180}$/.test(occurrenceId)) {
      throw new HttpError(400, 'ID shift tidak valid.');
    }
    const occurrenceSnapshot = occurrenceId
      ? await adminDb.collection('ShiftOccurrences').doc(occurrenceId).get()
      : null;
    if (occurrenceSnapshot && !occurrenceSnapshot.exists) {
      throw new HttpError(404, 'Shift tidak ditemukan.');
    }
    const occurrence = occurrenceSnapshot?.data();
    const auditorEdit = request.nextUrl.searchParams.get('auditorEdit') === 'true';
    const reportIds = Array.isArray(occurrence?.reportIds)
      ? occurrence.reportIds.filter((id: unknown): id is string => typeof id === 'string')
      : [];
    const occurrenceSummary = occurrence
      ? {
          id: occurrenceId,
          dutyDate: String(occurrence.dutyDate || ''),
          shiftName: String(occurrence.shiftName || ''),
          revision: Number(occurrence.revision || 1),
          assignmentCount: Number(occurrence.assignmentCount || reportIds.length),
          reviewStatus: String(occurrence.reviewStatus || ''),
        }
      : null;
    if (auditorEdit && occurrenceSummary) {
      if (!['pending_review', 'under_review', 'reviewed'].includes(String(occurrence?.status))) {
        throw new HttpError(409, 'Shift ini tidak dapat dikoreksi auditor.');
      }
      return Response.json(
        { occurrence: occurrenceSummary },
        { headers: { 'Cache-Control': 'no-store' } },
      );
    }
    const occurrencePeriod = String(occurrence?.period || occurrence?.dutyDate || '').slice(0, 7);
    const employeeSnapshot = occurrence
      ? await adminDb.collection('Employees_BlueCollar').get()
      : await adminDb.collection('Employees_BlueCollar')
          .where('employment.jobCategory', '==', 'SATPAM').get();
    const employees = employeeSnapshot.docs
      .filter((snapshot) => occurrence
        ? jobCategoryForPayrollPeriod(snapshot.data(), occurrencePeriod) === 'SATPAM'
        : true)
      .map((snapshot) => {
        const data = snapshot.data();
        return {
          id: snapshot.id,
          name: String(data.name || snapshot.id),
          isActive:
            data.employment?.status === 'active' || data.flags?.isActive === true,
        };
      })
      .sort((left, right) => left.name.localeCompare(right.name, 'id'));

    if (occurrenceId) {
      if (!occurrence || !occurrenceSummary) throw new HttpError(404, 'Shift tidak ditemukan.');
      if (occurrence.status !== 'reviewed' || occurrence.reviewStatus !== 'approved') {
        throw new HttpError(409, 'Petugas tambahan hanya dapat ditambahkan pada shift yang sudah disetujui.');
      }
      const reportSnapshots = await Promise.all(
        reportIds.map((reportId) => adminDb.collection('ActivityReports').doc(reportId).get()),
      );
      const assignedEmployeeIds = new Set(
        reportSnapshots
          .filter((snapshot) => snapshot.exists)
          .map((snapshot) => String(snapshot.data()?.employeeId || '').trim())
          .filter(Boolean),
      );
      const hasExtraAssignment = reportSnapshots.some(
        (snapshot) => snapshot.exists && snapshot.data()?.assignmentKind === 'extra',
      );

      let plannedOffDutyEmployeeId: string | null = null;
      if (occurrence.dutyPlanId) {
        const dutyPlanSnapshot = await adminDb
          .collection(SATPAM_DUTY_PLANS_COLLECTION)
          .doc(String(occurrence.dutyPlanId))
          .get();
        const generatedDays =
          dutyPlanSnapshot.exists && Array.isArray(dutyPlanSnapshot.data()?.generatedDays)
            ? dutyPlanSnapshot.data()!.generatedDays
            : [];
        const planDay = dutyPlanSnapshot.exists
          ? generatedDays.find(
              (day: Record<string, unknown>) => day?.dutyDate === occurrence.dutyDate &&
                day?.shiftName === occurrence.shiftName,
            )
          : null;
        plannedOffDutyEmployeeId = planDay?.offDutyEmployeeId
          ? String(planDay.offDutyEmployeeId)
          : null;
      }

      const eligibleExtraEmployees = hasExtraAssignment
        ? []
        : employees.filter(
            (employee) =>
              employee.isActive &&
              !assignedEmployeeIds.has(employee.id) &&
              (!plannedOffDutyEmployeeId || employee.id === plannedOffDutyEmployeeId),
          );

      return Response.json(
        {
          employees,
          eligibleExtraEmployees,
          occurrence: occurrenceSummary,
        },
        { headers: { 'Cache-Control': 'no-store' } },
      );
    }

    return Response.json(
      { employees },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (error) {
    return errorResponse(error);
  }
}

export async function PUT(request: NextRequest) {
  try {
    const actor = await requireAuthenticatedProfile(request);
    requireRole(actor, ACTIVITY_REVIEW_ROLES);
    if (actor.role === 'satker_head' && !actor.permittedCategories.includes('SATPAM')) {
      throw new HttpError(403, 'Anda tidak memiliki akses kategori SATPAM.');
    }
    const command = parseAuditorEditCommand(await request.json());
    const requestHash = createHash('sha256')
      .update(JSON.stringify(command))
      .digest('hex');

    const result = await adminDb.runTransaction(async (transaction) => {
      const occurrenceRef = adminDb
        .collection('ShiftOccurrences')
        .doc(command.occurrenceId);
      const idempotencyRef = adminDb
        .collection('FinancialIdempotencyKeys')
        .doc(`${actor.uid}__${command.requestId}`);
      const [occurrenceSnapshot, idempotencySnapshot] = await Promise.all([
        transaction.get(occurrenceRef),
        transaction.get(idempotencyRef),
      ]);
      if (idempotencySnapshot.exists) {
        const previous = idempotencySnapshot.data()!;
        if (
          previous.requestHash !== requestHash ||
          previous.entityId !== command.occurrenceId
        ) {
          throw new HttpError(409, 'requestId sudah digunakan untuk edit berbeda.');
        }
        return {
          occurrenceId: command.occurrenceId,
          revision: Number(previous.revision || command.expectedRevision),
          anomalies: previous.anomalies || [],
          idempotent: true,
        };
      }
      if (!occurrenceSnapshot.exists) {
        throw new HttpError(404, 'Shift tidak ditemukan.');
      }
      const before = occurrenceSnapshot.data()!;
      // A 'reviewed' occurrence still accepts edits, but as a direct financial
      // correction (approved-in-place) rather than the pre-approval
      // delete-and-resubmit-as-pending flow below.
      const isApprovedEditBranch = before.status === 'reviewed';
      if (
        !isApprovedEditBranch &&
        !['pending_review', 'under_review'].includes(String(before.status))
      ) {
        throw new HttpError(409, 'Shift ini sudah selesai diaudit.');
      }
      // See the matching note in the POST handler above: reviewOwnerUid no
      // longer blocks a different eligible auditor from editing this shift.
      if (Number(before.revision || 1) !== command.expectedRevision) {
        throw new HttpError(
          409,
          'Laporan telah berubah. Muat ulang sebelum menyimpan edit auditor.',
        );
      }

      const period = payrollPeriodForDutyDate(command.dutyDate);
      const periodRef = adminDb.collection('PayrollPeriods').doc(period);
      const holidayRef = adminDb
        .collection('PayrollHolidayCalendars')
        .doc(command.dutyDate.slice(0, 4));
      const teamRef = adminDb.collection('SatpamShiftTeams').doc(String(before.teamId || ''));
      const dutyPlanRef = adminDb
        .collection(SATPAM_DUTY_PLANS_COLLECTION)
        .doc(
          String(before.dutyPlanId || '') ||
            satpamDutyPlanId(period, String(before.teamId || '')),
        );
      const pos9PlansQuery = adminDb
        .collection(SATPAM_DUTY_PLANS_COLLECTION)
        .where('period', '==', period);
      const oldReportIds = Array.isArray(before.reportIds)
        ? before.reportIds.filter((id: unknown): id is string => typeof id === 'string')
        : [];
      const oldReportRefs = oldReportIds.map((reportId: string) =>
        adminDb.collection('ActivityReports').doc(reportId),
      );
      // Also fetch every originally-planned guard, not just whoever ends up in
      // this edit's assignment list. A post's planned occupant can be swapped
      // out entirely (e.g. a Lembur Cover) without appearing anywhere else in
      // the edit, and plannedEmployeeName below is written once, permanently,
      // from whatever this map resolves — missing it here means the report
      // stores the raw employee id as its "name" forever.
      const plannedGuardIds = Array.isArray(before.plannedAssignmentSnapshot?.assignments)
        ? before.plannedAssignmentSnapshot.assignments
            .map((assignment: Record<string, unknown>) => String(assignment?.employeeId || ''))
            .filter(Boolean)
        : [];
      const employeeIds = Array.from(
        new Set([
          ...command.assignments.map((assignment) => assignment.employeeId),
          ...plannedGuardIds,
        ]),
      );
      const employeeRefs = employeeIds.map((employeeId) =>
        adminDb.collection('Employees_BlueCollar').doc(employeeId),
      );
      const annualPaidLeaveRefs = employeeIds.map((employeeId) =>
        adminDb
          .collection(ANNUAL_PAID_LEAVE_REQUESTS_COLLECTION)
          .doc(annualPaidLeaveDocumentId(employeeId, command.dutyDate)),
      );
      const gantiLiburSnapshot = await transaction.get(
        adminDb.collection(GANTI_LIBUR_REQUESTS_COLLECTION).where('dayOffPeriod', '==', period),
      );
      const secondarySnapshots = await Promise.all([
        transaction.get(periodRef),
        transaction.get(holidayRef),
        transaction.get(teamRef),
        transaction.get(dutyPlanRef),
        transaction.get(pos9PlansQuery),
        ...oldReportRefs.map((reference) => transaction.get(reference)),
        ...employeeRefs.map((reference) => transaction.get(reference)),
        ...annualPaidLeaveRefs.map((reference) => transaction.get(reference)),
      ]);
      const periodSnapshot = secondarySnapshots[0] as FirebaseFirestore.DocumentSnapshot;
      const holidaySnapshot = secondarySnapshots[1] as FirebaseFirestore.DocumentSnapshot;
      const teamSnapshot = secondarySnapshots[2] as FirebaseFirestore.DocumentSnapshot;
      const dutyPlanSnapshot = secondarySnapshots[3] as FirebaseFirestore.DocumentSnapshot;
      const pos9PlanSnapshots = secondarySnapshots[4] as FirebaseFirestore.QuerySnapshot;
      const oldReportSnapshots = secondarySnapshots.slice(
        5,
        5 + oldReportRefs.length,
      ) as FirebaseFirestore.DocumentSnapshot[];
      if (command.expectedReports) {
        const expectedById = new Map(
          command.expectedReports.map((report) => [report.reportId, report]),
        );
        if (
          expectedById.size !== oldReportSnapshots.length ||
          oldReportSnapshots.some((snapshot) => {
            const expected = expectedById.get(snapshot.id);
            const current = snapshot.data();
            return !snapshot.exists || !expected ||
              expected.status !== current?.status ||
              expected.employeeId !== current?.employeeId ||
              expected.shiftType !== current?.shiftType ||
              expected.coveredEmployeeId !== String(current?.coveredEmployeeId || '') ||
              expected.fee !== Number(current?.fee || 0);
          })
        ) {
          throw new HttpError(409, 'Penugasan shift sudah berubah. Muat ulang sebelum menyimpan koreksi auditor.');
        }
      }
      const employeeSnapshots = secondarySnapshots.slice(
        5 + oldReportRefs.length,
        5 + oldReportRefs.length + employeeRefs.length,
      ) as FirebaseFirestore.DocumentSnapshot[];
      const annualPaidLeaveSnapshots = secondarySnapshots.slice(
        5 + oldReportRefs.length + employeeRefs.length,
      ) as FirebaseFirestore.DocumentSnapshot[];

      assertPeriodAcceptsInput(periodSnapshot.data());
      if (!teamSnapshot.exists) {
        throw new HttpError(409, 'Regu Satpam tidak ditemukan.');
      }
      // Pre-approval: the whole roster must still be undecided (delete-all/
      // recreate-all below). Approved-edit: partition into the editable
      // approved set and the untouched declined set; anything else on a
      // reviewed occurrence is unexpected.
      const oldApprovedReportSnapshots: FirebaseFirestore.DocumentSnapshot[] = [];
      const oldDeclinedReportSnapshots: FirebaseFirestore.DocumentSnapshot[] = [];
      if (isApprovedEditBranch) {
        for (const snapshot of oldReportSnapshots) {
          if (!snapshot.exists) continue;
          const status = String(snapshot.data()?.status || '');
          if (status === 'approved') oldApprovedReportSnapshots.push(snapshot);
          else if (status === 'declined') oldDeclinedReportSnapshots.push(snapshot);
          else {
            throw new HttpError(
              409,
              'Ada penugasan berstatus tidak terduga untuk diedit.',
            );
          }
        }
      } else if (
        oldReportSnapshots.some(
          (snapshot) => snapshot.exists && snapshot.data()?.status !== 'pending',
        )
      ) {
        throw new HttpError(409, 'Ada penugasan yang sudah diputuskan.');
      }

      const teamNumber = Number(String(before.teamId || '').split('_')[1]);
      if (![1, 2, 3].includes(teamNumber)) {
        throw new HttpError(409, 'Nomor regu Satpam tidak valid.');
      }
      const employeeById = new Map(
        employeeSnapshots.map((snapshot) => [snapshot.id, snapshot]),
      );
      const activeSatpamIds = new Set(
        employeeSnapshots
          .filter((snapshot) => {
            const employee = snapshot.data();
            return (
              snapshot.exists &&
              jobCategoryForPayrollPeriod(employee || {}, period) === 'SATPAM' &&
              (employee?.employment?.status === 'active' ||
                employee?.flags?.isActive === true)
            );
          })
          .map((snapshot) => snapshot.id),
      );
      const annualPaidLeaveByEmployeeId = new Map(
        annualPaidLeaveSnapshots.map((snapshot) => [snapshot.id, snapshot.data()]),
      );
      const automaticEditRefunds = isApprovedEditBranch
        ? await Promise.all(command.assignments.map((assignment) =>
            prepareAutomaticLeaveRefund(transaction, assignment.employeeId, command.dutyDate)))
        : [];
      if (isApprovedEditBranch) {
        for (const assignment of command.assignments) {
          const annualId = annualPaidLeaveDocumentId(
            assignment.employeeId,
            command.dutyDate,
          );
          if (gantiLiburSnapshot.docs.some((doc) => doc.data().status === 'approved' &&
            doc.data().employeeId === assignment.employeeId && doc.data().dayOffDate === command.dutyDate)) {
            throw new HttpError(409, 'Petugas memiliki ganti libur disetujui pada tanggal ini.');
          }
          if (annualPaidLeaveByEmployeeId.get(annualId)?.status === 'approved' &&
              annualPaidLeaveByEmployeeId.get(annualId)?.source !== 'auto_absence') {
            throw new HttpError(
              409,
              'Cuti tahunan berbayar sudah disetujui untuk salah satu petugas pada tanggal ini.',
            );
          }
        }
      }
      const oldReportById = new Map(
        (isApprovedEditBranch ? oldApprovedReportSnapshots : oldReportSnapshots)
          .filter((snapshot) => snapshot.exists)
          .map((snapshot) => [snapshot.id, snapshot.data()!]),
      );
      // A retained report ID must belong to this occurrence and to the set
      // currently eligible for editing. Otherwise an edit could overwrite an
      // unrelated report, including while the occurrence is still pending.
      for (const assignment of command.assignments) {
        if (assignment.reportId && !oldReportById.has(assignment.reportId)) {
          throw new HttpError(409, 'ID penugasan edit tidak dikenal untuk laporan shift ini.');
        }
      }
      const suggestedShiftName = getSatpamShiftForTeam(teamNumber, command.dutyDate);
      const annualHolidayDates =
        holidaySnapshot.exists && Array.isArray(holidaySnapshot.data()?.dates)
          ? holidaySnapshot
              .data()!
              .dates.filter((date: unknown): date is string => typeof date === 'string')
          : [];
      const periodCalendar = periodCalendarFromData(
        period,
        periodSnapshot.exists ? periodSnapshot.data()! : null,
        annualHolidayDates,
      );
      const periodMaterialization = buildPeriodMaterialization({
        period,
        periodData: periodSnapshot.exists ? periodSnapshot.data()! : null,
        annualDates: annualHolidayDates,
        actorUid: actor.uid,
        reason: `Kalender periode dibekukan saat koreksi auditor shift Satpam ${period}`,
      });
      if (periodMaterialization) {
        transaction.set(periodRef, periodMaterialization, { merge: true });
      }
      const holidayDates = new Set<string>(periodCalendar.premiumDates);
      const expectedRegularPayType = getRegularSatpamPayType(
        command.dutyDate,
        holidayDates,
      );
      const teamData = teamSnapshot.data()!;
      const reportRoster = satpamReportRoster(
        dutyPlanSnapshot.data(),
        command.dutyDate,
        String(teamData.ketuaShiftId || ''),
      );
      const teamRoster = new Set<string>(
        reportRoster ?? [
          String(teamData.ketuaShiftId || ''),
          ...(Array.isArray(teamData.memberEmployeeIds)
            ? teamData.memberEmployeeIds.filter(
                (value: unknown): value is string => typeof value === 'string',
              )
            : []),
        ],
      );
      const pos9GuardIds = new Set<string>(
        pos9PlanSnapshots.docs
          .filter((snapshot) => snapshot.data()?.status !== 'stale')
          .map((snapshot) => String(snapshot.data()?.fixedPost9EmployeeId || ''))
          .filter(Boolean),
      );
      const dayPos9 = satpamDayPos9(dutyPlanSnapshot.data(), command.dutyDate);
      if (dayPos9) pos9GuardIds.add(dayPos9);
      const planDay: SatpamDutyPlanDay | null =
        dutyPlanSnapshot.exists &&
        Array.isArray(dutyPlanSnapshot.data()?.generatedDays)
          ? dutyPlanSnapshot
              .data()!
              .generatedDays.find(
                (day: SatpamDutyPlanDay) =>
                  day.dutyDate === command.dutyDate,
              ) || null
          : null;
      const ketuaPlannedPostId = planDay?.assignments.find(
        (assignment) =>
          assignment.employeeId === String(teamData.ketuaShiftId || ''),
      )?.postId;
      const primaryCommandAssignments = command.assignments.filter(
        (assignment) => assignment.assignmentKind === 'primary',
      );
      const extraCommandAssignments = command.assignments.filter(
        (assignment) => assignment.assignmentKind === 'extra',
      );
      const canonicalEnabled = isSatpamDutyPlanRequired(
        period,
        periodSnapshot.data() || null,
      );
      const classification = canonicalEnabled
        ? classifySatpamDutyAssignments({
            planDay,
            primaryAssignments: primaryCommandAssignments.map(
              (assignment) => ({
                postId: assignment.postId,
                employeeId: assignment.employeeId,
                shiftType: assignment.shiftType,
                coveredEmployeeId: assignment.coveredEmployeeId || null,
              }),
            ),
            extraAssignment: extraCommandAssignments[0]
              ? {
                  postId: extraCommandAssignments[0].postId,
                  employeeId: extraCommandAssignments[0].employeeId,
                }
              : null,
            regularPayType: expectedRegularPayType,
            teamRosterEmployeeIds: teamRoster,
            ketuaShiftId: String(teamData.ketuaShiftId || ''),
            pos9GuardIds,
          })
        : null;
      let primaryClassificationIndex = 0;
      let extraClassificationIndex = 0;
      const classifiedPrimary =
        classification?.assignments.filter(
          (assignment) => assignment.assignmentKind === 'primary',
        ) || [];
      const classifiedExtra =
        classification?.assignments.filter(
          (assignment) => assignment.assignmentKind === 'extra',
        ) || [];
      const canonicalAssignments: AuditorEditAssignment[] =
        command.assignments.map((assignment) => {
          const classified =
            assignment.assignmentKind === 'primary'
              ? classifiedPrimary[primaryClassificationIndex++]
              : classifiedExtra[extraClassificationIndex++];
          if (!classified) return assignment;
          const original = assignment.reportId
            ? oldReportById.get(assignment.reportId)
            : undefined;
          // Approved shifts, newly added primary rows from the modal, and
          // admin-corrected pending rows carry an explicit pay-type decision;
          // preserve it instead of overwriting with the default plan classifier.
          const preserveExplicitPayType =
            assignment.assignmentKind === 'primary' &&
            (isApprovedEditBranch ||
              !assignment.reportId ||
              Boolean(original?.payTypeCorrectedAt));
          const resolvedShiftType = preserveExplicitPayType
            ? assignment.shiftType
            : classified.payType;
          return {
            ...assignment,
            shiftType: resolvedShiftType,
            coveredEmployeeId:
              resolvedShiftType === 'Lembur Cover'
                ? assignment.coveredEmployeeId ||
                  classified.coveredEmployeeId ||
                  undefined
                : undefined,
            overtimeReason:
              resolvedShiftType === 'Lembur Cover'
                ? assignment.overtimeReason || 'Pengganti petugas sesuai rencana dinas'
                : assignment.overtimeReason,
          };
        });
      if (
        canonicalAssignments.some(
          (assignment) =>
            assignment.assignmentKind === 'primary' &&
            assignment.employeeId === String(teamData.ketuaShiftId || '') &&
            // A Ketua's own planned post still follows the regular Ketua
            // contract. When the Ketua is actually assigned to a different
            // planned post, Lembur Cover is a valid documented substitution.
            !['Harian', 'Jumat & Libur', 'Lembur Sendiri'].includes(assignment.shiftType) &&
            !(
              assignment.shiftType === 'Lembur Cover' &&
              Boolean(ketuaPlannedPostId) &&
              assignment.postId !== ketuaPlannedPostId
            ),
        )
      ) {
        throw new HttpError(
          409,
          'Jenis upah Ketua Shift hanya dapat Harian, Jumat & Libur, Lembur Sendiri, atau Lembur Cover saat menggantikan pos lain.',
        );
      }
      if (
        canonicalAssignments.some(
          (assignment) =>
            assignment.assignmentKind === 'primary' &&
            assignment.shiftType === 'Lembur Sendiri' &&
            assignment.employeeId !== String(teamData.ketuaShiftId || '') &&
            !(
              assignment.postId === 'Pos 9' &&
              pos9GuardIds.has(assignment.employeeId)
            ),
        )
      ) {
        throw new HttpError(
          409,
          'Lembur Sendiri pada pos utama hanya dapat dipilih oleh Ketua Shift.',
        );
      }
      const primaryAssignments = canonicalAssignments
        .filter((assignment) => assignment.assignmentKind === 'primary')
        .map((assignment) => {
          const original = assignment.reportId
            ? oldReportById.get(assignment.reportId)
            : undefined;
          return {
            postId: assignment.postId,
            employeeId: assignment.employeeId,
            shiftType: assignment.shiftType,
            coveredEmployeeId: assignment.coveredEmployeeId,
            overtimeReason: assignment.overtimeReason,
            photoUrl:
              typeof original?.photoUrl === 'string' ? original.photoUrl : undefined,
            photoAuditMetadata: original?.photoAuditMetadata,
          };
        });
      const anomalies = analyzeSatpamShiftSubmission({
        dutyDate: command.dutyDate,
        reportedShiftName: command.shiftName,
        suggestedShiftName,
        ketuaShiftId: String(before.ketuaShiftId || ''),
        assignments: primaryAssignments,
        activeSatpamIds,
        pos9GuardIds,
        holidayCalendarConfigured: periodCalendar.premiumDates.length > 0,
      });
      const extraAssignments = canonicalAssignments.filter(
        (assignment) => assignment.assignmentKind === 'extra',
      );
      const allGuardIds = canonicalAssignments.map((assignment) => assignment.employeeId);
      if (new Set(allGuardIds).size !== allGuardIds.length) {
        if (!anomalies.some((anomaly) => anomaly.code === 'DUPLICATE_GUARD')) {
          anomalies.push({
            code: 'DUPLICATE_GUARD',
            severity: 'blocking',
            message: 'Ada petugas yang masih dicatat lebih dari satu kali.',
          });
        }
      }
      if (
        extraAssignments.some(
          (assignment) =>
            !activeSatpamIds.has(assignment.employeeId) ||
            assignment.shiftType !== 'Lembur Sendiri',
        )
      ) {
        anomalies.push({
          code: 'INACTIVE_OR_MISMATCHED_GUARD',
          severity: 'blocking',
          message: 'Petugas tambahan atau kategori upahnya belum sesuai.',
        });
      }
      const isUntouchedApprovedRow = (assignment: AuditorEditAssignment) => {
        if (!isApprovedEditBranch || !assignment.reportId) return false;
        const original = oldReportById.get(assignment.reportId);
        return Boolean(
          original &&
            original.employeeId === assignment.employeeId &&
            original.shiftType === assignment.shiftType &&
            original.postId === assignment.postId,
        );
      };
      if (
        canonicalAssignments.some(
          (assignment) =>
            !isUntouchedApprovedRow(assignment) &&
            assignment.assignmentKind === 'primary' &&
            (assignment.shiftType === 'Harian' ||
              assignment.shiftType === 'Jumat & Libur') &&
            // An outside-team substitution defaults to Harian by design. It
            // is a reviewable schedule deviation, not a calendar-pay error.
            !(
              assignment.employeeId === String(teamData.ketuaShiftId || '') ||
              !teamRoster.has(assignment.employeeId) ||
              assignment.postId === 'Pos 9' &&
              pos9GuardIds.has(assignment.employeeId)
            ) &&
            assignment.shiftType !== expectedRegularPayType,
        )
      ) {
        anomalies.push({
          code: 'PAY_CLASSIFICATION_MISMATCH',
          severity: 'blocking',
          message: 'Ada kategori upah reguler yang tidak sesuai kalender.',
        });
      }
      if (canonicalEnabled) {
        for (const code of classification?.anomalyCodes || ['DUTY_PLAN_MISSING']) {
          if (anomalies.some((anomaly) => anomaly.code === code)) continue;
          anomalies.push({
            code,
            severity: [
              'EXTRA_NOT_OFF_DUTY',
              'EXTRA_WITH_INCOMPLETE_PRIMARY_ROSTER',
            ].includes(code)
              ? 'blocking'
              : 'warning',
            message:
              code === 'DUTY_PLAN_MISSING'
                ? 'Rencana dinas belum tersedia.'
                : code === 'ACTUAL_ROSTER_DIFFERS'
                  ? 'Roster aktual berbeda dari rencana dinas.'
                  : code === 'POS9_GUARD_MISMATCH'
                    ? 'Pos 9 diisi petugas pengganti. Kepala SatKer perlu memeriksa substitusi ini.'
                    : 'Klasifikasi penugasan tambahan belum sesuai rencana dinas.',
          });
        }
        if (
          dutyPlanSnapshot.exists &&
          Array.isArray(dutyPlanSnapshot.data()?.lateBackfillDates) &&
          dutyPlanSnapshot.data()!.lateBackfillDates.includes(command.dutyDate)
        ) {
          anomalies.push({
            code: 'DUTY_PLAN_BACKFILL_PENDING',
            severity: 'warning',
            message: 'Rencana dinas diterbitkan setelah tanggal ini dimulai (backfill).',
          });
        }
        if (
          dutyPlanSnapshot.exists &&
          dutyPlanSnapshot.data()?.status === 'stale' &&
          Array.isArray(dutyPlanSnapshot.data()?.staleDates) &&
          dutyPlanSnapshot.data()!.staleDates.includes(command.dutyDate)
        ) {
          anomalies.push({
            code: 'DUTY_PLAN_STALE',
            severity: 'blocking',
            message:
              'Susunan regu berubah dan tanggal ini belum diregenerasi.',
          });
        }
      }
      const uniqueAnomalies = anomalies.filter(
        (anomaly, index, list) =>
          list.findIndex((candidate) => candidate.code === anomaly.code) === index,
      );

      // Approved-edit only: this saves straight to 'approved', so it must
      // clear every gate the normal POST approval flow would otherwise apply
      // (duplicate post/guard, incomplete cover, inactive/mismatched
      // employee, pay-classification vs calendar, stale duty plan, ...).
      // 'blocking' anomalies are exactly that gate set.
      const referencedApprovedIds = new Set(
        command.assignments.flatMap((assignment) =>
          assignment.reportId ? [assignment.reportId] : [],
        ),
      );
      const removedApprovedSnapshots = isApprovedEditBranch
        ? oldApprovedReportSnapshots.filter(
            (snapshot) => !referencedApprovedIds.has(snapshot.id),
          )
        : [];
      let approvedEditContext: {
        oldPeriod: string;
        periodChanged: boolean;
        guardKeyForAssignment: Map<number, { oldKey: string | null; newKey: string }>;
      } | null = null;

      if (isApprovedEditBranch) {
        const blockingAnomalies = uniqueAnomalies.filter(
          (anomaly) => anomaly.severity === 'blocking',
        );
        if (blockingAnomalies.length > 0) {
          const formatBlockingAnomaly = (
            anomaly: (typeof blockingAnomalies)[number],
          ) => {
            if (!anomaly.assignmentIndexes?.length) return anomaly.message;
            const postLabels = Array.from(
              new Set(
                anomaly.assignmentIndexes
                  .map((index) => primaryAssignments[index]?.postId)
                  .filter((postId): postId is SatpamPostId => Boolean(postId)),
              ),
            );
            return postLabels.length > 0
              ? `${anomaly.message} (${postLabels.join(', ')})`
              : anomaly.message;
          };
          throw new HttpError(
            409,
            `Koreksi tidak dapat langsung disetujui: ${blockingAnomalies
              .map(formatBlockingAnomaly)
              .join(' ')}`,
          );
        }

        const oldPeriod = String(before.payrollPeriod || '');
        const periodChanged = oldPeriod !== period;
        const oldShiftName = String(before.reportedShiftName || before.shiftName || '');

        const guardKeyForAssignment = new Map<
          number,
          { oldKey: string | null; newKey: string }
        >();
        const guardKeysToRead = new Set<string>();
        canonicalAssignments.forEach((assignment, index) => {
          const original = assignment.reportId
            ? oldReportById.get(assignment.reportId)
            : undefined;
          const oldKey = original
            ? guardDutyIndexId(
                String(original.dutyDate || before.dutyDate || ''),
                String(
                  original.reportedShiftName || original.shiftName || oldShiftName,
                ) as SatpamShiftName,
                String(original.employeeId || ''),
              )
            : null;
          const newKey = guardDutyIndexId(
            command.dutyDate,
            command.shiftName,
            assignment.employeeId,
          );
          guardKeyForAssignment.set(index, { oldKey, newKey });
          if (oldKey !== newKey) guardKeysToRead.add(newKey);
        });

        const touchedEmployeeIds = Array.from(
          new Set(
            [
              ...canonicalAssignments.map((assignment) => assignment.employeeId),
              ...removedApprovedSnapshots.map((snapshot) =>
                String(snapshot.data()?.employeeId || ''),
              ),
            ].filter(Boolean),
          ),
        );
        const slipKeysToRead: Array<[string, string, string]> = [];
        for (const employeeId of touchedEmployeeIds) {
          slipKeysToRead.push([`${period}::${employeeId}`, period, employeeId]);
          if (periodChanged) {
            slipKeysToRead.push([`${oldPeriod}::${employeeId}`, oldPeriod, employeeId]);
          }
        }
        const guardKeyList = Array.from(guardKeysToRead);
        const absenceRefsByEmployee = new Map(
          canonicalAssignments.map((assignment) => [
            assignment.employeeId,
            adminDb
              .collection(SATPAM_ABSENCE_REQUESTS_COLLECTION)
              .doc(satpamDutyKey(assignment.employeeId, command.dutyDate).replaceAll('-', '')),
          ]),
        );

        const [oldPeriodSnapshot, ...restSnapshots] = await Promise.all([
          periodChanged
            ? transaction.get(adminDb.collection('PayrollPeriods').doc(oldPeriod))
            : Promise.resolve(null),
          ...slipKeysToRead.map(([, per, empId]) =>
            transaction.get(
              adminDb.collection('PayrollSlipStates').doc(`${per.replace('-', '_')}_${empId}`),
            ),
          ),
          ...guardKeyList.map((key) =>
            transaction.get(adminDb.collection('GuardDutyIndexes').doc(key)),
          ),
          ...Array.from(absenceRefsByEmployee.values()).map((ref) => transaction.get(ref)),
        ]);
        const slipSnapshots = restSnapshots.slice(0, slipKeysToRead.length);
        const guardIndexSnapshots = restSnapshots.slice(
          slipKeysToRead.length,
          slipKeysToRead.length + guardKeyList.length,
        );
        const absenceSnapshots = restSnapshots.slice(
          slipKeysToRead.length + guardKeyList.length,
        );

        if (periodChanged) {
          assertPeriodAcceptsInput(
            oldPeriodSnapshot?.data() ?? null,
            'Periode payroll lama sudah ditutup; koreksi tidak dapat memindahkan tanggal dinas.',
          );
        }
        const slipSnapshotsByKey = new Map(
          slipKeysToRead.map(([key], idx) => [key, slipSnapshots[idx]]),
        );
        for (const employeeId of touchedEmployeeIds) {
          const newSlip = slipSnapshotsByKey.get(`${period}::${employeeId}`);
          if (newSlip?.exists && isImmutablePayrollStatus(newSlip.data()?.status)) {
            throw new HttpError(
              409,
              'Slip pegawai sudah dikunci/dibayar; gunakan alur koreksi finansial untuk periode ini.',
            );
          }
          if (periodChanged) {
            const oldSlip = slipSnapshotsByKey.get(`${oldPeriod}::${employeeId}`);
            if (oldSlip?.exists && isImmutablePayrollStatus(oldSlip.data()?.status)) {
              throw new HttpError(
                409,
                'Slip pegawai sudah dikunci/dibayar; gunakan alur koreksi finansial untuk periode ini.',
              );
            }
          }
        }
        const guardIndexSnapshotsByKey = new Map(
          guardKeyList.map((key, idx) => [key, guardIndexSnapshots[idx]]),
        );
        for (const [index, { newKey, oldKey }] of guardKeyForAssignment) {
          if (oldKey === newKey) continue;
          const existing = guardIndexSnapshotsByKey.get(newKey);
          if (existing?.exists && existing.data()?.occurrenceId !== command.occurrenceId) {
            const assignment = canonicalAssignments[index];
            const employeeName = String(
              employeeById.get(assignment.employeeId)?.data()?.name || assignment.employeeId,
            );
            throw new HttpError(
              409,
              `${employeeName} sudah memiliki pembayaran pada shift yang sama.`,
            );
          }
        }
        const absenceEmployeeIds = Array.from(absenceRefsByEmployee.keys());
        absenceEmployeeIds.forEach((employeeId, idx) => {
          const snapshot = absenceSnapshots[idx];
          if (
            snapshot?.exists &&
            snapshot.data()?.status === 'approved' &&
            satpamAttendanceReportType(snapshot.data() || {}) === 'izin_resmi'
          ) {
            const employeeName = String(
              employeeById.get(employeeId)?.data()?.name || employeeId,
            );
            throw new HttpError(
              409,
              `${employeeName} memiliki izin disetujui yang menjadi dasar pembayaran pada tanggal ini. Tolak atau hapus petugas dari laporan shift.`,
            );
          }
        });

        approvedEditContext = { oldPeriod, periodChanged, guardKeyForAssignment };
      }

      const revision = command.expectedRevision + 1;
      const { startsAtIso, endsAtIso } = getShiftIsoBounds(
        command.dutyDate,
        command.shiftName,
      );
      const startsAt = admin.firestore.Timestamp.fromDate(new Date(startsAtIso));
      const endsAt = admin.firestore.Timestamp.fromDate(new Date(endsAtIso));
      const editedShiftTimes = satpamShiftTimes(command.dutyDate, command.shiftName);
      const editedRates = satpamRatesForDutyDate(command.dutyDate);
      const now = admin.firestore.FieldValue.serverTimestamp();

      const reportIds = canonicalAssignments.map((assignment, index) =>
        assignment.reportId ||
        activityReportId(
          command.occurrenceId,
          assignment.employeeId,
          `auditor_${index}_${command.requestId.slice(-8)}`,
        ),
      );
      const retainedReportIds = new Set(reportIds);
      markAutoLeaveDirty(transaction, period, 'SATPAM');
      for (const refund of automaticEditRefunds) writeAutomaticLeaveRefund(transaction, refund, actor);
      const removedPendingSnapshots = isApprovedEditBranch
        ? []
        : oldReportSnapshots.filter(
            (snapshot) => snapshot.exists && !retainedReportIds.has(snapshot.id),
          );
      const dutyDateChanged = String(before.dutyDate || '') !== command.dutyDate;
      const changedEmployeeIds = Array.from(
        new Set(
          (dutyDateChanged
            ? [
                ...canonicalAssignments.map((assignment) => assignment.employeeId),
                ...oldReportSnapshots.map((snapshot) =>
                  String(snapshot.data()?.employeeId || ''),
                ),
              ]
            : [
                ...canonicalAssignments.flatMap((assignment) => {
                  const original = assignment.reportId
                    ? oldReportById.get(assignment.reportId)
                    : undefined;
                  if (!original) return [assignment.employeeId];
                  const statusChanged =
                    isApprovedEditBranch && original.status !== 'approved';
                  const employeeChanged =
                    String(original.employeeId || '') !== assignment.employeeId;
                  const shiftTypeChanged =
                    String(original.shiftType || '') !== assignment.shiftType;
                  if (statusChanged || employeeChanged || shiftTypeChanged) {
                    return [
                      assignment.employeeId,
                      String(original.employeeId || ''),
                    ];
                  }
                  return [];
                }),
                ...removedApprovedSnapshots.map((snapshot) =>
                  String(snapshot.data()?.employeeId || ''),
                ),
                ...removedPendingSnapshots.map((snapshot) =>
                  String(snapshot.data()?.employeeId || ''),
                ),
              ]
          ).filter(Boolean),
        ),
      );
      if (isApprovedEditBranch) {
        // Only rows the auditor actually dropped are removed. Untouched
        // declined rows and kept/modified approved rows (overwritten below
        // via `transaction.set`) are left alone.
        removedApprovedSnapshots.forEach((snapshot) => {
          transaction.delete(snapshot.ref);
          transaction.delete(adminDb.collection('PayrollLedgerEntries').doc(snapshot.id));
          const removedData = snapshot.data() || {};
          const removedDutyDate = String(removedData.dutyDate || before.dutyDate || '');
          const removedShiftName = String(
            removedData.reportedShiftName ||
              removedData.shiftName ||
              before.reportedShiftName ||
              before.shiftName ||
              '',
          );
          const removedEmployeeId = String(removedData.employeeId || '');
          if (removedDutyDate && removedShiftName && removedEmployeeId) {
            transaction.delete(
              adminDb
                .collection('GuardDutyIndexes')
                .doc(
                  guardDutyIndexId(
                    removedDutyDate,
                    removedShiftName as SatpamShiftName,
                    removedEmployeeId,
                  ),
                ),
            );
          }
        });
      } else {
        removedPendingSnapshots.forEach((snapshot) => transaction.delete(snapshot.ref));
      }
      canonicalAssignments.forEach((assignment, index) => {
        const original = assignment.reportId
          ? oldReportById.get(assignment.reportId)
          : undefined;
        const initialAssignments = Array.isArray(
          before.initialSubmissionSnapshot?.assignments,
        )
          ? before.initialSubmissionSnapshot.assignments
          : [];
        const initialAssignment = initialAssignments.find(
          (item: Record<string, unknown>) =>
            String(item.assignmentKey || '') ===
            String(original?.assignmentKey || ''),
        );
        const employee = employeeById.get(assignment.employeeId);
        const post = SATPAM_POSTS.find((item) => item.id === assignment.postId)!;
        const plannedEmployeeId =
          assignment.assignmentKind === 'primary'
            ? planDay?.assignments.find(
                (planned) => planned.postId === assignment.postId,
              )?.employeeId || null
            : null;
        const reportId = reportIds[index];
        const assignmentKey =
          String(original?.assignmentKey || `auditor_${assignment.postId}_${index}`);
        const approvedNow = isApprovedEditBranch
          ? {
              status: 'approved' as const,
              reviewedAt: now,
              reviewedBy: actor.uid,
              reviewedByRole: actor.role,
              approvedAt: now,
              approvedBy: actor.uid,
              declineReason: '',
              reviewRevision: Number(original?.reviewRevision || 0) + 1,
            }
          : { status: 'pending' as const };
        transaction.set(adminDb.collection('ActivityReports').doc(reportId), {
          employeeId: assignment.employeeId,
          employeeName: String(employee?.data()?.name || assignment.employeeId),
          plannedEmployeeId,
          plannedEmployeeName: plannedEmployeeId
            ? String(
                employeeById.get(plannedEmployeeId)?.data()?.name ||
                  plannedEmployeeId,
              )
            : null,
          jobCategory: 'SATPAM',
          reportKind: 'satpam_shift_assignment',
          period,
          payrollPeriod: period,
          activityName: `Pengamanan di ${post.id}: ${post.name}`,
          activityType: 'Lainnya',
          activityDate: command.dutyDate,
          dutyDate: command.dutyDate,
          timeStart: editedShiftTimes.start,
          timeEnd: editedShiftTimes.end,
          startsAt,
          endsAt,
          ...approvedNow,
          fee: editedRates[assignment.shiftType],
          shiftType: assignment.shiftType,
          assignmentKind: assignment.assignmentKind,
          assignmentKey,
          postId: assignment.postId,
          postName: `${post.id}: ${post.name}`,
          photoUrl: original?.photoUrl || null,
          photoAuditMetadata: original?.photoAuditMetadata || null,
          originalPhotoUrl: original?.originalPhotoUrl || original?.photoUrl || null,
          shiftName: command.shiftName,
          reportedShiftName: command.shiftName,
          suggestedShiftName,
          submittedDutyDate:
            original?.submittedDutyDate ||
            before.initialSubmissionSnapshot?.dutyDate ||
            before.dutyDate,
          submittedShiftName:
            original?.submittedShiftName ||
            before.initialSubmissionSnapshot?.reportedShiftName ||
            before.reportedShiftName ||
            before.shiftName,
          submittedPostId:
            original?.submittedPostId ||
            initialAssignment?.postId ||
            original?.postId ||
            assignment.postId,
          submittedEmployeeId:
            original?.submittedEmployeeId ||
            initialAssignment?.employeeId ||
            original?.employeeId ||
            assignment.employeeId,
          submittedPayType:
            original?.submittedPayType ||
            initialAssignment?.payType ||
            original?.shiftType ||
            assignment.shiftType,
          coveredEmployeeId: assignment.coveredEmployeeId || null,
          overtimeReason: assignment.overtimeReason || null,
          ketuaShiftId: before.ketuaShiftId,
          ketuaShiftName: before.ketuaShiftName,
          sourceOccurrenceId: command.occurrenceId,
          sourceOccurrenceRevision: revision,
          sourceLedgerEntryId: reportId,
          anomalyCodes: uniqueAnomalies.map((anomaly) => anomaly.code),
          auditorActionAt: now,
          reviewOwnerUid: actor.uid,
          rateVersion: satpamRateVersionForDutyDate(command.dutyDate),
          holidayCalendarVersion: `PERIOD-${period}-R${periodCalendar.revision}`,
          calendarRevision: periodCalendar.revision,
          dutyPlanId: dutyPlanSnapshot.exists ? dutyPlanRef.id : null,
          dutyPlanRevision: dutyPlanSnapshot.exists
            ? Number(dutyPlanSnapshot.data()?.revision || 0)
            : null,
          submittedAt: original?.submittedAt || now,
          auditorEditedAt: now,
          auditorEditedBy: actor.uid,
          schemaVersion: 3,
        });

        if (isApprovedEditBranch) {
          transaction.set(
            adminDb.collection('PayrollLedgerEntries').doc(reportId),
            {
              employeeId: assignment.employeeId,
              payrollPeriod: period,
              sourceType: 'satpam_shift',
              sourceId: reportId,
              sourceOccurrenceId: command.occurrenceId,
              payType: assignment.shiftType,
              amount: editedRates[assignment.shiftType],
              currency: 'IDR',
              status: 'posted',
              rateVersion: satpamRateVersionForDutyDate(command.dutyDate),
              dutyDate: command.dutyDate,
              startsAt,
              endsAt,
              approvedBy: actor.uid,
              correctedAt: now,
              correctedBy: actor.uid,
              // `original` is the ActivityReport, which never carried its own
              // `createdAt` (only `submittedAt`) — merge:true means omitting
              // this field here preserves whatever the ledger doc already has
              // for a kept-in-place row, and only a genuinely new row falls
              // back to `now`.
              ...(original ? {} : { createdAt: now }),
              schemaVersion: 1,
            },
            { merge: true },
          );

          const guardKey = approvedEditContext!.guardKeyForAssignment.get(index)!;
          if (guardKey.oldKey !== guardKey.newKey) {
            if (guardKey.oldKey) {
              transaction.delete(
                adminDb.collection('GuardDutyIndexes').doc(guardKey.oldKey),
              );
            }
            transaction.set(
              adminDb.collection('GuardDutyIndexes').doc(guardKey.newKey),
              {
                employeeId: assignment.employeeId,
                occurrenceId: command.occurrenceId,
                reportId,
                dutyDate: command.dutyDate,
                shiftName: command.shiftName,
                startsAt,
                endsAt,
                approvedAt: now,
              },
              { merge: true },
            );
          }
        }
      });

      const finalReportIds = isApprovedEditBranch
        ? [...oldDeclinedReportSnapshots.map((snapshot) => snapshot.id), ...reportIds]
        : reportIds;
      const after = {
        ...before,
        dutyDate: command.dutyDate,
        payrollPeriod: period,
        shiftName: command.shiftName,
        reportedShiftName: command.shiftName,
        suggestedShiftName,
        startsAt,
        endsAt,
        status: isApprovedEditBranch ? 'reviewed' : 'under_review',
        reviewStatus: isApprovedEditBranch
          ? oldDeclinedReportSnapshots.length > 0
            ? 'partially_approved'
            : 'approved'
          : 'auditor_editing',
        revision,
        auditorActionAt: before.auditorActionAt || now,
        reviewOwnerUid: before.reviewOwnerUid || actor.uid,
        anomalyCodes: uniqueAnomalies.map((anomaly) => anomaly.code),
        anomalies: uniqueAnomalies,
        blockingAnomalyCount: uniqueAnomalies.filter(
          (anomaly) => anomaly.severity === 'blocking',
        ).length,
        warningAnomalyCount: uniqueAnomalies.filter(
          (anomaly) => anomaly.severity === 'warning',
        ).length,
        reportIds: finalReportIds,
        pendingReportIds: isApprovedEditBranch ? [] : reportIds,
        assignmentCount: finalReportIds.length,
        pendingAssignmentCount: isApprovedEditBranch ? 0 : reportIds.length,
        approvedAssignmentCount: isApprovedEditBranch ? reportIds.length : 0,
        declinedAssignmentCount: isApprovedEditBranch
          ? oldDeclinedReportSnapshots.length
          : 0,
        holidayCalendarVersion: `PERIOD-${period}-R${periodCalendar.revision}`,
        calendarRevision: periodCalendar.revision,
        dutyPlanId: dutyPlanSnapshot.exists ? dutyPlanRef.id : null,
        dutyPlanRevision: dutyPlanSnapshot.exists
          ? Number(dutyPlanSnapshot.data()?.revision || 0)
          : null,
        plannedAssignmentSnapshot: planDay,
        actualAssignmentSnapshot: canonicalAssignments.map((assignment) => ({
          assignmentKind: assignment.assignmentKind,
          postId: assignment.postId,
          employeeId: assignment.employeeId,
          shiftType: assignment.shiftType,
          coveredEmployeeId: assignment.coveredEmployeeId || null,
        })),
        dutyPlanStale: false,
        auditorEditReason: command.reason,
        auditorEditedAt: now,
        updatedAt: now,
      };
      transaction.set(occurrenceRef, after);
      transaction.create(
        newFinancialAuditRef(),
        buildFinancialAuditRecord(actor, {
          action: 'SATPAM_SHIFT_AUDITOR_EDITED',
          entityType: 'ShiftOccurrence',
          entityId: command.occurrenceId,
          reason: command.reason,
          requestId: command.requestId,
          before,
          after,
          metadata: {
            revision,
            anomalyCodes: uniqueAnomalies.map((anomaly) => anomaly.code),
            removedAssignments: [
              ...removedApprovedSnapshots,
              ...removedPendingSnapshots,
            ].map((snapshot) => ({
              reportId: snapshot.id,
              postId: snapshot.data()?.postId || null,
              employeeId: snapshot.data()?.employeeId || null,
              employeeName: snapshot.data()?.employeeName || null,
              shiftType: snapshot.data()?.shiftType || null,
              fee: Number(snapshot.data()?.fee || 0),
              status: snapshot.data()?.status || null,
              photoUrl: snapshot.data()?.photoUrl || null,
              photoAuditMetadata: snapshot.data()?.photoAuditMetadata || null,
            })),
          },
        }),
      );
      transaction.create(idempotencyRef, {
        actorUid: actor.uid,
        requestId: command.requestId,
        requestHash,
        entityType: 'ShiftOccurrence',
        entityId: command.occurrenceId,
        revision,
        anomalies: uniqueAnomalies,
        createdAt: now,
      });
      const affectedEmployeeIds = isApprovedEditBranch
        ? Array.from(
            new Set(
              [
                ...canonicalAssignments.map((assignment) => assignment.employeeId),
                ...removedApprovedSnapshots.map((snapshot) =>
                  String(snapshot.data()?.employeeId || ''),
                ),
              ].filter(Boolean),
            ),
          )
        : [];
      const affectedPeriods = isApprovedEditBranch
        ? Array.from(
            new Set(
              [period, approvedEditContext?.periodChanged ? approvedEditContext.oldPeriod : null].filter(
                (value): value is string => Boolean(value),
              ),
            ),
          )
        : [period];
      return {
        occurrenceId: command.occurrenceId,
        revision,
        anomalies: uniqueAnomalies,
        affectedEmployeeIds,
        changedEmployeeIds,
        affectedPeriods,
        isApprovedEdit: isApprovedEditBranch,
        idempotent: false,
      };
    });

    if (!result.idempotent) {
      const periodsToReconcile = result.affectedPeriods?.length
        ? result.affectedPeriods
        : [
            String(
              (
                await adminDb.collection('ShiftOccurrences').doc(command.occurrenceId).get()
              ).data()?.payrollPeriod || '',
            ),
          ].filter(Boolean);
      for (const period of periodsToReconcile) {
        await reconcileSatpamPeriodAfterShiftChange(
          period,
          actor,
          result.changedEmployeeIds || [],
        );
      }
      if (result.isApprovedEdit) {
        let propagationSummary: Record<string, number> | null = null;
        let propagationFailed = false;
        for (const period of periodsToReconcile) {
          try {
            const prop = await propagateUraianToDraftSlips(
              {
                scope: 'pekarya',
                periodKey: period.replace('-', '_'),
                periodToken: period,
                jobCategory: 'SATPAM',
                requestId: `${command.requestId}__${period}`,
              },
              actor,
              { autoLeaveReconciled: true },
            );
            if (period === periodsToReconcile[periodsToReconcile.length - 1]) {
              propagationSummary = prop.summary;
            }
          } catch (propError) {
            console.error('Error propagating Satpam Uraian to draft slips:', propError);
            propagationFailed = true;
          }
        }
        return Response.json(
          {
            ...result,
            propagationSummary: propagationFailed ? null : propagationSummary,
            propagationFailed,
          },
          { headers: { 'Cache-Control': 'no-store' } },
        );
      }
    }
    return Response.json(result, {
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (error) {
    return errorResponse(error);
  }
}
