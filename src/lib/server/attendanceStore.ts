import { createHash } from 'node:crypto';
import admin, { adminDb } from '@/lib/firebase-admin';
import { employeeInPayrollPeriod, readConversionFromLink } from '@/lib/employeeConversion';
import { jobCategoryForPayrollPeriod } from '@/lib/payroll/blueCollarCategory';
import {
  AttendanceDayCorrection,
  AttendanceNormalizedRow,
  attendanceDayKey,
  attendanceManualLinkKey,
  classifyAttendanceDepartment,
  consolidateAttendanceDays,
  dropRetiredIdentifierConflict,
  normalizeNipy,
  resolveEmployeeAttendanceNipy,
} from '@/lib/payroll/attendance';
import { periodCalendarFromData } from '@/lib/payroll/calendar';
import {
  applyDriverJourneyCredits,
  DRIVER_JOURNEY_ATTENDANCE_START_PERIOD,
  driverJourneyDayCredits,
  shiftPeriodToken,
  type DriverJourneyInterval,
} from '@/lib/payroll/driverJourneyAttendance';
import { MANUAL_OVERRIDES, normalizeName } from '@/lib/payroll/employeeNames';
import {
  matchesManualLoyalisLink,
  type AttendanceManualLinkEntry,
} from '@/lib/payroll/loyalisImportRows';
import { applyAutomaticPekaryaLeave, type AutomaticAttendanceCredit } from '@/lib/payroll/pekaryaAutoLeave';
import { createPromiseCache } from './promiseCache';

export const ATTENDANCE_IMPORTS_COLLECTION = 'AttendanceImports';
export const ATTENDANCE_REVISIONS_COLLECTION = 'AttendanceImportRevisions';
export const ATTENDANCE_ROWS_COLLECTION = 'AttendanceImportRows';
export const ATTENDANCE_IDENTITIES_COLLECTION = 'AttendanceIdentityIndex';
export const PEKARYA_NIPY_SEQUENCES_COLLECTION = 'PekaryaNipySequences';
export const PEKARYA_CORRECTIONS_COLLECTION = 'PekaryaAttendanceCorrections';
export const PEKARYA_CORRECTION_HEADS_COLLECTION = 'PekaryaAttendanceCorrectionHeads';
export const PEKARYA_PUBLICATIONS_COLLECTION = 'PekaryaAttendancePublications';
export const ATTENDANCE_MANUAL_LINKS_COLLECTION = 'AttendanceManualLinks';

export interface AttendanceEmployeeIdentity {
  employeeId: string;
  employeeCollection: 'Employees_BlueCollar' | 'Employees_Loyalis' | 'Employees_WhiteCollar';
  name: string;
  nipy: string;
  active: boolean;
  jobCategory: string | null;
  departmentUnit?: string | null;
  eligibleInPeriod?: boolean;
  convertedThisPeriod?: boolean;
}

export function attendanceIdentityDocumentId(nipy: string): string {
  return createHash('sha256').update(normalizeNipy(nipy)).digest('hex');
}

export function attendanceImportRevisionId(period: string, revision: number): string {
  return `${period.replace('-', '_')}__r${String(revision).padStart(4, '0')}`;
}

export function pekaryaPublicationId(period: string, category: string): string {
  return `${period.replace('-', '_')}__${category.replace(/[^A-Za-z0-9_-]/g, '_')}`;
}

export { attendanceManualLinkKey };

export function attendanceManualLinkId(period: string, sourceKey: string): string {
  return createHash('sha256').update(`${period}|${sourceKey}`).digest('hex');
}

export function attendanceCorrectionHeadId(
  period: string,
  employeeId: string,
  date: string,
): string {
  return createHash('sha256')
    .update(`${period}|${employeeId}|${date}`)
    .digest('hex');
}

export function employeeNipy(data: Record<string, unknown>): string {
  return resolveEmployeeAttendanceNipy(data);
}

/**
 * The only fields the Loyalis and white-collar identities below read (their
 * profiles are large). Add a field here whenever that code, or
 * `resolveEmployeeAttendanceNipy`, starts reading another one.
 */
const NON_BLUE_IDENTITY_FIELDS = [
  'nipy',
  'name',
  'employment.status',
  'personal_info.name',
  'personal_info.status',
  'personal_info.employee_id_niy',
  'employment_profile.department_unit',
  'conversion',
] as const;

