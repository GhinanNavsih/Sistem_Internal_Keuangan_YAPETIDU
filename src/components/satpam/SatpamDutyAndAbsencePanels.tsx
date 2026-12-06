"use client";

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  CalendarDays,
  ClipboardList,
  Clock3,
  FileClock,
  Loader2,
  Pencil,
  Printer,
  RefreshCw,
  Save,
  Send,
  ShieldCheck,
  Upload,
  X,
} from 'lucide-react';
import { uploadProofFile } from '@/lib/uploads';
import {
  SATPAM_POSTS,
  type SatpamPostId,
  type SatpamShiftName,
} from '@/lib/payroll/domain';
import {
  findFirstUpcomingSwapDate,
  SATPAM_ROTATION_SLOTS,
  type SatpamRotationSlot,
  type SatpamRotationSlotAssignment,
} from '@/lib/payroll/satpamDutyPlan';
import {
  defaultSatpamScanTimes,
  isValidSatpamAttendanceScanRange,
  satpamAttendanceReportType,
  type SatpamAttendanceReportType,
} from '@/lib/payroll/satpamAttendance';
import { pekaryaPayrollPeriodForDate } from '@/lib/payroll/pekaryaSpj';
import {
  LeaveDateRangeEndField,
  LeaveRangeDisclosure,
} from '@/components/employee/LeaveDateRangeEndField';
import {
  describeLeaveRangeOutcome,
  expandLeaveDateRange,
  leaveRangeErrorMessage,
  submitLeaveRange,
} from '@/lib/leaveDateRange';
import { filterOpenPeriodsFromPrevious } from '@/lib/payroll/leavePeriodWindow';
import {
  SwapLiburConfirmModal,
  type SwapLiburPrompt,
} from '@/components/satpam/SwapLiburConfirmModal';
import {
  authenticatedJson,
  createFinancialRequestId,
} from '@/lib/payroll/client';
import { generateSatpamDutyPlanPdf } from '@/utils/generateSatpamDutyPlanPdf';
import { compressProofImage } from '@/lib/photoEvidence';
import {
  readSatpamLeaveDraft,
  saveSatpamLeaveDraft,
  clearSatpamLeaveDraft,
} from '@/lib/payroll/leaveDraft';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

export type EmployeeOption = {
  id: string;
  name: string;
  isActive?: boolean;
};

export type OpenPeriod = {
  period: string;
  startDate: string;
  endDate: string;
  planningOnly?: boolean;
};

export type Team = {
  id: string;
  ketuaShiftId: string;
  memberEmployeeIds: string[];
};

type PlannedAssignment = {
  postId: SatpamPostId;
  employeeId: string;
};

type PlanDay = {
  dutyDate: string;
  shiftName: SatpamShiftName;
  assignments: PlannedAssignment[];
  offDutyEmployeeId: string;
  sourceSeedDate: string;
  sourceSeedIndex: number;
  cycleNumber: number;
  overridden?: boolean;
  started?: boolean;
};

type DutyPlan = {
  id: string;
  period: string;
  teamId: string;
  status: string;
  revision: number;
  schemaVersion?: number;
  rotationVersion?: string;
  fixedPost9EmployeeId?: string;
  rotatingEmployeeIds?: string[];
  firstDayAssignments?: SatpamRotationSlotAssignment[];
  rotationStartMode?: 'manual' | 'continued';
  continuedFromPlanId?: string | null;
  continuedFromRevision?: number | null;
  seedDays?: PlanDay[];
  generatedDays?: PlanDay[];
  lateBackfillDates?: string[];
  autoPublished?: boolean;
};

type DutyPlanResponse = {
  period: string;
  enabled: boolean;
  attendanceStatus: string;
  window: { startsOn: string; endsOn: string };
  continuation?: {
    sourcePlanId: string;
    sourceRevision: number;
    fixedPost9EmployeeId: string;
    firstDayAssignments: SatpamRotationSlotAssignment[];
  } | null;
  plans: Array<DutyPlan | { id: string; teamId: string; status: 'missing' }>;
};

type PendingPlanLiburSwap = SwapLiburPrompt & {
  guardAId: string;
  guardBId: string;
  postXId: SatpamPostId;
};

type AbsenceRequest = {
  id: string;
  dutyDate: string;
  shiftName?: string | null;
  postId?: string | null;
  teamId?: string | null;
  scheduleRelation?: 'scheduled' | 'unassigned' | string;
  reportType?: SatpamAttendanceReportType;
  scanIn?: string | null;
  scanOut?: string | null;
  absenceType?: string;
  reason: string;
  evidenceUrl?: string | null;
  late?: boolean;
  status: 'pending' | 'approved' | 'declined' | 'withdrawn';
  revision: number;
  decisionReason?: string;
  approvedAmount?: number;
  payrollExcludedFromHarian?: boolean;
  payrollExclusionReason?: string | null;
  hasShiftRegistrationConflict?: boolean;
};

type ScheduledDuty = {
  dutyDate: string;
  shiftName: SatpamShiftName;
  postId: string;
};

function formatSatpamPostLabel(postId: string): string {
  const post = SATPAM_POSTS.find((p) => p.id === postId);
  if (!post) return postId;
  const cleanName = post.name.replace(/^Pos\s*/i, '');
  return `${post.id} ${cleanName}`;
}

