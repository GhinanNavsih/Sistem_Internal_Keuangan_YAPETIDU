import { createHash } from 'node:crypto';
import admin, { adminDb } from '@/lib/firebase-admin';
import {
  guardDutyIndexId,
  hasSatpamShiftEnded,
  isImmutablePayrollStatus,
  satpamRatesForDutyDate,
  satpamRatesForPeriod,
  type SatpamShiftName,
} from '@/lib/payroll/domain';
import {
  reconcileSatpamDuties,
  isActiveSatpamShiftRegistration,
  isSatpamAdvancePlanningPeriod,
  isSatpamDutyPlanRequired,
  isSatpamPlanDayStarted,
  resolveSatpamPlanContinuation,
  satpamHarianCountWithApprovedAbsences,
  satpamDutyKey,
  satpamDutyPlanId,
  SATPAM_DUTY_PLAN_ROTATION_VERSION,
  SATPAM_DUTY_PLAN_SCHEMA_VERSION,
  SATPAM_MONTHLY_ATTENDANCE_BONUS,
  validateAndGenerateSatpamDutyPlan,
  type SatpamDutyPlanDay,
  type SatpamDutyPlanGeneration,
  type SatpamDutyPlanStatus,
  type SatpamPlanContinuation,
  type SatpamRotationSlotAssignment,
} from '@/lib/payroll/satpamDutyPlan';
import { pekaryaPayrollPeriodForDate, pekaryaPayrollWindow } from '@/lib/payroll/pekaryaSpj';
import { buildFinancialAuditRecord, newFinancialAuditRef } from '@/lib/server/audit';
import { HttpError } from '@/lib/server/auth';
import { getSatpamShiftForTeam } from '@/utils/satpamRotation';
import { satpamAttendanceReportType } from '@/lib/payroll/satpamAttendance';
import { emptySatpamShiftCounts, isPayableSatpamOfficialLeave, isSatpamShiftPayReport, satpamOfficialLeavePayment, type SatpamApprovedShiftCounts } from '@/lib/payroll/satpamOfficialLeave';
import { periodCalendarFromData } from '@/lib/payroll/calendar';
import { annualCalendarRef, annualDatesFrom, isPeriodClosed, jakartaToday } from '@/lib/server/payrollPeriod';
import {
  normalizeSatpamUraianEntry,
} from '@/lib/payroll/satpamCompensation';
import type { UraianEntry } from '@/types';
import { ANNUAL_PAID_LEAVE_PAYROLL_POSTS_COLLECTION } from '@/lib/server/annualPaidLeave';
import { SATPAM_QUARTERLY_BONUS_START, withSatpamQuarterlyBonus, type SatpamQuarterlyMonth } from '@/lib/payroll/satpamQuarterlyBonus';
import { evaluateSatpamQuarterlyBonus, satpamQuarterlyBonusAmount, satpamQuarterlyBonusRef, writeSatpamQuarterlyBonus } from './satpamQuarterlyBonus';

export const SATPAM_DUTY_PLANS_COLLECTION = 'SatpamDutyPlans';
export const SATPAM_DUTY_PLAN_REVISIONS_COLLECTION =
  'SatpamDutyPlanRevisions';
export const SATPAM_ABSENCE_REQUESTS_COLLECTION = 'SatpamAbsenceRequests';
export const SATPAM_ABSENCE_ENTITLEMENTS_COLLECTION =
  'SatpamAbsenceEntitlements';
export const SATPAM_DUTY_RECONCILIATIONS_COLLECTION =
  'SatpamDutyReconciliations';

export interface StoredSatpamDutyPlan {
  id: string;
  period: string;
  teamId: string;
  periodStart: string;
  periodEnd: string;
  ketuaShiftId: string;
  fixedPost9EmployeeId: string;
  rotatingEmployeeIds: string[];
  rotationVersion: string;
  rotationStartMode: 'manual' | 'continued';
  continuedFromPlanId?: string | null;
  continuedFromRevision?: number | null;
  firstDayAssignments?: SatpamRotationSlotAssignment[];
  rosterEmployeeIds: string[];
  reconciliationEmployeeIds?: string[];
  rosterSnapshot: Array<{
    employeeId: string;
    name: string;
    nipy: string;
    dutyRole?: 'ketua' | 'fixed_pos_9' | 'rotating';
  }>;
  seedDays: SatpamDutyPlanDay[];
  generatedDays: SatpamDutyPlanDay[];
  status: SatpamDutyPlanStatus;
  revision: number;
  lateBackfillDates: string[];
  staleDates: string[];
  publishedAt?: unknown;
  publishedBy?: string;
  autoPublished?: boolean;
}

export interface SatpamDutyPlanContext {
  plan: StoredSatpamDutyPlan | null;
  day: SatpamDutyPlanDay | null;
}

export interface SatpamDutyReconciliationView {
  period: string;
  generatedAtIso: string;
  periodComplete: boolean;
  quarterlyMonths: Record<string, SatpamQuarterlyMonth>;
  plans: Array<{
    planId: string;
    teamId: string;
    ketuaShiftId: string;
    fixedPost9EmployeeId: string;
    status: SatpamDutyPlanStatus;
    revision: number;
    lateBackfillDates: string[];
    missingOccurrenceDates: string[];
    pendingOccurrenceDates: string[];
    employees: Array<{
      employeeId: string;
      employeeName: string;
      requiredDuties: number;
      bonusTargetDuties: number;
      workedShiftCount: number;
      fulfilledDuties: number;
      fulfilledByWork: number;
      fulfilledByAbsence: number;
      missedDuties: number;
      pendingDuties: number;
      conflictingDuties: number;
      extraDuties: number;
      eligibleForBonus: boolean;
      bonusCount: 0 | 1;
      bonusAmount: number;
      approvedAbsenceCount: number;
      approvedAbsenceHarianCount: number;
      approvedAbsencePremiumCount: number;
      approvedShiftCounts: SatpamApprovedShiftCounts;
      gantiLiburCount: number;
      annualPaidLeaveCount: number;
      annualPaidLeaveHarianCount: number;
      annualPaidLeavePremiumCount: number;
    }>;
  }>;
  pendingAbsenceCount: number;
  conflictCount: number;
  unassignedExternalEmployees: Array<{
    employeeId: string;
    employeeName: string;
    extraDuties: number;
    gantiLiburCount: number;
    annualPaidLeaveCount: number;
    annualPaidLeaveHarianCount: number;
    annualPaidLeavePremiumCount: number;
    approvedShiftCounts: SatpamApprovedShiftCounts;
    eligibleForBonus: false;
    bonusAmount: 0;
  }>;
  blockers: string[];
}

export async function loadSatpamDutyPlan(
  period: string,
  teamId: string,
): Promise<StoredSatpamDutyPlan | null> {
  const planSnapshot = await adminDb
    .collection(SATPAM_DUTY_PLANS_COLLECTION)
    .doc(satpamDutyPlanId(period, teamId))
    .get();
  if (!planSnapshot.exists) return null;
  return {
    id: planSnapshot.id,
    ...(planSnapshot.data() as Omit<StoredSatpamDutyPlan, 'id'>),
  };
}

export async function loadSatpamDutyPlanContext(
  period: string,
  teamId: string,
  dutyDate: string,
): Promise<SatpamDutyPlanContext> {
  const plan = await loadSatpamDutyPlan(period, teamId);
  if (!plan) return { plan: null, day: null };
  const day =
    plan.generatedDays.find((candidate) => candidate.dutyDate === dutyDate) ||
    null;
  return { plan, day };
}

export async function findSatpamTeamForEmployee(employeeId: string): Promise<{
  teamId: string;
  ketuaShiftId: string;
  rosterEmployeeIds: string[];
} | null> {
  const teamsSnapshot = await adminDb.collection('SatpamShiftTeams').get();
  const match = teamsSnapshot.docs.find((snapshot) => {
    const data = snapshot.data();
    return (
      data.ketuaShiftId === employeeId ||
      (Array.isArray(data.memberEmployeeIds) &&
        data.memberEmployeeIds.includes(employeeId))
    );
  });
  if (!match) return null;
  const data = match.data();
  return {
    teamId: match.id,
    ketuaShiftId: String(data.ketuaShiftId || ''),
    rosterEmployeeIds: Array.from(
      new Set<string>([
        String(data.ketuaShiftId || ''),
        ...(Array.isArray(data.memberEmployeeIds)
          ? data.memberEmployeeIds.filter(
              (value: unknown): value is string => typeof value === 'string',
            )
          : []),
      ]),
    ).filter(Boolean),
  };
}

