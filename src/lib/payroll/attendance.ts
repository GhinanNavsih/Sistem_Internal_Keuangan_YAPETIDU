import { pekaryaPayrollWindow } from './pekaryaSpj';

export const ATTENDANCE_PAYROLL_START_PERIOD = '2026-08';

/**
 * Blue-collar attendance is paid by measured time on site rather than by a flat
 * daily figure. The rate reproduces the previous flat amounts exactly at the
 * durations they stood for — 6.5 hours pays Rp 12.500 and 13 hours pays
 * Rp 25.000 — so a normal day is unchanged while longer and shorter days are
 * now paid for what they actually were.
 *
 * Satpam is not paid from this rate at all: their wage comes from the Ketua
 * Shift duty reports, and their scans are only ever used as verification.
 */
export const PEKARYA_ATTENDANCE_RATE_PER_SECOND = 0.53418803418;

/** Friday and holiday work is paid at the premium rate for the same seconds. */
export const PEKARYA_ATTENDANCE_PREMIUM_RATE_PER_SECOND = 1.06837606838;

/**
 * The official work window. Time scanned before 07:30 or after 14:00 is not
 * counted, so the most a single day can pay is the 6.5 hours between them.
 * Loyalis presence measures against this same window.
 */
export const ATTENDANCE_WORK_WINDOW_START_MINUTES = 7 * 60 + 30;
export const ATTENDANCE_WORK_WINDOW_END_MINUTES = 14 * 60;

/**
 * The default forgotten-scan rule, retained for Loyalis and other Pekarya
 * categories. Kebersihan and Teknisi can instead use the full work window.
 */
export const ATTENDANCE_SINGLE_SCAN_AUTO_FILL_MINUTES = 150;

export type AttendanceSingleScanPolicy = 'offset_150_minutes' | 'work_window' | 'work_window_inferred';

/** Closed legacy publications retain their original calculation. */
export function pekaryaSingleScanPolicy(
  category: string,
  periodData?: Record<string, unknown> | null,
  publication?: Record<string, unknown> | null,
): AttendanceSingleScanPolicy {
  if (!['KEBERSIHAN', 'TEKNISI'].includes(category.trim().toUpperCase())) {
    return 'offset_150_minutes';
  }
  if (periodData?.attendanceStatus !== 'closed') return 'work_window_inferred';
  return publication?.singleScanPolicy === 'work_window_inferred' || publication?.singleScanPolicy === 'work_window'
    ? publication.singleScanPolicy
    : 'offset_150_minutes';
}

export function attendancePublicationMatchesPolicy(
  publication: Record<string, unknown> | null | undefined,
  policy: AttendanceSingleScanPolicy,
): boolean {
  return (publication?.singleScanPolicy ?? 'offset_150_minutes') === policy;
}

export type AttendanceIdentifierSource = 'NIPY' | 'PIN';

export type AttendanceIssueCode =
  | 'IDENTIFIER_MISSING'
  /**
   * Retired: no longer emitted. Rows imported before November 2026 may still
   * carry it; {@link dropRetiredIdentifierConflict} strips it on load.
   */
  | 'IDENTIFIER_CONFLICT'
  | 'DATE_INVALID'
  | 'TIME_INVALID'
  | 'OUTSIDE_PERIOD'
  | 'DUPLICATE_EMPLOYEE_DAY'
  | 'INCOMPLETE_PUNCH'
  | 'MASUK_WITHOUT_SCAN'
  | 'SCAN_WITHOUT_MASUK';

export interface AttendanceNormalizedRow {
  rowNumber: number;
  nipy: string;
  identifierSource: AttendanceIdentifierSource | null;
  sourcePin: string | null;
  sourceNipy: string | null;
  name: string;
  department: string;
  date: string;
  workStatus: string;
  scanIn: string | null;
  scanOut: string | null;
  issues: AttendanceIssueCode[];
}

export interface AttendanceDayCorrection {
  present?: boolean;
  workStatus?: string;
  scanIn?: string | null;
  scanOut?: string | null;
}