export async function loadAttendanceEmployeeIdentities(period?: string): Promise<{
  identities: AttendanceEmployeeIdentity[];
  byNipy: Map<string, AttendanceEmployeeIdentity[]>;
  byName: Map<string, AttendanceEmployeeIdentity[]>;
}> {
  const [blueSnapshot, loyalisSnapshot, whiteSnapshot] = await Promise.all([
    adminDb.collection('Employees_BlueCollar').get(),
    adminDb.collection('Employees_Loyalis').select(...NON_BLUE_IDENTITY_FIELDS).get(),
    adminDb.collection('Employees_WhiteCollar').select(...NON_BLUE_IDENTITY_FIELDS).get(),
  ]);
  const identities: AttendanceEmployeeIdentity[] = [];
  for (const snapshot of blueSnapshot.docs) {
    const data = snapshot.data();
    identities.push({
      employeeId: snapshot.id,
      employeeCollection: 'Employees_BlueCollar',
      name: String(data.name || ''),
      nipy: employeeNipy(data),
      active:
        data.employment?.status === 'active' &&
        data.flags?.isActive !== false &&
        data.flags?.isPayrollEligible !== false,
      jobCategory: (period
        ? jobCategoryForPayrollPeriod(data, period)
        : String(data.employment?.jobCategory || '')).trim().toUpperCase() || null,
    });
  }
  for (const snapshot of loyalisSnapshot.docs) {
    const data = snapshot.data();
    identities.push({
      employeeId: snapshot.id,
      employeeCollection: 'Employees_Loyalis',
      name: String(data.personal_info?.name || ''),
      nipy: employeeNipy(data),
      active: data.personal_info?.status === 'AKTIF',
      jobCategory: 'LOYALIS',
      departmentUnit: String(data.employment_profile?.department_unit || '').trim() || null,
      eligibleInPeriod: period
        ? employeeInPayrollPeriod('Employees_Loyalis', data, period)
        : true,
      convertedThisPeriod: period
        ? readConversionFromLink(data)?.effectivePeriod === period
        : false,
    });
  }
  for (const snapshot of whiteSnapshot.docs) {
    const data = snapshot.data();
    identities.push({
      employeeId: snapshot.id,
      employeeCollection: 'Employees_WhiteCollar',
      name: String(data.name || data.personal_info?.name || ''),
      nipy: employeeNipy(data),
      active:
        data.employment?.status === 'active' ||
        data.personal_info?.status === 'AKTIF',
      jobCategory: null,
    });
  }
  const byNipy = new Map<string, AttendanceEmployeeIdentity[]>();
  const byName = new Map<string, AttendanceEmployeeIdentity[]>();
  for (const identity of identities) {
    if (identity.nipy) {
      const existing = byNipy.get(identity.nipy) || [];
      existing.push(identity);
      byNipy.set(identity.nipy, existing);
    }
    const normalized = normalizeName(identity.name || '');
    if (!normalized) continue;
    const existingNames = byName.get(normalized) || [];
    existingNames.push(identity);
    byName.set(normalized, existingNames);
  }
  return { identities, byNipy, byName };
}

export type AttendanceIdentityIndex = Awaited<
  ReturnType<typeof loadAttendanceEmployeeIdentities>
>;

export function isActiveBlueCollar(identity: AttendanceEmployeeIdentity) {
  return identity.employeeCollection === 'Employees_BlueCollar' && identity.active;
}

const ATTENDANCE_SYNTHETIC_NIPY_PREFIX = 'LINKED:';

/**
 * The value a resolved employee's attendance rows join on. A real NIPY is
 * used when they have one; otherwise a stable per-employee token stands in,
 * so their attendance can still be reviewed even before HR assigns a real
 * NIPY. The prefix can never collide with a real NIPY (always digits), and
 * is never shown to a user — callers must restore the employee's real
 * (possibly empty) NIPY before returning data that reaches the UI.
 */
export function attendanceJoinNipy(identity: {
  employeeId: string;
  nipy: string;
}): string {
  return identity.nipy || `${ATTENDANCE_SYNTHETIC_NIPY_PREFIX}${identity.employeeId}`;
}

