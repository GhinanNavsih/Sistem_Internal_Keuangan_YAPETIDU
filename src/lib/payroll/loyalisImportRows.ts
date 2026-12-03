import {
  attendanceManualLinkKey,
  classifyAttendanceDepartment,
  isFridayDate,
  type AttendanceNormalizedRow,
} from './attendance';
import { normalizeName } from './employeeNames';
import { loyalisLogDateToIso } from './loyalisAutoLeave';
import {
  applyApprovedCorrectionsToDailyLogs,
  calculateLoyalisPresenceStratum,
  type ApprovedLoyalisCorrection,
} from './loyalisCorrectionOverlay';
import {
  applyApprovedPaidLeaveToLoyalisEntry,
  type LoyalisDayCreditKind,
  type LoyalisPaidLeaveDailyLog,
  type LoyalisPaidLeaveEntry,
} from './loyalisPaidLeave';
import { recalculateLoyalisSummary } from './loyalisPresenceSummary';

export interface AttendanceManualLinkEntry {
  system: 'pekarya' | 'loyalis';
  employeeId: string;
  employeeCollection: string;
  nipy: string;
  sourceNipy: string;
  sourceName: string;
}

export interface LoyalisImportIdentity {
  employeeId: string;
  employeeCollection: string;
  name: string;
  nipy: string;
  active: boolean;
  eligibleInPeriod?: boolean;
}

export interface LoyalisDailyLogRow {
  Tanggal: string;
  'Jam kerja': string;
  'Scan masuk': string;
  'Scan pulang': string;
}

export interface ActiveLoyalisImportRow {
  excelName: string;
  nipy: string;
  employeeId: string | null;
  employeeName: string | null;
  movedFromPekarya?: boolean;
  dailyLogs: LoyalisDailyLogRow[];
}

function isoDateToDisplay(dateIso: string) {
  const [year, month, day] = dateIso.split('-');
  return `${day}-${month}-${year}`;
}

/**
 * Matches a manual link targeting `loyalis`. When a short machine PIN happens
 * to collide with another person in a Loyalis department, only the Pekarya-
 * department rows or rows carrying the same name are re-routed.
 */
export function matchesManualLoyalisLink(
  row: Pick<AttendanceNormalizedRow, 'department' | 'name'>,
  link: AttendanceManualLinkEntry | undefined,
): boolean {
  if (!link || link.system !== 'loyalis') return false;
  if (classifyAttendanceDepartment(row.department) === 'pekarya') return true;
  const linkName = normalizeName(link.sourceName || '');
  return Boolean(linkName) && normalizeName(row.name || '') === linkName;
}

function isEligibleActiveLoyalis(identity: LoyalisImportIdentity): boolean {
  return (
    identity.employeeCollection === 'Employees_Loyalis' &&
    identity.active &&
    identity.eligibleInPeriod !== false
  );
}

/**
 * Routes and groups active shared-import rows for `presensi-loyalis-raw`.
 * Rows whose department would normally send them to Pekarya (`CS`, `TEKNISI`,
 * `SECURITY`, `DRIVER`) are included when moved via `AttendanceManualLinks`
 * (`system: 'loyalis'`), and rows explicitly linked to a Pekarya worker are
 * excluded even if they carry no department.
 */
