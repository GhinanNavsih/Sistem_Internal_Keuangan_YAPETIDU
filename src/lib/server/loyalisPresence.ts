import { adminDb } from '@/lib/firebase-admin';
import { AUTO_ABSENCE_LEAVE_SOURCE } from '@/lib/payroll/loyalisAutoLeave';
import {
  isApplicableApprovedCorrection,
  loyalisCorrectionOverlayApplies,
  type ApprovedLoyalisCorrection,
} from '@/lib/payroll/loyalisCorrectionOverlay';
import {
  buildLoyalisImportRows,
  type ActiveLoyalisImportRow,
} from '@/lib/payroll/loyalisImportRows';
import type { LoyalisDayCreditKind } from '@/lib/payroll/loyalisPaidLeave';
import type { LoyalisPresenceDocument } from '@/lib/payroll/loyalisPresencePay';
import { timestampToMillis } from '@/lib/payroll/presenceCorrections';
import {
  ANNUAL_PAID_LEAVE_REQUESTS_COLLECTION,
  applyApprovedLoyalisDayCreditsToPresence,
} from './annualPaidLeave';
import type { AttendanceNormalizedRow } from '@/lib/payroll/attendance';
import {
  type AttendanceIdentityIndex,
  type AttendanceManualLink,
  loadActiveAttendanceRows,
  loadAttendanceEmployeeIdentities,
  loadAttendanceManualLinks,
  loadPeriodPremiumDates,
} from './attendanceStore';
import { employeeGantiLiburQuery, loyalisPresenceRefs } from './gantiLibur';
import { reconcileLoyalisAutoLeave } from './loyalisAutoLeave';
import { HttpError, type AuthenticatedProfile } from './auth';

export type EffectiveLoyalisPresence = LoyalisPresenceDocument & Record<string, unknown>;

async function loadRawSavedLoyalisPresence(
  period: string,
): Promise<EffectiveLoyalisPresence | null> {
  const snapshots = await Promise.all(loyalisPresenceRefs(period).map((reference) => reference.get()));
  return (snapshots.find((snapshot) => snapshot.exists)?.data() || null) as EffectiveLoyalisPresence | null;
}

/**
 * A month's saved Loyalis presence with every approved cuti and ganti libur
 * applied, so the strata match what the slip's Bonus Presensi pays. Null when
 * the month has no saved presence.
 *
 * LoyalisPresence was historically stored with the payroll document key
 * (YYYY_MM). Read it first, just like the editor and automatic-leave planner,
 * then fall back to YYYY-MM for canonical-only records.
 */
export async function loadEffectiveLoyalisPresence(
  period: string,
  options: {
    employeeIds?: readonly string[];
    savedPresence?: EffectiveLoyalisPresence | null;
  } = {},
): Promise<EffectiveLoyalisPresence | null> {
  const data =
    options.savedPresence !== undefined
      ? options.savedPresence
      : await loadRawSavedLoyalisPresence(period);
  return applyApprovedLoyalisDayCreditsToPresence(
    period,
    data,
    options.employeeIds ? { employeeIds: options.employeeIds } : {},
  );
}

/** Refresh commands apply the allowance rule before calculating any pay. */
export async function reconcileAndLoadLoyalisPresence(
  period: string,
  actor: AuthenticatedProfile,
  options: { employeeIds?: readonly string[] } = {},
): Promise<EffectiveLoyalisPresence | null> {
  const saved = await loadRawSavedLoyalisPresence(period);
  if (!saved) return null;
  const summary = await reconcileLoyalisAutoLeave(period, actor, {
    ...(options.employeeIds ? { employeeIds: options.employeeIds } : {}),
    presence: saved,
  });
  if (summary.results.some((result) => result.failed)) {
    throw new HttpError(409, 'Cuti otomatis belum selesai diproses. Ulangi sinkronisasi sebelum memperbarui slip.');
  }
  const mutatedPresence = summary.results.some(
    (result) => result.covered.length > 0 || result.released.length > 0,
  );
  return loadEffectiveLoyalisPresence(period, {
    ...(options.employeeIds ? { employeeIds: options.employeeIds } : {}),
    ...(mutatedPresence ? {} : { savedPresence: saved }),
  });
}