/** True when a nipy value is a join token from {@link attendanceJoinNipy}, not a real NIPY. */
export function isAttendanceSyntheticNipy(nipy: string): boolean {
  return nipy.startsWith(ATTENDANCE_SYNTHETIC_NIPY_PREFIX);
}

/**
 * Resolves the person a source row names, for rows whose identifier the file
 * got wrong. Mirrors the Loyalis matcher — exact name, then the hand-kept
 * override list, then a containment match — but only accepts a tier when it
 * names exactly one employee. An ambiguous name is left for a manual link
 * rather than guessed at, because guessing moves a month of pay to the wrong
 * person silently.
 */
export function resolveIdentityByName(
  index: AttendanceIdentityIndex,
  sourceName: string,
  eligible: (identity: AttendanceEmployeeIdentity) => boolean,
): AttendanceEmployeeIdentity | null {
  const cleaned = normalizeName(sourceName || '');
  if (!cleaned) return null;

  const uniqueMatch = (candidates: AttendanceEmployeeIdentity[] | undefined) => {
    const eligibleOnes = (candidates || []).filter(eligible);
    return eligibleOnes.length === 1 ? eligibleOnes[0] : null;
  };

  const exact = uniqueMatch(index.byName.get(cleaned));
  if (exact) return exact;

  const overridden = MANUAL_OVERRIDES[sourceName.trim()];
  if (overridden) {
    const viaOverride = uniqueMatch(index.byName.get(normalizeName(overridden)));
    if (viaOverride) return viaOverride;
  }

  const contained: AttendanceEmployeeIdentity[] = [];
  for (const [name, candidates] of index.byName) {
    if (name.includes(cleaned) || cleaned.includes(name)) {
      contained.push(...candidates);
    }
  }
  return uniqueMatch(contained);
}

async function readRevisionRows(revisionId: string): Promise<AttendanceNormalizedRow[]> {
  const rowsSnapshot = await adminDb
    .collection(ATTENDANCE_ROWS_COLLECTION)
    .where('revisionId', '==', revisionId)
    .get();
  return rowsSnapshot.docs
    .map((snapshot) =>
      dropRetiredIdentifierConflict(snapshot.data() as AttendanceNormalizedRow),
    )
    .sort((left, right) => left.rowNumber - right.rowNumber);
}

/**
 * A revision's rows are all written before the revision is activated and are
 * never edited afterwards (a new file is a new revision), so they are kept in
 * memory by revision id: the month's scan file is thousands of rows and the
 * slowest read behind the presence pages. The emulator tests edit rows in place
 * under one revision id, so they always read fresh.
 */
const revisionRowsCache = createPromiseCache<AttendanceNormalizedRow[]>(6);

function revisionRows(revisionId: string): Promise<AttendanceNormalizedRow[]> {
  if (process.env.FIRESTORE_EMULATOR_HOST) return readRevisionRows(revisionId);
  return revisionRowsCache.get(revisionId, () => readRevisionRows(revisionId));
}

export async function loadActiveAttendanceRows(
  period: string,
  options: { allowMissingActiveImport?: boolean } = {},
): Promise<{
  importData: Record<string, unknown>;
  revisionData: Record<string, unknown>;
  rows: AttendanceNormalizedRow[];
}> {
  const importSnapshot = await adminDb
    .collection(ATTENDANCE_IMPORTS_COLLECTION)
    .doc(period)
    .get();
  if (!importSnapshot.exists || !importSnapshot.data()?.activeRevisionId) {
    if (options.allowMissingActiveImport) {
      return { importData: {}, revisionData: {}, rows: [] };
    }
    throw new Error(`Data presensi aktif untuk periode ${period} belum tersedia.`);
  }
  const importData = importSnapshot.data()!;
  const revisionId = String(importData.activeRevisionId);
  const [revisionSnapshot, rows] = await Promise.all([
    adminDb.collection(ATTENDANCE_REVISIONS_COLLECTION).doc(revisionId).get(),
    revisionRows(revisionId),
  ]);
  if (!revisionSnapshot.exists) {
    throw new Error('Metadata revisi presensi aktif tidak ditemukan.');
  }
  return {
    importData,
    revisionData: revisionSnapshot.data()!,
    // A copy of the array, so a caller sorting or trimming it cannot change
    // what the next request is served.
    rows: [...rows],
  };
}