export interface EffectiveAttendanceDay {
  annualPaidLeaveCredit?: { requestId: string; automatic: boolean };
  nipy: string;
  date: string;
  name: string;
  department: string;
  workStatus: string;
  scanIn: string | null;
  scanOut: string | null;
  present: boolean;
  completePunch: boolean;
  corrected: boolean;
  sourceRows: number[];
  /** Individual imported scan pairs, before duplicate-day consolidation. */
  sourceScans?: Array<{ scanIn: string | null; scanOut: string | null }>;
  /** Imported scans were interpreted as daytime attendance; raw evidence remains intact. */
  scansInferred?: boolean;
  issues: AttendanceIssueCode[];
  /**
   * Set when approved driver journeys supplied part of this day (see
   * driverJourneyAttendance.ts): which sides came from the trip, and which
   * journeys. Absent for every day the scans or a correction decided alone.
   */
  journeyCredit?: { scanIn: boolean; scanOut: boolean; journeyIds: string[] };
}

export interface PekaryaAttendanceSummary {
  nipy: string;
  harianCount: number;
  jumatLiburCount: number;
  harianAmount: number;
  jumatLiburAmount: number;
  workedSeconds: number;
  totalAmount: number;
  payableDays: number;
  incompletePunchCount: number;
  correctedDayCount: number;
  days: Array<
    EffectiveAttendanceDay & {
      payType: 'Harian' | 'Jumat & Libur' | null;
      amount: number;
      scanInAuto: boolean;
      scanOutAuto: boolean;
    }
  >;
}

const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/;

export function normalizeNipy(value: unknown): string {
  return String(value ?? '')
    .trim()
    .replace(/\s+/g, '')
    .toUpperCase();
}

export type AttendanceRoutingSystem = 'pekarya' | 'loyalis';

/**
 * Departments the source scanner exports for blue-collar workers. Their rows
 * belong to the Pekarya review page; every other department (faculty codes,
 * bureaus, and blanks) belongs to the Loyalis page.
 */
const PEKARYA_ROUTING_DEPARTMENTS = new Set([
  'TEKNISI',
  'CS',
  'SECURITY',
  'DRIVER',
]);

/**
 * Decides which review page owns an imported attendance row.
 *
 * The scanner's NIPY column is unreliable — every TEKNISI/CS/SECURITY worker
 * carries the machine's own short PIN instead of a payroll NIPY — so routing
 * must not depend on a successful employee match. The department string is
 * present on every row and is stable, which lets a row reach the right
 * reviewer even when nobody can be identified from its NIPY.
 */
export function classifyAttendanceDepartment(
  department: unknown,
): AttendanceRoutingSystem {
  const normalized = String(department ?? '')
    .trim()
    .toUpperCase();
  return PEKARYA_ROUTING_DEPARTMENTS.has(normalized) ? 'pekarya' : 'loyalis';
}

const PEKARYA_DEPARTMENT_CATEGORIES: Readonly<Record<string, readonly string[]>> = {
  CS: ['KEBERSIHAN', 'KEBERSIHAN_PONTI', 'PEKARYA'],
  TEKNISI: ['TEKNISI', 'PEKARYA'],
  SECURITY: ['SATPAM'],
  DRIVER: ['SOPIR'],
};

/**
 * Whether a department-routed row falls within a Kepala SatKer's permitted
 * blue-collar categories. Used to keep cross-SatKer actions scoped when a
 * SatKer head moves an ex-Pekarya row to Loyalis.
 */
export function isDepartmentAllowedForPekaryaCategories(
  department: unknown,
  permittedCategories: readonly string[],
): boolean {
  const normalizedDept = String(department ?? '').trim().toUpperCase();
  const allowedCategories = PEKARYA_DEPARTMENT_CATEGORIES[normalizedDept];
  if (!allowedCategories) return false;
  const permitted = new Set(
    permittedCategories.map((category) => category.trim().toUpperCase()),
  );
  return allowedCategories.some((category) => permitted.has(category));
}

/**
 * The key a manual link is filed under: the raw identifier the scanner
 * exported for that worker, falling back to their name when the identifier
 * column is empty. Both are normalized so the same worker always resolves to
 * one link regardless of casing or spacing in the source file.
 */
export function attendanceManualLinkKey(
  sourceNipy: string,
  sourceName: string,
): string {
  const nipy = normalizeNipy(sourceNipy);
  if (nipy) return `nipy:${nipy}`;
  return `name:${String(sourceName || '').trim().toUpperCase()}`;
}

export function resolveEmployeeAttendanceNipy(
  data: Record<string, unknown>,
): string {
  const dedicatedNipy = normalizeNipy(data.nipy);
  if (dedicatedNipy) return dedicatedNipy;
  const personalInfo =
    data.personal_info && typeof data.personal_info === 'object'
      ? (data.personal_info as Record<string, unknown>)
      : {};
  return normalizeNipy(personalInfo.employee_id_niy);
}