/**
 * Active shared-import attendance rows routed to `presensi-loyalis-raw`,
 * factoring in any manual links that moved a row from a Pekarya department
 * onto Loyalis (or linked an unrouted row onto Pekarya).
 */
export async function buildActiveLoyalisRows(
  period: string,
  options: {
    extraManualLinks?: ReadonlyMap<string, AttendanceManualLink>;
    preloaded?: {
      rows: readonly AttendanceNormalizedRow[];
      identities: AttendanceIdentityIndex['identities'];
      manualLinks: ReadonlyMap<string, AttendanceManualLink>;
    };
  } = {},
): Promise<ActiveLoyalisImportRow[]> {
  const { rows, identities, manualLinks } = options.preloaded
    ? options.preloaded
    : await Promise.all([
        loadActiveAttendanceRows(period, { allowMissingActiveImport: true }),
        loadAttendanceEmployeeIdentities(period),
        loadAttendanceManualLinks(period),
      ]).then(([active, identityIndex, links]) => ({
        rows: active.rows,
        identities: identityIndex.identities,
        manualLinks: links,
      }));
  const mergedLinks =
    options.extraManualLinks && options.extraManualLinks.size > 0
      ? new Map([...manualLinks, ...options.extraManualLinks])
      : manualLinks;
  return buildLoyalisImportRows(rows, identities, mergedLinks);
}

/**
 * Loads the approved corrections, non-automatic annual leaves, ganti libur
 * credits, and off-days needed to compute one Loyalis employee's stored
 * `LoyalisPresence.entries[employeeId]` record.
 */
export async function loadLoyalisEmployeeOverlayInputs(
  period: string,
  employeeId: string,
): Promise<{
  offDays: ReadonlySet<string>;
  approvedCorrections: ApprovedLoyalisCorrection[];
  approvedPaidLeaves: Array<{ leaveDate: string; kind: LoyalisDayCreditKind }>;
}> {
  const [
    { premiumDates },
    correctionsSnapshot,
    annualLeaveSnapshot,
    gantiLiburSnapshot,
  ] = await Promise.all([
    loadPeriodPremiumDates(period),
    adminDb
      .collection('LoyalisPresenceCorrections')
      .where('employeeId', '==', employeeId)
      .get(),
    adminDb
      .collection(ANNUAL_PAID_LEAVE_REQUESTS_COLLECTION)
      .where('employeeId', '==', employeeId)
      .get(),
    employeeGantiLiburQuery(employeeId).get(),
  ]);

  const approvedCorrections = loyalisCorrectionOverlayApplies(period)
    ? correctionsSnapshot.docs
        .map((doc) => ({
          correction: { id: doc.id, ...doc.data() } as ApprovedLoyalisCorrection,
          decidedAt: timestampToMillis(doc.data().updatedAt),
        }))
        .filter(
          ({ correction }) =>
            String(correction.date || '').startsWith(`${period}-`) &&
            isApplicableApprovedCorrection(correction),
        )
        .sort((left, right) => left.decidedAt - right.decidedAt)
        .map(({ correction }) => correction)
    : [];

  const approvedPaidLeaves: Array<{ leaveDate: string; kind: LoyalisDayCreditKind }> = [];
  for (const doc of annualLeaveSnapshot.docs) {
    const data = doc.data();
    const leaveDate = String(data.leaveDate || '');
    if (
      data.status === 'approved' &&
      data.employeeKind === 'loyalis' &&
      data.source !== AUTO_ABSENCE_LEAVE_SOURCE &&
      leaveDate.startsWith(`${period}-`)
    ) {
      approvedPaidLeaves.push({ leaveDate, kind: 'annual_leave' });
    }
  }
  for (const doc of gantiLiburSnapshot.docs) {
    const data = doc.data();
    const dayOffDate = String(data.dayOffDate || '');
    if (
      data.status === 'approved' &&
      data.employeeKind !== 'blue_collar' &&
      data.employeeCollection !== 'Employees_BlueCollar' &&
      dayOffDate.startsWith(`${period}-`)
    ) {
      approvedPaidLeaves.push({ leaveDate: dayOffDate, kind: 'ganti_libur' });
    }
  }

  return {
    offDays: premiumDates,
    approvedCorrections,
    approvedPaidLeaves,
  };
}