export async function loadPeriodPremiumDates(period: string): Promise<{
  revision: number;
  premiumDates: Set<string>;
  calendar: ReturnType<typeof periodCalendarFromData>;
  periodData: Record<string, unknown>;
}> {
  const periodSnapshot = await adminDb.collection('PayrollPeriods').doc(period).get();
  // Periods are open by default. An unmaterialized month still resolves a
  // correct calendar: Fridays are derived automatically and nationally declared
  // dates come from the annual accumulator below.
  const periodData = periodSnapshot.exists ? periodSnapshot.data()! : {};
  const year = period.slice(0, 4);
  const annualSnapshot = await adminDb
    .collection('PayrollHolidayCalendars')
    .doc(year)
    .get();
  const annualDates =
    annualSnapshot.exists && Array.isArray(annualSnapshot.data()?.dates)
      ? annualSnapshot
          .data()!
          .dates.filter((date: unknown): date is string => typeof date === 'string')
      : [];
  const calendar = periodCalendarFromData(period, periodData, annualDates);
  return {
    revision: calendar.revision,
    premiumDates: new Set(calendar.premiumDates),
    calendar,
    periodData,
  };
}

export type AttendanceManualLink = AttendanceManualLinkEntry;

/**
 * Manual identity links recorded for one period, keyed by
 * {@link attendanceManualLinkKey}. A link exists because the scanner's
 * identifier could not be resolved on its own — most blue-collar workers are
 * exported with the machine's short PIN rather than their payroll NIPY — or
 * because a worker moved to Loyalis while their scanner department stayed
 * blue-collar.
 */
export async function loadAttendanceManualLinks(
  period: string,
): Promise<Map<string, AttendanceManualLink>> {
  const snapshot = await adminDb
    .collection(ATTENDANCE_MANUAL_LINKS_COLLECTION)
    .where('period', '==', period)
    .get();
  const bySourceKey = new Map<string, AttendanceManualLink>();
  for (const doc of snapshot.docs) {
    const data = doc.data();
    const sourceKey = String(data.sourceKey || '');
    const system = data.system === 'loyalis' ? 'loyalis' : 'pekarya';
    const employeeId = String(data.employeeId || '');
    if (!sourceKey) continue;
    if (system === 'pekarya' && !employeeId) continue;
    bySourceKey.set(sourceKey, {
      system,
      employeeId,
      employeeCollection: String(data.employeeCollection || ''),
      nipy: normalizeNipy(data.nipy),
      sourceNipy: String(data.sourceNipy || ''),
      sourceName: String(data.sourceName || ''),
    });
  }
  return bySourceKey;
}

/**
 * The approved SOPIR journeys that can reach `period`. A trip is filed under
 * the period it starts in or ends in, so the neighbouring periods are read too.
 * Only the timeline fields are fetched: reports also carry receipts and
 * route data that attendance never needs.
 */
export async function loadApprovedDriverJourneys(
  period: string,
): Promise<DriverJourneyInterval[]> {
  const snapshots = await Promise.all(
    [-1, 0, 1].map((delta) =>
      adminDb
        .collection('ActivityReports')
        .where('period', '==', shiftPeriodToken(period, delta))
        .where('jobCategory', '==', 'SOPIR')
        .where('status', '==', 'approved')
        .select(
          'employeeId',
          'journeyId',
          'activityDate',
          'dateStart',
          'dateEnd',
          'timeStart',
          'timeEnd',
          'isMultiDay',
        )
        .get(),
    ),
  );
  return snapshots.flatMap((snapshot) =>
    snapshot.docs.flatMap((document): DriverJourneyInterval[] => {
      const data = document.data();
      const journeyId = String(data.journeyId || '');
      const dateStart = String(data.dateStart || data.activityDate || '');
      if (!journeyId || !dateStart || !data.timeStart || !data.timeEnd) return [];
      return [
        {
          employeeId: String(data.employeeId || ''),
          journeyId,
          dateStart,
          dateEnd: data.dateEnd ? String(data.dateEnd) : undefined,
          timeStart: String(data.timeStart),
          timeEnd: String(data.timeEnd),
          isMultiDay: data.isMultiDay === true,
        },
      ];
    }),
  );
}