function validDateOnly(year: number, month: number, day: number): string {
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return '';
  }
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function normalizeAttendanceDate(value: unknown): string {
  if (value instanceof Date && Number.isFinite(value.getTime())) {
    return validDateOnly(
      value.getUTCFullYear(),
      value.getUTCMonth() + 1,
      value.getUTCDate(),
    );
  }

  if (typeof value === 'number' && Number.isFinite(value)) {
    const excelEpoch = Date.UTC(1899, 11, 30);
    const date = new Date(excelEpoch + Math.floor(value) * 86_400_000);
    return validDateOnly(
      date.getUTCFullYear(),
      date.getUTCMonth() + 1,
      date.getUTCDate(),
    );
  }

  const source = String(value ?? '').trim();
  if (!source) return '';

  let match = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(source);
  if (match) {
    return validDateOnly(Number(match[1]), Number(match[2]), Number(match[3]));
  }

  match = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})(?:\D|$)/.exec(source);
  if (match) {
    const rawYear = Number(match[3]);
    const year = rawYear < 100 ? (rawYear < 50 ? 2000 + rawYear : 1900 + rawYear) : rawYear;
    return validDateOnly(year, Number(match[2]), Number(match[1]));
  }

  return '';
}

export function normalizeAttendanceTime(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;

  if (value instanceof Date && Number.isFinite(value.getTime())) {
    return [
      value.getUTCHours(),
      value.getUTCMinutes(),
      value.getUTCSeconds(),
    ].map((part) => String(part).padStart(2, '0')).join(':');
  }

  if (typeof value === 'number' && Number.isFinite(value)) {
    const secondsInDay = 86_400;
    const seconds = Math.round(((value % 1) + 1) % 1 * secondsInDay) % secondsInDay;
    const hours = Math.floor(seconds / 3_600);
    const minutes = Math.floor((seconds % 3_600) / 60);
    const remainingSeconds = seconds % 60;
    return [hours, minutes, remainingSeconds]
      .map((part) => String(part).padStart(2, '0'))
      .join(':');
  }

  const source = String(value).trim();
  const match = TIME_RE.exec(source);
  if (!match) return null;
  return `${match[1]}:${match[2]}:${match[3] || '00'}`;
}

function normalizedHeaderMap(row: Record<string, unknown>): Map<string, unknown> {
  return new Map(
    Object.entries(row).map(([key, value]) => [key.trim().toUpperCase(), value]),
  );
}

function importedAttendancePresent(
  workStatus: string,
  scanIn: string | null,
  scanOut: string | null,
): boolean {
  // Some scanner exports leave Jam kerja blank even on worked days. A valid
  // punch is attendance evidence unless the source explicitly marks absence.
  return workStatus.trim().toUpperCase() !== 'TIDAK HADIR' && Boolean(scanIn || scanOut);
}

function attendancePresenceIssues(
  workStatus: string,
  scanIn: string | null,
  scanOut: string | null,
): AttendanceIssueCode[] {
  const issues: AttendanceIssueCode[] = [];
  const hasScan = Boolean(scanIn || scanOut);
  const absent = workStatus.trim().toUpperCase() === 'TIDAK HADIR';
  if (workStatus && !absent && !hasScan) issues.push('MASUK_WITHOUT_SCAN');
  if (absent && hasScan) issues.push('SCAN_WITHOUT_MASUK');
  if (importedAttendancePresent(workStatus, scanIn, scanOut) && Boolean(scanIn) !== Boolean(scanOut)) {
    issues.push('INCOMPLETE_PUNCH');
  }
  return issues;
}