export interface SatpamShiftRegistration {
  id: string;
  employeeId: string;
  dutyDate: string;
  shiftName: string | null;
  postId: string | null;
  postName: string | null;
  shiftType: string | null;
  assignmentKind: string | null;
  status: string;
  ketuaShiftId: string | null;
  ketuaShiftName: string | null;
  sourceOccurrenceId: string | null;
}

/**
 * Loads active shift registrations made through the Ketua Shift workflow.
 * This is deliberately computed from ActivityReports so a leave reviewer sees
 * a current warning even when the request itself was created earlier.
 */
export async function loadSatpamShiftRegistrations(
  period: string,
): Promise<SatpamShiftRegistration[]> {
  const snapshot = await adminDb
    .collection('ActivityReports')
    .where('period', '==', period)
    .get();

  return snapshot.docs
    .flatMap((document) => {
      const report = document.data();
      if (!isActiveSatpamShiftRegistration(report)) return [];
      const employeeId = String(report.employeeId || '');
      const dutyDate = String(report.dutyDate || report.activityDate || '');
      if (!employeeId || !/^\d{4}-\d{2}-\d{2}$/.test(dutyDate)) return [];
      const status = String(report.status || 'approved');
      return [{
        id: document.id,
        employeeId,
        dutyDate,
        shiftName: report.reportedShiftName || report.shiftName
          ? String(report.reportedShiftName || report.shiftName)
          : null,
        postId: report.postId ? String(report.postId) : null,
        postName: report.postName ? String(report.postName) : null,
        shiftType: report.shiftType ? String(report.shiftType) : null,
        assignmentKind: report.assignmentKind
          ? String(report.assignmentKind)
          : null,
        status,
        ketuaShiftId: report.ketuaShiftId ? String(report.ketuaShiftId) : null,
        ketuaShiftName: report.ketuaShiftName
          ? String(report.ketuaShiftName)
          : null,
        sourceOccurrenceId: report.sourceOccurrenceId
          ? String(report.sourceOccurrenceId)
          : null,
      } satisfies SatpamShiftRegistration];
    })
    .sort((left, right) =>
      `${right.dutyDate}__${right.id}`.localeCompare(
        `${left.dutyDate}__${left.id}`,
      ),
    );
}