/**
 * A journey's approval or re-audit changes which driver days count, so the
 * SOPIR attendance already published for the months it touches no longer
 * matches what the page now shows. Flag those publications stale, the same
 * state a manual link leaves behind, and return every open month rechecked so
 * the caller can sync SOPIR attendance for it. Closed months and months before
 * the rule's start are never touched. Callers treat this as best effort: the
 * review it follows has already been saved.
 */
export async function markDriverAttendancePublicationsStale(
  ranges: ReadonlyArray<{ dateStart: string; dateEnd: string }>,
): Promise<string[]> {
  const periods = new Set<string>();
  for (const range of ranges) {
    const first = range.dateStart.slice(0, 7);
    const last = (range.dateEnd || range.dateStart).slice(0, 7);
    if (!/^\d{4}-\d{2}$/.test(first) || !/^\d{4}-\d{2}$/.test(last)) continue;
    let guard = 0;
    for (let period = first; period <= last && guard < 24; guard += 1) {
      periods.add(period);
      period = shiftPeriodToken(period, 1);
    }
  }
  const rechecked: string[] = [];
  const { ensurePekaryaAutoLeave } = await import('./pekaryaAutoLeave');
  for (const period of periods) {
    if (period < DRIVER_JOURNEY_ATTENDANCE_START_PERIOD) continue;
    const [periodSnapshot, publicationSnapshot] = await Promise.all([
      adminDb.collection('PayrollPeriods').doc(period).get(),
      adminDb
        .collection(PEKARYA_PUBLICATIONS_COLLECTION)
        .doc(pekaryaPublicationId(period, 'SOPIR'))
        .get(),
    ]);
    if (periodSnapshot.data()?.attendanceStatus === 'closed') continue;
    await ensurePekaryaAutoLeave(period, { uid: 'system:driver-attendance', role: 'super_admin', email: null,
      displayName: 'Rekonsiliasi presensi perjalanan', permittedCategories: [] }, ['SOPIR']);
    rechecked.push(period);
    const publication = publicationSnapshot.data();
    if (!publication || publication.state !== 'published' || publication.stale === true) {
      continue;
    }
    await publicationSnapshot.ref.update({
      state: 'stale',
      stale: true,
      staleReason: 'driver_journey_reviewed',
      staleAt: admin.firestore.FieldValue.serverTimestamp(),
    });
  }
  return rechecked;
}

/**
 * Rewrites mis-identified import rows to their resolved NIPY (via manual link
 * or unique blue-collar name match) and drops rows moved to Presensi Loyalis.
 */
export function resolveAttendanceManualAndNameLinks(
  rows: readonly AttendanceNormalizedRow[],
  manualLinks: ReadonlyMap<string, AttendanceManualLink>,
  identities?: AttendanceIdentityIndex,
): AttendanceNormalizedRow[] {
  const resolveByName = (row: AttendanceNormalizedRow) => {
    if (!identities) return null;
    if (classifyAttendanceDepartment(row.department) !== 'pekarya') return null;
    if ((identities.byNipy.get(row.nipy) || []).some(isActiveBlueCollar)) {
      return null;
    }
    return resolveIdentityByName(identities, row.name, isActiveBlueCollar);
  };
  if (manualLinks.size === 0 && !identities) return [...rows];
  return rows.flatMap((row) => {
    const link = manualLinks.get(attendanceManualLinkKey(row.nipy, row.name));
    if (matchesManualLoyalisLink(row, link)) {
      return [];
    }
    // A manual link's stored `nipy` is already a real-or-synthetic join value
    // (resolved once, at link time). A name match is resolved fresh here, so
    // it needs the same treatment.
    const matched = link ? null : resolveByName(row);
    const resolvedNipy = link?.nipy || (matched ? attendanceJoinNipy(matched) : '');
    if (!resolvedNipy || resolvedNipy === row.nipy) return [row];
    return [
      {
        ...row,
        nipy: resolvedNipy,
        issues: row.issues.filter(
          (issue) =>
            issue !== 'IDENTIFIER_MISSING' && issue !== 'IDENTIFIER_CONFLICT',
        ),
      },
    ];
  });
}

