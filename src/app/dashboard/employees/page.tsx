"use client";

import { canEditEmployeeProfiles, canVerifyPayroll } from '@/lib/payroll/roles';
import { bankDetailsDiffer, sakuBankDetails, type KoperasiEmployeeCollection } from '@/lib/koperasiMembers';
import {
  buildRevertPayload, arraySnapshot, getObjectDiff, mergeArraySnapshot, planRevert,
  withoutKtpChanges, withoutKtpDocument, type ArraySnapshot, type EmployeeFieldChange,
} from '@/lib/employeeEditDiff';

import React, { useState, useEffect, useMemo, useRef } from 'react';
import { Tabs } from '@base-ui/react/tabs';
import { FloatingSnackbar } from '@/components/ui/floating-snackbar';
import EmployeeBpjsEditor from '@/components/EmployeeBpjsEditor';
import GlobalHeader from '@/components/GlobalHeader';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/lib/AuthContext';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogDescription,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Search,
  UserPlus,
  Pencil,
  Trash2,
  ArrowLeft,
  Loader2,
  Users,
  GraduationCap,
  AlertCircle,
  ShieldCheck,
  Truck,
  Wrench,
  Wind,
  Save,
  FileSpreadsheet,
  FileClock,
  History,
  ClipboardCheck,
  FileText,
  Building2,
  Plus,
  LayoutGrid,
  SlidersHorizontal,
  Coins,
  ChevronsUpDown,
  ChevronUp,
  ChevronDown,
  Fingerprint,
  CalendarDays,
  X,
  ArrowRightLeft,
} from 'lucide-react';
import * as XLSX from 'xlsx';
import {
  collection,
  doc,
  getDocFromServer,
  setDoc,
  runTransaction,
  deleteDoc,
  addDoc,
  serverTimestamp,
  Timestamp,
  deleteField,
} from 'firebase/firestore';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { db } from '@/lib/firebase';
import { useDashboardData } from '@/lib/DashboardDataContext';
import {
  useDepartments,
  useEmployeesBlueCollar,
  useEmployeesLoyalis,
  useJabatanStruktural,
  useMatrixActiveVersion,
  useMatrixRows,
  useSatpamShiftTeams,
} from '@/lib/queries/hooks';
import { referenceKeys } from '@/lib/queries/keys';
import { authenticatedFormData, authenticatedJson, createFinancialRequestId } from '@/lib/payroll/client';
import { employeeLifecycleAudit, employeeIsActive } from '@/lib/employeeLifecycle';
import { normalizeNipy } from '@/lib/payroll/attendance';
import { getPayImpactLabels } from '@/lib/payroll/slipPropagation';
import { DEVELOPER_ALLOWANCE_LABEL, developerAllowanceAmount } from '@/lib/payroll/developerAllowance';
import { matchFunctionalAllowance } from '@/lib/payroll/salaryMatrix';
import { annualPaidLeaveTableFigures } from '@/lib/payroll/annualPaidLeave';
import StructuralPositionPicker from '@/components/employee/StructuralPositionPicker';
import ConvertToLoyalisDialog from '@/components/employee/ConvertToLoyalisDialog';
import FamilyAllowanceFields from '@/components/employee/FamilyAllowanceFields';
import FamilyAllowanceReviewCard from '@/components/employee/FamilyAllowanceReviewCard';
import LoyalisBirthDateField from '@/components/employee/LoyalisBirthDateField';
import LoyalisRetirementCard from '@/components/employee/LoyalisRetirementCard';
import {
  todayInJakarta,
  eligibleFamilyMetrics,
  dependentChildren,
  dependentHistory,
  stageGraduationDate,
  isDateOnly,
  pendingGraduatedChildren,
  validateDependentHistory,
  withCurrentFamilyCounts,
  type FamilyAllowanceMetrics,
} from '@/lib/payroll/familyAllowance';
import {
  conversionPeriodLabel,
  readConversionFromLink,
  readConversionToLink,
} from '@/lib/employeeConversion';
import { MONTHS_ID } from '@/utils/rekapConfig';
import { deriveGenderFromNik, formatGenderLabel } from '@/lib/payroll/gender';

const JOB_CATEGORIES = ['SATPAM', 'SOPIR', 'KEBERSIHAN', 'TEKNISI', 'KEBERSIHAN_PONTI'];



const JOB_ICONS: Record<string, React.ReactNode> = {
  SATPAM: <ShieldCheck className="w-3.5 h-3.5" />,
  SOPIR: <Truck className="w-3.5 h-3.5" />,
  TEKNISI: <Wrench className="w-3.5 h-3.5" />,
  KEBERSIHAN: <Wind className="w-3.5 h-3.5" />,
  KEBERSIHAN_PONTI: <Wind className="w-3.5 h-3.5" />,
};

const COLLAR_TABS = [
  { key: 'blue', label: 'Pekarya', collection: 'Employees_BlueCollar', prefix: 'BC' },
  { key: 'loyalis', label: 'Loyalis', collection: 'Employees_Loyalis', prefix: 'Loyalis' },
];

const EMPLOYEE_FORM_TABS = [
  { value: 'identitas', label: 'Identitas' },
  { value: 'kepegawaian', label: 'Kepegawaian' },
  { value: 'tanggungan', label: 'Tanggungan' },
  { value: 'gaji', label: 'Gaji & Rekening' },
  { value: 'bpjs', label: 'BPJS' },
] as const;

type EmployeeFormTab = (typeof EMPLOYEE_FORM_TABS)[number]['value'];

function EmployeeFormPanel({ value, tabbed, className = 'space-y-6', children }: {
  value: EmployeeFormTab;
  tabbed: boolean;
  className?: string;
  children: React.ReactNode;
}) {
  if (!tabbed) return <div className={className}>{children}</div>;

  return (
    <Tabs.Panel
      value={value}
      keepMounted
      className={`${className} inert:hidden rounded-sm focus-visible:outline-2 focus-visible:outline-indigo-500`}
      data-employee-panel={value}
    >
      {children}
    </Tabs.Panel>
  );
}

const FALLBACK_DEPARTMENTS = [
  'FAK. AGAMA ISLAM',
  'FAK. BISNIS, BAHASA DAN PENDIDIKAN',
  'FAK. ILMU KESEHATAN',
  'FAK. SAINS DAN TEKNOLOGI',
  'PASCASARJANA',
  'REKTORAT',
  'UPT & LEMBAGA',
];

const FALLBACK_LOYALIS_GRADES = [
  'A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L',
  'M', 'N', 'O', 'P', 'Q', 'R', 'S', 'T', 'U', 'V', 'W', 'X',
  'Y', 'Z', 'AA', 'AB', 'AC', 'AD',
];

const LOYALIS_TYPE_OPTIONS = ['Keluarga', 'Dosen', 'Admin'] as const;
type LoyalisType = (typeof LOYALIS_TYPE_OPTIONS)[number];
const EMPTY_EMPLOYEE_LIST: Record<string, unknown>[] = [];

type FormData = any;

type PekaryaNipyPreviewItem = {
  employeeId: string;
  name: string;
  category: string;
  categoryGroup: string | null;
  prefixCode: string | null;
  startDate: string | null;
  sequence: number | null;
  proposedNipy: string | null;
  currentNipy: string | null;
  state: 'ready' | 'reserved' | 'existing' | 'blocked' | 'conflict';
  needsWrite: boolean;
  reasonCode: string | null;
  reason: string | null;
};

type PekaryaNipyPreview = {
  initialized: boolean;
  items: PekaryaNipyPreviewItem[];
  counters: Record<string, number>;
  summary: {
    active: number;
    ready: number;
    reserved: number;
    existing: number;
    blocked: number;
    conflicts: number;
    pendingWrites: number;
  };
  previewHash: string;
};

// Helper getters to unify rendering between blue collar and Loyalis white collar records
const getEmpId = (emp: any) => emp.employeeId || emp.id || '';
const getEmpName = (emp: any) => emp.personal_info?.name || emp.name || '';
const getEmpNikOrNiy = (emp: any) => emp.personal_info?.employee_id_niy || emp.nik || '';
const getEmpNipy = (emp: any) =>
  normalizeNipy(emp.nipy || emp.personal_info?.employee_id_niy || '');
const normalizeLoyalisType = (value: unknown): LoyalisType | '' => {
  const normalized = String(value || '').trim().toLowerCase();
  return LOYALIS_TYPE_OPTIONS.find(option => option.toLowerCase() === normalized) || '';
};
const normalizeIsDosen = (value: unknown): boolean | null => {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    if (value.trim().toLowerCase() === 'true') return true;
    if (value.trim().toLowerCase() === 'false') return false;
  }
  return null;
};
const getEmpCategory = (emp: any) => emp.employment_profile?.job_role || emp.employment?.jobCategory || '';
const getPekaryaNipyGroup = (category: unknown) => {
  const normalized = String(category || '').trim().toUpperCase();
  if (normalized.startsWith('KEBERSIHAN')) return 'KEBERSIHAN';
  if (['SOPIR', 'SATPAM', 'TEKNISI'].includes(normalized)) return normalized;
  return '';
};
const getEmpGrade = (emp: any) => emp.academic_and_tier?.level_code || emp.salaryProfile?.salaryGradeCode || '';
const getEmpIsActive = (emp: any) => {
  if (emp.personal_info?.status !== undefined) {
    return emp.personal_info.status === 'AKTIF';
  }
  return emp.flags?.isActive ?? true;
};
const getEmpStartDate = (emp: any) => {
  if (emp.employment_profile?.date_of_hire) {
    const d = emp.employment_profile.date_of_hire;
    if (d && typeof d.toDate === 'function') {
      return d.toDate().toISOString().split('T')[0];
    }
    return d;
  }
  return emp.employment?.startDate || '';
};

const getEmpRecognizedDate = (emp: any) => {
  if (emp.employment_profile?.date_recognized) {
    const d = emp.employment_profile.date_recognized;
    if (d && typeof d.toDate === 'function') {
      return d.toDate().toISOString().split('T')[0];
    }
    return d;
  }
  if (emp.employment?.dateRecognized) {
    const d = emp.employment.dateRecognized;
    if (d && typeof d.toDate === 'function') {
      return d.toDate().toISOString().split('T')[0];
    }
    return d;
  }
  return '';
};

// Date-only (YYYY-MM-DD) form of a stored date, matching how the leave API reads it.
const toDateOnly = (value: unknown): string => {
  const text = String(value || '').trim();
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(text);
  if (match) return match[1];
  const parsed = text ? new Date(text) : null;
  return parsed && Number.isFinite(parsed.getTime()) ? parsed.toISOString().slice(0, 10) : '';
};

const formatKtpUploadedAt = (value: unknown): string => {
  const date = typeof (value as { toDate?: () => Date } | null)?.toDate === 'function'
    ? (value as { toDate: () => Date }).toDate()
    : typeof value === 'string' ? new Date(value) : null;
  return date && !Number.isNaN(date.getTime())
    ? date.toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' })
    : '';
};

const formatDateOnly = (value: string): string =>
  value
    ? new Date(`${value}T00:00:00Z`).toLocaleDateString('id-ID', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        timeZone: 'UTC',
      })
    : '-';

const currentMonthFirstInJakarta = (): string => `${jakartaToday().slice(0, 7)}-01`;

const jakartaToday = (): string =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());

interface LeaveBalanceRow {
  employeeId: string;
  employeeName: string;
  employeeKind: 'loyalis' | 'blue_collar';
  entitlementDays: number;
  availableDays: number;
  maxSettableRemainingDays: number;
  revision: number;
}

interface PendingLeaveChange {
  employeeId: string;
  employeeName: string;
  employeeKind: 'loyalis' | 'blue_collar';
  oldValue: number;
  newValue: number;
  maxSettableRemainingDays: number;
  revision: number;
  valid: boolean;
}

const calculateMasaKerjaDelta = (dateVal: unknown): string => {
  if (!dateVal) return '-';

  let date: Date;
  if (typeof (dateVal as any)?.toDate === 'function') {
    date = (dateVal as any).toDate();
  } else if (dateVal instanceof Date) {
    date = dateVal;
  } else if (typeof dateVal === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dateVal.trim())) {
    const [y, m, d] = dateVal.trim().split('-').map(Number);
    date = new Date(y, m - 1, d);
  } else {
    date = new Date(dateVal as any);
  }

  if (isNaN(date.getTime())) return '-';

  const now = new Date();
  const nextMonth5th = new Date(now.getFullYear(), now.getMonth() + 1, 5);
  let years = nextMonth5th.getFullYear() - date.getFullYear();
  let months = nextMonth5th.getMonth() - date.getMonth();
  let days = nextMonth5th.getDate() - date.getDate();

  if (days < 0) {
    months -= 1;
    const prevMonth = new Date(nextMonth5th.getFullYear(), nextMonth5th.getMonth(), 0);
    days += prevMonth.getDate();
  }

  if (months < 0) {
    years -= 1;
    months += 12;
  }

  if (years < 0) {
    return '0 Bulan';
  }

  const parts = [];
  if (years > 0) {
    parts.push(`${years} Tahun`);
  }
  if (months > 0) {
    parts.push(`${months} Bulan`);
  }
  if (parts.length === 0) {
    return '0 Bulan';
  }
  return parts.join(' ');
};

// 1. Delta value from Mulai Kerja (used for Jatah Cuti)
const getEmpMasaKerjaMulai = (emp: any): string => {
  const startDate = getEmpStartDate(emp);
  return calculateMasaKerjaDelta(startDate);
};

// 2. Delta value from Tanggal Diakui (used for Gaji Pokok matrix)
const getEmpMasaKerjaDiakui = (emp: any): string => {
  const recognizedDate = getEmpRecognizedDate(emp);
  return calculateMasaKerjaDelta(recognizedDate);
};

// Legacy fallback (defaults to Mulai Kerja)
const getEmpMasaKerja = (emp: any): string => getEmpMasaKerjaMulai(emp);

const calculateStructuralAllowance = (positions: any[]): number => {
  if (!positions || positions.length === 0) return 0;
  const sorted = [...positions].sort((a, b) => (Number(b.allowance) || 0) - (Number(a.allowance) || 0));
  let total = 0;
  sorted.forEach((pos, idx) => {
    const amt = Number(pos.allowance) || 0;
    if (idx === 0) {
      total += amt;
    } else {
      total += Math.round(amt / 2);
    }
  });
  return total;
};

const getDebugRows = (employeesList: any[], activeTab: string) => {
  const rows: any[] = [];
  employeesList.forEach(emp => {
    if (activeTab === 'loyalis') {
      const positions = emp.employment_profile?.structural_positions || [];
      if (positions.length > 0) {
        const sortedPositions = [...positions].sort((a: any, b: any) => (Number(b.allowance) || 0) - (Number(a.allowance) || 0));
        sortedPositions.forEach((pos: any, idx: number) => {
          const originalAllowance = Number(pos.allowance) || 0;
          const adjustedAllowance = idx === 0 ? originalAllowance : Math.round(originalAllowance / 2);
          rows.push({
            ...emp,
            rowKey: `${getEmpId(emp)}_pos_${idx}`,
            debugJabatan: pos.name,
            debugSatker: pos.satker || emp.employment_profile?.department_unit || '-',
            debugTunjangan: adjustedAllowance,
            debugTunjanganLabel: idx === 0 ? formatIDR(originalAllowance) : `${formatIDR(adjustedAllowance)} (50% dari ${formatIDR(originalAllowance)})`
          });
        });
      } else {
        rows.push({
          ...emp,
          rowKey: `${getEmpId(emp)}_default`,
          debugJabatan: emp.employment_profile?.job_role || '-',
          debugSatker: emp.employment_profile?.department_unit || '-',
          debugTunjangan: 0,
          debugTunjanganLabel: 'Rp 0'
        });
      }
    } else {
      rows.push({
        ...emp,
        rowKey: `${getEmpId(emp)}_default`,
        debugJabatan: emp.employment?.jobCategory || '-',
        debugSatker: emp.employment?.jobCategory || '-',
        debugTunjangan: 0,
        debugTunjanganLabel: 'Rp 0'
      });
    }
  });
  return rows;
};

const formatIDR = (val: number) => {
  return `Rp ${val.toLocaleString('id-ID')}`;
};

function SortIcon({ active, direction }: { active: boolean; direction: 'asc' | 'desc' | null }) {
  if (!active || !direction) return <ChevronsUpDown className="w-3 h-3 text-slate-300 ml-1.5 inline-block shrink-0" />;
  return direction === 'asc' ? <ChevronUp className="w-3 h-3 text-indigo-500 ml-1.5 inline-block shrink-0" /> : <ChevronDown className="w-3 h-3 text-indigo-500 ml-1.5 inline-block shrink-0" />;
}

const formatNumberWithDots = (num: number): string => {
  if (num === 0) return '';
  return new Intl.NumberFormat('id-ID').format(num);
};

const parseDotsToNumber = (val: string): number => {
  const clean = val.replace(/\./g, '').replace(/[^0-9]/g, '');
  return Number(clean) || 0;
};

interface FieldChange extends EmployeeFieldChange {
  /** Earning label(s) this field feeds that won't show their own diff row (e.g. education_level -> Tunjangan Fungsional). Absent when the field has no such derived impact. */
  payImpact?: readonly string[];
  /**
   * The real old/new amount for a payImpact label, when it's cheap and safe to
   * compute here (a direct matrix lookup) rather than duplicating a heavier
   * formula (e.g. Gaji Pokok's years-of-service banding) outside its one real
   * implementation.
   */
  payImpactAmount?: { label: string; oldValue: number; newValue: number };
}

interface PendingEdit {
  employeeId: string;
  name: string;
  tab: string;
  timestamp: string;
  changes: FieldChange[];
  dependentsSnapshot?: ArraySnapshot;
  positionsSnapshot?: ArraySnapshot;
}

interface PropagationResult {
  period: string;
  outcome:
  | 'updated'
  | 'unchanged'
  | 'no_slip'
  | 'period_closed'
  | 'blocked_status'
  | 'immutable';
}

function formatPeriodLabel(period: string): string {
  const [year, month] = period.split('-').map(Number);
  return `${MONTHS_ID[month - 1]} ${year}`;
}

/**
 * Says what happened to each open period's slip. Skipped periods are named
 * explicitly — a silently stale verified slip is exactly the failure this
 * feature exists to prevent.
 */
function describePropagation(results: PropagationResult[]): string {
  const updated = results.filter(r => r.outcome === 'updated').map(r => formatPeriodLabel(r.period));
  const blocked = results
    .filter(r => r.outcome === 'blocked_status' || r.outcome === 'immutable')
    .map(r => formatPeriodLabel(r.period));

  const sentences: string[] = [];
  if (updated.length > 0) {
    sentences.push(`Slip ${updated.join(' & ')} ikut diperbarui.`);
  }
  if (blocked.length > 0) {
    sentences.push(
      `Slip ${blocked.join(' & ')} sudah diverifikasi/dikunci sehingga tidak diubah — perubahan ditandai untuk ditinjau Badan Keuangan.`,
    );
  }
  return sentences.length > 0 ? ` ${sentences.join(' ')}` : '';
}

function updateProfileDraftSlips(employeeId: string, changedFields: string[]) {
  return authenticatedJson<{ results: PropagationResult[] }>(
    '/api/payroll/employee-profile-propagation',
    {
      method: 'POST',
      body: JSON.stringify({
        employeeId,
        requestId: createFinancialRequestId('profile-sync'),
        changedFields,
      }),
    },
  );
}

function familyDependentDiffs(oldMetrics: FamilyAllowanceMetrics | undefined, newMetrics: FamilyAllowanceMetrics | undefined): FieldChange[] {
  const oldEntries = dependentHistory(oldMetrics);
  const newEntries = dependentHistory(newMetrics);
  const oldById = new Map(oldEntries.map(entry => [entry.id, entry]));
  const newById = new Map(newEntries.map(entry => [entry.id, entry]));
  const describe = (entry: (typeof oldEntries)[number] | undefined, metrics: FamilyAllowanceMetrics | undefined) => {
    if (!entry) return null;
    const number = dependentChildren(metrics).findIndex(child => child.stages.some(stage => stage.id === entry.id)) + 1;
    const graduation = entry.level !== 'PT' && isDateOnly(entry.enrolled_at)
      ? stageGraduationDate(entry) : null;
    return `Anak ${number}; ${entry.level}; ${entry.birth_date !== undefined ? `lahir ${entry.birth_date || 'belum dicatat'}` : `masuk ${entry.enrolled_at || 'belum dicatat'}`}${graduation ? `; lulus ${graduation}` : ''}${entry.ended_at ? `; dihentikan ${entry.ended_at}` : ''}${entry.no_further_study ? '; tidak lanjut sekolah' : ''}; ID anak ${entry.child_id || entry.id}`;
  };
  const ids = new Set([...oldById.keys(), ...newById.keys()]);
  return [...ids].flatMap(id => {
    const oldValue = describe(oldById.get(id), oldMetrics);
    const newValue = describe(newById.get(id), newMetrics);
    return oldValue === newValue ? [] : [{
      field: `family_allowance_metrics.dependents.${id}`,
      oldValue,
      newValue,
    }];
  });
}

const STRUCTURAL_POSITIONS_FIELD = 'employment_profile.structural_positions';

/**
 * Admin Karyawan may not see what a position pays, but the raw diff of a
 * structural_positions edit carries every entry's `allowance`. Collapse those
 * rows into a single names-only row (an unchanged list leaves none).
 */
function redactStructuralPositionDiffs(diffs: FieldChange[], oldProfile: any, newProfile: any): FieldChange[] {
  const kept = diffs.filter(diff => !diff.field.startsWith(STRUCTURAL_POSITIONS_FIELD));
  if (kept.length === diffs.length) return diffs;

  const describe = (profile: any) =>
    (Array.isArray(profile?.employment_profile?.structural_positions) ? profile.employment_profile.structural_positions : [])
      .map((pos: any) => [pos?.name, pos?.satker ? `(${pos.satker})` : ''].filter(Boolean).join(' '))
      .join(', ');
  const oldNames = describe(oldProfile);
  const newNames = describe(newProfile);
  if (oldNames === newNames) return kept;
  return [...kept, { field: STRUCTURAL_POSITIONS_FIELD, oldValue: oldNames || null, newValue: newNames || null }];
}

function getLocalISOString(): string {
  const date = new Date();
  const tzo = -date.getTimezoneOffset();
  const dif = tzo >= 0 ? '+' : '-';
  const pad = (num: number) => String(Math.floor(Math.abs(num))).padStart(2, '0');

  const year = date.getFullYear();
  const month = pad(date.getMonth() + 1);
  const day = pad(date.getDate());
  const hours = pad(date.getHours());
  const minutes = pad(date.getMinutes());
  const seconds = pad(date.getSeconds());
  const ms = String(date.getMilliseconds()).padStart(3, '0');

  const offsetHours = pad(tzo / 60);
  const offsetMinutes = pad(tzo % 60);

  return `${year}-${month}-${day}T${hours}:${minutes}:${seconds}.${ms}${dif}${offsetHours}:${offsetMinutes}`;
}

/** One line under the name linking the two records of a Pekarya converted to Loyalis. */
function ConversionNote({ emp, tab }: { emp: unknown; tab: string }) {
  if (tab === 'blue') {
    const to = readConversionToLink(emp);
    if (!to) return null;
    return (
      <span className="text-[11px] font-semibold text-emerald-700">
        Dialihkan ke Loyalis {to.toEmployeeId} (mulai {conversionPeriodLabel(to.effectivePeriod)})
      </span>
    );
  }
  const from = readConversionFromLink(emp);
  if (!from) return null;
  return (
    <span className="text-[11px] font-semibold text-sky-700">
      Pindahan dari Pekarya {from.fromEmployeeId} (mulai {conversionPeriodLabel(from.effectivePeriod)})
    </span>
  );
}