export async function buildSatpamDutyReconciliation(
  period: string,
  now: Date = new Date(),
): Promise<SatpamDutyReconciliationView> {
  const [
    planSnapshot,
    occurrenceSnapshot,
    absenceSnapshot,
    employeeSnapshot,
    uraianSnapshot,
    periodSnapshot,
    holidaySnapshot,
    reportQuerySnapshot,
    annualPaidLeaveSnapshot,
    gantiLiburSnapshot,
  ] = await Promise.all([
    adminDb
      .collection(SATPAM_DUTY_PLANS_COLLECTION)
      .where('period', '==', period)
      .get(),
    adminDb
      .collection('ShiftOccurrences')
      .where('payrollPeriod', '==', period)
      .get(),
    adminDb
      .collection(SATPAM_ABSENCE_REQUESTS_COLLECTION)
      .where('period', '==', period)
      .get(),
    adminDb.collection('Employees_BlueCollar').get(),
    adminDb
      .collection('UraianGaji')
      .doc(`${period.replace('-', '_')}_SATPAM`)
      .get(),
    adminDb.collection('PayrollPeriods').doc(period).get(),
    annualCalendarRef(period).get(),
    adminDb.collection('ActivityReports').where('period', '==', period).get(),
    adminDb
      .collection(ANNUAL_PAID_LEAVE_PAYROLL_POSTS_COLLECTION)
      .where('period', '==', period)
      .get(),
    adminDb.collection('GantiLiburRequests').where('dayOffPeriod', '==', period).get(),
  ]);
  const plans: StoredSatpamDutyPlan[] = planSnapshot.docs.map((snapshot) => ({
    id: snapshot.id,
    ...(snapshot.data() as Omit<StoredSatpamDutyPlan, 'id'>),
  }));
  const employeesById = new Map(
    employeeSnapshot.docs.map((snapshot) => [
      snapshot.id,
      String(snapshot.data().name || snapshot.id),
    ]),
  );
  const reportSnapshots = reportQuerySnapshot.docs;
  const payrollEmployeeIds = Array.from(new Set([
    ...plans.flatMap((plan) => plan.reconciliationEmployeeIds || plan.rosterEmployeeIds),
    ...absenceSnapshot.docs.map((snapshot) => String(snapshot.data().employeeId || '')),
  ])).filter(Boolean);
  const slipSnapshots = payrollEmployeeIds.length ? await adminDb.getAll(...payrollEmployeeIds.map((id) =>
    adminDb.doc(`PayrollSlipStates/${period.replace('-', '_')}_${id}`),
  )) : [];
  const immutableEmployeeIds = new Set(payrollEmployeeIds.filter((_, index) => isImmutablePayrollStatus(slipSnapshots[index]?.data()?.status)));
  const calendar = periodCalendarFromData(period, periodSnapshot.data(), annualDatesFrom(holidaySnapshot));
  const premiumDates = new Set(calendar.premiumDates);
  const fulfilledWorkKeys = new Set<string>();
  const extraDutyKeys = new Set<string>();
  const extraDutyEmployeeIds = new Set<string>();
  const approvedAbsenceKeys = new Set<string>();
  const approvedAbsenceCounts = new Map<string, number>();
  const approvedAbsencePayCounts = new Map<string, { harian: number; premium: number }>();
  const officialLeaveKeys = new Set<string>();
  const shiftCountsByEmployee = new Map<string, SatpamApprovedShiftCounts>();
  const countedFinancialSources = new Set<string>();
  const workedShiftCountsByEmployee = new Map<string, number>();
  const annualPaidLeaveCounts = new Map<
    string,
    { harian: number; premium: number }
  >();
  const annualPaidLeaveEmployeeIds = new Set<string>();
  const gantiLiburCounts = new Map<string, number>();
  const conflictKeys = new Set<string>();
  const quarterlyAssignedDates = new Map<string, Set<string>>();
  const quarterlyWorkedShifts = new Map<string, Set<string>>();

  // Cuti counts as a worked shift for the monthly bonus, but only on a date
  // the plan really assigns the guard to a post; leave on a Libur date is not
  // a duty and must not lift the count above the target.
  const plannedPostDutyKeys = new Set(
    plans.flatMap((plan) =>
      plan.generatedDays.flatMap((day) =>
        day.assignments.map((assignment) =>
          satpamDutyKey(assignment.employeeId, day.dutyDate),
        ),
      ),
    ),
  );
  if (period >= SATPAM_QUARTERLY_BONUS_START) {
    for (const plan of plans) {
      for (const day of plan.generatedDays) {
        for (const { employeeId } of day.assignments) {
          const dates = quarterlyAssignedDates.get(employeeId) ?? new Set<string>();
          dates.add(day.dutyDate);
          quarterlyAssignedDates.set(employeeId, dates);
        }
      }
    }
  }

  for (const paidLeaveDocument of annualPaidLeaveSnapshot.docs) {
    const paidLeave = paidLeaveDocument.data();
    if (paidLeave.status !== 'posted' || paidLeave.category !== 'SATPAM') continue;
    const employeeId = String(paidLeave.employeeId || '');
    const leaveDate = String(paidLeave.leaveDate || '');
    if (!employeeId || !leaveDate) continue;
    const key = satpamDutyKey(employeeId, leaveDate);
    approvedAbsenceKeys.add(key);
    annualPaidLeaveEmployeeIds.add(employeeId);
    workedShiftCountsByEmployee.set(
      employeeId,
      Number(workedShiftCountsByEmployee.get(employeeId) || 0) +
        (plannedPostDutyKeys.has(key) ? 1 : 0),
    );
    const counts = annualPaidLeaveCounts.get(employeeId) || { harian: 0, premium: 0 };
    if (paidLeave.payType === 'Jumat & Libur') counts.premium += 1;
    else counts.harian += 1;
    annualPaidLeaveCounts.set(employeeId, counts);
    if (fulfilledWorkKeys.has(key)) conflictKeys.add(key);
  }

  for (const document of gantiLiburSnapshot.docs) {
    const dayOff = document.data();
    if (dayOff.status !== 'approved' || dayOff.category !== 'SATPAM' || dayOff.employeeKind !== 'blue_collar') continue;
    const employeeId = String(dayOff.employeeId || '');
    const date = String(dayOff.dayOffDate || '');
    if (!employeeId || !date) continue;
    approvedAbsenceKeys.add(satpamDutyKey(employeeId, date));
    gantiLiburCounts.set(employeeId, (gantiLiburCounts.get(employeeId) || 0) + 1);
    if (!workedShiftCountsByEmployee.has(employeeId)) workedShiftCountsByEmployee.set(employeeId, 0);
  }

  for (const absenceDocument of absenceSnapshot.docs) {
    const absence = absenceDocument.data();
    if (
      absence.status !== 'approved' ||
      satpamAttendanceReportType(absence) === 'scan'
    ) {
      continue;
    }
    const employeeId = String(absence.employeeId || '');
    const dutyDate = String(absence.dutyDate || '');
    if (!employeeId || !dutyDate) continue;
    const key = satpamDutyKey(employeeId, dutyDate);
    const preserveRecordedPayment = isPeriodClosed(periodSnapshot.data()) || immutableEmployeeIds.has(employeeId);
    if (!isPayableSatpamOfficialLeave(absence, preserveRecordedPayment)) continue;
    officialLeaveKeys.add(key);
    const payment = satpamOfficialLeavePayment(dutyDate, premiumDates);
    const payCounts = approvedAbsencePayCounts.get(employeeId) || { harian: 0, premium: 0 };
    const payType = preserveRecordedPayment ? absence.approvedPayType : payment.payType;
    if (payType === 'Jumat & Libur') payCounts.premium += 1;
    else payCounts.harian += 1;
    approvedAbsencePayCounts.set(employeeId, payCounts);
    approvedAbsenceKeys.add(key);
    approvedAbsenceCounts.set(
      employeeId,
      Number(approvedAbsenceCounts.get(employeeId) || 0) + 1,
    );
    // A paid scheduled leave fulfills one duty, regardless of its rate.
    workedShiftCountsByEmployee.set(
      employeeId,
      Number(workedShiftCountsByEmployee.get(employeeId) || 0) + 1,
    );
  }

  for (const reportSnapshot of reportSnapshots) {
    if (!reportSnapshot.exists || reportSnapshot.data()?.status !== 'approved') {
      continue;
    }
    const report = reportSnapshot.data()!;
    const employeeId = String(report.employeeId || '');
    const dutyDate = String(report.dutyDate || report.activityDate || '');
    if (!employeeId || !dutyDate) continue;
    const key = satpamDutyKey(employeeId, dutyDate);
    if (officialLeaveKeys.has(key)) continue;
    if (!isSatpamShiftPayReport(report)) continue;
    const sourceIdentity = String(report.sourceLedgerEntryId || `${report.sourceOccurrenceId || ''}__${report.assignmentKey || reportSnapshot.id}`);
    if (countedFinancialSources.has(sourceIdentity)) continue;
    countedFinancialSources.add(sourceIdentity);
    const shiftType = String(report.shiftType || '');
    const counts = shiftCountsByEmployee.get(employeeId) || emptySatpamShiftCounts();
    if (shiftType === 'Harian') counts.harian += 1;
    if (shiftType === 'Jumat & Libur') counts.jumatLibur += 1;
    if (shiftType === 'Lembur Sendiri') counts.lemburSendiri += 1;
    if (shiftType === 'Lembur Cover') counts.lemburCover += 1;
    shiftCountsByEmployee.set(employeeId, counts);
    if (
      ['Harian', 'Jumat & Libur', 'Lembur Sendiri', 'Lembur Cover'].includes(
        shiftType,
      )
    ) {
      workedShiftCountsByEmployee.set(
        employeeId,
        Number(workedShiftCountsByEmployee.get(employeeId) || 0) + 1,
      );
      if (report.payrollExcludedByApprovedLeave !== true && quarterlyAssignedDates.has(employeeId)) {
        const shifts = quarterlyWorkedShifts.get(employeeId) ?? new Set<string>();
        shifts.add(`${dutyDate}__${String(report.reportedShiftName || report.shiftName || report.sourceOccurrenceId || sourceIdentity).toLowerCase()}`);
        quarterlyWorkedShifts.set(employeeId, shifts);
      }
    }
    if (
      report.assignmentKind === 'primary' &&
      ['Harian', 'Jumat & Libur'].includes(String(report.shiftType || ''))
    ) {
      fulfilledWorkKeys.add(key);
      if (approvedAbsenceKeys.has(key)) conflictKeys.add(key);
    }
    if (['Lembur Cover', 'Lembur Sendiri'].includes(String(report.shiftType || ''))) {
      extraDutyKeys.add(`${key}__${reportSnapshot.id}`);
      extraDutyEmployeeIds.add(employeeId);
    }
  }

  const occurrencesByTeamDate = new Map<
    string,
    FirebaseFirestore.DocumentData
  >();
  for (const occurrence of occurrenceSnapshot.docs) {
    const data = occurrence.data();
    occurrencesByTeamDate.set(
      `${String(data.teamId || '')}__${String(data.dutyDate || '')}`,
      data,
    );
  }

  let allPeriodsComplete = true;
  const planViews = plans.map((plan) => {
    const pendingDutyKeys = new Set<string>();
    const unfinishedDutyKeys = new Set<string>();
    const missingOccurrenceDates: string[] = [];
    const pendingOccurrenceDates: string[] = [];
    for (const day of plan.generatedDays) {
      const occurrence = occurrencesByTeamDate.get(
        `${plan.teamId}__${day.dutyDate}`,
      );
      const shiftEnded = hasSatpamShiftEnded(
        day.dutyDate,
        day.shiftName as SatpamShiftName,
        now,
      );
      if (!shiftEnded) {
        allPeriodsComplete = false;
        day.assignments.forEach((assignment) =>
          unfinishedDutyKeys.add(satpamDutyKey(assignment.employeeId, day.dutyDate)),
        );
        continue;
      }
      if (!occurrence) {
        missingOccurrenceDates.push(day.dutyDate);
        day.assignments.forEach((assignment) =>
          pendingDutyKeys.add(satpamDutyKey(assignment.employeeId, day.dutyDate)),
        );
        continue;
      }
      if (
        ['pending_review', 'under_review'].includes(
          String(occurrence.status || occurrence.reviewStatus || ''),
        ) ||
        Number(occurrence.pendingAssignmentCount || 0) > 0
      ) {
        pendingOccurrenceDates.push(day.dutyDate);
        day.assignments.forEach((assignment) =>
          pendingDutyKeys.add(satpamDutyKey(assignment.employeeId, day.dutyDate)),
        );
      }
    }
    const employeeResults = reconcileSatpamDuties({
      employeeIds:
        plan.reconciliationEmployeeIds || plan.rosterEmployeeIds,
      planDays: plan.generatedDays,
      fulfilledWorkKeys,
      approvedAbsenceKeys,
      pendingDutyKeys,
      unfinishedDutyKeys,
      extraDutyKeys,
      period,
      monthlyTargetCapEmployeeIds: new Set([
        plan.ketuaShiftId,
        plan.fixedPost9EmployeeId,
      ]),
      workedShiftCountsByEmployee,
      periodComplete:
        plan.generatedDays.every((day) =>
          hasSatpamShiftEnded(day.dutyDate, day.shiftName, now),
        ),
    }).map((employee) => ({
      ...employee,
      employeeName: employeesById.get(employee.employeeId) || employee.employeeId,
      approvedAbsenceCount: Number(
        approvedAbsenceCounts.get(employee.employeeId) || 0,
      ),
      approvedAbsenceHarianCount: approvedAbsencePayCounts.get(employee.employeeId)?.harian || 0,
      approvedAbsencePremiumCount: approvedAbsencePayCounts.get(employee.employeeId)?.premium || 0,
      approvedShiftCounts: shiftCountsByEmployee.get(employee.employeeId) || emptySatpamShiftCounts(),
      gantiLiburCount: gantiLiburCounts.get(employee.employeeId) || 0,
      annualPaidLeaveCount:
        Number(annualPaidLeaveCounts.get(employee.employeeId)?.harian || 0) +
        Number(annualPaidLeaveCounts.get(employee.employeeId)?.premium || 0),
      annualPaidLeaveHarianCount: Number(
        annualPaidLeaveCounts.get(employee.employeeId)?.harian || 0,
      ),
      annualPaidLeavePremiumCount: Number(
        annualPaidLeaveCounts.get(employee.employeeId)?.premium || 0,
      ),
    }));
    return {
      planId: plan.id,
      teamId: plan.teamId,
      ketuaShiftId: plan.ketuaShiftId,
      fixedPost9EmployeeId: plan.fixedPost9EmployeeId,
      status: plan.status,
      revision: plan.revision,
      lateBackfillDates: plan.lateBackfillDates || [],
      missingOccurrenceDates,
      pendingOccurrenceDates,
      employees: employeeResults,
    };
  });

  const pendingAbsenceCount = absenceSnapshot.docs.filter(
    (snapshot) =>
      snapshot.data().status === 'pending' &&
      satpamAttendanceReportType(snapshot.data()) === 'izin_resmi',
  ).length;
  const blockers: string[] = [];
  if (!uraianSnapshot.exists) {
    blockers.push('Rekap Uraian Satpam belum dibuat untuk periode ini.');
  }
  // 'pending_backfill_review' is legacy: no write path in duty-plans/route.ts
  // still produces it (a full publish always writes 'published', and neither
  // edit_day nor swap_libur_days touches status at all), and the Ketua Shift's
  // own panel already treats it as a finished publish — hides the publish
  // form (hasPublishedPlan) and labels it "Dipublikasikan (Backfill)", not
  // pending. Since nothing in the app can ever move a plan out of this status
  // again, holding the payroll gate to a stricter bar than the rest of the
  // system would permanently strand any plan still carrying it.
  if (
    plans.some(
      (plan) =>
        plan.status !== 'published' && plan.status !== 'pending_backfill_review',
    )
  ) {
    blockers.push('Ada rencana dinas yang belum berstatus dipublikasikan.');
  }
  if (planViews.some((plan) => plan.missingOccurrenceDates.length > 0)) {
    blockers.push('Ada tanggal dinas yang belum memiliki laporan regu.');
  }
  if (planViews.some((plan) => plan.pendingOccurrenceDates.length > 0)) {
    blockers.push('Ada laporan regu yang belum selesai diperiksa.');
  }
  if (pendingAbsenceCount > 0) {
    blockers.push('Ada pengajuan izin Satpam yang belum diputuskan.');
  }
  if (gantiLiburSnapshot.docs.some((doc) => doc.data().category === 'SATPAM' && doc.data().status === 'pending')) {
    blockers.push('Ada pengajuan ganti libur Satpam yang belum diputuskan.');
  }
  if (conflictKeys.size > 0) {
    blockers.push('Ada konflik antara izin disetujui dan laporan bekerja.');
  }
  const plannedEmployeeIds = new Set(
    plans.flatMap(
      (plan) => plan.reconciliationEmployeeIds || plan.rosterEmployeeIds,
    ),
  );
  // External substitutes have no planned duties, but retain their reviewed work.
  // Reuse the period's ActivityReports snapshot instead of re-querying it in syncSatpamDutyReconciliation.
  const externalShiftCountsByEmployee = new Map<string, SatpamApprovedShiftCounts>();
  const countedExternalSources = new Set<string>();
  for (const snapshot of reportSnapshots) {
    const report = snapshot.data();
    const employeeId = String(report.employeeId || '');
    if (!employeeId || plannedEmployeeIds.has(employeeId)) continue;
    if (report.status !== 'approved' || !isSatpamShiftPayReport(report) || report.payrollExcludedByApprovedLeave === true) continue;
    const source = String(report.sourceLedgerEntryId || snapshot.id);
    if (countedExternalSources.has(source)) continue;
    countedExternalSources.add(source);
    const counts = externalShiftCountsByEmployee.get(employeeId) || emptySatpamShiftCounts();
    if (report.shiftType === 'Harian') counts.harian += 1;
    if (report.shiftType === 'Jumat & Libur') counts.jumatLibur += 1;
    if (report.shiftType === 'Lembur Sendiri') counts.lemburSendiri += 1;
    if (report.shiftType === 'Lembur Cover') counts.lemburCover += 1;
    externalShiftCountsByEmployee.set(employeeId, counts);
  }
  const unassignedExternalEmployees = Array.from(
    new Set([
      ...extraDutyEmployeeIds,
      ...annualPaidLeaveEmployeeIds,
      ...gantiLiburCounts.keys(),
      ...externalShiftCountsByEmployee.keys(),
    ]),
  )
    .filter((employeeId) => !plannedEmployeeIds.has(employeeId))
    .map((employeeId) => ({
      employeeId,
      employeeName: employeesById.get(employeeId) || employeeId,
      extraDuties: Array.from(extraDutyKeys).filter((key) =>
        key.startsWith(`${employeeId}__`),
      ).length,
      gantiLiburCount: gantiLiburCounts.get(employeeId) || 0,
      annualPaidLeaveCount:
        Number(annualPaidLeaveCounts.get(employeeId)?.harian || 0) +
        Number(annualPaidLeaveCounts.get(employeeId)?.premium || 0),
      annualPaidLeaveHarianCount: Number(
        annualPaidLeaveCounts.get(employeeId)?.harian || 0,
      ),
      annualPaidLeavePremiumCount: Number(
        annualPaidLeaveCounts.get(employeeId)?.premium || 0,
      ),
      approvedShiftCounts:
        externalShiftCountsByEmployee.get(employeeId) || emptySatpamShiftCounts(),
      eligibleForBonus: false as const,
      bonusAmount: 0 as const,
    }));

  return {
    period,
    generatedAtIso: now.toISOString(),
    periodComplete: allPeriodsComplete && plans.length > 0,
    quarterlyMonths: Object.fromEntries([...quarterlyAssignedDates].map(([id, dates]) => [id, {
      assigned: dates.size,
      worked: quarterlyWorkedShifts.get(id)?.size ?? 0,
      awarded: false,
    }])),
    plans: planViews,
    pendingAbsenceCount,
    conflictCount: conflictKeys.size,
    unassignedExternalEmployees,
    blockers,
  };
}

