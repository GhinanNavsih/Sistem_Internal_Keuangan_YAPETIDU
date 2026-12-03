"use client"

import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { FloatingSnackbar } from '@/components/ui/floating-snackbar';
import { useSearchParams } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card } from '@/components/ui/card';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import {
  Loader2, CheckCircle2, FileText, AlertCircle, Trash2, Plus, Save, Edit,
  Calendar, Check, ShieldCheck, FileSpreadsheet, Users, Info, Settings, Clock, Upload,
  ChevronDown, ChevronUp, Wand2, Undo2, RefreshCw
} from 'lucide-react';
import { useAuth } from '@/lib/AuthContext';
import {
  doc, setDoc, getDoc, serverTimestamp
} from 'firebase/firestore';
import { db } from '@/lib/firebase';
import {
  useEmployeesBlueCollar,
  useEmployeesLoyalis,
  useLoyalisPresenceCorrections,
  usePayrollCacheInvalidation,
} from '@/lib/queries/hooks';
import { MONTHS_ID, REKAP_COLUMNS, SUPPORTED_CATEGORIES } from '@/utils/rekapConfig';
import { normalizeName, MANUAL_OVERRIDES } from '@/utils/payrollLogic';
import { isFridayDate, normalizeNipy } from '@/lib/payroll/attendance';
import { employeeInPayrollPeriod, readConversionFromLink } from '@/lib/employeeConversion';
import { parseLoyalisPresenceWorkbook } from '@/lib/payroll/loyalisPresenceWorkbook';
import { mergeMovedLoyalisDailyLogs } from '@/lib/payroll/loyalisImportRows';
import { recalculateLoyalisSummary as recalculateSummary } from '@/lib/payroll/loyalisPresenceSummary';
import { loyalisNetPresence, summarizeLoyalisPresenceDelta } from '@/lib/payroll/loyalisPresencePay';
import {
  applyApprovedPaidLeaveToLoyalisEntry,
  applyAutomaticPaidLeaveToLoyalisEntry,
  type LoyalisDayCreditKind,
  type LoyalisPaidLeaveDailyLog,
} from '@/lib/payroll/loyalisPaidLeave';
import {
  applyApprovedCorrectionsToDailyLogs,
  isApplicableApprovedCorrection,
  loyalisCorrectionOverlayApplies,
  type ApprovedLoyalisCorrection,
} from '@/lib/payroll/loyalisCorrectionOverlay';
import {
  correctionTimeLabel,
  correctionTypeLabel,
  isFullDayCorrectionType,
  timestampToMillis,
} from '@/lib/payroll/presenceCorrections';
import {
  AUTO_ABSENCE_LEAVE_SOURCE,
  describeAutoLeaveSummary,
  type AutoLeaveSummary,
} from '@/lib/payroll/loyalisAutoLeave';
import {
  authenticatedFormData,
  authenticatedJson,
  createFinancialRequestId,
  propagateUraianToSlips,
  pushUraianToSlips,
} from '@/lib/payroll/client';
import { BONUS_TRIWULAN_START_PERIOD } from '@/lib/payroll/bonusTriwulan';

import Link from 'next/link';
import { generatePresensiLoyalisXlsx } from '@/utils/generatePresensiLoyalisXlsx';
import { LoyalisPresenceCorrectionsCard } from '@/components/payroll/LoyalisPresenceCorrectionsCard';
import { useScrollAnchor } from '@/hooks/useScrollAnchor';

/**
 * How long an unsaved working table is kept in localStorage. Past this the
 * saved Firestore record is likelier to be the current truth than local
 * scratch work — especially since another admin may have saved the period in
 * the meantime — so a stale draft is discarded rather than restored.
 */
const PRESENCE_DRAFT_MAX_AGE_MS = 3 * 24 * 60 * 60 * 1000;

/** One date's row inside an employee's `dailyLogs`. */
interface LoyalisDailyLogRow {
  Tanggal: string;
  'Jam kerja': string;
  'Scan masuk': string;
  'Scan pulang': string;
  scanMasukAuto?: boolean;
  scanPulangAuto?: boolean;
  appliedCorrectionId?: string;
  duration?: number;
  [key: string]: unknown;
}

interface StoredPresenceEntry {
  employeeId: string;
  employeeName?: string | null;
  excelName?: string;
  nipy?: string;
  isNotFoundInExcel?: boolean;
  dailyLogs?: LoyalisDailyLogRow[];
}

interface WorkingPresenceRow {
  excelName: string;
  nipy: string;
  employeeId: string | null;
  employeeName: string | null;
  movedFromPekarya?: boolean;
  dailyLogs: LoyalisDailyLogRow[];
  [key: string]: unknown;
}

/** Status of the background Firestore autosave (mirrors the KJM page's autosave UX). */
type AutosaveState = 'idle' | 'scheduled' | 'saving' | 'saved' | 'error';

/** The unsaved working table as mirrored into localStorage. */
interface PresenceDraft {
  savedAt?: number;
  uploadedData?: unknown[];
  workingDays?: number | '';
  expectedHours?: number;
  calcMode?: 'worked' | 'absent';
  pendingResolutionUpdates?: Record<
    string,
    { status: 'approved' | 'rejected'; rejectionReason?: string }
  >;
  bulkFillSnapshots?: Record<string, LoyalisDailyLogRow[]>;
}

const parseDateToDDMMYYYY = (dateStr: string) => {
  if (!dateStr || !dateStr.includes('-')) return dateStr;
  const [y, m, d] = dateStr.split('-');
  return `${d}-${m}-${y}`;
};

/** "01-08-2026" (as stored in dailyLogs) → "2026-08-01". */
const ddmmyyyyToIso = (dateStr: string) => {
  const match = /^(\d{2})-(\d{2})-(\d{4})$/.exec(String(dateStr || '').trim());
  return match ? `${match[3]}-${match[2]}-${match[1]}` : '';
};

/** An approved full-day credit: annual leave (CUTI) or a ganti libur day off. */
interface ApprovedDayCredit {
  employeeId: string;
  leaveDate: string;
  kind: LoyalisDayCreditKind;
  automatic?: boolean;
}

/**
 * Puts every approved izin resmi / scan correction back onto the rows. A
 * scanner file (or a page save from a table loaded before the approval)
 * replaces the rows an approval edited, so the approved request stays the
 * record and this re-applies it. Rows already carrying a correction are left
 * alone, so a scan the admin edited by hand afterwards is not reverted.
 */
const applyApprovedCorrectionsToRows = <
  T extends { employeeId?: string | null; dailyLogs?: LoyalisPaidLeaveDailyLog[] },
>(
  rows: T[],
  corrections: readonly ApprovedLoyalisCorrection[],
  expectedHours: number,
  isOffDayTanggal: (tanggal: string) => boolean,
): T[] => {
  if (corrections.length === 0) return rows;
  const byEmployee = new Map<string, ApprovedLoyalisCorrection[]>();
  corrections.forEach((correction) => {
    byEmployee.set(correction.employeeId, [
      ...(byEmployee.get(correction.employeeId) || []),
      correction,
    ]);
  });
  return rows.map((row) => {
    const own = row.employeeId ? byEmployee.get(row.employeeId) : undefined;
    if (!own) return row;
    const applied = applyApprovedCorrectionsToDailyLogs(row.dailyLogs || [], own);
    if (!applied.changed) return row;
    return {
      ...row,
      ...recalculateSummary(applied.dailyLogs, expectedHours, isOffDayTanggal),
    } as T;
  });
};

const applyApprovedPaidLeavesToRows = (
  rows: any[],
  paidLeaves: readonly ApprovedDayCredit[],
  expectedHours: number,
  workingDays: number,
  isOffDay: (date: string) => boolean,
) => rows.map((row) => {
  let next = row;
  for (const leave of paidLeaves) {
    if (!row.employeeId || leave.employeeId !== row.employeeId) continue;
    const apply = leave.automatic
      ? applyAutomaticPaidLeaveToLoyalisEntry
      : applyApprovedPaidLeaveToLoyalisEntry;
    next = apply({
      entry: next,
      leaveDate: leave.leaveDate,
      expectedHours,
      workingDays,
      isOffDay: isOffDay(leave.leaveDate),
      kind: leave.kind,
    });
  }
  return next;
});

/**
 * Builds the `LoyalisPresence.entries` map from the working table. Shared by
 * the manual "Simpan Data Presensi" save and the background autosave so both
 * write the exact same shape from the exact same rows.
 */
const buildPresenceEntries = (
  rows: any[],
  calcMode: 'worked' | 'absent',
  activeWorkingDays: number,
  expectedHours: number,
  loyalisEmployees: any[],
  calculateStratum: (minutes: number, mode: 'worked' | 'absent', days: number, hours: number) => {
    absenceMinutes: number; stratum: number; deduction: number; netBonus: number;
  },
  approvedPaidLeaves: readonly ApprovedDayCredit[] = [],
  isOffDayIso: (date: string) => boolean = () => false,
) => {
  const entriesMap: Record<string, any> = {};

  rows.forEach(row => {
    if (!row.employeeId) return;
    const calc = calculateStratum(row.minutes, calcMode, activeWorkingDays, expectedHours);
    entriesMap[row.employeeId] = {
      employeeId: row.employeeId,
      employeeName: row.employeeName,
      excelName: row.excelName,
      nipy: row.nipy || '',
      minutes: row.minutes,
      absenceMinutes: calc.absenceMinutes,
      stratum: calc.stratum,
      deduction: calc.deduction,
      netBonus: calc.netBonus,
      isNotFoundInExcel: false,
      activeDaysCount: row.activeDaysCount || 0,
      incompleteDaysCount: row.incompleteDaysCount || 0,
      absentDaysCount: row.absentDaysCount || 0,
      offDayScannedCount: row.offDayScannedCount || 0,
      offDayExcludedMinutes: row.offDayExcludedMinutes || 0,
      dailyLogs: row.dailyLogs || [],
    };
  });

  const matchedIds = new Set(rows.map(r => r.employeeId).filter(Boolean));
  loyalisEmployees.forEach(emp => {
    if (!matchedIds.has(emp.id)) {
      entriesMap[emp.id] = {
        employeeId: emp.id,
        employeeName: emp.name,
        excelName: '-',
        nipy: emp.nipy || '',
        minutes: 0,
        absenceMinutes: activeWorkingDays * expectedHours * 60,
        stratum: 5,
        deduction: 250000,
        netBonus: 0,
        isNotFoundInExcel: true,
        activeDaysCount: 0,
        incompleteDaysCount: 0,
        absentDaysCount: 0,
        dailyLogs: [],
      };
    }
  });

  approvedPaidLeaves.forEach((leave) => {
    const entry = entriesMap[leave.employeeId];
    if (!entry) return;
    entriesMap[leave.employeeId] = applyApprovedPaidLeaveToLoyalisEntry({
      entry,
      leaveDate: leave.leaveDate,
      expectedHours,
      workingDays: activeWorkingDays,
      isOffDay: isOffDayIso(leave.leaveDate),
      kind: leave.kind,
    });
  });

  return entriesMap;
};

/** Builds the `LoyalisPresence` document payload. Shared by the manual save and the autosave. */
const buildPresencePayload = ({
  periodToken,
  activeWorkingDays,
  expectedHours,
  calcMode,
  entriesMap,
  usesSharedImport,
  activeImport,
  activeCalendarRevision,
}: {
  periodToken: string;
  activeWorkingDays: number;
  expectedHours: number;
  calcMode: 'worked' | 'absent';
  entriesMap: Record<string, any>;
  usesSharedImport: boolean;
  activeImport: { activeRevision?: number; activeRevisionId?: string } | null;
  activeCalendarRevision: number;
}) => ({
  period: periodToken,
  workingDays: activeWorkingDays,
  expectedHours,
  mode: calcMode,
  entries: entriesMap,
  ...(usesSharedImport && {
    sourceImportRevision: activeImport?.activeRevision || 0,
    sourceImportRevisionId: activeImport?.activeRevisionId || '',
    sourceImportStale: false,
    sourceCalendarRevision: activeCalendarRevision,
    sourceCalendarStale: false,
  }),
  updatedAt: serverTimestamp(),
});

/**
 * Gives every table row an identity that survives the list being re-sorted or
 * filtered. Row state (which card is open, which link picker is showing) used
 * to be a list position, so linking an employee — which moves the row into the
 * matched group — left the "open" marker on whichever row slid into that slot,
 * and the card the reviewer was working in closed or swapped under them.
 */
const assignRowKeys = <T extends { excelName?: string | null; employeeId?: string | null }>(
  rows: T[],
): Array<T & { key: string; idx: number }> => {
  const seen = new Map<string, number>();
  return rows.map((row, idx) => {
    const base =
      row.excelName && row.excelName !== '-'
        ? `excel:${row.excelName}`
        : `db:${row.employeeId ?? idx}`;
    const occurrence = seen.get(base) ?? 0;
    seen.set(base, occurrence + 1);
    return { ...row, idx, key: occurrence === 0 ? base : `${base}#${occurrence}` };
  });
};