export function buildLoyalisImportRows(
  rows: readonly AttendanceNormalizedRow[],
  identities: readonly LoyalisImportIdentity[],
  manualLinks: ReadonlyMap<string, AttendanceManualLinkEntry> = new Map(),
): ActiveLoyalisImportRow[] {
  const loyalisById = new Map<string, LoyalisImportIdentity>();
  const loyalisByNipy = new Map<string, LoyalisImportIdentity[]>();
  for (const identity of identities) {
    if (!isEligibleActiveLoyalis(identity)) continue;
    loyalisById.set(identity.employeeId, identity);
    if (identity.nipy) {
      const existing = loyalisByNipy.get(identity.nipy) || [];
      existing.push(identity);
      loyalisByNipy.set(identity.nipy, existing);
    }
  }

  const grouped = new Map<
    string,
    {
      excelName: string;
      nipy: string;
      employeeId: string | null;
      employeeName: string | null;
      movedFromPekarya: boolean;
      rows: Array<{
        dateIso: string;
        date: string;
        workStatus: string;
        scanIn: string;
        scanOut: string;
      }>;
    }
  >();

  for (const row of rows) {
    if (
      !row.date ||
      row.issues.includes('DATE_INVALID') ||
      row.issues.includes('TIME_INVALID') ||
      row.issues.includes('OUTSIDE_PERIOD')
    ) {
      continue;
    }

    const link = manualLinks.get(attendanceManualLinkKey(row.nipy, row.name));
    const routedViaLoyalisLink = matchesManualLoyalisLink(row, link);
    if (!routedViaLoyalisLink) {
      if (link?.system === 'pekarya') continue;
      if (classifyAttendanceDepartment(row.department) !== 'loyalis') continue;
    }

    let identity: LoyalisImportIdentity | null = null;
    if (routedViaLoyalisLink && link?.employeeId) {
      identity = loyalisById.get(link.employeeId) || null;
    } else if (row.nipy) {
      const candidates = loyalisByNipy.get(row.nipy) || [];
      identity = candidates.length === 1 ? candidates[0] : null;
    }

    // An unresolved row keeps its own bucket keyed by identifier + normalized
    // name so the reviewer can link it by hand without merging two workers who
    // happen to share a short machine PIN.
    const normalizedRowName = normalizeName(row.name || '');
    const groupKey = identity
      ? `employee:${identity.employeeId}`
      : `unmatched:${row.nipy || ''}:${normalizedRowName || `row-${row.rowNumber}`}`;
    const existing = grouped.get(groupKey);
    const entry = existing || {
      excelName: row.name || row.nipy || '(tanpa nama)',
      nipy: identity?.nipy || row.nipy,
      employeeId: identity?.employeeId || null,
      employeeName: identity?.name || null,
      movedFromPekarya: routedViaLoyalisLink,
      rows: [],
    };
    if (routedViaLoyalisLink) {
      entry.movedFromPekarya = true;
    }

    // Only an explicit "TIDAK HADIR" means no attendance event that day. Any
    // other status label — "MASUK" or a source-specific one like "STAFF" —
    // means the employee was present, so its real scan times are kept.
    const isPresent = row.workStatus !== 'TIDAK HADIR';
    entry.rows.push({
      dateIso: row.date,
      date: isoDateToDisplay(row.date),
      workStatus: row.workStatus,
      scanIn: isPresent ? row.scanIn || '' : '',
      scanOut: isPresent ? row.scanOut || '' : '',
    });
    grouped.set(groupKey, entry);
  }

  return Array.from(grouped.values()).map((entry) => ({
    excelName: entry.excelName,
    nipy: entry.nipy,
    employeeId: entry.employeeId,
    employeeName: entry.employeeName,
    ...(entry.movedFromPekarya ? { movedFromPekarya: true } : {}),
    dailyLogs: entry.rows
      .sort((left, right) => left.dateIso.localeCompare(right.dateIso))
      .map((row) => ({
        Tanggal: row.date,
        'Jam kerja': row.workStatus,
        'Scan masuk': row.scanIn,
        'Scan pulang': row.scanOut,
      })),
  }));
}

function isEmptyAbsentLog(log: {
  'Jam kerja'?: unknown;
  'Scan masuk'?: unknown;
  'Scan pulang'?: unknown;
  appliedCorrectionId?: unknown;
}): boolean {
  const status = String(log['Jam kerja'] || '').trim().toUpperCase();
  const hasScans =
    String(log['Scan masuk'] || '').trim().length > 0 ||
    String(log['Scan pulang'] || '').trim().length > 0;
  return (status === '' || status === 'TIDAK HADIR') && !hasScans && !log.appliedCorrectionId;
}

/**
 * Merges newly imported/moved daily logs into an already-saved employee's
 * logs without discarding existing manual scan edits or approved corrections.
 */