export async function syncSatpamDutyReconciliation(
  period: string,
  actorUid = 'system',
  options: { autoLeaveRevision?: number } = {},
): Promise<SatpamDutyReconciliationView> {
  const view = await buildSatpamDutyReconciliation(period);
  const rates = satpamRatesForPeriod(period);
  const shiftCountsByEmployee = new Map<string, SatpamApprovedShiftCounts>();
  for (const plan of view.plans) {
    for (const employee of plan.employees) shiftCountsByEmployee.set(employee.employeeId, employee.approvedShiftCounts);
  }
  for (const external of view.unassignedExternalEmployees) {
    shiftCountsByEmployee.set(external.employeeId, external.approvedShiftCounts);
  }
  const now = admin.firestore.FieldValue.serverTimestamp();
  const uraianRef = adminDb
    .collection('UraianGaji')
    .doc(`${period.replace('-', '_')}_SATPAM`);
  const periodRef = adminDb.collection('PayrollPeriods').doc(period);
  await adminDb.runTransaction(async (transaction) => {
    const quarterlyBefore = period >= SATPAM_QUARTERLY_BONUS_START
      ? (await transaction.get(satpamQuarterlyBonusRef(period))).data()
      : undefined;
    if (quarterlyBefore?.generatedAtIso > view.generatedAtIso) return;
    const employeeIds = Array.from(new Set([
      ...view.plans.flatMap((plan) => plan.employees.map((employee) => employee.employeeId)),
      ...view.unassignedExternalEmployees.map((employee) => employee.employeeId),
      ...Object.keys(quarterlyBefore?.employees ?? {}),
    ]));
    const autoLeaveStateRef = adminDb.doc(`PekaryaAutoLeaveStates/${period.replace('-', '_')}__SATPAM`);
    const [periodSnapshot, uraianSnapshot, autoLeaveState, ...slipSnapshots] = await Promise.all([
      transaction.get(periodRef),
      transaction.get(uraianRef),
      transaction.get(autoLeaveStateRef),
      ...employeeIds.map((id) => transaction.get(adminDb.doc(`PayrollSlipStates/${period.replace('-', '_')}_${id}`))),
    ]);
    const immutableEmployeeIds = new Set(employeeIds.filter((_, index) => isImmutablePayrollStatus(slipSnapshots[index]?.data()?.status)));
    if (periodSnapshot.data()?.attendanceStatus === 'closed') {
      throw new Error(
        `Periode payroll ${period} sudah ditutup; rekonsiliasi tidak dapat mengubah data historis.`,
      );
    }
    const canFinalizeQuarterly = period >= SATPAM_QUARTERLY_BONUS_START && view.periodComplete &&
      view.blockers.length === 0 && (autoLeaveState.data()?.dirty !== true || options.autoLeaveRevision !== undefined);
    const teams = canFinalizeQuarterly ? await transaction.get(adminDb.collection('SatpamShiftTeams')) : null;
    const quarterly = period >= SATPAM_QUARTERLY_BONUS_START && uraianSnapshot.exists
      ? await evaluateSatpamQuarterlyBonus(transaction, {
        period,
        employees: view.quarterlyMonths,
        generatedAtIso: view.generatedAtIso,
        ready: Boolean(teams?.size && view.plans.length === teams.size && teams.docs.every((team) => view.plans.some((plan) => plan.teamId === team.id))),
      })
      : null;
    if (quarterly) writeSatpamQuarterlyBonus(transaction, quarterly, quarterlyBefore, slipSnapshots, actorUid);
    for (const plan of view.plans) {
      for (const employee of plan.employees) {
        const reconciliationId = `${period.replace('-', '')}__${plan.teamId}__${employee.employeeId}`;
        transaction.set(
          adminDb
            .collection(SATPAM_DUTY_RECONCILIATIONS_COLLECTION)
            .doc(reconciliationId),
          {
            period,
            teamId: plan.teamId,
            planId: plan.planId,
            planRevision: plan.revision,
            ...employee,
            generatedAt: now,
            generatedBy: actorUid,
            schemaVersion: 1,
          },
        );
      }
    }
    if (options.autoLeaveRevision !== undefined && Number(autoLeaveState.data()?.revision || 0) !== options.autoLeaveRevision) {
      throw new Error('Kredit cuti Satpam berubah saat rekonsiliasi; ulangi sinkronisasi.');
    }
    if (!uraianSnapshot.exists && options.autoLeaveRevision === undefined) return;
    const uraian = uraianSnapshot.data() || {};
    // July 2026 is a paper-based Satpam pilot. Once an authorised Satker
    // user saves the manual bonus column, later duty-plan reconciliation must
    // refresh shift counts without replacing that explicit 0/1 decision.
    const manualSatpamBonusOverride =
      period === '2026-07' &&
      uraian.satpamMonthlyBonusManualOverride === true;
    const entries =
      uraian.entries && typeof uraian.entries === 'object'
        ? { ...(uraian.entries as Record<string, Record<string, unknown>>) }
        : {};
    const reconciledEmployeeIds = new Set<string>();
    for (const plan of view.plans) {
      for (const employee of plan.employees) {
        reconciledEmployeeIds.add(employee.employeeId);
        if (immutableEmployeeIds.has(employee.employeeId)) continue;
        const existing = entries[employee.employeeId] || {};
        const existingValues =
          existing.values && typeof existing.values === 'object'
            ? { ...(existing.values as Record<string, number>) }
            : {};
        const existingCounts =
          existing.counts && typeof existing.counts === 'object'
            ? { ...(existing.counts as Record<string, number>) }
            : {};
        const normalizedExisting = normalizeSatpamUraianEntry(
          {
            ...existing,
            employeeId: employee.employeeId,
            name: employee.employeeName,
            values: existingValues,
            counts: existingCounts,
          } as UraianEntry,
          employee.employeeId === plan.ketuaShiftId,
          period,
        );
        const values = { ...normalizedExisting.values };
        const counts = { ...(normalizedExisting.counts || {}) };
        const shiftCounts = shiftCountsByEmployee.get(employee.employeeId) || {
          harian: 0,
          jumatLibur: 0,
          lemburSendiri: 0,
          lemburCover: 0,
        };
        const totalHarianCount = satpamHarianCountWithApprovedAbsences(
          shiftCounts.harian,
          employee.approvedAbsenceHarianCount,
        ) + employee.annualPaidLeaveHarianCount + employee.gantiLiburCount;
        counts.harian = totalHarianCount;
        values.harian = totalHarianCount * rates.Harian;
        counts.jumatLibur =
          shiftCounts.jumatLibur + employee.approvedAbsencePremiumCount + employee.annualPaidLeavePremiumCount;
        values.jumatLibur =
          counts.jumatLibur * rates['Jumat & Libur'];
        counts.lemburSendiri = shiftCounts.lemburSendiri;
        values.lemburSendiri =
          shiftCounts.lemburSendiri * rates['Lembur Sendiri'];
        counts.lemburCover = shiftCounts.lemburCover;
        values.lemburCover =
          shiftCounts.lemburCover * rates['Lembur Cover'];
        if (!manualSatpamBonusOverride) {
          counts.bonusPresensiBulanan = employee.bonusCount;
          values.bonusPresensiBulanan = employee.bonusAmount;
        } else {
          const preservedBonusCount = Math.max(
            0,
            Number(
              counts.bonusPresensiBulanan ??
                Number(values.bonusPresensiBulanan || 0) /
                  SATPAM_MONTHLY_ATTENDANCE_BONUS,
            ),
          );
          counts.bonusPresensiBulanan = preservedBonusCount;
          values.bonusPresensiBulanan =
            preservedBonusCount * SATPAM_MONTHLY_ATTENDANCE_BONUS;
        }
        entries[employee.employeeId] = {
          ...existing,
          employeeId: employee.employeeId,
          name: employee.employeeName,
          values,
          counts,
          satpamDutySource: {
            planId: plan.planId,
            planRevision: plan.revision,
            approvedAbsenceCount: employee.approvedAbsenceCount,
            approvedAbsenceHarianCount: employee.approvedAbsenceHarianCount,
            approvedAbsencePremiumCount: employee.approvedAbsencePremiumCount,
            gantiLiburCount: employee.gantiLiburCount,
            annualPaidLeaveCount: employee.annualPaidLeaveCount,
            annualPaidLeaveHarianCount: employee.annualPaidLeaveHarianCount,
            annualPaidLeavePremiumCount: employee.annualPaidLeavePremiumCount,
            requiredDuties: employee.requiredDuties,
            bonusTargetDuties: employee.bonusTargetDuties,
            workedShiftCount: employee.workedShiftCount,
            fulfilledDuties: employee.fulfilledDuties,
            missedDuties: employee.missedDuties,
            pendingDuties: employee.pendingDuties,
            conflictingDuties: employee.conflictingDuties,
            extraDuties: employee.extraDuties,
            approvedShiftCounts: shiftCounts,
            eligibleForBonus: employee.eligibleForBonus,
            generatedAtIso: view.generatedAtIso,
          },
        };
      }
    }
    for (const external of view.unassignedExternalEmployees) {
      if (reconciledEmployeeIds.has(external.employeeId)) continue;
      if (immutableEmployeeIds.has(external.employeeId)) continue;
      const existing = entries[external.employeeId] || {};
      const shiftCounts = shiftCountsByEmployee.get(external.employeeId) || {
        harian: 0,
        jumatLibur: 0,
        lemburSendiri: 0,
        lemburCover: 0,
      };
      const existingValues =
        existing.values && typeof existing.values === 'object'
          ? { ...(existing.values as Record<string, number>) }
          : {};
      const existingCounts =
        existing.counts && typeof existing.counts === 'object'
          ? { ...(existing.counts as Record<string, number>) }
          : {};
      const normalizedExisting = normalizeSatpamUraianEntry(
        {
          ...existing,
          employeeId: external.employeeId,
          name: external.employeeName,
          values: existingValues,
          counts: existingCounts,
        } as UraianEntry,
        false,
        period,
      );
      const values = { ...normalizedExisting.values };
      const counts = { ...(normalizedExisting.counts || {}) };
      counts.harian = shiftCounts.harian + external.annualPaidLeaveHarianCount + external.gantiLiburCount;
      values.harian = counts.harian * rates.Harian;
      counts.jumatLibur =
        shiftCounts.jumatLibur + external.annualPaidLeavePremiumCount;
      values.jumatLibur =
        counts.jumatLibur * rates['Jumat & Libur'];
      counts.lemburSendiri = shiftCounts.lemburSendiri;
      values.lemburSendiri =
        shiftCounts.lemburSendiri * rates['Lembur Sendiri'];
      counts.lemburCover = shiftCounts.lemburCover;
      values.lemburCover =
        shiftCounts.lemburCover * rates['Lembur Cover'];
      const preservedBonusCount = manualSatpamBonusOverride
        ? Math.max(
            0,
            Number(
              counts.bonusPresensiBulanan ??
                Number(values.bonusPresensiBulanan || 0) /
                  SATPAM_MONTHLY_ATTENDANCE_BONUS,
            ),
          )
        : 0;
      counts.bonusPresensiBulanan = preservedBonusCount;
      values.bonusPresensiBulanan =
        preservedBonusCount * SATPAM_MONTHLY_ATTENDANCE_BONUS;
      entries[external.employeeId] = {
        ...existing,
        employeeId: external.employeeId,
        name: external.employeeName,
        values,
        counts,
        satpamDutySource: {
          planId: null,
          planRevision: null,
          externalSubstitute: true,
          approvedAbsenceCount: 0,
          gantiLiburCount: external.gantiLiburCount,
          annualPaidLeaveCount: external.annualPaidLeaveCount,
          annualPaidLeaveHarianCount: external.annualPaidLeaveHarianCount,
          annualPaidLeavePremiumCount: external.annualPaidLeavePremiumCount,
          requiredDuties: 0,
          fulfilledDuties: 0,
          missedDuties: 0,
          pendingDuties: 0,
          conflictingDuties: 0,
          extraDuties: external.extraDuties,
          eligibleForBonus: false,
          approvedShiftCounts: shiftCounts,
          generatedAtIso: view.generatedAtIso,
        },
      };
    }
    if (quarterly) {
      for (const [id, entry] of Object.entries(entries)) {
        if (immutableEmployeeIds.has(id)) continue;
        entries[id] = { ...withSatpamQuarterlyBonus(entry as unknown as UraianEntry, satpamQuarterlyBonusAmount(quarterly, id)) };
      }
    }
    transaction.set(uraianRef, {
      period,
      jobCategory: 'SATPAM',
      entries,
      satpamDutyReconciliation: {
        generatedAtIso: view.generatedAtIso,
        blockerCount: view.blockers.length,
        ...(quarterly ? { quarterlyBonusReady: quarterly.ready } : {}),
      },
      updatedAt: now,
    }, { merge: true });
    if (options.autoLeaveRevision !== undefined) transaction.set(autoLeaveStateRef, {
      dirty: false, derivedRevision: options.autoLeaveRevision, reconciledAt: now,
    }, { merge: true });
  });
  return view;
}