export function normalizeAttendanceWorkbookRow(
  row: Record<string, unknown>,
  rowNumber: number,
  period?: string,
): AttendanceNormalizedRow {
  const fields = normalizedHeaderMap(row);
  const sourceNipy = normalizeNipy(fields.get('NIPY')) || null;
  const sourcePin = normalizeNipy(fields.get('PIN')) || null;
  const issues: AttendanceIssueCode[] = [];
  // An export with both columns always has them differ: PIN is the scanner's
  // own number, NIPY the payroll one. That is not a conflict, so NIPY wins and
  // PIN is kept only as `sourcePin`, the fallback when NIPY is blank.
  const nipy = sourceNipy || sourcePin || '';
  if (!nipy) issues.push('IDENTIFIER_MISSING');

  const date = normalizeAttendanceDate(fields.get('TANGGAL'));
  if (!date) issues.push('DATE_INVALID');
  if (date && period) {
    const window = pekaryaPayrollWindow(period);
    if (date < window.startsOn || date > window.endsOn) {
      issues.push('OUTSIDE_PERIOD');
    }
  }

  const rawScanIn = fields.get('SCAN MASUK');
  const rawScanOut = fields.get('SCAN PULANG');
  const scanIn = normalizeAttendanceTime(rawScanIn);
  const scanOut = normalizeAttendanceTime(rawScanOut);
  if (rawScanIn !== undefined && rawScanIn !== null && rawScanIn !== '' && !scanIn) {
    issues.push('TIME_INVALID');
  }
  if (rawScanOut !== undefined && rawScanOut !== null && rawScanOut !== '' && !scanOut) {
    issues.push('TIME_INVALID');
  }

  const workStatus = String(fields.get('JAM KERJA') ?? '').trim().toUpperCase();
  issues.push(...attendancePresenceIssues(workStatus, scanIn, scanOut));

  return {
    rowNumber,
    nipy,
    identifierSource: sourceNipy ? 'NIPY' : sourcePin ? 'PIN' : null,
    sourcePin,
    sourceNipy,
    name: String(fields.get('NAMA') ?? '').trim(),
    department: String(fields.get('DEPARTEMEN') ?? fields.get('DEPERTEMEN') ?? '').trim(),
    date,
    workStatus,
    scanIn,
    scanOut,
    issues: Array.from(new Set(issues)),
  };
}

/**
 * Strips the retired IDENTIFIER_CONFLICT flag from a stored row. Every reader
 * treats that flag as blocking, so without this a revision imported before the
 * rule was retired would keep its scans hidden until someone re-uploaded it.
 */
export function dropRetiredIdentifierConflict(
  row: AttendanceNormalizedRow,
): AttendanceNormalizedRow {
  if (!row.issues?.includes('IDENTIFIER_CONFLICT')) return row;
  return {
    ...row,
    issues: row.issues.filter((issue) => issue !== 'IDENTIFIER_CONFLICT'),
  };
}

export function normalizeAttendanceWorkbookRows(
  rows: readonly Record<string, unknown>[],
  period?: string,
): AttendanceNormalizedRow[] {
  return rows.map((row, index) =>
    normalizeAttendanceWorkbookRow(row, index + 2, period),
  );
}

export function attendanceDayKey(nipy: string, date: string): string {
  return `${normalizeNipy(nipy)}__${date}`;
}