export async function loadEffectiveAttendanceDays(
  period: string,
  options: {
    allowMissingActiveImport?: boolean;
    /** The reconciler needs actual attendance before its own cuti overlay. */
    includeAutomaticLeave?: boolean;
    /**
     * Supplying the identity index turns on the name fallback for rows the
     * file mis-identifies. Only the Pekarya pipeline passes it.
     */
    identities?: AttendanceIdentityIndex;
  } = {},
) {
  // A driver's approved journeys count as time on duty, but only from the
  // period the rule starts in, and only for the Pekarya pipeline (the one that
  // passes the identity index to map a driver to his attendance).
  const wantsDriverJourneys =
    Boolean(options.identities) && period >= DRIVER_JOURNEY_ATTENDANCE_START_PERIOD;
  const [
    { rows, importData, revisionData },
    correctionsSnapshot,
    manualLinks,
    driverJourneys,
    automaticPosts,
  ] = await Promise.all([
    loadActiveAttendanceRows(period, options),
    adminDb
      .collection(PEKARYA_CORRECTION_HEADS_COLLECTION)
      .where('period', '==', period)
      .get(),
    loadAttendanceManualLinks(period),
    wantsDriverJourneys ? loadApprovedDriverJourneys(period) : Promise.resolve([]),
    options.identities && options.includeAutomaticLeave !== false
      ? adminDb.collection('AnnualPaidLeavePayrollPosts').where('period', '==', period).get()
      : Promise.resolve(null),
  ]);
  const corrections = new Map<string, AttendanceDayCorrection>();
  const correctionRevisions = new Map<string, number>();
  for (const snapshot of correctionsSnapshot.docs) {
    const data = snapshot.data();
    const nipy = normalizeNipy(data.nipy);
    const date = String(data.date || '');
    if (!nipy || !date) continue;
    const key = attendanceDayKey(nipy, date);
    corrections.set(key, {
      ...(typeof data.present === 'boolean' ? { present: data.present } : {}),
      ...(typeof data.workStatus === 'string' ? { workStatus: data.workStatus } : {}),
      ...('scanIn' in data
        ? { scanIn: typeof data.scanIn === 'string' ? data.scanIn : null }
        : {}),
      ...('scanOut' in data
        ? { scanOut: typeof data.scanOut === 'string' ? data.scanOut : null }
        : {}),
    });
    correctionRevisions.set(key, Number(data.revision || 0));
  }
  // Rows the file mis-identifies are rewritten to the canonical NIPY of the
  // person they belong to, before consolidation. Everything downstream joins on
  // `nipy`, so a rewritten row behaves exactly as if the file had carried the
  // right identifier all along. Precedence runs from most to least deliberate:
  // a manual link is somebody's decision, a matching NIPY is the file's own
  // claim, and only then is the name used to recover an unresolved row.
  const identities = options.identities;
  const linkedRows = resolveAttendanceManualAndNameLinks(
    rows,
    manualLinks,
    identities,
  );
  const consolidatedDays = consolidateAttendanceDays(
      linkedRows.filter(
        (row) =>
          row.nipy &&
          row.date &&
          !row.issues.some((issue) =>
            [
              'IDENTIFIER_CONFLICT',
              'IDENTIFIER_MISSING',
              'DATE_INVALID',
              'TIME_INVALID',
              'OUTSIDE_PERIOD',
            ].includes(issue),
          ),
      ),
      corrections,
    );
  // There is nothing for a journey to complement until a monthly file is active.
  const baseDays =
    wantsDriverJourneys && importData.activeRevisionId && driverJourneys.length > 0
      ? applyDriverJourneyCredits({
          days: consolidatedDays,
          credits: driverJourneyDayCredits(driverJourneys, period),
          joinNipyByEmployeeId: new Map(
            (identities?.identities || [])
              .filter(
                (identity) =>
                  identity.employeeCollection === 'Employees_BlueCollar' &&
                  identity.jobCategory === 'SOPIR',
              )
              .map((identity) => [identity.employeeId, attendanceJoinNipy(identity)]),
          ),
          // A date someone decided by hand keeps that decision.
          correctedKeys: new Set(corrections.keys()),
        })
      : consolidatedDays;
  const days = automaticPosts
    ? applyAutomaticPekaryaLeave(baseDays,
        automaticPosts.docs.map((document) => document.data() as AutomaticAttendanceCredit),
        new Map((identities?.identities || []).map((identity) =>
          [identity.employeeId, attendanceJoinNipy(identity)])))
    : baseDays;
  return {
    days,
    rows: linkedRows,
    importData,
    revisionData,
    corrections,
    correctionRevisions,
  };
}