export function absenceEntitlementData(input: {
  absenceRequestId: string;
  employeeId: string;
  employeeName: string;
  dutyDate: string;
  period: string;
  teamId: string;
  planId: string;
  planRevision: number;
  approvedBy: string;
  approvedAt: FirebaseFirestore.FieldValue;
  payType: 'Harian' | 'Jumat & Libur';
}) {
  return {
    ...input,
    count: 1,
    amount: satpamRatesForDutyDate(input.dutyDate)[input.payType],
    sourceType: 'satpam_approved_absence',
    schemaVersion: 1,
  };
}

export function stableHash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

export function rosterIdsFromTeam(team: FirebaseFirestore.DocumentSnapshot): string[] {
  const data = team.data() || {};
  return Array.from(
    new Set<string>([
      String(data.ketuaShiftId || ''),
      ...(Array.isArray(data.memberEmployeeIds)
        ? data.memberEmployeeIds.filter(
            (value: unknown): value is string => typeof value === 'string',
          )
        : []),
    ]),
  ).filter(Boolean);
}

function previousPayrollPeriod(period: string): string {
  const [year, month] = period.split('-').map(Number);
  const previous = new Date(Date.UTC(year, month - 2, 1));
  return `${previous.getUTCFullYear()}-${String(previous.getUTCMonth() + 1).padStart(2, '0')}`;
}