export function consolidateAttendanceDays(
  rows: readonly AttendanceNormalizedRow[],
  corrections: ReadonlyMap<string, AttendanceDayCorrection> = new Map(),
): EffectiveAttendanceDay[] {
  const grouped = new Map<string, AttendanceNormalizedRow[]>();
  for (const row of rows) {
    if (!row.nipy || !DATE_ONLY_RE.test(row.date)) continue;
    const key = attendanceDayKey(row.nipy, row.date);
    const existing = grouped.get(key) || [];
    existing.push(row);
    grouped.set(key, existing);
  }
  for (const key of corrections.keys()) {
    if (grouped.has(key)) continue;
    const separator = key.lastIndexOf('__');
    const nipy = separator >= 0 ? key.slice(0, separator) : '';
    const date = separator >= 0 ? key.slice(separator + 2) : '';
    if (!nipy || !DATE_ONLY_RE.test(date)) continue;
    grouped.set(key, [
      {
        rowNumber: 0,
        nipy,
        identifierSource: null,
        sourcePin: null,
        sourceNipy: nipy,
        name: '',
        department: '',
        date,
        workStatus: '',
        scanIn: null,
        scanOut: null,
        issues: [],
      },
    ]);
  }

  return Array.from(grouped.entries())
    .map(([key, dayRows]) => {
      const correction = corrections.get(key);
      const chosen =
        dayRows.find(
          (row) => importedAttendancePresent(row.workStatus, row.scanIn, row.scanOut),
        ) || dayRows[0];
      const baseScanIn =
        dayRows.map((row) => row.scanIn).filter((value): value is string => Boolean(value)).sort()[0] ||
        null;
      const baseScanOuts = dayRows
        .map((row) => row.scanOut)
        .filter((value): value is string => Boolean(value))
        .sort();
      const baseScanOut = baseScanOuts[baseScanOuts.length - 1] || null;
      const workStatus = correction?.workStatus?.trim().toUpperCase() || chosen.workStatus;
      const scanIn = correction && 'scanIn' in correction ? correction.scanIn || null : baseScanIn;
      const scanOut =
        correction && 'scanOut' in correction ? correction.scanOut || null : baseScanOut;
      const present =
        correction && typeof correction.present === 'boolean'
          ? correction.present
          : importedAttendancePresent(workStatus, scanIn, scanOut);
      const issues = Array.from(
        new Set<AttendanceIssueCode>([
          // Reclassify old persisted imports too, without rewriting their raw
          // evidence or requiring another upload under the corrected rule.
          ...dayRows.flatMap((row) => [
            ...row.issues.filter((issue) => ![
              'MASUK_WITHOUT_SCAN', 'SCAN_WITHOUT_MASUK', 'INCOMPLETE_PUNCH',
            ].includes(issue)),
            ...attendancePresenceIssues(row.workStatus, row.scanIn, row.scanOut),
          ]),
          ...(dayRows.length > 1 ? ['DUPLICATE_EMPLOYEE_DAY' as const] : []),
          ...(present && Boolean(scanIn) !== Boolean(scanOut)
            ? ['INCOMPLETE_PUNCH' as const]
            : []),
        ]),
      );

      return {
        nipy: chosen.nipy,
        date: chosen.date,
        name: chosen.name,
        department: chosen.department,
        workStatus,
        scanIn,
        scanOut,
        present,
        completePunch: Boolean(scanIn && scanOut),
        corrected: Boolean(correction),
        sourceRows: dayRows.map((row) => row.rowNumber),
        ...(dayRows.length > 1 ? { sourceScans: dayRows
          .filter(row => importedAttendancePresent(row.workStatus, row.scanIn, row.scanOut))
          .map(row => ({ scanIn: row.scanIn, scanOut: row.scanOut })) } : {}),
        issues,
      };
    })
    .sort((left, right) =>
      left.nipy.localeCompare(right.nipy) || left.date.localeCompare(right.date),
    );
}

export function isFridayDate(dateOnly: string): boolean {
  const match = DATE_ONLY_RE.exec(dateOnly);
  if (!match) return false;
  return (
    new Date(
      Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])),
    ).getUTCDay() === 5
  );
}

export function isPremiumAttendanceDate(
  dateOnly: string,
  premiumDates: ReadonlySet<string>,
): boolean {
  return isFridayDate(dateOnly) || premiumDates.has(dateOnly);
}

function attendanceTimeToSeconds(value: string | null): number | null {
  const normalized = normalizeAttendanceTime(value);
  if (!normalized) return null;
  const [hours, minutes, seconds] = normalized.split(':').map(Number);
  return hours * 3_600 + minutes * 60 + (seconds || 0);
}

function clampToAttendanceWorkWindowSeconds(seconds: number): number {
  const windowStart = ATTENDANCE_WORK_WINDOW_START_MINUTES * 60;
  const windowEnd = ATTENDANCE_WORK_WINDOW_END_MINUTES * 60;
  return Math.min(windowEnd, Math.max(windowStart, seconds));
}

function attendanceSecondsToClock(seconds: number): string {
  const clamped = clampToAttendanceWorkWindowSeconds(seconds);
  const hours = Math.floor(clamped / 3_600);
  const minutes = Math.floor((clamped % 3_600) / 60);
  const remainingSeconds = Math.floor(clamped % 60);
  return [hours, minutes, remainingSeconds]
    .map((part) => String(part).padStart(2, '0'))
    .join(':');
}

/**
 * Generates the missing side of a single scan. The default is 150 minutes off
 * the recorded time; `work_window` uses 07:30 / 14:00 instead. Shared by
 * Loyalis presence (via `autoFillLoyalisScan`) and Pekarya attendance.
 *
 * The recorded scan is clamped into the window *before* the offset is added,
 * not after. An employee who clocks in at 05:54 gets no credit for the time
 * before 07:30 anyway, so the offset is measured from 07:30 — otherwise the
 * generated scan-out lands close to the window's own clamp and most of the
 * 150 minutes is lost to a boundary the employee did nothing wrong to hit.
 */