export function mergeMovedLoyalisDailyLogs(
  existingLogs: readonly LoyalisPaidLeaveDailyLog[],
  freshLogs: readonly LoyalisDailyLogRow[],
  options: { replaceAll?: boolean } = {},
): LoyalisPaidLeaveDailyLog[] {
  if (options.replaceAll || existingLogs.length === 0) {
    return freshLogs.map((log) => ({ ...log }));
  }

  const byDate = new Map<string, LoyalisPaidLeaveDailyLog>();
  for (const log of existingLogs) {
    if (!log.Tanggal) continue;
    byDate.set(log.Tanggal, { ...log });
  }

  for (const fresh of freshLogs) {
    const current = byDate.get(fresh.Tanggal);
    if (!current || (isEmptyAbsentLog(current) && !isEmptyAbsentLog(fresh))) {
      byDate.set(fresh.Tanggal, { ...fresh });
    }
  }

  return Array.from(byDate.values()).sort((left, right) =>
    loyalisLogDateToIso(left.Tanggal).localeCompare(loyalisLogDateToIso(right.Tanggal)),
  );
}

export interface MovedLoyalisPresenceInput {
  employee: {
    employeeId: string;
    name: string;
    nipy: string;
  };
  freshImportRow: ActiveLoyalisImportRow;
  existingEntry?: LoyalisPaidLeaveEntry & {
    excelName?: string;
    isNotFoundInExcel?: boolean;
  };
  workingDays: number;
  expectedHours: number;
  mode: 'worked' | 'absent';
  offDays: ReadonlySet<string>;
  approvedCorrections?: readonly ApprovedLoyalisCorrection[];
  approvedPaidLeaves?: ReadonlyArray<{ leaveDate: string; kind: LoyalisDayCreditKind }>;
}

/**
 * Builds one employee's `LoyalisPresence.entries[employeeId]` record matching
 * the client calculator's `buildPresenceEntries` shape and overlay rules.
 */
export function buildMovedLoyalisPresenceEntry(
  input: MovedLoyalisPresenceInput,
): Record<string, unknown> {
  const {
    employee,
    freshImportRow,
    existingEntry,
    workingDays,
    expectedHours,
    mode,
    offDays,
    approvedCorrections = [],
    approvedPaidLeaves = [],
  } = input;

  const isOffDayIso = (isoDate: string) => isFridayDate(isoDate) || offDays.has(isoDate);
  const isOffDayTanggal = (tanggal: string) => {
    const iso = loyalisLogDateToIso(tanggal);
    return iso ? isOffDayIso(iso) : false;
  };

  const baseLogs = mergeMovedLoyalisDailyLogs(
    existingEntry?.dailyLogs || [],
    freshImportRow.dailyLogs,
    { replaceAll: existingEntry?.isNotFoundInExcel === true },
  );
  const { dailyLogs: correctedLogs } = applyApprovedCorrectionsToDailyLogs(
    baseLogs,
    approvedCorrections,
  );
  const summary = recalculateLoyalisSummary(
    correctedLogs,
    expectedHours,
    isOffDayTanggal,
  );
  const calc = calculateLoyalisPresenceStratum(
    summary.minutes,
    mode,
    workingDays,
    expectedHours,
  );

  const existingExcelName = String(existingEntry?.excelName || '').trim();
  const excelName =
    freshImportRow.excelName && freshImportRow.excelName !== '-'
      ? freshImportRow.excelName
      : existingExcelName && existingExcelName !== '-'
        ? existingExcelName
        : employee.name;

  let entry: LoyalisPaidLeaveEntry = {
    employeeId: employee.employeeId,
    employeeName: employee.name,
    excelName,
    nipy: employee.nipy || freshImportRow.nipy || '',
    minutes: summary.minutes,
    absenceMinutes: calc.absenceMinutes,
    stratum: calc.stratum,
    deduction: calc.deduction,
    netBonus: calc.netBonus,
    isNotFoundInExcel: false,
    activeDaysCount: summary.activeDaysCount || 0,
    incompleteDaysCount: summary.incompleteDaysCount || 0,
    absentDaysCount: summary.absentDaysCount || 0,
    offDayScannedCount: summary.offDayScannedCount || 0,
    offDayExcludedMinutes: summary.offDayExcludedMinutes || 0,
    dailyLogs: summary.dailyLogs || [],
  };

  for (const leave of approvedPaidLeaves) {
    entry = applyApprovedPaidLeaveToLoyalisEntry({
      entry,
      leaveDate: leave.leaveDate,
      expectedHours,
      workingDays,
      isOffDay: isOffDayIso(leave.leaveDate),
      kind: leave.kind,
    });
  }

  return entry as Record<string, unknown>;
}