export async function loadSatpamPlanContinuation(input: {
  period: string;
  teamId: string;
  ketuaShiftId: string;
  rosterEmployeeIds: readonly string[];
  fixedPost9EmployeeId?: string;
}): Promise<SatpamPlanContinuation | null> {
  const previousPeriod = previousPayrollPeriod(input.period);
  const previousPlan = await adminDb
    .collection(SATPAM_DUTY_PLANS_COLLECTION)
    .doc(satpamDutyPlanId(previousPeriod, input.teamId))
    .get();
  return resolveSatpamPlanContinuation({
    previousPlanId: previousPlan.id,
    previousPlan: previousPlan.data(),
    previousPeriodEndsOn: pekaryaPayrollWindow(previousPeriod).endsOn,
    currentPeriodStartsOn: pekaryaPayrollWindow(input.period).startsOn,
    ketuaShiftId: input.ketuaShiftId,
    rosterEmployeeIds: input.rosterEmployeeIds,
    fixedPost9EmployeeId: input.fixedPost9EmployeeId,
  });
}

async function rosterSnapshot(rosterEmployeeIds: string[]) {
  const snapshots = await adminDb.getAll(
    ...rosterEmployeeIds.map((employeeId) =>
      adminDb.collection('Employees_BlueCollar').doc(employeeId),
    ),
  );
  const invalid = snapshots.find((snapshot) => {
    const employee = snapshot.data();
    return (
      !snapshot.exists ||
      employee?.employment?.jobCategory !== 'SATPAM' ||
      (employee?.employment?.status !== 'active' &&
        employee?.flags?.isActive !== true)
    );
  });
  if (invalid) {
    throw new HttpError(
      409,
      `Anggota ${invalid.id} tidak aktif atau bukan Satpam.`,
    );
  }
  return snapshots.map((snapshot) => ({
    employeeId: snapshot.id,
    name: String(snapshot.data()?.name || snapshot.id),
    nipy: String(snapshot.data()?.nipy || ''),
  }));
}

/** Whoever a plan write is recorded against: a signed-in user, or the system. */
type SatpamPlanActor = { uid: string; email: string | null; role: string };

const SATPAM_PLAN_SYSTEM_ACTOR: SatpamPlanActor = {
  uid: 'system',
  email: null,
  role: 'system',
};

/**
 * The single write path for a whole-period duty plan, used by the Ketua's
 * manual publish and by the automatic monthly publish. With `autoPublished`,
 * a plan that already exists is left untouched and the result is null.
 */