export default function EmployeesPage() {
  const router = useRouter();
  const { user, profile, loading: authLoading} = useAuth();
  const { employeesLoyalis, employeesBlueCollar, gradeCodesBlue, gradeCodesWhite, loading: contextLoading, refreshData, kepangkatanAllowanceMap } = useDashboardData();
  const isLoyalisAdmin = profile?.role === 'loyalis_admin';
  const canEditEmployees = canEditEmployeeProfiles(profile?.role);
  const loyalisRosterQuery = useEmployeesLoyalis(canEditEmployees);
  const loyalisAdminBlueCollarQuery = useEmployeesBlueCollar(isLoyalisAdmin);
  const pageEmployeesLoyalis = isLoyalisAdmin
    ? loyalisRosterQuery.data ?? EMPTY_EMPLOYEE_LIST
    : employeesLoyalis;
  const pageEmployeesBlueCollar = isLoyalisAdmin
    ? loyalisAdminBlueCollarQuery.data ?? EMPTY_EMPLOYEE_LIST
    : employeesBlueCollar;

  const [activeTab, setActiveTab] = useState('loyalis');
  const [tableViewMode, setTableViewMode] = useState<'default' | 'debug' | 'constant' | 'cuti'>('default');

  // Jatah Cuti view: the balances API is the source of truth for Sisa Cuti.
  // It returns only active, entitled employees the viewer may review, so any
  // other row falls back to the tier entitlement (see annualPaidLeaveTableFigures).
  const leaveAsOfDate = jakartaToday();
  const leaveYear = Number(leaveAsOfDate.slice(0, 4));
  const leaveBalancesQuery = useQuery({
    queryKey: ['employees', 'paid-leave-balances', leaveYear],
    queryFn: () =>
      authenticatedJson<{ employees: LeaveBalanceRow[] }>(
        `/api/payroll/paid-leave/balances?year=${leaveYear}`,
      ),
    enabled: tableViewMode === 'cuti' && !!profile,
  });
  const leaveBalanceById = useMemo(
    () => new Map((leaveBalancesQuery.data?.employees || []).map(row => [row.employeeId, row])),
    [leaveBalancesQuery.data],
  );
  // Leave accrues from Mulai Kerja for all employees (Masa Kerja Mulai Kerja)
  const getLeaveServiceDate = (emp: Record<string, unknown>) =>
    toDateOnly(getEmpStartDate(emp) || getEmpRecognizedDate(emp));
  const getLeaveFigures = (emp: Record<string, unknown>) =>
    annualPaidLeaveTableFigures({
      serviceDate: getLeaveServiceDate(emp),
      year: leaveYear,
      asOfDate: leaveAsOfDate,
      balance: leaveBalanceById.get(getEmpId(emp)),
    });
  const employeeNameById = useMemo(
    () =>
      new Map(
        [...pageEmployeesLoyalis, ...pageEmployeesBlueCollar].map(emp => [getEmpId(emp), getEmpName(emp)]),
      ),
    [pageEmployeesLoyalis, pageEmployeesBlueCollar],
  );

  // Sisa Cuti is edited inline in the Jatah Cuti table, but a keystroke only
  // updates this draft — nothing is sent to the balances API until the user
  // reviews and confirms the whole batch below. The API still requires a
  // reason per write for its own audit trail (see handleConfirmLeaveChanges);
  // this screen has no reason field, so it supplies one itself.
  const [leaveBalanceDrafts, setLeaveBalanceDrafts] = useState<Record<string, string>>({});
  const [isLeaveLogOpen, setIsLeaveLogOpen] = useState(false);
  const [leaveConfirming, setLeaveConfirming] = useState(false);
  const [leaveConfirmError, setLeaveConfirmError] = useState('');

  const pendingLeaveChanges: PendingLeaveChange[] = useMemo(() => {
    return Object.entries(leaveBalanceDrafts).flatMap(([employeeId, raw]) => {
      const row = leaveBalanceById.get(employeeId);
      const trimmed = raw.trim();
      if (!row || trimmed === '') return [];
      const parsed = Number(trimmed);
      if (parsed === row.availableDays) return [];
      return [{
        employeeId,
        employeeName: employeeNameById.get(employeeId) || row.employeeName || employeeId,
        employeeKind: row.employeeKind,
        oldValue: row.availableDays,
        newValue: parsed,
        maxSettableRemainingDays: row.maxSettableRemainingDays,
        revision: row.revision,
        valid: Number.isInteger(parsed) && parsed >= 0 && parsed <= row.maxSettableRemainingDays,
      }];
    });
  }, [leaveBalanceDrafts, leaveBalanceById, employeeNameById]);
  const pendingLeaveById = useMemo(
    () => new Map(pendingLeaveChanges.map(change => [change.employeeId, change])),
    [pendingLeaveChanges],
  );

  const handleResetLeaveDraft = (employeeId: string) => {
    setLeaveBalanceDrafts(prev => {
      const next = { ...prev };
      delete next[employeeId];
      return next;
    });
  };

  const handleClearLeaveChanges = () => {
    setLeaveBalanceDrafts({});
    setLeaveConfirmError('');
    setIsLeaveLogOpen(false);
  };

  const handleConfirmLeaveChanges = async () => {
    if (pendingLeaveChanges.length === 0 || leaveConfirming) return;
    // The balances API requires a reason (8–500 chars) on every write for its
    // own audit trail; this screen has no reason field, so it supplies one.
    const reason = `Perubahan sisa cuti tahun ${leaveYear} via Data Pegawai.`;
    if (pendingLeaveChanges.some(change => !change.valid)) {
      setLeaveConfirmError('Perbaiki nilai yang berwarna merah sebelum mengonfirmasi.');
      return;
    }
    setLeaveConfirming(true);
    setLeaveConfirmError('');
    const outcomes = await Promise.allSettled(
      pendingLeaveChanges.map(change =>
        authenticatedJson('/api/payroll/paid-leave/balances', {
          method: 'POST',
          body: JSON.stringify({
            employeeId: change.employeeId,
            employeeKind: change.employeeKind,
            year: leaveYear,
            remainingDays: change.newValue,
            expectedRevision: change.revision,
            reason,
            requestId: createFinancialRequestId('leave-balance'),
          }),
        }).then(() => change.employeeId),
      ),
    );
    const succeededIds = new Set(
      outcomes
        .filter((outcome): outcome is PromiseFulfilledResult<string> => outcome.status === 'fulfilled')
        .map(outcome => outcome.value),
    );
    const failed = pendingLeaveChanges
      .map((change, idx) => ({ change, outcome: outcomes[idx] }))
      .filter((entry): entry is { change: PendingLeaveChange; outcome: PromiseRejectedResult } =>
        entry.outcome.status === 'rejected',
      );

    setLeaveBalanceDrafts(prev => {
      const next = { ...prev };
      succeededIds.forEach(id => delete next[id]);
      return next;
    });
    await leaveBalancesQuery.refetch();
    setLeaveConfirming(false);

    if (failed.length === 0) {
      setIsLeaveLogOpen(false);
      setMessage({ type: 'success', text: `Sisa cuti ${succeededIds.size} pegawai berhasil diperbarui.` });
    } else {
      setLeaveConfirmError(
        `${succeededIds.size} berhasil, ${failed.length} gagal: ${failed
          .map(({ change, outcome }) => `${change.employeeName} (${outcome.reason instanceof Error ? outcome.reason.message : 'gagal disimpan'})`)
          .join('; ')}`,
      );
    }
  };
  const [employees, setEmployees] = useState<any[]>([]);
  const [localLoading, setLocalLoading] = useState(false);
  const loyalisAdminDataLoading = isLoyalisAdmin &&
    (loyalisRosterQuery.isPending || loyalisAdminBlueCollarQuery.isPending);
  const loading = contextLoading || localLoading || loyalisAdminDataLoading;
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'inactive'>('active');
  const [sortConfig, setSortConfig] = useState<{ key: string; direction: 'asc' | 'desc' | null }>({ key: '', direction: null });

  const handleSort = (key: string) => {
    let direction: 'asc' | 'desc' | null = 'asc';
    if (sortConfig.key === key && sortConfig.direction === 'asc') {
      direction = 'desc';
    } else if (sortConfig.key === key && sortConfig.direction === 'desc') {
      direction = null;
    }
    setSortConfig({ key, direction });
  };

  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const [employeeFormTab, setEmployeeFormTab] = useState<EmployeeFormTab>('identitas');
  const employeeFormBody = useRef<HTMLDivElement>(null);
  const [hasUnsavedBirthDate, setHasUnsavedBirthDate] = useState(false);
  const [isGraduationDialogOpen, setIsGraduationDialogOpen] = useState(false);
  const [focusChildId, setFocusChildId] = useState<string | null>(null);
  const [familyReviewToday, setFamilyReviewToday] = useState(todayInJakarta);
  useEffect(() => {
    const interval = window.setInterval(() => setFamilyReviewToday(todayInJakarta()), 60_000);
    return () => window.clearInterval(interval);
  }, []);
  const pendingGraduations = useMemo(() => pageEmployeesLoyalis
    .filter(getEmpIsActive)
    .flatMap(employee => pendingGraduatedChildren(employee.family_allowance_metrics, familyReviewToday)
      .map(child => ({ employee, ...child })))
    .sort((left, right) => left.graduatedAt.localeCompare(right.graduatedAt) ||
      getEmpName(left.employee).localeCompare(getEmpName(right.employee))),
  [pageEmployeesLoyalis, familyReviewToday]);
  const retirementEmployees = useMemo(() => pageEmployeesLoyalis.map(employee => ({
    id: employee.id || getEmpId(employee),
    name: getEmpName(employee) || 'Nama belum tercatat',
    active: Boolean(getEmpIsActive(employee)),
    type: normalizeLoyalisType(employee.loyalisType),
    nik: employee.personal_info?.nik || employee.nik,
  })), [pageEmployeesLoyalis]);
  const [editingEmployee, setEditingEmployee] = useState<any | null>(null);
  const initialBlueFormDataRef = useRef<any | null>(null);
  const categoryTransferRequestIdRef = useRef<string | null>(null);
  const [categoryEffectiveFrom, setCategoryEffectiveFrom] = useState(currentMonthFirstInJakarta);
  const [replacementEmployeeId, setReplacementEmployeeId] = useState('');
  const satpamTeamsQuery = useSatpamShiftTeams(
    isDialogOpen && activeTab === 'blue' && editingEmployee?.employment?.jobCategory === 'SATPAM',
  );
  const satpamTeams: Array<{ id: string; ketuaShiftId?: string; memberEmployeeIds?: string[] }> =
    satpamTeamsQuery.data || [];
  const editingSatpamTeam = satpamTeams.find((team) =>
    Array.isArray(team.memberEmployeeIds) &&
    team.memberEmployeeIds.includes(getEmpId(editingEmployee || {})),
  );
  const availableSatpamReplacements = pageEmployeesBlueCollar
    .filter((employee) =>
      employee.employment?.jobCategory === 'SATPAM' &&
      employee.employment?.status === 'active' &&
      employee.flags?.isActive !== false &&
      !satpamTeams.some((team: any) =>
        team.ketuaShiftId === getEmpId(employee) ||
        (Array.isArray(team.memberEmployeeIds) && team.memberEmployeeIds.includes(getEmpId(employee))),
      ),
    )
    .sort((left, right) => getEmpName(left).localeCompare(getEmpName(right), 'id'));
  const [saving, setSaving] = useState(false);
  const isSavingRef = useRef(false);
  const structuralPositionsEditedRef = useRef(false);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [isNipyDialogOpen, setIsNipyDialogOpen] = useState(false);
  const [nipyPreview, setNipyPreview] = useState<PekaryaNipyPreview | null>(null);
  const [nipyLoading, setNipyLoading] = useState(false);
  const [nipyApplying, setNipyApplying] = useState(false);
  const [nipyCorrectionEmployee, setNipyCorrectionEmployee] = useState<any | null>(null);
  const [nipyCorrectionReason, setNipyCorrectionReason] = useState('');
  const [nipyCorrecting, setNipyCorrecting] = useState(false);

  // Edit Log States
  const [pendingEdits, setPendingEdits] = useState<PendingEdit[]>([]);
  const [isLogOpen, setIsLogOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);

  // Loyalis Structural Position form states
  const [newPosName, setNewPosName] = useState('');
  const [newPosAllowance, setNewPosAllowance] = useState<number | ''>('');
  const [newPosSatker, setNewPosSatker] = useState('');
  const [showSuggestions, setShowSuggestions] = useState(false);
  const suggestionRef = useRef<HTMLDivElement>(null);
  const [conversionTarget, setConversionTarget] = useState<{ id: string; name: string } | null>(null);
  const [isCustomDept, setIsCustomDept] = useState(false);
  const [customDeptValue, setCustomDeptValue] = useState('');

  // Reference data served from the shared query cache. The functional matrix is
  // the same cache entry the dashboard context already populates, so opening
  // this page costs no extra Firestore reads for it.
  const { data: functionalVersion } = useMatrixActiveVersion('SalaryMatrix_Functional');
  const { data: functionalRows } = useMatrixRows<{ education_level?: string }>(
    'SalaryMatrix_Functional',
    functionalVersion,
  );
  // Loaded independent of the role-gated dashboard-wide context (which only
  // populates for super_admin/finance_verifier) so loyalis_admin can also
  // preview the Kepangkatan impact of a Kredit Kumulatif edit below.
  const { data: kepangkatanVersion } = useMatrixActiveVersion('SalaryMatrix_Kepangkatan');
  const { data: kepangkatanRows } = useMatrixRows<{ credit_score?: number; allowance?: number }>(
    'SalaryMatrix_Kepangkatan',
    kepangkatanVersion,
  );
  const { data: dbPositions = [] } = useJabatanStruktural();
  const { data: departments = [] } = useDepartments();
  const departmentOptions = departments.length > 0 ? departments : FALLBACK_DEPARTMENTS;
  const loyalisGradeOptions =
    gradeCodesWhite && gradeCodesWhite.length > 0 ? gradeCodesWhite : FALLBACK_LOYALIS_GRADES;
  const queryClient = useQueryClient();

  const eduLevels = useMemo(() => {
    const levels = (functionalRows || [])
      .map(row => row.education_level as string)
      .filter(Boolean);
    return Array.from(new Set(levels)).sort();
  }, [functionalRows]);

  // Same matrix shape/lookup DashboardDataContext uses to build its
  // functionalAllowanceMap/kepangkatanAllowanceMap — reused here so the
  // pre-save change log can preview the real Tunjangan Fungsional/Kepangkatan
  // amount a Pendidikan/Beban Kerja/Kredit Kumulatif edit will produce.
  const functionalMatrixForImpact = useMemo(() => {
    const matrix: Record<string, { education_level?: string; base_value: number; functional_tiers: Record<string, number> }> = {};
    (functionalRows || []).forEach((row: any) => {
      matrix[row.id] = {
        education_level: row.education_level,
        base_value: row.base_value || 0,
        functional_tiers: row.functional_tiers || {},
      };
    });
    return matrix;
  }, [functionalRows]);

  const kepangkatanMatrixForImpact = useMemo(() => {
    const matrix: Record<number, number> = {};
    (kepangkatanRows || []).forEach((row: any) => {
      matrix[Number(row.credit_score) || 0] = Number(row.allowance) || 0;
    });
    return matrix;
  }, [kepangkatanRows]);

  // Redirect if unauthorized
  useEffect(() => {
    if (!authLoading && (!user || !canEditEmployees)) {
      router.replace('/login');
    }
  }, [user, canEditEmployees, authLoading, router]);

  // Load pending edits on mount
  useEffect(() => {
    const saved = localStorage.getItem('pending_employee_edits');
    if (saved) {
      try {
        // Rows staged before the diff ignored the KTP must not reach the log or a revert.
        setPendingEdits((JSON.parse(saved) as PendingEdit[])
          .map((edit) => ({ ...edit, changes: withoutKtpChanges(edit.changes) }))
          .filter((edit) => edit.changes.length > 0));
      } catch (e) {
        console.error('Failed to parse pending edits:', e);
      }
    }
  }, []);

  // Handle click outside of structural position suggestions
  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (suggestionRef.current && !suggestionRef.current.contains(event.target as Node)) {
        setShowSuggestions(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, []);

  const currentTab = COLLAR_TABS.find(t => t.key === activeTab)!;
  const canEditNipy = canEditEmployees;

  const resetForm = (tab: string): any => {
    if (tab === 'loyalis') {
      return {
        nipy: '',
        personal_info: { name: '', employee_id_niy: '', nik: '', gender: '', tax_id_npwp: '', status: 'AKTIF', phone: '', email: '' },
        banking_info: { bank_name: 'BSI', account_number: '' },
        employment_profile: { job_role: '', department_unit: '', date_of_hire: '', date_recognized: '', date_exit: '', structural_positions: [] },
        academic_and_tier: { education_level: '', education_code: '', functional_tier: '', level_code: '', base_salary_tier: '' },
        loyalisType: '',
        isDosen: null,
        family_allowance_metrics: { spouse_count: 0, children_sd: 0, children_sltp: 0, children_slta: 0, children_s1: 0, children_s2: 0, children_pt: 0, dependents: [] },
        ziz: { deductionAmount: 0 },
        savings: { deductionAmount: 0 },
        pinlu: { deductionAmount: 0 },
        tht: { deductionAmount: 0 },
        bpjs: { t_bpjs_tk: 0, t_bpjs_kes: 0, deductionAmount: 0 },
        salaryProfile: { tunjanganBeras: 0 },
        kepangkatan: { cummulativeCredit: 0 },
        t_instruksional: 0,
      };
    }
    return {
      nipy: '',
      name: '',
      nik: '',
      gender: '',
      phoneNumber: '',
      email: '',
      collarType: 'blue_collar',
      employment: { status: 'active', jobCategory: 'OTHER', startDate: '', dateRecognized: '', endDate: null },
      salaryProfile: { salaryGradeCode: '', baseSalaryAmount: 0, salaryMatrixVersion: '2026_v1', tunjanganBeras: 0 },
      bankAccount: { bankName: 'BSI', accountNumber: '', accountHolderName: '' },
      bpjs: { allowanceAmount: 0, deductionAmount: 0 },
      deductions: { koperasiRochmad: 0 },
      flags: { isActive: true, isPayrollEligible: true },
    };
  };

  const [formData, setFormData] = useState<FormData>(resetForm('loyalis'));

  const [ktpBusy, setKtpBusy] = useState(false);
  const [ktpPreview, setKtpPreview] = useState<{ employeeId: string; url: string; type: string } | null>(null);
  const ktpPreviewUrl = ktpPreview?.url;
  const ktpDocument: { fileName?: string; uploadedAt?: unknown } | undefined = formData.personal_info?.ktp_document;
  // Frees the scan's object URL when it is replaced or the page unmounts.
  useEffect(() => () => { if (ktpPreviewUrl) URL.revokeObjectURL(ktpPreviewUrl); }, [ktpPreviewUrl]);

  const uploadKtp = async (file: File) => {
    const employeeId = editingEmployee?.id;
    if (!employeeId) return;
    setKtpBusy(true);
    try {
      const body = new window.FormData();
      body.append('employeeId', employeeId);
      body.append('employeeType', activeTab);
      body.append('file', file);
      const result = await authenticatedFormData<{ fileName: string; contentType: string; size: number }>(
        '/api/admin/loyalis-ktp', body,
      );
      setFormData((prev: FormData) => ({
        ...prev,
        personal_info: {
          ...(prev.personal_info || {}),
          ktp_document: {
            fileName: result.fileName, contentType: result.contentType, size: result.size,
            uploadedAt: new Date().toISOString(),
          },
        },
      }));
      setKtpPreview(null);
      setMessage({ type: 'success', text: 'KTP berhasil diunggah.' });
    } catch (error) {
      setMessage({ type: 'error', text: error instanceof Error ? error.message : 'KTP gagal diunggah.' });
    } finally {
      setKtpBusy(false);
    }
  };

  const previewKtp = async () => {
    const employeeId = editingEmployee?.id;
    if (!employeeId || !user) return;
    setKtpBusy(true);
    try {
      const params = new URLSearchParams({ employeeId, employeeType: activeTab });
      const response = await fetch(`/api/admin/loyalis-ktp?${params}`, {
        headers: { Authorization: `Bearer ${await user.getIdToken()}` },
      });
      if (!response.ok) {
        const payload = await response.json().catch(() => null) as { error?: string } | null;
        throw new Error(payload?.error || 'KTP tidak dapat dibuka.');
      }
      const blob = await response.blob();
      setKtpPreview({ employeeId, url: URL.createObjectURL(blob), type: blob.type });
    } catch (error) {
      setMessage({ type: 'error', text: error instanceof Error ? error.message : 'KTP tidak dapat dibuka.' });
    } finally {
      setKtpBusy(false);
    }
  };

  const updateNestedField = (section: string, field: string, value: any) => {
    setFormData((prev: any) => ({
      ...prev,
      [section]: {
        ...(prev[section] || {}),
        [field]: value
      }
    }));
  };

  const updateStructuralPositions = (positions: unknown[]) => {
    structuralPositionsEditedRef.current = true;
    updateNestedField('employment_profile', 'structural_positions', positions);
  };

  // Sync default form data when active tab changes
  useEffect(() => {
    structuralPositionsEditedRef.current = false;
    setFormData(resetForm(activeTab));
  }, [activeTab]);

  // Sync page employees when context data or active tab changes
  useEffect(() => {
    const list = activeTab === 'loyalis' ? pageEmployeesLoyalis : pageEmployeesBlueCollar;
    setEmployees([...list].sort((a, b) => getEmpId(a).localeCompare(getEmpId(b))));
  }, [activeTab, pageEmployeesLoyalis, pageEmployeesBlueCollar]);

  // Sync job_role only after structural positions are explicitly edited. Existing
  // Loyalis records may have a legacy/manual job_role without position entries;
  // opening an edit dialog must not silently clear that value.
  useEffect(() => {
    if (
      activeTab !== 'loyalis' ||
      !isDialogOpen ||
      !structuralPositionsEditedRef.current
    ) {
      return;
    }

    const positions = Array.isArray(formData.employment_profile?.structural_positions)
      ? formData.employment_profile.structural_positions
      : [];
    const sorted = [...positions].sort((a: any, b: any) => (Number(b.allowance) || 0) - (Number(a.allowance) || 0));
    const highestPayingName = sorted[0]?.name || '';

    if (formData.employment_profile?.job_role !== highestPayingName) {
      setFormData((prev: any) => ({
        ...prev,
        employment_profile: {
          ...(prev.employment_profile || {}),
          job_role: highestPayingName
        }
      }));
    }
  }, [formData.employment_profile?.structural_positions, activeTab, isDialogOpen, formData.employment_profile?.job_role]);

  const fetchEmployees = async () => {
    try {
      setLocalLoading(true);
      await Promise.all([
        refreshData(),
        ...(isLoyalisAdmin ? [loyalisRosterQuery.refetch(), loyalisAdminBlueCollarQuery.refetch()] : []),
      ]);
    } catch (err) {
      console.error('Error refreshing employees:', err);
    } finally {
      setLocalLoading(false);
    }
  };

  const loadNipyPreview = async () => {
    setNipyLoading(true);
    try {
      const preview = await authenticatedJson<PekaryaNipyPreview>(
        '/api/admin/attendance-identities/pekarya',
      );
      setNipyPreview(preview);
      return preview;
    } finally {
      setNipyLoading(false);
    }
  };

  const handleOpenNipyGenerator = async () => {
    setMessage(null);
    setIsNipyDialogOpen(true);
    setNipyPreview(null);
    try {
      await loadNipyPreview();
    } catch (error) {
      setMessage({
        type: 'error',
        text:
          error instanceof Error
            ? error.message
            : 'Gagal memuat pratinjau NIPY.',
      });
    }
  };

  const handleApplyNipyPreview = async () => {
    if (!nipyPreview || nipyPreview.summary.pendingWrites < 1) return;
    setNipyApplying(true);
    setMessage(null);
    try {
      const result = await authenticatedJson<{
        issued: number;
        reserved: number;
      }>('/api/admin/attendance-identities/pekarya', {
        method: 'POST',
        body: JSON.stringify({
          operation: 'bulk_apply',
          expectedPreviewHash: nipyPreview.previewHash,
          requestId: createFinancialRequestId('pekarya-nipy-bulk'),
        }),
      });
      await Promise.all([loadNipyPreview(), fetchEmployees()]);
      setMessage({
        type: 'success',
        text: `${result.issued} NIPY diterbitkan dan ${result.reserved} nomor urut direservasi.`,
      });
    } catch (error) {
      setMessage({
        type: 'error',
        text:
          error instanceof Error
            ? error.message
            : 'Penerbitan massal NIPY gagal.',
      });
      await loadNipyPreview().catch(() => undefined);
    } finally {
      setNipyApplying(false);
    }
  };

  const handleReissueNipy = async () => {
    if (!nipyCorrectionEmployee) return;
    if (nipyCorrectionReason.trim().length < 8) {
      setMessage({
        type: 'error',
        text: 'Alasan koreksi NIPY minimal 8 karakter.',
      });
      return;
    }
    setNipyCorrecting(true);
    setMessage(null);
    try {
      const result = await authenticatedJson<{ nipy: string }>(
        '/api/admin/attendance-identities/pekarya',
        {
          method: 'PATCH',
          body: JSON.stringify({
            employeeId: getEmpId(nipyCorrectionEmployee),
            expectedNipy: getEmpNipy(nipyCorrectionEmployee),
            reason: nipyCorrectionReason.trim(),
            requestId: createFinancialRequestId('pekarya-nipy-correction'),
          }),
        },
      );
      setMessage({
        type: 'success',
        text: `NIPY dikoreksi menjadi ${result.nipy}.`,
      });
      setNipyCorrectionEmployee(null);
      setNipyCorrectionReason('');
      await fetchEmployees();
    } catch (error) {
      setMessage({
        type: 'error',
        text:
          error instanceof Error
            ? error.message
            : 'Koreksi NIPY gagal.',
      });
    } finally {
      setNipyCorrecting(false);
    }
  };

  const selectEmployeeFormTab = (value: Tabs.Tab.Value | undefined) => {
    const tab = EMPLOYEE_FORM_TABS.find(tab => tab.value === value);
    if (!tab || tab.value === employeeFormTab) return;
    setEmployeeFormTab(tab.value);
    if (employeeFormBody.current) employeeFormBody.current.scrollTop = 0;
  };

  const handleOpenAdd = () => {
    setEditingEmployee(null);
    setFocusChildId(null);
    structuralPositionsEditedRef.current = false;
    setFormData(resetForm(activeTab));
    setIsCustomDept(false);
    setCustomDeptValue('');
    setHasUnsavedBirthDate(false);
    setIsDialogOpen(true);
  };

  const formatTimestampForInput = (ts: any) => {
    if (!ts) return '';
    if (ts.toDate && typeof ts.toDate === 'function') {
      return ts.toDate().toISOString().split('T')[0];
    }
    if (typeof ts === 'string') return ts.split('T')[0];
    return '';
  };

  const handleOpenEdit = (emp: any, { tab = 'identitas', childId }: {
    tab?: EmployeeFormTab;
    childId?: string;
  } = {}) => {
    const convertedTo = activeTab === 'blue' ? readConversionToLink(emp) : null;
    if (convertedTo) {
      // Reactivating or editing the closed Pekarya record would put the same
      // person on payroll twice; the Loyalis record is the live one.
      setMessage({
        type: 'error',
        text: `${getEmpName(emp)} sudah dialihkan ke Loyalis (${convertedTo.toEmployeeId}). Ubah datanya di tab Loyalis.`,
      });
      return;
    }
    setEditingEmployee(emp);
    selectEmployeeFormTab(tab);
    setCategoryEffectiveFrom(currentMonthFirstInJakarta());
    setReplacementEmployeeId('');
    categoryTransferRequestIdRef.current = null;
    setFocusChildId(childId || null);
    structuralPositionsEditedRef.current = false;
    setIsCustomDept(false);
    setCustomDeptValue('');

    // Preserve the stored structural_positions value. The UI falls back to an
    // empty array for display, while the save path only writes it when edited.
    if (activeTab === 'loyalis') {
      const normalizedLevelCode = emp.academic_and_tier?.level_code
        ? emp.academic_and_tier.level_code.replace(/^Gol\.\s*/i, '').trim()
        : '';
      setFormData({
        ...emp,
        loyalisType: normalizeLoyalisType(emp.loyalisType),
        isDosen: normalizeIsDosen(emp.isDosen),
        academic_and_tier: {
          ...emp.academic_and_tier,
          level_code: normalizedLevelCode,
        },
        employment_profile: {
          ...emp.employment_profile,
          date_of_hire: formatTimestampForInput(emp.employment_profile?.date_of_hire),
          date_recognized: formatTimestampForInput(emp.employment_profile?.date_recognized),
          date_exit: formatTimestampForInput(emp.employment_profile?.date_exit),
        },
        bpjs: {
          t_bpjs_tk: 0,
          t_bpjs_kes: 0,
          deductionAmount: 0,
          ...emp.bpjs
        },
        salaryProfile: {
          tunjanganBeras: 0,
          ...emp.salaryProfile
        },
        kepangkatan: {
          cummulativeCredit: 0,
          ...emp.kepangkatan
        },
      });
    } else {
      const normalizedGradeCode = emp.salaryProfile?.salaryGradeCode
        ? emp.salaryProfile.salaryGradeCode.trim()
        : '';
      const preparedBlueFormData = {
        ...emp,
        employment: {
          status: 'active',
          jobCategory: 'OTHER',
          endDate: null,
          ...emp.employment,
          startDate: formatTimestampForInput(emp.employment?.startDate),
          dateRecognized: formatTimestampForInput(emp.employment?.dateRecognized),
        },
        salaryProfile: {
          ...emp.salaryProfile,
          salaryGradeCode: normalizedGradeCode,
        }
      };
      initialBlueFormDataRef.current = preparedBlueFormData;
      setFormData(preparedBlueFormData);
    }
    setHasUnsavedBirthDate(false);
    setIsDialogOpen(true);
  };

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (isSavingRef.current || hasUnsavedBirthDate) return;
    if (editingEmployee) {
      // Validate the entire employee form, then reveal the field before asking
      // the browser to show its error. BPJS details have their own save action.
      const invalidField = e.currentTarget.querySelector<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(
        '[data-employee-panel]:not([data-employee-panel="bpjs"]) :is(input, select, textarea):invalid',
      );
      if (invalidField) {
        selectEmployeeFormTab(invalidField.closest<HTMLElement>('[data-employee-panel]')?.dataset.employeePanel);
        requestAnimationFrame(() => invalidField.reportValidity());
        return;
      }
    }
    try {
      isSavingRef.current = true;
      setSaving(true);
      setMessage(null);

      if (
        activeTab === 'blue' && editingEmployee &&
        formData.employment?.jobCategory !== editingEmployee.employment?.jobCategory
      ) {
        const otherEdits = getObjectDiff(initialBlueFormDataRef.current, formData)
          .filter((change) => change.field !== 'employment.jobCategory');
        if (otherEdits.length > 0) {
          throw new Error('Simpan perubahan data lain terlebih dahulu. Perpindahan kategori harus disimpan sendiri agar riwayat payroll dan regu tetap konsisten.');
        }
        if (satpamTeamsQuery.isLoading && editingEmployee.employment?.jobCategory === 'SATPAM') {
          throw new Error('Regu Satpam sedang dimuat. Tunggu sebentar lalu simpan ulang.');
        }
        if (satpamTeamsQuery.isError && editingEmployee.employment?.jobCategory === 'SATPAM') {
          throw new Error('Regu Satpam tidak dapat diperiksa. Muat ulang sebelum memindahkan kategori.');
        }
        await authenticatedJson('/api/admin/employee-category-transfers', {
          method: 'POST',
          body: JSON.stringify({
            employeeId: getEmpId(editingEmployee),
            fromCategory: editingEmployee.employment?.jobCategory,
            toCategory: formData.employment?.jobCategory,
            effectiveFrom: categoryEffectiveFrom,
            replacementEmployeeId: replacementEmployeeId || undefined,
            requestId: categoryTransferRequestIdRef.current ||
              (categoryTransferRequestIdRef.current = createFinancialRequestId('category-transfer')),
          }),
        });
        categoryTransferRequestIdRef.current = null;
        setMessage({ type: 'success', text: 'Kategori Pekarya diperbarui. Riwayat payroll dan akun pegawai ikut disesuaikan.' });
        setIsDialogOpen(false);
        await fetchEmployees();
        void satpamTeamsQuery.refetch();
        return;
      }

      let employeeId = editingEmployee ? getEmpId(editingEmployee) : '';
      if (!employeeId) {
        const sorted = [...employees].sort((a, b) => getEmpId(b).localeCompare(getEmpId(a)));
        const lastNum = sorted.length > 0 ? parseInt(getEmpId(sorted[0]).split('_')[1]) : 0;
        employeeId = `${currentTab.prefix}_${String(lastNum + 1).padStart(3, '0')}`;
      }

      let final: any;
      const desiredNipy = normalizeNipy(formData.personal_info?.employee_id_niy);
      const previousNipy = editingEmployee ? getEmpNipy(editingEmployee) : '';
      if (
        activeTab === 'blue' &&
        !editingEmployee &&
        formData.flags?.isActive !== false &&
        !formData.employment?.startDate
      ) {
        throw new Error(
          'Tanggal mulai kerja wajib diisi untuk Pekarya aktif agar NIPY dapat diterbitkan.',
        );
      }

      if (activeTab === 'loyalis') {
        const familyMetrics = formData.family_allowance_metrics || {};
        const spouseCount = Number(familyMetrics.spouse_count);
        if (!Number.isSafeInteger(spouseCount) || spouseCount < 0 || spouseCount > 1) {
          throw new Error('Jumlah pasangan harus 0 atau 1.');
        }
        validateDependentHistory(familyMetrics, todayInJakarta());
        const currentFamilyMetrics = Array.isArray(familyMetrics.dependents)
          ? withCurrentFamilyCounts(familyMetrics, todayInJakarta())
          : familyMetrics;
        const toTimestamp = (dateString: string) => {
          if (!dateString) return null;
          const d = new Date(dateString);
          return isNaN(d.getTime()) ? null : Timestamp.fromDate(d);
        };

        const employmentProfile = formData.employment_profile || {};
        const hasJobRole = Object.prototype.hasOwnProperty.call(employmentProfile, 'job_role');
        const hasEmployeeIdNiy = Object.prototype.hasOwnProperty.call(
          formData.personal_info || {},
          'employee_id_niy',
        );
        const hasTInstruksional = Object.prototype.hasOwnProperty.call(formData, 't_instruksional');
        const normalizedTInstruksional = formData.t_instruksional === undefined
          ? undefined
          : formData.t_instruksional === null
            ? null
            : Number(formData.t_instruksional) || 0;
        const employeeIdNiy = editingEmployee && desiredNipy === previousNipy
          ? formData.personal_info?.employee_id_niy
          : desiredNipy || null;

        final = {
          ...formData,
          loyalisType: normalizeLoyalisType(formData.loyalisType) || null,
          isDosen: normalizeIsDosen(formData.isDosen),
          personal_info: {
            ...withoutKtpDocument(formData.personal_info),
            name: formData.personal_info?.name || '',
            ...(hasEmployeeIdNiy ? { employee_id_niy: employeeIdNiy ?? null } : {}),
            nik: formData.personal_info?.nik || null,
            gender: formData.personal_info?.gender || deriveGenderFromNik(formData.personal_info?.nik) || null,
            tax_id_npwp: formData.personal_info?.tax_id_npwp || null,
            status: formData.personal_info?.status || 'AKTIF',
            phone: formData.personal_info?.phone || '',
            email: formData.personal_info?.email || '',
          },
          gender: formData.personal_info?.gender || deriveGenderFromNik(formData.personal_info?.nik) || null,
          banking_info: {
            ...(formData.banking_info || {}),
            bank_name: formData.banking_info?.bank_name || null,
            account_number: formData.banking_info?.account_number || null,
          },
          employment_profile: {
            ...employmentProfile,
            ...(hasJobRole ? { job_role: employmentProfile.job_role || null } : {}),
            department_unit: isCustomDept ? customDeptValue.trim().toUpperCase() : (formData.employment_profile?.department_unit || null),
            date_of_hire: toTimestamp(formData.employment_profile?.date_of_hire || ''),
            date_recognized: toTimestamp(formData.employment_profile?.date_recognized || ''),
            date_exit: toTimestamp(formData.employment_profile?.date_exit || ''),
            ...(structuralPositionsEditedRef.current
              ? {
                  structural_positions: Array.isArray(employmentProfile.structural_positions)
                    ? employmentProfile.structural_positions
                    : [],
                }
              : {}),
          },
          academic_and_tier: {
            ...(formData.academic_and_tier || {}),
            education_level: formData.academic_and_tier?.education_level || null,
            education_code: formData.academic_and_tier?.education_code !== undefined && formData.academic_and_tier?.education_code !== '' ? Number(formData.academic_and_tier.education_code) : null,
            functional_tier: formData.academic_and_tier?.functional_tier !== undefined && formData.academic_and_tier?.functional_tier !== '' ? Number(formData.academic_and_tier.functional_tier) : null,
            level_code: formData.academic_and_tier?.level_code || null,
            base_salary_tier: formData.academic_and_tier?.base_salary_tier !== undefined && formData.academic_and_tier?.base_salary_tier !== '' ? Number(formData.academic_and_tier.base_salary_tier) : null,
          },
          family_allowance_metrics: {
            ...currentFamilyMetrics,
            spouse_count: spouseCount,
            children_sd: Number(currentFamilyMetrics.children_sd) || 0,
            children_sltp: Number(currentFamilyMetrics.children_sltp) || 0,
            children_slta: Number(currentFamilyMetrics.children_slta) || 0,
            children_pt: Number(currentFamilyMetrics.children_pt) || 0,
          },
          ziz: {
            ...(formData.ziz || {}),
            deductionAmount: Number(formData.ziz?.deductionAmount) || 0,
          },
          savings: {
            ...(formData.savings || {}),
            deductionAmount: Number(formData.savings?.deductionAmount) || 0,
          },
          pinlu: {
            ...(formData.pinlu || {}),
            deductionAmount: Number(formData.pinlu?.deductionAmount) || 0,
          },
          tht: {
            ...(formData.tht || {}),
            deductionAmount: Number(formData.tht?.deductionAmount) || 0,
          },
          bpjs: {
            ...(formData.bpjs || {}),
            t_bpjs_tk: Number(formData.bpjs?.t_bpjs_tk) || 0,
            t_bpjs_kes: Number(formData.bpjs?.t_bpjs_kes) || 0,
            deductionAmount: Number(formData.bpjs?.deductionAmount) || 0,
          },
          salaryProfile: {
            ...(formData.salaryProfile || {}),
            tunjanganBeras: Number(formData.salaryProfile?.tunjanganBeras) || 0,
          },
          kepangkatan: {
            ...(formData.kepangkatan || {}),
            cummulativeCredit: Number(formData.kepangkatan?.cummulativeCredit) || 0,
          },
          ...(hasTInstruksional && normalizedTInstruksional !== undefined
            ? { t_instruksional: normalizedTInstruksional }
            : {}),
          ...(formData.t_developer !== undefined
            ? { t_developer: developerAllowanceAmount(formData.t_developer) }
            : {}),
          koperasiUserId: formData.koperasiUserId !== undefined ? formData.koperasiUserId : null,
          koperasiAuthUid: formData.koperasiAuthUid !== undefined ? formData.koperasiAuthUid : null,
          audit: {
            ...(formData.audit || {}),
            updatedAt: serverTimestamp(),
            ...(editingEmployee ? {} : { createdAt: serverTimestamp(), sourceFile: 'Web Dashboard' }),
          }
        };
      } else {
        // nipy/nipyAssignment are kept in `final` here — even though they must
        // never reach the actual write payload below — so the diff/audit log
        // compares against what this profile write will really do. Stripping
        // them at this point instead made every save of an existing Pekarya
        // employee's profile log a false "NIPY deleted" entry, since the diff
        // (below) had nothing to compare their real value against.
        final = {
          ...formData,
          gender: formData.gender || deriveGenderFromNik(formData.nik) || null,
          employeeId,
          collarType: 'blue_collar',
          employment: {
            ...(formData.employment || {}),
            status: formData.flags?.isActive === false ? 'inactive' : 'active',
          },
          bankAccount: {
            accountHolderName: formData.name || '',
            ...(formData.bankAccount || {}),
          },
          flags: {
            ...(formData.flags || {}),
            isActive: formData.flags?.isActive ?? true,
            isPayrollEligible: formData.flags?.isActive ?? true,
          },
          audit: {
            ...(formData.audit || {}),
            updatedAt: serverTimestamp(),
            ...(editingEmployee ? {} : { createdAt: serverTimestamp(), sourceFile: 'Web Dashboard' }),
          },
        };
      }

      let changedFields: string[] = [];
      if (editingEmployee) {
        const rawDiffs: FieldChange[] = getObjectDiff(editingEmployee, final)
          .filter(diff => !diff.field.startsWith('family_allowance_metrics.dependents'));
        rawDiffs.push(...familyDependentDiffs(
          editingEmployee.family_allowance_metrics,
          final.family_allowance_metrics,
        ));
        const diffs = isLoyalisAdmin ? redactStructuralPositionDiffs(rawDiffs, editingEmployee, final) : rawDiffs;
        changedFields = diffs.map(diff => diff.field);
        // Loyalis-only: point out changes to a field whose money shows up under a
        // differently-named earning (e.g. Pendidikan -> Tunjangan Fungsional), since
        // that earning won't otherwise get its own diff row. Tunjangan Fungsional and
        // Kepangkatan are cheap, direct matrix lookups, so those two also get a real
        // old/new rupiah figure; the rest (Gaji Pokok and its dependents, Tunjangan
        // Keluarga, Tunjangan Struktural) only get a "check this" flag, since computing
        // their real amount would mean duplicating the years-of-service/matrix-banding
        // gapok formula outside its one real implementation.
        if (activeTab === 'loyalis') {
          const oldFungsional = matchFunctionalAllowance(
            editingEmployee.academic_and_tier?.education_level,
            editingEmployee.academic_and_tier?.functional_tier,
            functionalMatrixForImpact,
          );
          const newFungsional = matchFunctionalAllowance(
            final.academic_and_tier?.education_level,
            final.academic_and_tier?.functional_tier,
            functionalMatrixForImpact,
          );
          const oldKepangkatan = kepangkatanMatrixForImpact[Number(editingEmployee.kepangkatan?.cummulativeCredit) || 0] || 0;
          const newKepangkatan = kepangkatanMatrixForImpact[Number(final.kepangkatan?.cummulativeCredit) || 0] || 0;

          let fungsionalAttached = false;
          diffs.forEach(diff => {
            const payImpact = getPayImpactLabels(diff.field);
            if (payImpact.length === 0) return;

            if (diff.field === 'academic_and_tier.education_level' || diff.field === 'academic_and_tier.functional_tier') {
              if (oldFungsional === newFungsional) return; // resolved amount didn't actually move
              diff.payImpact = payImpact;
              if (!fungsionalAttached) {
                diff.payImpactAmount = { label: 'Tunjangan Fungsional', oldValue: oldFungsional, newValue: newFungsional };
                fungsionalAttached = true;
              }
              return;
            }

            if (diff.field === 'kepangkatan.cummulativeCredit') {
              if (oldKepangkatan === newKepangkatan) return;
              diff.payImpact = payImpact;
              diff.payImpactAmount = { label: 'Kepangkatan', oldValue: oldKepangkatan, newValue: newKepangkatan };
              return;
            }

            diff.payImpact = payImpact;
          });
        }
        if (diffs.length > 0) {
          const pendingChange: PendingEdit = {
            employeeId,
            name: getEmpName(editingEmployee),
            tab: activeTab,
            timestamp: getLocalISOString(),
            changes: diffs
          };
          // Firestore rejects undefined in EmpEditLog, so a missing snapshot leaves the key out.
          if (activeTab === 'loyalis') {
            const dependents = arraySnapshot(
              editingEmployee.family_allowance_metrics?.dependents,
              final.family_allowance_metrics?.dependents,
            );
            const positions = arraySnapshot(
              editingEmployee.employment_profile?.structural_positions,
              final.employment_profile?.structural_positions,
            );
            if (dependents) pendingChange.dependentsSnapshot = dependents;
            if (positions) pendingChange.positionsSnapshot = positions;
          }
          setPendingEdits(prev => {
            const existingIndex = prev.findIndex(item => item.employeeId === employeeId);
            let updated: PendingEdit[];

            if (existingIndex > -1) {
              const existingEdit = prev[existingIndex];
              const mergedChanges = [...existingEdit.changes];

              pendingChange.changes.forEach(newChange => {
                const existingChangeIndex = mergedChanges.findIndex(c => c.field === newChange.field);

                if (existingChangeIndex > -1) {
                  const existingChange = mergedChanges[existingChangeIndex];
                  existingChange.newValue = newChange.newValue;

                  if (existingChange.oldValue === existingChange.newValue) {
                    mergedChanges.splice(existingChangeIndex, 1);
                  }
                } else {
                  mergedChanges.push(newChange);
                }
              });

              if (mergedChanges.length > 0) {
                const { dependentsSnapshot: _dependents, positionsSnapshot: _positions, ...staged } = existingEdit;
                const dependents = mergeArraySnapshot('dependentsSnapshot', existingEdit, pendingChange.dependentsSnapshot);
                const positions = mergeArraySnapshot('positionsSnapshot', existingEdit, pendingChange.positionsSnapshot);
                updated = [...prev];
                updated[existingIndex] = {
                  ...staged,
                  ...(dependents ? { dependentsSnapshot: dependents } : {}),
                  ...(positions ? { positionsSnapshot: positions } : {}),
                  changes: mergedChanges,
                  timestamp: pendingChange.timestamp
                };
              } else {
                updated = prev.filter((_, idx) => idx !== existingIndex);
              }
            } else {
              updated = [...prev, pendingChange];
            }

            localStorage.setItem('pending_employee_edits', JSON.stringify(updated));
            return updated;
          });
        }
      }

      // NIPY is protected from direct client writes by Firestore rules. Keep
      // the existing protected values in the normal profile write, then let
      // the audited identity endpoint update the NIPY and its index atomically.
      // `final` above still carries the real nipy/nipyAssignment (needed for
      // an accurate diff); only the write payload built here omits them, so
      // the merge below leaves whatever is already in Firestore untouched.
      let employeeWritePayload = final;
      if (activeTab === 'loyalis') {
        const { nipy: _nipy, ...loyalisPayload } = final;
        employeeWritePayload = {
          ...loyalisPayload,
          personal_info: {
            ...loyalisPayload.personal_info,
            employee_id_niy: editingEmployee
              ? editingEmployee.personal_info?.employee_id_niy ?? null
              : null,
          },
        };
        if (editingEmployee && final.t_developer === editingEmployee.t_developer) {
          delete employeeWritePayload.t_developer;
        }
      } else {
        const { nipy: _nipy, nipyAssignment: _nipyAssignment, ...blueCollarPayload } = final;
        employeeWritePayload = { ...blueCollarPayload };
        if (blueCollarPayload.personal_info) {
          const personalInfo = withoutKtpDocument(blueCollarPayload.personal_info);
          if (Object.keys(personalInfo).length) employeeWritePayload.personal_info = personalInfo;
          else delete employeeWritePayload.personal_info;
        }
      }

      // Cooperative identities are server-owned. Omitting them also avoids a
      // stale employee form overwriting a link just changed by Super Admin.
      delete employeeWritePayload.koperasiAuthUid;
      delete employeeWritePayload.koperasiUserId;

      // Save lifecycle evidence atomically with the profile, using the latest
      // audit rather than the copy in a potentially stale form.
      const employeeDocRef = doc(db, currentTab.collection, employeeId);
      const lifecycleEventId = createFinancialRequestId('employee-status');
      if (!user) throw new Error('Sesi pengguna tidak tersedia. Silakan masuk kembali.');
      await runTransaction(db, async (transaction) => {
        const latest = await transaction.get(employeeDocRef);
        if (!editingEmployee && latest.exists()) {
          throw new Error(`ID ${employeeId} baru saja dipakai data lain. Muat ulang daftar lalu simpan kembali.`);
        }
        if (editingEmployee && (!latest.exists() ||
            employeeIsActive(currentTab.collection, latest.data()) !== employeeIsActive(currentTab.collection, editingEmployee))) {
          throw new Error('Status pegawai telah berubah. Muat ulang data sebelum menyimpan.');
        }
        if (activeTab === 'loyalis' && editingEmployee && employeeWritePayload.t_developer !== undefined &&
            latest.data()?.t_developer !== editingEmployee.t_developer) {
          throw new Error(`${DEVELOPER_ALLOWANCE_LABEL} telah berubah. Muat ulang data sebelum menyimpan.`);
        }
        if (activeTab === 'blue' && editingEmployee && (
            latest.data()?.employment?.jobCategory !== editingEmployee.employment?.jobCategory ||
            JSON.stringify(latest.data()?.employment?.jobCategoryHistory || []) !==
              JSON.stringify(editingEmployee.employment?.jobCategoryHistory || []))) {
          throw new Error('Kategori atau riwayat Pekarya telah berubah. Muat ulang data sebelum menyimpan.');
        }
        transaction.set(employeeDocRef, {
          ...employeeWritePayload,
          audit: employeeLifecycleAudit({
            collection: currentTab.collection,
            before: latest.data(),
            patch: employeeWritePayload,
            timestamp: serverTimestamp(),
            actorUid: user.uid,
            eventId: lifecycleEventId,
          }),
        }, { merge: true });
      });
      let koperasiBankNote = '';
      if (editingEmployee?.koperasiAuthUid || editingEmployee?.koperasiUserId) {
        const collectionName = currentTab.collection as KoperasiEmployeeCollection;
        if (bankDetailsDiffer(sakuBankDetails(editingEmployee, collectionName), sakuBankDetails(final, collectionName))) {
          try {
            const sync = await authenticatedJson<{ skipped: unknown[] }>(
              '/api/admin/koperasi-members/bank-sync',
              { method: 'POST', body: JSON.stringify({ employeeId, requestId: createFinancialRequestId('koperasi-bank') }) },
            );
            if (sync.skipped.length) koperasiBankNote = ' Rekening Koperasi belum disamakan karena data rekening atau tautan belum lengkap.';
          } catch (error) {
            console.error('Rekening Koperasi belum tersinkron:', error);
            koperasiBankNote = ' Data pegawai tersimpan, tetapi rekening Koperasi belum tersinkron. Gunakan Samakan rekening di halaman Koperasi.';
          }
        }
      }

      if (activeTab === 'loyalis' && desiredNipy !== previousNipy) {
        await authenticatedJson('/api/admin/attendance-identities', {
          method: 'PATCH',
          body: JSON.stringify({
            employeeId,
            employeeCollection: currentTab.collection,
            nipy: desiredNipy,
            requestId: createFinancialRequestId('employee-nipy'),
          }),
        });
      } else if (
        activeTab === 'blue' &&
        !previousNipy &&
        formData.flags?.isActive !== false &&
        formData.employment?.startDate
      ) {
        await authenticatedJson(
          '/api/admin/attendance-identities/pekarya',
          {
            method: 'POST',
            body: JSON.stringify({
              operation: 'generate_one',
              employeeId,
              requestId: createFinancialRequestId('pekarya-nipy'),
            }),
          },
        );
      }

      if (activeTab === 'loyalis' && isCustomDept && customDeptValue.trim()) {
        const newDept = customDeptValue.trim().toUpperCase();
        if (!departments.includes(newDept)) {
          const updatedList = [...departments, newDept].sort();
          // Write first, then seed the cache, so a failed write does not leave a
          // department in the cached list that does not exist in Firestore.
          try {
            await setDoc(doc(db, 'Settings', 'departments'), { list: updatedList });
            queryClient.setQueryData(referenceKeys.departments(), updatedList);
          } catch (e) {
            console.error('Failed to update Settings/departments:', e);
          }
        }
      }

      // Push the edit onto any draft slip in an open period. Amounts are
      // derived server-side from the profile, so this call carries none.
      let propagationNote = '';
      if (editingEmployee && changedFields.length > 0) {
        try {
          const propagation = await updateProfileDraftSlips(employeeId, changedFields);
          propagationNote = describePropagation(propagation.results);
        } catch (propagationErr) {
          console.error('Gagal menerapkan perubahan ke slip gaji:', propagationErr);
          propagationNote =
            ' Namun slip gaji belum diperbarui — buka Payroll › Refresh Massal.';
        }
      }

      setMessage({
        type: 'success',
        text: `Karyawan ${editingEmployee ? 'diperbarui' : 'ditambahkan'}!${propagationNote}${koperasiBankNote}`,
      });
      setIsDialogOpen(false);
      fetchEmployees();
    } catch (err) {
      console.error('Error saving employee:', err);
      setMessage({
        type: 'error',
        text:
          err instanceof Error
            ? err.message
            : 'Gagal menyimpan data.',
      });
    } finally {
      isSavingRef.current = false;
      setSaving(false);
    }
  };

  const handleDelete = async (employeeId: string) => {
    void employeeId;
    setMessage({
      type: 'error',
      text: 'Penghapusan karyawan dinonaktifkan agar riwayat payroll tetap utuh. Ubah status ke nonaktif.',
    });
  };

  const handleConfirmChanges = async () => {
    if (pendingEdits.length === 0 || isSavingRef.current) return;
    try {
      isSavingRef.current = true;
      setConfirming(true);
      const logPayload = {
        operatorEmail: user?.email || 'Unknown Operator',
        operatorName: profile?.displayName || user?.displayName || 'Administrator',
        timestamp: serverTimestamp(),
        createdAt: getLocalISOString(),
        editsCount: pendingEdits.length,
        // The positions snapshot carries allowances, which the names-only rows of
        // Admin Karyawan leave out on purpose. It is only needed for a revert.
        edits: pendingEdits.map(({ positionsSnapshot: _positions, ...edit }) => edit)
      };

      await addDoc(collection(db, 'EmpEditLog'), logPayload);

      setPendingEdits([]);
      localStorage.removeItem('pending_employee_edits');
      setIsLogOpen(false);
      setMessage({ type: 'success', text: 'Perubahan berhasil dikonfirmasi & dicatat ke EmpEditLog!' });
    } catch (err) {
      console.error('Error writing edit log:', err);
      setMessage({ type: 'error', text: 'Gagal menulis log ke EmpEditLog.' });
    } finally {
      isSavingRef.current = false;
      setConfirming(false);
    }
  };

  const handleClearChanges = async () => {
    if (!confirm('Apakah Anda yakin ingin membatalkan dan mengembalikan (revert) seluruh perubahan data pegawai di sesi ini?')) return;
    try {
      setLocalLoading(true);

      let bankSyncFailures = 0;
      let slipSyncFailed = false;
      let slipBlocked = false;
      // Edits whose dependent history could not be restored stay staged.
      const unreverted: PendingEdit[] = [];
      // Revert each pending edit in Firestore
      for (const edit of pendingEdits) {
        const collectionName = edit.tab === 'loyalis' ? 'Employees_Loyalis' : 'Employees_BlueCollar';
        const docRef = doc(db, collectionName, edit.employeeId);
        const lifecycleEventId = createFinancialRequestId('employee-status-revert');
        if (!user) throw new Error('Sesi pengguna tidak tersedia. Silakan masuk kembali.');
        const plan = await runTransaction(db, async transaction => {
          const latest = await transaction.get(docRef);
          if (!latest.exists()) throw new Error('Data pegawai tidak ditemukan. Muat ulang daftar.');
          const plan = planRevert(edit, {
            dependentsSnapshot: latest.data().family_allowance_metrics?.dependents,
            positionsSnapshot: latest.data().employment_profile?.structural_positions,
          });
          if (plan.apply.length === 0 && plan.restore.length === 0) return plan;
          const revertPayload = buildRevertPayload(plan, {
            date: date => Timestamp.fromDate(date), removeField: () => deleteField(),
          });
          delete revertPayload.koperasiAuthUid;
          delete revertPayload.koperasiUserId;
          transaction.set(docRef, {
            ...revertPayload,
            audit: employeeLifecycleAudit({
              collection: collectionName, before: latest.data(), patch: revertPayload,
              timestamp: serverTimestamp(), actorUid: user.uid, eventId: lifecycleEventId,
            }),
          }, { merge: true });
          return plan;
        });
        if (plan.held.length > 0) unreverted.push({ ...edit, changes: plan.held });
        // Draft slips took the edit when it was saved, so they take the revert too.
        const changedFields = [...plan.apply, ...plan.restore].map(change => change.field);
        if (changedFields.length > 0) {
          try {
            const { results } = await updateProfileDraftSlips(edit.employeeId, changedFields);
            if (results.some(r => r.outcome === 'blocked_status' || r.outcome === 'immutable')) slipBlocked = true;
          } catch (propagationErr) {
            console.error('Gagal menerapkan pembatalan ke slip gaji:', propagationErr);
            slipSyncFailed = true;
          }
        }
        if (plan.apply.some(change => /^(banking_info|bankAccount)\./.test(change.field))) {
          try {
            const employee = (await getDocFromServer(docRef)).data();
            if (employee?.koperasiAuthUid || employee?.koperasiUserId) {
              const sync = await authenticatedJson<{ skipped: unknown[] }>('/api/admin/koperasi-members/bank-sync', {
                method: 'POST', body: JSON.stringify({ employeeId: edit.employeeId, requestId: createFinancialRequestId('koperasi-bank-revert') }),
              });
              if (sync.skipped.length) bankSyncFailures += 1;
            }
          } catch { bankSyncFailures += 1; }
        }

      }

      setPendingEdits(unreverted);
      if (unreverted.length > 0) {
        localStorage.setItem('pending_employee_edits', JSON.stringify(unreverted));
      } else {
        localStorage.removeItem('pending_employee_edits');
      }
      setIsLogOpen(false);

      await fetchEmployees();

      const bankNote = bankSyncFailures
        ? ' Sebagian rekening Koperasi belum tersinkron. Gunakan Samakan rekening di halaman Koperasi.'
        : '';
      const payrollNote = (slipSyncFailed
        ? ' Slip gaji belum diperbarui. Gunakan Refresh Massal di halaman Payroll.'
        : '') + (slipBlocked
        ? ' Slip yang sudah diverifikasi/dikunci tidak diubah — ditandai untuk ditinjau Badan Keuangan.'
        : '');
      if (unreverted.length > 0) {
        const names = unreverted.map(edit => edit.name).join(', ');
        setMessage({
          type: 'error',
          text: `Riwayat tanggungan atau jabatan struktural ${names} tidak dikembalikan karena data sebelumnya tidak tersimpan atau sudah berubah. Perbaiki lewat formulir pegawai bila perlu, lalu tekan Konfirmasi. Perubahan lain sudah dibatalkan.${bankNote}${payrollNote}`,
        });
      } else {
        setMessage({ type: 'success', text: `Seluruh perubahan berhasil dibatalkan dan dikembalikan (revert)!${bankNote}${payrollNote}` });
      }
    } catch (err) {
      console.error('Error reverting changes:', err);
      setMessage({ type: 'error', text: 'Gagal membatalkan dan mengembalikan perubahan.' });
    } finally {
      setLocalLoading(false);
    }
  };

  const getFilteredAndSortedEmployees = () => {
    let list = employees.filter(emp => {
      if (statusFilter === 'active' && !getEmpIsActive(emp)) return false;
      if (statusFilter === 'inactive' && getEmpIsActive(emp)) return false;
      const name = getEmpName(emp);
      const nik = getEmpNikOrNiy(emp);
      const nipy = getEmpNipy(emp);
      const id = getEmpId(emp);
      return (
        name.toLowerCase().includes(searchQuery.toLowerCase()) ||
        (nik && String(nik).includes(searchQuery)) ||
        (nipy && nipy.includes(searchQuery.toUpperCase())) ||
        id.includes(searchQuery)
      );
    });

    if (!sortConfig.key || !sortConfig.direction) {
      return list;
    }

    return [...list].sort((a, b) => {
      let aVal: any;
      let bVal: any;

      switch (sortConfig.key) {
        case 'id':
          aVal = getEmpId(a);
          bVal = getEmpId(b);
          break;
        case 'name':
          aVal = getEmpName(a).toLowerCase();
          bVal = getEmpName(b).toLowerCase();
          break;
        case 'category':
          aVal = getEmpCategory(a).toLowerCase();
          bVal = getEmpCategory(b).toLowerCase();
          break;
        case 'grade':
          aVal = getEmpGrade(a).toLowerCase();
          bVal = getEmpGrade(b).toLowerCase();
          break;
        case 'status':
          aVal = getEmpIsActive(a) ? 1 : 0;
          bVal = getEmpIsActive(b) ? 1 : 0;
          break;
        case 'startDate': {
          const aDateStr = getEmpStartDate(a);
          const bDateStr = getEmpStartDate(b);
          aVal = aDateStr ? new Date(aDateStr).getTime() : 0;
          bVal = bDateStr ? new Date(bDateStr).getTime() : 0;
          break;
        }
        case 'masaKerjaMulai':
        case 'masaKerja': {
          const aDateStr = getEmpStartDate(a);
          const bDateStr = getEmpStartDate(b);
          const aTime = aDateStr ? new Date(aDateStr).getTime() : 0;
          const bTime = bDateStr ? new Date(bDateStr).getTime() : 0;
          aVal = aTime ? -aTime : -Infinity;
          bVal = bTime ? -bTime : -Infinity;
          break;
        }
        case 'recognizedDate': {
          const aDateStr = getEmpRecognizedDate(a);
          const bDateStr = getEmpRecognizedDate(b);
          aVal = aDateStr ? new Date(aDateStr).getTime() : 0;
          bVal = bDateStr ? new Date(bDateStr).getTime() : 0;
          break;
        }
        case 'masaKerjaDiakui': {
          const aDateStr = getEmpRecognizedDate(a);
          const bDateStr = getEmpRecognizedDate(b);
          const aTime = aDateStr ? new Date(aDateStr).getTime() : 0;
          const bTime = bDateStr ? new Date(bDateStr).getTime() : 0;
          aVal = aTime ? -aTime : -Infinity;
          bVal = bTime ? -bTime : -Infinity;
          break;
        }
        case 'leaveEntitlement':
          aVal = getLeaveFigures(a).entitlementDays ?? -1;
          bVal = getLeaveFigures(b).entitlementDays ?? -1;
          break;
        case 'leaveRemaining':
          aVal = getLeaveFigures(a).remainingDays ?? -1;
          bVal = getLeaveFigures(b).remainingDays ?? -1;
          break;
        case 't_bpjs_tk':
          aVal = a.bpjs?.t_bpjs_tk || 0;
          bVal = b.bpjs?.t_bpjs_tk || 0;
          break;
        case 't_bpjs_kes':
          aVal = a.bpjs?.t_bpjs_kes || 0;
          bVal = b.bpjs?.t_bpjs_kes || 0;
          break;
        case 't_beras':
          aVal = a.salaryProfile?.tunjanganBeras || 0;
          bVal = b.salaryProfile?.tunjanganBeras || 0;
          break;
        case 'bpjs_pekarya':
          aVal = a.bpjs?.allowanceAmount || 0;
          bVal = b.bpjs?.allowanceAmount || 0;
          break;
        case 'pot_bpjs':
          aVal = a.bpjs?.deductionAmount || 0;
          bVal = b.bpjs?.deductionAmount || 0;
          break;
        case 't_jabatan':
          aVal = (a.employment_profile?.structural_positions || []).reduce((sum: number, pos: any) => sum + (Number(pos.allowance) || 0), 0);
          bVal = (b.employment_profile?.structural_positions || []).reduce((sum: number, pos: any) => sum + (Number(pos.allowance) || 0), 0);
          break;
        case 't_kepangkatan':
          aVal = kepangkatanAllowanceMap[a.id] || 0;
          bVal = kepangkatanAllowanceMap[b.id] || 0;
          break;
        case 't_instruksional':
          aVal = a.t_instruksional || 0;
          bVal = b.t_instruksional || 0;
          break;
        case 't_developer':
          aVal = developerAllowanceAmount(a.t_developer);
          bVal = developerAllowanceAmount(b.t_developer);
          break;
        case 'pot_tabungan':
          aVal = a.savings?.deductionAmount || 0;
          bVal = b.savings?.deductionAmount || 0;
          break;
        case 'zis':
          aVal = a.ziz?.deductionAmount || 0;
          bVal = b.ziz?.deductionAmount || 0;
          break;
        case 'pot_bni':
          aVal = a.tht?.deductionAmount || 0;
          bVal = b.tht?.deductionAmount || 0;
          break;
        case 'pot_pinlu':
          aVal = a.pinlu?.deductionAmount || 0;
          bVal = b.pinlu?.deductionAmount || 0;
          break;
        default:
          return 0;
      }

      if (aVal < bVal) return sortConfig.direction === 'asc' ? -1 : 1;
      if (aVal > bVal) return sortConfig.direction === 'asc' ? 1 : -1;
      return 0;
    });
  };

  const filtered = getFilteredAndSortedEmployees();

  const getSortedDebugRows = (debugRows: any[]) => {
    if (!sortConfig.key || !sortConfig.direction) return debugRows;

    return [...debugRows].sort((a, b) => {
      let aVal: any;
      let bVal: any;

      switch (sortConfig.key) {
        case 'id':
          aVal = getEmpId(a);
          bVal = getEmpId(b);
          break;
        case 'name':
          aVal = getEmpName(a).toLowerCase();
          bVal = getEmpName(b).toLowerCase();
          break;
        case 'debugJabatan':
          aVal = (a.debugJabatan || '').toLowerCase();
          bVal = (b.debugJabatan || '').toLowerCase();
          break;
        case 'debugSatker':
          aVal = (a.debugSatker || '').toLowerCase();
          bVal = (b.debugSatker || '').toLowerCase();
          break;
        case 'debugTunjangan':
          aVal = a.debugTunjangan || 0;
          bVal = b.debugTunjangan || 0;
          break;
        default:
          return 0;
      }

      if (aVal < bVal) return sortConfig.direction === 'asc' ? -1 : 1;
      if (aVal > bVal) return sortConfig.direction === 'asc' ? 1 : -1;
      return 0;
    });
  };

  const handleExportExcel = () => {
    if (filtered.length === 0) {
      alert('Tidak ada data pegawai yang dapat diexport.');
      return;
    }

    let exportData: any[] = [];

    if (activeTab === 'loyalis') {
      exportData = filtered.map(emp => {
        const metrics = eligibleFamilyMetrics(emp.family_allowance_metrics, todayInJakarta());
        return {
          'ID Pegawai': getEmpId(emp),
          'Nama Lengkap': getEmpName(emp),
          'NIK': emp.personal_info?.nik ? String(emp.personal_info.nik) : '',
          'NIPY / NIY Presensi': getEmpNipy(emp),
          'NPWP': emp.personal_info?.tax_id_npwp || '',
          'Status': getEmpIsActive(emp) ? 'Aktif' : 'Non-Aktif',
          'Nomor Telepon': emp.personal_info?.phone || '',
          'Email': emp.personal_info?.email || '',
          'Jabatan': getEmpCategory(emp),
          'Departemen/Unit': emp.employment_profile?.department_unit || '',
          ...(isLoyalisAdmin ? {} : { 'Golongan / Level': getEmpGrade(emp) }),
          'Mulai Kerja': getEmpStartDate(emp),
          'Masa Kerja (Mulai Kerja)': getEmpMasaKerjaMulai(emp),
          'Tgl Diakui': getEmpRecognizedDate(emp),
          'Masa Kerja (Tgl Diakui)': getEmpMasaKerjaDiakui(emp),
          'Nama Bank': emp.banking_info?.bank_name || '',
          'Nomor Rekening': emp.banking_info?.account_number || '',
          'Pendidikan': emp.academic_and_tier?.education_level || '',
          'Pendidikan (Kode)': emp.academic_and_tier?.education_code || '',
          'Jabatan Fungsional': emp.academic_and_tier?.functional_tier || '',
          'Gaji Pokok Tier': emp.academic_and_tier?.base_salary_tier || '',
          'Jumlah Suami/Istri': Number(metrics.spouse_count) || 0,
          'Anak SD': Number(metrics.children_sd) || 0,
          'Anak SLTP': Number(metrics.children_sltp) || 0,
          'Anak SLTA': Number(metrics.children_slta) || 0,
          'Anak Kuliah S1': metrics.children_s1,
          'Anak Kuliah S2': metrics.children_s2,
          'Anak Perguruan Tinggi (total)': metrics.children_pt,
          'Riwayat Tanggal Masuk Anak': dependentChildren(emp.family_allowance_metrics)
            .map((child, index) => `Anak ${index + 1}: ${child.stages.map(item =>
              `${item.level}: ${item.birth_date ? `lahir ${item.birth_date}` : item.enrolled_at || 'belum dicatat'}${item.ended_at ? ` (dihentikan ${item.ended_at})` : ''}${item.no_further_study ? ' (tidak lanjut)' : ''}`,
            ).join(' → ')}`)
            .join('; '),
        };
      });
    } else {
      exportData = filtered.map(emp => {
        return {
          'ID Pegawai': getEmpId(emp),
          'Nama Lengkap': getEmpName(emp),
          'NIK': getEmpNikOrNiy(emp),
          'NIPY Presensi': getEmpNipy(emp),
          'Status': getEmpIsActive(emp) ? 'Aktif' : 'Non-Aktif',
          'Nomor Telepon': emp.phoneNumber || '',
          'Email': emp.email || '',
          'Kategori': getEmpCategory(emp),
          ...(isLoyalisAdmin ? {} : { 'Golongan': getEmpGrade(emp) }),
          'Mulai Kerja': getEmpStartDate(emp),
          'Masa Kerja (Mulai Kerja)': getEmpMasaKerjaMulai(emp),
          'Tgl Diakui': getEmpRecognizedDate(emp),
          'Masa Kerja (Tgl Diakui)': getEmpMasaKerjaDiakui(emp),
          'Nama Bank': emp.bankAccount?.bankName || '',
          'Nomor Rekening': emp.bankAccount?.accountNumber || '',
          'Atas Nama Rekening': emp.bankAccount?.accountHolderName || '',
        };
      });
    }

    const worksheet = XLSX.utils.json_to_sheet(exportData);
    const workbook = XLSX.utils.book_new();
    const sheetName = activeTab === 'loyalis' ? 'Loyalis' : 'Pekarya';
    XLSX.utils.book_append_sheet(workbook, worksheet, sheetName);

    // Auto-fit column widths for premium, beautiful spreadsheet presentation!
    const colWidths = Object.keys(exportData[0] || {}).map(key => {
      const maxLength = Math.max(
        key.toString().length,
        ...exportData.map(row => (row[key] !== null && row[key] !== undefined ? row[key].toString().length : 0))
      );
      return { wch: maxLength + 3 };
    });
    worksheet['!cols'] = colWidths;

    const fileLabel = activeTab === 'loyalis' ? 'White_Collar_Loyalis' : 'Blue_Collar';
    XLSX.writeFile(workbook, `Master_Pegawai_YAPETIDU_${fileLabel}_${new Date().toISOString().split('T')[0]}.xlsx`);
  };

  const dataColumnCount = {
    default: isLoyalisAdmin ? 6 : 7,
    debug: isLoyalisAdmin ? 3 : 4,
    constant: activeTab === 'loyalis' ? (isLoyalisAdmin ? 12 : 13) : 4,
    cuti: 6,
  }[tableViewMode];
  const tableColumnCount = dataColumnCount + (canEditEmployees && tableViewMode !== 'cuti' ? 1 : 0);

  const showFamilyAllowanceReview =
    activeTab === 'loyalis' && canEditEmployees;
  const isEditingEmployee = Boolean(editingEmployee);
  const employeeFormTabs = EMPLOYEE_FORM_TABS.filter(({ value }) =>
    (value !== 'tanggungan' || activeTab === 'loyalis') && (value !== 'bpjs' || canEditEmployees),
  );

  const activeEmployeeCount = employees.filter(getEmpIsActive).length;
  const statsCards: Array<{
    label: string;
    value: number | string;
    icon: React.ReactNode;
    color: string;
    highlight?: boolean;
    onClick?: () => void;
    filter?: 'active' | 'inactive';
  }> = [
    { label: 'Aktif / Total Pegawai', value: `${activeEmployeeCount} / ${employees.length}`, icon: <Users className="w-5 h-5" />, color: 'indigo', filter: 'active' },
    { label: 'Non-Aktif', value: employees.length - activeEmployeeCount, icon: <AlertCircle className="w-5 h-5" />, color: 'amber', filter: 'inactive' },
    {
      label: 'Anak Lulus Perlu Ditinjau',
      value: activeTab === 'loyalis' ? pendingGraduations.length : 0,
      icon: <GraduationCap className="w-5 h-5" />,
      color: 'amber',
      highlight: activeTab === 'loyalis' && pendingGraduations.length > 0,
      onClick: canEditEmployees && activeTab === 'loyalis' ? () => setIsGraduationDialogOpen(true) : undefined,
    },
  ];

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-50 via-indigo-50/80 to-slate-100 p-4 sm:p-8 font-sans selection:bg-indigo-100 relative overflow-hidden text-slate-800">
      {/* Subtle decorative blobs */}
      <div className="absolute top-0 right-0 w-[600px] h-[600px] rounded-full bg-indigo-100/40 blur-[120px] pointer-events-none" />
      <div className="absolute bottom-0 left-0 w-[500px] h-[500px] rounded-full bg-purple-100/30 blur-[100px] pointer-events-none" />
      <div className="relative z-10">
        <GlobalHeader />

        {/* Header */}
        <div className="flex flex-col items-start gap-4 sm:flex-row sm:justify-between sm:items-center mb-8">
          <div className="flex items-center gap-4">
            <div>
              <h1 className="text-3xl font-bold tracking-tight flex items-center gap-2">
                <Users className="w-6 h-6 text-indigo-500" />
                Master Data Pegawai
              </h1>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <FloatingSnackbar message={message} />
            <Button onClick={handleExportExcel} variant="outline" className="rounded-sm border-slate-200 bg-white hover:bg-slate-50 text-slate-700 shadow-sm px-4 cursor-pointer">
              <FileSpreadsheet className="w-4 h-4 mr-2 text-emerald-600" /> Export Excel
            </Button>
            {canEditEmployees && activeTab === 'blue' && (
              <Button
                onClick={handleOpenNipyGenerator}
                variant="outline"
                className="rounded-sm border-indigo-200 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 shadow-sm px-4 cursor-pointer"
              >
                <Fingerprint className="w-4 h-4 mr-2" />
                Buat NIPY Pekarya
              </Button>
            )}
            {/* Admin Karyawan is confined to LOYALIS_ADMIN_PATHS, so the salary matrix is not theirs to open */}
            {!isLoyalisAdmin && (
              <Link href="/dashboard/payroll/master">
                <Button variant="outline" className="rounded-sm border-slate-200 bg-white hover:bg-slate-50 text-slate-700 shadow-sm px-4 cursor-pointer">
                  <FileText className="w-4 h-4 mr-2 text-indigo-600" /> Master Gaji Pokok
                </Button>
              </Link>
            )}
            {canEditEmployees && <Button onClick={handleOpenAdd} className="rounded-sm bg-indigo-600 hover:bg-indigo-700 text-white shadow-md shadow-indigo-200 px-6 cursor-pointer">
              <UserPlus className="w-4 h-4 mr-2" /> Tambah Pegawai
            </Button>}
          </div>
        </div>

        {/* Collar type tabs and Search Box */}
        <div className="flex flex-col items-stretch sm:flex-row sm:items-center gap-4 mb-6">
          <div className="flex gap-2 shrink-0">
            {COLLAR_TABS.map(tab => (
              <button
                key={tab.key}
                onClick={() => setActiveTab(tab.key)}
                className={`px-4 py-1.5 rounded-sm text-sm font-medium transition-all ${activeTab === tab.key
                  ? 'bg-indigo-600 text-white shadow-md shadow-indigo-100'
                  : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-50'
                  }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="relative flex-1">
            <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <Input
              placeholder="Cari nama, NIK/NIY, atau NIPY..."
              className="pl-10 w-full bg-white border-slate-200 rounded-sm shadow-sm"
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
            />
          </div>
        </div>

        {/* Stats */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6 mb-8">
          {statsCards.map((stat, i) => {
            const cardContent = (
              <>
                <div className={`w-12 h-12 rounded-sm bg-${stat.color}-50 text-${stat.color}-500 flex items-center justify-center shrink-0`}>
                  {stat.icon}
                </div>
                <div className="min-w-0">
                  <p className="text-xs text-slate-500 font-medium uppercase tracking-wider">
                    {stat.label}
                  </p>
                  <p className={`text-2xl font-bold ${stat.highlight ? 'text-amber-600' : 'text-slate-900'}`}>
                    {stat.value}
                  </p>
                </div>
              </>
            );

            // On the Loyalis tab the last card is split in two: the graduation
            // review on the left, the family-allowance requests on the right.
            if (stat.onClick && showFamilyAllowanceReview) {
              return (
                <div
                  key={i}
                  className="grid grid-cols-2 divide-x divide-slate-100 overflow-hidden rounded-md bg-white shadow-[0_8px_30px_rgb(0,0,0,0.02)]"
                >
                  <button
                    type="button"
                    onClick={stat.onClick}
                    title="Klik untuk membuka daftar anak yang perlu ditinjau"
                    className="flex w-full cursor-pointer flex-col items-center justify-center gap-3 p-5 text-center transition-colors hover:bg-slate-50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-indigo-600"
                  >
                    <span className="flex size-12 shrink-0 items-center justify-center rounded-sm bg-amber-50 text-amber-500">
                      {stat.icon}
                    </span>
                    <span className="min-w-0">
                      <span className="block min-h-9 text-xs font-medium uppercase leading-snug tracking-wider text-slate-500">
                        {stat.label}
                      </span>
                      <span className={`block text-2xl font-bold tabular-nums ${stat.highlight ? 'text-amber-600' : 'text-slate-900'}`}>
                        {stat.value}
                      </span>
                    </span>
                  </button>
                  <FamilyAllowanceReviewCard onApproved={fetchEmployees} />
                </div>
              );
            }

            if (stat.onClick) {
              return (
                <button
                  key={i}
                  type="button"
                  onClick={stat.onClick}
                  title="Klik untuk membuka daftar anak yang perlu ditinjau"
                  className="p-5 bg-white border-none shadow-[0_8px_30px_rgb(0,0,0,0.02)] rounded-md flex items-center gap-4 text-left transition-all hover:bg-slate-50 hover:shadow-md cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
                >
                  {cardContent}
                </button>
              );
            }

            const statFilter = stat.filter;
            if (statFilter) {
              const selected = statusFilter === statFilter;
              const nextFilter = selected ? 'all' : statFilter;
              const filterTitle = {
                all: 'Tampilkan semua pegawai',
                active: 'Tampilkan pegawai aktif',
                inactive: 'Tampilkan pegawai non-aktif',
              }[nextFilter];
              return (
                <button
                  key={i}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => setStatusFilter(nextFilter)}
                  title={filterTitle}
                  className={`p-5 bg-white shadow-[0_8px_30px_rgb(0,0,0,0.02)] rounded-md flex items-center gap-4 text-left transition-all cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 ${selected
                    ? 'border-2 border-indigo-500 ring-2 ring-indigo-500/15'
                    : 'border-2 border-transparent hover:bg-slate-50 hover:shadow-md'
                    }`}
                >
                  {cardContent}
                </button>
              );
            }

            return (
              <Card key={i} className="p-5 bg-white border-none shadow-[0_8px_30px_rgb(0,0,0,0.02)] rounded-md flex items-center gap-4">
                {cardContent}
              </Card>
            );
          })}
          {activeTab === 'loyalis' && user && canEditEmployees && (
            <LoyalisRetirementCard
              key={user.uid}
              employees={retirementEmployees}
              today={familyReviewToday}
              userId={user.uid}
              rosterLoading={loyalisRosterQuery.isPending}
              rosterUnavailable={loyalisRosterQuery.isError && !loyalisRosterQuery.data}
              retryRoster={() => { void loyalisRosterQuery.refetch(); }}
              onEditType={id => {
                const employee = pageEmployeesLoyalis.find(row => (row.id || getEmpId(row)) === id);
                if (employee) window.setTimeout(() => handleOpenEdit(employee, { tab: 'kepegawaian' }), 0);
              }}
            />
          )}
        </div>

        {/* Table View Mode Toggle */}
        <div className="flex flex-col items-start gap-2 sm:flex-row sm:items-center sm:justify-between mb-4 bg-slate-50/50 p-2 rounded-md border border-slate-100">
          <div className="flex items-center gap-2 pl-2">
            <span className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Mode Tampilan Tabel</span>
          </div>
          <div className="flex flex-wrap bg-white p-1 rounded-md shadow-sm border border-slate-100 gap-1">
            <button
              onClick={() => setTableViewMode('default')}
              className={`px-3 py-1.5 rounded-sm text-xs font-semibold flex items-center gap-1.5 transition-all cursor-pointer ${tableViewMode === 'default'
                ? 'bg-slate-900 text-white shadow-sm'
                : 'text-slate-600 hover:bg-slate-50'
                }`}
            >
              <LayoutGrid className="w-3.5 h-3.5" />
              Tampilan Default
            </button>
            <button
              onClick={() => setTableViewMode('debug')}
              className={`px-3 py-1.5 rounded-sm text-xs font-semibold flex items-center gap-1.5 transition-all cursor-pointer ${tableViewMode === 'debug'
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'text-slate-600 hover:bg-slate-50'
                }`}
            >
              <Building2 className="w-3.5 h-3.5" />
              Debug Jabatan
            </button>
            <button
              onClick={() => setTableViewMode('constant')}
              className={`px-3 py-1.5 rounded-sm text-xs font-semibold flex items-center gap-1.5 transition-all cursor-pointer ${tableViewMode === 'constant'
                ? 'bg-emerald-600 text-white shadow-sm'
                : 'text-slate-600 hover:bg-slate-50'
                }`}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              Nilai Konstanta
            </button>
            <button
              onClick={() => setTableViewMode('cuti')}
              className={`px-3 py-1.5 rounded-sm text-xs font-semibold flex items-center gap-1.5 transition-all cursor-pointer ${tableViewMode === 'cuti'
                ? 'bg-sky-600 text-white shadow-sm'
                : 'text-slate-600 hover:bg-slate-50'
                }`}
            >
              <CalendarDays className="w-3.5 h-3.5" />
              Jatah Cuti
            </button>
          </div>
        </div>

        {tableViewMode === 'cuti' && (
          <p className="-mt-2 mb-4 px-2 text-xs text-slate-500">
            Cuti tahunan {leaveYear}, dihitung per {formatDateOnly(leaveAsOfDate)} dari Mulai Kerja.
            {leaveBalancesQuery.isError && (
              <span className="text-rose-600"> Sisa cuti gagal dimuat.</span>
            )}
          </p>
        )}

        {/* Table */}
        <Card className="bg-white rounded-md shadow-[0_8px_40px_-12px_rgba(0,0,0,0.06)] border-none overflow-hidden">
          <div className="overflow-x-auto">
            <Table className="table-fixed">
              <TableHeader className="bg-slate-50/50">
                {tableViewMode === 'default' && (
                  <TableRow className="border-slate-100">
                    <TableHead onClick={() => handleSort('name')} className="w-[270px] font-semibold text-slate-900 pl-8 cursor-pointer hover:text-indigo-600 transition-colors">
                      <div className="flex items-center">Nama Lengkap <SortIcon active={sortConfig.key === 'name'} direction={sortConfig.direction} /></div>
                    </TableHead>
                    <TableHead onClick={() => handleSort('category')} className="w-[210px] font-semibold text-slate-900 cursor-pointer hover:text-indigo-600 transition-colors">
                      <div className="flex items-center">Kategori <SortIcon active={sortConfig.key === 'category'} direction={sortConfig.direction} /></div>
                    </TableHead>
                    {!isLoyalisAdmin && (
                      <TableHead onClick={() => handleSort('grade')} className="w-[70px] font-semibold text-slate-900 cursor-pointer hover:text-indigo-600 transition-colors">
                        <div className="flex items-center">Gol. <SortIcon active={sortConfig.key === 'grade'} direction={sortConfig.direction} /></div>
                      </TableHead>
                    )}
                    <TableHead onClick={() => handleSort('status')} className="w-[110px] font-semibold text-slate-900 text-center cursor-pointer hover:text-indigo-600 transition-colors">
                      <div className="flex items-center justify-center">Status <SortIcon active={sortConfig.key === 'status'} direction={sortConfig.direction} /></div>
                    </TableHead>
                    <TableHead onClick={() => handleSort('startDate')} className="w-[120px] font-semibold text-slate-900 cursor-pointer hover:text-indigo-600 transition-colors whitespace-nowrap">
                      <div className="flex items-center">Mulai Kerja <SortIcon active={sortConfig.key === 'startDate'} direction={sortConfig.direction} /></div>
                    </TableHead>
                    <TableHead onClick={() => handleSort('masaKerjaMulai')} className="w-[180px] font-semibold text-slate-900 cursor-pointer hover:text-indigo-600 transition-colors whitespace-nowrap">
                      <div className="flex flex-col">
                        <div className="flex items-center">Masa Kerja (Mulai) <SortIcon active={sortConfig.key === 'masaKerjaMulai'} direction={sortConfig.direction} /></div>
                        <span className="text-[10px] font-normal text-slate-400">Jatah Cuti</span>
                      </div>
                    </TableHead>
                    <TableHead onClick={() => handleSort('recognizedDate')} className="w-[130px] font-semibold text-slate-900 cursor-pointer hover:text-indigo-600 transition-colors whitespace-nowrap">
                      <div className="flex items-center">Tanggal Diakui <SortIcon active={sortConfig.key === 'recognizedDate'} direction={sortConfig.direction} /></div>
                    </TableHead>
                    {canEditEmployees && <TableHead className="w-[150px] font-semibold text-slate-900 text-right pr-8 select-none">Aksi</TableHead>}
                  </TableRow>
                )}
                {tableViewMode === 'debug' && (
                  <TableRow className="border-slate-100">
                    <TableHead onClick={() => handleSort('name')} className="w-[280px] font-semibold text-slate-900 pl-8 cursor-pointer hover:text-indigo-600 transition-colors">
                      <div className="flex items-center">Nama Lengkap <SortIcon active={sortConfig.key === 'name'} direction={sortConfig.direction} /></div>
                    </TableHead>
                    <TableHead onClick={() => handleSort('debugJabatan')} className="w-[280px] font-semibold text-slate-900 cursor-pointer hover:text-indigo-600 transition-colors">
                      <div className="flex items-center">Nama Jabatan <SortIcon active={sortConfig.key === 'debugJabatan'} direction={sortConfig.direction} /></div>
                    </TableHead>
                    <TableHead onClick={() => handleSort('debugSatker')} className="w-[280px] font-semibold text-slate-900 cursor-pointer hover:text-indigo-600 transition-colors">
                      <div className="flex items-center">SatKer (department_unit) <SortIcon active={sortConfig.key === 'debugSatker'} direction={sortConfig.direction} /></div>
                    </TableHead>
                    {!isLoyalisAdmin && (
                      <TableHead onClick={() => handleSort('debugTunjangan')} className="w-[170px] font-semibold text-slate-900 text-right cursor-pointer hover:text-indigo-600 transition-colors">
                        <div className="flex items-center justify-end">Tunjangan Jabatan <SortIcon active={sortConfig.key === 'debugTunjangan'} direction={sortConfig.direction} /></div>
                      </TableHead>
                    )}
                    {canEditEmployees && <TableHead className="w-[120px] font-semibold text-slate-900 text-right pr-8 select-none">Aksi</TableHead>}
                  </TableRow>
                )}
                {tableViewMode === 'cuti' && (
                  <TableRow className="border-slate-100">
                    <TableHead onClick={() => handleSort('name')} className="w-[280px] font-semibold text-slate-900 pl-8 cursor-pointer hover:text-indigo-600 transition-colors">
                      <div className="flex items-center">Nama Lengkap <SortIcon active={sortConfig.key === 'name'} direction={sortConfig.direction} /></div>
                    </TableHead>
                    <TableHead onClick={() => handleSort('startDate')} className="w-[160px] font-semibold text-slate-900 cursor-pointer hover:text-indigo-600 transition-colors">
                      <div className="flex items-center">Mulai Kerja <SortIcon active={sortConfig.key === 'startDate'} direction={sortConfig.direction} /></div>
                    </TableHead>
                    <TableHead onClick={() => handleSort('recognizedDate')} className="w-[160px] font-semibold text-slate-900 cursor-pointer hover:text-indigo-600 transition-colors">
                      <div className="flex items-center">Tanggal Diakui <SortIcon active={sortConfig.key === 'recognizedDate'} direction={sortConfig.direction} /></div>
                    </TableHead>
                    <TableHead onClick={() => handleSort('masaKerjaMulai')} className="w-[230px] font-semibold text-slate-900 cursor-pointer hover:text-indigo-600 transition-colors whitespace-nowrap">
                      <div className="flex items-center">Masa Kerja (Mulai Kerja) <SortIcon active={sortConfig.key === 'masaKerjaMulai' || sortConfig.key === 'masaKerja'} direction={sortConfig.direction} /></div>
                    </TableHead>
                    <TableHead onClick={() => handleSort('leaveEntitlement')} className="w-[130px] font-semibold text-slate-900 text-right cursor-pointer hover:text-indigo-600 transition-colors">
                      <div className="flex items-center justify-end">Jatah Cuti <SortIcon active={sortConfig.key === 'leaveEntitlement'} direction={sortConfig.direction} /></div>
                    </TableHead>
                    <TableHead onClick={() => handleSort('leaveRemaining')} className="w-[190px] font-semibold text-slate-900 text-right pr-8 cursor-pointer hover:text-indigo-600 transition-colors">
                      <div className="flex items-center justify-end">Sisa Cuti <SortIcon active={sortConfig.key === 'leaveRemaining'} direction={sortConfig.direction} /></div>
                    </TableHead>
                  </TableRow>
                )}
                {tableViewMode === 'constant' && (
                  activeTab === 'loyalis' ? (
                    <TableRow className="border-slate-100 [&>th]:whitespace-normal [&>th]:py-2 [&>th]:leading-tight">
                      <TableHead onClick={() => handleSort('name')} className="w-[200px] font-semibold text-slate-900 pl-8 cursor-pointer hover:text-indigo-600 transition-colors">
                        <div className="flex items-center">Nama Lengkap <SortIcon active={sortConfig.key === 'name'} direction={sortConfig.direction} /></div>
                      </TableHead>
                      <TableHead onClick={() => handleSort('t_bpjs_tk')} className="w-[150px] font-semibold text-emerald-800 bg-emerald-50/40 text-right cursor-pointer hover:text-indigo-800 transition-colors">
                        <div className="flex items-center justify-end">T. Ketenagakerjaan <SortIcon active={sortConfig.key === 't_bpjs_tk'} direction={sortConfig.direction} /></div>
                      </TableHead>
                      <TableHead onClick={() => handleSort('t_bpjs_kes')} className="w-[130px] font-semibold text-emerald-800 bg-emerald-50/40 text-right cursor-pointer hover:text-indigo-800 transition-colors">
                        <div className="flex items-center justify-end">T. Kesehatan <SortIcon active={sortConfig.key === 't_bpjs_kes'} direction={sortConfig.direction} /></div>
                      </TableHead>
                      <TableHead onClick={() => handleSort('t_beras')} className="w-[110px] font-semibold text-emerald-800 bg-emerald-50/40 text-right cursor-pointer hover:text-indigo-800 transition-colors">
                        <div className="flex items-center justify-end">T. Beras <SortIcon active={sortConfig.key === 't_beras'} direction={sortConfig.direction} /></div>
                      </TableHead>
                      {!isLoyalisAdmin && (
                        <TableHead onClick={() => handleSort('t_jabatan')} className="w-[120px] font-semibold text-emerald-800 bg-emerald-50/40 text-right cursor-pointer hover:text-indigo-800 transition-colors">
                          <div className="flex items-center justify-end">T. Jabatan <SortIcon active={sortConfig.key === 't_jabatan'} direction={sortConfig.direction} /></div>
                        </TableHead>
                      )}
                      <TableHead onClick={() => handleSort('t_kepangkatan')} className="w-[150px] font-semibold text-emerald-800 bg-emerald-50/40 text-right cursor-pointer hover:text-indigo-800 transition-colors">
                        <div className="flex items-center justify-end">T. Kepangkatan <SortIcon active={sortConfig.key === 't_kepangkatan'} direction={sortConfig.direction} /></div>
                      </TableHead>
                      <TableHead onClick={() => handleSort('t_instruksional')} className="w-[150px] font-semibold text-emerald-800 bg-emerald-50/40 text-right cursor-pointer hover:text-indigo-800 transition-colors">
                        <div className="flex items-center justify-end">T. Instruksional <SortIcon active={sortConfig.key === 't_instruksional'} direction={sortConfig.direction} /></div>
                      </TableHead>
                      <TableHead onClick={() => handleSort('t_developer')} className="w-[130px] font-semibold text-emerald-800 bg-emerald-50/40 text-right cursor-pointer hover:text-indigo-800 transition-colors">
                        <div className="flex items-center justify-end">{DEVELOPER_ALLOWANCE_LABEL} <SortIcon active={sortConfig.key === 't_developer'} direction={sortConfig.direction} /></div>
                      </TableHead>
                      <TableHead onClick={() => handleSort('pot_bpjs')} className="w-[140px] font-semibold text-rose-800 bg-rose-50/40 text-right cursor-pointer hover:text-rose-900 transition-colors">
                        <div className="flex items-center justify-end">Potongan Jaminan Sosial <SortIcon active={sortConfig.key === 'pot_bpjs'} direction={sortConfig.direction} /></div>
                      </TableHead>
                      <TableHead onClick={() => handleSort('pot_tabungan')} className="w-[140px] font-semibold text-rose-800 bg-rose-50/40 text-right cursor-pointer hover:text-rose-900 transition-colors">
                        <div className="flex items-center justify-end">Pot. Tabungan <SortIcon active={sortConfig.key === 'pot_tabungan'} direction={sortConfig.direction} /></div>
                      </TableHead>
                      <TableHead onClick={() => handleSort('zis')} className="w-[90px] font-semibold text-rose-800 bg-rose-50/40 text-right cursor-pointer hover:text-rose-900 transition-colors">
                        <div className="flex items-center justify-end">ZIS <SortIcon active={sortConfig.key === 'zis'} direction={sortConfig.direction} /></div>
                      </TableHead>
                      <TableHead onClick={() => handleSort('pot_bni')} className="w-[160px] font-semibold text-rose-800 bg-rose-50/40 text-right cursor-pointer hover:text-rose-900 transition-colors">
                        <div className="flex items-center justify-end">Pot. BNI Simponi <SortIcon active={sortConfig.key === 'pot_bni'} direction={sortConfig.direction} /></div>
                      </TableHead>
                      <TableHead onClick={() => handleSort('pot_pinlu')} className="w-[170px] font-semibold text-rose-800 bg-rose-50/40 text-right cursor-pointer hover:text-rose-900 transition-colors">
                        <div className="flex items-center justify-end">Pot. Pinlu/Tagihan <SortIcon active={sortConfig.key === 'pot_pinlu'} direction={sortConfig.direction} /></div>
                      </TableHead>
                      {canEditEmployees && <TableHead className="w-[120px] font-semibold text-slate-900 text-right pr-8 select-none">Aksi</TableHead>}
                    </TableRow>
                  ) : (
                    <TableRow className="border-slate-100 [&>th]:whitespace-normal [&>th]:py-2 [&>th]:leading-tight">
                      <TableHead onClick={() => handleSort('name')} className="w-[250px] font-semibold text-slate-900 pl-8 cursor-pointer hover:text-indigo-600 transition-colors">
                        <div className="flex items-center">Nama Lengkap <SortIcon active={sortConfig.key === 'name'} direction={sortConfig.direction} /></div>
                      </TableHead>
                      <TableHead onClick={() => handleSort('bpjs_pekarya')} className="w-[160px] font-semibold text-emerald-800 bg-emerald-50/40 text-right cursor-pointer hover:text-indigo-800 transition-colors">
                        <div className="flex items-center justify-end">T. Jaminan Sosial <SortIcon active={sortConfig.key === 'bpjs_pekarya'} direction={sortConfig.direction} /></div>
                      </TableHead>
                      <TableHead onClick={() => handleSort('t_beras')} className="w-[120px] font-semibold text-emerald-800 bg-emerald-50/40 text-right cursor-pointer hover:text-indigo-800 transition-colors">
                        <div className="flex items-center justify-end">T. Beras <SortIcon active={sortConfig.key === 't_beras'} direction={sortConfig.direction} /></div>
                      </TableHead>
                      <TableHead onClick={() => handleSort('pot_bpjs')} className="w-[140px] font-semibold text-rose-800 bg-rose-50/40 text-right cursor-pointer hover:text-rose-900 transition-colors">
                        <div className="flex items-center justify-end">Potongan Jaminan Sosial <SortIcon active={sortConfig.key === 'pot_bpjs'} direction={sortConfig.direction} /></div>
                      </TableHead>
                      {canEditEmployees && <TableHead className="w-[120px] font-semibold text-slate-900 text-right pr-8 select-none">Aksi</TableHead>}
                    </TableRow>
                  )
                )}
              </TableHeader>
              <TableBody>
                {loading ? (
                  <TableRow>
                    <TableCell colSpan={tableColumnCount} className="h-64 text-center">
                      <div className="flex flex-col items-center gap-3 text-slate-400">
                        <Loader2 className="w-8 h-8 animate-spin text-indigo-500" />
                        <p>Memuat data pegawai...</p>
                      </div>
                    </TableCell>
                  </TableRow>
                ) : filtered.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={tableColumnCount} className="h-64 text-center">
                      <p className="text-slate-400">Tidak ada pegawai yang ditemukan.</p>
                    </TableCell>
                  </TableRow>
                ) : tableViewMode === 'default' ? (
                  filtered.map(emp => (
                    <TableRow key={getEmpId(emp)} className="hover:bg-slate-50/30 transition-colors border-slate-50">
                      <TableCell className="w-[320px] max-w-[320px] pl-8">
                        <div className="flex flex-col">
                          <span className="font-bold text-slate-900 block truncate" title={getEmpName(emp)}>{getEmpName(emp)}</span>
                          <ConversionNote emp={emp} tab={activeTab} />
                          {activeTab === 'loyalis' ? (
                            <span className={`text-xs font-mono font-semibold ${getEmpNipy(emp) ? 'text-emerald-600' : 'text-rose-600'}`}>
                              NIPY / NIY: {getEmpNipy(emp) || 'BELUM DIISI'}
                            </span>
                          ) : (
                            <>
                              <span className="text-xs text-slate-400 font-mono">
                                NIK: {getEmpNikOrNiy(emp) || '-'}
                              </span>
                              <span className={`text-xs font-mono font-semibold ${getEmpNipy(emp) ? 'text-emerald-600' : 'text-rose-600'}`}>
                                NIPY: {getEmpNipy(emp) || 'BELUM DIISI'}
                              </span>
                            </>
                          )}
                        </div>
                      </TableCell>
                      <TableCell className="w-[320px] max-w-[320px]">
                        <div className="flex items-center gap-1.5 text-sm font-medium text-slate-700">
                          <span className="shrink-0">{JOB_ICONS[getEmpCategory(emp)] || null}</span>
                          <span className="truncate" title={getEmpCategory(emp)}>{getEmpCategory(emp)}</span>
                        </div>
                      </TableCell>
                      {!isLoyalisAdmin && (
                        <TableCell>
                          {getEmpGrade(emp)
                            ? <span className="font-bold text-indigo-600">{getEmpGrade(emp)}</span>
                            : <span className="text-slate-300">-</span>
                          }
                        </TableCell>
                      )}
                      <TableCell className="text-center">
                        <Badge className={`rounded-sm px-3 font-normal border-none ${getEmpIsActive(emp) ? 'bg-emerald-50 text-emerald-600' : 'bg-slate-100 text-slate-500'
                          }`}>
                          {getEmpIsActive(emp) ? 'Aktif' : 'Non-Aktif'}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-slate-500 text-sm whitespace-nowrap">
                        {getEmpStartDate(emp)
                          ? new Date(getEmpStartDate(emp)).toLocaleDateString('id-ID', { year: 'numeric', month: 'short' })
                          : '-'}
                      </TableCell>
                      <TableCell className="text-slate-700 text-sm font-medium whitespace-nowrap">
                        {getEmpMasaKerjaMulai(emp)}
                      </TableCell>
                      <TableCell className="text-slate-500 text-sm whitespace-nowrap">
                        {getEmpRecognizedDate(emp)
                          ? new Date(getEmpRecognizedDate(emp)).toLocaleDateString('id-ID', { year: 'numeric', month: 'short' })
                          : '-'}
                      </TableCell>
                      {canEditEmployees && <TableCell className="text-right pr-8">
                        <div className="flex justify-end gap-1">
                          {activeTab === 'blue' && getEmpIsActive(emp) && !readConversionToLink(emp) && (
                            <Button
                              variant="ghost"
                              size="icon"
                              title="Alihkan ke Loyalis"
                              onClick={() => setConversionTarget({ id: getEmpId(emp), name: getEmpName(emp) })}
                              className="h-8 w-8 text-slate-400 hover:text-emerald-600 rounded-sm"
                            >
                              <ArrowRightLeft className="w-4 h-4" />
                            </Button>
                          )}
                          <Button
                            variant="ghost"
                            size="icon"
                            onClick={() => handleOpenEdit(emp)}
                            aria-label={`Ubah data ${getEmpName(emp)}`}
                            disabled={activeTab === 'blue' && Boolean(readConversionToLink(emp))}
                            className="h-8 w-8 text-slate-400 hover:text-indigo-600 rounded-sm"
                          >
                            <Pencil className="w-4 h-4" />
                          </Button>
                          <Button variant="ghost" size="icon" onClick={() => handleDelete(getEmpId(emp))} aria-label={`Hapus ${getEmpName(emp)}`} className="h-8 w-8 text-slate-400 hover:text-red-600 rounded-sm">
                            <Trash2 className="w-4 h-4" />
                          </Button>
                        </div>
                      </TableCell>}
                    </TableRow>
                  ))
                ) : tableViewMode === 'cuti' ? (
                  filtered.map(emp => {
                    const leave = getLeaveFigures(emp);
                    const recognizedDate = toDateOnly(getEmpRecognizedDate(emp));
                    return (
                      <TableRow key={getEmpId(emp)} className="hover:bg-slate-50/30 transition-colors border-slate-50">
                        <TableCell className="w-[320px] max-w-[320px] pl-8">
                          <span className="font-bold text-slate-900 block truncate" title={getEmpName(emp)}>{getEmpName(emp)}</span>
                        </TableCell>
                        <TableCell className="text-slate-600 text-sm whitespace-nowrap">
                          {formatDateOnly(toDateOnly(getEmpStartDate(emp)))}
                        </TableCell>
                        <TableCell className="text-slate-600 text-sm whitespace-nowrap">
                          {formatDateOnly(recognizedDate)}
                        </TableCell>
                        <TableCell className="text-slate-700 text-sm font-medium whitespace-nowrap">
                          {getEmpMasaKerjaMulai(emp)}
                        </TableCell>
                        <TableCell className="text-right text-sm whitespace-nowrap">
                          {leave.entitlementDays === null ? (
                            <span className="text-slate-300">-</span>
                          ) : leave.entitlementDays === 0 ? (
                            <span className="text-slate-400" title={leave.qualifyingDate ? `Berhak mulai ${formatDateOnly(leave.qualifyingDate)}` : undefined}>
                              Belum berhak
                            </span>
                          ) : (
                            <span className="font-semibold text-slate-800">{leave.entitlementDays} hari</span>
                          )}
                        </TableCell>
                        <TableCell className="text-right pr-8 text-sm whitespace-nowrap">
                          {(() => {
                            const empId = getEmpId(emp);
                            const balanceRow = leaveBalanceById.get(empId);
                            // Only a row the balances API actually returned has the
                            // revision/cap a write needs, so only those are editable —
                            // the "-" / "Belum berhak" rows stay read-only, same as before.
                            if (!balanceRow) {
                              return leaveBalancesQuery.isFetching ? (
                                <Loader2 className="ml-auto h-3.5 w-3.5 animate-spin text-slate-300" />
                              ) : (
                                <span className="text-slate-300">-</span>
                              );
                            }
                            if (!canEditEmployees) return <span>{balanceRow.availableDays} hari</span>;
                            const pending = pendingLeaveById.get(empId);
                            const draftValue = leaveBalanceDrafts[empId] ?? String(balanceRow.availableDays);
                            return (
                              <div className="flex items-center justify-end gap-1.5">
                                {pending && (
                                  <button
                                    type="button"
                                    onClick={() => handleResetLeaveDraft(empId)}
                                    title="Batalkan perubahan"
                                    className="text-slate-300 hover:text-rose-500 transition-colors cursor-pointer"
                                  >
                                    <X className="h-3.5 w-3.5" />
                                  </button>
                                )}
                                <Input
                                  type="number"
                                  min={0}
                                  max={balanceRow.maxSettableRemainingDays}
                                  value={draftValue}
                                  disabled={leaveConfirming}
                                  onChange={(event) =>
                                    setLeaveBalanceDrafts(prev => ({ ...prev, [empId]: event.target.value }))
                                  }
                                  className={`h-8 w-16 rounded-sm text-right text-sm font-bold px-2 ${pending
                                    ? pending.valid
                                      ? 'border-sky-400 ring-1 ring-sky-200 text-sky-700'
                                      : 'border-rose-400 ring-1 ring-rose-200 text-rose-700'
                                    : 'border-slate-200 text-slate-800'
                                    }`}
                                />
                              </div>
                            );
                          })()}
                        </TableCell>
                      </TableRow>
                    );
                  })
                ) : tableViewMode === 'debug' ? (
                  getSortedDebugRows(getDebugRows(filtered, activeTab)).map(empRow => (
                    <TableRow key={empRow.rowKey} className="hover:bg-slate-50/30 transition-colors border-slate-50">
                      <TableCell className="w-[320px] max-w-[320px] pl-8">
                        <div className="flex flex-col">
                          <span className="font-bold text-slate-900 block truncate" title={getEmpName(empRow)}>{getEmpName(empRow)}</span>
                          <span className="text-xs text-slate-400 font-mono">
                            {activeTab === 'loyalis' ? 'NIPY / NIY' : 'NIK'}: {activeTab === 'loyalis' ? getEmpNipy(empRow) || '-' : getEmpNikOrNiy(empRow) || '-'}
                          </span>
                        </div>
                      </TableCell>
                      <TableCell className="w-[300px] max-w-[300px]">
                        <span className="font-medium text-slate-700 block truncate" title={empRow.debugJabatan}>
                          {empRow.debugJabatan}
                        </span>
                      </TableCell>
                      <TableCell className="text-slate-500 text-sm">
                        {empRow.debugSatker}
                      </TableCell>
                      {!isLoyalisAdmin && (
                        <TableCell className="text-right font-semibold text-slate-700 text-sm whitespace-nowrap">
                          {empRow.debugTunjanganLabel}
                        </TableCell>
                      )}
                      {canEditEmployees && <TableCell className="text-right pr-8">
                        <div className="flex justify-end gap-1">
                          <Button variant="ghost" size="icon" onClick={() => handleOpenEdit(empRow)} aria-label={`Ubah data ${getEmpName(empRow)}`} className="h-8 w-8 text-slate-400 hover:text-indigo-600 rounded-sm">
                            <Pencil className="w-4 h-4" />
                          </Button>
                          <Button variant="ghost" size="icon" onClick={() => handleDelete(getEmpId(empRow))} aria-label={`Hapus ${getEmpName(empRow)}`} className="h-8 w-8 text-slate-400 hover:text-red-600 rounded-sm">
                            <Trash2 className="w-4 h-4" />
                          </Button>
                        </div>
                      </TableCell>}
                    </TableRow>
                  ))
                ) : (
                  filtered.map(emp => (
                    <TableRow key={getEmpId(emp)} className="hover:bg-slate-50/30 transition-colors border-slate-50">
                      <TableCell className="w-[180px] max-w-[180px] pl-8">
                        <div className="flex flex-col">
                          <span className="font-bold text-slate-900 block truncate" title={getEmpName(emp)}>{getEmpName(emp)}</span>
                          <span className="text-[10px] text-slate-400 font-mono">
                            {activeTab === 'loyalis' ? 'NIPY / NIY' : 'NIK'}: {activeTab === 'loyalis' ? getEmpNipy(emp) || '-' : getEmpNikOrNiy(emp) || '-'}
                          </span>
                        </div>
                      </TableCell>
                      {activeTab === 'loyalis' ? (
                        <>
                          <TableCell className="text-right font-medium text-slate-700 text-xs bg-emerald-50/10">{formatIDR(emp.bpjs?.t_bpjs_tk || 0)}</TableCell>
                          <TableCell className="text-right font-medium text-slate-700 text-xs bg-emerald-50/10">{formatIDR(emp.bpjs?.t_bpjs_kes || 0)}</TableCell>
                          <TableCell className="text-right font-medium text-slate-700 text-xs bg-emerald-50/10">{formatIDR(emp.salaryProfile?.tunjanganBeras || 0)}</TableCell>
                          {!isLoyalisAdmin && (
                            <TableCell className="text-right font-medium text-slate-700 text-xs bg-emerald-50/10">
                              {formatIDR((emp.employment_profile?.structural_positions || []).reduce((sum: number, pos: any) => sum + (Number(pos.allowance) || 0), 0))}
                            </TableCell>
                          )}
                          <TableCell className="text-right font-medium text-slate-700 text-xs bg-emerald-50/10">{formatIDR(kepangkatanAllowanceMap[emp.id] || 0)}</TableCell>
                          <TableCell className="text-right font-medium text-slate-700 text-xs bg-emerald-50/10">{formatIDR(emp.t_instruksional || 0)}</TableCell>
                          <TableCell className="text-right font-medium text-slate-700 text-xs bg-emerald-50/10">{formatIDR(developerAllowanceAmount(emp.t_developer))}</TableCell>
                          <TableCell className="text-right font-medium text-slate-700 text-xs bg-rose-50/10">{formatIDR(emp.bpjs?.deductionAmount || 0)}</TableCell>
                          <TableCell className="text-right font-medium text-slate-700 text-xs bg-rose-50/10">{formatIDR(emp.savings?.deductionAmount || 0)}</TableCell>
                          <TableCell className="text-right font-medium text-slate-700 text-xs bg-rose-50/10">{formatIDR(emp.ziz?.deductionAmount || 0)}</TableCell>
                          <TableCell className="text-right font-medium text-slate-700 text-xs bg-rose-50/10">{formatIDR(emp.tht?.deductionAmount || 0)}</TableCell>
                          <TableCell className="text-right font-medium text-slate-700 text-xs bg-rose-50/10">{formatIDR(emp.pinlu?.deductionAmount || 0)}</TableCell>
                        </>
                      ) : (
                        <>
                          <TableCell className="text-right font-medium text-slate-700 text-sm bg-emerald-50/10">{formatIDR(emp.bpjs?.allowanceAmount || 0)}</TableCell>
                          <TableCell className="text-right font-medium text-slate-700 text-sm bg-emerald-50/10">{formatIDR(emp.salaryProfile?.tunjanganBeras || 0)}</TableCell>
                          <TableCell className="text-right font-medium text-slate-700 text-sm bg-rose-50/10">{formatIDR(emp.bpjs?.deductionAmount || 0)}</TableCell>
                        </>
                      )}
                      {canEditEmployees && <TableCell className="text-right pr-8">
                        <div className="flex justify-end gap-1">
                          <Button variant="ghost" size="icon" onClick={() => handleOpenEdit(emp)} aria-label={`Ubah data ${getEmpName(emp)}`} className="h-8 w-8 text-slate-400 hover:text-indigo-600 rounded-sm">
                            <Pencil className="w-4 h-4" />
                          </Button>
                          <Button variant="ghost" size="icon" onClick={() => handleDelete(getEmpId(emp))} aria-label={`Hapus ${getEmpName(emp)}`} className="h-8 w-8 text-slate-400 hover:text-red-600 rounded-sm">
                            <Trash2 className="w-4 h-4" />
                          </Button>
                        </div>
                      </TableCell>}
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </div>
        </Card>
      </div>

      <Dialog
        open={Boolean(nipyCorrectionEmployee)}
        onOpenChange={open => {
          if (!open && !nipyCorrecting) {
            setNipyCorrectionEmployee(null);
            setNipyCorrectionReason('');
          }
        }}
      >
        <DialogContent className="sm:max-w-lg rounded-md border-none shadow-2xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Fingerprint className="w-5 h-5 text-amber-600" />
              Koreksi Penerbitan NIPY
            </DialogTitle>
            <DialogDescription>
              Sistem menghitung ulang kode kategori dan tanggal DDMMYY, tetapi
              mempertahankan nomor urut{' '}
              {String(
                nipyCorrectionEmployee?.nipyAssignment?.sequence || '',
              ).padStart(3, '0')}
              . Tindakan ini tercatat permanen.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="rounded-md bg-slate-50 p-4">
              <p className="font-semibold text-slate-900">
                {getEmpName(nipyCorrectionEmployee || {})}
              </p>
              <p className="mt-1 font-mono text-sm text-slate-600">
                NIPY saat ini: {getEmpNipy(nipyCorrectionEmployee || {})}
              </p>
            </div>
            <div className="space-y-2">
              <Label htmlFor="nipy-correction-reason">Alasan koreksi</Label>
              <Input className="rounded-sm"
                id="nipy-correction-reason"
                value={nipyCorrectionReason}
                onChange={event => setNipyCorrectionReason(event.target.value)}
                placeholder="Contoh: Tanggal mulai kerja telah dikoreksi sesuai SK."
                maxLength={500}
              />
              <p className="text-xs text-slate-500">
                Minimal 8 karakter. NIPY lama tetap tersimpan dalam audit.
              </p>
            </div>
          </div>
          <DialogFooter className="rounded-b-md">
            <Button
              variant="ghost"
              onClick={() => setNipyCorrectionEmployee(null)}
              disabled={nipyCorrecting}
              className="rounded-sm"
            >
              Batal
            </Button>
            <Button
              onClick={handleReissueNipy}
              disabled={
                nipyCorrecting || nipyCorrectionReason.trim().length < 8
              }
              className="rounded-sm bg-amber-600 text-white hover:bg-amber-700"
            >
              {nipyCorrecting && (
                <Loader2 className="w-4 h-4 mr-2 animate-spin" />
              )}
              Hitung Ulang NIPY
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={isNipyDialogOpen} onOpenChange={setIsNipyDialogOpen}>
        <DialogContent className="!max-w-6xl w-[94vw] rounded-md border-none shadow-2xl p-0 overflow-hidden bg-white">
          <DialogHeader className="p-6 bg-indigo-50/70 border-b border-indigo-100">
            <DialogTitle className="text-xl font-bold flex items-center gap-2 text-indigo-950">
              <Fingerprint className="w-5 h-5 text-indigo-600" />
              Buat NIPY Pekarya
            </DialogTitle>
            <DialogDescription className="text-indigo-800/70">
              Formula: kode kategori + tanggal mulai DDMMYY + nomor urut
              kategori. Periksa seluruh nilai sebelum diterbitkan.
            </DialogDescription>
          </DialogHeader>

          <div className="p-6 max-h-[70vh] overflow-y-auto">
            {nipyLoading && !nipyPreview ? (
              <div className="min-h-64 flex flex-col items-center justify-center gap-3 text-slate-500">
                <Loader2 className="w-8 h-8 animate-spin text-indigo-600" />
                <p>Menyiapkan pratinjau NIPY...</p>
              </div>
            ) : nipyPreview ? (
              <div className="space-y-5">
                <div className="grid grid-cols-2 md:grid-cols-6 gap-3">
                  {[
                    ['Aktif', nipyPreview.summary.active, 'text-slate-900'],
                    ['Siap', nipyPreview.summary.ready, 'text-emerald-700'],
                    ['Reservasi', nipyPreview.summary.reserved, 'text-amber-700'],
                    ['Sudah Terbit', nipyPreview.summary.existing, 'text-indigo-700'],
                    ['Terblokir', nipyPreview.summary.blocked, 'text-rose-700'],
                    ['Konflik', nipyPreview.summary.conflicts, 'text-rose-700'],
                  ].map(([label, value, color]) => (
                    <div
                      key={String(label)}
                      className="rounded-md border border-slate-100 bg-slate-50 p-3"
                    >
                      <p className="text-[11px] uppercase tracking-wide text-slate-500">
                        {label}
                      </p>
                      <p className={`text-2xl font-bold ${color}`}>{value}</p>
                    </div>
                  ))}
                </div>

                <div className="rounded-md border border-indigo-100 bg-indigo-50 px-4 py-3 text-sm text-indigo-900">
                  <p className="font-semibold">
                    Urutan terakhir: Kebersihan{' '}
                    {String(nipyPreview.counters.KEBERSIHAN || 0).padStart(3, '0')}
                    {' · '}Sopir{' '}
                    {String(nipyPreview.counters.SOPIR || 0).padStart(3, '0')}
                    {' · '}Satpam{' '}
                    {String(nipyPreview.counters.SATPAM || 0).padStart(3, '0')}
                    {' · '}Teknisi{' '}
                    {String(nipyPreview.counters.TEKNISI || 0).padStart(3, '0')}
                  </p>
                  <p className="mt-1 text-xs text-indigo-700">
                    {nipyPreview.summary.pendingWrites > 0
                      ? `${nipyPreview.summary.pendingWrites} perubahan akan dicatat dalam audit keuangan.`
                      : 'Tidak ada penerbitan atau reservasi baru.'}
                  </p>
                </div>

                <div className="rounded-md border border-slate-200 overflow-hidden">
                  <div className="max-h-[390px] overflow-auto">
                    <Table>
                      <TableHeader className="sticky top-0 z-10 bg-slate-50">
                        <TableRow>
                          <TableHead>ID / Nama</TableHead>
                          <TableHead>Kategori</TableHead>
                          <TableHead>Tanggal Mulai</TableHead>
                          <TableHead className="text-center">Urutan</TableHead>
                          <TableHead>NIPY</TableHead>
                          <TableHead>Status</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {[...nipyPreview.items]
                          .sort((left, right) => {
                            const rank = {
                              conflict: 0,
                              blocked: 1,
                              reserved: 2,
                              ready: 3,
                              existing: 4,
                            };
                            return (
                              rank[left.state] - rank[right.state] ||
                              left.employeeId.localeCompare(right.employeeId)
                            );
                          })
                          .map(item => (
                            <TableRow key={item.employeeId}>
                              <TableCell>
                                <p className="font-mono text-xs text-slate-400">
                                  {item.employeeId}
                                </p>
                                <p className="font-semibold text-slate-900">
                                  {item.name}
                                </p>
                              </TableCell>
                              <TableCell className="text-xs font-medium">
                                {item.category}
                              </TableCell>
                              <TableCell className="font-mono text-xs">
                                {item.startDate || 'BELUM DIISI'}
                              </TableCell>
                              <TableCell className="text-center font-mono font-bold">
                                {item.sequence
                                  ? String(item.sequence).padStart(3, '0')
                                  : '-'}
                              </TableCell>
                              <TableCell className="font-mono font-semibold">
                                {item.proposedNipy || item.currentNipy || '-'}
                              </TableCell>
                              <TableCell>
                                <Badge
                                  className={
                                    item.state === 'ready'
                                      ? 'rounded-sm border-none bg-emerald-100 text-emerald-800'
                                      : item.state === 'reserved'
                                        ? 'rounded-sm border-none bg-amber-100 text-amber-800'
                                        : item.state === 'existing'
                                          ? 'rounded-sm border-none bg-indigo-100 text-indigo-800'
                                          : 'rounded-sm border-none bg-rose-100 text-rose-800'
                                  }
                                >
                                  {item.state === 'ready'
                                    ? 'Siap diterbitkan'
                                    : item.state === 'reserved'
                                      ? item.needsWrite
                                        ? 'Akan direservasi'
                                        : 'Sudah direservasi'
                                      : item.state === 'existing'
                                        ? 'Sudah terbit'
                                        : item.state === 'conflict'
                                          ? 'Konflik'
                                          : 'Terblokir'}
                                </Badge>
                                {item.reason && (
                                  <p className="mt-1 max-w-[220px] text-[11px] leading-snug text-slate-500">
                                    {item.reason}
                                  </p>
                                )}
                              </TableCell>
                            </TableRow>
                          ))}
                      </TableBody>
                    </Table>
                  </div>
                </div>
              </div>
            ) : (
              <div className="min-h-48 flex items-center justify-center text-slate-500">
                Pratinjau tidak tersedia.
              </div>
            )}
          </div>

          <DialogFooter className="rounded-b-md p-6 bg-slate-50 border-t border-slate-100 flex gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => loadNipyPreview().catch(() => undefined)}
              disabled={nipyLoading || nipyApplying}
              className="rounded-sm"
            >
              {nipyLoading && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
              Muat Ulang
            </Button>
            <Button
              type="button"
              onClick={handleApplyNipyPreview}
              disabled={
                !nipyPreview ||
                nipyApplying ||
                nipyPreview.summary.pendingWrites < 1 ||
                nipyPreview.summary.blocked > 0 ||
                nipyPreview.summary.conflicts > 0
              }
              className="rounded-sm bg-indigo-600 hover:bg-indigo-700 text-white"
            >
              {nipyApplying ? (
                <Loader2 className="w-4 h-4 mr-2 animate-spin" />
              ) : (
                <Fingerprint className="w-4 h-4 mr-2" />
              )}
              Terbitkan dan Reservasi
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConvertToLoyalisDialog
        employee={conversionTarget}
        departments={departmentOptions}
        educationLevels={eduLevels}
        gradeCodes={loyalisGradeOptions}
        onClose={() => setConversionTarget(null)}
        onConverted={async ({ loyalisEmployeeId }) => {
          void fetchEmployees();
          // The conversion form can also change the bank of the transferred
          // Koperasi link. Treat its follow-up just like an ordinary bank edit.
          try {
            const sync = await authenticatedJson<{ skipped: unknown[] }>('/api/admin/koperasi-members/bank-sync', {
              method: 'POST', body: JSON.stringify({ employeeId: loyalisEmployeeId, requestId: createFinancialRequestId('koperasi-bank-convert') }),
            });
            if (sync.skipped.length) setMessage({ type: 'success', text: 'Pengalihan tersimpan. Rekening Koperasi belum disamakan karena rekening SAKU belum lengkap.' });
          } catch {
            setMessage({ type: 'success', text: 'Pengalihan tersimpan, tetapi rekening Koperasi belum tersinkron. Gunakan Samakan rekening di halaman Koperasi.' });
          }
        }}
        onOpenLoyalisRecord={(loyalisEmployeeId) => {
          setConversionTarget(null);
          setActiveTab('loyalis');
          setSearchQuery(loyalisEmployeeId);
        }}
      />

      <Dialog open={isGraduationDialogOpen} onOpenChange={setIsGraduationDialogOpen}>
        <DialogContent className="w-[92vw] !max-w-3xl rounded-md bg-white p-6">
          <DialogHeader>
            <DialogTitle className="text-lg font-bold">Anak Loyalis yang Sudah Lulus</DialogTitle>
            <DialogDescription>
              {pendingGraduations.length} anak perlu ditinjau berdasarkan tanggal pertama masuk yang tercatat. Tunjangan jenjang lama berakhir otomatis pada tanggal lulus.
              Buka data karyawan untuk mencatat jenjang berikutnya atau keputusan tidak lanjut, lalu simpan.
            </DialogDescription>
          </DialogHeader>
          <div className="max-h-[60vh] space-y-3 overflow-y-auto pr-1">
            {pendingGraduations.length === 0 ? (
              <p className="rounded-md border border-slate-200 p-5 text-center text-sm text-slate-500">Belum ada anak yang perlu ditinjau.</p>
            ) : pendingGraduations.map(child => (
              <div key={`${getEmpId(child.employee)}-${child.id}`}
                className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-slate-200 p-4">
                <div className="min-w-0">
                  <p className="font-semibold text-slate-900">{getEmpName(child.employee)} · Anak {child.childNumber}</p>
                  <p className="text-xs text-slate-500">{getEmpId(child.employee)} · {child.latest.level} · {child.latest.birth_date ? `lahir ${child.latest.birth_date}` : `masuk ${child.latest.enrolled_at}`} · lulus {child.graduatedAt}</p>
                </div>
                <Button type="button" variant="outline" size="sm" className="rounded-sm" onClick={() => {
                  setIsGraduationDialogOpen(false);
                  window.setTimeout(() => handleOpenEdit(child.employee, { tab: 'tanggungan', childId: child.id }), 0);
                }}>
                  Edit data karyawan
                </Button>
              </div>
            ))}
          </div>
        </DialogContent>
      </Dialog>

      {/* CRUD Dialog */}
      <Dialog open={isDialogOpen} onOpenChange={setIsDialogOpen}>
        <DialogContent className="!max-w-5xl w-[90vw] min-w-0 rounded-md border-none shadow-2xl p-0 overflow-hidden bg-white">
          <Tabs.Root
            value={employeeFormTab}
            onValueChange={selectEmployeeFormTab}
            render={<form onSubmit={handleSubmit} noValidate={isEditingEmployee} />}
            className={`flex max-h-[calc(100dvh-2rem)] min-h-0 flex-col ${isEditingEmployee ? 'h-[46rem]' : ''}`}
          >
            <DialogHeader className="shrink-0 p-4 pr-12 sm:p-6 sm:pr-12 bg-slate-50/50 border-b border-slate-100">
              <DialogTitle className="text-xl font-bold flex items-center gap-2">
                {editingEmployee ? <Pencil className="w-5 h-5 text-indigo-500" /> : <UserPlus className="w-5 h-5 text-indigo-500" />}
                {editingEmployee
                  ? `Edit Data Karyawan (${activeTab === 'loyalis' ? 'Loyalis' : 'Pekarya'})`
                  : `Tambah Karyawan ${activeTab === 'loyalis' ? 'Loyalis' : 'Pekarya'}`
                }
              </DialogTitle>
            </DialogHeader>

            {isEditingEmployee && (
              <Tabs.List aria-label="Kategori data karyawan" activateOnFocus
                className="flex shrink-0 flex-wrap gap-1 border-b border-slate-100 bg-slate-50/50 px-4 py-2 sm:px-6">
                {employeeFormTabs.map(({ value, label }) => (
                  <Tabs.Tab key={value} value={value} type="button"
                    className="rounded-md px-3 py-2 text-sm font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-2 focus-visible:outline-indigo-600 data-[active]:bg-indigo-100 data-[active]:text-indigo-800">
                    {label}
                  </Tabs.Tab>
                ))}
              </Tabs.List>
            )}
            <div ref={employeeFormBody} className="min-h-0 flex-1 space-y-6 overflow-y-auto p-4 sm:p-6">
              {activeTab === 'loyalis' ? (
                <>
                <EmployeeFormPanel value="identitas" tabbed={isEditingEmployee}>
                  {!isEditingEmployee && <h3 className="text-sm font-bold text-slate-900 uppercase tracking-wider">Identitas</h3>}
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div className="space-y-2"><Label>Nama</Label><Input value={formData.personal_info?.name || ''} onChange={e => updateNestedField('personal_info', 'name', e.target.value)} className="rounded-sm border-slate-200" /></div>
                    <div className="space-y-2">
                      <Label>NIPY / NIY Presensi</Label>
                      <Input
                        value={formData.personal_info?.employee_id_niy || ''}
                        onChange={e =>
                          updateNestedField(
                            'personal_info',
                            'employee_id_niy',
                            normalizeNipy(e.target.value),
                          )
                        }
                        disabled={!canEditNipy || saving}
                        className="rounded-sm border-slate-200 font-mono"
                        placeholder="Harus sama persis dengan NIPY/PIN pada file presensi"
                      />
                    </div>
                    <div className="space-y-2">
                      <Label>NIK (Nomor Induk Kependudukan)</Label>
                      <Input
                        value={formData.personal_info?.nik || ''}
                        onChange={e => {
                          const val = e.target.value;
                          updateNestedField('personal_info', 'nik', val);
                          const autoGen = deriveGenderFromNik(val);
                          if (autoGen) {
                            updateNestedField('personal_info', 'gender', autoGen);
                          }
                        }}
                        className="rounded-sm border-slate-200"
                        placeholder="Contoh: 351710..."
                      />
                    </div>
                    <div className="space-y-2">
                      <Label>Jenis Kelamin</Label>
                      <Select
                        value={formData.personal_info?.gender || ''}
                        onValueChange={val => updateNestedField('personal_info', 'gender', val)}
                      >
                        <SelectTrigger className="rounded-sm border-slate-200">
                          <SelectValue placeholder="Pilih Jenis Kelamin" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="male">Laki-laki</SelectItem>
                          <SelectItem value="female">Perempuan</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="space-y-2"><Label>NPWP</Label><Input value={formData.personal_info?.tax_id_npwp || ''} onChange={e => updateNestedField('personal_info', 'tax_id_npwp', e.target.value)} className="rounded-sm border-slate-200" /></div>
                    <div className="space-y-2"><Label>Nomor WhatsApp/HP</Label><Input value={formData.personal_info?.phone || ''} onChange={e => updateNestedField('personal_info', 'phone', e.target.value)} className="rounded-sm border-slate-200" placeholder="Contoh: 08123456789" /></div>
                    <div className="space-y-2"><Label>Alamat Email</Label><Input type="email" value={formData.personal_info?.email || ''} onChange={e => updateNestedField('personal_info', 'email', e.target.value)} className="rounded-sm border-slate-200" placeholder="Contoh: nama@domain.com" /></div>
                    <div className="space-y-2">
                      <Label>Alamat sesuai KTP</Label>
                      <Input value={formData.personal_info?.address || ''} onChange={e => updateNestedField('personal_info', 'address', e.target.value)} disabled={saving} className="rounded-sm border-slate-200" placeholder="Contoh: JLN ANGGREK 63, DSN KALIJARING, RT 007/RW 001, KEL. KALIKEJAMBON, KEC. TEMBELANG, KAB. JOMBANG" />
                    </div>
                    <div className="space-y-2 rounded-md border border-slate-200 p-3">
                      <Label>Dokumen KTP</Label>
                      {editingEmployee?.id ? (
                        <>
                          <p className="text-xs text-slate-600">
                            {ktpDocument?.fileName
                              ? `${ktpDocument.fileName}${formatKtpUploadedAt(ktpDocument.uploadedAt) ? ` · diunggah ${formatKtpUploadedAt(ktpDocument.uploadedAt)}` : ''}`
                              : 'Belum ada KTP yang diunggah.'}
                          </p>
                          <div className="flex flex-wrap gap-2">
                            {ktpDocument?.fileName && (
                              <Button type="button" variant="outline" size="sm" onClick={() => void previewKtp()} disabled={ktpBusy || saving}>
                                Lihat KTP
                              </Button>
                            )}
                            <label className="inline-flex cursor-pointer items-center rounded-md border border-slate-200 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50">
                              {ktpDocument?.fileName ? 'Ganti berkas' : 'Unggah KTP'}
                              <input
                                type="file"
                                accept="image/*,application/pdf"
                                className="sr-only"
                                disabled={ktpBusy || saving}
                                onChange={(event) => {
                                  const file = event.target.files?.[0];
                                  event.target.value = '';
                                  if (file) void uploadKtp(file);
                                }}
                              />
                            </label>
                          </div>
                          {ktpPreview && ktpPreview.employeeId === editingEmployee?.id && (
                            ktpPreview.type === 'application/pdf'
                              ? <iframe src={ktpPreview.url} title="KTP" className="h-96 w-full rounded border border-slate-200" />
                              // Blob URL from an authorized fetch, which next/image does not serve.
                              // eslint-disable-next-line @next/next/no-img-element
                              : <img src={ktpPreview.url} alt="KTP" className="max-h-96 rounded border border-slate-200" />
                          )}
                        </>
                      ) : (
                        <p className="text-xs text-slate-500">Simpan data pegawai terlebih dahulu, lalu unggah KTP.</p>
                      )}
                    </div>
                  </div>
                </EmployeeFormPanel>
                <EmployeeFormPanel value="kepegawaian" tabbed={isEditingEmployee} className="grid gap-x-8 gap-y-6 md:grid-cols-2">
                  <div className="min-w-0 space-y-4">
                    <h3 className="text-sm font-bold text-slate-900 uppercase tracking-wider">Pekerjaan</h3>
                    <div className="space-y-2">
                      <Label>Jabatan</Label>
                      <Input
                        placeholder="Belum ada jabatan struktural"
                        value={formData.employment_profile?.job_role || ''}
                        readOnly
                        disabled
                        className="rounded-sm border-slate-200 bg-slate-50 text-slate-500 cursor-not-allowed"
                      />
                    </div>
                    <div className="space-y-2">
                      <Label>Departemen / Unit</Label>
                      {!isCustomDept ? (
                        <Select
                          value={formData.employment_profile?.department_unit || ''}
                          onValueChange={(val) => {
                            if (val === '__ADD_NEW__') {
                              setIsCustomDept(true);
                              updateNestedField('employment_profile', 'department_unit', '');
                            } else {
                              updateNestedField('employment_profile', 'department_unit', val);
                            }
                          }}
                        >
                          <SelectTrigger className="rounded-sm border-slate-200 bg-white text-xs h-10 w-full">
                            <SelectValue placeholder="Pilih Departemen / Unit" />
                          </SelectTrigger>
                          <SelectContent className="bg-white rounded-md border-slate-100 shadow-xl max-h-48 overflow-y-auto z-[9999]">
                            {(() => {
                              const listToUse = departmentOptions;
                              const currentVal = formData.employment_profile?.department_unit;
                              const options = currentVal && !listToUse.includes(currentVal)
                                ? [...listToUse, currentVal]
                                : listToUse;
                              return (
                                <>
                                  {options.map(dept => (
                                    <SelectItem key={dept} value={dept} className="text-xs">
                                      {dept}
                                    </SelectItem>
                                  ))}
                                  <SelectItem value="__ADD_NEW__" className="text-xs font-semibold text-indigo-600 focus:text-indigo-700">
                                    + Tambah Departemen Baru
                                  </SelectItem>
                                </>
                              );
                            })()}
                          </SelectContent>
                        </Select>
                      ) : (
                        <div className="space-y-2">
                          <div className="flex gap-2">
                            <Input
                              placeholder="Ketik Departemen Baru (misal: REKTORAT)"
                              value={customDeptValue}
                              onChange={(e) => setCustomDeptValue(e.target.value)}
                              className="rounded-sm border-slate-200 text-xs h-10 flex-1 bg-white"
                            />
                            <Button
                              type="button"
                              variant="outline"
                              onClick={() => {
                                setIsCustomDept(false);
                                setCustomDeptValue('');
                                updateNestedField('employment_profile', 'department_unit', '');
                              }}
                              className="rounded-sm border-slate-200 text-xs h-10 px-3 hover:bg-slate-50"
                            >
                              Batal
                            </Button>
                          </div>
                        </div>
                      )}
                    </div>
                    <div className="space-y-2">
                      <Label>Tanggal Mulai Kerja</Label>
                      <Input
                        type="date"
                        value={formData.employment_profile?.date_of_hire || ''}
                        onChange={e => updateNestedField('employment_profile', 'date_of_hire', e.target.value)}
                        className="rounded-sm border-slate-200"
                      />
                      {formData.employment_profile?.date_of_hire && (
                        <p className="text-[11px] text-slate-500">
                          Masa Kerja: <span className="font-semibold text-slate-700">{calculateMasaKerjaDelta(formData.employment_profile.date_of_hire)}</span> · Digunakan untuk <span className="text-sky-600 font-semibold">Jatah Cuti</span>
                        </p>
                      )}
                    </div>
                    <div className="space-y-2">
                      <Label>Tanggal Diakui</Label>
                      <Input
                        type="date"
                        value={formData.employment_profile?.date_recognized || ''}
                        onChange={e => updateNestedField('employment_profile', 'date_recognized', e.target.value)}
                        className="rounded-sm border-slate-200"
                      />
                      {formData.employment_profile?.date_recognized && (
                        <p className="text-[11px] text-slate-500">
                          Masa Kerja: <span className="font-semibold text-slate-700">{calculateMasaKerjaDelta(formData.employment_profile.date_recognized)}</span> · Digunakan untuk <span className="text-indigo-600 font-semibold">Gaji Pokok</span>
                        </p>
                      )}
                    </div>
                    {isDialogOpen && editingEmployee && user && canEditEmployees && (
                      <LoyalisBirthDateField
                        key={editingEmployee.id || getEmpId(editingEmployee)}
                        employeeId={editingEmployee.id || getEmpId(editingEmployee)}
                        nik={editingEmployee.personal_info?.nik || editingEmployee.nik}
                        today={familyReviewToday}
                        userId={user.uid}
                        onUnsavedChange={setHasUnsavedBirthDate}
                      />
                    )}
                    <div className="p-4 bg-slate-50 rounded-md border border-slate-100 flex items-center justify-between">
                      <div><h4 className="font-semibold text-slate-800 text-sm">Status Kepegawaian</h4><p className="text-xs text-slate-500 mt-0.5">Aktif atau sudah keluar?</p></div>
                      <Badge onClick={() => updateNestedField('personal_info', 'status', formData.personal_info?.status === 'AKTIF' ? 'KELUAR' : 'AKTIF')} className={`cursor-pointer px-4 py-1.5 rounded-sm border-none transition-all ${formData.personal_info?.status === 'AKTIF' ? 'bg-indigo-600 text-white shadow-lg shadow-indigo-100' : 'bg-slate-200 text-slate-600'}`}>
                        {formData.personal_info?.status === 'AKTIF' ? 'Aktif' : 'Non-Aktif / Keluar'}
                      </Badge>
                    </div>
                  </div>
                  <div className="min-w-0 space-y-4">
                    <h3 className="text-sm font-bold text-slate-900 uppercase tracking-wider">Akademik &amp; KJM</h3>
                    <div className="grid grid-cols-2 gap-3">
                      <div className="col-span-2 space-y-2">
                        <Label>Pendidikan</Label>
                        <Select
                          value={formData.academic_and_tier?.education_level || ''}
                          onValueChange={(val) => updateNestedField('academic_and_tier', 'education_level', val)}
                        >
                          <SelectTrigger className="rounded-sm border-slate-200 bg-white text-xs h-10 w-full">
                            <SelectValue placeholder="Pilih Pendidikan" />
                          </SelectTrigger>
                          <SelectContent className="bg-white rounded-md border-slate-100 shadow-xl max-h-48 overflow-y-auto z-[9999]">
                            {(() => {
                              const currentVal = formData.academic_and_tier?.education_level;
                              const options = currentVal && !eduLevels.includes(currentVal)
                                ? [...eduLevels, currentVal]
                                : eduLevels;
                              return options.map(level => (
                                <SelectItem key={level} value={level} className="text-xs">
                                  {level}
                                </SelectItem>
                              ));
                            })()}
                          </SelectContent>
                        </Select>
                      </div>
                      <div className="col-span-2 rounded-md border border-indigo-100 bg-indigo-50/50 p-3 space-y-3">
                        <div>
                          <h4 className="text-xs font-bold uppercase tracking-wider text-indigo-900">Konfigurasi KJM</h4>
                          <p className="mt-1 text-[11px] leading-relaxed text-indigo-700">
                            Tipe Loyalis dan status dosen disimpan terpisah. Keluarga dapat memiliki isDosen = Ya.
                          </p>
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <div className="space-y-2">
                            <Label>Tipe Loyalis</Label>
                            <Select
                              value={normalizeLoyalisType(formData.loyalisType) || '__UNSET__'}
                              onValueChange={(value) =>
                                setFormData((prev: any) => ({
                                  ...prev,
                                  loyalisType: value === '__UNSET__' ? null : value,
                                }))
                              }
                            >
                              <SelectTrigger className="rounded-sm border-slate-200 bg-white text-xs h-10 w-full">
                                <SelectValue placeholder="Pilih Tipe Loyalis" />
                              </SelectTrigger>
                              <SelectContent className="bg-white rounded-md border-slate-100 shadow-xl z-[9999]">
                                <SelectItem value="__UNSET__" className="text-xs">Belum ditentukan</SelectItem>
                                {LOYALIS_TYPE_OPTIONS.map((type) => (
                                  <SelectItem key={type} value={type} className="text-xs">
                                    {type}
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          </div>
                          <div className="space-y-2">
                            <Label>Dosen (isDosen)</Label>
                            <Select
                              value={normalizeIsDosen(formData.isDosen) === null ? '__UNSET__' : String(normalizeIsDosen(formData.isDosen))}
                              onValueChange={(value) =>
                                setFormData((prev: any) => ({
                                  ...prev,
                                  isDosen: value === '__UNSET__' ? null : value === 'true',
                                }))
                              }
                            >
                              <SelectTrigger className="rounded-sm border-slate-200 bg-white text-xs h-10 w-full">
                                <SelectValue placeholder="Pilih Status Dosen" />
                              </SelectTrigger>
                              <SelectContent className="bg-white rounded-md border-slate-100 shadow-xl z-[9999]">
                                <SelectItem value="__UNSET__" className="text-xs">Belum ditentukan</SelectItem>
                                <SelectItem value="true" className="text-xs">Ya — Dosen</SelectItem>
                                <SelectItem value="false" className="text-xs">Tidak</SelectItem>
                              </SelectContent>
                            </Select>
                          </div>
                        </div>
                      </div>
                      {/* Golongan is managed by the payroll roles. */}
                      {!isLoyalisAdmin && (
                        <div className="space-y-2">
                          <Label>Golongan</Label>
                          <Select
                            value={formData.academic_and_tier?.level_code || ''}
                            onValueChange={(val) => updateNestedField('academic_and_tier', 'level_code', val)}
                          >
                            <SelectTrigger className="rounded-sm border-slate-200 bg-white text-xs h-10 w-full">
                              <SelectValue placeholder="Pilih Golongan" />
                            </SelectTrigger>
                            <SelectContent className="bg-white rounded-md border-slate-100 shadow-xl max-h-48 overflow-y-auto z-[9999]">
                              {(() => {
                                const whiteGrades = loyalisGradeOptions;
                                const currentVal = formData.academic_and_tier?.level_code;
                                const options = currentVal && !whiteGrades.includes(currentVal)
                                  ? [...whiteGrades, currentVal]
                                  : whiteGrades;
                                return options.map(code => (
                                  <SelectItem key={code} value={code} className="text-xs">
                                    {code}
                                  </SelectItem>
                                ));
                              })()}
                            </SelectContent>
                          </Select>
                        </div>
                      )}
                      <div className={isLoyalisAdmin ? "col-span-2 space-y-2" : "space-y-2"}>
                        <Label>Beban Kerja</Label>
                        <Select
                          value={formData.academic_and_tier?.functional_tier !== undefined && formData.academic_and_tier?.functional_tier !== null && formData.academic_and_tier?.functional_tier !== '' ? String(formData.academic_and_tier.functional_tier) : ''}
                          onValueChange={(val) => updateNestedField('academic_and_tier', 'functional_tier', val !== undefined && val !== null && val !== '' ? Number(val) : null)}
                        >
                          <SelectTrigger className="rounded-sm border-slate-200 bg-white text-xs h-10 w-full">
                            <SelectValue placeholder="Pilih Beban Kerja" />
                          </SelectTrigger>
                          <SelectContent className="bg-white rounded-md border-slate-100 shadow-xl max-h-48 overflow-y-auto z-[9999]">
                            {Array.from({ length: 17 }, (_, idx) => String(idx)).map((tierCode) => (
                              <SelectItem key={tierCode} value={tierCode} className="text-xs">
                                Beban {tierCode}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    </div>
                    <div className="space-y-2">
                      <Label>Kredit Kumulatif</Label>
                      <Select
                        value={formData.kepangkatan?.cummulativeCredit !== undefined && formData.kepangkatan?.cummulativeCredit !== null ? String(formData.kepangkatan.cummulativeCredit) : '0'}
                        onValueChange={(val) => updateNestedField('kepangkatan', 'cummulativeCredit', Number(val) || 0)}
                      >
                        <SelectTrigger className="rounded-sm border-slate-200 bg-white text-xs h-10 w-full">
                          <SelectValue placeholder="Pilih Kredit Kumulatif" />
                        </SelectTrigger>
                        <SelectContent className="bg-white rounded-md border-slate-100 shadow-xl max-h-48 overflow-y-auto z-[9999]">
                          {(() => {
                            const credits = [0, 100, 150, 200, 300, 400, 550, 700, 850, 1050];
                            const creditLabels: Record<number, string> = {
                              0: '0 / Belum Ada',
                              100: '100 (Asisten Ahli)',
                              150: '150 (Asisten Ahli)',
                              200: '200 (Lektor A)',
                              300: '300 (Lektor B)',
                              400: '400 (Lektor Kepala)',
                              550: '550 (Lektor Kepala)',
                              700: '700 (Lektor Kepala)',
                              850: '850 (Guru Besar)',
                              1050: '1050 (Guru Besar)'
                            };
                            const currentVal = formData.kepangkatan?.cummulativeCredit;
                            const options = currentVal !== undefined && currentVal !== null && !credits.includes(Number(currentVal))
                              ? [...credits, Number(currentVal)].sort((a, b) => a - b)
                              : credits;
                            return options.map(val => (
                              <SelectItem key={val} value={String(val)} className="text-xs">
                                {creditLabels[val] || String(val)}
                              </SelectItem>
                            ));
                          })()}
                        </SelectContent>
                      </Select>
                    </div>
                  </div>
                </EmployeeFormPanel>
                <EmployeeFormPanel value="tanggungan" tabbed={isEditingEmployee}>
                  <h3 className="text-sm font-bold text-slate-900 uppercase tracking-wider">Tanggungan Keluarga (Untuk Tunjangan)</h3>
                  <FamilyAllowanceFields value={formData.family_allowance_metrics} focusChildId={focusChildId}
                    onChange={family_allowance_metrics => setFormData((prev: FormData) => ({ ...prev, family_allowance_metrics }))} />
                </EmployeeFormPanel>
                <EmployeeFormPanel value="gaji" tabbed={isEditingEmployee}>
                  <div className="space-y-4">
                    <h3 className="text-sm font-bold text-slate-900 uppercase tracking-wider">Rekening Bank</h3>
                    <div className="grid gap-4 sm:grid-cols-2">
                      <div className="space-y-2"><Label>Nama Bank</Label><Input className="rounded-sm" value={formData.banking_info?.bank_name || ''} onChange={e => updateNestedField('banking_info', 'bank_name', e.target.value)} /></div>
                      <div className="space-y-2"><Label>Nomor Rekening</Label><Input className="rounded-sm" value={formData.banking_info?.account_number || ''} onChange={e => updateNestedField('banking_info', 'account_number', e.target.value)} /></div>
                    </div>
                  </div>
                  <div className="border-t border-slate-100 pt-4 space-y-4">
                    <h3 className="text-sm font-bold text-slate-900 uppercase tracking-wider flex items-center gap-2">
                      <Coins className="w-4 h-4 text-indigo-500" />
                      Nilai Konstanta Gaji &amp; Potongan
                    </h3>

                    {/* Tunjangan / Earnings */}
                    <div className="p-4 bg-emerald-50/70 rounded-md border border-emerald-100 space-y-3">
                      <h4 className="text-xs font-bold text-emerald-800 uppercase tracking-wider">Tunjangan Tetap (Earning)</h4>
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-3">
                        <div className="space-y-2">
                          <Label className="text-[10px] font-semibold text-slate-500 uppercase tracking-wider">Tunjangan Jaminan Sosial Ketenagakerjaan</Label>
                          <div className="flex items-center h-8 rounded-sm bg-white border border-slate-200 px-2.5 focus-within:border-emerald-400 focus-within:ring-1 focus-within:ring-emerald-200 transition-all">
                            <span className="text-xs font-semibold text-slate-400 mr-1 select-none">Rp</span>
                            <input
                              type="text"
                              value={formData.bpjs?.t_bpjs_tk ? formatNumberWithDots(formData.bpjs.t_bpjs_tk) : ''}
                              onChange={e => updateNestedField('bpjs', 't_bpjs_tk', parseDotsToNumber(e.target.value))}
                              placeholder="0"
                              className="w-full bg-transparent border-none p-0 h-full text-right text-sm outline-none focus:outline-none focus:ring-0 focus:border-none tabular-nums text-slate-900 font-sans"
                            />
                          </div>
                        </div>
                        <div className="space-y-2">
                          <Label className="text-[10px] font-semibold text-slate-500 uppercase tracking-wider">Tunjangan Jaminan Kesehatan</Label>
                          <div className="flex items-center h-8 rounded-sm bg-white border border-slate-200 px-2.5 focus-within:border-emerald-400 focus-within:ring-1 focus-within:ring-emerald-200 transition-all">
                            <span className="text-xs font-semibold text-slate-400 mr-1 select-none">Rp</span>
                            <input
                              type="text"
                              value={formData.bpjs?.t_bpjs_kes ? formatNumberWithDots(formData.bpjs.t_bpjs_kes) : ''}
                              onChange={e => updateNestedField('bpjs', 't_bpjs_kes', parseDotsToNumber(e.target.value))}
                              placeholder="0"
                              className="w-full bg-transparent border-none p-0 h-full text-right text-sm outline-none focus:outline-none focus:ring-0 focus:border-none tabular-nums text-slate-900 font-sans"
                            />
                          </div>
                        </div>
                        <div className="space-y-2">
                          <Label className="text-[10px] font-semibold text-slate-500 uppercase tracking-wider">T. Beras</Label>
                          <div className="flex items-center h-8 rounded-sm bg-white border border-slate-200 px-2.5 focus-within:border-emerald-400 focus-within:ring-1 focus-within:ring-emerald-200 transition-all">
                            <span className="text-xs font-semibold text-slate-400 mr-1 select-none">Rp</span>
                            <input
                              type="text"
                              value={formData.salaryProfile?.tunjanganBeras ? formatNumberWithDots(formData.salaryProfile.tunjanganBeras) : ''}
                              onChange={e => updateNestedField('salaryProfile', 'tunjanganBeras', parseDotsToNumber(e.target.value))}
                              placeholder="0"
                              className="w-full bg-transparent border-none p-0 h-full text-right text-sm outline-none focus:outline-none focus:ring-0 focus:border-none tabular-nums text-slate-900 font-sans"
                            />
                          </div>
                        </div>

                        <div className="space-y-2">
                          <Label className="text-[10px] font-semibold text-slate-500 uppercase tracking-wider">T. Instruksional</Label>
                          <div className="flex items-center h-8 rounded-sm bg-white border border-slate-200 px-2.5 focus-within:border-emerald-400 focus-within:ring-1 focus-within:ring-emerald-200 transition-all">
                            <span className="text-xs font-semibold text-slate-400 mr-1 select-none">Rp</span>
                            <input
                              type="text"
                              value={formData.t_instruksional ? formatNumberWithDots(formData.t_instruksional) : ''}
                              onChange={e => setFormData((prev: any) => ({ ...prev, t_instruksional: parseDotsToNumber(e.target.value) }))}
                              placeholder="0"
                              className="w-full bg-transparent border-none p-0 h-full text-right text-sm outline-none focus:outline-none focus:ring-0 focus:border-none tabular-nums text-slate-900 font-sans"
                            />
                          </div>
                        </div>
                        <div className="space-y-2">
                          <Label htmlFor="loyalis-developer-allowance" className="text-[10px] font-semibold text-slate-500 uppercase tracking-wider">{DEVELOPER_ALLOWANCE_LABEL}</Label>
                          <div className="flex items-center h-8 rounded-sm bg-white border border-slate-200 px-2.5 focus-within:border-emerald-400 focus-within:ring-1 focus-within:ring-emerald-200 transition-all">
                            <span className="text-xs font-semibold text-slate-400 mr-1 select-none" aria-hidden="true">Rp</span>
                            <input
                              id="loyalis-developer-allowance"
                              type="text"
                              inputMode="numeric"
                              value={formatNumberWithDots(developerAllowanceAmount(formData.t_developer))}
                              onChange={e => setFormData((prev: FormData) => ({ ...prev, t_developer: parseDotsToNumber(e.target.value) }))}
                              placeholder="0"
                              className="w-full bg-transparent border-none p-0 h-full text-right text-sm outline-none focus:outline-none focus:ring-0 focus:border-none tabular-nums text-slate-900 font-sans"
                            />
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* Potongan / Deductions */}
                    <div className="p-4 bg-rose-50/70 rounded-md border border-rose-100 space-y-3">
                      <h4 className="text-xs font-bold text-rose-800 uppercase tracking-wider">Potongan Tetap (Deduction)</h4>
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                        <div className="space-y-2">
                          <Label className="text-[10px] font-semibold text-slate-500 uppercase tracking-wider">Koperasi Rochmad</Label>
                          <div className="flex items-center h-8 rounded-sm bg-white border border-slate-200 px-2.5 focus-within:border-red-400 focus-within:ring-1 focus-within:ring-red-200 transition-all">
                            <span className="text-xs font-semibold text-slate-400 mr-1 select-none">Rp</span>
                            <input
                              type="text"
                              value={formData.deductions?.koperasiRochmad ? formatNumberWithDots(formData.deductions.koperasiRochmad) : ''}
                              onChange={e => updateNestedField('deductions', 'koperasiRochmad', parseDotsToNumber(e.target.value))}
                              placeholder="0"
                              className="w-full bg-transparent border-none p-0 h-full text-right text-sm outline-none focus:outline-none focus:ring-0 focus:border-none tabular-nums text-slate-900 font-sans"
                            />
                          </div>
                        </div>
                        <div className="space-y-2">
                          <Label className="text-[10px] font-semibold text-slate-500 uppercase tracking-wider">Potongan Jaminan Sosial</Label>
                          <div className="flex items-center h-8 rounded-sm bg-white border border-slate-200 px-2.5 focus-within:border-red-400 focus-within:ring-1 focus-within:ring-red-200 transition-all">
                            <span className="text-xs font-semibold text-slate-400 mr-1 select-none">Rp</span>
                            <input
                              type="text"
                              value={formData.bpjs?.deductionAmount ? formatNumberWithDots(formData.bpjs.deductionAmount) : ''}
                              onChange={e => updateNestedField('bpjs', 'deductionAmount', parseDotsToNumber(e.target.value))}
                              placeholder="0"
                              className="w-full bg-transparent border-none p-0 h-full text-right text-sm outline-none focus:outline-none focus:ring-0 focus:border-none tabular-nums text-slate-900 font-sans"
                            />
                          </div>
                        </div>
                        <div className="space-y-2">
                          <Label className="text-[10px] font-semibold text-slate-500 uppercase tracking-wider">Potongan Tabungan</Label>
                          <div className="flex items-center h-8 rounded-sm bg-white border border-slate-200 px-2.5 focus-within:border-red-400 focus-within:ring-1 focus-within:ring-red-200 transition-all">
                            <span className="text-xs font-semibold text-slate-400 mr-1 select-none">Rp</span>
                            <input
                              type="text"
                              value={formData.savings?.deductionAmount ? formatNumberWithDots(formData.savings.deductionAmount) : ''}
                              onChange={e => updateNestedField('savings', 'deductionAmount', parseDotsToNumber(e.target.value))}
                              placeholder="0"
                              className="w-full bg-transparent border-none p-0 h-full text-right text-sm outline-none focus:outline-none focus:ring-0 focus:border-none tabular-nums text-slate-900 font-sans"
                            />
                          </div>
                        </div>
                        <div className="space-y-2">
                          <Label className="text-[10px] font-semibold text-slate-500 uppercase tracking-wider">Potongan Zakat Infaq</Label>
                          <div className="flex items-center h-8 rounded-sm bg-white border border-slate-200 px-2.5 focus-within:border-red-400 focus-within:ring-1 focus-within:ring-red-200 transition-all">
                            <span className="text-xs font-semibold text-slate-400 mr-1 select-none">Rp</span>
                            <input
                              type="text"
                              value={formData.ziz?.deductionAmount ? formatNumberWithDots(formData.ziz.deductionAmount) : ''}
                              onChange={e => updateNestedField('ziz', 'deductionAmount', parseDotsToNumber(e.target.value))}
                              placeholder="0"
                              className="w-full bg-transparent border-none p-0 h-full text-right text-sm outline-none focus:outline-none focus:ring-0 focus:border-none tabular-nums text-slate-900 font-sans"
                            />
                          </div>
                        </div>
                        <div className="space-y-2">
                          <Label className="text-[10px] font-semibold text-slate-500 uppercase tracking-wider">BNI Simponi / THT</Label>
                          <div className="flex items-center h-8 rounded-sm bg-white border border-slate-200 px-2.5 focus-within:border-red-400 focus-within:ring-1 focus-within:ring-red-200 transition-all">
                            <span className="text-xs font-semibold text-slate-400 mr-1 select-none">Rp</span>
                            <input
                              type="text"
                              value={formData.tht?.deductionAmount ? formatNumberWithDots(formData.tht.deductionAmount) : ''}
                              onChange={e => updateNestedField('tht', 'deductionAmount', parseDotsToNumber(e.target.value))}
                              placeholder="0"
                              className="w-full bg-transparent border-none p-0 h-full text-right text-sm outline-none focus:outline-none focus:ring-0 focus:border-none tabular-nums text-slate-900 font-sans"
                            />
                          </div>
                        </div>
                        <div className="space-y-2">
                          <Label className="text-[10px] font-semibold text-slate-500 uppercase tracking-wider">Potongan Pinlu</Label>
                          <div className="flex items-center h-8 rounded-sm bg-white border border-slate-200 px-2.5 focus-within:border-red-400 focus-within:ring-1 focus-within:ring-red-200 transition-all">
                            <span className="text-xs font-semibold text-slate-400 mr-1 select-none">Rp</span>
                            <input
                              type="text"
                              value={formData.pinlu?.deductionAmount ? formatNumberWithDots(formData.pinlu.deductionAmount) : ''}
                              onChange={e => updateNestedField('pinlu', 'deductionAmount', parseDotsToNumber(e.target.value))}
                              placeholder="0"
                              className="w-full bg-transparent border-none p-0 h-full text-right text-sm outline-none focus:outline-none focus:ring-0 focus:border-none tabular-nums text-slate-900 font-sans"
                            />
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>

                  <div className="border-t border-slate-100 pt-4 space-y-4">
                    <h3 className="text-sm font-bold text-slate-900 uppercase tracking-wider flex items-center gap-2">
                      <Building2 className="w-4 h-4 text-indigo-500" />
                      Tunjangan Jabatan Struktural Tambahan
                    </h3>

                    {/* Existing positions list */}
                    <div className="space-y-2">
                      {(() => {
                        const positions = formData.employment_profile?.structural_positions || [];
                        const positionsWithIndex = positions.map((pos: any, idx: number) => ({ ...pos, originalIndex: idx }));
                        // Admin Karyawan sees no pay, so the pay-ranked order (which would reveal it) is skipped for them.
                        const sorted = isLoyalisAdmin
                          ? positionsWithIndex
                          : [...positionsWithIndex].sort((a: any, b: any) => (Number(b.allowance) || 0) - (Number(a.allowance) || 0));
                        return sorted.map((pos: any, posIdx: number) => {
                          const originalAllowance = Number(pos.allowance) || 0;
                          const halvedAllowance = posIdx === 0 ? originalAllowance : Math.round(originalAllowance / 2);

                          return (
                            <div key={pos.originalIndex} className="flex items-center gap-3 bg-slate-50 p-3 rounded-md border border-slate-100">
                              <div className="flex-1 font-semibold text-slate-800 text-xs">
                                {pos.name}
                              </div>
                              <div className="w-36 text-xs text-slate-600">{pos.satker}</div>
                              {!isLoyalisAdmin && (
                              <div className="w-64 text-right font-bold text-indigo-600 text-xs">
                                {posIdx === 0 ? (
                                  <span>Rp {originalAllowance.toLocaleString('id-ID')}</span>
                                ) : (
                                  <span className="flex flex-col items-end">
                                    <span className="text-[10px] text-slate-400 font-normal line-through">Rp {originalAllowance.toLocaleString('id-ID')}</span>
                                    <span className="flex items-center gap-1.5 mt-0.5">
                                      <span className="text-[10px] text-amber-600 font-medium bg-amber-50 px-1.5 py-0.5 rounded-sm border border-amber-100">Dipotong 50%</span>
                                      <span>Rp {halvedAllowance.toLocaleString('id-ID')}</span>
                                    </span>
                                  </span>
                                )}
                              </div>
                              )}
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                onClick={() => {
                                  updateStructuralPositions(positions.filter((_: any, idx: number) => idx !== pos.originalIndex));
                                }}
                                className="h-8 w-8 text-slate-400 hover:text-red-500 rounded-sm shrink-0"
                              >
                                <Trash2 className="w-4 h-4" />
                              </Button>
                            </div>
                          );
                        });
                      })()}
                      {(formData.employment_profile?.structural_positions || []).length === 0 && (
                        <p className="text-xs text-slate-400 italic">Belum ada tunjangan jabatan struktural tambahan.</p>
                      )}
                    </div>

                    {/* Admin Karyawan picks from the existing positions (no free text, no pay); Super Admin can also define one */}
                    {isLoyalisAdmin ? (
                      <StructuralPositionPicker
                        options={dbPositions.map(({ id, name, satker }) => ({ id, name, satker }))}
                        taken={formData.employment_profile?.structural_positions || []}
                        onPick={(id) => {
                          const picked = dbPositions.find(pos => pos.id === id);
                          if (!picked) return;
                          const current = formData.employment_profile?.structural_positions || [];
                          updateStructuralPositions([
                            ...current,
                            { name: picked.name, allowance: picked.allowance, satker: picked.satker },
                          ]);
                        }}
                      />
                    ) : (
                    <div className="flex flex-wrap md:flex-nowrap gap-3 items-end bg-slate-50/50 p-4 rounded-md border border-slate-100">
                      <div className="flex-1 space-y-1.5 min-w-[200px] relative" ref={suggestionRef}>
                        <Label className="text-[10px] font-bold text-slate-500 uppercase tracking-wider">Nama Jabatan</Label>
                        <Input
                          placeholder="Contoh: Kaprodi Bahasa Inggris"
                          value={newPosName}
                          onChange={(e) => {
                            setNewPosName(e.target.value);
                            setShowSuggestions(true);
                          }}
                          onFocus={() => setShowSuggestions(true)}
                          onKeyDown={(e) => {
                            if (e.key === 'Escape') {
                              setShowSuggestions(false);
                            }
                          }}
                          className="rounded-sm border-slate-200 text-sm h-8 bg-white"
                        />
                        {showSuggestions && dbPositions.filter(pos => pos.name.toLowerCase().includes(newPosName.toLowerCase())).length > 0 && (
                          <div className="absolute left-0 right-0 top-full mt-1 bg-white border border-slate-200 rounded-md shadow-lg max-h-60 overflow-y-auto z-[9999]">
                            {dbPositions
                              .filter(pos => pos.name.toLowerCase().includes(newPosName.toLowerCase()))
                              .map((pos) => (
                                <button
                                  key={pos.id}
                                  type="button"
                                  onClick={() => {
                                    setNewPosName(pos.name);
                                    setNewPosSatker(pos.satker);
                                    setNewPosAllowance(pos.allowance);
                                    setShowSuggestions(false);
                                  }}
                                  className="w-full text-left px-3 py-2.5 text-xs hover:bg-indigo-50/50 hover:text-indigo-600 border-b border-slate-50 last:border-0 flex justify-between items-center transition-colors"
                                >
                                  <span className="font-semibold text-slate-700">{pos.name}</span>
                                  <span className="text-[10px] text-slate-400 bg-slate-100 px-1.5 py-0.5 rounded-sm border border-slate-200 ml-2 shrink-0">
                                    {pos.satker}
                                  </span>
                                </button>
                              ))}
                          </div>
                        )}
                      </div>
                      <div className="w-44 space-y-1.5">
                        <Label className="text-[10px] font-bold text-slate-500 uppercase tracking-wider">Satuan Kerja (Satker)</Label>
                        <Select
                          value={newPosSatker}
                          onValueChange={(val) => setNewPosSatker(val || '')}
                        >
                          <SelectTrigger className="rounded-sm border-slate-200 bg-white text-sm h-8 w-full">
                            <SelectValue placeholder="Pilih Satker" />
                          </SelectTrigger>
                          <SelectContent className="bg-white rounded-md border-slate-100 shadow-xl max-h-48 overflow-y-auto z-[9999]">
                            {(() => {
                              const listToUse = departmentOptions;
                              return listToUse.map(dept => (
                                <SelectItem key={dept} value={dept} className="text-xs">
                                  {dept}
                                </SelectItem>
                              ));
                            })()}
                          </SelectContent>
                        </Select>
                      </div>
                      <div className="w-36 space-y-1.5">
                        <Label className="text-[10px] font-bold text-slate-500 uppercase tracking-wider">Tunjangan (Rp)</Label>
                        <div className="flex items-center h-8 rounded-sm bg-white border border-slate-200 px-2.5 focus-within:border-emerald-400 focus-within:ring-1 focus-within:ring-emerald-200 transition-all">
                          <span className="text-xs font-semibold text-slate-400 mr-1 select-none">Rp</span>
                          <input
                            type="text"
                            value={newPosAllowance ? formatNumberWithDots(newPosAllowance) : ''}
                            onChange={(e) => {
                              const parsed = parseDotsToNumber(e.target.value);
                              setNewPosAllowance(parsed || '');
                            }}
                            placeholder="0"
                            className="w-full bg-transparent border-none p-0 h-full text-right text-sm outline-none focus:outline-none focus:ring-0 focus:border-none tabular-nums text-slate-900 font-sans"
                          />
                        </div>
                      </div>
                      <Button
                        type="button"
                        onClick={() => {
                          if (!newPosName.trim()) return;
                          const current = formData.employment_profile?.structural_positions || [];
                          updateStructuralPositions([
                            ...current,
                            {
                              name: newPosName.trim(),
                              allowance: Number(newPosAllowance) || 0,
                              satker: newPosSatker.trim()
                            }
                          ]);
                          setNewPosName('');
                          setNewPosAllowance('');
                          setNewPosSatker('');
                        }}
                        className="bg-indigo-600 hover:bg-indigo-700 text-white rounded-sm text-xs font-bold h-8 px-4 cursor-pointer shrink-0"
                      >
                        <Plus className="w-4 h-4 mr-1.5" /> Tambah
                      </Button>
                    </div>
                    )}
                  </div>
                </EmployeeFormPanel>
                </>
              ) : (
                <>
                <EmployeeFormPanel value="identitas" tabbed={isEditingEmployee}>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div className="space-y-2"><Label htmlFor="name">Nama Lengkap</Label><Input id="name" required value={formData.name || ''} onChange={e => setFormData({ ...formData, name: e.target.value })} className="rounded-sm border-slate-200" /></div>
                    <div className="space-y-2">
                      <Label htmlFor="nipy">NIPY Presensi</Label>
                      <Input
                        id="nipy"
                        value={
                          formData.nipy ||
                          (formData.nipyAssignment?.status === 'reserved'
                            ? `Nomor urut ${String(formData.nipyAssignment?.sequence || '').padStart(3, '0')} direservasi`
                            : 'Diterbitkan otomatis setelah data disimpan')
                        }
                        readOnly
                        className="rounded-sm border-slate-200 bg-slate-50 font-mono text-slate-600"
                      />
                      <p className="text-[11px] leading-relaxed text-slate-500">
                        {formData.nipy
                          ? `NIPY permanen · kode ${formData.nipyAssignment?.prefixCode || formData.nipy.slice(0, 2)} · urutan ${String(formData.nipyAssignment?.sequence || formData.nipy.slice(-3)).padStart(3, '0')}`
                          : formData.nipyAssignment?.status === 'reserved'
                            ? 'Isi tanggal mulai kerja untuk menyelesaikan NIPY dari nomor yang telah direservasi.'
                            : 'Formula memakai kategori, tanggal mulai kerja DDMMYY, dan urutan kategori.'}
                      </p>
                      {formData.nipy &&
                        formData.nipyAssignment &&
                        (formData.nipyAssignment.sourceStartDate !==
                          formData.employment?.startDate ||
                          formData.nipyAssignment.categoryGroup !==
                          getPekaryaNipyGroup(
                            formData.employment?.jobCategory,
                          )) && (
                          <p className="rounded-md bg-amber-50 px-2.5 py-2 text-[11px] font-medium text-amber-800">
                            Kategori atau tanggal mulai telah berubah. NIPY tetap
                            permanen; koreksi penerbitan hanya dapat dilakukan
                            Badan Keuangan atau Super Admin dengan alasan audit.
                          </p>
                        )}
                      {canVerifyPayroll(profile?.role) &&
                        editingEmployee?.nipy &&
                        editingEmployee?.nipyAssignment &&
                        (editingEmployee.nipyAssignment.sourceStartDate !==
                          editingEmployee.employment?.startDate ||
                          editingEmployee.nipyAssignment.categoryGroup !==
                          getPekaryaNipyGroup(
                            editingEmployee.employment?.jobCategory,
                          )) && (
                          <Button
                            type="button"
                            variant="outline"
                            onClick={() => {
                              setNipyCorrectionEmployee(editingEmployee);
                              setNipyCorrectionReason('');
                              setIsDialogOpen(false);
                            }}
                            className="h-9 w-full rounded-sm border-amber-200 bg-amber-50 text-xs font-semibold text-amber-800 hover:bg-amber-100"
                          >
                            Koreksi NIPY dari Data Tersimpan
                          </Button>
                        )}
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="nik">NIK (Nomor Induk Kependudukan)</Label>
                      <Input
                        id="nik"
                        value={formData.nik || ''}
                        onChange={e => {
                          const val = e.target.value;
                          const autoGen = deriveGenderFromNik(val);
                          setFormData((prev: any) => ({
                            ...prev,
                            nik: val,
                            gender: autoGen || prev.gender || '',
                          }));
                        }}
                        className="rounded-sm border-slate-200"
                      />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="gender">Jenis Kelamin</Label>
                      <Select
                        value={formData.gender || ''}
                        onValueChange={val => setFormData((prev: any) => ({ ...prev, gender: val }))}
                      >
                        <SelectTrigger id="gender" className="rounded-sm border-slate-200">
                          <SelectValue placeholder="Pilih Jenis Kelamin" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="male">Laki-laki</SelectItem>
                          <SelectItem value="female">Perempuan</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="space-y-2"><Label htmlFor="phoneNumber">Nomor WhatsApp/HP</Label><Input id="phoneNumber" value={formData.phoneNumber || ''} onChange={e => setFormData({ ...formData, phoneNumber: e.target.value })} className="rounded-sm border-slate-200" placeholder="Contoh: 08123456789" /></div>
                    <div className="space-y-2"><Label htmlFor="email">Alamat Email</Label><Input id="email" type="email" value={formData.email || ''} onChange={e => setFormData({ ...formData, email: e.target.value })} className="rounded-sm border-slate-200" placeholder="Contoh: nama@domain.com" /></div>
                    <div className="space-y-2 rounded-md border border-slate-200 p-3">
                      <Label>Dokumen KTP</Label>
                      {editingEmployee?.id ? (
                        <>
                          <p className="text-xs text-slate-600">
                            {ktpDocument?.fileName
                              ? `${ktpDocument.fileName}${formatKtpUploadedAt(ktpDocument.uploadedAt) ? ` · diunggah ${formatKtpUploadedAt(ktpDocument.uploadedAt)}` : ''}`
                              : 'Belum ada KTP yang diunggah.'}
                          </p>
                          <div className="flex flex-wrap gap-2">
                            {ktpDocument?.fileName && (
                              <Button type="button" variant="outline" size="sm" onClick={() => void previewKtp()} disabled={ktpBusy || saving}>
                                Lihat KTP
                              </Button>
                            )}
                            <label className="inline-flex cursor-pointer items-center rounded-md border border-slate-200 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50">
                              {ktpDocument?.fileName ? 'Ganti berkas' : 'Unggah KTP'}
                              <input
                                type="file"
                                accept="image/*,application/pdf"
                                className="sr-only"
                                disabled={ktpBusy || saving}
                                onChange={(event) => {
                                  const file = event.target.files?.[0];
                                  event.target.value = '';
                                  if (file) void uploadKtp(file);
                                }}
                              />
                            </label>
                          </div>
                          {ktpPreview && ktpPreview.employeeId === editingEmployee?.id && (
                            ktpPreview.type === 'application/pdf'
                              ? <iframe src={ktpPreview.url} title="KTP" className="h-96 w-full rounded border border-slate-200" />
                              // Blob URL from an authorized fetch, which next/image does not serve.
                              // eslint-disable-next-line @next/next/no-img-element
                              : <img src={ktpPreview.url} alt="KTP" className="max-h-96 rounded border border-slate-200" />
                          )}
                        </>
                      ) : (
                        <p className="text-xs text-slate-500">Simpan data pegawai terlebih dahulu, lalu unggah KTP.</p>
                      )}
                    </div>
                  </div>
                </EmployeeFormPanel>
                <EmployeeFormPanel value="kepegawaian" tabbed={isEditingEmployee}>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div className="space-y-2">
                      <Label>Kategori</Label>
                      <Select value={formData.employment?.jobCategory} onValueChange={val => setFormData((prev: any) => ({ ...prev, employment: { ...(prev.employment || { status: 'active', startDate: '', endDate: null }), jobCategory: val } as any }))}>
                        <SelectTrigger className="rounded-sm border-slate-200">
                          <SelectValue>
                            {formData.employment?.jobCategory || 'Pilih Kategori'}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectContent className="rounded-md">{JOB_CATEGORIES.map(cat => <SelectItem key={cat} value={cat}>{cat}</SelectItem>)}</SelectContent>
                      </Select>
                    </div>
                    {editingEmployee &&
                      formData.employment?.jobCategory !== editingEmployee.employment?.jobCategory && (
                        <div className="space-y-2 rounded-md border border-amber-200 bg-amber-50 p-3">
                          <Label htmlFor="category-effective-from">Tanggal Efektif Kategori</Label>
                          <Input className="rounded-sm"
                            id="category-effective-from"
                            type="date"
                            value={categoryEffectiveFrom}
                            onChange={(event) => setCategoryEffectiveFrom(event.target.value)}
                          />
                          <p className="text-xs text-amber-900">
                            Pilih tanggal 1 bulan ini (berlaku surut) atau tanggal 1 bulan depan. Riwayat bulan sebelumnya tetap memakai kategori lama. Bila tanggal 1 bulan depan, profil dan akun langsung berpindah kategori sementara slip bulan ini tetap memakai kategori lama. Simpan perubahan data lain secara terpisah.
                          </p>
                          {editingEmployee.employment?.jobCategory === 'SATPAM' &&
                            formData.employment?.jobCategory !== 'SATPAM' &&
                            editingSatpamTeam && (
                              <div className="space-y-2">
                                <Label>Pengganti di {editingSatpamTeam.id}</Label>
                                <Select value={replacementEmployeeId} onValueChange={(value) => setReplacementEmployeeId(value || '')}>
                                  <SelectTrigger className="rounded-sm border-amber-200 bg-white">
                                    <SelectValue placeholder="Pilih Satpam yang belum masuk regu" />
                                  </SelectTrigger>
                                  <SelectContent className="rounded-md">
                                    {availableSatpamReplacements.map((employee) => (
                                      <SelectItem key={getEmpId(employee)} value={getEmpId(employee)}>
                                        {getEmpName(employee)} ({getEmpId(employee)})
                                      </SelectItem>
                                    ))}
                                  </SelectContent>
                                </Select>
                              </div>
                            )}
                        </div>
                      )}
                    <div className="space-y-2">
                      <Label>Tanggal Mulai Kerja</Label>
                      <Input
                        type="date"
                        required={!editingEmployee && formData.flags?.isActive !== false}
                        value={formData.employment?.startDate || ''}
                        onChange={e => setFormData((prev: any) => ({
                          ...prev,
                          employment: {
                            ...(prev.employment || { status: 'active', jobCategory: 'OTHER', endDate: null }),
                            startDate: e.target.value
                          } as any
                        }))}
                        className="rounded-sm border-slate-200"
                      />
                      {formData.employment?.startDate && (
                        <p className="text-[11px] text-slate-500">
                          Masa Kerja: <span className="font-semibold text-slate-700">{calculateMasaKerjaDelta(formData.employment.startDate)}</span> · Digunakan untuk <span className="text-sky-600 font-semibold">Jatah Cuti</span>
                        </p>
                      )}
                    </div>
                    <div className="space-y-2">
                      <Label>Tanggal Diakui (Opsional)</Label>
                      <Input
                        type="date"
                        value={formData.employment?.dateRecognized || ''}
                        onChange={e => setFormData((prev: any) => ({
                          ...prev,
                          employment: {
                            ...(prev.employment || { status: 'active', jobCategory: 'OTHER', endDate: null }),
                            dateRecognized: e.target.value
                          } as any
                        }))}
                        className="rounded-sm border-slate-200"
                      />
                      {formData.employment?.dateRecognized && (
                        <p className="text-[11px] text-slate-500">
                          Masa Kerja: <span className="font-semibold text-slate-700">{calculateMasaKerjaDelta(formData.employment.dateRecognized)}</span> · Digunakan untuk <span className="text-indigo-600 font-semibold">Gaji Pokok</span>
                        </p>
                      )}
                    </div>
                    {/* Golongan is managed by the payroll roles. */}
                    {!isLoyalisAdmin && (
                      <div className="space-y-2">
                        <Label>Golongan (Grade)</Label>
                        <Select
                          value={formData.salaryProfile?.salaryGradeCode || ''}
                          onValueChange={(val) => setFormData((prev: any) => ({
                            ...prev,
                            salaryProfile: {
                              ...(prev.salaryProfile || { baseSalaryAmount: 0, salaryMatrixVersion: '2026_v1' }),
                              salaryGradeCode: val
                            } as any
                          }))}
                        >
                          <SelectTrigger className="rounded-sm border-slate-200 bg-white text-xs h-10 w-full">
                            <SelectValue placeholder="Pilih Golongan" />
                          </SelectTrigger>
                          <SelectContent className="bg-white rounded-md border-slate-100 shadow-xl max-h-48 overflow-y-auto z-[9999]">
                            {(() => {
                              const defaultBlueGrades = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M', 'N', 'O', 'P', 'Q', 'R'];
                              const blueGrades = gradeCodesBlue && gradeCodesBlue.length > 0 ? gradeCodesBlue : defaultBlueGrades;
                              const currentVal = formData.salaryProfile?.salaryGradeCode;
                              const options = currentVal && !blueGrades.includes(currentVal)
                                ? [...blueGrades, currentVal]
                                : blueGrades;
                              return options.map(code => (
                                <SelectItem key={code} value={code} className="text-xs">
                                  {code}
                                </SelectItem>
                              ));
                            })()}
                          </SelectContent>
                        </Select>
                      </div>
                    )}
                  </div>
                  <div className="p-4 bg-slate-50 rounded-md border border-slate-100 flex items-center justify-between">
                    <div><h4 className="font-semibold text-slate-800 text-sm">Status Kepegawaian</h4><p className="text-xs text-slate-500 mt-0.5">Aktif atau sudah keluar?</p></div>
                    <Badge onClick={() => setFormData((prev: any) => ({ ...prev, flags: { ...prev.flags!, isActive: !prev.flags?.isActive, isPayrollEligible: !prev.flags?.isActive } }))} className={`cursor-pointer px-4 py-1.5 rounded-sm border-none transition-all ${formData.flags?.isActive ? 'bg-indigo-600 text-white shadow-lg shadow-indigo-100' : 'bg-slate-200 text-slate-600'}`}>
                      {formData.flags?.isActive ? 'Aktif' : 'Non-Aktif'}
                    </Badge>
                  </div>
                </EmployeeFormPanel>
                <EmployeeFormPanel value="gaji" tabbed={isEditingEmployee}>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div className="space-y-2"><Label>Nama Bank</Label><Input value={formData.bankAccount?.bankName || ''} onChange={e => setFormData({ ...formData, bankAccount: { ...formData.bankAccount!, bankName: e.target.value } })} className="rounded-sm border-slate-200" /></div>
                    <div className="space-y-2"><Label>Nomor Rekening</Label><Input value={formData.bankAccount?.accountNumber || ''} onChange={e => setFormData({ ...formData, bankAccount: { ...formData.bankAccount!, accountNumber: e.target.value } })} className="rounded-sm border-slate-200" /></div>
                    <div className="space-y-2"><Label>Kode Koperasi Rochmad</Label><Input type="number" value={formData.deductions?.koperasiRochmad ?? 0} onChange={e => setFormData((prev: any) => ({ ...prev, deductions: { ...(prev.deductions || {}), koperasiRochmad: Number(e.target.value) } as any }))} className="rounded-sm border-slate-200" /></div>
                    <div className="space-y-2"><Label>Tunjangan Jaminan Sosial (Rp)</Label><Input type="number" value={formData.bpjs?.allowanceAmount ?? 0} onChange={e => setFormData((prev: any) => ({ ...prev, bpjs: { ...(prev.bpjs || {}), allowanceAmount: e.target.value !== '' ? Number(e.target.value) : 0 } }))} className="rounded-sm border-slate-200" /></div>
                    <div className="space-y-2"><Label>T. Beras (Rp)</Label><Input type="number" value={formData.salaryProfile?.tunjanganBeras ?? 0} onChange={e => setFormData((prev: any) => ({ ...prev, salaryProfile: { ...(prev.salaryProfile || {}), tunjanganBeras: e.target.value !== '' ? Number(e.target.value) : 0 } }))} className="rounded-sm border-slate-200" /></div>
                    <div className="space-y-2"><Label>Potongan Jaminan Sosial (Rp)</Label><Input type="number" value={formData.bpjs?.deductionAmount ?? 0} onChange={e => setFormData((prev: any) => ({ ...prev, bpjs: { ...(prev.bpjs || {}), deductionAmount: e.target.value !== '' ? Number(e.target.value) : 0 } }))} className="rounded-sm border-slate-200" /></div>
                  </div>
                </EmployeeFormPanel>
                </>
              )}
              {isDialogOpen && editingEmployee && canEditEmployees && (
                <EmployeeFormPanel value="bpjs" tabbed>
                  <EmployeeBpjsEditor
                    key={activeTab + ':' + (editingEmployee.id || getEmpId(editingEmployee))}
                    employeeId={editingEmployee.id || getEmpId(editingEmployee)}
                    collar={activeTab === 'loyalis' ? 'loyalis' : 'pekarya'}
                  />
                </EmployeeFormPanel>
              )}
            </div>

            <DialogFooter className="mx-0 mb-0 shrink-0 flex-row flex-wrap items-center justify-end rounded-b-md border-t border-slate-100 bg-slate-50/50 px-4 py-3 sm:px-6">
              {hasUnsavedBirthDate && (
                <Button type="button" variant="link" className="mr-auto whitespace-normal px-0 text-amber-800"
                  onClick={() => selectEmployeeFormTab('kepegawaian')}>
                  Selesaikan perubahan tanggal lahir
                </Button>
              )}
              <Button type="button" variant="ghost" onClick={() => setIsDialogOpen(false)} className="rounded-sm">Batal</Button>
              <Button type="submit" disabled={saving || hasUnsavedBirthDate} className="rounded-sm bg-indigo-600 hover:bg-indigo-700 text-white px-8">
                {saving ? <Loader2 className="w-4 h-4 animate-spin mr-2" /> : <Save className="w-4 h-4 mr-2" />}
                Simpan Data
              </Button>
            </DialogFooter>
          </Tabs.Root>
        </DialogContent>
      </Dialog>

      {/* Sticky floating change log banner */}
      {canEditEmployees && pendingEdits.length > 0 && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-40 bg-slate-900/95 text-white backdrop-blur-md rounded-md shadow-2xl border border-slate-800 px-6 py-4.5 flex items-center justify-between gap-8 max-w-xl w-[90vw] animate-in slide-in-from-bottom-5 duration-300">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-sm bg-indigo-500/10 border border-indigo-500/20 text-indigo-400 flex items-center justify-center shrink-0">
              <FileClock className="w-5 h-5" />
            </div>
            <div>
              <p className="text-sm font-bold text-slate-100">Daftar Perubahan Belum Disimpan</p>
              <p className="text-xs text-slate-400 mt-0.5">Terdapat <span className="font-semibold text-indigo-400">{pendingEdits.length}</span> perubahan data pegawai.</p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <Button
              variant="ghost"
              onClick={() => setIsLogOpen(true)}
              className="text-xs font-bold text-slate-300 hover:text-white rounded-sm hover:bg-slate-800"
            >
              Lihat Detail
            </Button>
            <Button
              onClick={handleConfirmChanges}
              disabled={confirming}
              className="bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs rounded-sm shadow-lg shadow-indigo-500/10 flex items-center gap-1.5 px-4"
            >
              {confirming ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ClipboardCheck className="w-3.5 h-3.5" />}
              Konfirmasi
            </Button>
          </div>
        </div>
      )}

      {/* Detailed log viewer dialog */}
      <Dialog open={isLogOpen} onOpenChange={setIsLogOpen}>
        <DialogContent className="sm:max-w-2xl max-w-full rounded-md border-none shadow-2xl p-0 overflow-hidden bg-white">
          <DialogHeader className="p-6 bg-slate-50/50 border-b border-slate-100">
            <DialogTitle className="text-xl font-bold flex items-center gap-2 text-slate-900">
              <History className="w-5.5 h-5.5 text-indigo-500" />
              Detail Perubahan Pegawai
            </DialogTitle>
            <DialogDescription className="text-slate-500">
              Berikut adalah daftar perubahan data pegawai dalam sesi ini yang siap disimpan ke Firebase root collection <strong className="font-semibold text-slate-800">EmpEditLog</strong>.
            </DialogDescription>
          </DialogHeader>

          <div className="p-6 max-h-[50vh] overflow-y-auto space-y-4">
            {pendingEdits.map((edit, idx) => (
              <div key={idx} className="p-4 rounded-md border border-slate-150 bg-slate-50/30 space-y-3">
                <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-xs font-bold text-slate-400 bg-slate-100 px-2 py-0.5 rounded-sm">{edit.employeeId}</span>
                    <span className="font-bold text-slate-900 text-sm">{edit.name}</span>
                  </div>
                  <Badge variant="outline" className="rounded-sm text-[10px] font-bold uppercase bg-white px-2 py-0.5 border-slate-200">
                    {edit.tab === 'loyalis' ? 'Loyalis' : 'Pekarya'}
                  </Badge>
                </div>

                <div className="space-y-2">
                  {edit.changes.map((c, cIdx) => (
                    <div key={cIdx} className="space-y-1">
                      <div className="grid grid-cols-3 gap-2 text-xs items-center leading-normal">
                        <span className="font-semibold text-slate-500 font-mono break-all">{c.field}</span>
                        <div className="col-span-2 flex items-center gap-1.5 flex-wrap">
                          <span className="text-rose-600 bg-rose-50 px-2 py-0.5 rounded-sm line-through max-w-[150px] truncate" title={String(c.oldValue)}>{String(c.oldValue) || 'empty'}</span>
                          <span className="text-slate-400">➔</span>
                          <span className="text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-sm font-semibold max-w-[150px] truncate" title={String(c.newValue)}>{String(c.newValue) || 'empty'}</span>
                        </div>
                      </div>
                      {c.payImpactAmount && (
                        <div className="flex items-start gap-1.5 pl-1 text-[11px] text-amber-700">
                          <Coins className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                          <span>
                            Turut memengaruhi: <span className="font-semibold">{c.payImpactAmount.label}</span>{' '}
                            <span className="line-through text-rose-600">{formatIDR(c.payImpactAmount.oldValue)}</span>
                            {' ➔ '}
                            <span className="font-semibold text-emerald-700">{formatIDR(c.payImpactAmount.newValue)}</span>
                          </span>
                        </div>
                      )}
                      {!c.payImpactAmount && c.payImpact && c.payImpact.length > 0 && (
                        <div className="flex items-start gap-1.5 pl-1 text-[11px] text-amber-700">
                          <Coins className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                          <span>Turut memengaruhi: <span className="font-semibold">{c.payImpact.join(', ')}</span></span>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>

          <DialogFooter className="rounded-b-md p-6 bg-slate-50/50 border-t border-slate-100 flex justify-between gap-4 w-full">
            <Button
              type="button"
              variant="ghost"
              onClick={handleClearChanges}
              className="rounded-sm font-bold text-rose-600 hover:text-rose-700 hover:bg-rose-50 flex items-center gap-1.5"
            >
              <Trash2 className="w-4 h-4" />
              Batal Simpan
            </Button>

            <div className="flex gap-2">
              <Button type="button" variant="ghost" onClick={() => setIsLogOpen(false)} className="rounded-sm">Tutup</Button>
              <Button
                onClick={handleConfirmChanges}
                disabled={confirming}
                className="rounded-sm bg-indigo-600 hover:bg-indigo-700 text-white font-bold px-6 flex items-center gap-1.5"
              >
                {confirming ? <Loader2 className="w-4 h-4 animate-spin" /> : <ClipboardCheck className="w-4 h-4" />}
                Konfirmasi & Simpan Log
              </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Sticky floating banner for pending Sisa Cuti edits — separate from the
          profile-edit log above: a profile edit is already written by the time
          it appears there, this one is not written until Konfirmasi below. */}
      {pendingLeaveChanges.length > 0 && (
        <div className={`fixed left-1/2 -translate-x-1/2 z-40 bg-sky-950/95 text-white backdrop-blur-md rounded-md shadow-2xl border border-sky-900 px-6 py-4.5 flex items-center justify-between gap-8 max-w-xl w-[90vw] animate-in slide-in-from-bottom-5 duration-300 ${pendingEdits.length > 0 ? 'bottom-28' : 'bottom-6'}`}>
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-sm bg-sky-500/10 border border-sky-500/20 text-sky-400 flex items-center justify-center shrink-0">
              <CalendarDays className="w-5 h-5" />
            </div>
            <div>
              <p className="text-sm font-bold text-slate-100">Perubahan Sisa Cuti Belum Disimpan</p>
              <p className="text-xs text-slate-400 mt-0.5">Terdapat <span className="font-semibold text-sky-400">{pendingLeaveChanges.length}</span> perubahan sisa cuti menunggu konfirmasi.</p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <Button
              variant="ghost"
              onClick={() => setIsLeaveLogOpen(true)}
              className="text-xs font-bold text-slate-300 hover:text-white rounded-sm hover:bg-sky-900"
            >
              Lihat Detail
            </Button>
            <Button
              onClick={() => setIsLeaveLogOpen(true)}
              className="bg-sky-600 hover:bg-sky-700 text-white font-bold text-xs rounded-sm shadow-lg shadow-sky-500/10 flex items-center gap-1.5 px-4"
            >
              <ClipboardCheck className="w-3.5 h-3.5" />
              Konfirmasi
            </Button>
          </div>
        </div>
      )}

      {/* Sisa Cuti confirmation dialog: nothing above was written to the
          balances API — this Konfirmasi button is what actually sends it. */}
      <Dialog open={isLeaveLogOpen} onOpenChange={setIsLeaveLogOpen}>
        <DialogContent className="sm:max-w-lg max-w-full rounded-md border-none shadow-2xl p-0 overflow-hidden bg-white">
          <DialogHeader className="p-6 bg-slate-50/50 border-b border-slate-100">
            <DialogTitle className="text-xl font-bold flex items-center gap-2 text-slate-900">
              <CalendarDays className="w-5.5 h-5.5 text-sky-500" />
              Konfirmasi Perubahan Sisa Cuti
            </DialogTitle>
            <DialogDescription className="text-slate-500">
              Setiap baris di bawah akan dikirim sebagai perubahan saldo cuti {leaveYear} yang tercatat.
            </DialogDescription>
          </DialogHeader>

          <div className="p-6 max-h-[45vh] overflow-y-auto space-y-2">
            {pendingLeaveChanges.map((change) => (
              <div key={change.employeeId} className="flex items-center justify-between gap-3 p-3 rounded-md border border-slate-150 bg-slate-50/30 text-sm">
                <span className="font-semibold text-slate-800 truncate">{change.employeeName}</span>
                <div className="flex items-center gap-1.5 shrink-0">
                  <span className="text-rose-600 bg-rose-50 px-2 py-0.5 rounded-sm line-through">{change.oldValue} hari</span>
                  <span className="text-slate-400">➔</span>
                  <span className={`px-2 py-0.5 rounded-sm font-semibold ${change.valid ? 'text-emerald-700 bg-emerald-50' : 'text-rose-700 bg-rose-50'}`}>
                    {change.newValue} hari
                  </span>
                  {!change.valid && (
                    <span className="text-[11px] text-rose-600" title={`Maksimal ${change.maxSettableRemainingDays} hari`}>
                      Tidak valid
                    </span>
                  )}
                </div>
              </div>
            ))}

            {leaveConfirmError && (
              <p className="text-sm text-rose-600 bg-rose-50 border border-rose-100 rounded-md p-3">{leaveConfirmError}</p>
            )}
          </div>

          <DialogFooter className="rounded-b-md p-6 bg-slate-50/50 border-t border-slate-100 flex justify-between gap-4 w-full">
            <Button
              type="button"
              variant="ghost"
              onClick={handleClearLeaveChanges}
              className="rounded-sm font-bold text-rose-600 hover:text-rose-700 hover:bg-rose-50 flex items-center gap-1.5"
            >
              <Trash2 className="w-4 h-4" />
              Buang Semua
            </Button>

            <div className="flex gap-2">
              <Button type="button" variant="ghost" onClick={() => setIsLeaveLogOpen(false)} className="rounded-sm">Tutup</Button>
              <Button
                onClick={handleConfirmLeaveChanges}
                disabled={leaveConfirming}
                className="rounded-sm bg-sky-600 hover:bg-sky-700 text-white font-bold px-6 flex items-center gap-1.5"
              >
                {leaveConfirming ? <Loader2 className="w-4 h-4 animate-spin" /> : <ClipboardCheck className="w-4 h-4" />}
                Konfirmasi & Simpan
              </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