function LargeSelect(props: {
  id?: string;
  value: string;
  options: Array<{ value: string; label: string }>;
  onValueChange: (value: string) => void;
  disabled?: boolean;
}) {
  const selectedOption = props.options.find(
    (option) => option.value === props.value,
  );
  return (
    <Select
      disabled={props.disabled}
      value={props.value}
      onValueChange={(value) => {
        if (value) props.onValueChange(value);
      }}
    >
      <SelectTrigger
        id={props.id}
        className="h-14 w-full min-w-0 rounded-sm border-slate-300 bg-white px-4 text-left text-base font-bold text-slate-800"
      >
        <SelectValue>{selectedOption?.label || props.value}</SelectValue>
      </SelectTrigger>
      <SelectContent
        align="start"
        className="max-h-[min(60vh,24rem)] rounded-md p-1"
      >
        {props.options.map((option) => (
          <SelectItem
            key={option.value}
            value={option.value}
            className="min-h-12 rounded-sm px-4 pr-11 text-base font-semibold"
          >
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function payrollPeriodLabel(period: string) {
  const [year, month] = period.split('-').map(Number);
  if (!year || !month) return period;
  return new Intl.DateTimeFormat('id-ID', {
    month: 'long',
    year: 'numeric',
    timeZone: 'Asia/Jakarta',
  }).format(new Date(Date.UTC(year, month - 1, 1)));
}

function jakartaToday(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function employeeName(
  employees: readonly EmployeeOption[],
  employeeId: string,
) {
  return employees.find((employee) => employee.id === employeeId)?.name ||
    employeeId ||
    'Belum dipilih';
}

/** What the form says about the request already sent for the selected date. */
function savedRequestNotice(request: AbsenceRequest): { text: string; className: string } {
  switch (request.status) {
    case 'pending':
      return {
        text: 'Pengajuan untuk tanggal ini sedang menunggu keputusan. Tarik dulu di Riwayat Pengajuan bila ingin mengubahnya.',
        className: 'border-amber-200 bg-amber-50 text-amber-900',
      };
    case 'approved':
      return {
        text: 'Pengajuan untuk tanggal ini sudah disetujui dan tidak dapat diubah.',
        className: 'border-emerald-200 bg-emerald-50 text-emerald-900',
      };
    case 'declined':
      return {
        text: `Pengajuan sebelumnya ditolak${request.decisionReason ? `: ${request.decisionReason}` : '.'} Perbaiki lalu kirim ulang.`,
        className: 'border-rose-200 bg-rose-50 text-rose-900',
      };
    default:
      return {
        text: 'Pengajuan sebelumnya ditarik. Ubah bila perlu, lalu kirim ulang.',
        className: 'border-slate-200 bg-slate-50 text-slate-700',
      };
  }
}

function statusLabel(status: string) {
  if (status === 'published') return 'Dipublikasikan';
  if (status === 'pending_backfill_review') return 'Dipublikasikan (Backfill)';
  if (status === 'approved') return 'Disetujui';
  if (status === 'declined') return 'Ditolak';
  if (status === 'withdrawn') return 'Ditarik';
  if (status === 'pending') return 'Menunggu Kepala SatKer';
  return status;
}

/** Whether a saved first-day arrangement still names only members of this team. */
function arrangementFitsTeam(
  team: Team,
  fixedPost9EmployeeId: string,
  assignments: readonly SatpamRotationSlotAssignment[],
): boolean {
  const members = new Set(team.memberEmployeeIds);
  return members.has(fixedPost9EmployeeId) &&
    assignments.every((assignment) => !assignment.employeeId || members.has(assignment.employeeId));
}

function buildManualFirstDayAssignments(
  team: Team,
  fixedPost9EmployeeId: string,
): SatpamRotationSlotAssignment[] {
  const rotatingIds = team.memberEmployeeIds.filter(
    (employeeId) => employeeId !== fixedPost9EmployeeId,
  );
  return SATPAM_ROTATION_SLOTS.map((slot, index) => ({
    slot,
    employeeId: rotatingIds[index] || '',
  }));
}

function rotationSlotLabel(slot: SatpamRotationSlot): string {
  return slot === 'Off-Duty' ? 'Libur' : formatSatpamPostLabel(slot);
}

export function SatpamDutyPlanPanel(props: {
  team: Team | null;
  employees: EmployeeOption[];
  openPeriods: OpenPeriod[];
  /** Drop the Card chrome when a page or dialog already supplies its own. */
  embedded?: boolean;
}) {
  const { team, employees, openPeriods, embedded } = props;
  const [selectedPeriod, setPeriod] = useState('');
  const defaultPeriod = useMemo(() => {
    const activePeriods = openPeriods.filter((p) => !p.planningOnly);
    if (activePeriods.length > 0) {
      return activePeriods[activePeriods.length - 1].period;
    }
    return openPeriods[openPeriods.length - 1]?.period || '';
  }, [openPeriods]);
  const period = selectedPeriod || defaultPeriod;
  const [view, setView] = useState<DutyPlanResponse | null>(null);
  const [fixedPost9EmployeeId, setFixedPost9EmployeeId] = useState('');
  const [rotationStartMode, setRotationStartMode] = useState<
    'manual' | 'continued'
  >('manual');
  const [firstDayAssignments, setFirstDayAssignments] = useState<
    SatpamRotationSlotAssignment[]
  >([]);
  const [previewHash, setPreviewHash] = useState('');
  const [previewDays, setPreviewDays] = useState<PlanDay[]>([]);
  const [previewLateBackfillDates, setPreviewLateBackfillDates] = useState<
    string[]
  >([]);
  const [revising, setRevising] = useState(false);
  const [editingDay, setEditingDay] = useState<PlanDay | null>(null);
  const [pendingLiburSwap, setPendingLiburSwap] =
    useState<PendingPlanLiburSwap | null>(null);
  const [liburSwapError, setLiburSwapError] = useState('');
  const [loading, setLoading] = useState(false);
  const [working, setWorking] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  const rosterIds = useMemo(
    () =>
      team
        ? [team.ketuaShiftId, ...team.memberEmployeeIds]
        : [],
    [team],
  );
  const rosterEmployees = useMemo(
    () =>
      rosterIds.map((employeeId) => ({
        id: employeeId,
        name: employeeName(employees, employeeId),
      })),
    [employees, rosterIds],
  );
  const selectedOpenPeriod = openPeriods.find(
    (candidate) => candidate.period === period,
  );
  const plan = (view?.plans.find(
    (candidate) => candidate.teamId === team?.id,
  ) || null) as DutyPlan | null;
  const hasPublishedPlan = Boolean(
    plan && plan.status !== 'missing' && plan.status !== 'stale',
  );
  const storageKey =
    team && period ? `unipdu:satpam-duty-seed-v2:${team.id}:${period}` : '';

  const load = useCallback(async () => {
    if (!team || !period) return;
    setLoading(true);
    setError('');
    setRevising(false);
    try {
      const response = await authenticatedJson<DutyPlanResponse>(
        `/api/satpam/duty-plans?period=${encodeURIComponent(period)}`,
        { method: 'GET' },
      );
      setView(response);
      const current = response.plans.find(
        (candidate) => candidate.teamId === team.id,
      ) as DutyPlan | undefined;
      if (
        current?.schemaVersion === 2 &&
        current.fixedPost9EmployeeId &&
        current.firstDayAssignments?.length === SATPAM_ROTATION_SLOTS.length &&
        // After members move, a stale plan's arrangement no longer fits the team.
        (current.status !== 'stale' ||
          arrangementFitsTeam(team, current.fixedPost9EmployeeId, current.firstDayAssignments))
      ) {
        setFixedPost9EmployeeId(current.fixedPost9EmployeeId);
        setRotationStartMode(current.rotationStartMode || 'manual');
        setFirstDayAssignments(current.firstDayAssignments);
      } else {
        const saved = storageKey
          ? window.localStorage.getItem(storageKey)
          : null;
        let restored = false;
        if (saved) {
          try {
            const parsed = JSON.parse(saved) as {
              schemaVersion?: number;
              fixedPost9EmployeeId?: string;
              rotationStartMode?: 'manual' | 'continued';
              firstDayAssignments?: SatpamRotationSlotAssignment[];
            };
            if (
              parsed.schemaVersion === 2 &&
              parsed.fixedPost9EmployeeId &&
              parsed.firstDayAssignments?.length === SATPAM_ROTATION_SLOTS.length &&
              arrangementFitsTeam(team, parsed.fixedPost9EmployeeId, parsed.firstDayAssignments)
            ) {
              const canContinue =
                parsed.rotationStartMode === 'continued' &&
                response.continuation?.fixedPost9EmployeeId ===
                  parsed.fixedPost9EmployeeId;
              setFixedPost9EmployeeId(parsed.fixedPost9EmployeeId);
              setRotationStartMode(canContinue ? 'continued' : 'manual');
              setFirstDayAssignments(
                canContinue
                  ? response.continuation!.firstDayAssignments
                  : parsed.firstDayAssignments,
              );
              restored = true;
            }
          } catch {
            window.localStorage.removeItem(storageKey);
          }
        }
        if (!restored && response.continuation) {
          setFixedPost9EmployeeId(response.continuation.fixedPost9EmployeeId);
          setRotationStartMode('continued');
          setFirstDayAssignments(response.continuation.firstDayAssignments);
        } else if (!restored) {
          setFixedPost9EmployeeId('');
          setRotationStartMode('manual');
          setFirstDayAssignments([]);
        }
      }
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : 'Rencana dinas gagal dimuat.',
      );
    } finally {
      setLoading(false);
    }
  }, [period, storageKey, team]);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  useEffect(() => {
    if (
      !storageKey ||
      !fixedPost9EmployeeId ||
      firstDayAssignments.length !== SATPAM_ROTATION_SLOTS.length ||
      hasPublishedPlan
    ) return;
    window.localStorage.setItem(
      storageKey,
      JSON.stringify({
        schemaVersion: 2,
        fixedPost9EmployeeId,
        rotationStartMode,
        firstDayAssignments,
      }),
    );
  }, [
    firstDayAssignments,
    fixedPost9EmployeeId,
    hasPublishedPlan,
    rotationStartMode,
    storageKey,
  ]);

  const resetPreview = () => {
    setPreviewHash('');
    setPreviewDays([]);
    setPreviewLateBackfillDates([]);
  };

  const selectFixedPost9Employee = (employeeId: string) => {
    if (!team) return;
    setFixedPost9EmployeeId(employeeId);
    if (view?.continuation?.fixedPost9EmployeeId === employeeId) {
      setRotationStartMode('continued');
      setFirstDayAssignments(view.continuation.firstDayAssignments);
    } else {
      setRotationStartMode('manual');
      setFirstDayAssignments(buildManualFirstDayAssignments(team, employeeId));
    }
    resetPreview();
  };

  const updateFirstDayAssignment = (
    slot: SatpamRotationSlot,
    employeeId: string,
  ) => {
    setRotationStartMode('manual');
    setFirstDayAssignments((current) =>
      current.map((assignment) =>
        assignment.slot === slot
          ? { ...assignment, employeeId }
          : assignment,
      ),
    );
    resetPreview();
  };

  const firstDayEmployeeIds = firstDayAssignments
    .map((assignment) => assignment.employeeId)
    .filter(Boolean);
  const firstDayHasDuplicate =
    firstDayEmployeeIds.length !== new Set(firstDayEmployeeIds).size;
  const firstDayReady =
    Boolean(fixedPost9EmployeeId) &&
    firstDayAssignments.length === SATPAM_ROTATION_SLOTS.length &&
    firstDayEmployeeIds.length === SATPAM_ROTATION_SLOTS.length &&
    !firstDayHasDuplicate;

  const preview = async () => {
    if (!period || !firstDayReady) return;
    setWorking(true);
    setError('');
    try {
      const result = await authenticatedJson<{
        previewHash: string;
        generatedDays: PlanDay[];
        lateBackfillDates: string[];
      }>('/api/satpam/duty-plans', {
        method: 'POST',
        body: JSON.stringify({
          action: 'preview',
          period,
          fixedPost9EmployeeId,
          rotationStartMode,
          firstDayAssignments,
        }),
      });
      setPreviewHash(result.previewHash);
      setPreviewDays(result.generatedDays);
      setPreviewLateBackfillDates(result.lateBackfillDates || []);
      setMessage(
        `Pratinjau siap: ${result.generatedDays.length} tanggal dibuat dari rotasi delapan hari.`,
      );
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : 'Pola belum dapat dipratinjau.',
      );
    } finally {
      setWorking(false);
    }
  };

  const publish = async () => {
    if (!previewHash || !period) return;
    if (
      (!plan || plan.status === 'missing') &&
      previewLateBackfillDates.length > 0 &&
      !window.confirm(
        `${previewLateBackfillDates.length} tanggal sudah dimulai. ` +
          'Saat rencana pertama diterbitkan, laporan lama yang sudah disetujui pada tanggal tersebut akan dibuka kembali untuk pemeriksaan Kepala SatKer. Lanjutkan?',
      )
    ) {
      return;
    }
    setWorking(true);
    setError('');
    try {
      await authenticatedJson('/api/satpam/duty-plans', {
        method: 'POST',
        body: JSON.stringify({
          action: 'publish',
          period,
          fixedPost9EmployeeId,
          rotationStartMode,
          firstDayAssignments,
          previewHash,
          expectedRevision: plan?.revision || 0,
          requestId: createFinancialRequestId('satpam-plan'),
        }),
      });
      if (storageKey) window.localStorage.removeItem(storageKey);
      setMessage('Rencana dinas berhasil diterbitkan.');
      await load();
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : 'Rencana dinas gagal diterbitkan.',
      );
    } finally {
      setWorking(false);
    }
  };

  const saveEditedDay = async () => {
    if (!editingDay || !plan || !period) return;
    setWorking(true);
    setError('');
    try {
      await authenticatedJson('/api/satpam/duty-plans', {
        method: 'PATCH',
        body: JSON.stringify({
          action: 'edit_day',
          period,
          teamId: plan.teamId,
          expectedRevision: plan.revision,
          requestId: createFinancialRequestId('satpam-plan-day'),
          reason: '',
          day: editingDay,
        }),
      });
      setEditingDay(null);
      setMessage('Jadwal mendatang berhasil diperbarui.');
      await load();
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : 'Jadwal tidak dapat diperbarui.',
      );
    } finally {
      setWorking(false);
    }
  };

  const selectEditingDayGuard = (
    postId: SatpamPostId,
    employeeId: string,
  ) => {
    if (!editingDay || !plan) return;
    const assignment = editingDay.assignments.find(
      (item) => item.postId === postId,
    );
    if (!assignment || assignment.employeeId === employeeId) return;
    if (employeeId === editingDay.offDutyEmployeeId) {
      const guardAId = assignment.employeeId;
      const guardBId = employeeId;
      const dateY = findFirstUpcomingSwapDate(
        plan.generatedDays || [],
        editingDay.dutyDate,
        guardAId,
        guardBId,
      );
      setLiburSwapError('');
      setPendingLiburSwap({
        dateX: editingDay.dutyDate,
        dateY,
        guardAId,
        guardBId,
        postXId: postId,
        guardAName: employeeName(employees, guardAId),
        guardBName: employeeName(employees, guardBId),
      });
      return;
    }
    setEditingDay((current) =>
      current
        ? {
            ...current,
            assignments: current.assignments.map((item) =>
              item.postId === postId ? { ...item, employeeId } : item,
            ),
          }
        : current,
    );
  };

  const keepPlanAndUseCover = () => {
    const prompt = pendingLiburSwap;
    setPendingLiburSwap(null);
    setLiburSwapError('');
    if (prompt) {
      setMessage(
        `Rencana tidak diubah. Saat membuat laporan ${prompt.dateX}, catat ${prompt.guardBName} sebagai Lembur Cover untuk ${prompt.guardAName}.`,
      );
    }
  };

  const confirmPlanLiburSwap = async () => {
    if (!pendingLiburSwap?.dateY || !plan || !period) return;
    setWorking(true);
    setLiburSwapError('');
    try {
      const result = await authenticatedJson<{
        revision: number;
        swapDateY: string | null;
      }>('/api/satpam/duty-plans', {
        method: 'PATCH',
        body: JSON.stringify({
          action: 'swap_libur_days',
          period,
          teamId: plan.teamId,
          expectedRevision: plan.revision,
          requestId: createFinancialRequestId('satpam-plan-libur-swap'),
          reason: '',
          dateX: pendingLiburSwap.dateX,
          expectedDateY: pendingLiburSwap.dateY,
          guardAId: pendingLiburSwap.guardAId,
          guardBId: pendingLiburSwap.guardBId,
          postXId: pendingLiburSwap.postXId,
        }),
      });
      const prompt = pendingLiburSwap;
      setPendingLiburSwap(null);
      setEditingDay(null);
      setMessage(
        `Libur berhasil ditukar: ${prompt.dateX} dengan ${result.swapDateY || prompt.dateY}.`,
      );
      await load();
    } catch (cause) {
      setLiburSwapError(
        cause instanceof Error
          ? cause.message
          : 'Tanggal Libur tidak dapat ditukar. Gunakan Lembur Cover.',
      );
      setPendingLiburSwap((current) =>
        current ? { ...current, dateY: null } : current,
      );
    } finally {
      setWorking(false);
    }
  };

  if (!team) return null;

  const body = (
    <CardContent className="space-y-5 p-4 sm:p-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
          <div className="min-w-0 flex-1 space-y-2">
            <Label htmlFor="satpam-plan-period">Periode payroll</Label>
            <LargeSelect
              id="satpam-plan-period"
              value={period}
              onValueChange={setPeriod}
              options={openPeriods.map((item) => ({
                value: item.period,
                label: `${payrollPeriodLabel(item.period)} — ${
                  item.planningOnly ? 'Perencanaan awal' : 'Aktif'
                }`,
              }))}
            />
            {selectedOpenPeriod && (
              <p className="break-words text-sm leading-5 text-slate-600">
                Tanggal payroll: {selectedOpenPeriod.startDate} s.d.{' '}
                {selectedOpenPeriod.endDate}
              </p>
            )}
          </div>
          <Button
            type="button"
            variant="outline"
            className="rounded-sm min-h-12 gap-2"
            onClick={() => void load()}
            disabled={loading}
          >
            <RefreshCw className={`h-5 w-5 ${loading ? 'animate-spin' : ''}`} />
            Muat Ulang
          </Button>
        </div>

        {period === '2026-07' && (
          <div className="rounded-md border border-blue-200 bg-blue-50 p-4 text-blue-900">
            <p className="font-bold">Mode Uji Coba Juli 2026</p>
            <p className="mt-1 text-sm">
              Alur rencana dinas Satpam diaktifkan lebih awal untuk latihan
              sebelum penerapan Agustus. Jendela yang dipakai tetap jendela
              payroll Juli yang ditampilkan di atas.
            </p>
          </div>
        )}

        {selectedOpenPeriod?.planningOnly && (
          <div className="rounded-md border border-indigo-200 bg-indigo-50 p-4 text-indigo-900">
            <p className="font-bold">Perencanaan Bulan Berikutnya</p>
            <p className="mt-1 text-sm">
              {view?.continuation && !hasPublishedPlan
                ? 'Tidak perlu diterbitkan: jadwal dibuat otomatis saat periode dimulai. Terbitkan sekarang hanya jika ingin menyiapkannya lebih awal.'
                : 'Rencana boleh disiapkan dan diterbitkan sekarang.'}{' '}
              Laporan harian, izin, dan pembayaran baru aktif setelah Superadmin
              membuka periode tersebut.
            </p>
          </div>
        )}

        {(message || error) && (
          <div
            role="status"
            className={`rounded-md border p-4 text-base ${
              error
                ? 'border-rose-200 bg-rose-50 text-rose-800'
                : 'border-emerald-200 bg-emerald-50 text-emerald-800'
            }`}
          >
            {error || message}
          </div>
        )}

        {loading ? (
          <div className="flex min-h-32 items-center justify-center gap-2 text-slate-500">
            <Loader2 className="h-5 w-5 animate-spin" />
            Memuat rencana dinas…
          </div>
        ) : view && !view.enabled ? (
          <div className="rounded-md border border-slate-200 bg-slate-50 p-4 text-slate-700">
            Periode ini masih memakai alur lama. Rencana dinas mulai wajib pada
            periode berikutnya yang dibuka setelah fitur diaktifkan.
          </div>
        ) : hasPublishedPlan && plan && !revising ? (
          <>
            <div
              className={`rounded-md border p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 ${
                plan.status === 'published'
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                  : 'border-amber-200 bg-amber-50 text-amber-900'
              }`}
            >
              <div>
                <p className="font-bold">
                  {statusLabel(plan.status)} · revisi {plan.revision}
                </p>
                {plan.autoPublished && (
                  <p className="mt-1 text-sm">
                    Dibuat otomatis dengan melanjutkan rotasi periode
                    sebelumnya. Anda tidak perlu menerbitkannya.
                  </p>
                )}
                {(plan.lateBackfillDates?.length || 0) > 0 && (
                  <p className="mt-1 text-sm">
                    {plan.lateBackfillDates?.length || 0} tanggal diterbitkan
                    sebagai backfill (setelah shift dimulai).
                  </p>
                )}
              </div>
              <div className="flex flex-wrap gap-2 shrink-0">
                <Button
                  type="button"
                  variant="outline"
                  className="h-10 px-3.5 gap-2 rounded-sm border-emerald-300 bg-white text-emerald-800 hover:bg-emerald-100 font-bold text-xs shadow-xs cursor-pointer"
                  disabled={(plan.generatedDays || []).every((day) => day.started === true)}
                  onClick={() => {
                    setMessage('');
                    setRevising(true);
                  }}
                >
                  <Pencil className="h-4 w-4 text-emerald-600" />
                  Ubah Susunan
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  className="h-10 px-3.5 gap-2 rounded-sm border-emerald-300 bg-white text-emerald-800 hover:bg-emerald-100 font-bold text-xs shadow-xs cursor-pointer"
                  onClick={() => {
                    generateSatpamDutyPlanPdf({
                      period,
                      ketuaShiftName: employeeName(employees, team?.ketuaShiftId || ''),
                      status: plan.status,
                      revision: plan.revision,
                      employees: [...employees],
                      days: plan.generatedDays || [],
                    });
                  }}
                >
                  <Printer className="h-4 w-4 text-emerald-600" />
                  Cetak PDF (Horizontal)
                </Button>
              </div>
            </div>
            <div className="space-y-3">
              {(plan.generatedDays || []).map((day) => {
                const started = day.started === true;
                return (
                  <article
                    key={day.dutyDate}
                    className="rounded-md border border-slate-200 p-4"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <p className="font-bold text-slate-900">
                          {day.dutyDate} · Shift {day.shiftName}
                        </p>
                        <p className="mt-1 text-sm text-slate-600">
                          Libur:{' '}
                          <strong>
                            {employeeName(
                              employees,
                              day.offDutyEmployeeId,
                            )}
                          </strong>
                        </p>
                        <p className="mt-1 text-xs text-slate-500">
                          {day.assignments
                            .map(
                              (assignment) =>
                                `${formatSatpamPostLabel(assignment.postId)}: ${employeeName(
                                  employees,
                                  assignment.employeeId,
                                )}`,
                            )
                            .join(' · ')}
                        </p>
                      </div>
                      <Button
                        type="button"
                        variant="outline"
                        className="rounded-sm min-h-12 shrink-0 gap-2"
                        disabled={started}
                        onClick={() =>
                          setEditingDay(JSON.parse(JSON.stringify(day)))
                        }
                      >
                        <Pencil className="h-4 w-4" />
                        Ubah
                      </Button>
                    </div>
                  </article>
                );
              })}
            </div>
          </>
        ) : (
          <>
            {revising && (
              <div className="rounded-md border border-amber-200 bg-amber-50 p-4 text-amber-900 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                <div>
                  <p className="font-bold">Ubah susunan rotasi</p>
                  <p className="mt-1 text-sm">
                    Perubahan hanya berlaku untuk tanggal mendatang. Tanggal yang
                    sudah dimulai atau dilaporkan tidak berubah.
                  </p>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  className="rounded-sm min-h-12 shrink-0 bg-white"
                  disabled={working}
                  onClick={() => {
                    resetPreview();
                    void load();
                  }}
                >
                  Batal
                </Button>
              </div>
            )}
            {!revising &&
              !selectedOpenPeriod?.planningOnly &&
              (!plan || plan.status === 'missing') && (
                <div className="rounded-md border border-amber-200 bg-amber-50 p-4 text-amber-900">
                  <p className="font-bold">Jadwal perlu disusun manual</p>
                  <p className="mt-1 text-sm">
                    Sistem biasanya membuat jadwal otomatis, tetapi periode ini
                    tidak bisa dilanjutkan dari periode sebelumnya, misalnya
                    karena susunan regu atau Ketua berubah. Mohon periksa lalu
                    terbitkan di bawah ini.
                  </p>
                </div>
              )}
            {plan?.status === 'stale' && (
              <div className="rounded-md border border-amber-200 bg-amber-50 p-4 text-amber-900">
                <p className="font-bold">Susunan regu berubah</p>
                <p className="mt-1 text-sm">
                  Periksa ulang rotasi delapan hari lalu terbitkan revisi baru
                  untuk tanggal mendatang.
                </p>
              </div>
            )}
            <div className="rounded-md border border-slate-200 bg-slate-50 p-4">
              <p className="font-bold text-slate-900">
                Langkah 1 · Periksa 10 anggota regu
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                {rosterEmployees.map((employee, index) => (
                  <span
                    key={employee.id}
                    className="rounded-sm border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-700"
                  >
                    {index + 1}. {employee.name}
                  </span>
                ))}
              </div>
              <p className="mt-3 text-sm text-slate-500">
                Jika nama belum tepat, minta Superadmin memperbaiki regu
                sebelum menerbitkan.
              </p>
            </div>
            <div className="space-y-3">
              <p className="font-bold text-slate-900">
                Langkah 2 · Pilih Pos 9 Satpam Regu
              </p>
              <div className="rounded-md border border-violet-200 bg-violet-50 p-4">
                <Label htmlFor="satpam-fixed-pos-9">
                  Pos 9 Hurun-inn — Pos 9 Satpam Regu
                </Label>
                <div className="mt-2">
                  <LargeSelect
                    id="satpam-fixed-pos-9"
                    value={fixedPost9EmployeeId}
                    onValueChange={selectFixedPost9Employee}
                    options={rosterEmployees
                      .filter((employee) => employee.id !== team.ketuaShiftId)
                      .map((employee) => ({
                        value: employee.id,
                        label: employee.name,
                      }))}
                  />
                </div>
                <p className="mt-2 text-sm text-violet-800">
                  Petugas ini menjadi Pos 9 Satpam Regu Anda pada setiap tanggal periode.
                </p>
              </div>
              <div className="rounded-md border border-blue-200 bg-blue-50 p-4">
                <p className="font-bold text-blue-950">
                  Pos 2 Stasiun — Ketua Shift / Keliling
                </p>
                <p className="mt-1 text-base text-blue-900">
                  {employeeName(employees, team.ketuaShiftId)}
                </p>
                <p className="mt-1 text-sm text-blue-800">
                  Pos 2 tercatat atas nama Ketua. Ketua tetap berkeliling,
                  mengambil foto, dan mengirim laporan seluruh regu.
                </p>
              </div>
            </div>

            {fixedPost9EmployeeId && (
              <div className="space-y-4">
                <div>
                  <p className="font-bold text-slate-900">
                    Langkah 3 · Susunan tanggal pertama
                  </p>
                  <p className="mt-1 text-sm text-slate-600">
                    Urutan harian: Pos 1 → Pos 8 → Pos 6 → Pos 5 → Pos 7 →
                    Pos 4 → Pos 3 → Libur.
                  </p>
                </div>
                {rotationStartMode === 'continued' && view?.continuation && (
                  <div className="rounded-md border border-emerald-200 bg-emerald-50 p-4 text-emerald-900">
                    <p className="font-bold">Dilanjutkan dari periode sebelumnya</p>
                    <p className="mt-1 text-sm">
                      Susunan tanggal pertama sudah maju satu langkah dari revisi{' '}
                      {view.continuation.sourceRevision}. Mengubah pilihan di bawah
                      akan menjadikannya susunan manual.
                    </p>
                  </div>
                )}
                <div className="rounded-md border border-indigo-200 p-4">
                  <p className="mb-4 text-lg font-bold">
                    {selectedOpenPeriod?.startDate || view?.window.startsOn}
                  </p>
                  <div className="space-y-4">
                    {firstDayAssignments.map((assignment) => (
                      <div
                        key={assignment.slot}
                        className={
                          assignment.slot === 'Off-Duty'
                            ? 'space-y-2 rounded-md border border-amber-200 bg-amber-50 p-3'
                            : 'space-y-2'
                        }
                      >
                        <Label>{rotationSlotLabel(assignment.slot)}</Label>
                        <LargeSelect
                          value={assignment.employeeId}
                          onValueChange={(employeeId) =>
                            updateFirstDayAssignment(assignment.slot, employeeId)
                          }
                          options={rosterEmployees
                            .filter(
                              (employee) =>
                                employee.id !== team.ketuaShiftId &&
                                employee.id !== fixedPost9EmployeeId,
                            )
                            .map((employee) => ({
                              value: employee.id,
                              label: employee.name,
                            }))}
                        />
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {firstDayHasDuplicate && (
                <div className="mt-4 flex gap-2 rounded-md border border-rose-200 bg-rose-50 p-3 text-rose-800">
                  <AlertTriangle className="h-5 w-5 shrink-0" />
                  Satu petugas dipilih lebih dari sekali. Setiap orang harus
                  mengisi tepat satu pos atau Libur.
                </div>
            )}
            {previewDays.length > 0 && (
              <div className="space-y-3 rounded-md border border-emerald-200 bg-emerald-50 p-4 text-emerald-900">
                <div>
                  <p className="font-bold">
                    Pratinjau {previewDays.length} tanggal siap diterbitkan.
                  </p>
                  <p className="text-sm">
                    Hari ke-9 mengulang penugasan hari pertama; shift tetap
                    mengikuti saran rota pada tanggal aktual.
                  </p>
                  {(!plan || plan.status === 'missing') &&
                    previewLateBackfillDates.length > 0 && (
                    <p className="mt-2 font-semibold text-amber-800">
                      {previewLateBackfillDates.length} tanggal merupakan
                      backfill (diterbitkan setelah shift dimulai).
                    </p>
                  )}
                </div>
                <div className="max-h-96 space-y-2 overflow-y-auto pr-1">
                  {previewDays.map((day) => (
                    <div
                      key={day.dutyDate}
                      className="rounded-md border border-emerald-200 bg-white p-3 text-slate-800"
                    >
                      <p className="font-bold">
                        {day.dutyDate} · {day.shiftName}
                      </p>
                      <p className="text-sm">
                        Libur:{' '}
                        {employeeName(
                          employees,
                          day.offDutyEmployeeId,
                        )}
                      </p>
                      <p className="mt-1 text-xs text-slate-500">
                        {day.assignments
                          .map(
                            (assignment) =>
                              `${formatSatpamPostLabel(assignment.postId)}: ${employeeName(
                                employees,
                                assignment.employeeId,
                              )}`,
                          )
                          .join(' · ')}
                      </p>
                    </div>
                  ))}
                </div>
              </div>
            )}
            <p className="font-bold text-slate-900">
              Langkah 4 · Periksa semua tanggal lalu terbitkan
            </p>
            <div className="grid gap-3 sm:grid-cols-3">
              <Button
                type="button"
                variant="outline"
                className="rounded-sm min-h-12 gap-2"
                disabled={working || !firstDayReady}
                onClick={() => void preview()}
              >
                {working ? (
                  <Loader2 className="h-5 w-5 animate-spin" />
                ) : (
                  <ClipboardList className="h-5 w-5" />
                )}
                Periksa Rotasi
              </Button>
              <Button
                type="button"
                variant="outline"
                className="rounded-sm min-h-12 gap-2 text-indigo-700 border-indigo-200 bg-indigo-50/50 hover:bg-indigo-100 font-bold"
                disabled={working || previewDays.length === 0}
                onClick={() => {
                  generateSatpamDutyPlanPdf({
                    period,
                    ketuaShiftName: employeeName(employees, team?.ketuaShiftId || ''),
                    status: 'Draft Pratinjau',
                    revision: (plan?.revision || 0) + 1,
                    employees: [...employees],
                    days: previewDays,
                  });
                }}
              >
                <Printer className="h-5 w-5 text-indigo-600" />
                Cetak PDF
              </Button>
              <Button
                type="button"
                className="rounded-sm min-h-12 gap-2 bg-indigo-600 hover:bg-indigo-700 font-bold"
                disabled={working || !previewHash}
                onClick={() => void publish()}
              >
                <Send className="h-5 w-5" />
                Terbitkan Rencana
              </Button>
            </div>
          </>
        )}
      </CardContent>
  );

  // A fixed-position overlay escapes the Card either way, so the embedded and
  // card-wrapped renders can share it verbatim.
  const dayEditor = editingDay && (
        <div className="fixed inset-0 z-50 overflow-y-auto bg-slate-950/60 p-3">
          <div className="mx-auto my-4 max-w-xl rounded-md bg-white p-5 shadow-xl">
            <div className="mb-4 flex items-center justify-between">
              <div>
                <p className="text-xl font-bold">Ubah Jadwal Mendatang</p>
                <p className="text-sm text-slate-500">
                  {editingDay.dutyDate} · Shift {editingDay.shiftName}
                </p>
              </div>
              <Button
                type="button"
                variant="ghost"
                className="rounded-sm h-12 w-12"
                onClick={() => setEditingDay(null)}
              >
                <X className="h-5 w-5" />
              </Button>
            </div>
            <div className="space-y-4">
              {editingDay.assignments.map((assignment) => (
                <div key={assignment.postId} className="space-y-2">
                  <Label>{formatSatpamPostLabel(assignment.postId)}</Label>
                  {assignment.postId === 'Pos 2' || assignment.postId === 'Pos 9' ? (
                    <div className="min-h-14 rounded-sm border border-slate-200 bg-slate-100 px-4 py-4 text-base font-bold text-slate-700">
                      {employeeName(employees, assignment.employeeId)}
                      <span className="mt-1 block text-sm font-medium text-slate-500">
                        {assignment.postId === 'Pos 2'
                          ? 'Ketua Shift / Keliling'
                          : 'Pos 9 Satpam Regu ini'}
                      </span>
                    </div>
                  ) : (
                    <LargeSelect
                      value={assignment.employeeId}
                      onValueChange={(employeeId) =>
                        selectEditingDayGuard(assignment.postId, employeeId)
                      }
                      options={rosterEmployees
                        .filter(
                          (employee) =>
                            employee.id !== team.ketuaShiftId &&
                            employee.id !== plan?.fixedPost9EmployeeId,
                        )
                        .map((employee) => ({
                          value: employee.id,
                          label: employee.name,
                        }))}
                    />
                  )}
                </div>
              ))}
              <div className="space-y-2 rounded-md bg-amber-50 p-3">
                <Label>Libur</Label>
                <div className="min-h-14 rounded-sm border border-amber-200 bg-white px-4 py-4 text-base font-bold text-amber-950">
                  {employeeName(
                    employees,
                    editingDay.offDutyEmployeeId,
                  )}
                </div>
                <p className="text-sm leading-5 text-amber-900">
                  Untuk menukar Libur, pilih petugas ini pada salah satu pos di
                  atas. Sistem akan mencari tanggal pengganti secara otomatis.
                </p>
              </div>
              <Button
                type="button"
                className="rounded-sm min-h-12 w-full gap-2"
                disabled={working}
                onClick={() => void saveEditedDay()}
              >
                <Save className="h-5 w-5" />
                Simpan Perubahan
              </Button>
            </div>
          </div>
        </div>
  );
  const cancelPlanLiburSwap = () => {
    setPendingLiburSwap(null);
    setLiburSwapError('');
  };

  const liburSwapModal = (
    <SwapLiburConfirmModal
      open={Boolean(pendingLiburSwap)}
      prompt={pendingLiburSwap}
      working={working}
      error={liburSwapError}
      planningMode
      onSwap={() => void confirmPlanLiburSwap()}
      onCover={keepPlanAndUseCover}
      onCancel={cancelPlanLiburSwap}
    />
  );

  if (embedded) {
    return (
      <>
        {body}
        {dayEditor}
        {liburSwapModal}
      </>
    );
  }

  return (
    <Card className="overflow-hidden rounded-md border-indigo-200 bg-white shadow-sm">
      <CardHeader className="rounded-t-md border-b border-indigo-100 bg-indigo-50/70 p-5">
        <CardTitle className="flex items-center gap-2 text-xl">
          <CalendarDays className="h-6 w-6 text-indigo-700" />
          Jadwal Regu Satu Periode
        </CardTitle>
        <p className="text-base text-slate-600">
          Sistem menerbitkan jadwal otomatis setiap bulan dengan melanjutkan
          rotasi delapan hari. Ubah hanya bila ada perubahan.
        </p>
      </CardHeader>
      {body}
      {dayEditor}
      {liburSwapModal}
    </Card>
  );
}

const NO_END_DUTY = '__single_day__';

export function SatpamAbsencePanel(props: {
  employeeId: string;
  openPeriods: OpenPeriod[];
  /** Drop the Card chrome when a page or dialog already supplies its own. */
  embedded?: boolean;
  autoSaveDraft?: boolean;
  workflowMode?: 'all' | 'presence_correction' | 'sick_leave';
}) {
  const {
    employeeId,
    openPeriods,
    embedded,
    autoSaveDraft = true,
    workflowMode = 'all',
  } = props;
  // The saved draft seeds the form on the first render. The panel only mounts
  // after sign-in has resolved in the browser, so reading storage here cannot
  // disagree with server-rendered markup.
  const [initialDraft] = useState(() =>
    autoSaveDraft && employeeId ? readSatpamLeaveDraft(employeeId) : null,
  );
  const [selectedPeriod, setPeriod] = useState(initialDraft?.period || '');
  const availablePeriods = useMemo(() => {
    const today = jakartaToday();
    return filterOpenPeriodsFromPrevious(openPeriods, pekaryaPayrollPeriodForDate(today));
  }, [openPeriods]);
  const defaultPeriod = useMemo(() => {
    const today = jakartaToday();
    const currentPeriod = pekaryaPayrollPeriodForDate(today);
    return (
      availablePeriods.find((item) => item.period === currentPeriod)?.period ||
      availablePeriods.filter((item) => item.startDate <= today).at(-1)?.period ||
      availablePeriods[0]?.period ||
      ''
    );
  }, [availablePeriods]);
  const period = (
    availablePeriods.some((item) => item.period === selectedPeriod) ? selectedPeriod : ''
  ) || defaultPeriod;
  const [requests, setRequests] = useState<AbsenceRequest[]>([]);
  const [scheduledDuties, setScheduledDuties] = useState<ScheduledDuty[]>([]);
  const [teamAssigned, setTeamAssigned] = useState<boolean | null>(null);
  const [dutyDate, setDutyDate] = useState(initialDraft?.dutyDate || '');
  // Optional last day of a multi-day izin resmi; empty means just `dutyDate`.
  const [endDate, setEndDate] = useState('');
  const [reportType, setReportType] = useState<SatpamAttendanceReportType>(
    initialDraft?.reportType || 'izin_resmi',
  );
  const [scanIn, setScanIn] = useState(initialDraft?.scanIn || '08:00');
  const [scanOut, setScanOut] = useState(initialDraft?.scanOut || '14:00');
  const [absenceType, setAbsenceType] = useState(initialDraft?.absenceType || 'sakit');
  const [reason, setReason] = useState(initialDraft?.reason || '');
  const [evidenceFile, setEvidenceFile] = useState<File | null>(null);
  const [hasRestoredDraft, setHasRestoredDraft] = useState(Boolean(initialDraft));
  // Which saved request, or blank date, the form was last filled from.
  const [filledFrom, setFilledFrom] = useState('');
  const [working, setWorking] = useState(false);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const activeReportType = workflowMode === 'presence_correction'
    ? 'scan'
    : workflowMode === 'sick_leave'
      ? 'izin_resmi'
      : reportType;
  const activeAbsenceType = absenceType;
  // The request already sent for the selected date, when it is the kind of
  // request this form makes. There is one request per date.
  const savedRequest = useMemo(
    () =>
      requests.find(
        (request) =>
          request.dutyDate === dutyDate &&
          satpamAttendanceReportType(request) === activeReportType,
      ) || null,
    [requests, dutyDate, activeReportType],
  );
  const hasSavedRequest = savedRequest !== null;

  // Persist draft to localStorage as user types
  useEffect(() => {
    if (!autoSaveDraft || !employeeId) return;
    // A form showing a request that was already sent is not an unsent draft.
    if (hasSavedRequest) return;
    saveSatpamLeaveDraft(employeeId, {
      period: selectedPeriod,
      dutyDate,
      reportType: activeReportType,
      scanIn,
      scanOut,
      absenceType: activeAbsenceType,
      reason,
    });
  }, [
    autoSaveDraft,
    selectedPeriod,
    dutyDate,
    activeReportType,
    scanIn,
    scanOut,
    activeAbsenceType,
    reason,
    employeeId,
    hasSavedRequest,
  ]);

  const discardDraft = useCallback(() => {
    clearSatpamLeaveDraft(employeeId);
    setReason('');
    setEvidenceFile(null);
    setReportType('izin_resmi');
    setAbsenceType('sakit');
    setHasRestoredDraft(false);
    setMessage('Draft telah dibuang.');
  }, [employeeId]);

  const isUnassignedSatpam = teamAssigned === false;
  const selectedPeriodWindow = useMemo(
    () => availablePeriods.find((item) => item.period === period) || null,
    [availablePeriods, period],
  );
  const selectedDuty = useMemo(
    () => scheduledDuties.find((duty) => duty.dutyDate === dutyDate) || null,
    [dutyDate, scheduledDuties],
  );
  // Izin sakit over several days: a Satpam with a team gets a request for each
  // scheduled duty from the first to the last date; one without a team gets
  // every calendar date, kept inside the selected payroll window.
  const rangeEnd = workflowMode === 'sick_leave' && endDate >= dutyDate ? endDate : '';
  const calendarRange = useMemo(
    () => expandLeaveDateRange(dutyDate, isUnassignedSatpam ? rangeEnd : ''),
    [dutyDate, isUnassignedSatpam, rangeEnd],
  );
  const rangeDates = useMemo(() => {
    if (!dutyDate) return [];
    if (!rangeEnd) return [dutyDate];
    if (isUnassignedSatpam) return calendarRange.dates;
    return scheduledDuties
      .map((duty) => duty.dutyDate)
      .filter((day) => day >= dutyDate && day <= rangeEnd);
  }, [calendarRange.dates, dutyDate, isUnassignedSatpam, rangeEnd, scheduledDuties]);
  const rangeOutsideWindow = Boolean(
    isUnassignedSatpam &&
      selectedPeriodWindow &&
      rangeDates.some(
        (day) => day < selectedPeriodWindow.startDate || day > selectedPeriodWindow.endDate,
      ),
  );
  const isRange = rangeDates.length > 1;
  // Pending and approved requests cannot be sent again (the server refuses), so
  // their form is shown for reading. A range still submits its other dates.
  const isLocked = Boolean(
    savedRequest &&
      (savedRequest.status === 'pending' || savedRequest.status === 'approved') &&
      !isRange,
  );
  const scanRangeInvalid = Boolean(
    activeReportType === 'scan' &&
      selectedDuty &&
      !isValidSatpamAttendanceScanRange(
        scanIn,
        scanOut,
        selectedDuty.shiftName,
      ),
  );

  const selectDutyDate = useCallback((nextDutyDate: string) => {
    setDutyDate(nextDutyDate);
    setEndDate((current) => (current > nextDutyDate ? current : ''));
    setError('');
  }, []);

  // Selecting a date that already has a request shows what was sent, instead
  // of a blank form; any other date starts from the shift's own scan times.
  // Filled while rendering, as soon as the selected date or its request changes.
  const formKey = savedRequest
    ? `request:${savedRequest.id}:${savedRequest.revision}`
    : `date:${dutyDate}:${selectedDuty?.shiftName || ''}`;
  if (formKey !== filledFrom) {
    setFilledFrom(formKey);
    if (savedRequest) {
      // A draft restored for this very date keeps what the employee typed.
      const keepsDraft =
        hasRestoredDraft && savedRequest.dutyDate === initialDraft?.dutyDate;
      if (!keepsDraft) {
        setReason(savedRequest.reason || '');
        setEvidenceFile(null);
        if (activeReportType === 'scan') {
          if (savedRequest.scanIn) setScanIn(savedRequest.scanIn.slice(0, 5));
          if (savedRequest.scanOut) setScanOut(savedRequest.scanOut.slice(0, 5));
        } else {
          setAbsenceType(savedRequest.absenceType || 'sakit');
        }
      }
    } else {
      if (filledFrom.startsWith('request:')) {
        // Leaving a sent request: its text must not carry into a new one.
        setReason('');
        setEvidenceFile(null);
        setAbsenceType('sakit');
      }
      if (selectedDuty) {
        const defaults = defaultSatpamScanTimes(selectedDuty.dutyDate, selectedDuty.shiftName);
        setScanIn(defaults.scanIn);
        setScanOut(defaults.scanOut);
      }
    }
  }

  const load = useCallback(async () => {
    if (!period) {
      setTeamAssigned(true);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError('');
    try {
      const response = await authenticatedJson<{
        requests: AbsenceRequest[];
        scheduledDuties: ScheduledDuty[];
        teamAssigned?: boolean;
      }>(`/api/satpam/absences?period=${encodeURIComponent(period)}`, {
        method: 'GET',
      });
      const nextRequests = response.requests || [];
      const nextScheduledDuties = response.scheduledDuties || [];
      const nextTeamAssigned = response.teamAssigned !== false;
      setRequests(nextRequests);
      setScheduledDuties(nextScheduledDuties);
      setTeamAssigned(nextTeamAssigned);
      if (nextTeamAssigned) {
        setDutyDate((current) =>
          nextScheduledDuties.some((duty) => duty.dutyDate === current)
            ? current
            : nextScheduledDuties[0]?.dutyDate || '',
        );
      } else {
        setReportType('izin_resmi');
        const startDate = selectedPeriodWindow?.startDate || '';
        const endDate = selectedPeriodWindow?.endDate || '';
        const today = jakartaToday();
        setDutyDate((current) =>
          current &&
          (!startDate || current >= startDate) &&
          (!endDate || current <= endDate)
            ? current
            : today >= startDate && today <= endDate
              ? today
              : startDate,
        );
      }
    } catch (cause) {
      setTeamAssigned(true);
      setError(
        cause instanceof Error ? cause.message : 'Pengajuan izin gagal dimuat.',
      );
    } finally {
      setLoading(false);
    }
  }, [period, selectedPeriodWindow]);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  // One request per date, all sharing the same reason and photo.
  const submitRange = async () => {
    setWorking(true);
    setError('');
    setMessage('');
    try {
      let evidenceUrl: string | null = null;
      if (evidenceFile) {
        const compressed = await compressProofImage(evidenceFile);
        evidenceUrl = await uploadProofFile('/api/uploads/activity-proofs', compressed, {
          employeeId,
          filenameHint: `izin_${dutyDate}`,
        });
      }
      const outcome = await submitLeaveRange(
        rangeDates,
        (day) => {
          const status = requests.find((request) => request.dutyDate === day)?.status;
          return status === 'pending' || status === 'approved';
        },
        async (day) => {
          await authenticatedJson('/api/satpam/absences', {
            method: 'POST',
            body: JSON.stringify({
              action: 'submit',
              requestId: createFinancialRequestId('satpam-absence'),
              dutyDate: day,
              reportType: 'izin_resmi',
              scanIn: null,
              scanOut: null,
              absenceType: activeAbsenceType,
              reason,
              evidenceUrl,
              expectedRevision: requests.find((request) => request.dutyDate === day)?.revision || 0,
            }),
          });
        },
        (done, total) => setMessage(`Mengirim izin resmi ${Math.min(done + 1, total)} dari ${total}…`),
      );
      const summary = describeLeaveRangeOutcome(outcome, 'izin resmi');
      if (summary.failed) {
        setMessage('');
        setError(summary.text);
      } else {
        setMessage(`${summary.text} Menunggu keputusan Kepala SatKer.`);
      }
      if (outcome.succeeded.length > 0) {
        if (autoSaveDraft) clearSatpamLeaveDraft(employeeId);
        setHasRestoredDraft(false);
        setReason('');
        setEvidenceFile(null);
        setEndDate('');
      }
      await load();
    } catch (cause) {
      setMessage('');
      setError(cause instanceof Error ? cause.message : 'Pengajuan izin gagal dikirim.');
    } finally {
      setWorking(false);
    }
  };

  const submit = async () => {
    if (!dutyDate) {
      setError(
        isUnassignedSatpam
          ? 'Pilih tanggal izin terlebih dahulu.'
          : 'Pilih tanggal kewajiban dinas terlebih dahulu.',
      );
      return;
    }
    if (!isUnassignedSatpam && !selectedDuty) {
      setError('Pilih tanggal kewajiban dinas terlebih dahulu.');
      return;
    }
    if (isUnassignedSatpam && activeReportType !== 'izin_resmi') {
      setError('Satpam tanpa regu hanya dapat mengajukan izin resmi.');
      return;
    }
    if (activeReportType === 'scan' && scanRangeInvalid) {
      setError(
        selectedDuty?.shiftName === 'Malam'
          ? 'Jam scan Shift Malam harus membentuk rentang dinas yang valid hingga hari berikutnya.'
          : 'Scan keluar harus lebih lambat dari scan masuk.',
      );
      return;
    }
    if (isRange) {
      if (calendarRange.error) {
        setError(leaveRangeErrorMessage(calendarRange.error));
        return;
      }
      if (rangeOutsideWindow) {
        setError('Semua tanggal harus berada dalam periode payroll yang dipilih.');
        return;
      }
      await submitRange();
      return;
    }
    setWorking(true);
    setError('');
    try {
      let evidenceUrl: string | null = null;
      if (evidenceFile) {
        const compressed = await compressProofImage(evidenceFile);
        evidenceUrl = await uploadProofFile('/api/uploads/activity-proofs', compressed, {
          employeeId,
          filenameHint: `${activeReportType === 'scan' ? 'presensi' : 'izin'}_${dutyDate}`,
        });
      } else if (savedRequest?.evidenceUrl) {
        // Resending a declined or withdrawn request keeps its earlier proof.
        evidenceUrl = savedRequest.evidenceUrl;
      }
      const previous = requests.find(
        (request) => request.dutyDate === dutyDate,
      );
      await authenticatedJson('/api/satpam/absences', {
        method: 'POST',
        body: JSON.stringify({
          action: 'submit',
          requestId: createFinancialRequestId('satpam-absence'),
          dutyDate,
          reportType: activeReportType,
          scanIn: activeReportType === 'scan' ? scanIn : null,
          scanOut: activeReportType === 'scan' ? scanOut : null,
          absenceType: activeReportType === 'izin_resmi' ? activeAbsenceType : null,
          reason,
          evidenceUrl,
          expectedRevision: previous?.revision || 0,
        }),
      });
      if (autoSaveDraft) {
        clearSatpamLeaveDraft(employeeId);
      }
      setHasRestoredDraft(false);
      setEvidenceFile(null);
      setMessage(
        activeReportType === 'scan'
          ? 'Laporan scan dikirim kepada Kepala SatKer.'
          : workflowMode === 'sick_leave'
            ? 'Pengajuan izin resmi dikirim kepada Kepala SatKer.'
            : 'Pengajuan izin dikirim kepada Kepala SatKer. Pengajuan terlambat tetap diterima dan akan diberi tanda.',
      );
      await load();
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : 'Pengajuan izin gagal dikirim.',
      );
    } finally {
      setWorking(false);
    }
  };

  const withdraw = async (request: AbsenceRequest) => {
    setWorking(true);
    setError('');
    try {
      await authenticatedJson('/api/satpam/absences', {
        method: 'POST',
        body: JSON.stringify({
          action: 'withdraw',
          requestId: createFinancialRequestId('satpam-absence-withdraw'),
          dutyDate: request.dutyDate,
          reportType: satpamAttendanceReportType(request),
          expectedRevision: request.revision,
        }),
      });
      setMessage('Pengajuan yang masih menunggu berhasil ditarik.');
      await load();
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : 'Pengajuan tidak dapat ditarik.',
      );
    } finally {
      setWorking(false);
    }
  };

  const body = (
    <CardContent className="space-y-5 p-4 sm:p-5">
        {(message || error) && (
          <div
            role="status"
            className={`rounded-md border p-4 ${
              error
                ? 'border-rose-200 bg-rose-50 text-rose-800'
                : 'border-emerald-200 bg-emerald-50 text-emerald-800'
            }`}
          >
            {error || message}
          </div>
        )}
        {hasRestoredDraft && (
          <div className="flex items-center justify-between gap-2 rounded-md border border-amber-200 bg-amber-50/90 px-3.5 py-2.5 text-xs text-amber-900">
            <div className="flex items-center gap-2">
              <span className="flex h-2 w-2 rounded-full bg-amber-500 animate-pulse" />
              <span className="font-semibold">Draft pengajuan sebelumnya dipulihkan otomatis.</span>
            </div>
            <button
              type="button"
              onClick={discardDraft}
              className="shrink-0 font-bold text-amber-800 hover:text-rose-700 underline cursor-pointer"
            >
              Buang Draft
            </button>
          </div>
        )}
        <div className="space-y-2">
          <Label htmlFor="absence-period">Periode payroll</Label>
          <LargeSelect
            id="absence-period"
            value={period}
            onValueChange={(value) => {
              setPeriod(value);
              setEndDate('');
            }}
            options={availablePeriods.map((item) => ({
              value: item.period,
              label: payrollPeriodLabel(item.period),
            }))}
          />
        </div>
        {loading || teamAssigned === null ? (
          <div className="flex min-h-24 items-center justify-center gap-2 text-slate-500">
            <Loader2 className="h-5 w-5 animate-spin" />
            Memuat jadwal Anda…
          </div>
        ) : !isUnassignedSatpam && scheduledDuties.length === 0 ? (
          <div className="rounded-md border border-slate-200 bg-slate-50 p-4 text-slate-700">
            Belum ada kewajiban dinas yang dapat dipilih pada periode ini.
          </div>
        ) : (
          <>
            {isUnassignedSatpam ? (
              <>
                <div className="rounded-md border border-indigo-200 bg-indigo-50 p-4 text-sm text-indigo-900">
                  <p className="font-bold">Anda belum ditempatkan pada regu Satpam.</p>
                  <p className="mt-1">
                    Anda tetap dapat mengajukan izin administratif dengan memilih
                    tanggal dalam jendela payroll. Pengajuan tanpa regu tidak
                    menambah hak Harian karena tidak ada jadwal dinas yang
                    digantikan.
                  </p>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="absence-duty-date">Tanggal izin</Label>
                  <Input
                    id="absence-duty-date"
                    type="date"
                    value={dutyDate}
                    min={selectedPeriodWindow?.startDate}
                    max={selectedPeriodWindow?.endDate}
                    onChange={(event) => selectDutyDate(event.target.value)}
                    className="min-h-14 rounded-sm text-base font-mono"
                  />
                  {selectedPeriodWindow && (
                    <p className="text-xs text-slate-500">
                      Pilih tanggal antara {selectedPeriodWindow.startDate} dan{' '}
                      {selectedPeriodWindow.endDate}.
                    </p>
                  )}
                </div>
                {workflowMode === 'sick_leave' && (
                  <LeaveDateRangeEndField
                    id="absence-end-date"
                    value={endDate}
                    onChange={(value) => {
                      setEndDate(value);
                      setError('');
                    }}
                    min={dutyDate}
                    max={selectedPeriodWindow?.endDate}
                    dayCount={rangeDates.length}
                    error={calendarRange.error}
                    disabled={working}
                    noun="izin resmi"
                  />
                )}
              </>
            ) : (
              <div className="space-y-2">
                <Label htmlFor="absence-duty-date">Tanggal Kewajiban Dinas</Label>
                <LargeSelect
                  id="absence-duty-date"
                  value={dutyDate}
                  onValueChange={selectDutyDate}
                  options={scheduledDuties.map((duty) => ({
                    value: duty.dutyDate,
                    label: `${duty.dutyDate} · ${duty.shiftName} · ${formatSatpamPostLabel(duty.postId)}`,
                  }))}
                />
              </div>
            )}
            {!isUnassignedSatpam && workflowMode === 'sick_leave' && (
              <LeaveRangeDisclosure
                noun="izin resmi"
                initiallyOpen={Boolean(rangeEnd)}
                disabled={working}
                onClose={() => setEndDate('')}
              >
                <div className="space-y-2">
                  <Label htmlFor="absence-end-duty-date">Sampai tanggal dinas</Label>
                  <LargeSelect
                    id="absence-end-duty-date"
                    value={rangeEnd || NO_END_DUTY}
                    onValueChange={(value) => {
                      setEndDate(value === NO_END_DUTY ? '' : value);
                      setError('');
                    }}
                    options={[
                      { value: NO_END_DUTY, label: 'Pilih tanggal dinas terakhir' },
                      ...scheduledDuties
                        .filter((duty) => duty.dutyDate > dutyDate)
                        .map((duty) => ({
                          value: duty.dutyDate,
                          label: `${duty.dutyDate} · ${duty.shiftName} · ${formatSatpamPostLabel(duty.postId)}`,
                        })),
                    ]}
                  />
                  <p className="text-xs text-slate-500">
                    {isRange
                      ? `${rangeDates.length} kewajiban dinas akan diajukan sekaligus, satu pengajuan untuk setiap tanggal.`
                      : 'Pilih tanggal dinas terakhir yang tidak dapat Anda hadiri.'}
                  </p>
                </div>
              </LeaveRangeDisclosure>
            )}
            {!isUnassignedSatpam && workflowMode === 'all' && (
              <div className="space-y-2">
                <Label htmlFor="satpam-report-type">Jenis pengajuan</Label>
                <LargeSelect
                  id="satpam-report-type"
                  value={reportType}
                  onValueChange={(value) => {
                    setReportType(value as SatpamAttendanceReportType);
                    setError('');
                  }}
                  options={[
                    { value: 'scan', label: 'Scan Masuk & Scan Keluar' },
                    { value: 'izin_resmi', label: 'Izin Resmi / Tidak Dapat Dinas' },
                  ]}
                />
              </div>
            )}
            {savedRequest && (
              <div
                role="status"
                className={`rounded-md border p-4 text-sm ${savedRequestNotice(savedRequest).className}`}
              >
                {savedRequestNotice(savedRequest).text}
              </div>
            )}
            {activeReportType === 'scan' && !isUnassignedSatpam ? (
              <>
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-2">
                    <Label htmlFor="satpam-scan-in">Scan masuk</Label>
                    <Input
                      id="satpam-scan-in"
                      type="time"
                      value={scanIn}
                      disabled={isLocked}
                      onChange={(event) => setScanIn(event.target.value)}
                      className="min-h-14 rounded-sm text-base font-mono"
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="satpam-scan-out">Scan keluar</Label>
                    <Input
                      id="satpam-scan-out"
                      type="time"
                      value={scanOut}
                      disabled={isLocked}
                      onChange={(event) => setScanOut(event.target.value)}
                      className="min-h-14 rounded-sm text-base font-mono"
                    />
                  </div>
                </div>
                {selectedDuty?.shiftName === 'Malam' && (
                  <div className="rounded-md border border-indigo-100 bg-indigo-50 p-4 text-sm text-indigo-900">
                    Shift Malam berakhir pada hari berikutnya. Rentang{' '}
                    <strong>{scanIn || '--:--'}–{scanOut || '--:--'}</strong>{' '}
                    akan dicatat sebagai satu kewajiban dinas.
                  </div>
                )}
                {scanRangeInvalid && (
                  <p className="text-sm font-semibold text-rose-700">
                    Rentang waktu scan tidak valid untuk shift yang dipilih.
                  </p>
                )}
              </>
            ) : activeReportType === 'scan' ? (
              <div className="rounded-md border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
                Koreksi presensi tersedia untuk tanggal saat Anda terdaftar pada jadwal dinas.
              </div>
            ) : (
              <div className="space-y-2">
                <Label htmlFor="absence-type">Jenis alasan</Label>
                <LargeSelect
                  id="absence-type"
                  value={absenceType}
                  onValueChange={setAbsenceType}
                  disabled={isLocked}
                  options={[
                    { value: 'sakit', label: 'Sakit' },
                    { value: 'izin_resmi', label: 'Izin Resmi' },
                    { value: 'darurat', label: 'Keperluan Darurat' },
                    { value: 'lainnya', label: 'Lainnya' },
                  ]}
                />
                <p className="text-xs text-slate-500">
                  Pengajuan sakit atau izin ini tidak mengurangi hak cuti tahunan.
                </p>
              </div>
            )}
            <div className="space-y-2">
              <Label htmlFor="absence-reason">Alasan lengkap (opsional)</Label>
              <textarea
                id="absence-reason"
                className="min-h-28 w-full rounded-sm border border-slate-300 p-3 text-base"
                maxLength={500}
                value={reason}
                disabled={isLocked}
                onChange={(event) => setReason(event.target.value)}
                placeholder={
                  activeReportType === 'scan'
                    ? 'Contoh: Lupa melakukan finger scan saat mulai dan selesai dinas.'
                    : 'Contoh: Sakit dengan Surat Dokter'
                }
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="absence-evidence">Bukti foto/PDF (opsional)</Label>
              <label
                htmlFor="absence-evidence"
                className={`flex min-h-12 w-full items-center justify-center rounded-sm border border-slate-300 bg-white transition-colors focus-within:border-amber-500 focus-within:ring-3 focus-within:ring-amber-500/20 ${
                  isLocked
                    ? 'pointer-events-none opacity-60'
                    : 'cursor-pointer hover:bg-slate-50'
                }`}
              >
                <Camera
                  className="h-6 w-6 text-slate-500"
                  aria-hidden="true"
                />
                <span className="sr-only">
                  {evidenceFile
                    ? `Ganti bukti foto atau PDF: ${evidenceFile.name}`
                    : 'Pilih bukti foto atau PDF'}
                </span>
                <Input
                  id="absence-evidence"
                  type="file"
                  accept="image/*,application/pdf"
                  capture="environment"
                  disabled={isLocked}
                  className="sr-only"
                  onChange={(event) =>
                    setEvidenceFile(event.target.files?.[0] || null)
                  }
                />
              </label>
              {evidenceFile && (
                <p className="truncate text-xs text-slate-500">
                  {evidenceFile.name}
                </p>
              )}
              {!evidenceFile && savedRequest?.evidenceUrl && (
                <p className="text-xs text-slate-500">
                  Bukti yang Anda kirim sebelumnya:{' '}
                  <a
                    href={savedRequest.evidenceUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="font-semibold text-indigo-700 underline"
                  >
                    Lihat
                  </a>
                  {!isLocked && '. Dipakai lagi bila Anda tidak memilih berkas baru.'}
                </p>
              )}
            </div>
            <Button
              type="button"
              className="rounded-sm min-h-12 w-full gap-2 bg-amber-600 hover:bg-amber-700"
              disabled={
                working ||
                isLocked ||
                reason.trim().length > 500 ||
                (isRange && (Boolean(calendarRange.error) || rangeOutsideWindow)) ||
                (activeReportType === 'scan' && scanRangeInvalid) ||
                (workflowMode === 'presence_correction' && isUnassignedSatpam)
              }
              onClick={() => void submit()}
            >
              {working ? (
                <Loader2 className="h-5 w-5 animate-spin" />
              ) : (
                <Upload className="h-5 w-5" />
              )}
              {isRange
                ? `Kirim ${rangeDates.length} Hari Izin Resmi ke Kepala SatKer`
                : 'Kirim Pengajuan ke Kepala SatKer'}
            </Button>
          </>
        )}

        {requests.length > 0 && (
          <section className="space-y-3 border-t border-slate-200 pt-5">
            <h3 className="font-bold">Riwayat Pengajuan</h3>
            {requests.map((request) => {
              const requestType = satpamAttendanceReportType(request);
              const isUnassignedRequest =
                request.scheduleRelation === 'unassigned' ||
                !request.teamId;
              return (
                <article
                  key={request.id}
                  className="rounded-md border border-slate-200 p-4"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="font-bold">
                        {request.dutyDate} ·{' '}
                        {isUnassignedRequest
                          ? 'Tanpa regu'
                          : `${request.shiftName || '--'} · ${formatSatpamPostLabel(request.postId || '')}`}
                      </p>
                      <p className="mt-1 flex items-center gap-1.5 text-sm font-semibold text-indigo-700">
                        {requestType === 'scan' ? (
                          <Clock3 className="h-4 w-4" />
                        ) : (
                          <FileClock className="h-4 w-4" />
                        )}
                        {requestType === 'scan'
                          ? `Scan Masuk & Scan Keluar · ${request.scanIn?.slice(0, 5) || '--:--'}–${request.scanOut?.slice(0, 5) || '--:--'}`
                          : 'Izin Resmi / Tidak Dapat Dinas'}
                      </p>
                      <p className="mt-1 text-sm text-slate-600">
                        {request.reason}
                      </p>
                      {requestType === 'izin_resmi' &&
                        request.hasShiftRegistrationConflict && (
                          <p className="mt-2 flex items-start gap-1.5 text-xs font-semibold text-amber-800">
                            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                            {request.scheduleRelation === 'unassigned' || !request.teamId
                              ? 'Izin tanpa regu atau jadwal dinas tidak menambah pembayaran shift.'
                              : request.status === 'approved'
                              ? 'Izin disetujui menjadi dasar pembayaran. Laporan shift yang masih mencantumkan Anda perlu diperbaiki.'
                              : 'Jika izin disetujui, pembayaran mengikuti izin dan dihitung satu kali meskipun ada laporan shift.'}
                          </p>
                        )}
                      <p className="mt-1 text-xs text-slate-500">
                        {statusLabel(request.status)} ·{' '}
                        {request.late ? 'Diajukan setelah shift dimulai · ' : ''}
                        Revisi {request.revision}
                        {requestType === 'izin_resmi' &&
                        request.status === 'approved'
                          ? request.payrollExclusionReason === 'NO_SCHEDULED_DUTY'
                            ? ' · Tanpa tambahan Harian (tanpa regu/jadwal)'
                            : ` · Dibayar Rp${Number(request.approvedAmount || 0).toLocaleString('id-ID')}`
                          : ''}
                      </p>
                    </div>
                    {request.status === 'pending' && (
                      <Button
                        type="button"
                        variant="outline"
                        className="rounded-sm min-h-12"
                        disabled={working}
                        onClick={() => void withdraw(request)}
                      >
                        Tarik
                      </Button>
                    )}
                  </div>
                </article>
              );
            })}
          </section>
        )}
      </CardContent>
  );

  if (embedded) return body;

  return (
    <Card className="overflow-hidden rounded-md border-amber-200 bg-white shadow-sm">
      <CardHeader className="rounded-t-md border-b border-amber-100 bg-amber-50/70 p-5">
        <CardTitle className="flex items-center gap-2 text-xl">
          <ShieldCheck className="h-6 w-6 text-amber-700" />
          {workflowMode === 'presence_correction'
            ? 'Koreksi Presensi Satpam'
            : workflowMode === 'sick_leave'
              ? 'Izin Resmi Satpam'
              : isUnassignedSatpam
                ? 'Ajukan Izin Satpam Tanpa Regu'
                : 'Ajukan Izin & Presensi Satpam'}
        </CardTitle>
        <p className="text-base text-slate-600">
          {workflowMode === 'presence_correction'
            ? 'Laporkan scan masuk atau scan keluar yang perlu diperbaiki pada jadwal dinas.'
            : workflowMode === 'sick_leave'
              ? 'Ajukan izin resmi (sakit atau keperluan resmi lain) pada tanggal kewajiban dinas. Pengajuan ini tidak mengurangi hak cuti tahunan.'
              : isUnassignedSatpam
                ? 'Pilih tanggal untuk mengajukan izin administratif. Pengajuan tanpa regu tidak menghasilkan tambahan Harian.'
                : 'Laporkan scan masuk & keluar yang terlupa atau ajukan izin untuk kewajiban dinas yang terjadwal. Izin yang tumpang tindih dengan shift terdaftar tidak menambah Harian.'}
        </p>
      </CardHeader>
      {body}
    </Card>
  );
}