export async function publishSatpamDutyPlan(input: {
  actor: SatpamPlanActor;
  period: string;
  teamId: string;
  ketuaShiftId: string;
  rosterEmployeeIds: string[];
  fixedPost9EmployeeId: string;
  rotationStartMode: 'manual' | 'continued';
  firstDayAssignments: SatpamRotationSlotAssignment[];
  continuation: SatpamPlanContinuation | null;
  generation: SatpamDutyPlanGeneration;
  requestId: string;
  requestHash: string;
  expectedRevision: number;
  autoPublished?: boolean;
  now?: Date;
}) {
  const {
    actor,
    period,
    teamId,
    ketuaShiftId,
    rosterEmployeeIds,
    fixedPost9EmployeeId,
    rotationStartMode,
    firstDayAssignments,
    continuation,
    requestId,
    requestHash,
    expectedRevision,
    autoPublished = false,
    now: asOf = new Date(),
  } = input;
  const { generatedDays, seedDays, rotatingEmployeeIds } = input.generation;
  const window = pekaryaPayrollWindow(period);
  const [periodSnapshot, employeeRoster, immutableSlipSnapshot] =
    await Promise.all([
      adminDb.collection('PayrollPeriods').doc(period).get(),
      rosterSnapshot(rosterEmployeeIds),
      adminDb
        .collection('PayrollSlipStates')
        .where('period', '==', period.replace('-', '_'))
        .get(),
    ]);
  const currentPeriod = pekaryaPayrollPeriodForDate(jakartaToday(asOf));
  const advancePlanning = isSatpamAdvancePlanningPeriod(period, asOf);
  // Periods are open by default: the live current period (and any past
  // period nobody has closed yet) accepts a duty plan without ever being
  // explicitly opened. Only the immediately following month is advance-only.
  const openCanonicalPeriod =
    period <= currentPeriod &&
    !isPeriodClosed(periodSnapshot.data()) &&
    isSatpamDutyPlanRequired(period, periodSnapshot.exists ? periodSnapshot.data() : null);
  if (
    !openCanonicalPeriod &&
    !(advancePlanning && !isPeriodClosed(periodSnapshot.data()))
  ) {
    throw new HttpError(
      409,
      'Rencana hanya dapat diterbitkan untuk periode terbuka atau satu periode berikutnya.',
    );
  }
  if (
    immutableSlipSnapshot.docs.some((snapshot) =>
      isImmutablePayrollStatus(snapshot.data().status),
    )
  ) {
    throw new HttpError(
      409,
      'Ada slip immutable pada periode ini; rencana tidak dapat diterbitkan ulang.',
    );
  }
  const lateBackfillDates = generatedDays
    .filter((day) => isSatpamPlanDayStarted(day, asOf))
    .map((day) => day.dutyDate);
  const planRef = adminDb
    .collection(SATPAM_DUTY_PLANS_COLLECTION)
    .doc(satpamDutyPlanId(period, teamId));
  const idempotencyRef = adminDb
    .collection('FinancialIdempotencyKeys')
    .doc(`${actor.uid}__${requestId}`);
  const reportedOccurrencesQuery = adminDb
    .collection('ShiftOccurrences')
    .where('payrollPeriod', '==', period);
  const continuationRef = continuation
    ? adminDb
        .collection(SATPAM_DUTY_PLANS_COLLECTION)
        .doc(continuation.sourcePlanId)
    : null;
  const result = await adminDb.runTransaction(async (transaction) => {
    const [
      planBefore,
      idempotencyBefore,
      reportedOccurrences,
      continuationBefore,
      latestPeriod,
    ] =
      await Promise.all([
        transaction.get(planRef),
        transaction.get(idempotencyRef),
        transaction.get(reportedOccurrencesQuery),
        continuationRef
          ? transaction.get(continuationRef)
          : Promise.resolve(null),
        transaction.get(adminDb.collection('PayrollPeriods').doc(period)),
      ]);
    // Another visitor got there first, or someone published by hand.
    if (autoPublished && planBefore.exists) return null;
    if (idempotencyBefore.exists) {
      if (idempotencyBefore.data()?.requestHash !== requestHash) {
        throw new HttpError(409, 'requestId sudah digunakan untuk rencana berbeda.');
      }
      return {
        planId: planRef.id,
        revision: Number(idempotencyBefore.data()?.revision || expectedRevision),
        firstPublication:
          idempotencyBefore.data()?.firstPublication === true,
        lateBackfillDates:
          idempotencyBefore.data()?.lateBackfillDates || [],
        idempotent: true,
      };
    }
    if (isPeriodClosed(latestPeriod.data())) {
      throw new HttpError(
        409,
        'Periode payroll sudah ditutup; rencana dinas tidak dapat diterbitkan.',
      );
    }
    const currentRevision = planBefore.exists
      ? Number(planBefore.data()?.revision || 0)
      : 0;
    if (currentRevision !== expectedRevision) {
      throw new HttpError(409, 'Rencana telah berubah. Muat ulang sebelum menerbitkan.');
    }
    if (
      continuation &&
      (!continuationBefore?.exists ||
        Number(continuationBefore.data()?.revision || 0) !==
          continuation.sourceRevision)
    ) {
      throw new HttpError(
        409,
        'Rencana periode sebelumnya berubah. Periksa kembali kelanjutan rotasi.',
      );
    }
    const current = planBefore.data() || {};
    const currentDays = new Map<string, SatpamDutyPlanDay>(
      Array.isArray(current.generatedDays)
        ? current.generatedDays.map((day: SatpamDutyPlanDay) => [
            day.dutyDate,
            day,
          ])
        : [],
    );
    const reportedDates = new Set(
      reportedOccurrences.docs
        .filter((occurrence) => occurrence.data().teamId === teamId)
        .map((occurrence) => String(occurrence.data().dutyDate || '')),
    );
    const preservedLockedDates: string[] = [];
    const finalGeneratedDays = generatedDays.map((generatedDay) => {
      const existingDay = currentDays.get(generatedDay.dutyDate);
      if (
        existingDay &&
        (isSatpamPlanDayStarted(existingDay, asOf) ||
          reportedDates.has(existingDay.dutyDate))
      ) {
        preservedLockedDates.push(existingDay.dutyDate);
        return existingDay;
      }
      return generatedDay;
    });
    const reconciliationEmployeeIds = Array.from(
      new Set([
        ...rosterEmployeeIds,
        ...finalGeneratedDays.flatMap((day) => [
          day.offDutyEmployeeId,
          ...day.assignments.map((assignment) => assignment.employeeId),
        ]),
      ]),
    );
    const revision = currentRevision + 1;
    const effectiveLateBackfillDates = planBefore.exists
      ? Array.isArray(current.lateBackfillDates)
        ? current.lateBackfillDates
        : []
      : lateBackfillDates;
    const status = 'published';
    const timestamp = admin.firestore.FieldValue.serverTimestamp();
    const after = {
      period,
      teamId,
      periodStart: window.startsOn,
      periodEnd: window.endsOn,
      ketuaShiftId,
      fixedPost9EmployeeId,
      rotatingEmployeeIds,
      firstDayAssignments,
      rotationVersion: SATPAM_DUTY_PLAN_ROTATION_VERSION,
      rotationStartMode,
      continuedFromPlanId: continuation?.sourcePlanId || null,
      continuedFromRevision: continuation?.sourceRevision || null,
      rosterEmployeeIds,
      reconciliationEmployeeIds,
      rosterSnapshot: employeeRoster.map((employee) => ({
        ...employee,
        dutyRole:
          employee.employeeId === ketuaShiftId
            ? 'ketua'
            : employee.employeeId === fixedPost9EmployeeId
              ? 'fixed_pos_9'
              : 'rotating',
      })),
      seedDays,
      generatedDays: finalGeneratedDays,
      status,
      revision,
      lateBackfillDates: effectiveLateBackfillDates,
      staleDates: [],
      publishedAt: timestamp,
      publishedBy: actor.uid,
      updatedAt: timestamp,
      advancePublished: !openCanonicalPeriod,
      ...(autoPublished ? { autoPublished: true } : {}),
      schemaVersion: SATPAM_DUTY_PLAN_SCHEMA_VERSION,
    };
    transaction.set(planRef, after);
    if (period >= '2026-09') transaction.set(adminDb.doc(`PekaryaAutoLeaveStates/${period.replace('-', '_')}__SATPAM`), {
      period, category: 'SATPAM', dirty: true, revision: admin.firestore.FieldValue.increment(1),
    }, { merge: true });
    transaction.create(
      adminDb
        .collection(SATPAM_DUTY_PLAN_REVISIONS_COLLECTION)
        .doc(`${planRef.id}__r${revision}`),
      {
        planId: planRef.id,
        revision,
        action: autoPublished ? 'auto_published' : 'published',
        before: planBefore.exists ? planBefore.data() : null,
        after,
        actorUid: actor.uid,
        requestId,
        createdAt: timestamp,
      },
    );
    transaction.create(
      newFinancialAuditRef(),
      buildFinancialAuditRecord(actor, {
        action: autoPublished
          ? 'SATPAM_DUTY_PLAN_AUTO_PUBLISHED'
          : 'SATPAM_DUTY_PLAN_PUBLISHED',
        entityType: 'SatpamDutyPlan',
        entityId: planRef.id,
        requestId,
        reason: autoPublished
          ? 'Sistem menerbitkan rencana dinas dengan melanjutkan rotasi periode sebelumnya.'
          : 'Ketua Shift menerbitkan pola rotasi dinas delapan hari.',
        before: planBefore.exists ? planBefore.data() : null,
        after,
        metadata: {
          lateBackfillDates: effectiveLateBackfillDates,
          preservedLockedDates,
          rotationStartMode,
          continuedFromPlanId: continuation?.sourcePlanId || null,
          continuedFromRevision: continuation?.sourceRevision || null,
        },
      }),
    );
    transaction.create(idempotencyRef, {
      actorUid: actor.uid,
      requestId,
      requestHash,
      entityType: 'SatpamDutyPlan',
      entityId: planRef.id,
      revision,
      firstPublication: !planBefore.exists,
      lateBackfillDates: effectiveLateBackfillDates,
      createdAt: timestamp,
    });
    return {
      planId: planRef.id,
      revision,
      status,
      preservedLockedDates,
      firstPublication: !planBefore.exists,
      lateBackfillDates: effectiveLateBackfillDates,
      idempotent: false,
    };
  });
  if (!result) return null;
  if (result.firstPublication && result.lateBackfillDates.length > 0) {
    await reopenAffectedOccurrences({
      period,
      teamId,
      dutyDates: result.lateBackfillDates,
      actor,
      requestId,
      reason:
        'Publikasi pertama rencana dinas dilakukan setelah shift dimulai; klasifikasi lama harus diperiksa ulang.',
      dutyPlanRevision: result.revision,
    });
  }
  await syncSatpamDutyReconciliation(period, actor.uid);
  if (!input.autoPublished) {
    const { ensurePekaryaAutoLeave } = await import('./pekaryaAutoLeave');
    await ensurePekaryaAutoLeave(period, { ...actor, displayName: 'Rekonsiliasi jadwal dinas', permittedCategories: ['SATPAM'] }, ['SATPAM']);
  }
  return result;
}