export function autoFillAttendanceScan(
  scan: string | null,
  missingSide: 'in' | 'out',
  policy: AttendanceSingleScanPolicy = 'offset_150_minutes',
): string | null {
  const seconds = attendanceTimeToSeconds(scan);
  if (seconds === null) return null;
  if (policy !== 'offset_150_minutes') {
    return attendanceSecondsToClock((missingSide === 'in'
      ? ATTENDANCE_WORK_WINDOW_START_MINUTES
      : ATTENDANCE_WORK_WINDOW_END_MINUTES) * 60);
  }
  const clamped = clampToAttendanceWorkWindowSeconds(seconds);
  const offset = ATTENDANCE_SINGLE_SCAN_AUTO_FILL_MINUTES * 60;
  const generated = missingSide === 'out' ? clamped + offset : clamped - offset;
  return attendanceSecondsToClock(generated);
}

/**
 * Counted seconds on site: both scans are pulled into the 07:30–14:00 window
 * before measuring, so an early arrival or a late departure adds nothing.
 *
 * A day with only one scan is not treated as zero time worked — the missing
 * side is generated by {@link autoFillAttendanceScan} and counted the same as
 * a real scan, using the caller's policy (the Loyalis rule by default).
 * The day still carries `INCOMPLETE_PUNCH`/`completePunch: false` upstream,
 * so it stays visible for review even though it is no longer unpaid.
 */
export function attendanceWorkedSeconds(
  scanIn: string | null,
  scanOut: string | null,
  policy: AttendanceSingleScanPolicy = 'offset_150_minutes',
): number {
  const filledScanIn = scanIn ?? autoFillAttendanceScan(scanOut, 'in', policy);
  const filledScanOut = scanOut ?? autoFillAttendanceScan(scanIn, 'out', policy);
  const start = attendanceTimeToSeconds(filledScanIn);
  const end = attendanceTimeToSeconds(filledScanOut);
  if (start === null || end === null) return 0;
  const windowStart = ATTENDANCE_WORK_WINDOW_START_MINUTES * 60;
  const windowEnd = ATTENDANCE_WORK_WINDOW_END_MINUTES * 60;
  const effectiveIn = Math.max(windowStart, start);
  const effectiveOut = Math.min(windowEnd, end);
  const elapsed = effectiveOut - effectiveIn;
  return elapsed > 0 ? elapsed : 0;
}

/** Rupiah owed for one day on site, always rounded up to a whole rupiah. */
export function pekaryaAttendanceAmount(
  scanIn: string | null,
  scanOut: string | null,
  premium = false,
  policy: AttendanceSingleScanPolicy = 'offset_150_minutes',
): number {
  const rate = premium
    ? PEKARYA_ATTENDANCE_PREMIUM_RATE_PER_SECOND
    : PEKARYA_ATTENDANCE_RATE_PER_SECOND;
  return Math.ceil(attendanceWorkedSeconds(scanIn, scanOut, policy) * rate);
}

/** Interpret machine columns only for imported daytime attendance, never a reviewer decision. */
function inferDaytimeAttendance(day: EffectiveAttendanceDay): EffectiveAttendanceDay {
  if (!day.present || day.corrected || day.annualPaidLeaveCredit) return day;
  // A separate overnight shift must not supply a daytime departure. Keep
  // night-only evidence unchanged when there is no independent daytime row.
  const sourceScans = day.sourceScans?.length ? day.sourceScans : [day];
  const daytimeRows = sourceScans.filter(row => !(row.scanIn && row.scanOut && row.scanOut < row.scanIn));
  if (!daytimeRows.length) return day;
  const windowStart = ATTENDANCE_WORK_WINDOW_START_MINUTES * 60;
  const windowEnd = ATTENDANCE_WORK_WINDOW_END_MINUTES * 60;
  const ins: string[] = [];
  const outs: string[] = [];
  for (const row of daytimeRows) {
    let { scanIn, scanOut } = row;
    const start = attendanceTimeToSeconds(scanIn);
    const end = attendanceTimeToSeconds(scanOut);
    // Interpret each row before consolidating, so a later departure in the
    // scan-in column is not lost to the earliest-arrival selection.
    if (start !== null && end !== null) {
      if (end <= windowStart) {
        scanOut = null;
      } else if (start >= windowEnd) {
        scanIn = null;
      }
    } else if (start !== null && start >= windowEnd) {
      scanOut = scanIn;
      scanIn = null;
    } else if (end !== null && end <= windowStart) {
      scanIn = scanOut;
      scanOut = null;
    }
    if (scanIn) ins.push(scanIn);
    if (scanOut) outs.push(scanOut);
  }
  ins.sort();
  outs.sort();
  const scanIn = ins[0] || null;
  const scanOut = outs[outs.length - 1] || null;
  if (scanIn === day.scanIn && scanOut === day.scanOut) return day;
  return { ...day, scanIn, scanOut, scansInferred: true, completePunch: Boolean(scanIn && scanOut),
    issues: Boolean(scanIn) !== Boolean(scanOut)
      ? Array.from(new Set<AttendanceIssueCode>([...day.issues, 'INCOMPLETE_PUNCH']))
      : day.issues };
}