export default function PresensiLoyalisRawPage() {
  const { profile } = useAuth();
  const searchParams = useSearchParams();

  // Read params from URL search parameters
  const month = parseInt(searchParams.get('month') || String(new Date().getMonth() + 1), 10);
  const year = parseInt(searchParams.get('year') || String(new Date().getFullYear()), 10);

  const canonicalPeriod = `${year}-${String(month).padStart(2, '0')}`;
  // API commands and document metadata use the canonical YYYY-MM token. The
  // source document ID remains YYYY_MM for compatibility with existing
  // LoyalisPresence records and the payroll dashboard's legacy read path.
  const periodToken = canonicalPeriod;
  const presenceDocId = periodToken.replace('-', '_');
  const usesSharedImport = canonicalPeriod >= '2026-08';

  // ── States ──
  const [uploadedData, setUploadedData] = useState<any[] | null>(null);
  const [calcMode, setCalcMode] = useState<'worked' | 'absent'>('worked');
  const [workingDays, setWorkingDays] = useState<number | ''>(25);
  const activeWorkingDays = Number(workingDays) || 0;
  const [expectedHours, setExpectedHours] = useState<number>(6.5);
  const [approvedPaidLeaves, setApprovedPaidLeaves] = useState<ApprovedDayCredit[]>([]);
  const [approvedAutomaticLeaves, setApprovedAutomaticLeaves] = useState<ApprovedDayCredit[]>([]);
  const correctionsQuery = useLoyalisPresenceCorrections();
  // Decided approvals of the month, oldest first so the latest one for a day wins.
  const approvedCorrections = useMemo<ApprovedLoyalisCorrection[]>(() => {
    if (!loyalisCorrectionOverlayApplies(canonicalPeriod)) return [];
    return (correctionsQuery.data || [])
      .filter(
        (req) =>
          String(req.date || '').startsWith(`${canonicalPeriod}-`) &&
          isApplicableApprovedCorrection(req),
      )
      .sort((a, b) => timestampToMillis(a.updatedAt) - timestampToMillis(b.updatedAt));
  }, [correctionsQuery.data, canonicalPeriod]);
  const [savingPresence, setSavingPresence] = useState(false);
  const [existingPresence, setExistingPresence] = useState<any>(null);
  const [loadingPresence, setLoadingPresence] = useState(false);
  const [loadingActiveImport, setLoadingActiveImport] = useState(false);
  const [hydratingTable, setHydratingTable] = useState(false);
  const [expandedRowKey, setExpandedRowKey] = useState<string | null>(null);
  const [bulkFillTarget, setBulkFillTarget] = useState<{
    excelName: string;
    employeeName: string;
  } | null>(null);
  const [bulkScanMasuk, setBulkScanMasuk] = useState('');
  const [bulkScanPulang, setBulkScanPulang] = useState('');
  const [bulkIncludeAbsent, setBulkIncludeAbsent] = useState(false);
  // Keyed by excelName: the employee's dailyLogs exactly as they stood right
  // before their first Isi Massal Scan Sebulan in this edit session, so Undo
  // always restores the true pre-bulk-fill data — not just the last change.
  const [bulkFillSnapshots, setBulkFillSnapshots] = useState<Record<string, LoyalisDailyLogRow[]>>({});
  const [activeImport, setActiveImport] = useState<{
    activeRevision?: number;
    activeRevisionId?: string;
  } | null>(null);
  const [activeCalendarRevision, setActiveCalendarRevision] = useState(1);
  // Non-working dates for this period (ISO), from the payroll calendar. The
  // API's premiumDates already unions every Jumat with the period's declared
  // Tanggal Merah, so this one list is the whole off-day set.
  const [offDayDates, setOffDayDates] = useState<string[]>([]);
  const [importHistory, setImportHistory] = useState<
    Array<{
      id: string;
      revision?: number;
      status?: string;
      fileName?: string;
      downloadUrl?: string | null;
    }>
  >([]);
  const [deletingRevisionId, setDeletingRevisionId] = useState<string | null>(null);

  // ── Pekarya Presence Utility States ──
  const [presensiTargetType, setPresensiTargetType] = useState<'loyalis' | 'pekarya'>('loyalis');
  const [pekaryaWorkingDays, setPekaryaWorkingDays] = useState<number>(25);
  const [pekaryaHolidays, setPekaryaHolidays] = useState<number>(0);
  const [selectedPekaryaCategory, setSelectedPekaryaCategory] = useState<string>('SATPAM');

  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const [activeSearchRowKey, setActiveSearchRowKey] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [strataFilter, setStrataFilter] = useState<'all' | '1' | '2' | '3' | '4' | '5'>('all');

  // ── Employee rosters, from the shared cache ──
  // Both were previously read per-mount. The `AKTIF` predicate that used to be
  // a Firestore `where` clause is applied client-side here instead.
  const blueCollarQuery = useEmployeesBlueCollar();
  const loyalisQuery = useEmployeesLoyalis();
  const loadingLoyalis = loyalisQuery.isLoading;
  const { invalidateLoyalisPresenceCorrections, invalidateAttendanceImportStatus } =
    usePayrollCacheInvalidation();

  // Categories present on blue-collar staff, unioned with the fixed set.
  const dynamicCategories = useMemo(() => {
    const cats = new Set<string>(SUPPORTED_CATEGORIES);
    (blueCollarQuery.data || []).forEach((d: any) => {
      const cat = d.employment?.jobCategory;
      if (cat) cats.add(cat);
    });
    return Array.from(cats).sort();
  }, [blueCollarQuery.data]);

  const loyalisEmployees = useMemo<any[]>(
    () =>
      (loyalisQuery.data || [])
        .filter(
          (d: any) =>
            d.personal_info?.status === 'AKTIF' &&
            // Someone converted from Pekarya only counts from the switch month.
            employeeInPayrollPeriod('Employees_Loyalis', d, canonicalPeriod),
        )
        .map((d: any) => ({
          id: d.id,
          nipy: normalizeNipy(d.nipy || d.personal_info?.employee_id_niy || ''),
          name: d.personal_info?.name || '',
          role: d.employment_profile?.job_role || '',
          department: d.employment_profile?.department_unit || '',
          convertedThisPeriod:
            readConversionFromLink(d)?.effectivePeriod === canonicalPeriod,
        }))
        .sort((a: any, b: any) => a.name.localeCompare(b.name)),
    [loyalisQuery.data, canonicalPeriod],
  );

  // ── Period work calendar (Jumat + Tanggal Merah) ──────────────────────────
  // Loyalis are not expected in on these dates, so the table flags them and
  // every total leaves them out. Fetched for every period — not just shared
  // import ones — because the rule applies to the Loyalis calculation itself,
  // not to where the attendance file came from.
  const fetchPeriodCalendar = useCallback(async () => {
    try {
      const result = await authenticatedJson<{
        calendar: { revision: number; premiumDates?: string[] };
      }>(`/api/payroll/periods/${encodeURIComponent(canonicalPeriod)}/calendar`);
      setActiveCalendarRevision(result.calendar.revision);
      setOffDayDates(
        (result.calendar.premiumDates || []).filter(
          (date) => typeof date === 'string',
        ),
      );
    } catch (error) {
      console.error('Gagal memuat kalender periode:', error);
      // Fridays are still derived locally below, so the core rule survives a
      // calendar outage; only the period's declared Tanggal Merah are missed.
      setMessage({
        type: 'error',
        text: error instanceof Error
          ? `Gagal memuat kalender periode (Jumat & Tanggal Merah): ${error.message}. Hanya hari Jumat yang dikecualikan sampai kalender berhasil dimuat.`
          : 'Gagal memuat kalender periode. Hanya hari Jumat yang dikecualikan sampai kalender berhasil dimuat.',
      });
    }
  }, [canonicalPeriod]);

  useEffect(() => {
    void fetchPeriodCalendar();
  }, [fetchPeriodCalendar]);

  const offDaySet = useMemo(() => new Set(offDayDates), [offDayDates]);

  const isOffDayTanggal = useCallback(
    (tanggal: string) => {
      const iso = ddmmyyyyToIso(tanggal);
      if (!iso) return false;
      // Jumat is derived locally rather than trusted to the fetch, so the rule
      // still holds while the calendar is loading or if it failed to load.
      return offDaySet.has(iso) || isFridayDate(iso);
    },
    [offDaySet],
  );

  const isOffDayIso = useCallback(
    (date: string) => offDaySet.has(date) || isFridayDate(date),
    [offDaySet],
  );

  // Bumped when the review card approves or declines something, so the working
  // table picks the new credit up without a page refresh.
  const [approvedCreditsReload, setApprovedCreditsReload] = useState(0);

  // Approved full-day credits of the period: annual leave and ganti libur.
  // Either list failing to load only drops that list, so the other still shows.
  useEffect(() => {
    let cancelled = false;
    void Promise.allSettled([
      authenticatedJson<{
        requests: Array<{
          employeeId: string;
          employeeKind: string;
          leaveDate: string;
          period: string;
          source?: string;
        }>;
      }>(`/api/payroll/paid-leave/review?year=${year}&status=approved&period=${canonicalPeriod}`),
      authenticatedJson<{
        requests: Array<{ employeeId: string; employeeKind?: string; dayOffDate: string }>;
      }>(`/api/payroll/ganti-libur/review?status=approved&dayOffPeriod=${canonicalPeriod}`),
    ]).then(([annualLeave, gantiLibur]) => {
      if (cancelled) return;
      if (annualLeave.status === 'rejected') {
        console.error('Gagal memuat overlay cuti tahunan Loyalis:', annualLeave.reason);
      }
      if (gantiLibur.status === 'rejected') {
        console.error('Gagal memuat overlay ganti libur Loyalis:', gantiLibur.reason);
      }
      setApprovedAutomaticLeaves(annualLeave.status === 'fulfilled'
        ? annualLeave.value.requests
          .filter((item) => item.employeeKind === 'loyalis' && item.source === AUTO_ABSENCE_LEAVE_SOURCE)
          .map((item) => ({ employeeId: item.employeeId, leaveDate: item.leaveDate,
            kind: 'annual_leave' as const, automatic: true }))
        : []);
      setApprovedPaidLeaves([
        ...(annualLeave.status === 'fulfilled'
          ? annualLeave.value.requests
              // Automatic credits are applied only to displayRows. Keep their
              // synthetic scans out of the raw editor and saved source.
              .filter(
                (item) =>
                  item.employeeKind === 'loyalis' &&
                  item.source !== AUTO_ABSENCE_LEAVE_SOURCE,
              )
              .map((item) => ({
                employeeId: item.employeeId,
                leaveDate: item.leaveDate,
                kind: 'annual_leave' as const,
              }))
          : []),
        ...(gantiLibur.status === 'fulfilled'
          ? gantiLibur.value.requests.filter((item) => item.employeeKind !== 'blue_collar').map((item) => ({
              employeeId: item.employeeId,
              leaveDate: item.dayOffDate,
              kind: 'ganti_libur' as const,
            }))
          : []),
      ]);
    });
    return () => {
      cancelled = true;
    };
  }, [canonicalPeriod, year, approvedCreditsReload]);

  // The calendar resolves after the table can already be on screen, and the
  // Tanggal Merah editor can change it mid-session. Re-derive every row's
  // totals from its own logs whenever the off-day set (or the daily target)
  // moves, so what is shown and saved always matches the current calendar.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setUploadedData(prev => {
      if (!prev) return prev;
      const recalculated = prev.map(emp => ({
        ...emp,
        ...recalculateSummary(emp.dailyLogs || [], expectedHours, isOffDayTanggal),
      }));
      return applyApprovedPaidLeavesToRows(
        applyApprovedCorrectionsToRows(
          recalculated,
          approvedCorrections,
          expectedHours,
          isOffDayTanggal,
        ),
        approvedPaidLeaves,
        expectedHours,
        activeWorkingDays,
        isOffDayIso,
      );
    });
  }, [
    activeWorkingDays,
    approvedCorrections,
    approvedPaidLeaves,
    expectedHours,
    isOffDayIso,
    isOffDayTanggal,
  ]);

  const fetchActiveImport = useCallback(async () => {
    if (!usesSharedImport) {
      setActiveImport(null);
      return;
    }
    setLoadingActiveImport(true);
    try {
      const result = await authenticatedJson<{
        import: {
          activeRevision?: number;
          activeRevisionId?: string;
        } | null;
        revisions: Array<{
          id: string;
          revision?: number;
          status?: string;
          fileName?: string;
          downloadUrl?: string | null;
        }>;
      }>(
        `/api/attendance/imports?period=${encodeURIComponent(canonicalPeriod)}&includeDownload=true`,
      );
      setActiveImport(result.import);
      setImportHistory(result.revisions || []);
    } catch (error) {
      console.error('Failed to load shared attendance import:', error);
      setActiveImport(null);
      setMessage({
        type: 'error',
        text: error instanceof Error
          ? `Gagal memuat status file presensi bersama: ${error.message}`
          : 'Gagal memuat status file presensi bersama. Muat ulang halaman untuk mencoba lagi.',
      });
    } finally {
      setLoadingActiveImport(false);
    }
  }, [canonicalPeriod, usesSharedImport]);

  useEffect(() => {
    void fetchActiveImport();
  }, [fetchActiveImport]);

  const handleDeleteRevision = useCallback(async (revisionId: string) => {
    if (!window.confirm('Hapus file presensi ini? File yang gagal/tidak selesai diaktifkan ini akan dihapus permanen beserta baris datanya.')) {
      return;
    }
    setDeletingRevisionId(revisionId);
    try {
      await authenticatedJson(
        `/api/attendance/imports?period=${encodeURIComponent(canonicalPeriod)}&revisionId=${encodeURIComponent(revisionId)}`,
        { method: 'DELETE' },
      );
      setMessage({ type: 'success', text: 'Revisi file presensi berhasil dihapus.' });
      await fetchActiveImport();
    } catch (error) {
      setMessage({
        type: 'error',
        text: error instanceof Error ? error.message : 'Gagal menghapus revisi file presensi.',
      });
    } finally {
      setDeletingRevisionId(null);
    }
  }, [canonicalPeriod, fetchActiveImport]);

  // ── Fetch Existing Loyalis Presence Data ──
  const fetchExistingPresence = useCallback(async () => {
    setLoadingPresence(true);
    try {
      const docRef = doc(db, 'LoyalisPresence', presenceDocId);
      const docSnap = await getDoc(docRef);
      if (docSnap.exists()) {
        const data = docSnap.data();
        setExistingPresence(data);
        if (data.mode) setCalcMode(data.mode);
        if (data.workingDays) setWorkingDays(data.workingDays);
        if (data.expectedHours) setExpectedHours(data.expectedHours);
      } else {
        setExistingPresence(null);
      }
    } catch (err) {
      console.error('Error fetching existing presence:', err);
      setMessage({
        type: 'error',
        text: err instanceof Error
          ? `Gagal memuat data presensi tersimpan: ${err.message}`
          : 'Gagal memuat data presensi tersimpan. Muat ulang halaman untuk mencoba lagi.',
      });
    } finally {
      setLoadingPresence(false);
    }
  }, [presenceDocId]);

  useEffect(() => {
    fetchExistingPresence();
  }, [fetchExistingPresence]);

  // ── Background Firestore Autosave (mirrors the KJM page's technique) ─────
  // Persists the working table to the LoyalisPresence document in the
  // background, debounced, so edits survive a crash/closed tab and are
  // visible to other devices/tabs without waiting for an explicit save. Each
  // autosave also pushes the new figures onto the draft payslips, so the pay
  // follows the edit without a button. Resolving pending correction requests
  // (and Bonus Triwulan) stays behind the explicit "Simpan Data Presensi".
  const [autosaveState, setAutosaveState] = useState<AutosaveState>('idle');
  const [autosaveSlipsSynced, setAutosaveSlipsSynced] = useState(false);
  const uploadedDataRef = useRef(uploadedData);
  const workingDaysRef = useRef(workingDays);
  const expectedHoursRef = useRef(expectedHours);
  const calcModeRef = useRef(calcMode);
  const savingPresenceRef = useRef(savingPresence);
  // True immediately after a programmatic (non-user-edit) load of the working
  // table — initial hydration from the shared import, "Ubah Data", or the
  // localStorage draft restore — so that load is not mistaken for a dirty
  // edit and autosaved right back at the reader.
  const hydratingRef = useRef(false);
  const autosaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const autosaveInFlightRef = useRef(false);
  const autosaveQueuedRef = useRef(false);
  const saveDraftAutomaticallyRef = useRef<() => Promise<void>>(async () => {});
  // Serialized working-table snapshot as of the last successful autosave (or
  // manual save, or load) — the "clean" baseline the dirty-check diffs against.
  const autosaveBaselineRef = useRef('');
  // Serialized working-table snapshot that last failed to autosave, so an
  // unchanged failed state isn't retried in a tight loop.
  const failedAutosaveSerializedRef = useRef('');
  useEffect(() => { uploadedDataRef.current = uploadedData; }, [uploadedData]);
  useEffect(() => { workingDaysRef.current = workingDays; }, [workingDays]);
  useEffect(() => { expectedHoursRef.current = expectedHours; }, [expectedHours]);
  useEffect(() => { calcModeRef.current = calcMode; }, [calcMode]);
  useEffect(() => { savingPresenceRef.current = savingPresence; }, [savingPresence]);

  const serializeWorkingTable = useCallback(() => JSON.stringify({
    uploadedData: uploadedDataRef.current,
    workingDays: workingDaysRef.current,
    expectedHours: expectedHoursRef.current,
    calcMode: calcModeRef.current,
  }), []);

  const clearAutosaveTimer = useCallback(() => {
    if (autosaveTimerRef.current) {
      clearTimeout(autosaveTimerRef.current);
      autosaveTimerRef.current = null;
    }
  }, []);

  const scheduleAutosave = useCallback(() => {
    clearAutosaveTimer();
    setAutosaveState('scheduled');
    autosaveTimerRef.current = setTimeout(() => {
      autosaveTimerRef.current = null;
      void saveDraftAutomaticallyRef.current();
    }, 500);
  }, [clearAutosaveTimer]);

  useEffect(() => {
    if (autosaveState !== 'saved') return;
    const timer = setTimeout(() => setAutosaveState('idle'), 3500);
    return () => clearTimeout(timer);
  }, [autosaveState]);

  // Watches the working table for user edits and (re)schedules an autosave.
  useEffect(() => {
    if (hydratingRef.current) {
      // A programmatic load, not a user edit — treat it as the new clean
      // baseline instead of scheduling a save.
      hydratingRef.current = false;
      autosaveBaselineRef.current = serializeWorkingTable();
      return;
    }
    if (!uploadedData) return;
    if (savingPresence || autosaveInFlightRef.current) {
      if (autosaveInFlightRef.current) autosaveQueuedRef.current = true;
      return;
    }
    const serialized = serializeWorkingTable();
    if (serialized === autosaveBaselineRef.current || serialized === failedAutosaveSerializedRef.current) return;
    scheduleAutosave();
  }, [uploadedData, workingDays, expectedHours, calcMode, savingPresence, serializeWorkingTable, scheduleAutosave]);

  useEffect(() => {
    if (!savingPresence && autosaveQueuedRef.current && !autosaveInFlightRef.current) {
      autosaveQueuedRef.current = false;
      scheduleAutosave();
    }
  }, [savingPresence, scheduleAutosave]);

  useEffect(() => clearAutosaveTimer, [clearAutosaveTimer]);

  // ── Read the calculation table from the active shared import ──
  // The active file's parsed rows live server-side (AttendanceImportRows)
  // regardless of who uploaded it, and the server is the only place that
  // knows the Loyalis/Pekarya department routing. Both the initial page load
  // and a fresh upload read the table from here so there is exactly one
  // matching implementation.
  const fetchActiveImportLoyalisRows = useCallback(async () => {
    const result = await authenticatedJson<{
      loyalisRows: Array<{
        excelName: string;
        nipy: string;
        employeeId: string | null;
        employeeName: string | null;
        dailyLogs: Array<{ Tanggal: string; 'Jam kerja': string; 'Scan masuk': string; 'Scan pulang': string }>;
      }>;
    }>(`/api/attendance/imports?period=${encodeURIComponent(canonicalPeriod)}&scope=loyalis`);
    const rows = (result.loyalisRows || []).map((entry) => ({
      excelName: entry.excelName,
      nipy: entry.nipy,
      employeeId: entry.employeeId,
      employeeName: entry.employeeName,
      ...recalculateSummary(entry.dailyLogs, expectedHours, isOffDayTanggal),
    }));
    return applyApprovedPaidLeavesToRows(
      applyApprovedCorrectionsToRows(rows, approvedCorrections, expectedHours, isOffDayTanggal),
      approvedPaidLeaves,
      expectedHours,
      activeWorkingDays,
      isOffDayIso,
    );
  }, [
    activeWorkingDays,
    approvedCorrections,
    approvedPaidLeaves,
    canonicalPeriod,
    expectedHours,
    isOffDayIso,
    isOffDayTanggal,
  ]);

  useEffect(() => {
    if (!usesSharedImport) return;
    if (!activeImport?.activeRevisionId) return;
    if (loadingPresence) return;
    if (existingPresence && Object.keys(existingPresence.entries || {}).length > 0) return;
    if (uploadedData) return;
    let cancelled = false;
    setHydratingTable(true);
    (async () => {
      try {
        const parsedData = await fetchActiveImportLoyalisRows();
        if (cancelled || parsedData.length === 0) return;
        hydratingRef.current = true;
        setUploadedData(parsedData);
      } catch (error) {
        console.error('Gagal memuat data presensi dari file aktif:', error);
        if (!cancelled) {
          setMessage({
            type: 'error',
            text: error instanceof Error
              ? `Gagal memuat data presensi dari file aktif: ${error.message}`
              : 'Gagal memuat data presensi dari file aktif. Muat ulang halaman untuk mencoba lagi.',
          });
        }
      } finally {
        if (!cancelled) setHydratingTable(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    usesSharedImport,
    activeImport?.activeRevisionId,
    loadingPresence,
    existingPresence,
    uploadedData,
    fetchActiveImportLoyalisRows,
  ]);

  // ── Correction Requests for Active Month ──
  // The whole collection comes from the shared cache (the corrections review
  // page reads the same entry); scoping to the active month stays client-side
  // on `date`, which is the field this app treats as authoritative.
  const [pendingResolutionUpdates, setPendingResolutionUpdates] = useState<Record<string, { status: 'approved' | 'rejected'; rejectionReason?: string }>>({});
  const [activeDeclineId, setActiveDeclineId] = useState<string | null>(null);
  const [declineReasonInput, setDeclineReasonInput] = useState<Record<string, string>>({});

  const loadingCorrections = correctionsQuery.isLoading;

  const corrections = useMemo<any[]>(() => {
    const periodPrefix = `${year}-${String(month).padStart(2, '0')}`;
    return (correctionsQuery.data || []).filter(
      (req: any) => req.date && req.date.startsWith(periodPrefix),
    );
  }, [correctionsQuery.data, month, year]);

  // ── Local Draft Persistence ───────────────────────────────────────────────
  // Everything in the working table is in-memory until "Simpan Data Presensi"
  // writes to Firestore, so an accidental refresh — or a trip to another page
  // and back — used to discard a whole session of employee linking, scan edits
  // and bulk fills. The table is mirrored into localStorage on every change and
  // restored on mount. This is a per-browser safety net only: it never touches
  // Firestore, so nothing here reaches payroll until the admin actually saves.
  const draftStorageKey = useMemo(
    () => `loyalis-presence-draft:${profile?.uid || 'anon'}:${canonicalPeriod}`,
    [profile?.uid, canonicalPeriod],
  );
  // Blocks the writer below until the restore pass has run — on the first
  // render uploadedData is still null, and writing then would overwrite the
  // very draft we are about to read.
  const draftHydratedRef = useRef(false);
  const hydratedDraftKeyRef = useRef<string | null>(null);
  const draftQuotaWarnedRef = useRef(false);
  const draftSavedAtRef = useRef(0);
  const syncedPekaryaMoveAtRef = useRef(0);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    // Wait for the signed-in profile so a draft is always filed under a stable
    // per-user key instead of briefly under an anonymous one.
    if (!profile?.uid) return;
    draftHydratedRef.current = false;

    let draft: PresenceDraft | null = null;
    let draftRows: unknown[] | null = null;
    try {
      const raw = window.localStorage.getItem(draftStorageKey);
      if (raw) {
        const parsed = JSON.parse(raw) as PresenceDraft;
        const savedAt = Number(parsed?.savedAt || 0);
        const isFresh = savedAt > 0 && Date.now() - savedAt <= PRESENCE_DRAFT_MAX_AGE_MS;
        const rows = parsed?.uploadedData;
        if (isFresh && Array.isArray(rows) && rows.length > 0) {
          draft = parsed;
          draftRows = rows;
        } else {
          // An expired draft is dropped rather than restored: after this long
          // the saved record is likelier to be current than local scratch work.
          window.localStorage.removeItem(draftStorageKey);
        }
      }
    } catch (err) {
      console.error('Gagal membaca draf presensi Loyalis:', err);
    }

    if (draft && draftRows) {
      // localStorage is client-only, so the restore cannot happen during
      // render; seeding the table from it here is the whole point of the
      // effect, and it runs once per period rather than on every render.
      hydratingRef.current = true;
      draftSavedAtRef.current = Number(draft.savedAt || 0);
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setUploadedData(draftRows);
      if (draft.workingDays === '' || typeof draft.workingDays === 'number') {
        setWorkingDays(draft.workingDays);
      }
      if (typeof draft.expectedHours === 'number') setExpectedHours(draft.expectedHours);
      if (draft.calcMode === 'worked' || draft.calcMode === 'absent') setCalcMode(draft.calcMode);
      if (draft.pendingResolutionUpdates) setPendingResolutionUpdates(draft.pendingResolutionUpdates);
      if (draft.bulkFillSnapshots) setBulkFillSnapshots(draft.bulkFillSnapshots);
      // Deliberately not phrased as "unsaved changes": the draft is kept in
      // sync with the table even after a save, so it may well match what is
      // already stored. This wording is true either way.
      setMessage({
        type: 'success',
        text: `Tabel kerja terakhir Anda (${new Date(Number(draft.savedAt)).toLocaleString('id-ID')}) dipulihkan dari browser ini. Klik Simpan Data Presensi bila masih ada perubahan yang belum disimpan, atau Batal untuk kembali ke data tersimpan.`,
      });
    } else if (
      hydratedDraftKeyRef.current &&
      hydratedDraftKeyRef.current !== draftStorageKey
    ) {
      // Switched period (or user) and the new one has no draft — drop the
      // previous period's table instead of letting it linger and be saved
      // under the wrong period.
      draftSavedAtRef.current = 0;
      syncedPekaryaMoveAtRef.current = 0;
      setUploadedData(null);
      setBulkFillSnapshots({});
      setPendingResolutionUpdates({});
    } else {
      draftSavedAtRef.current = 0;
      syncedPekaryaMoveAtRef.current = 0;
    }

    hydratedDraftKeyRef.current = draftStorageKey;
    draftHydratedRef.current = true;
  }, [draftStorageKey, profile?.uid]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (!draftHydratedRef.current) return;
    if (!uploadedData) return;
    // Debounced so typing a scan time does not stringify the whole table on
    // every keystroke.
    const timer = window.setTimeout(() => {
      try {
        const savedAt = Date.now();
        draftSavedAtRef.current = savedAt;
        window.localStorage.setItem(
          draftStorageKey,
          JSON.stringify({
            savedAt,
            uploadedData,
            workingDays,
            expectedHours,
            calcMode,
            pendingResolutionUpdates,
            bulkFillSnapshots,
          }),
        );
      } catch (err) {
        console.error('Gagal menyimpan draf presensi Loyalis:', err);
        // Told once per session: silently failing here would leave the admin
        // believing their work is protected when it is not.
        if (!draftQuotaWarnedRef.current) {
          draftQuotaWarnedRef.current = true;
          setMessage({
            type: 'error',
            text: 'Penyimpanan draf otomatis di browser gagal (kemungkinan penyimpanan penuh). Simpan Data Presensi secara berkala agar perubahan tidak hilang.',
          });
        }
      }
    }, 600);
    return () => window.clearTimeout(timer);
  }, [
    draftStorageKey,
    uploadedData,
    workingDays,
    expectedHours,
    calcMode,
    pendingResolutionUpdates,
    bulkFillSnapshots,
  ]);

  const clearPresenceDraft = useCallback(() => {
    draftSavedAtRef.current = 0;
    if (typeof window === 'undefined') return;
    try {
      window.localStorage.removeItem(draftStorageKey);
    } catch (err) {
      console.error('Gagal menghapus draf presensi Loyalis:', err);
    }
  }, [draftStorageKey]);

  // If a row was moved here from Presensi Pekarya after the local draft was
  // written, fold those moved entries into the active table so the draft never
  // hides newly moved attendance.
  useEffect(() => {
    if (!uploadedData || !existingPresence?.entries) return;
    const moveMillis = timestampToMillis(existingPresence.lastPekaryaMoveAt);
    const baselineMillis = Math.max(
      draftSavedAtRef.current,
      syncedPekaryaMoveAtRef.current,
    );
    if (!moveMillis || moveMillis <= baselineMillis) return;
    syncedPekaryaMoveAtRef.current = moveMillis;
    const movedIds: string[] = Array.isArray(
      existingPresence.lastPekaryaMovedEmployeeIds,
    )
      ? existingPresence.lastPekaryaMovedEmployeeIds.filter(
          (id: unknown): id is string => typeof id === 'string' && Boolean(id),
        )
      : [];
    if (movedIds.length === 0) return;
    const entriesToSync = (
      movedIds
        .map((id) => existingPresence.entries[id] as StoredPresenceEntry | undefined)
        .filter(
          (entry): entry is StoredPresenceEntry =>
            Boolean(entry) && entry?.isNotFoundInExcel !== true,
        )
    );
    if (entriesToSync.length === 0) return;

    hydratingRef.current = true;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setUploadedData((prev) => {
      if (!prev) return prev;
      const byEmployeeId = new Map<string, WorkingPresenceRow>(
        entriesToSync.map((entry) => [
          entry.employeeId,
          {
            excelName: entry.excelName || entry.employeeName || '-',
            nipy: entry.nipy || '',
            employeeId: entry.employeeId,
            employeeName: entry.employeeName ?? null,
            ...recalculateSummary(
              entry.dailyLogs || [],
              expectedHours,
              isOffDayTanggal,
            ),
          },
        ]),
      );
      const next = prev.map((row) =>
        row.employeeId && byEmployeeId.has(row.employeeId)
          ? byEmployeeId.get(row.employeeId)!
          : row,
      );
      const existingIds = new Set(
        next.map((row) => row.employeeId).filter(Boolean),
      );
      for (const [id, syncedRow] of byEmployeeId) {
        if (!existingIds.has(id)) {
          next.push(syncedRow);
        }
      }
      return applyApprovedPaidLeavesToRows(
        applyApprovedCorrectionsToRows(
          next,
          approvedCorrections,
          expectedHours,
          isOffDayTanggal,
        ),
        approvedPaidLeaves,
        expectedHours,
        activeWorkingDays,
        isOffDayIso,
      );
    });
  }, [
    activeWorkingDays,
    approvedCorrections,
    approvedPaidLeaves,
    existingPresence,
    expectedHours,
    isOffDayIso,
    isOffDayTanggal,
    uploadedData,
  ]);

  const matchExcelName = useCallback((excelName: string, employees: any[]) => {
    if (!excelName) return null;
    const cleanExcel = normalizeName(excelName);
    let found = employees.find(emp => normalizeName(emp.name) === cleanExcel);
    if (found) return found;

    const overridden = MANUAL_OVERRIDES[excelName.trim()];
    if (overridden) {
      const cleanOverridden = normalizeName(overridden);
      found = employees.find(emp => normalizeName(emp.name) === cleanOverridden);
      if (found) return found;
    }

    found = employees.find(emp => {
      const dbNorm = normalizeName(emp.name);
      return dbNorm.includes(cleanExcel) || cleanExcel.includes(dbNorm);
    });

    return found || null;
  }, []);

  // Best-effort name match used to propose a link. The scanner routinely
  // exports its own short PIN in the NIPY column, so the employee name is
  // often the only usable signal for reconnecting a row by hand.
  const suggestEmployeeByName = useCallback((excelName: string, employees: any[]) => {
    if (!excelName || excelName === '-') return null;
    const cleanExcel = normalizeName(excelName).toLowerCase();
    const excelBase = excelName.split(',')[0].trim().toLowerCase();
    const excelWords = excelBase.split(/\s+/).filter((w: string) => w.length >= 3);

    let bestCandidate: any = null;
    let maxScore = 0;

    employees.forEach(emp => {
      const empName = emp.name || '';
      const cleanDb = normalizeName(empName).toLowerCase();
      const dbBase = empName.split(',')[0].trim().toLowerCase();
      const dbWords = dbBase.split(/\s+/).filter((w: string) => w.length >= 3);

      if (excelBase === dbBase || cleanExcel === cleanDb) {
        if (maxScore < 10) {
          maxScore = 10;
          bestCandidate = emp;
        }
        return;
      }

      const matchingWords = excelWords.filter((w: string) =>
        dbWords.some((dw: string) => dw.includes(w) || w.includes(dw))
      );

      if (matchingWords.length > maxScore) {
        maxScore = matchingWords.length;
        bestCandidate = emp;
      }
    });

    return bestCandidate;
  }, []);

  const getUnmatchedReason = useCallback((
    excelName: string,
    sourceNipy: string,
    employees: any[],
    isSharedImport: boolean
  ): { reason: string; detail: string; suggestedEmp: any | null } => {
    if (isSharedImport) {
      const suggestedEmp = suggestEmployeeByName(excelName, employees);
      const suggestionNote = suggestedEmp
        ? ` Berdasarkan nama, kemungkinan pegawai ini adalah "${suggestedEmp.name}".`
        : '';
      if (!sourceNipy) {
        return {
          reason: 'NIPY Kosong di Excel',
          detail: `Kolom NIPY/PIN pada baris Excel ini tidak terisi, sehingga tidak dapat dihubungkan otomatis.${suggestionNote}`,
          suggestedEmp,
        };
      }
      return {
        reason: 'NIPY Tidak Ditemukan',
        detail: `NIPY "${sourceNipy}" dari file Excel tidak cocok dengan data NIPY pegawai Loyalis aktif mana pun di sistem. Nilai ini biasanya merupakan PIN mesin presensi, bukan NIPY.${suggestionNote}`,
        suggestedEmp,
      };
    }

    if (!excelName || excelName === '-') {
      return {
        reason: 'Baris Kosong',
        detail: 'Tidak ada nama pegawai pada baris data ini.',
        suggestedEmp: null,
      };
    }

    const bestCandidate = suggestEmployeeByName(excelName, employees);

    if (bestCandidate) {
      const hasDegreeInExcel = excelName.includes(',');
      const hasDegreeInDb = (bestCandidate.name || '').includes(',');
      let detailMsg = `Nama di Excel "${excelName}" berbeda penulisan dengan data di sistem.`;

      if (hasDegreeInExcel || hasDegreeInDb) {
        detailMsg = `Terdapat perbedaan penulisan gelar/tanda baca antara Excel ("${excelName}") dan master pegawai ("${bestCandidate.name}").`;
      } else {
        detailMsg = `Terdapat perbedaan ejaan/spasi antara Excel ("${excelName}") dan master pegawai ("${bestCandidate.name}").`;
      }

      return {
        reason: 'Perbedaan Gelar / Ejaan Nama',
        detail: detailMsg,
        suggestedEmp: bestCandidate,
      };
    }

    return {
      reason: 'Pegawai Belum Terdaftar / Nama Berbeda',
      detail: `Nama "${excelName}" di file Excel tidak cocok dengan data pegawai Loyalis aktif mana pun di sistem. Kemungkinan pegawai belum diinput ke database master.`,
      suggestedEmp: null,
    };
  }, [suggestEmployeeByName]);

  const calculatePresenceStratum = useCallback((
    minutes: number,
    mode: 'worked' | 'absent',
    days: number,
    hours: number
  ) => {
    const expectedTotal = days * hours * 60;
    let x = 0;
    if (mode === 'worked') {
      x = expectedTotal - minutes;
      if (x < 0) x = 0;
    } else {
      x = minutes;
    }

    let stratum = 5;
    let deduction = 250000;
    let netBonus = 0;

    if (x === 0) {
      stratum = 1;
      deduction = 0;
      netBonus = 250000;
    } else if (x <= days * 30) {
      stratum = 2;
      deduction = 100000;
      netBonus = 150000;
    } else if (x <= days * 35) {
      stratum = 3;
      deduction = 150000;
      netBonus = 100000;
    } else if (x <= days * 40) {
      stratum = 4;
      deduction = 200000;
      netBonus = 50000;
    } else {
      stratum = 5;
      deduction = 250000;
      netBonus = 0;
    }

    return {
      absenceMinutes: x,
      stratum,
      deduction,
      netBonus,
    };
  }, []);

  const reconcileAutomaticLeave = useCallback(async () => {
    const summary = await authenticatedJson<AutoLeaveSummary>('/api/attendance/loyalis/auto-leave', {
      method: 'POST',
      body: JSON.stringify({ period: periodToken }),
    });
    if (summary.results.some((result) => result.failed)) {
      throw new Error(`Cuti otomatis belum selesai diproses.${describeAutoLeaveSummary(summary)}`);
    }
    setApprovedCreditsReload((revision) => revision + 1);
    return summary;
  }, [periodToken]);

  const saveDraftAutomatically = useCallback(async () => {
    const rows = uploadedDataRef.current;
    if (!rows || rows.length === 0) return;
    // Same precondition as the manual save: a period on the shared-import
    // scheme can't be persisted without knowing which import revision it
    // came from.
    if (usesSharedImport && (!activeImport?.activeRevision || !activeImport.activeRevisionId)) return;
    if (savingPresenceRef.current || autosaveInFlightRef.current) {
      autosaveQueuedRef.current = true;
      return;
    }
    const serialized = serializeWorkingTable();
    if (serialized === autosaveBaselineRef.current || serialized === failedAutosaveSerializedRef.current) return;

    autosaveInFlightRef.current = true;
    setAutosaveState('saving');
    try {
      const entriesMap = buildPresenceEntries(
        rows,
        calcModeRef.current,
        Number(workingDaysRef.current) || 0,
        expectedHoursRef.current,
        loyalisEmployees,
        calculatePresenceStratum,
        approvedPaidLeaves,
        isOffDayIso,
      );
      const payload = buildPresencePayload({
        periodToken,
        activeWorkingDays: Number(workingDaysRef.current) || 0,
        expectedHours: expectedHoursRef.current,
        calcMode: calcModeRef.current,
        entriesMap,
        usesSharedImport,
        activeImport,
        activeCalendarRevision,
      });
      await setDoc(doc(db, 'LoyalisPresence', presenceDocId), payload);
      const autoLeaveNote = describeAutoLeaveSummary(await reconcileAutomaticLeave());
      // Every autosave also reaches the draft payslips, so no button is
      // needed for the pay to follow the edit. Locked and paid slips keep
      // their figures (the server records the drift for Badan Keuangan).
      const slipSync = await pushUraianToSlips({ scope: 'loyalis', period: periodToken });
      setAutosaveSlipsSynced(slipSync.ok);
      if (!slipSync.ok) {
        setMessage({
          type: 'error',
          text: `Draf presensi tersimpan, tetapi slip gaji belum diperbarui. Klik Simpan Data Presensi untuk mencoba lagi.${autoLeaveNote}`,
        });
      } else if (autoLeaveNote) {
        setMessage({ type: 'success', text: `Draf presensi tersimpan.${autoLeaveNote}${slipSync.note}` });
      }
      autosaveBaselineRef.current = serialized;
      failedAutosaveSerializedRef.current = '';
      if (serializeWorkingTable() === serialized) setAutosaveState('saved');
    } catch (err) {
      console.error('Gagal menyimpan draf presensi Loyalis secara otomatis:', err);
      failedAutosaveSerializedRef.current = serialized;
      setAutosaveState('error');
    } finally {
      autosaveInFlightRef.current = false;
      const currentSerialized = serializeWorkingTable();
      const hasPendingEdits = !!uploadedDataRef.current
        && currentSerialized !== autosaveBaselineRef.current
        && currentSerialized !== failedAutosaveSerializedRef.current;
      if (hasPendingEdits) {
        if (savingPresenceRef.current) autosaveQueuedRef.current = true;
        else scheduleAutosave();
      } else {
        autosaveQueuedRef.current = false;
      }
      if (autosaveQueuedRef.current && !savingPresenceRef.current) {
        autosaveQueuedRef.current = false;
        scheduleAutosave();
      }
    }
  }, [
    usesSharedImport,
    activeImport,
    activeCalendarRevision,
    periodToken,
    presenceDocId,
    loyalisEmployees,
    approvedPaidLeaves,
    isOffDayIso,
    calculatePresenceStratum,
    reconcileAutomaticLeave,
    serializeWorkingTable,
    scheduleAutosave,
  ]);
  useEffect(() => { saveDraftAutomaticallyRef.current = saveDraftAutomatically; }, [saveDraftAutomatically]);

  const handleUpdateMinutes = useCallback((excelName: string, minutes: number) => {
    setUploadedData(prev => {
      if (!prev) return null;
      return prev.map(r => r.excelName === excelName ? { ...r, minutes } : r);
    });
  }, []);

  // Linking (or unlinking) an employee moves the row between the matched and
  // unmatched groups. Holding its card in place keeps the reviewer looking at
  // the row they just changed rather than at whatever slid into its old spot.
  const holdScroll = useScrollAnchor();
  const holdRow = useCallback(
    (trigger: Element) => holdScroll(trigger.closest('[data-row-key]')),
    [holdScroll],
  );

  // Picking a stratum changes how many rows the list has, sometimes down to a
  // handful. Holding the toolbar keeps the toggle the reviewer just pressed
  // where it is instead of the page jumping to wherever the new list ends.
  const strataToolbarRef = useRef<HTMLDivElement>(null);
  const changeStrataFilter = useCallback(
    (next: typeof strataFilter) => {
      holdScroll(strataToolbarRef.current);
      setStrataFilter(next);
    },
    [holdScroll],
  );

  const handleLinkEmployee = useCallback((excelName: string, employeeId: string) => {
    const emp = loyalisEmployees.find(e => e.id === employeeId);
    setUploadedData(prev => {
      if (!prev) return null;
      return prev.map(r => r.excelName === excelName ? {
        ...r,
        employeeId: employeeId || null,
        employeeName: emp ? emp.name : "",
      } : r);
    });
  }, [loyalisEmployees]);

  const handleAcceptCorrection = useCallback((employeeId: string, req: any) => {
    if (req.type === 'cuti_tahunan' || req.type === 'ganti_libur') {
      setMessage({
        type: 'error',
        text: 'Gunakan Ubah Jenis Pengajuan pada kartu review di atas untuk memproses Cuti Tahunan atau Ganti Libur.',
      });
      return;
    }

    setUploadedData(prev => {
      if (!prev) return null;
      return prev.map(emp => {
        if (emp.employeeId !== employeeId) return emp;

        const applied = applyApprovedCorrectionsToDailyLogs(
          (emp.dailyLogs || []) as LoyalisPaidLeaveDailyLog[],
          [{
            id: req.id,
            employeeId,
            date: req.date,
            type: req.type,
            status: 'approved',
            checkInTime: req.checkInTime || null,
            checkOutTime: req.checkOutTime || null,
          }],
        );
        const summary = recalculateSummary(applied.dailyLogs, expectedHours, isOffDayTanggal);

        return {
          ...emp,
          ...summary,
          dailyLogs: applied.dailyLogs,
        };
      });
    });

    setPendingResolutionUpdates(prev => ({
      ...prev,
      [req.id]: { status: 'approved' }
    }));

    setMessage({
      type: 'success',
      text: `Koreksi presensi ${req.employeeName} tanggal ${parseDateToDDMMYYYY(req.date)} berhasil diterapkan ke logs sementara. Silakan simpan untuk memperbarui database.`
    });
  }, [expectedHours, isOffDayTanggal]);

  const handleDeclineCorrection = useCallback((reqId: string, reason: string) => {
    setPendingResolutionUpdates(prev => ({
      ...prev,
      [reqId]: { status: 'rejected', rejectionReason: reason }
    }));

    setMessage({
      type: 'success',
      text: `Koreksi presensi berhasil ditolak sementara. Silakan simpan untuk memperbarui database.`
    });
  }, []);

  const handleReloadFromActiveImport = useCallback(async () => {
    if (!usesSharedImport || !activeImport?.activeRevisionId) return;
    setHydratingTable(true);
    try {
      const freshRows = (await fetchActiveImportLoyalisRows()) as WorkingPresenceRow[];
      if (freshRows.length === 0) {
        setMessage({
          type: 'error',
          text: 'File aktif tidak memuat baris presensi Loyalis untuk periode ini.',
        });
        return;
      }
      const existingEntries = Object.values(
        (existingPresence?.entries || {}) as Record<string, StoredPresenceEntry>,
      );
      const currentRows: WorkingPresenceRow[] =
        (uploadedData as WorkingPresenceRow[] | null) ||
        existingEntries.map((entry) => ({
          excelName: entry.excelName || '-',
          nipy: entry.nipy || '',
          employeeId: entry.isNotFoundInExcel ? null : entry.employeeId,
          employeeName: entry.isNotFoundInExcel ? null : (entry.employeeName ?? null),
          ...recalculateSummary(
            entry.dailyLogs || [],
            expectedHours,
            isOffDayTanggal,
          ),
        }));
      const sameRevision =
        existingPresence?.sourceImportRevisionId === activeImport.activeRevisionId;
      const byExcelName = new Map<string, WorkingPresenceRow>(
        currentRows
          .filter((row) => row.excelName && row.excelName !== '-' && row.employeeId)
          .map((row) => [row.excelName, row]),
      );
      const byEmployeeId = new Map<string, WorkingPresenceRow>(
        currentRows
          .filter(
            (row): row is WorkingPresenceRow & { employeeId: string } =>
              Boolean(row.employeeId) && Boolean(row.excelName) && row.excelName !== '-',
          )
          .map((row) => [row.employeeId, row]),
      );
      const merged: WorkingPresenceRow[] = freshRows.map((fresh) => {
        const linkedPrev = byExcelName.get(fresh.excelName);
        const resolvedEmployeeId = fresh.employeeId || linkedPrev?.employeeId || null;
        const resolvedEmployeeName =
          fresh.employeeName || linkedPrev?.employeeName || null;
        const prevRow =
          (resolvedEmployeeId && byEmployeeId.get(resolvedEmployeeId)) ||
          linkedPrev;
        if (
          sameRevision &&
          prevRow &&
          Array.isArray(prevRow.dailyLogs) &&
          prevRow.dailyLogs.length > 0
        ) {
          return {
            ...prevRow,
            employeeId: resolvedEmployeeId,
            employeeName: resolvedEmployeeName,
            dailyLogs: mergeMovedLoyalisDailyLogs(
              prevRow.dailyLogs,
              fresh.dailyLogs || [],
            ),
          };
        }
        return {
          ...fresh,
          employeeId: resolvedEmployeeId,
          employeeName: resolvedEmployeeName,
        };
      });
      const recalculated = merged.map((emp) => ({
        ...emp,
        ...recalculateSummary(emp.dailyLogs || [], expectedHours, isOffDayTanggal),
      }));
      const withOverlays = applyApprovedPaidLeavesToRows(
        applyApprovedCorrectionsToRows(
          recalculated,
          approvedCorrections,
          expectedHours,
          isOffDayTanggal,
        ),
        approvedPaidLeaves,
        expectedHours,
        activeWorkingDays,
        isOffDayIso,
      );
      setUploadedData(withOverlays);
      setBulkFillSnapshots({});
      setMessage({
        type: 'success',
        text: `Berhasil memuat ${withOverlays.length} baris dari file presensi aktif. Periksa lalu klik Simpan Data Presensi.`,
      });
    } catch (error) {
      setMessage({
        type: 'error',
        text:
          error instanceof Error
            ? error.message
            : 'Gagal memuat data dari file presensi aktif.',
      });
    } finally {
      setHydratingTable(false);
    }
  }, [
    activeImport,
    activeWorkingDays,
    approvedCorrections,
    approvedPaidLeaves,
    existingPresence,
    expectedHours,
    fetchActiveImportLoyalisRows,
    isOffDayIso,
    isOffDayTanggal,
    uploadedData,
    usesSharedImport,
  ]);

  const handleStartEdit = useCallback(() => {
    if (!existingPresence?.entries) return;
    const entriesList = Object.values(existingPresence.entries).map((entry: any) => ({
      excelName: entry.excelName || '-',
      nipy: entry.nipy || '',
      employeeId: entry.isNotFoundInExcel ? null : entry.employeeId,
      employeeName: entry.isNotFoundInExcel ? null : entry.employeeName,
      // Totals are re-derived from the stored logs rather than trusted, so a
      // record saved under an older calendar picks up the current Jumat /
      // Tanggal Merah set the moment it is reopened for editing.
      ...recalculateSummary(entry.dailyLogs || [], expectedHours, isOffDayTanggal),
    }));
    hydratingRef.current = true;
    setUploadedData(
      applyApprovedPaidLeavesToRows(
        applyApprovedCorrectionsToRows(
          entriesList,
          approvedCorrections,
          expectedHours,
          isOffDayTanggal,
        ),
        approvedPaidLeaves,
        expectedHours,
        activeWorkingDays,
        isOffDayIso,
      ),
    );
    setBulkFillSnapshots({});
    setMessage({ type: 'success', text: 'Mode edit diaktifkan. Anda sekarang dapat mengubah data logs presensi dan menghubungkan pegawai.' });
  }, [
    activeWorkingDays,
    approvedCorrections,
    approvedPaidLeaves,
    existingPresence,
    expectedHours,
    isOffDayIso,
    isOffDayTanggal,
  ]);

  // True while the page still has a reason to expect data but hasn't shown
  // any yet, so the table area can say so instead of just sitting empty.
  const tableLoading =
    loadingPresence || (usesSharedImport && (loadingActiveImport || hydratingTable));

  const displayRows = useMemo(() => {
    if (uploadedData) {
      const matchedIds = new Set(uploadedData.map(r => r.employeeId).filter(Boolean));
      const matchedRows: any[] = [];
      const unmatchedExcelRows: any[] = [];

      uploadedData.forEach((row) => {
        const calc = calculatePresenceStratum(row.minutes, calcMode, activeWorkingDays, expectedHours);
        const mappedRow = {
          excelName: row.excelName,
          nipy: row.nipy || '',
          employeeId: row.employeeId,
          employeeName: row.employeeName,
          minutes: row.minutes,
          absenceMinutes: calc.absenceMinutes,
          stratum: calc.stratum,
          deduction: calc.deduction,
          netBonus: calc.netBonus,
          isMatched: !!row.employeeId,
          isNotFoundInExcel: false,
          activeDaysCount: row.activeDaysCount || 0,
          incompleteDaysCount: row.incompleteDaysCount || 0,
          absentDaysCount: row.absentDaysCount || 0,
          offDayScannedCount: row.offDayScannedCount || 0,
          offDayExcludedMinutes: row.offDayExcludedMinutes || 0,
          dailyLogs: row.dailyLogs || [],
          corrections: row.employeeId ? corrections.filter((c: any) => c.employeeId === row.employeeId) : [],
        };

        if (row.employeeId) matchedRows.push(mappedRow);
        else unmatchedExcelRows.push(mappedRow);
      });

      matchedRows.sort((a, b) => (a.employeeName || '').localeCompare(b.employeeName || ''));
      unmatchedExcelRows.sort((a, b) => (a.excelName || '').localeCompare(b.excelName || ''));

      const unmatchedDbRows = loyalisEmployees
        .filter(emp => !matchedIds.has(emp.id))
        .map((emp) => ({
          excelName: '-',
          employeeId: emp.id,
          employeeName: emp.name,
          minutes: 0,
          absenceMinutes: activeWorkingDays * expectedHours * 60,
          stratum: 5,
          deduction: 250000,
          netBonus: 0,
          isMatched: true,
          isNotFoundInExcel: true,
          activeDaysCount: 0,
          incompleteDaysCount: 0,
          absentDaysCount: 0,
          dailyLogs: [],
          corrections: corrections.filter((c: any) => c.employeeId === emp.id),
        }))
        .sort((a, b) => (a.employeeName || '').localeCompare(b.employeeName || ''));

      return assignRowKeys(applyApprovedPaidLeavesToRows(
        [...matchedRows, ...unmatchedExcelRows, ...unmatchedDbRows],
        approvedAutomaticLeaves, expectedHours, activeWorkingDays, isOffDayIso,
      ));
    }
    if (existingPresence && existingPresence.entries) {
      const entriesList = Object.values(existingPresence.entries).map((entry: any) => ({
        excelName: entry.excelName,
        nipy: entry.nipy || '',
        employeeId: entry.employeeId,
        employeeName: entry.employeeName,
        minutes: Math.ceil(entry.minutes || 0),
        absenceMinutes: entry.absenceMinutes,
        stratum: entry.stratum,
        deduction: entry.deduction,
        netBonus: entry.netBonus,
        isMatched: true,
        isNotFoundInExcel: !!entry.isNotFoundInExcel,
        activeDaysCount: entry.activeDaysCount || 0,
        incompleteDaysCount: entry.incompleteDaysCount || 0,
        absentDaysCount: entry.absentDaysCount || 0,
        offDayScannedCount: entry.offDayScannedCount || 0,
        offDayExcludedMinutes: entry.offDayExcludedMinutes || 0,
        dailyLogs: entry.dailyLogs || [],
        corrections: entry.employeeId ? corrections.filter((c: any) => c.employeeId === entry.employeeId) : [],
      }));

      const matched = entriesList.filter(e => !e.isNotFoundInExcel).sort((a, b) => (a.employeeName || '').localeCompare(b.employeeName || ''));
      const unmatched = entriesList.filter(e => e.isNotFoundInExcel).sort((a, b) => (a.employeeName || '').localeCompare(b.employeeName || ''));

      return assignRowKeys(applyApprovedPaidLeavesToRows(
        [...matched, ...unmatched],
        approvedAutomaticLeaves, expectedHours, activeWorkingDays, isOffDayIso,
      ));
    }
    return null;
  }, [uploadedData, loyalisEmployees, existingPresence, calcMode, workingDays, activeWorkingDays, expectedHours, calculatePresenceStratum, corrections, approvedAutomaticLeaves, isOffDayIso]);

  // Staff converted from Pekarya this month whose scans did not reach this
  // page: the scanner still routes them by its own department column, so a
  // TEKNISI/CS/SECURITY/DRIVER label there sends them to the Pekarya side and
  // they would silently take the full-month absence deduction here.
  const newlyConvertedWithoutScans = useMemo(() => {
    if (!displayRows) return [];
    const missing = new Set(
      displayRows
        .filter((row) => row.isNotFoundInExcel && row.employeeId)
        .map((row) => row.employeeId),
    );
    return loyalisEmployees.filter(
      (employee) => employee.convertedThisPeriod && missing.has(employee.id),
    );
  }, [displayRows, loyalisEmployees]);

  const strataFilteredRows = useMemo(() => {
    if (!displayRows) return null;
    if (strataFilter === 'all') return displayRows;
    const targetStratum = Number(strataFilter);
    return displayRows.filter((r) => Number(r.stratum) === targetStratum);
  }, [displayRows, strataFilter]);

  // What is on screen: the strata match, plus the open card. Editing scans or
  // minutes can move an employee to another stratum mid-edit; without this the
  // card being typed in would vanish from under the cursor and the page below
  // it would jump up. It drops out once the reviewer collapses it.
  const filteredDisplayRows = useMemo(() => {
    if (!displayRows || !strataFilteredRows) return null;
    if (!expandedRowKey || strataFilter === 'all') return strataFilteredRows;
    return displayRows.filter(
      (row) => row.key === expandedRowKey || strataFilteredRows.includes(row),
    );
  }, [displayRows, strataFilteredRows, expandedRowKey, strataFilter]);

  // What attendance cost the whole roster against everyone being present and
  // on time, whatever the strata filter shows. Same maths as the slips.
  const presenceDelta = useMemo(
    () => summarizeLoyalisPresenceDelta(displayRows || [], activeWorkingDays, expectedHours),
    [displayRows, activeWorkingDays, expectedHours],
  );

  const handleExportXlsx = useCallback(() => {
    const rowsToExport = strataFilteredRows || displayRows;
    if (!rowsToExport || rowsToExport.length === 0) {
      setMessage({ type: 'error', text: 'Tidak ada data presensi yang dapat diexport.' });
      return;
    }
    generatePresensiLoyalisXlsx({
      month,
      year,
      workingDays: activeWorkingDays,
      expectedHours,
      rows: rowsToExport,
      strataFilter,
    });
    setMessage({ type: 'success', text: 'Berhasil mengunduh Data Perhitungan Presensi Tersimpan (.xlsx)' });
  }, [strataFilteredRows, displayRows, month, year, activeWorkingDays, expectedHours, strataFilter]);

  const handleExcelUpload = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onerror = () => {
      setSavingPresence(false);
      setMessage({ type: 'error', text: 'Gagal membaca file Excel. Pastikan file tidak rusak dan coba lagi.' });
    };
    reader.onload = (evt) => {
      try {
        const data = evt.target?.result;
        if (!(data instanceof ArrayBuffer)) {
          throw new Error('File Excel tidak dapat dibaca sebagai data biner.');
        }

        const parsedWorkbook = parseLoyalisPresenceWorkbook(data, canonicalPeriod);
        const calculationRows = parsedWorkbook.rows.filter(
          (row) => !usesSharedImport || Boolean(row.nipy),
        );

        if (calculationRows.length === 0) {
          setMessage({
            type: 'error',
            text: `Tidak ada baris presensi untuk periode ${canonicalPeriod} pada file ini.`,
          });
          return;
        }

        // Auto-detect working days count from the uploaded raw logs using robust algorithm:
        // - A date is NOT a working day if:
        //   1) All employees recorded on that date have "Tidak Hadir" status.
        //   2) At least half of the employees recorded on that date have "Libur Rutin" status.
        // - Otherwise, it is a working day.
        const dateStats: Record<string, { total: number; tidakHadir: number; liburRutin: number }> = {};
        calculationRows.forEach(row => {
          const tgl = row.date;
          const jk = row.workStatus.toUpperCase();
          if (!tgl) return;
          if (!dateStats[tgl]) {
            dateStats[tgl] = { total: 0, tidakHadir: 0, liburRutin: 0 };
          }
          dateStats[tgl].total += 1;
          if (jk === 'TIDAK HADIR') {
            dateStats[tgl].tidakHadir += 1;
          } else if (jk === 'LIBUR RUTIN') {
            dateStats[tgl].liburRutin += 1;
          }
        });

        let deducedDays = 0;
        Object.entries(dateStats).forEach(([_, stats]) => {
          const isAllTidakHadir = stats.tidakHadir >= stats.total * 0.95;
          const isHalfLiburRutin = stats.liburRutin >= stats.total / 2;
          if (!isAllTidakHadir && !isHalfLiburRutin) {
            deducedDays += 1;
          }
        });

        if (deducedDays > 0) {
          setWorkingDays(deducedDays);
        }

        const employeesByNipy = new Map(
          loyalisEmployees
            .filter((employee) => employee.nipy)
            .map((employee) => [employee.nipy, employee] as const),
        );
        const grouped: Record<string, { rows: typeof calculationRows; match: any | null }> = {};
        calculationRows.forEach(row => {
          const matchByNipy = row.nipy ? employeesByNipy.get(row.nipy) || null : null;
          const matchByName = matchExcelName(row.name, loyalisEmployees);
          // Newer imports are NIPY-only. Historical uploads may contain an
          // old/stale NIPY, so use it when it resolves and fall back to the
          // existing name/override matcher otherwise.
          const match = usesSharedImport ? matchByNipy : matchByNipy || matchByName;
          const groupKey = match
            ? `employee:${match.id}`
            : row.nipy
              ? `nipy:${row.nipy}`
              : `name:${row.name}`;

          if (!grouped[groupKey]) grouped[groupKey] = { rows: [], match };
          grouped[groupKey].rows.push(row);
          if (!grouped[groupKey].match && match) grouped[groupKey].match = match;
        });

        const parsedData: any[] = [];
        Object.values(grouped).forEach(({ rows: empRows, match }) => {
          if (usesSharedImport && !match) return;

          const excelName = empRows[0]?.name || empRows[0]?.nipy || '-';
          const sourceNipy = empRows.find((row) => row.nipy)?.nipy || '';
          // Sort logs by ISO date before converting them to the display format.
          const dailyLogs = [...empRows]
            .sort((a, b) => a.dateIso.localeCompare(b.dateIso))
            .map((dayRow) => ({
              Tanggal: dayRow.date,
              'Jam kerja': dayRow.workStatus,
              'Scan masuk': dayRow.scanIn,
              'Scan pulang': dayRow.scanOut,
            }));

          // Run recalculation to get total worked minutes, active days, etc.
          const summary = recalculateSummary(dailyLogs, expectedHours, isOffDayTanggal);

          parsedData.push({
            excelName,
            nipy: sourceNipy,
            employeeId: match?.id || null,
            employeeName: match?.name || null,
            ...summary,
          });
        });

        if (parsedData.length === 0) {
          setMessage({
            type: 'error',
            text: 'Tidak ada pegawai Loyalis yang dapat dihubungkan dari file Excel ini.',
          });
          return;
        }

        const warningParts: string[] = [];
        if (parsedWorkbook.outsidePeriodCount > 0) {
          warningParts.push(`${parsedWorkbook.outsidePeriodCount} baris di luar periode diabaikan.`);
        }
        if (parsedWorkbook.invalidDateCount > 0) {
          warningParts.push(`${parsedWorkbook.invalidDateCount} baris dengan tanggal tidak valid diabaikan.`);
        }
        if (parsedWorkbook.invalidTimeCount > 0) {
          warningParts.push(`${parsedWorkbook.invalidTimeCount} baris memiliki jam scan tidak valid.`);
        }
        if (parsedWorkbook.invalidStatusCount > 0) {
          warningParts.push(`${parsedWorkbook.invalidStatusCount} baris tanpa status diabaikan.`);
        }
        if (parsedWorkbook.missingIdentityCount > 0) {
          warningParts.push(`${parsedWorkbook.missingIdentityCount} baris tanpa identitas pegawai diabaikan.`);
        }
        const unmatchedCount = parsedData.filter((row) => !row.employeeId).length;
        if (unmatchedCount > 0) {
          warningParts.push(`${unmatchedCount} pegawai perlu dihubungkan manual.`);
        }

        setUploadedData(parsedData);
        setBulkFillSnapshots({});
        setMessage({
          type: 'success',
          text: `Berhasil mengunggah ${parsedData.length} data pegawai dari ${parsedWorkbook.rows.length} baris logs presensi. Jumlah hari kerja otomatis diatur menjadi ${deducedDays} hari.${warningParts.length > 0 ? ` ${warningParts.join(' ')}` : ''}`
        });
      } catch (err) {
        console.error(err);
        setMessage({
          type: 'error',
          text: err instanceof Error ? err.message : 'Gagal membaca file Excel. Pastikan format benar.',
        });
      }
    };
    const prepareAndRead = async () => {
      if (!usesSharedImport) {
        reader.readAsArrayBuffer(file);
        return;
      }
      setSavingPresence(true);
      try {
        const previewForm = new FormData();
        previewForm.append('file', file);
        previewForm.append('period', canonicalPeriod);
        previewForm.append('mode', 'preview');
        const preview = await authenticatedFormData<{
          summary: {
            sourceRowCount: number;
            matchedLoyalisCount: number;
            matchedPekaryaCount: number;
            matchedSatpamCount: number;
            unknownNipyCount: number;
            invalidRowCount: number;
            activeEmployeeMissingNipyCount: number;
            duplicateMasterNipyCount: number;
          };
          differences: {
            previousRevision: number;
            added: number;
            removed: number;
            changed: number;
          };
        }>('/api/attendance/imports', previewForm);
        const summary = preview.summary;
        const proceed = window.confirm(
          [
            `Aktifkan file presensi bersama untuk ${canonicalPeriod}?`,
            `${summary.sourceRowCount} baris · ${summary.matchedLoyalisCount} Loyalis · ${summary.matchedPekaryaCount} Pekarya (${summary.matchedSatpamCount} Satpam).`,
            `${summary.unknownNipyCount} NIPY tidak dikenal · ${summary.invalidRowCount} baris tidak valid.`,
            `${summary.activeEmployeeMissingNipyCount} pegawai aktif belum punya NIPY · ${summary.duplicateMasterNipyCount} NIPY master duplikat.`,
            `Perubahan terhadap revisi aktif: +${preview.differences.added} / -${preview.differences.removed} / ${preview.differences.changed} berubah.`,
            'File lama dan hasil sebelumnya tetap disimpan untuk audit.',
          ].join('\n'),
        );
        if (!proceed) return;
        const activateForm = new FormData();
        activateForm.append('file', file);
        activateForm.append('period', canonicalPeriod);
        activateForm.append('mode', 'activate');
        activateForm.append(
          'requestId',
          createFinancialRequestId('attendance-import'),
        );
        activateForm.append(
          'reason',
          'Mengaktifkan file presensi bulanan bersama untuk perhitungan payroll.',
        );
        activateForm.append(
          'expectedRevision',
          String(preview.differences.previousRevision),
        );
        const activated = await authenticatedFormData<{
          activeRevision: number;
          activeRevisionId: string;
        }>('/api/attendance/imports', activateForm);
        setActiveImport({
          activeRevision: activated.activeRevision,
          activeRevisionId: activated.activeRevisionId,
        });
        void invalidateAttendanceImportStatus(periodToken);
        // The server has parsed and stored the file; read the table back from
        // it rather than parsing the same bytes a second time here. Only the
        // server applies the department routing, so a local re-parse would
        // disagree with what every other viewer of this period sees.
        const parsedData = await fetchActiveImportLoyalisRows();
        if (parsedData.length === 0) {
          setMessage({
            type: 'error',
            text: 'File aktif tidak memuat baris presensi Loyalis untuk periode ini.',
          });
          return;
        }
        setUploadedData(parsedData);
        setBulkFillSnapshots({});
        const unmatchedCount = parsedData.filter((row) => !row.employeeId).length;
        setMessage({
          type: 'success',
          text: `Berhasil mengaktifkan file presensi bersama. ${parsedData.length} pegawai Loyalis dimuat.${
            unmatchedCount > 0 ? ` ${unmatchedCount} baris perlu dihubungkan manual.` : ''
          }`,
        });
      } catch (error) {
        setMessage({
          type: 'error',
          text:
            error instanceof Error
              ? error.message
              : 'Gagal mengaktifkan file presensi bersama.',
        });
      } finally {
        setSavingPresence(false);
      }
    };
    void prepareAndRead();
  }, [
    canonicalPeriod,
    loyalisEmployees,
    expectedHours,
    matchExcelName,
    usesSharedImport,
    fetchActiveImportLoyalisRows,
    invalidateAttendanceImportStatus,
    isOffDayTanggal,
    periodToken,
  ]);

  const handleUpdateDailyLog = useCallback((excelName: string, dateStr: string, field: string, value: any) => {
    setUploadedData(prev => {
      if (!prev) return null;
      return prev.map(emp => {
        if (emp.excelName !== excelName) return emp;

        const updatedLogs = (emp.dailyLogs || []).map((log: any) => {
          if (log.Tanggal !== dateStr) return log;
          const updatedItem = {
            ...log,
            [field]: value
          };
          if (field === 'Scan masuk') {
            updatedItem.scanMasukAuto = false;
          }
          if (field === 'Scan pulang') {
            updatedItem.scanPulangAuto = false;
          }
          if (field === 'Jam kerja' && value !== 'MASUK') {
            updatedItem.scanMasukAuto = false;
            updatedItem.scanPulangAuto = false;
          }
          return updatedItem;
        });

        const summary = recalculateSummary(updatedLogs, expectedHours, isOffDayTanggal);
        return {
          ...emp,
          ...summary
        };
      });
    });
  }, [expectedHours, isOffDayTanggal]);

  /**
   * Stamps one scan masuk and/or scan pulang value across every date this
   * employee is missing a complete scan for — a shortcut for patching up
   * blank/incomplete days across the whole month instead of editing each
   * date by hand. A date that already carries both a scan masuk and a scan
   * pulang is left untouched, so this never overwrites real presence data
   * that was already recorded — it only fills gaps. "Tidak Hadir" days are
   * likewise left untouched unless includeAbsentDays is set, since setting a
   * scan time is otherwise meaningless for a day recorded as absent —
   * opting in also flips that day to MASUK.
   */
  const handleBulkFillScans = useCallback((
    excelName: string,
    scanMasukValue: string,
    scanPulangValue: string,
    includeAbsentDays: boolean,
  ) => {
    setUploadedData(prev => {
      if (!prev) return null;
      return prev.map(emp => {
        if (emp.excelName !== excelName) return emp;

        const updatedLogs = (emp.dailyLogs || []).map((log: any) => {
          const isAbsent = String(log['Jam kerja'] || '').trim().toUpperCase() === 'TIDAK HADIR';
          if (isAbsent && !includeAbsentDays) return log;

          const hasCompleteScan =
            String(log['Scan masuk'] || '').trim().length > 0 &&
            String(log['Scan pulang'] || '').trim().length > 0;
          if (hasCompleteScan) return log;

          const updatedItem = { ...log };
          if (scanMasukValue) {
            updatedItem['Scan masuk'] = scanMasukValue;
            updatedItem.scanMasukAuto = false;
          }
          if (scanPulangValue) {
            updatedItem['Scan pulang'] = scanPulangValue;
            updatedItem.scanPulangAuto = false;
          }
          if (isAbsent && includeAbsentDays) {
            updatedItem['Jam kerja'] = 'MASUK';
          }
          return updatedItem;
        });

        const summary = recalculateSummary(updatedLogs, expectedHours, isOffDayTanggal);
        return {
          ...emp,
          ...summary,
        };
      });
    });
  }, [expectedHours, isOffDayTanggal]);

  const openBulkFill = useCallback((excelName: string, employeeName: string) => {
    setBulkFillTarget({ excelName, employeeName });
    setBulkScanMasuk('');
    setBulkScanPulang('');
    setBulkIncludeAbsent(false);
  }, []);

  const applyBulkFill = useCallback(() => {
    if (!bulkFillTarget) return;
    if (!bulkScanMasuk && !bulkScanPulang) {
      setMessage({
        type: 'error',
        text: 'Isi setidaknya salah satu nilai scan masuk atau scan pulang.',
      });
      return;
    }
    if (bulkScanMasuk && bulkScanPulang && bulkScanPulang <= bulkScanMasuk) {
      setMessage({ type: 'error', text: 'Scan pulang harus lebih lambat dari scan masuk.' });
      return;
    }

    const targetExcelName = bulkFillTarget.excelName;
    // Only the first Isi Massal Scan Sebulan in this edit session snapshots —
    // a second run on the same employee must not overwrite the true original
    // with an already-filled state, or Undo would stop being able to reach it.
    setBulkFillSnapshots(prev => {
      if (prev[targetExcelName]) return prev;
      const currentEmp = uploadedData?.find(r => r.excelName === targetExcelName);
      if (!currentEmp) return prev;
      return {
        ...prev,
        [targetExcelName]: (currentEmp.dailyLogs || []).map(
          (log: LoyalisDailyLogRow) => ({ ...log }),
        ),
      };
    });

    handleBulkFillScans(
      bulkFillTarget.excelName,
      bulkScanMasuk,
      bulkScanPulang,
      bulkIncludeAbsent,
    );
    setMessage({
      type: 'success',
      text: `Scan ${bulkFillTarget.employeeName} berhasil diisi untuk tanggal yang datanya kosong/tidak lengkap${
        bulkIncludeAbsent ? ' termasuk hari Tidak Hadir' : ''
      } — tanggal yang sudah punya scan masuk & pulang dilewati. Silakan simpan untuk menerapkan perubahan.`,
    });
    setBulkFillTarget(null);
  }, [bulkFillTarget, bulkScanMasuk, bulkScanPulang, bulkIncludeAbsent, handleBulkFillScans, uploadedData]);

  /**
   * Reverts one employee's dailyLogs to how they stood right before their
   * first Isi Massal Scan Sebulan in this edit session, undoing every bulk
   * fill applied to them since — not just the most recent one.
   */
  const handleUndoBulkFill = useCallback((excelName: string, employeeName: string) => {
    const snapshot = bulkFillSnapshots[excelName];
    if (!snapshot) return;
    setUploadedData(prev => {
      if (!prev) return null;
      return prev.map(emp => {
        if (emp.excelName !== excelName) return emp;
        const summary = recalculateSummary(
          snapshot.map((log) => ({ ...log })),
          expectedHours,
          isOffDayTanggal,
        );
        return { ...emp, ...summary };
      });
    });
    setBulkFillSnapshots(prev => {
      if (!prev[excelName]) return prev;
      const next = { ...prev };
      delete next[excelName];
      return next;
    });
    setMessage({
      type: 'success',
      text: `Perubahan Isi Massal Scan untuk ${employeeName} dibatalkan — data presensi asli pegawai ini dikembalikan.`,
    });
  }, [bulkFillSnapshots, expectedHours, isOffDayTanggal]);

  const handleSaveWorkingDaysConfig = async () => {
    setSavingPresence(true);
    try {
      const existingEntries = existingPresence?.entries || {};
      const payload = {
        period: periodToken,
        workingDays: activeWorkingDays,
        expectedHours,
        mode: calcMode,
        entries: existingEntries,
        updatedAt: serverTimestamp(),
      };

      await setDoc(doc(db, 'LoyalisPresence', presenceDocId), payload, { merge: true });
      setMessage({ type: 'success', text: `Konfigurasi hari kerja (${activeWorkingDays} hari) berhasil disimpan.` });
      fetchExistingPresence();
    } catch (err) {
      console.error(err);
      setMessage({ type: 'error', text: 'Gagal menyimpan konfigurasi hari kerja.' });
    } finally {
      setSavingPresence(false);
    }
  };

  const handleSavePresence = async () => {
    if (!uploadedData || uploadedData.length === 0) return;
    if (
      usesSharedImport &&
      (!activeImport?.activeRevision || !activeImport.activeRevisionId)
    ) {
      setMessage({
        type: 'error',
        text: 'Aktifkan file presensi bersama sebelum menyimpan hasil Loyalis.',
      });
      return;
    }
    // A pending autosave writing the same document underneath this explicit
    // save could otherwise interleave with it.
    clearAutosaveTimer();
    setSavingPresence(true);
    try {
      const entriesMap = buildPresenceEntries(
        uploadedData,
        calcMode,
        activeWorkingDays,
        expectedHours,
        loyalisEmployees,
        calculatePresenceStratum,
        approvedPaidLeaves,
        isOffDayIso,
      );
      const payload = buildPresencePayload({
        periodToken,
        activeWorkingDays,
        expectedHours,
        calcMode,
        entriesMap,
        usesSharedImport,
        activeImport,
        activeCalendarRevision,
      });

      await setDoc(doc(db, 'LoyalisPresence', presenceDocId), payload);
      // This explicit save is now the latest persisted state — the
      // background autosave shouldn't consider it dirty nor retry a
      // previously failed autosave of the same content.
      autosaveBaselineRef.current = serializeWorkingTable();
      failedAutosaveSerializedRef.current = '';
      setAutosaveState('idle');
      // The save clears `sourceImportStale`, which the shared status banner reads.
      void invalidateAttendanceImportStatus(periodToken);

      // Update correction requests
      try {
        const updateCorrectionPromises = Object.entries(pendingResolutionUpdates).map(async ([reqId, update]) => {
          const reqRef = doc(db, 'LoyalisPresenceCorrections', reqId);
          await setDoc(reqRef, {
            period: periodToken,
            status: update.status,
            rejectionReason: update.rejectionReason || null,
            resolvedBy: profile?.email || 'Admin',
            updatedAt: serverTimestamp()
          }, { merge: true });
        });
        await Promise.all(updateCorrectionPromises);
        setPendingResolutionUpdates({});
        void invalidateLoyalisPresenceCorrections();
      } catch (err) {
        console.error("Gagal memperbarui status pengajuan koreksi presensi:", err);
      }

      // Cuti otomatis: every unexcused absence of the saved presence spends a
      // day of the employee's balance while it lasts. It runs after the
      // corrections above (a rejected one leaves its day absent, an approved
      // one excuses it) and before slips are refreshed, so pay includes it.
      let autoLeaveNote = '';
      try {
        autoLeaveNote = describeAutoLeaveSummary(await reconcileAutomaticLeave());
      } catch (autoLeaveError) {
        console.error('Gagal memproses cuti otomatis presensi Loyalis:', autoLeaveError);
        autoLeaveNote =
          ' Namun cuti otomatis untuk hari tidak hadir belum diproses — klik Simpan Data Presensi lagi.';
      }

      let propagationNote = '';
      try {
        propagationNote = await propagateUraianToSlips({
          scope: 'loyalis',
          period: periodToken,
        });
      } catch (propagationError) {
        // The attendance document is already safely saved. A propagation
        // outage must not turn that successful save into a false failure.
        console.error('Gagal menyinkronkan presensi Loyalis ke slip draf:', propagationError);
        propagationNote = ' Namun slip gaji belum diperbarui — buka Payroll › Refresh Massal.';
      }

      // Strata decide Bonus Triwulan together with Senam Pagi, so the payout
      // follows every presence save. Missing Senam Pagi is not an error here;
      // the Senam Pagi page shows it.
      let bonusTriwulanNote = '';
      if (periodToken >= BONUS_TRIWULAN_START_PERIOD) {
        try {
          await authenticatedJson('/api/payroll/bonus-triwulan', {
            method: 'POST',
            body: JSON.stringify({
              period: periodToken,
              requestId: createFinancialRequestId('bonus_triwulan'),
            }),
          });
        } catch (bonusError) {
          console.error('Gagal menghitung ulang Bonus Triwulan:', bonusError);
          bonusTriwulanNote = ' Namun Bonus Triwulan belum diperbarui — buka Senam Pagi › Bonus Triwulan › Hitung ulang.';
        }
      }

      // The propagation above updates only eligible draft slips. Verified,
      // locked, and paid slips remain immutable and receive drift notices.

      setMessage({
        type: 'success',
        text: `Data bonus presensi berhasil disimpan.${autoLeaveNote}${propagationNote}${bonusTriwulanNote} Tabel tetap dapat diubah — klik Simpan Data Presensi lagi untuk memperbarui data tersimpan.`,
      });
      // The working table stays open after a save so the admin can keep
      // correcting rows without re-entering edit mode; every subsequent save
      // overwrites the stored document with whatever the table holds now.
      // "Batal" is what leaves edit mode and returns to the saved view.
      // A save commits the current rows as the new baseline, so bulk-fill
      // Undo should no longer reach back past it — clear the snapshots.
      setBulkFillSnapshots({});
      fetchExistingPresence();
    } catch (err) {
      console.error(err);
      setMessage({ type: 'error', text: 'Gagal menyimpan data presensi.' });
    } finally {
      setSavingPresence(false);
    }
  };

  const handleDeletePresence = async () => {
    setMessage({
      type: 'error',
      text: 'Penghapusan data presensi dinonaktifkan. Gunakan koreksi beralasan agar riwayat tetap utuh.',
    });
  };

  const handleApplyPekaryaPresence = async () => {
    setSavingPresence(true);
    try {
      // Filtered from the roster already in cache rather than re-querying.
      const empsList = (blueCollarQuery.data || [])
        .filter(
          (d: any) =>
            d.employment?.status === 'active' &&
            d.employment?.jobCategory === selectedPekaryaCategory,
        )
        .map((d: any) => ({ employeeId: d.id, name: d.name || '' }));
      if (empsList.length === 0) {
        setMessage({ type: 'error', text: 'Tidak ada data pegawai yang ditemukan untuk kategori ini.' });
        return;
      }

      const docId = `${year}_${String(month).padStart(2, '0')}_${selectedPekaryaCategory}`;
      const docRef = doc(db, 'UraianGaji', docId);
      const docSnap = await getDoc(docRef);

      const existingData = docSnap.exists() ? docSnap.data() : { entries: {} };
      const updatedEntries = { ...existingData.entries };

      empsList.forEach(emp => {
        const prevEntry = updatedEntries[emp.employeeId] || { values: {}, counts: {} };
        const newValues = {
          ...prevEntry.values,
          harian: pekaryaWorkingDays,
          jumatLibur: pekaryaHolidays,
        };
        const newCounts = {
          ...prevEntry.counts,
          harian: pekaryaWorkingDays,
          jumatLibur: pekaryaHolidays,
        };
        updatedEntries[emp.employeeId] = {
          employeeId: emp.employeeId,
          name: emp.name,
          values: newValues,
          counts: newCounts,
        };
      });

      const payload = {
        ...existingData,
        period: `${year}-${String(month).padStart(2, '0')}`,
        periodLabel: `${MONTHS_ID[month - 1]} ${year}`,
        jobCategory: selectedPekaryaCategory,
        entries: updatedEntries,
        updatedAt: serverTimestamp()
      };

      await setDoc(docRef, payload, { merge: true });
      setMessage({
        type: 'success',
        text: `Berhasil menerapkan presensi (Hari Kerja: ${pekaryaWorkingDays}, Hari Libur: ${pekaryaHolidays}) untuk ${empsList.length} pegawai pada Uraian ${selectedPekaryaCategory}.`
      });
    } catch (err) {
      console.error('Error applying Pekarya presence:', err);
      setMessage({ type: 'error', text: 'Gagal menerapkan presensi Pekarya.' });
    } finally {
      setSavingPresence(false);
    }
  };

  const fmtRp = (n: number) => 'Rp\u00a0' + Math.round(n).toLocaleString('id-ID');

  return (
    <div className="space-y-8 animate-in fade-in duration-500">
      {/* Target Type Toggle */}
      {profile?.role !== 'loyalis_admin' && (
        <div className="flex bg-white p-1 rounded-md w-fit shadow-sm border border-slate-200/60">
          <button
            type="button"
            onClick={() => setPresensiTargetType('loyalis')}
            className={`px-5 py-2.5 rounded-sm text-xs font-bold transition-all flex items-center gap-2 cursor-pointer ${presensiTargetType === 'loyalis'
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'text-slate-500 hover:text-slate-800 hover:bg-slate-50'
              }`}
          >
            <Users className="w-4 h-4" />
            Loyalis
          </button>
          <button
            type="button"
            onClick={() => setPresensiTargetType('pekarya')}
            className={`px-5 py-2.5 rounded-sm text-xs font-bold transition-all flex items-center gap-2 cursor-pointer ${presensiTargetType === 'pekarya'
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'text-slate-500 hover:text-slate-800 hover:bg-slate-50'
              }`}
          >
            <Users className="w-4 h-4" />
            Pekarya
          </button>
        </div>
      )}

      <FloatingSnackbar message={message} />

      {autosaveState !== 'idle' && (
        <div
          role="status"
          aria-live="polite"
          className={`pointer-events-none fixed right-4 top-4 z-[70] max-w-sm rounded-md border px-4 py-3 text-sm shadow-lg ${
            autosaveState === 'error'
              ? 'border-red-200 bg-red-50 text-red-800'
              : autosaveState === 'saved'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                : 'border-indigo-200 bg-indigo-50 text-indigo-800'
          }`}
        >
          {autosaveState === 'scheduled'
            ? 'Perubahan dijadwalkan untuk disimpan…'
            : autosaveState === 'saving'
              ? 'Menyimpan draf presensi dan memperbarui slip gaji di latar belakang…'
              : autosaveState === 'saved'
                ? autosaveSlipsSynced
                  ? 'Draf presensi tersimpan dan slip gaji draf diperbarui.'
                  : 'Draf presensi tersimpan; slip gaji belum diperbarui.'
                : 'Draf belum tersimpan otomatis. Ubah data untuk mencoba lagi, atau klik Simpan Data Presensi.'}
        </div>
      )}

      {presensiTargetType === 'pekarya' &&
      profile?.role !== 'loyalis_admin' &&
      usesSharedImport ? (
        <Card className="rounded-md border border-indigo-200 bg-indigo-50 p-6">
          <h3 className="font-bold text-indigo-950">Presensi Pekarya memakai data NIPY per pegawai</h3>
          <p className="mt-2 text-sm text-indigo-800">
            Mulai Agustus 2026, pengisian massal jumlah hari dinonaktifkan.
            Kepala SatKer meninjau hari hadir, koreksi, dan peringatan pada halaman
            Presensi Pekarya.
          </p>
          <Link
            href={`/dashboard/payroll/uraian/presensi-pekarya?month=${month}&year=${year}&category=${selectedPekaryaCategory}`}
            className="mt-4 inline-flex min-h-12 items-center rounded-sm bg-indigo-600 px-5 py-3 font-bold text-white hover:bg-indigo-700"
          >
            Buka Presensi Pekarya
          </Link>
        </Card>
      ) : presensiTargetType === 'pekarya' && profile?.role !== 'loyalis_admin' ? (
        <Card className="bg-white rounded-md shadow-[0_8px_30px_rgb(0,0,0,0.04)] border-none p-6 space-y-6">
          <div className="flex justify-between items-center border-b border-slate-50 pb-4">
            <div>
              <h3 className="font-bold text-slate-800 text-sm flex items-center gap-2">
                <FileSpreadsheet className="w-4 h-4 text-indigo-500" />
                Kalkulator Presensi Pekarya
              </h3>
              <p className="text-slate-400 text-xs mt-0.5">
                Input jumlah hari kerja dan hari libur untuk mengisi kolom Harian serta Jumat & Libur secara otomatis.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-6 items-end">
            <div className="space-y-2">
              <label className="text-xs font-bold text-slate-500 uppercase tracking-wider block">Satuan Kerja Pekarya</label>
              <Select
                value={selectedPekaryaCategory}
                onValueChange={(val) => val && setSelectedPekaryaCategory(val)}
              >
                <SelectTrigger className="w-full bg-white shadow-sm border-slate-200 rounded-sm font-semibold hover:border-indigo-300 transition-all">
                  <SelectValue placeholder="Pilih Satker..." />
                </SelectTrigger>
                <SelectContent className="rounded-md border-slate-100 shadow-xl bg-white">
                  {dynamicCategories.map(c => (
                    <SelectItem key={c} value={c}>
                      {c}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-2">
              <label className="text-xs font-bold text-slate-500 uppercase tracking-wider block">Jumlah Hari Kerja</label>
              <Input
                type="number"
                min={0}
                max={31}
                value={pekaryaWorkingDays}
                onChange={(e) => setPekaryaWorkingDays(Math.max(0, parseInt(e.target.value, 10) || 0))}
                className="rounded-sm border-slate-200 font-bold text-slate-700 text-xs h-10 w-full"
              />
            </div>

            <div className="space-y-2">
              <label className="text-xs font-bold text-slate-500 uppercase tracking-wider block">Jumlah Hari Libur</label>
              <Input
                type="number"
                min={0}
                max={31}
                value={pekaryaHolidays}
                onChange={(e) => setPekaryaHolidays(Math.max(0, parseInt(e.target.value, 10) || 0))}
                className="rounded-sm border-slate-200 font-bold text-slate-700 text-xs h-10 w-full"
              />
            </div>
          </div>

          <div className="flex justify-end pt-4 border-t border-slate-50">
            <Button
              type="button"
              onClick={handleApplyPekaryaPresence}
              disabled={savingPresence || !selectedPekaryaCategory}
              className="bg-indigo-600 hover:bg-indigo-700 text-white font-bold rounded-sm px-6 text-xs flex items-center gap-2 shadow-md active:scale-95 transition-all cursor-pointer"
            >
              {savingPresence ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
              Terapkan Presensi Pekarya Massal
            </Button>
          </div>
        </Card>
      ) : (
        profile?.role !== 'satker_head_loyalis' && (
          <div className="space-y-6">
            <LoyalisPresenceCorrectionsCard
              period={canonicalPeriod}
              onResolved={async () => {
                setApprovedCreditsReload((count) => count + 1);
                await fetchExistingPresence();
              }}
            />

            <Card className="bg-white rounded-md shadow-[0_8px_30px_rgb(0,0,0,0.04)] border-none p-6 space-y-6">
            <div className="flex justify-between items-center border-b border-slate-50 pb-4">
              <div>
                <h3 className="font-bold text-slate-800 text-sm flex items-center gap-2">
                  <FileSpreadsheet className="w-4 h-4 text-emerald-500" />
                  Kalkulator Bonus Presensi Loyalis via Raw Excel Log
                </h3>
                <p className="text-slate-400 text-xs mt-0.5">Unggah data daily raw logs kehadiran bulanan untuk menghitung presensi. Klik baris pegawai untuk mengedit logs harian.</p>
              </div>
              <div className="flex items-center gap-2">
                {existingPresence && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={handleDeletePresence}
                    disabled={savingPresence}
                    className="text-rose-500 hover:text-rose-600 hover:bg-rose-50 rounded-sm h-9 px-3"
                  >
                    <Trash2 className="w-4 h-4 mr-2" />
                    Hapus Data
                  </Button>
                )}
              </div>
            </div>

            {usesSharedImport && (
              <div className="space-y-3">
                {!activeImport?.activeRevision && (
                  <div className="rounded-md border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
                    Unggah satu XLSX yang memuat Loyalis dan Pekarya untuk periode
                    ini. Unggahan baru selalu membuat revisi pengganti dan tetap
                    menyimpan file lama.
                  </div>
                )}
                {existingPresence?.sourceCalendarStale && (
                  <div className="rounded-md border border-amber-200 bg-amber-50 p-4 text-sm font-bold text-amber-900">
                    Kalender kerja periode ini berubah sejak hasil Loyalis
                    terakhir disimpan. Proses dan simpan ulang sebelum periode
                    ditutup.
                  </div>
                )}
                {existingPresence?.sourceImportStale && activeImport?.activeRevisionId && (
                  <div className="flex flex-col gap-3 rounded-md border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900 sm:flex-row sm:items-center sm:justify-between">
                    <p className="font-semibold">
                      File presensi bersama atau pemindahan baris dari Pekarya diperbarui sejak data Loyalis ini terakhir disimpan.
                    </p>
                    <Button
                      type="button"
                      variant="outline"
                      disabled={savingPresence || hydratingTable}
                      onClick={() => void handleReloadFromActiveImport()}
                      className="min-h-10 shrink-0 rounded-sm border-amber-300 bg-white text-xs font-bold text-amber-900 hover:bg-amber-100"
                    >
                      <RefreshCw className={`mr-1.5 h-3.5 w-3.5 ${hydratingTable ? 'animate-spin' : ''}`} />
                      Muat Baris Terbaru dari File Aktif
                    </Button>
                  </div>
                )}
                {importHistory.length > 0 && (
                  <div className="rounded-md border border-slate-200 bg-slate-50 p-4">
                    <p className="text-xs font-bold text-slate-700">Riwayat file presensi</p>
                    <div className="mt-2 flex flex-wrap gap-2">
                      {importHistory.map((revision) => (
                        <div
                          key={revision.id}
                          className={`inline-flex min-h-10 items-center gap-2 rounded-sm border border-slate-200 bg-white pl-3 pr-1.5 text-xs font-semibold ${
                            revision.downloadUrl ? 'text-indigo-700' : 'text-slate-500'
                          }`}
                        >
                          {revision.downloadUrl ? (
                            <a href={revision.downloadUrl}>
                              Revisi {revision.revision} · {revision.status}
                            </a>
                          ) : (
                            <span>
                              Revisi {revision.revision} · {revision.status}
                            </span>
                          )}
                          {revision.fileName && (
                            <span
                              className="max-w-[14rem] truncate font-normal text-slate-500"
                              title={revision.fileName}
                            >
                              {revision.fileName}
                            </span>
                          )}
                          {revision.status === 'writing' && (
                            <button
                              type="button"
                              title="Hapus revisi yang gagal/tidak selesai diaktifkan ini"
                              onClick={() => handleDeleteRevision(revision.id)}
                              disabled={deletingRevisionId === revision.id}
                              className="flex items-center justify-center rounded-sm p-1.5 text-rose-500 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-50 cursor-pointer"
                            >
                              {deletingRevisionId === revision.id ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <Trash2 className="w-3.5 h-3.5" />
                              )}
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            {existingPresence && Object.keys(existingPresence.entries || {}).length === 0 && !uploadedData && (
              <div className="bg-blue-50 border border-blue-100 rounded-md p-4 flex items-start gap-3">
                <Calendar className="w-5 h-5 text-blue-500 shrink-0 mt-0.5" />
                <div>
                  <h4 className="text-blue-800 text-xs font-bold">Hari Kerja Telah Dikonfigurasi</h4>
                  <p className="text-blue-600/90 text-[11px] mt-0.5 leading-relaxed">
                    Jumlah hari kerja periode ini ({MONTHS_ID[month - 1]} {year}) telah diatur sebanyak <strong>{existingPresence.workingDays || 25} hari</strong>.
                    Silakan pilih dan unggah file Excel daily raw logs di bawah untuk melengkapi perhitungan bonus presensi pegawai.
                  </p>
                </div>
              </div>
            )}

            {existingPresence && Object.keys(existingPresence.entries || {}).length > 0 && !uploadedData && (
              <div className="bg-emerald-50 border border-emerald-100 rounded-md p-4 flex items-start gap-3">
                <CheckCircle2 className="w-5 h-5 text-emerald-500 shrink-0 mt-0.5" />
                <div className="space-y-3 w-full">
                  <div>
                    <h4 className="text-emerald-800 text-xs font-bold">Data Presensi Telah Disimpan</h4>
                    <p className="text-emerald-600/90 text-[11px] mt-0.5 leading-relaxed">
                      Periode ini ({MONTHS_ID[month - 1]} {year}) sudah memiliki data presensi dengan {Object.keys(existingPresence.entries || {}).length} pegawai terdaftar.
                      Jika ingin memperbarui data, silakan klik tombol Ubah Data di bawah atau hapus data saat ini.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                    <div className="flex flex-wrap gap-4 text-[10px] text-emerald-700 font-bold bg-white/50 px-3 py-1.5 rounded-sm border border-emerald-100/50 w-fit">
                      <span>Hari Kerja: {existingPresence.workingDays || 25} hari</span>
                      <span>Target: {expectedHours} jam/hari (Capped)</span>
                    </div>
                    <Button
                      type="button"
                      onClick={handleStartEdit}
                      className="bg-indigo-600 hover:bg-indigo-700 text-white font-bold rounded-sm text-xs h-9 px-4 flex items-center gap-1.5 shadow-md active:scale-95 transition-all cursor-pointer"
                    >
                      <Edit className="w-4 h-4" />
                      Ubah Data
                    </Button>
                  </div>
                </div>
              </div>
            )}

            {(!existingPresence || Object.keys(existingPresence.entries || {}).length === 0 || !!uploadedData) && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6 items-end">
                <div className="space-y-2">
                  <label className="text-xs font-bold text-slate-500 uppercase tracking-wider block">Jumlah Hari Kerja (n)</label>
                  <div className="flex gap-2">
                    <Input
                      type="number"
                      min={0}
                      max={31}
                      value={workingDays}
                      onChange={(e) => {
                        const val = e.target.value;
                        if (val === '') {
                          setWorkingDays('');
                        } else {
                          const parsed = parseInt(val, 10);
                          setWorkingDays(isNaN(parsed) ? 0 : Math.max(0, parsed));
                        }
                      }}
                      className="rounded-sm border-slate-200 font-bold text-slate-700 text-xs h-10 w-full"
                    />
                    <Button
                      type="button"
                      onClick={handleSaveWorkingDaysConfig}
                      disabled={savingPresence}
                      className="bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs h-10 px-4 rounded-sm shadow-md transition-all flex items-center gap-1.5 shrink-0"
                    >
                      <Save className="w-4 h-4" />
                      <span>Simpan</span>
                    </Button>
                  </div>
                </div>

                <div className="relative">
                  <Input
                    type="file"
                    accept=".xlsx, .xls"
                    id="presence-excel-file"
                    onChange={handleExcelUpload}
                    className="hidden"
                  />
                  <Button
                    type="button"
                    onClick={() => document.getElementById('presence-excel-file')?.click()}
                    className="w-full bg-slate-50 hover:bg-slate-100 border border-slate-200 text-slate-700 rounded-sm text-xs font-bold h-10 flex items-center justify-center gap-2 transition-all"
                  >
                    <Upload className="w-4 h-4 text-slate-400" />
                    {usesSharedImport
                      ? 'Pilih & Aktifkan File Presensi Bersama'
                      : 'Pilih File Excel Daily Raw Log'}
                  </Button>
                </div>
              </div>
            )}

            {!displayRows && tableLoading && (
              <div className="flex flex-col items-center justify-center gap-2 py-14 border-t border-slate-100 text-slate-500">
                <Loader2 className="w-5 h-5 animate-spin" />
                <span className="text-xs font-bold">Memuat data presensi…</span>
              </div>
            )}

            {displayRows && (
              <div className="space-y-4 pt-4 border-t border-slate-100 animate-in fade-in">
                {newlyConvertedWithoutScans.length > 0 && (
                  <div className="rounded-md border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
                    <p className="font-bold">
                      Baru pindah dari Pekarya bulan ini, belum ada data scan:{' '}
                      {newlyConvertedWithoutScans.map((employee) => employee.name).join(', ')}
                    </p>
                    <p className="mt-1 text-xs">
                      Tanpa scan, mereka terhitung tidak hadir sebulan penuh (potongan Rp250.000). Pastikan
                      departemen mereka di mesin absen sudah diganti dari TEKNISI/CS/SECURITY/DRIVER ke
                      unitnya, lalu impor ulang, atau pindahkan barisnya dari{' '}
                      <Link
                        href={`/dashboard/payroll/uraian/presensi-pekarya?month=${month}&year=${year}`}
                        className="font-bold underline hover:text-amber-950"
                      >
                        Presensi Pekarya
                      </Link>
                      .
                    </p>
                  </div>
                )}
                <div ref={strataToolbarRef} className="flex flex-wrap justify-between items-center gap-4 bg-slate-50/70 p-3 rounded-md border border-slate-200/70">
                  <div className="flex flex-col gap-1.5">
                    <span className="text-xs font-bold text-slate-700 uppercase tracking-wider">
                      {uploadedData ? 'Preview Hasil Perhitungan Presensi (Raw Daily Logs)' : 'Data Perhitungan Presensi Tersimpan'}
                    </span>
                    <div className="flex flex-wrap items-center gap-2 mt-0.5">
                      <span className="text-[10px] bg-white text-slate-600 border border-slate-200/80 px-2.5 py-0.5 rounded-sm font-semibold shadow-2xs">
                        Target Menit Kerja Kehadiran Penuh: {(activeWorkingDays * expectedHours * 60).toLocaleString('id-ID')} menit
                      </span>
                    </div>
                  </div>

                  {/* Filter Strata & Export Button */}
                  <div className="flex flex-wrap items-center gap-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-bold text-slate-600">Filter Strata:</span>
                      <div className="inline-flex bg-white p-1 rounded-md border border-slate-200/80 text-xs font-bold shadow-2xs">
                        {(['all', '1', '2', '3', '4', '5'] as const).map((val) => {
                          const isActive = strataFilter === val;
                          const label = val === 'all' ? 'Semua' : `Strata ${val}`;
                          const count = val === 'all' ? displayRows.length : displayRows.filter(r => Number(r.stratum) === Number(val)).length;
                          return (
                            <button
                              key={val}
                              type="button"
                              onClick={() => changeStrataFilter(val)}
                              className={`px-2.5 py-1 rounded-sm transition-all cursor-pointer text-[11px] flex items-center gap-1.5 ${
                                isActive
                                  ? 'bg-indigo-600 text-white shadow-xs font-extrabold'
                                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                              }`}
                            >
                              <span>{label}</span>
                              <span className={`text-[9px] px-1.5 py-0.2 rounded-sm font-mono ${
                                isActive ? 'bg-indigo-700 text-indigo-100' : 'bg-slate-100 text-slate-500'
                              }`}>
                                {count}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <Button
                      type="button"
                      onClick={handleExportXlsx}
                      className="bg-emerald-600 hover:bg-emerald-700 text-white font-bold rounded-sm text-xs h-9 px-3.5 flex items-center gap-1.5 shadow-sm active:scale-95 transition-all cursor-pointer"
                    >
                      <FileSpreadsheet className="w-4 h-4" />
                      <span>Export XLSX</span>
                    </Button>
                  </div>
                </div>

                {presenceDelta.employeeCount > 0 && (
                  <section
                    aria-label="Selisih terhadap kehadiran ideal"
                    className="rounded-md border border-slate-200 bg-white"
                  >
                    <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-4 py-3 border-b border-slate-100">
                      <h3 className="text-xs font-bold text-slate-700">Selisih Terhadap Kehadiran Ideal</h3>
                      <span className="text-[11px] text-slate-500">
                        Ideal: {presenceDelta.employeeCount} Loyalis hadir setiap hari kerja dan tepat waktu
                      </span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x divide-slate-100">
                      {([
                        ['Presensi', presenceDelta.presensi],
                        ['Bonus Presensi', presenceDelta.bonus],
                      ] as const).map(([title, part]) => (
                        <div key={title} className="px-4 py-3">
                          <p className="text-[11px] font-bold text-slate-600 mb-1.5">{title}</p>
                          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[11px]">
                            <dt className="text-slate-500">Ideal</dt>
                            <dd className="text-right font-mono tabular-nums text-slate-700">{fmtRp(part.ideal)}</dd>
                            <dt className="text-slate-500">Realisasi</dt>
                            <dd className="text-right font-mono tabular-nums text-slate-700">{fmtRp(part.actual)}</dd>
                            <dt className="font-bold text-slate-700">Selisih</dt>
                            <dd className="text-right font-mono tabular-nums font-bold text-slate-900">{fmtRp(part.delta)}</dd>
                          </dl>
                        </div>
                      ))}
                      <div className="px-4 py-3">
                        <p className="text-[11px] font-bold text-slate-600">Total Selisih</p>
                        <p className="mt-1.5 text-base font-bold font-mono tabular-nums text-slate-900">
                          {fmtRp(presenceDelta.totalDelta)}
                        </p>
                        <p className="mt-0.5 text-[11px] text-slate-500">
                          Kekurangan {presenceDelta.shortfallMinutes.toLocaleString('id-ID')} menit
                        </p>
                      </div>
                    </div>
                  </section>
                )}

                <div className="flex justify-between items-center px-1">
                  <span className="text-[11px] text-slate-500 font-bold">
                    Menampilkan <strong className="text-indigo-600 font-mono">{filteredDisplayRows?.length || 0}</strong> dari total {displayRows.length} data
                    ({displayRows.filter(r => r.employeeId).length} Terhubung)
                  </span>
                </div>

                <div className="space-y-3.5 pr-1">
                  {filteredDisplayRows && filteredDisplayRows.length === 0 ? (
                    <div className="text-center py-10 bg-slate-50/50 rounded-md border-2 border-dashed border-slate-200 space-y-2">
                      <p className="text-xs font-bold text-slate-500">
                        Tidak ada pegawai pada <strong className="text-indigo-600">Strata {strataFilter}</strong>.
                      </p>
                      <button
                        type="button"
                        onClick={() => changeStrataFilter('all')}
                        className="text-xs text-indigo-600 font-bold hover:underline cursor-pointer"
                      >
                        Tampilkan Semua Strata
                      </button>
                    </div>
                  ) : (
                    filteredDisplayRows?.map((row, idx) => {
                    const isExpanded = expandedRowKey === row.key;
                    return (
                      <Card
                        key={row.key}
                        data-row-key={row.key}
                        className={`border-2 rounded-md shadow-sm transition-all hover:border-indigo-300 ${isExpanded ? 'ring-4 ring-indigo-50 border-indigo-400 bg-indigo-50/40' : 'border-indigo-200/80 bg-indigo-50/20'
                          } ${activeSearchRowKey === row.key ? 'overflow-visible z-30 relative' : 'overflow-hidden'}`}
                      >
                        <div
                          onClick={(event) => {
                            // Opening one card closes another, often above this one.
                            holdScroll(event.currentTarget);
                            setExpandedRowKey(isExpanded ? null : row.key);
                          }}
                          className="p-4 flex flex-wrap lg:flex-nowrap items-center justify-between gap-4 cursor-pointer hover:bg-slate-50/20 transition-colors"
                        >
                          {/* Left: Index & Name */}
                          <div className="flex items-center gap-3 w-full lg:w-[260px] xl:w-[280px] shrink-0 min-w-0">
                            <div className="w-8 h-8 rounded-sm bg-slate-50 border border-slate-100 flex items-center justify-center text-[10px] font-bold text-slate-500 font-mono shrink-0">
                              {idx + 1}
                            </div>
                            <div className="space-y-1 min-w-0 flex-1">
                              <div className="flex items-center gap-2 flex-wrap">
                                <h4 className="font-bold text-slate-800 text-xs tracking-wide truncate max-w-full" title={row.excelName}>{row.excelName}</h4>
                                {!row.isMatched && row.excelName !== '-' && (
                                  <span className="inline-flex items-center gap-1 text-[9px] font-bold text-rose-600 bg-rose-50 border border-rose-200/80 px-2 py-0.5 rounded-sm shrink-0">
                                    <AlertCircle className="w-3 h-3 text-rose-500 shrink-0" />
                                    Belum Terhubung
                                  </span>
                                )}
                              </div>
                              <div className="flex items-center gap-1.5 min-w-0" onClick={(e) => e.stopPropagation()}>
                                {uploadedData &&
                                row.excelName !== '-' &&
                                (!usesSharedImport || !row.isMatched) ? (
                                  activeSearchRowKey === row.key ? (
                                    <div className="relative w-full max-w-[240px] z-20">
                                      <Input
                                        type="text"
                                        placeholder="Cari nama pegawai..."
                                        value={searchQuery}
                                        onChange={(e) => setSearchQuery(e.target.value)}
                                        autoFocus
                                        onBlur={() => {
                                          setTimeout(() => {
                                            setActiveSearchRowKey(null);
                                          }, 200);
                                        }}
                                        className="h-7 rounded-sm border-indigo-300 font-semibold text-slate-800 text-[10px] w-full bg-white pr-7"
                                      />
                                      <div className="absolute left-0 right-0 top-8 max-h-48 overflow-y-auto bg-white border border-slate-200 rounded-md shadow-xl z-50 divide-y divide-slate-50">
                                        <div className="p-2 bg-indigo-50/50 border-b border-indigo-100 text-[9px] font-semibold text-indigo-900">
                                          Hubungkan <strong className="font-bold">{row.excelName}</strong> ke:
                                        </div>
                                        {(() => {
                                          const search = searchQuery.toLowerCase();
                                          const filtered = loyalisEmployees.filter(emp =>
                                            emp.name.toLowerCase().includes(search)
                                          );
                                          return (
                                            <>
                                              <button
                                                type="button"
                                                onClick={(e) => {
                                                  holdRow(e.currentTarget);
                                                  handleLinkEmployee(row.excelName, "");
                                                  setActiveSearchRowKey(null);
                                                }}
                                                className="w-full text-left px-2.5 py-1.5 hover:bg-slate-50 text-[9px] font-bold text-rose-500 block"
                                              >
                                                -- Putuskan Hubungan --
                                              </button>
                                              {filtered.length === 0 ? (
                                                <div className="p-2 text-[9px] text-slate-400">Pegawai tidak ditemukan</div>
                                              ) : (
                                                filtered.map(emp => (
                                                  <button
                                                    key={emp.id}
                                                    type="button"
                                                    onClick={(e) => {
                                                      holdRow(e.currentTarget);
                                                      handleLinkEmployee(row.excelName, emp.id);
                                                      setActiveSearchRowKey(null);
                                                    }}
                                                    className="w-full text-left px-2.5 py-1.5 hover:bg-slate-50 text-[9px] font-semibold text-slate-700 block truncate"
                                                  >
                                                    {emp.name}
                                                  </button>
                                                ))
                                              )}
                                            </>
                                          );
                                        })()}
                                      </div>
                                    </div>
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setActiveSearchRowKey(row.key);
                                        setSearchQuery(row.employeeName || "");
                                      }}
                                      className={`text-left px-2 py-1 rounded-sm border transition-all text-[9px] font-bold flex items-center gap-1 cursor-pointer ${row.isMatched
                                          ? 'bg-indigo-50/40 text-indigo-700 border-indigo-100/50 hover:bg-indigo-50 hover:border-indigo-200'
                                          : 'bg-rose-50 border-rose-200/80 text-rose-700 hover:bg-rose-100/60'
                                        }`}
                                    >
                                      <span className="truncate max-w-[170px]">
                                        {row.isMatched ? row.employeeName : "Hubungkan Pegawai Manual..."}
                                      </span>
                                      <Edit className="w-2.5 h-2.5 opacity-60 shrink-0" />
                                    </button>
                                  )
                                ) : row.isMatched ? (
                                  <div className="flex items-center gap-1 min-w-0 truncate">
                                    <span className="font-bold text-indigo-600 text-[10px] truncate">{row.employeeName}</span>
                                    <span className="text-[9px] text-slate-400 font-mono shrink-0">(ID: {row.employeeId})</span>
                                    {usesSharedImport && row.nipy && (
                                      <span className="text-[9px] text-emerald-600 font-mono shrink-0">
                                        NIPY {row.nipy}
                                      </span>
                                    )}
                                  </div>
                                ) : (
                                  <span className="inline-flex items-center gap-0.5 text-rose-500 bg-rose-50 border border-rose-100 text-[9px] font-bold px-1.5 py-0.5 rounded-sm shrink-0">
                                    <AlertCircle className="w-2.5 h-2.5" />
                                    {usesSharedImport
                                      ? `NIPY ${row.nipy || 'kosong'} tidak cocok`
                                      : 'Tidak cocok'}
                                  </span>
                                )}
                              </div>

                              {/* Explanation info box for why data hasn't connected */}
                              {!row.isMatched && row.excelName !== '-' && (() => {
                                const reasonInfo = getUnmatchedReason(row.excelName, row.nipy, loyalisEmployees, usesSharedImport);
                                return (
                                  <div className="mt-1.5 text-[10px] bg-rose-50/70 border border-rose-150/80 rounded-md p-2 space-y-1 text-slate-700 max-w-sm">
                                    <div className="flex items-center gap-1.5 font-bold text-rose-700 text-[10px]">
                                      <Info className="w-3.5 h-3.5 text-rose-500 shrink-0" />
                                      <span>Alasan: {reasonInfo.reason}</span>
                                    </div>
                                    <p className="text-[10px] text-slate-600 leading-normal">
                                      {reasonInfo.detail}
                                    </p>
                                    {reasonInfo.suggestedEmp && uploadedData && (
                                      <div className="flex items-center gap-1.5 pt-0.5">
                                        <span className="text-[9px] font-semibold text-slate-500">Saran:</span>
                                        <button
                                          type="button"
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            holdRow(e.currentTarget);
                                            handleLinkEmployee(row.excelName, reasonInfo.suggestedEmp.id);
                                          }}
                                          className="inline-flex items-center gap-1 text-[9px] font-bold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 px-2 py-0.5 rounded-sm transition-all cursor-pointer shadow-xs active:scale-95"
                                        >
                                          <CheckCircle2 className="w-3 h-3 text-indigo-600" />
                                          Hubungkan ke "{reasonInfo.suggestedEmp.name}"
                                        </button>
                                      </div>
                                    )}
                                  </div>
                                );
                              })()}
                            </div>
                          </div>

                          {/* Middle: Metrics Grid (Fixed X Positions) */}
                          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-x-2 gap-y-2 flex-1 items-center justify-items-center min-w-0">
                            {/* Hari Aktif */}
                            <div className="flex flex-col text-center w-full">
                              <span className="text-[9px] font-bold text-slate-400 uppercase tracking-wider">Hari Aktif</span>
                              <span className="text-xs font-bold text-slate-700 mt-0.5 font-mono">{row.activeDaysCount} hari</span>
                            </div>

                            {/* Punch Tidak Lengkap */}
                            <div className="flex flex-col text-center w-full">
                              <span className="text-[9px] font-bold text-slate-400 uppercase tracking-wider">Hari Tidak Lengkap</span>
                              <div className="mt-0.5 font-mono flex justify-center">
                                {row.incompleteDaysCount > 0 ? (
                                  <span className="inline-flex items-center gap-1 text-[9px] text-amber-600 bg-amber-50 border border-amber-100 px-2 py-0.5 rounded-sm font-bold">
                                    <AlertCircle className="w-3 h-3 shrink-0" />
                                    {row.incompleteDaysCount} hari
                                  </span>
                                ) : (
                                  <span className="text-xs text-slate-400 font-semibold">-</span>
                                )}
                              </div>
                            </div>

                            {/* Total Menit Kerja */}
                            <div className="flex flex-col text-center w-full" onClick={(e) => e.stopPropagation()}>
                              <span className="text-[9px] font-bold text-slate-400 uppercase tracking-wider">Total Menit Kerja</span>
                              <div className="mt-0.5 flex justify-center">
                                {uploadedData && row.excelName !== '-' ? (
                                  <div className="flex items-center justify-center gap-1">
                                    <Input
                                      type="number"
                                      min={0}
                                      value={row.minutes}
                                      onChange={(e) => handleUpdateMinutes(row.excelName, Math.max(0, parseInt(e.target.value, 10) || 0))}
                                      className="w-16 text-center font-bold font-mono h-7 rounded-sm border-slate-200 text-[10px] p-1 bg-white"
                                    />
                                    <span className="text-slate-400 text-[9px]">min</span>
                                  </div>
                                ) : (
                                  <span className="text-xs font-bold text-slate-700 font-mono">{row.minutes} menit</span>
                                )}
                              </div>
                            </div>

                            {/* Kekurangan */}
                            <div className="flex flex-col text-center w-full">
                              <span className="text-[9px] font-bold text-slate-400 uppercase tracking-wider">Kekurangan (Menit)</span>
                              <span className="text-xs font-bold text-slate-700 mt-0.5 font-mono">
                                {row.isMatched ? `${row.absenceMinutes} menit` : '-'}
                              </span>
                            </div>

                            {/* Total Upah Presensi */}
                            <div className="flex flex-col text-center w-full">
                              <span className="text-[9px] font-bold text-slate-400 uppercase tracking-wider">Total Upah Presensi</span>
                              <span className="text-xs font-bold text-indigo-700 mt-0.5 font-mono">
                                {row.isMatched
                                  ? fmtRp(loyalisNetPresence({
                                    workingDays: activeWorkingDays,
                                    expectedHours,
                                    absenceMinutes: row.absenceMinutes || 0,
                                    bonusDeduction: row.deduction || 0,
                                  }).presensiEarning)
                                  : '-'}
                              </span>
                            </div>

                            {/* Bonus Presensi */}
                            <div className="flex flex-col text-center w-full">
                              <span className="text-[9px] font-bold text-slate-400 uppercase tracking-wider">Bonus Presensi</span>
                              <span className="text-xs font-bold text-emerald-700 mt-0.5 font-mono">
                                {row.isMatched ? fmtRp(row.netBonus || 0) : '-'}
                              </span>
                            </div>

                            {/* Strata Bonus */}
                            <div className="flex flex-col text-center w-full">
                              <span className="text-[9px] font-bold text-slate-400 uppercase tracking-wider">Strata Bonus</span>
                              <div className="mt-0.5 flex justify-center">
                                {row.isMatched ? (
                                  <span className="inline-flex items-center text-[9px] font-bold px-2.5 py-0.5 rounded-sm bg-purple-50 text-purple-700 border border-purple-200">
                                    Strata {row.stratum || 5}
                                  </span>
                                ) : (
                                  <span className="text-xs text-slate-400 font-semibold">-</span>
                                )}
                              </div>
                            </div>
                          </div>

                          {/* Right: Expand Icon */}
                          <div className="flex items-center justify-end shrink-0 pl-1">
                            {isExpanded ? (
                              <ChevronUp className="w-4 h-4 text-slate-400 hover:text-slate-600" />
                            ) : (
                              <ChevronDown className="w-4 h-4 text-slate-400 hover:text-slate-600" />
                            )}
                          </div>
                        </div>

                        {/* Expanded Daily Logs */}
                        {isExpanded && (
                          <div className="border-t border-slate-100 p-4 bg-slate-50/20 space-y-4">
                            {row.corrections && row.corrections.length > 0 && (
                              <div className="space-y-3 p-4 bg-indigo-50/30 border border-indigo-150/60 rounded-md">
                                <h5 className="text-[11px] font-bold text-indigo-750 uppercase tracking-wider flex items-center gap-1.5">
                                  <Clock className="w-3.5 h-3.5 text-indigo-500 shrink-0 animate-pulse" />
                                  Pengajuan Koreksi Presensi Pegawai ({row.corrections.filter((c: any) => !pendingResolutionUpdates[c.id] && c.status === 'pending').length} Tertunda)
                                </h5>
                                <div className="space-y-2">
                                  {row.corrections.map((c: any) => {
                                    const resolution = pendingResolutionUpdates[c.id];
                                    const isApproved = resolution?.status === 'approved' || c.status === 'approved';
                                    const isRejected = resolution?.status === 'rejected' || c.status === 'rejected';
                                    const currentStatus = resolution ? resolution.status : c.status;

                                    return (
                                      <div key={c.id} className="bg-white border border-slate-100 rounded-md p-3.5 text-xs flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
                                        <div className="space-y-1 text-left">
                                          <div className="flex items-center gap-2 flex-wrap">
                                            <span className="font-extrabold text-slate-700">
                                              {new Date(c.date).toLocaleDateString('id-ID', { year: 'numeric', month: 'long', day: 'numeric' })}
                                            </span>
                                            <span className={`inline-flex px-2 py-0.5 rounded-sm text-[9px] font-bold uppercase ${currentStatus === 'approved' ? 'bg-emerald-50 text-emerald-700 border border-emerald-100' :
                                                currentStatus === 'rejected' ? 'bg-rose-50 text-rose-700 border border-rose-100' :
                                                  'bg-amber-50 text-amber-700 border border-amber-100'
                                              }`}>
                                              {currentStatus === 'approved' ? 'Disetujui' : currentStatus === 'rejected' ? 'Ditolak' : 'Tertunda'} {resolution && '(Belum Disimpan)'}
                                            </span>
                                            <span className="text-[10px] font-bold text-indigo-750 bg-indigo-50 border border-indigo-100 px-2.5 py-0.5 rounded-sm">
                                              {correctionTypeLabel(c.type)}
                                            </span>
                                          </div>
                                          <div className="text-[11px] text-slate-650 font-semibold space-y-0.5 mt-1">
                                            {isFullDayCorrectionType(c.type) ? (
                                              <div>
                                                {c.type === 'dinas_luar' ? 'Dinas Luar' : 'Izin Resmi'}:{' '}
                                                <span
                                                  className={`font-mono font-bold px-1.5 py-0.5 rounded-sm ${
                                                    c.type === 'dinas_luar'
                                                      ? 'text-sky-700 bg-sky-50/70'
                                                      : 'text-emerald-600 bg-emerald-50/50'
                                                  }`}
                                                >
                                                  {correctionTimeLabel(c)}
                                                </span>
                                              </div>
                                            ) : c.type === 'cuti_tahunan' || c.type === 'ganti_libur' ? (
                                              <div>
                                                {correctionTypeLabel(c.type)}:{' '}
                                                <span className="font-mono font-bold text-indigo-600 bg-indigo-50/50 px-1.5 py-0.5 rounded-sm">
                                                  {correctionTimeLabel(c)}
                                                </span>
                                              </div>
                                            ) : (
                                              <>
                                                {c.type !== 'tap_out' && <div>Koreksi Masuk: <span className="font-mono font-bold text-indigo-600 bg-indigo-50/50 px-1.5 py-0.5 rounded-sm">{c.checkInTime || '--:--'}</span></div>}
                                                {c.type !== 'tap_in' && <div>Koreksi Pulang: <span className="font-mono font-bold text-indigo-600 bg-indigo-50/50 px-1.5 py-0.5 rounded-sm">{c.checkOutTime || '--:--'}</span></div>}
                                              </>
                                            )}
                                            <div className="italic text-slate-500 mt-1 font-medium">"Alasan: {c.reason}"</div>
                                            {c.proofUrl && (
                                              <div className="mt-1">
                                                <a href={c.proofUrl} target="_blank" rel="noreferrer" className="text-indigo-500 hover:underline font-bold inline-flex items-center gap-1 cursor-pointer">
                                                  <FileText className="w-3.5 h-3.5" /> Lihat Bukti Lampiran
                                                </a>
                                              </div>
                                            )}
                                            {isRejected && (c.rejectionReason || resolution?.rejectionReason) && (
                                              <div className="text-rose-600 font-bold mt-1">Alasan Penolakan: {resolution?.rejectionReason || c.rejectionReason}</div>
                                            )}
                                          </div>
                                        </div>

                                        {/* Actions */}
                                        {currentStatus === 'pending' && (
                                          <div className="flex flex-col sm:flex-row items-end sm:items-center gap-2 shrink-0">
                                            {!uploadedData ? (
                                              <span className="text-[10px] text-slate-400 font-semibold italic">Aktifkan edit untuk memproses</span>
                                            ) : activeDeclineId === c.id ? (
                                              <div className="flex items-center gap-2">
                                                <Input
                                                  placeholder="Alasan penolakan..."
                                                  value={declineReasonInput[c.id] || ''}
                                                  onChange={(e) => setDeclineReasonInput(prev => ({ ...prev, [c.id]: e.target.value }))}
                                                  className="h-8 text-xs rounded-sm w-48 bg-white border-slate-200"
                                                />
                                                <Button
                                                  size="sm"
                                                  onClick={() => {
                                                    const reason = declineReasonInput[c.id] || '';
                                                    if (!reason.trim()) {
                                                      alert('Alasan penolakan wajib diisi!');
                                                      return;
                                                    }
                                                    handleDeclineCorrection(c.id, reason);
                                                    setActiveDeclineId(null);
                                                  }}
                                                  className="bg-rose-600 hover:bg-rose-700 text-white font-bold h-8 rounded-sm text-xs"
                                                >
                                                  Kirim
                                                </Button>
                                                <Button
                                                  size="sm"
                                                  variant="ghost"
                                                  onClick={() => setActiveDeclineId(null)}
                                                  className="h-8 rounded-sm text-xs text-slate-500"
                                                >
                                                  Batal
                                                </Button>
                                              </div>
                                            ) : (
                                              <>
                                                <Button
                                                  size="sm"
                                                  variant="outline"
                                                  onClick={() => setActiveDeclineId(c.id)}
                                                  className="text-rose-600 border-rose-200 hover:bg-rose-50 rounded-sm text-xs font-extrabold h-8 px-3"
                                                >
                                                  Tolak
                                                </Button>
                                                {c.type !== 'cuti_tahunan' && c.type !== 'ganti_libur' ? (
                                                  <Button
                                                    size="sm"
                                                    onClick={() => handleAcceptCorrection(row.employeeId, c)}
                                                    className="bg-indigo-600 hover:bg-indigo-700 text-white font-extrabold rounded-sm text-xs h-8 px-4"
                                                  >
                                                    Setujui & Terapkan
                                                  </Button>
                                                ) : (
                                                  <span className="text-[10px] font-semibold text-amber-700 bg-amber-50 border border-amber-200 rounded-sm px-2.5 py-1">
                                                    Proses lewat Ubah Jenis di kartu atas
                                                  </span>
                                                )}
                                              </>
                                            )}
                                          </div>
                                        )}
                                      </div>
                                    );
                                  })}
                                </div>
                              </div>
                            )}

                            <div className="bg-white border border-slate-100 rounded-md p-4 shadow-sm space-y-3">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <h4 className="text-xs font-bold text-slate-700 uppercase tracking-wider flex items-center gap-1.5">
                                  <Clock className="w-4 h-4 text-slate-400" />
                                  Logs Presensi Harian: {row.employeeName || row.excelName}
                                  {(row.offDayScannedCount || 0) > 0 && (
                                    <span
                                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-sm text-[9px] font-bold normal-case bg-rose-50 text-rose-700 border border-rose-100 cursor-help"
                                      title={`Scan pada ${row.offDayScannedCount} hari libur (Jumat / Tanggal Merah) senilai ${row.offDayExcludedMinutes || 0} menit tidak dihitung ke total menit kerja maupun upah presensi.`}
                                    >
                                      <AlertCircle className="w-3 h-3" />
                                      {row.offDayScannedCount} scan hari libur diabaikan
                                    </span>
                                  )}
                                </h4>
                                {!!uploadedData &&
                                  row.excelName !== '-' &&
                                  row.dailyLogs &&
                                  row.dailyLogs.length > 0 && (
                                    <div className="flex items-center gap-2">
                                      <Button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          openBulkFill(row.excelName, row.employeeName || row.excelName);
                                        }}
                                        className="h-8 rounded-sm bg-indigo-50 px-3 text-[11px] font-bold text-indigo-700 hover:bg-indigo-100 flex items-center gap-1.5 shadow-none"
                                      >
                                        <Wand2 className="w-3.5 h-3.5" />
                                        Isi Massal Scan Sebulan
                                      </Button>
                                      {!!bulkFillSnapshots[row.excelName] && (
                                        <Button
                                          type="button"
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            handleUndoBulkFill(row.excelName, row.employeeName || row.excelName);
                                          }}
                                          className="h-8 rounded-sm bg-rose-50 px-3 text-[11px] font-bold text-rose-700 hover:bg-rose-100 flex items-center gap-1.5 shadow-none"
                                        >
                                          <Undo2 className="w-3.5 h-3.5" />
                                          Undo Isi Massal
                                        </Button>
                                      )}
                                    </div>
                                  )}
                              </div>
                              {row.dailyLogs && row.dailyLogs.length > 0 ? (
                                <div className="border border-slate-100 rounded-md">
                                  <table className="w-full text-left border-collapse text-[11px]">
                                    <thead className="bg-slate-50 sticky top-0 shadow-[0_1px_0_0_rgba(241,245,249,1)]">
                                      <tr className="border-b border-slate-100">
                                        <th className="px-3 py-2 font-bold text-slate-500 w-12 text-center">NO</th>
                                        <th className="px-3 py-2 font-bold text-slate-500">TANGGAL</th>
                                        <th className="px-3 py-2 font-bold text-slate-500 w-44">STATUS</th>
                                        <th className="px-3 py-2 font-bold text-slate-500 w-40 text-center">SCAN MASUK</th>
                                        <th className="px-3 py-2 font-bold text-slate-500 w-40 text-center">SCAN PULANG</th>
                                        <th className="px-3 py-2 font-bold text-slate-500 w-32 text-center">DURASI</th>
                                        <th className="px-3 py-2 font-bold text-slate-500 w-36 text-center">PENDAPATAN</th>
                                      </tr>
                                    </thead>
                                    <tbody>
                                      {row.dailyLogs.map((log: any, logIdx: number) => {
                                        const isEditable =
                                          !!uploadedData &&
                                          row.excelName !== '-' &&
                                          !log.automaticAnnualPaidLeave &&
                                          !usesSharedImport;
                                        // Scan masuk/pulang are editable on every
                                        // row regardless of period — status
                                        // (Jam kerja) stays limited to the legacy
                                        // flow above, since a shared-import row's
                                        // status comes from the source file.
                                        const scanEditable =
                                          !!uploadedData && row.excelName !== '-' && !log.automaticAnnualPaidLeave;
                                        // Jumat / Tanggal Merah: the employee was
                                        // not expected in, so the row is tinted and
                                        // its minutes are excluded from every total.
                                        const isOffDayRow = isOffDayTanggal(log.Tanggal);
                                        const offDayIso = ddmmyyyyToIso(log.Tanggal);
                                        const offDayLabel = isOffDayRow
                                          ? (isFridayDate(offDayIso) ? 'JUMAT' : 'TANGGAL MERAH')
                                          : '';
                                        return (
                                          <tr
                                            key={logIdx}
                                            className={`border-b ${
                                              isOffDayRow
                                                ? 'border-rose-100/70 bg-rose-50/60 hover:bg-rose-50'
                                                : 'border-slate-50 hover:bg-slate-50/40'
                                            }`}
                                          >
                                            <td className={`px-3 py-2 text-center font-mono ${isOffDayRow ? 'text-rose-300' : 'text-slate-400'}`}>{logIdx + 1}</td>
                                            <td className={`px-3 py-2 font-bold font-mono ${isOffDayRow ? 'text-rose-700' : 'text-slate-600'}`}>
                                              <div className="flex items-center gap-1.5">
                                                <span>{log.Tanggal}</span>
                                                {isOffDayRow && (
                                                  <span
                                                    className="inline-flex px-1.5 py-0.5 rounded-sm text-[8px] font-extrabold uppercase bg-rose-100 text-rose-700 border border-rose-200 select-none shrink-0 cursor-help"
                                                    title="Hari libur (Jumat / Tanggal Merah). Pegawai tidak seharusnya masuk, sehingga menit kerja dan upah presensi hari ini tidak dihitung."
                                                  >
                                                    {offDayLabel}
                                                  </span>
                                                )}
                                              </div>
                                            </td>
                                            <td className="px-3 py-2">
                                              {isEditable ? (
                                                <Select
                                                  value={log['Jam kerja'] || 'MASUK'}
                                                  onValueChange={(val) => handleUpdateDailyLog(row.excelName, log.Tanggal, 'Jam kerja', val)}
                                                >
                                                  <SelectTrigger className="h-8 text-[11px] rounded-sm border-slate-200 bg-white">
                                                    <SelectValue>
                                                      {log['Jam kerja'] || 'MASUK'}
                                                    </SelectValue>
                                                  </SelectTrigger>
                                                  <SelectContent className="bg-white rounded-md border border-slate-100 shadow-lg">
                                                    <SelectItem value="MASUK">MASUK</SelectItem>
                                                    <SelectItem value="DINAS LUAR">DINAS LUAR</SelectItem>
                                                    <SelectItem value="Tidak Hadir">Tidak Hadir</SelectItem>
                                                    <SelectItem value="Libur Rutin">Libur Rutin</SelectItem>
                                                  </SelectContent>
                                                </Select>
                                              ) : (
                                                <span
                                                  title={
                                                    log.automaticAnnualPaidLeave
                                                      ? 'Menggunakan 1 hari saldo cuti, dibayar penuh dengan presensi 07:30–14:00.'
                                                      : log['Jam kerja'] === 'DINAS LUAR'
                                                        ? 'Surat Tugas / Dinas Luar, dihitung sebagai kehadiran penuh (07:30–14:00).'
                                                        : undefined
                                                  }
                                                  className={`inline-flex px-2 py-0.5 rounded-sm text-[10px] font-bold ${log['Jam kerja'] === 'MASUK' ? 'bg-emerald-50 text-emerald-600 border border-emerald-100' :
                                                      log['Jam kerja'] === 'DINAS LUAR' ? 'bg-sky-50 text-sky-700 border border-sky-100' :
                                                      log['Jam kerja'] === 'Tidak Hadir' ? 'bg-rose-50 text-rose-600 border border-rose-100' :
                                                        'bg-slate-50 text-slate-600 border border-slate-100'
                                                    }`}
                                                >
                                                  {log['Jam kerja']}
                                                  {log.automaticAnnualPaidLeave ? ' · Otomatis' : ''}
                                                </span>
                                              )}
                                            </td>
                                            <td className="px-3 py-2 text-center">
                                              {scanEditable && log['Jam kerja'] !== 'Tidak Hadir' ? (
                                                <div className="flex items-center gap-1.5 justify-center">
                                                  <Input
                                                    type="time"
                                                    step="1"
                                                    value={log['Scan masuk'] || ''}
                                                    onChange={(e) => handleUpdateDailyLog(row.excelName, log.Tanggal, 'Scan masuk', e.target.value)}
                                                    className={`h-8 rounded-sm text-center font-mono text-[11px] w-32 bg-white ${
                                                      log.scanMasukAuto ? 'border-amber-300 ring-2 ring-amber-100/50 text-amber-750 font-bold bg-amber-50/10' : 'border-slate-200'
                                                    }`}
                                                  />
                                                  {log.scanMasukAuto && (
                                                    <span className="inline-flex px-1.5 py-0.5 rounded-sm text-[8px] font-extrabold uppercase bg-amber-50 text-amber-700 border border-amber-200 select-none shrink-0 cursor-help" title="Diisi otomatis (150 menit sebelum scan pulang)">
                                                      Auto
                                                    </span>
                                                  )}
                                                </div>
                                              ) : (
                                                <div className="flex items-center gap-1 justify-center">
                                                  <span className={`font-mono ${log.scanMasukAuto ? 'text-amber-700 font-extrabold bg-amber-50/40 px-1.5 py-0.5 rounded-sm border border-amber-100' : 'text-slate-600'}`}>
                                                    {log['Scan masuk'] || '-'}
                                                  </span>
                                                  {log.scanMasukAuto && (
                                                    <span className="inline-flex px-1.5 py-0.5 rounded-sm text-[8px] font-extrabold uppercase bg-amber-50 text-amber-700 border border-amber-200 select-none shrink-0 cursor-help" title="Diisi otomatis (150 menit sebelum scan pulang)">
                                                      Auto
                                                    </span>
                                                  )}
                                                </div>
                                              )}
                                            </td>
                                            <td className="px-3 py-2 text-center">
                                              {scanEditable && log['Jam kerja'] !== 'Tidak Hadir' ? (
                                                <div className="flex items-center gap-1.5 justify-center">
                                                  <Input
                                                    type="time"
                                                    step="1"
                                                    value={log['Scan pulang'] || ''}
                                                    onChange={(e) => handleUpdateDailyLog(row.excelName, log.Tanggal, 'Scan pulang', e.target.value)}
                                                    className={`h-8 rounded-sm text-center font-mono text-[11px] w-32 bg-white ${
                                                      log.scanPulangAuto ? 'border-amber-300 ring-2 ring-amber-100/50 text-amber-750 font-bold bg-amber-50/10' : 'border-slate-200'
                                                    }`}
                                                  />
                                                  {log.scanPulangAuto && (
                                                    <span className="inline-flex px-1.5 py-0.5 rounded-sm text-[8px] font-extrabold uppercase bg-amber-50 text-amber-700 border border-amber-200 select-none shrink-0 cursor-help" title="Diisi otomatis (150 menit setelah scan masuk)">
                                                      Auto
                                                    </span>
                                                  )}
                                                </div>
                                              ) : (
                                                <div className="flex items-center gap-1 justify-center">
                                                  <span className={`font-mono ${log.scanPulangAuto ? 'text-amber-700 font-extrabold bg-amber-50/40 px-1.5 py-0.5 rounded-sm border border-amber-100' : 'text-slate-600'}`}>
                                                    {log['Scan pulang'] || '-'}
                                                  </span>
                                                  {log.scanPulangAuto && (
                                                    <span className="inline-flex px-1.5 py-0.5 rounded-sm text-[8px] font-extrabold uppercase bg-amber-50 text-amber-700 border border-amber-200 select-none shrink-0 cursor-help" title="Diisi otomatis (150 menit setelah scan masuk)">
                                                      Auto
                                                    </span>
                                                  )}
                                                </div>
                                              )}
                                            </td>
                                            <td className={`px-3 py-2 text-center font-mono font-bold ${isOffDayRow ? 'text-rose-400' : 'text-slate-600'}`}>
                                              {isOffDayRow
                                                ? 'Tidak dihitung'
                                                : log['Jam kerja'] !== 'Tidak Hadir' && log.duration !== undefined
                                                  ? `${log.duration} menit`
                                                  : '-'}
                                            </td>
                                            <td className={`px-3 py-2 text-center font-mono font-bold ${isOffDayRow ? 'text-rose-400' : 'text-indigo-600'}`}>
                                              {isOffDayRow
                                                ? fmtRp(0)
                                                : log['Jam kerja'] !== 'Tidak Hadir' && log.duration !== undefined
                                                  ? fmtRp(log.duration * 27.5)
                                                  : '-'}
                                            </td>
                                          </tr>
                                        );
                                      })}
                                    </tbody>
                                  </table>
                                </div>
                              ) : (
                                <p className="text-xs text-slate-400 text-center py-4 bg-slate-50/50 rounded-md">Tidak ada log kehadiran harian untuk pegawai ini.</p>
                              )}
                            </div>
                          </div>
                        )}
                      </Card>
                    );
                  }))}
                </div>

                {/* Actions Footer */}
                {uploadedData && (
                  <div className="flex justify-end gap-3 pt-4 border-t border-slate-50">
                    <Button
                      type="button"
                      variant="outline"
                      disabled={autosaveState === 'saving'}
                      onClick={() => {
                        clearAutosaveTimer();
                        autosaveQueuedRef.current = false;
                        setAutosaveState('idle');
                        setUploadedData(null);
                        setBulkFillSnapshots({});
                        // An explicitly discarded session must not come back
                        // on the next visit.
                        clearPresenceDraft();
                      }}
                      className="rounded-sm border-slate-200 text-slate-600 text-xs font-bold"
                    >
                      Batal
                    </Button>
                    <Button
                      type="button"
                      onClick={handleSavePresence}
                      disabled={savingPresence || autosaveState === 'saving' || uploadedData.filter(r => r.employeeId).length === 0}
                      className="bg-indigo-600 hover:bg-indigo-700 text-white font-bold rounded-sm px-6 text-xs flex items-center gap-2 shadow-md active:scale-95 transition-all cursor-pointer"
                    >
                      {savingPresence ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
                      Simpan Data Presensi
                    </Button>
                  </div>
                )}
              </div>
            )}
          </Card>
        </div>
      )
      )}

      <Dialog
        open={Boolean(bulkFillTarget)}
        onOpenChange={(open) => !open && setBulkFillTarget(null)}
      >
        <DialogContent className="rounded-md max-w-md">
          <DialogHeader>
            <DialogTitle>Isi Massal Scan Sebulan</DialogTitle>
            <DialogDescription>
              Nilai yang diisi akan diterapkan pada tanggal yang datanya
              kosong atau tidak lengkap untuk pegawai ini. Tanggal yang sudah
              memiliki scan masuk dan scan pulang tidak akan diubah. Perubahan
              hanya berlaku pada data yang sedang diedit — klik Simpan Data
              Presensi untuk menerapkannya secara permanen.
            </DialogDescription>
          </DialogHeader>
          {bulkFillTarget && (
            <div className="space-y-4">
              <div className="rounded-md border border-slate-200 bg-slate-50 p-3">
                <p className="text-xs font-bold text-slate-900">
                  {bulkFillTarget.employeeName}
                </p>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-2">
                  <Label htmlFor="bulk-scan-masuk" className="text-xs font-bold text-slate-500 uppercase tracking-wider">
                    Scan Masuk
                  </Label>
                  <Input
                    id="bulk-scan-masuk"
                    type="time"
                    step="1"
                    value={bulkScanMasuk}
                    onChange={(e) => setBulkScanMasuk(e.target.value)}
                    className="rounded-sm border-slate-200 font-mono text-xs h-10"
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="bulk-scan-pulang" className="text-xs font-bold text-slate-500 uppercase tracking-wider">
                    Scan Pulang
                  </Label>
                  <Input
                    id="bulk-scan-pulang"
                    type="time"
                    step="1"
                    value={bulkScanPulang}
                    onChange={(e) => setBulkScanPulang(e.target.value)}
                    className="rounded-sm border-slate-200 font-mono text-xs h-10"
                  />
                </div>
              </div>
              <p className="text-[11px] text-slate-500">
                Kosongkan salah satu kolom untuk hanya mengganti sisi yang
                diisi — sisi yang kosong pada tiap tanggal tidak akan diubah.
              </p>
              <div className="rounded-md border border-sky-200 bg-sky-50 p-3">
                <p className="text-[11px] font-semibold text-sky-800">
                  Tanggal yang sudah memiliki scan masuk &amp; scan pulang akan
                  dilewati — fitur ini hanya mengisi tanggal yang datanya
                  kosong atau tidak lengkap, tidak menimpa data presensi yang
                  sudah tercatat.
                </p>
              </div>
              <label className="flex items-start gap-2.5 rounded-md border border-amber-200 bg-amber-50 p-3 cursor-pointer">
                <input
                  type="checkbox"
                  checked={bulkIncludeAbsent}
                  onChange={(e) => setBulkIncludeAbsent(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-amber-300"
                />
                <span className="text-[11px] font-semibold text-amber-800">
                  Sertakan tanggal berstatus &quot;Tidak Hadir&quot; — nilai
                  scan akan diisi dan statusnya diubah menjadi MASUK, sehingga
                  hari tersebut ikut dihitung sebagai hadir.
                </span>
              </label>
            </div>
          )}
          <DialogFooter className="rounded-b-md">
            <Button
              type="button"
              variant="outline"
              className="rounded-sm border-slate-200 text-slate-600 text-xs font-bold"
              onClick={() => setBulkFillTarget(null)}
            >
              Batal
            </Button>
            <Button
              type="button"
              onClick={applyBulkFill}
              disabled={!bulkScanMasuk && !bulkScanPulang}
              className="bg-indigo-600 hover:bg-indigo-700 text-white font-bold rounded-sm px-5 text-xs flex items-center gap-2 shadow-md active:scale-95 transition-all cursor-pointer"
            >
              <Wand2 className="w-4 h-4" />
              Terapkan ke Semua Tanggal
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