async function autoPublishSatpamDutyPlan(
  period: string,
  team: FirebaseFirestore.DocumentSnapshot,
  now: Date,
) {
  const ketuaShiftId = String(team.data()?.ketuaShiftId || '');
  const rosterEmployeeIds = rosterIdsFromTeam(team);
  const continuation = await loadSatpamPlanContinuation({
    period,
    teamId: team.id,
    ketuaShiftId,
    rosterEmployeeIds,
  });
  // Nothing safe to continue from: the Ketua arranges this period by hand.
  if (!continuation) return;
  const teamNumber = Number(team.id.split('_')[1]);
  if (![1, 2, 3].includes(teamNumber)) {
    throw new Error(`Nomor regu Satpam tidak valid: ${team.id}.`);
  }
  const window = pekaryaPayrollWindow(period);
  const generation = validateAndGenerateSatpamDutyPlan({
    periodStart: window.startsOn,
    periodEnd: window.endsOn,
    rosterEmployeeIds,
    ketuaShiftId,
    fixedPost9EmployeeId: continuation.fixedPost9EmployeeId,
    firstDayAssignments: continuation.firstDayAssignments,
    shiftNameForDate: (dutyDate) => getSatpamShiftForTeam(teamNumber, dutyDate),
  });
  await publishSatpamDutyPlan({
    actor: SATPAM_PLAN_SYSTEM_ACTOR,
    period,
    teamId: team.id,
    ketuaShiftId,
    rosterEmployeeIds,
    fixedPost9EmployeeId: continuation.fixedPost9EmployeeId,
    rotationStartMode: 'continued',
    firstDayAssignments: continuation.firstDayAssignments,
    continuation,
    generation,
    requestId: `satpam-auto-plan-${satpamDutyPlanId(period, team.id)}`,
    requestHash: stableHash({
      action: 'auto_publish',
      period,
      teamId: team.id,
      continuedFromPlanId: continuation.sourcePlanId,
      continuedFromRevision: continuation.sourceRevision,
    }),
    expectedRevision: 0,
    autoPublished: true,
    now,
  });
}

/**
 * Publishes the current month's plan for any regu that doesn't have one yet,
 * so a Ketua Shift never has to. There is no scheduled job in this project, so
 * the first Satpam request of the month does it. Only the current period is
 * covered: next month waits for the previous month's final rotation, and a past
 * month without a plan must not reopen reports just because someone viewed it.
 * This never throws; a regu it can't publish keeps the Ketua's manual form.
 */
export async function ensureCurrentSatpamDutyPlans(
  now: Date = new Date(),
): Promise<void> {
  try {
    const period = pekaryaPayrollPeriodForDate(jakartaToday(now));
    const [teams, plans] = await Promise.all([
      adminDb.collection('SatpamShiftTeams').get(),
      adminDb
        .collection(SATPAM_DUTY_PLANS_COLLECTION)
        .where('period', '==', period)
        .get(),
    ]);
    const plannedTeamIds = new Set(
      plans.docs.map((plan) => String(plan.data().teamId || '')),
    );
    for (const team of teams.docs) {
      if (plannedTeamIds.has(team.id)) continue;
      try {
        await autoPublishSatpamDutyPlan(period, team, now);
      } catch (error) {
        console.error(`Satpam duty plan auto-publish failed for ${team.id}:`, error);
      }
    }
  } catch (error) {
    console.error('Satpam duty plan auto-publish check failed:', error);
  }
}

export async function reopenAffectedOccurrences(input: {
  period: string;
  teamId: string;
  dutyDates: string[];
  actor: SatpamPlanActor;
  requestId: string;
  reason: string;
  dutyPlanRevision: number;
}) {
  const occurrences = await adminDb
    .collection('ShiftOccurrences')
    .where('payrollPeriod', '==', input.period)
    .get();
  const selectedDates = new Set(input.dutyDates);
  const writer = adminDb.bulkWriter();
  for (const occurrenceSnapshot of occurrences.docs.filter(
    (occurrence) =>
      occurrence.data().teamId === input.teamId &&
      selectedDates.has(String(occurrence.data().dutyDate || '')),
  )) {
    const occurrence = occurrenceSnapshot.data();
    const occurrenceDutyDate = String(occurrence.dutyDate || '');
    const reportIds = Array.isArray(occurrence.reportIds)
      ? occurrence.reportIds.filter(
          (value: unknown): value is string => typeof value === 'string',
        )
      : [];
    const reports =
      reportIds.length > 0
        ? await adminDb.getAll(
            ...reportIds.map((reportId) =>
              adminDb.collection('ActivityReports').doc(reportId),
            ),
          )
        : [];
    const reopenedIds: string[] = [];
    for (const report of reports) {
      if (!report.exists || report.data()?.status !== 'approved') continue;
      const before = report.data()!;
      reopenedIds.push(report.id);
      writer.update(report.ref, {
        status: 'pending',
        dutyPlanRevision: input.dutyPlanRevision,
        dutyPlanReopenedAt: admin.firestore.FieldValue.serverTimestamp(),
        dutyPlanReopenedBy: input.actor.uid,
        dutyPlanReopenedFromApproval: {
          shiftType: before.shiftType || null,
          fee: before.fee || 0,
          approvedAt: before.approvedAt || null,
          approvedBy: before.approvedBy || null,
        },
      });
      writer.delete(adminDb.collection('PayrollLedgerEntries').doc(report.id));
      writer.delete(
        adminDb
          .collection('GuardDutyIndexes')
          .doc(
            guardDutyIndexId(
              occurrenceDutyDate,
              String(
                occurrence.reportedShiftName || occurrence.shiftName || '',
              ) as SatpamShiftName,
              String(before.employeeId || ''),
            ),
          ),
      );
      writer.create(
        newFinancialAuditRef(),
        buildFinancialAuditRecord(input.actor, {
          action: 'SATPAM_SHIFT_REOPENED_FOR_DUTY_PLAN',
          entityType: 'ActivityReport',
          entityId: report.id,
          requestId: input.requestId,
          reason: input.reason,
          before,
          after: {
            status: 'pending',
            dutyPlanRevision: input.dutyPlanRevision,
          },
        }),
      );
    }
    const pendingReportIds = Array.from(
      new Set([
        ...(Array.isArray(occurrence.pendingReportIds)
          ? occurrence.pendingReportIds
          : []),
        ...reopenedIds,
      ]),
    );
    writer.update(occurrenceSnapshot.ref, {
      status: 'pending_review',
      reviewStatus: 'pending',
      dutyPlanId:
        String(occurrence.dutyPlanId || '') ||
        satpamDutyPlanId(input.period, input.teamId),
      dutyPlanRevision: input.dutyPlanRevision,
      dutyPlanStale: true,
      pendingReportIds,
      pendingAssignmentCount: pendingReportIds.length,
      approvedAssignmentCount: Math.max(
        0,
        Number(occurrence.approvedAssignmentCount || 0) - reopenedIds.length,
      ),
      anomalyCodes: Array.from(
        new Set([
          ...(Array.isArray(occurrence.anomalyCodes)
            ? occurrence.anomalyCodes.filter(
                (code: unknown) => code !== 'DUTY_PLAN_MISSING',
              )
            : []),
          'DUTY_PLAN_CHANGED_AFTER_REPORT',
        ]),
      ),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
  }
  await writer.close();
}