export function summarizePekaryaAttendance(
  nipy: string,
  days: readonly EffectiveAttendanceDay[],
  premiumDates: ReadonlySet<string>,
  policy: AttendanceSingleScanPolicy = 'offset_150_minutes',
): PekaryaAttendanceSummary {
  const normalizedNipy = normalizeNipy(nipy);
  let harianCount = 0;
  let jumatLiburCount = 0;
  let harianAmount = 0;
  let jumatLiburAmount = 0;
  let workedSeconds = 0;
  const summarizedDays = days
    .filter((day) => day.nipy === normalizedNipy)
    .map(day => policy === 'work_window_inferred' ? inferDaytimeAttendance(day) : day)
    .map((day) => {
      if (!day.present) {
        return { ...day, payType: null, amount: 0, scanInAuto: false, scanOutAuto: false };
      }
      const premium = isPremiumAttendanceDate(day.date, premiumDates);
      const payType = premium
        ? ('Jumat & Libur' as const)
        : ('Harian' as const);
      // A forgotten scan is filled in rather than left blank, so what is shown
      // is exactly what the amount below was paid for.
      const scanInAuto = day.scanIn === null;
      const scanOutAuto = day.scanOut === null;
      const filledScanIn = day.scanIn ?? autoFillAttendanceScan(day.scanOut, 'in', policy);
      const filledScanOut = day.scanOut ?? autoFillAttendanceScan(day.scanIn, 'out', policy);
      const amount = pekaryaAttendanceAmount(filledScanIn, filledScanOut, premium);
      workedSeconds += attendanceWorkedSeconds(filledScanIn, filledScanOut);
      if (payType === 'Jumat & Libur') {
        jumatLiburCount += 1;
        jumatLiburAmount += amount;
      } else {
        harianCount += 1;
        harianAmount += amount;
      }
      return {
        ...day,
        scanIn: filledScanIn,
        scanOut: filledScanOut,
        scanInAuto: scanInAuto && filledScanIn !== null,
        scanOutAuto: scanOutAuto && filledScanOut !== null,
        payType,
        amount,
      };
    });

  return {
    nipy: normalizedNipy,
    harianCount,
    jumatLiburCount,
    harianAmount,
    jumatLiburAmount,
    workedSeconds,
    totalAmount: harianAmount + jumatLiburAmount,
    payableDays: harianCount + jumatLiburCount,
    incompletePunchCount: summarizedDays.filter(
      (day) => day.present && !day.completePunch,
    ).length,
    correctedDayCount: summarizedDays.filter((day) => day.corrected).length,
    days: summarizedDays,
  };
}

function addCalendarDays(dateOnly: string, days: number): string {
  const match = DATE_ONLY_RE.exec(dateOnly);
  if (!match) return '';
  const date = new Date(
    Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + days),
  );
  return date.toISOString().slice(0, 10);
}

export function satpamAttendanceEvidenceDates(
  dutyDate: string,
  shiftName: string,
): string[] {
  return shiftName === 'Malam'
    ? [dutyDate, addCalendarDays(dutyDate, 1)]
    : [dutyDate];
}

export function hasSatpamAttendanceEvidence(
  nipy: string,
  dutyDate: string,
  shiftName: string,
  days: readonly EffectiveAttendanceDay[],
): boolean {
  const normalizedNipy = normalizeNipy(nipy);
  const acceptableDates = new Set(
    satpamAttendanceEvidenceDates(dutyDate, shiftName),
  );
  return days.some(
    (day) =>
      day.nipy === normalizedNipy &&
      acceptableDates.has(day.date) &&
      Boolean(day.scanIn || day.scanOut),
  );
}
