"use client";

import React, { useState, useEffect, useLayoutEffect, useCallback, useMemo, useRef } from 'react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogDescription,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import {
  FileText,
  Printer,
  Plus,
  Trash2,
  ArrowRight,
  AlertCircle,
  Landmark,
  Eye,
  CheckCircle2,
  RotateCcw,
  Loader2,
} from 'lucide-react';
import { generatePaySlipPdf, PaySlipField, PaySlipData } from '@/utils/generatePaySlipPdf';
import { BlueCollarEmployee, UraianEntry, RekapColumn } from '@/types';
import {
  buildInitialEarnings,
  buildInitialDeductions,
} from '@/lib/payroll/slipBuilders';
import { PekaryaSlipPreview } from '@/lib/payroll/pekaryaSlipPreview';
import { PayrollStatus, isImmutablePayrollStatus } from '@/lib/payroll/domain';
import {
  PAYROLL_TAX_THRESHOLD,
  PTKP_TO_TER_CATEGORY,
  calculateFinalPph21,
  calculateTaxBase,
  describeTaxIneligibility,
  formatTerRatePercent,
  hasTerTax,
  isTaxableBase,
  isLoyalisFinalPph21Period,
  normalizeTaxFields,
  readFinalPph21Inputs,
  resolveSlipTaxDetails,
  resolveSlipTaxes,
  resolveTaxSelection,
  savedTerPtkpStatus,
  usesAutomaticLoyalisTer,
  type FinalPph21Inputs,
} from '@/lib/payroll/payrollTax';
import { canOperatePayments, canVerifyPayroll, type UserRole } from '@/lib/payroll/roles';
import { mergeSatpamLegacyBonusIntoTunjangan } from '@/lib/payroll/satpamCompensation';
import { jobCategoryForPayrollPeriod } from '@/lib/payroll/blueCollarCategory';
import { synchronizeFamilyAllowanceEarnings } from '@/lib/payroll/familyAllowance';
import { applySlipRefresh, diffSlipRefresh, type SlipRefreshDiff, type SlipRefreshPreview } from '@/lib/payroll/slipRefresh';
import {
  BPJS_CONTRIBUTION_START_PERIOD,
  socialPayrollLabel,
  type BpjsContributionDetails,
  type BpjsContributionRequest,
  type BpjsContributionSnapshot,
} from '@/lib/payroll/bpjsContributionDetails';
import { BpjsDetailsSection } from '@/components/PaySlipBpjsDetails';
import { isSocialComponentEarning, splitSocialAllowanceEarnings } from '@/lib/payroll/bpjsEarnings';

// ─── Types ─────────────────────────────────────────────────────

export type SlipStatus = PayrollStatus;

export interface SlipState {
  revision?: number;
  status: SlipStatus;
  earnings: PaySlipField[];
  deductions: PaySlipField[];
  /** Income tax rows saved on the slip. */
  taxes?: PaySlipField[];
  /** The stored selection, which survives a period spent under the threshold. */
  taxApplied?: boolean;
  taxMethod?: 'ter' | 'legacy_5pct' | 'pph21_final';
  finalPph21?: FinalPph21Inputs;
  ptkpStatus?: string;
  terCategory?: string;
  terRate?: number;
  pph21Gross?: number;
  pph21BpjsPending?: boolean;
  pph21BpjsEstimated?: boolean;
  generatedAt?: string;
  lockedAt?: string;
  verifiedAt?: string;
  verifiedBy?: string;
  lockedBy?: string;
  lockedSnapshotHash?: string;
  bpjsContributions?: BpjsContributionSnapshot;
  paymentBatchId?: string;
  bankReference?: string;
  emailSent?: boolean;
  emailSentAt?: string;
}

interface PaySlipDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  employee: any | null;
  employeeNo: number;
  gapok: number;
  period: string; // e.g. "Mei 2026"
  periodToken: string; // YYYY-MM
  periodClosed: boolean;
  slipState: SlipState | null;
  onSave: (
    employeeId: string,
    earnings: PaySlipField[],
    deductions: PaySlipField[],
    taxApplied: boolean,
    options?: {
      expectedRevision?: number | null;
      taxMethod?: 'ter' | 'legacy_5pct';
      ptkpStatus?: string;
      finalPph21?: FinalPph21Inputs;
    },
  ) => Promise<SlipState | void>;
  onVerifyAndLock: (employeeId: string, reason: string) => Promise<void>;
  onCreatePayment: (employeeId: string, paymentBatchId: string, reason: string) => Promise<void>;
  onMarkPaid: (employeeId: string, bankReference: string, reason: string) => Promise<void>;
  onRequestCorrection: (employeeId: string, reason: string) => Promise<void>;
  onRefresh: (employeeId: string) => Promise<SlipRefreshPreview>;
  loadBpjsContributions: (request: BpjsContributionRequest, signal: AbortSignal) => Promise<BpjsContributionDetails | null>;
  actorRole?: UserRole;
  uraianEntry?: UraianEntry; // from UraianGaji collection
  activeTab?: string;
  vakasiTambahanSum?: number;
  vakasiTambahanList?: { eventName: string; payGiven: number }[];
  tunjanganFungsional?: number;
  tunjanganKepangkatan?: number;
  customColumns?: RekapColumn[];
  koperasiDeduction?: number;
  presenceBonus?: number;
  presenceDeduction?: number;
  presensiEarning?: number;
  presensiDeduction?: number;
  koperasiSaving?: number;
  koperasiInitialSaving?: number;
  /**
   * The shared Pekarya earnings preview for this employee and period, as
   * returned by /api/payroll/slip-preview. A slip that has never been saved
   * opens on these rows, so the modal shows exactly what the employee sees on
   * /employee/payslip instead of zero placeholders. Ignored once a draft
   * exists — a saved draft keeps its own values until Refresh.
   */
  pekaryaPreview?: PekaryaSlipPreview | null;
  /** True while the period previews are still being fetched. */
  previewLoading?: boolean;
  /** Fetch failure shown for an unsaved Pekarya slip. */
  previewError?: string | null;
}

// ─── Helpers ───────────────────────────────────────────────────

const formatIDR = (amount: number) => {
  return new Intl.NumberFormat('id-ID', {
    style: 'currency',
    currency: 'IDR',
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(amount);
};

const formatNumberWithDots = (num: number): string => {
  if (num === 0) return '';
  return new Intl.NumberFormat('id-ID').format(num);
};

const parseDotsToNumber = (val: string): number => {
  const clean = val.replace(/\./g, '').replace(/[^0-9]/g, '');
  return Number(clean) || 0;
};

const finalPph21Fields = [
  { key: 'monthsWorked', label: 'Jumlah bulan bekerja dalam tahun pajak', max: 12 },
  { key: 'priorGross', label: 'Bruto PPh 21 sebelum masa terakhir' },
  { key: 'retirementContributions', label: 'Iuran pensiun dan hari tua yang dibayar pegawai setahun' },
  { key: 'eligibleZakat', label: 'Zakat atau sumbangan wajib yang memenuhi ketentuan setahun' },
  { key: 'priorWithholding', label: 'PPh 21 yang sudah dipotong sebelum masa terakhir' },
] as const;

type FinalPph21Form = Partial<Record<keyof FinalPph21Inputs, string>>;

/**
 * The builders live in @/lib/payroll/slipBuilders so the propagation API route
 * can derive the exact same numbers this dialog shows. Re-exported here so the
 * existing dashboard imports keep working unchanged.
 */
export { buildInitialEarnings, buildInitialDeductions };

// ─── Component ─────────────────────────────────────────────────

export default function PaySlipDialog({
  open,
  onOpenChange,
  employee,
  employeeNo,
  gapok,
  period,
  periodToken,
  periodClosed,
  slipState,
  onSave,
  onVerifyAndLock,
  onCreatePayment,
  onMarkPaid,
  onRequestCorrection,
  onRefresh,
  loadBpjsContributions,
  actorRole,
  uraianEntry,
  activeTab = 'blue',
  vakasiTambahanSum,
  vakasiTambahanList = [],
  tunjanganFungsional,
  tunjanganKepangkatan = 0,
  customColumns,
  koperasiDeduction = 0,
  presenceBonus = 0,
  presenceDeduction = 0,
  presensiEarning = 0,
  presensiDeduction = 0,
  koperasiSaving = 0,
  koperasiInitialSaving = 0,
  pekaryaPreview = null,
  previewLoading = false,
  previewError = null,
}: PaySlipDialogProps) {
  const [earnings, setEarnings] = useState<PaySlipField[]>([]);
  const [deductions, setDeductions] = useState<PaySlipField[]>([]);
  /** Legacy manual tax selection. TER is derived from the draft earnings. */
  const [taxApplied, setTaxApplied] = useState(false);

  // Snapshots for Batal functionality
  const [snapshotEarnings, setSnapshotEarnings] = useState<PaySlipField[]>([]);
  const [snapshotDeductions, setSnapshotDeductions] = useState<PaySlipField[]>([]);
  const [snapshotTaxApplied, setSnapshotTaxApplied] = useState(false);

  const [localStatus, setLocalStatus] = useState<SlipStatus>('draft');
  const localIsLocked = localStatus !== 'draft' || periodClosed;
  const expandSocialNames = Boolean(slipState?.bpjsContributions) ||
    (!isImmutablePayrollStatus(slipState?.status) && periodToken >= BPJS_CONTRIBUTION_START_PERIOD);
  const automaticLoyalisTer = activeTab === 'loyalis' && usesAutomaticLoyalisTer(periodToken);

  // Preview gating applies to Pekarya only; Loyalis keeps its own flow.
  const isPekaryaTab = activeTab !== 'loyalis';
  const previewMeta = isPekaryaTab ? pekaryaPreview?.meta ?? null : null;
  const blockingWarnings = (previewMeta?.warnings || []).filter(
    (warning) => warning.blocking,
  );
  // e.g. a SATPAM Ketua's duty/bonus figures, entered by hand outside the
  // automated 3-regu reconciliation — worth flagging, not worth refusing.
  const nonBlockingWarnings = (previewMeta?.warnings || []).filter(
    (warning) => !warning.blocking,
  );
  // A draft that already exists keeps its normal workflow. What must not
  // happen is materializing a *new* slip out of a preview whose Gaji Pokok
  // could not be read from the matrix, or whose attendance is not published —
  // the server would reject the write anyway.
  const newSlipBlocked =
    isPekaryaTab &&
    !slipState &&
    (previewLoading || !pekaryaPreview || blockingWarnings.length > 0);
  const newSlipBlockedReason = previewLoading
    ? 'Pratinjau perhitungan masih dimuat.'
    : previewError ||
      (!pekaryaPreview
        ? 'Pratinjau perhitungan Pekarya tidak tersedia. Klik Refresh untuk mencoba lagi.'
        : blockingWarnings.map((warning) => warning.message).join(' '));

  // Refresh & diff comparison states
  const [compareOpen, setCompareOpen] = useState(false);
  const [refreshDiff, setRefreshDiff] = useState<SlipRefreshDiff[] | null>(null);
  const [freshRecalculated, setFreshRecalculated] = useState<SlipRefreshPreview | null>(null);
  const [refreshLoading, setRefreshLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState('');
  const [saveError, setSaveError] = useState('');
  const savingRef = useRef(false);
  const refreshingRef = useRef(false);
  const initializedSession = useRef<string | null>(null);
  const reviewedRevision = useRef<number | null>(null);
  const sessionKey = open && employee ? `${periodToken}:${employee.employeeId || employee.id}` : null;
  const [finalPph21Form, setFinalPph21Form] = useState<{ session: string | null; fields: FinalPph21Form }>();
  const finalFormEdited = finalPph21Form?.session === sessionKey;
  const employeeId = employee?.employeeId || employee?.id;
  const shouldLoadContributions = Boolean(sessionKey) && !isImmutablePayrollStatus(slipState?.status) &&
    periodToken >= BPJS_CONTRIBUTION_START_PERIOD && canVerifyPayroll(actorRole);
  const [socialSource, setSocialSource] = useState<{ session: string; details: BpjsContributionDetails | null } | null>(null);
  const socialDetails = shouldLoadContributions && socialSource?.session === sessionKey ? socialSource?.details ?? null : null;
  const activeSession = useRef(sessionKey);
  useLayoutEffect(() => { activeSession.current = sessionKey; }, [sessionKey]);

  useEffect(() => {
    if (!sessionKey || !employeeId || !shouldLoadContributions) return;
    const controller = new AbortController();
    void loadBpjsContributions({ employeeId, period: periodToken, collar: isPekaryaTab ? 'pekarya' : 'loyalis' }, controller.signal)
      .then((details) => {
        if (!controller.signal.aborted) setSocialSource({ session: sessionKey, details });
      })
      .catch((error) => {
        if (!controller.signal.aborted) console.error('Rincian iuran gagal dimuat.', error);
      });
    return () => {
      controller.abort();
      setSocialSource(null);
    };
  }, [sessionKey, employeeId, shouldLoadContributions, periodToken, isPekaryaTab, loadBpjsContributions]);

  // Initialize fields and snapshots when dialog opens
  useEffect(() => {
    if (!open || !employee) { initializedSession.current = null; setFinalPph21Form(undefined); return; }
    const revision = slipState ? (slipState.revision ?? 0) : null;
    if (initializedSession.current === sessionKey) {
      const justLocked = isImmutablePayrollStatus(slipState?.status) &&
        (localStatus !== slipState?.status || revision !== reviewedRevision.current);
      const newerDraft = automaticLoyalisTer && revision !== null &&
        revision > (reviewedRevision.current ?? -1);
      const pristine = !compareOpen && !finalFormEdited && !savingRef.current && !refreshingRef.current &&
        taxApplied === snapshotTaxApplied &&
        JSON.stringify(earnings) === JSON.stringify(snapshotEarnings) &&
        JSON.stringify(deductions) === JSON.stringify(snapshotDeductions);
      if (!justLocked && !(newerDraft && pristine)) return;
    }
    if (activeTab === 'loyalis' || slipState || pekaryaPreview) initializedSession.current = sessionKey;
    reviewedRevision.current = revision;
    setSaveMessage('');
    setSaveError('');

    let initEarnings: PaySlipField[] = [];
    let initDeductions: PaySlipField[] = [];

    if (slipState && Array.isArray(slipState.earnings)) {
      const savedEarnings =
        jobCategoryForPayrollPeriod(employee, periodToken) === 'SATPAM'
          ? mergeSatpamLegacyBonusIntoTunjangan(slipState.earnings)
          : slipState.earnings;
      initEarnings = JSON.parse(JSON.stringify(
        activeTab === 'loyalis' && slipState.status === 'draft' && !automaticLoyalisTer
          ? synchronizeFamilyAllowanceEarnings(savedEarnings, employee.family_allowance_metrics, periodToken)
          : savedEarnings,
      ));
    } else if (activeTab !== 'loyalis' && pekaryaPreview) {
      // No saved slip: open on the live matrix-based preview rather than the
      // profile snapshot, so the modal and the employee's own payslip agree.
      initEarnings = JSON.parse(JSON.stringify(pekaryaPreview.earnings));
    } else if (activeTab !== 'loyalis') {
      // An absent shared preview is an unavailable source, not permission to
      // rebuild Pekarya rows locally. Leave the new slip empty and blocked.
      initEarnings = [];
    } else {
      initEarnings = buildInitialEarnings(
        employee,
        gapok,
        activeTab,
        uraianEntry,
        vakasiTambahanSum,
        vakasiTambahanList,
        tunjanganFungsional,
        tunjanganKepangkatan,
        customColumns,
        presenceBonus,
        presensiEarning,
        periodToken
      );
    }

    if (slipState && Array.isArray(slipState.deductions)) {
      initDeductions = JSON.parse(JSON.stringify(slipState.deductions));
    } else if (activeTab !== 'loyalis' && !pekaryaPreview) {
      initDeductions = [];
    } else {
      initDeductions = buildInitialDeductions(
        employee,
        activeTab,
        koperasiDeduction,
        presenceDeduction,
        presensiDeduction,
        koperasiSaving,
        periodToken,
        koperasiInitialSaving,
      );
    }

    const initTaxApplied = resolveTaxSelection(slipState);

    initEarnings = splitSocialAllowanceEarnings(initEarnings, socialDetails);
    setEarnings(initEarnings);
    setDeductions(initDeductions);
    setTaxApplied(initTaxApplied);
    setSnapshotEarnings(JSON.parse(JSON.stringify(initEarnings)));
    setSnapshotDeductions(JSON.parse(JSON.stringify(initDeductions)));
    setSnapshotTaxApplied(initTaxApplied);
    
    setLocalStatus(slipState?.status || 'draft');
    setRefreshDiff(null);
    setCompareOpen(false);
    setFreshRecalculated(null);
  }, [
    open,
    automaticLoyalisTer,
    finalFormEdited,
    sessionKey,
    periodToken,
    employee,
    gapok,
    slipState,
    activeTab,
    vakasiTambahanSum,
    vakasiTambahanList,
    uraianEntry,
    tunjanganFungsional,
    tunjanganKepangkatan,
    customColumns,
    koperasiDeduction,
    presenceBonus,
    presensiEarning,
    presenceDeduction,
    presensiDeduction,
    koperasiSaving,
    koperasiInitialSaving,
    pekaryaPreview,
    compareOpen,
    localStatus,
    taxApplied,
    snapshotTaxApplied,
    earnings,
    snapshotEarnings,
    deductions,
    snapshotDeductions,
    socialDetails,
  ]);

  useEffect(() => {
    if (!socialDetails) return;
    setEarnings((current) => splitSocialAllowanceEarnings(current, socialDetails));
    setSnapshotEarnings((current) => splitSocialAllowanceEarnings(current, socialDetails));
  }, [socialDetails]);

  // ─── Field Mutators ───────────────────────────────────────────

  const updateField = useCallback(
    (type: 'earnings' | 'deductions', index: number, field: 'label' | 'amount', value: string) => {
      if (savingRef.current || refreshingRef.current) return;
      setSaveMessage('');
      const setter = type === 'earnings' ? setEarnings : setDeductions;
      setter((prev) => {
        const copy = [...prev];
        if (field === 'label') {
          copy[index] = { ...copy[index], label: value };
        } else {
          copy[index] = { ...copy[index], amount: Number(value) || 0 };
        }
        return copy;
      });
    },
    []
  );

  const addRow = useCallback((type: 'earnings' | 'deductions') => {
    if (savingRef.current || refreshingRef.current) return;
    setSaveMessage('');
    const setter = type === 'earnings' ? setEarnings : setDeductions;
    setter((prev) => [...prev, { label: '', amount: 0 }]);
  }, []);

  const removeRow = useCallback((type: 'earnings' | 'deductions', index: number) => {
    if (savingRef.current || refreshingRef.current) return;
    setSaveMessage('');
    const setter = type === 'earnings' ? setEarnings : setDeductions;
    setter((prev) => prev.filter((_, i) => i !== index));
  }, []);

  // ─── Computed ─────────────────────────────────────────────────

  const totalEarnings = earnings.reduce((sum, e) => sum + e.amount, 0);
  const totalDeductions = deductions.reduce((sum, d) => sum + d.amount, 0);

  const showSavedTax = activeTab === 'loyalis' && isImmutablePayrollStatus(slipState?.status);
  const isFinalPph21 = activeTab === 'loyalis' && (showSavedTax
    ? slipState?.taxMethod === 'pph21_final' : isLoyalisFinalPph21Period(employee, periodToken));
  const finalFields = finalPph21Form?.session === sessionKey ? finalPph21Form.fields
    : (Object.fromEntries(Object.entries(slipState?.finalPph21 ?? {}).map(([key, value]) => [key, String(value)])) as FinalPph21Form);
  const finalInputs = readFinalPph21Inputs({
    ptkpStatus: finalFields.ptkpStatus,
    ...Object.fromEntries(finalPph21Fields.map(({ key }) => [key, finalFields[key] ? Number(finalFields[key]) : undefined])),
  }, periodToken);
  const isTerTax = !isFinalPph21 && Boolean(
    automaticLoyalisTer ||
    slipState?.taxMethod === 'ter' ||
    hasTerTax(slipState?.taxes) ||
    (!slipState && employee)
  );

  const terDetails = useMemo(() => {
    return resolveSlipTaxDetails(
      employee, earnings, periodToken, automaticLoyalisTer ? savedTerPtkpStatus(slipState) : undefined,
      automaticLoyalisTer ? { deductions, bpjs: socialDetails ?? slipState?.bpjsContributions } : undefined,
    );
  }, [employee, earnings, deductions, periodToken, automaticLoyalisTer, slipState, socialDetails]);
  const finalTax = isFinalPph21 && finalInputs
    ? calculateFinalPph21(showSavedTax ? slipState?.pph21Gross ?? terDetails.gross : terDetails.gross, finalInputs)
    : null;

  // Gaji Bersih before tax — both the figure the tax is charged on (legacy) and base display
  const taxBase = calculateTaxBase(earnings, deductions);
  const taxes = showSavedTax
    ? normalizeTaxFields(slipState?.taxes)
    : isFinalPph21 ? finalTax?.taxes ?? [] : isTerTax
      ? terDetails.taxes
      : resolveSlipTaxes(earnings, deductions, taxApplied);
  const totalTax = taxes.reduce((sum, t) => sum + t.amount, 0);
  const netSalary = totalEarnings - totalDeductions - totalTax;
  const effectiveTaxApplied = isFinalPph21 ? taxes.length > 0 : isTerTax ? terDetails.taxApplied : taxApplied;
  const taxEligible = isTerTax ? terDetails.taxAmount > 0 : isTaxableBase(taxBase);
  const taxIneligibilityReason = isTerTax ? null : describeTaxIneligibility(taxBase);
  const canManageTax = canVerifyPayroll(actorRole);
  // Locking reads the tax off the *saved* slip, so an un-saved toggle would be
  // silently discarded at the moment it matters most.
  const savedTaxApplied = resolveTaxSelection(slipState);
  const taxSelectionUnsaved = isTerTax || isFinalPph21 ? false : taxApplied !== savedTaxApplied;

  // ─── Actions ──────────────────────────────────────────────────

  const handleBatal = () => {
    setEarnings(snapshotEarnings);
    setDeductions(snapshotDeductions);
    setTaxApplied(snapshotTaxApplied);
    setFinalPph21Form(undefined);
    onOpenChange(false);
  };

  const handleRefresh = async () => {
    if (!employee || localIsLocked || refreshingRef.current || savingRef.current) return;
    refreshingRef.current = true;
    const session = sessionKey;
    setRefreshLoading(true);
    setSaveError('');
    setSaveMessage('');
    try {
      const [fresh, contributions] = await Promise.all([
        onRefresh(employee.employeeId || employee.id),
        shouldLoadContributions
          ? loadBpjsContributions({
              employeeId: employee.employeeId || employee.id,
              period: periodToken,
              collar: isPekaryaTab ? 'pekarya' : 'loyalis',
            }, new AbortController().signal)
          : null,
      ]);
      if (activeSession.current !== session) return;
      const diffs = diffSlipRefresh({ earnings, deductions }, {
        ...fresh, earnings: splitSocialAllowanceEarnings(fresh.earnings, contributions),
      });
      if (diffs.length === 0) {
        alert("Data slip gaji saat ini sudah sesuai dengan data terbaru di database.");
      } else {
        setRefreshDiff(diffs);
        setFreshRecalculated(fresh);
        setCompareOpen(true);
      }
    } catch (err) {
      console.error("Gagal merefresh data:", err);
      setSaveError(err instanceof Error ? err.message : 'Gagal memuat data terbaru dari database.');
    } finally {
      refreshingRef.current = false;
      setRefreshLoading(false);
    }
  };

  const handleSimpan = async () => {
    if (!employee || localIsLocked || newSlipBlocked || savingRef.current || refreshingRef.current) return;
    if (isFinalPph21 && finalFormEdited && !finalInputs) {
      setSaveError('Lengkapi data PPh 21 masa pajak terakhir. Masukkan 0 jika tidak ada nilai.');
      return;
    }
    savingRef.current = true;
    setSaving(true);
    setSaveError('');
    try {
      // The raw selection is sent, not `taxApplied && taxEligible`: a slip
      // that is selected but currently under the threshold must keep its
      // selection, and a non-super-admin saving such a slip must not appear
      // to be flipping it off.
      await onSave(
        employee.employeeId || employee.id,
        earnings,
        deductions,
        effectiveTaxApplied,
        {
          expectedRevision: reviewedRevision.current,
          ...(isFinalPph21 && finalFormEdited && finalInputs ? { finalPph21: finalInputs } : {}),
          ...(isTerTax && !automaticLoyalisTer ? { taxMethod: 'ter', ptkpStatus: terDetails.ptkpStatus } : {}),
        },
      );
      setFinalPph21Form(undefined);
      onOpenChange(false);
    } catch (err) {
      console.error("Gagal menyimpan slip:", err);
      setSaveError(err instanceof Error ? err.message : 'Gagal menyimpan slip.');
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const handleApplyRefresh = async () => {
    if (!employee || localIsLocked || !freshRecalculated || !refreshDiff || savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setSaveError('');
    const session = sessionKey;
    const next = applySlipRefresh({ earnings, deductions }, refreshDiff);
    try {
      const saved = await onSave(
        employee.employeeId || employee.id,
        next.earnings,
        next.deductions,
        effectiveTaxApplied,
        {
          expectedRevision: freshRecalculated.expectedRevision,
          ...(isTerTax && !automaticLoyalisTer ? { taxMethod: 'ter', ptkpStatus: terDetails.ptkpStatus } : {}),
        },
      );
      if (activeSession.current !== session) return;
      const savedEarnings = saved?.earnings || next.earnings;
      const savedDeductions = saved?.deductions || next.deductions;
      const savedTax = saved ? resolveTaxSelection(saved) : taxApplied;
      reviewedRevision.current = saved?.revision ?? freshRecalculated.expectedRevision ?? reviewedRevision.current;
      setEarnings(savedEarnings);
      setDeductions(savedDeductions);
      setTaxApplied(savedTax);
      setSnapshotEarnings(savedEarnings);
      setSnapshotDeductions(savedDeductions);
      setSnapshotTaxApplied(savedTax);
      setLocalStatus(saved?.status || 'draft');
      setCompareOpen(false);
      setSaveMessage('Perubahan refresh telah disimpan.');
    } catch (error) {
      if (activeSession.current === session) setSaveError(error instanceof Error ? error.message : 'Perubahan belum tersimpan. Coba lagi.');
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  // ─── Inline Modal States ──────────────────────────────────────
  const [correctionModalOpen, setCorrectionModalOpen] = useState(false);
  const [correctionReasonInput, setCorrectionReasonInput] = useState('');
  const [paidModalOpen, setPaidModalOpen] = useState(false);
  const [bankRefInput, setBankRefInput] = useState('');

  const handleVerifyAndLock = async () => {
    if (!employee) return;
    try {
      await onVerifyAndLock(
        employee.employeeId || employee.id,
        'Verifikasi angka dan penguncian final oleh Badan Keuangan',
      );
      onOpenChange(false);
    } catch (err) {
      console.error("Gagal memverifikasi dan mengunci slip:", err);
    }
  };

  const handleConfirmCorrectionRequest = async () => {
    if (!employee) return;
    const reason = correctionReasonInput.trim() || 'Pengajuan koreksi slip gaji';
    try {
      await onRequestCorrection(employee.employeeId || employee.id, reason);
      setCorrectionModalOpen(false);
      onOpenChange(false);
    } catch (err) {
      console.error("Gagal mengajukan koreksi:", err);
    }
  };

  const handleConfirmMarkPaid = async () => {
    if (!employee) return;
    const refStr = bankRefInput.trim() || `TR-${Date.now().toString(36).toUpperCase()}`;
    const autoBatchId = `PAY-${period.replace(/\s+/g, '-')}-${Date.now().toString(36).toUpperCase()}`;
    try {
      // Create payment instruction automatically behind the scenes if not created yet
      if (localStatus === 'locked' && onCreatePayment) {
        await onCreatePayment(employee.employeeId || employee.id, autoBatchId, 'Instruksi pembayaran otomatis');
      }
      await onMarkPaid(employee.employeeId || employee.id, refStr, 'Pembayaran gaji terkonfirmasi');
      setPaidModalOpen(false);
      onOpenChange(false);
    } catch (err) {
      console.error('Gagal mencatat pembayaran:', err);
    }
  };

  const statusLabel: Record<SlipStatus, string> = {
    draft: 'Draf',
    locked: 'Terkunci',
    payment_created: 'Instruksi Bayar Dibuat',
    paid: 'Dibayar',
  };

  if (!employee) return null;

  return (
    <>
      <Dialog open={open} onOpenChange={(nextOpen) => { if (!savingRef.current && !refreshingRef.current) onOpenChange(nextOpen); }}>
        <DialogContent className="sm:max-w-3xl max-h-[90vh] overflow-y-auto rounded-[28px] border-none shadow-2xl p-0 bg-white">
          {/* ─── Dialog Header ────────────────────────────────────── */}
          <DialogHeader className="p-6 pb-4 bg-gradient-to-r from-indigo-50/80 to-purple-50/60 border-b border-slate-100">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-gradient-to-tr from-indigo-500 to-purple-400 flex items-center justify-center shadow-sm">
                <FileText className="w-5 h-5 text-white" />
              </div>
              <div>
                <DialogTitle className="text-xl font-bold tracking-tight text-slate-800 flex items-center gap-2">
                  Tinjau Slip Gaji
                  {localStatus !== 'draft' && (
                    <span className="inline-flex items-center gap-1 text-xs font-semibold bg-red-50 text-red-600 border border-red-200 px-2 py-0.5 rounded-full">
                      🔒 {statusLabel[localStatus]}
                    </span>
                  )}
                </DialogTitle>
                <DialogDescription className="text-sm text-slate-500 mt-0.5">
                  {(activeTab === 'loyalis' ? employee.personal_info?.name : employee.name) || ''} — {period}
                </DialogDescription>
              </div>
            </div>

            {/* Employee summary badges */}
            <div className="flex flex-wrap gap-2 mt-3">
              <Badge variant="secondary" className="bg-white/80 text-slate-600 rounded-full border border-slate-200 font-normal shadow-none">
                {activeTab === 'loyalis' ? (employee.employment_profile?.job_role || 'Staf') : jobCategoryForPayrollPeriod(employee, periodToken)}
              </Badge>
              <Badge variant="secondary" className="bg-white/80 text-indigo-600 rounded-full border border-indigo-150 font-semibold shadow-none flex items-center gap-1">
                No. Antrean {employeeNo}
              </Badge>
            </div>
          </DialogHeader>

          {/* ─── Content ──────────────────────────────────────────── */}
          <div className="p-6 space-y-6">
            {isPekaryaTab && !slipState && (previewLoading || !pekaryaPreview) && (
              <div className="flex items-start gap-2 text-xs text-rose-700 bg-rose-50 rounded-xl p-3 border border-rose-200">
                {previewLoading ? (
                  <Loader2 className="w-4 h-4 mt-0.5 flex-shrink-0 animate-spin" />
                ) : (
                  <AlertCircle className="w-4 h-4 mt-0.5 flex-shrink-0" />
                )}
                <div>
                  <p className="font-semibold">
                    {previewLoading
                      ? 'Pratinjau perhitungan Pekarya sedang dimuat.'
                      : previewError || 'Pratinjau perhitungan Pekarya tidak tersedia.'}
                  </p>
                  {!previewLoading && (
                    <p className="mt-1">
                      Slip baru tidak dapat ditampilkan atau disimpan. Klik Refresh untuk mencoba lagi.
                    </p>
                  )}
                </div>
              </div>
            )}

            {/* Two-column layout */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">

              {/* ─── Earnings (Uraian) ──────────────────────────────── */}
              <div>
                <div className="flex items-center justify-between mb-3">
                  <h3 className="text-sm font-semibold text-emerald-700 uppercase tracking-wider flex items-center gap-2">
                    <div className="w-2 h-2 rounded-full bg-emerald-500"></div>
                    Uraian (Pendapatan)
                  </h3>
                  {!localIsLocked && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => addRow('earnings')}
                      disabled={saving || refreshLoading}
                      className="text-emerald-600 hover:text-emerald-700 hover:bg-emerald-50 rounded-lg h-7 text-xs px-2"
                    >
                      <Plus className="w-3 h-3 mr-1" /> Tambah
                    </Button>
                  )}
                </div>

                <div className="space-y-2">
                  {earnings.map((item, idx) => {
                    const label = socialPayrollLabel(item.label, expandSocialNames);
                    const isContribution = isSocialComponentEarning(item.label);
                    return (
                      <div key={idx} className="flex items-center gap-2 group">
                        {isContribution ? (
                          <span className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-sm leading-snug" title={label}>
                            {label}
                          </span>
                        ) : (
                          <Input
                            value={label}
                            title={label}
                            onChange={(e) => updateField('earnings', idx, 'label', (e.target as HTMLInputElement).value)}
                            placeholder="Nama"
                            disabled={localIsLocked || saving || refreshLoading}
                            className="flex-1 text-sm h-8 rounded-lg bg-slate-50 border-slate-200 focus-visible:border-emerald-400 focus-visible:ring-emerald-200 disabled:opacity-80"
                          />
                        )}
                        <div className="flex items-center w-32 h-8 rounded-lg bg-slate-50 border border-slate-200 px-2 focus-within:border-emerald-400 focus-within:ring-1 focus-within:ring-emerald-200 transition-all shrink-0">
                          <span className="text-xs font-semibold text-slate-400 mr-1 select-none">Rp</span>
                          <input
                            type="text"
                            aria-label={isContribution ? label : undefined}
                            value={item.amount ? formatNumberWithDots(item.amount) : ''}
                            disabled={localIsLocked || saving || refreshLoading}
                            onChange={(e) => updateField('earnings', idx, 'amount', String(parseDotsToNumber(e.target.value)))}
                            placeholder="0"
                            className="w-full bg-transparent border-none p-0 h-full text-right text-sm outline-none focus:outline-none focus:ring-0 focus:border-none tabular-nums disabled:cursor-not-allowed"
                          />
                        </div>
                        {!localIsLocked && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            onClick={() => removeRow('earnings', idx)}
                            disabled={saving || refreshLoading}
                            className="h-7 w-7 text-slate-300 hover:text-red-500 hover:bg-red-50 rounded-lg opacity-0 group-hover:opacity-100 transition-opacity flex-shrink-0"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </Button>
                        )}
                      </div>
                    );
                  })}
                </div>

                {isImmutablePayrollStatus(slipState?.status) && slipState?.bpjsContributions &&
                  !earnings.some((field) => isSocialComponentEarning(field.label)) && (
                  <BpjsDetailsSection details={slipState.bpjsContributions} />
                )}

                {/* Earnings subtotal */}
                <div className="mt-3 pt-3 border-t border-emerald-100 flex justify-between items-center">
                  <span className="text-xs font-semibold text-emerald-600 uppercase">Total Uraian</span>
                  <span className="text-sm font-bold text-emerald-700 tabular-nums">{formatIDR(totalEarnings)}</span>
                </div>
              </div>

              {/* ─── Deductions (Potongan) ──────────────────────────── */}
              <div>
                <div className="flex items-center justify-between mb-3">
                  <h3 className="text-sm font-semibold text-red-600 uppercase tracking-wider flex items-center gap-2">
                    <div className="w-2 h-2 rounded-full bg-red-500"></div>
                    Potongan
                  </h3>
                  {!localIsLocked && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => addRow('deductions')}
                      disabled={saving || refreshLoading}
                      className="text-red-500 hover:text-red-600 hover:bg-red-50 rounded-lg h-7 text-xs px-2"
                    >
                      <Plus className="w-3 h-3 mr-1" /> Tambah
                    </Button>
                  )}
                </div>

                <div className="space-y-2">
                  {deductions.map((item, idx) => (
                    <div key={idx} className="flex items-center gap-2 group">
                      <Input
                        value={socialPayrollLabel(item.label, expandSocialNames)}
                        onChange={(e) => updateField('deductions', idx, 'label', (e.target as HTMLInputElement).value)}
                        placeholder="Nama"
                        disabled={localIsLocked || saving || refreshLoading}
                        className="flex-1 text-sm h-8 rounded-lg bg-slate-50 border-slate-200 focus-visible:border-red-400 focus-visible:ring-red-200 disabled:opacity-80"
                      />
                      <div className="flex items-center w-32 h-8 rounded-lg bg-slate-50 border border-slate-200 px-2 focus-within:border-red-400 focus-within:ring-1 focus-within:ring-red-200 transition-all shrink-0">
                        <span className="text-xs font-semibold text-slate-400 mr-1 select-none">Rp</span>
                        <input
                          type="text"
                          value={item.amount ? formatNumberWithDots(item.amount) : ''}
                          disabled={localIsLocked || saving || refreshLoading}
                          onChange={(e) => updateField('deductions', idx, 'amount', String(parseDotsToNumber(e.target.value)))}
                          placeholder="0"
                          className="w-full bg-transparent border-none p-0 h-full text-right text-sm outline-none focus:outline-none focus:ring-0 focus:border-none tabular-nums disabled:cursor-not-allowed"
                        />
                      </div>
                      {!localIsLocked && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          onClick={() => removeRow('deductions', idx)}
                          disabled={saving || refreshLoading}
                          className="h-7 w-7 text-slate-300 hover:text-red-500 hover:bg-red-50 rounded-lg opacity-0 group-hover:opacity-100 transition-opacity flex-shrink-0"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </Button>
                      )}
                    </div>
                  ))}
                </div>

                {/* Deductions subtotal */}
                <div className="mt-3 pt-3 border-t border-red-100 flex justify-between items-center">
                  <span className="text-xs font-semibold text-red-500 uppercase">Total Potongan</span>
                  <span className="text-sm font-bold text-red-600 tabular-nums">{formatIDR(totalDeductions)}</span>
                </div>

                {/* ─── Pajak (its own category, charged after Potongan) ─── */}
                <div className="mt-6">
                  <div className="flex items-center justify-between mb-3">
                    <h3 className="text-sm font-semibold text-amber-700 uppercase tracking-wider flex items-center gap-2">
                      <div className="w-2 h-2 rounded-full bg-amber-500"></div>
                      Pajak
                    </h3>
                    {isTerTax && !showSavedTax && (
                      <span className="text-[11px] font-semibold text-amber-800 bg-amber-100/80 px-2 py-0.5 rounded-md">
                        TER {terDetails.terCategory} ({terDetails.ptkpStatus})
                      </span>
                    )}
                  </div>

                  {isFinalPph21 && !localIsLocked && canManageTax && (
                    <fieldset disabled={saving || refreshLoading} className="mb-3 grid gap-2 rounded-md border border-amber-200 p-3">
                      <legend className="text-xs font-semibold text-amber-800">Rekonsiliasi PPh 21 masa pajak terakhir</legend>
                      <label className="space-y-1 text-xs">
                        <span>Status PTKP tahun pajak</span>
                        <select className="h-8 w-full rounded-md border bg-white px-2" value={finalFields.ptkpStatus ?? ''}
                          onChange={(event) => setFinalPph21Form({ session: sessionKey, fields: { ...finalFields, ptkpStatus: event.target.value } })}>
                          <option value="">Pilih status PTKP</option>
                          {Object.keys(PTKP_TO_TER_CATEGORY).map((status) => <option key={status}>{status}</option>)}
                        </select>
                      </label>
                      {finalPph21Fields.map(({ key, label }) => (
                        <label key={key} className="space-y-1 text-xs">
                          <span>{label}</span>
                          <Input type="number" step="1" min={key === 'monthsWorked' ? 1 : 0}
                            max={key === 'monthsWorked' ? Number(periodToken.slice(5, 7)) : 1_000_000_000_000}
                            value={finalFields[key] ?? ''}
                            onChange={(event) => setFinalPph21Form({ session: sessionKey, fields: { ...finalFields, [key]: event.target.value } })} />
                        </label>
                      ))}
                    </fieldset>
                  )}
                  {isFinalPph21 && (
                    <div className="mb-2 space-y-1 text-xs text-amber-900">
                      <p>Bruto PPh 21 bulan ini {formatIDR(showSavedTax ? slipState?.pph21Gross ?? terDetails.gross : terDetails.gross)}</p>
                      {finalTax
                        ? <p>PPh 21 setahun {formatIDR(finalTax.annualTax)}. Pemotongan sebelumnya {formatIDR(finalInputs!.priorWithholding)}.</p>
                        : <p>Rekonsiliasi tahunan menunggu data penghasilan dan pemotongan dari BAK.</p>}
                    </div>
                  )}
                  {taxes.length > 0 ? (
                    <div className="space-y-2">
                      {taxes.map((item, idx) => (
                        <div key={idx} className="flex items-center gap-2">
                          <div className="flex-1 text-sm h-8 rounded-lg bg-amber-50/60 border border-amber-200 px-3 flex items-center text-slate-700">
                            {item.label}
                          </div>
                          <div className="flex items-center w-32 h-8 rounded-lg bg-amber-50/60 border border-amber-200 px-2 shrink-0">
                            <span className="text-xs font-semibold text-amber-500 mr-1 select-none">Rp</span>
                            <span className="w-full text-right text-sm tabular-nums text-slate-700">
                              {formatNumberWithDots(item.amount) || '0'}
                            </span>
                          </div>
                        </div>
                      ))}
                      {!showSavedTax && !isFinalPph21 && <p className="text-[11px] text-amber-700/80 leading-relaxed">
                        {isTerTax
                          ? `Dihitung otomatis berdasarkan PP No. 58/2023 (TER ${terDetails.terCategory} • tarif ${formatTerRatePercent(terDetails.terRate)}) dari penghasilan bruto PPh 21 ${formatIDR(terDetails.gross)}.`
                          : `5% dari gaji bersih ${formatIDR(taxBase)} sebelum pajak. Nominal mengikuti perubahan uraian dan potongan secara otomatis.`}
                      </p>}
                    </div>
                  ) : (!isFinalPph21 || finalTax) && (
                    <p className="text-[11px] text-slate-400 italic">
                      {isFinalPph21 || showSavedTax
                        ? 'Tidak ada pemotongan pajak.'
                        : isTerTax
                        ? `Penghasilan bruto PPh 21 ${formatIDR(terDetails.gross)} dikenai tarif TER Kategori ${terDetails.terCategory} sebesar 0%.`
                        : taxApplied
                          ? `Ditandai kena pajak, tetapi gaji bersih ${formatIDR(taxBase)} masih di bawah ${formatIDR(PAYROLL_TAX_THRESHOLD)}. Penandaan tetap tersimpan dan pajak kembali dihitung bila gaji bersih mencapai batas.`
                          : taxEligible
                            ? 'Belum dikenakan pajak penghasilan.'
                            : `Tidak dikenakan pajak — gaji bersih di bawah ${formatIDR(PAYROLL_TAX_THRESHOLD)}.`}
                    </p>
                  )}
                  {showSavedTax && !isFinalPph21 && slipState?.pph21Gross !== undefined && (
                    <p className="text-xs text-slate-600">Penghasilan Bruto PPh 21 {formatIDR(slipState.pph21Gross)}</p>
                  )}
                  {(showSavedTax ? slipState?.pph21BpjsEstimated : terDetails.pph21BpjsEstimated) && (
                    <p className="text-xs text-slate-600">
                      PPh 21 menggunakan estimasi porsi standar pemberi kerja untuk iuran JHT atau JP.
                    </p>
                  )}
                  {(showSavedTax ? slipState?.pph21BpjsPending : terDetails.pph21BpjsPending) && (
                    <p className="text-xs text-amber-800">
                      Sebagian iuran BPJS belum cocok dengan rincian slip dan masih termasuk dalam bruto PPh 21.
                    </p>
                  )}

                  {/* Tax subtotal */}
                  <div className="mt-3 pt-3 border-t border-amber-100 flex justify-between items-center">
                    <span className="text-xs font-semibold text-amber-600 uppercase">Total Pajak</span>
                    <span className="text-sm font-bold text-amber-700 tabular-nums">{formatIDR(totalTax)}</span>
                  </div>
                </div>
              </div>
            </div>

            {/* ─── Net Salary Summary ──────────────────────────────── */}
            <div className="bg-gradient-to-r from-indigo-50 to-purple-50 rounded-2xl p-4 border border-indigo-100">
              <div className="flex justify-between items-center">
                <div>
                  <p className="text-xs text-indigo-500 font-medium uppercase tracking-wider mb-0.5">Gaji Bersih</p>
                  <p className="text-2xl font-bold text-indigo-700 tabular-nums">{isFinalPph21 && !finalTax ? 'Menunggu PPh 21' : formatIDR(netSalary)}</p>
                </div>
                <div className="text-right text-xs text-slate-500 space-y-0.5">
                  <p className="flex items-center justify-end gap-1">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 inline-block"></span>
                    Pendapatan: {formatIDR(totalEarnings)}
                  </p>
                  <p className="flex items-center justify-end gap-1">
                    <span className="w-1.5 h-1.5 rounded-full bg-red-400 inline-block"></span>
                    Potongan: {formatIDR(totalDeductions)}
                  </p>
                  <p className="flex items-center justify-end gap-1">
                    <span className="w-1.5 h-1.5 rounded-full bg-amber-400 inline-block"></span>
                    Pajak: {formatIDR(totalTax)}
                  </p>
                </div>
              </div>
            </div>

            {/* Blocking preview problems: matrix unreadable, presensi unpublished */}
            {isPekaryaTab && !slipState && blockingWarnings.length > 0 && (
              <div className="flex items-start gap-2 text-xs text-rose-700 bg-rose-50 rounded-xl p-3 border border-rose-200">
                <AlertCircle className="w-4 h-4 mt-0.5 flex-shrink-0" />
                <div className="space-y-1">
                  {blockingWarnings.map((warning) => (
                    <p key={warning.code}>{warning.message}</p>
                  ))}
                  <p className="font-semibold">
                    Slip baru tidak dapat dibuat atau dikunci sampai hal di atas selesai.
                  </p>
                </div>
              </div>
            )}

            {/* Non-blocking preview notes: figures entered by hand rather than
                sourced from an automated reconciliation. Save proceeds either way. */}
            {isPekaryaTab && !slipState && nonBlockingWarnings.length > 0 && (
              <div className="flex items-start gap-2 text-xs text-amber-700 bg-amber-50 rounded-xl p-3 border border-amber-200">
                <AlertCircle className="w-4 h-4 mt-0.5 flex-shrink-0" />
                <div className="space-y-1">
                  {nonBlockingWarnings.map((warning) => (
                    <p key={warning.code}>{warning.message}</p>
                  ))}
                </div>
              </div>
            )}

            {/* Provisional data: rows still rest on estimates, not publications */}
            {isPekaryaTab && !slipState && previewMeta?.isProvisional && blockingWarnings.length === 0 && (
              <div className="flex items-start gap-2 text-xs text-amber-700 bg-amber-50 rounded-xl p-3 border border-amber-200">
                <AlertCircle className="w-4 h-4 mt-0.5 flex-shrink-0" />
                <p>
                  Angka presensi masih bersifat sementara — perhitungan memakai estimasi
                  jadwal Piket karena presensi resmi periode ini belum dipublikasikan.
                </p>
              </div>
            )}

            {/* Warning for incomplete data */}
            {earnings.some(e => e.amount === 0) && (
              <div className="flex items-start gap-2 text-xs text-amber-600 bg-amber-50 rounded-xl p-3 border border-amber-100">
                <AlertCircle className="w-4 h-4 mt-0.5 flex-shrink-0" />
                <p>
                  Beberapa field masih bernilai 0. Pastikan data sudah benar sebelum mencetak slip gaji.
                </p>
              </div>
            )}
          </div>

          {saveMessage && <p role="status" className="px-6 py-2 text-sm text-emerald-700">{saveMessage}</p>}
          {saveError && !compareOpen && <p role="alert" className="px-6 py-2 text-sm text-rose-700">{saveError}</p>}

          {/* ─── Footer ───────────────────────────────────────────── */}
          <DialogFooter className="p-6 pt-4 bg-slate-50/50 border-t border-slate-100 flex flex-row justify-between items-center gap-3">
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="ghost"
                onClick={handleBatal}
                disabled={saving || refreshLoading}
                className="rounded-xl text-slate-500"
              >
                Batal
              </Button>

              {!localIsLocked && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={handleRefresh}
                  disabled={refreshLoading || saving}
                  className="rounded-xl border-slate-200 text-slate-600 hover:bg-slate-50 hover:text-indigo-600 hover:border-indigo-200 transition-all cursor-pointer flex items-center h-10 font-bold"
                  title="Periksa perubahan data terbaru di database"
                >
                  {refreshLoading ? (
                    <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                  ) : (
                    <RotateCcw className="w-4 h-4 mr-2" />
                  )}
                  Refresh
                </Button>
              )}

              {/* Tax indicator or manual legacy tax selection */}
              {isTerTax && !showSavedTax ? (
                <div
                  className="rounded-xl h-10 px-3.5 border border-amber-300 bg-amber-50/80 text-amber-800 flex items-center text-xs font-semibold select-none shadow-sm"
                  title={`Dipotong otomatis sesuai PP 58/2023. PTKP: ${terDetails.ptkpStatus}, Kategori: ${terDetails.terCategory}, Tarif: ${formatTerRatePercent(terDetails.terRate)}`}
                >
                  <Landmark className="w-4 h-4 mr-2 text-amber-600 shrink-0" />
                  <span>PPh 21: TER {terDetails.terCategory} ({formatTerRatePercent(terDetails.terRate)})</span>
                </div>
              ) : !isFinalPph21 && canManageTax && !localIsLocked ? (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => { setSaveMessage(''); setTaxApplied((previous) => !previous); }}
                  disabled={saving || refreshLoading || (!taxApplied && !taxEligible)}
                  title={
                    taxApplied
                      ? 'Hapus pajak penghasilan dari slip ini.'
                      : taxIneligibilityReason ||
                        `Kenakan pajak 5% dari gaji bersih ${formatIDR(taxBase)}.`
                  }
                  className={`rounded-xl h-10 font-bold flex items-center transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                    taxApplied
                      ? 'border-amber-300 bg-amber-50 text-amber-700 hover:bg-amber-100'
                      : 'border-slate-200 text-slate-600 hover:bg-amber-50 hover:text-amber-700 hover:border-amber-200'
                  }`}
                >
                  <Landmark className="w-4 h-4 mr-2" />
                  {taxApplied ? 'Hapus Pajak 5%' : 'Kenakan Pajak 5%'}
                </Button>
              ) : null}
            </div>

            <div>
              {localStatus === 'draft' ? (
                <div className="flex flex-wrap items-center justify-end gap-2">
                  {!periodClosed && (
                    <Button
                      type="button"
                      onClick={handleSimpan}
                      disabled={newSlipBlocked || saving || refreshLoading}
                      title={newSlipBlocked ? newSlipBlockedReason : undefined}
                      className="rounded-xl bg-indigo-50 border border-indigo-200 text-indigo-700 hover:bg-indigo-100 shadow-sm px-6 cursor-pointer font-bold disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      {saving ? 'Menyimpan...' : 'Simpan Perubahan'}
                    </Button>
                  )}
                  {canOperatePayments(actorRole) && (
                    <Button
                      type="button"
                      onClick={handleVerifyAndLock}
                      disabled={
                        saving || refreshLoading ||
                        !periodClosed ||
                        !slipState ||
                        newSlipBlocked ||
                        taxSelectionUnsaved
                      }
                      className="rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white px-6 font-bold disabled:opacity-50 disabled:cursor-not-allowed"
                      title={
                        !periodClosed
                          ? 'Tutup periode payroll terlebih dahulu.'
                          : !slipState
                            ? 'Draf harus disimpan sebelum periode ditutup.'
                            : taxSelectionUnsaved
                              ? 'Simpan perubahan pajak terlebih dahulu.'
                              : undefined
                      }
                    >
                      ✓ Verifikasi &amp; Kunci
                    </Button>
                  )}
                  {!periodClosed && (
                    <span className="text-xs text-slate-500">Tutup periode untuk mengaktifkan verifikasi final.</span>
                  )}
                  {periodClosed && !slipState && (
                    <span className="text-xs text-rose-600">Tidak ada draf tersimpan sebelum periode ditutup.</span>
                  )}
                  {taxSelectionUnsaved && (
                    <span className="text-xs text-amber-600">
                      Perubahan pajak belum disimpan.
                    </span>
                  )}
                </div>
              ) : isImmutablePayrollStatus(localStatus) ? (
                <div className="flex items-center gap-2">
                  {localStatus !== 'paid' && canOperatePayments(actorRole) && (
                    <Button
                      type="button"
                      onClick={() => {
                        setBankRefInput(`TR-${Date.now().toString(36).toUpperCase()}`);
                        setPaidModalOpen(true);
                      }}
                      className="rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white px-6 font-bold cursor-pointer"
                    >
                      ✓ Tandai Dibayar
                    </Button>
                  )}
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      setCorrectionReasonInput('');
                      setCorrectionModalOpen(true);
                    }}
                    className="rounded-xl border-amber-300 text-amber-700 hover:bg-amber-50 px-6 font-bold cursor-pointer"
                  >
                    Ajukan Koreksi
                  </Button>
                </div>
              ) : null}
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ─── Modal Ajukan Koreksi ─────────────────────────────────── */}
      <Dialog open={correctionModalOpen} onOpenChange={setCorrectionModalOpen}>
        <DialogContent className="sm:max-w-md rounded-2xl p-6 bg-white border border-slate-100 shadow-2xl">
          <DialogHeader>
            <DialogTitle className="text-lg font-bold text-slate-900 flex items-center gap-2">
              <AlertCircle className="w-5 h-5 text-amber-500" />
              Ajukan Koreksi Slip Gaji
            </DialogTitle>
            <DialogDescription className="text-xs text-slate-500 mt-1">
              Slip ini sudah terkunci. Berikan catatan/alasan koreksi untuk dicatat pada Financial Audit Log.
            </DialogDescription>
          </DialogHeader>

          <div className="py-3 space-y-2">
            <Label className="text-xs font-bold text-slate-700">Alasan / Catatan Koreksi</Label>
            <textarea
              rows={3}
              value={correctionReasonInput}
              onChange={(e) => setCorrectionReasonInput(e.target.value)}
              placeholder="Contoh: Koreksi nomor rekening bank atau penyesuaian insentif tambahan..."
              className="w-full text-xs font-semibold p-3 rounded-xl border border-slate-200 focus:border-amber-500 outline-none resize-none bg-slate-50/50"
            />
          </div>

          <DialogFooter className="flex justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => setCorrectionModalOpen(false)}
              className="rounded-xl text-xs font-bold h-9 px-4 cursor-pointer"
            >
              Batal
            </Button>
            <Button
              type="button"
              onClick={handleConfirmCorrectionRequest}
              className="rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold h-9 px-5 cursor-pointer"
            >
              Kirim Pengajuan Koreksi
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ─── Modal Konfirmasi Tandai Dibayar ──────────────────────── */}
      <Dialog open={paidModalOpen} onOpenChange={setPaidModalOpen}>
        <DialogContent className="sm:max-w-md rounded-2xl p-6 bg-white border border-slate-100 shadow-2xl">
          <DialogHeader>
            <DialogTitle className="text-lg font-bold text-slate-900 flex items-center gap-2">
              <CheckCircle2 className="w-5 h-5 text-emerald-600" />
              Konfirmasi Pembayaran Gaji
            </DialogTitle>
            <DialogDescription className="text-xs text-slate-500 mt-1">
              Konfirmasi bahwa gaji sebesar <strong className="text-emerald-700">{netSalary.toLocaleString('id-ID')}</strong> telah berhasil ditransfer.
            </DialogDescription>
          </DialogHeader>

          <div className="py-3 space-y-2">
            <Label className="text-xs font-bold text-slate-700">Referensi Transaksi Bank</Label>
            <Input
              value={bankRefInput}
              onChange={(e) => setBankRefInput(e.target.value)}
              placeholder="Contoh: TR-20260724-889A"
              className="text-xs font-semibold h-10 rounded-xl bg-slate-50/50 border-slate-200"
            />
          </div>

          <DialogFooter className="flex justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => setPaidModalOpen(false)}
              className="rounded-xl text-xs font-bold h-9 px-4 cursor-pointer"
            >
              Batal
            </Button>
            <Button
              type="button"
              onClick={handleConfirmMarkPaid}
              className="rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold h-9 px-5 cursor-pointer"
            >
              Konfirmasi Dibayar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ─── Comparison Dialog for Refresh ───────────────────── */}
      <Dialog open={compareOpen} onOpenChange={(nextOpen) => { if (!savingRef.current) setCompareOpen(nextOpen); }}>
        <DialogContent className="sm:max-w-md rounded-2xl p-6 bg-white border border-slate-100 shadow-xl">
          <DialogHeader>
            <DialogTitle className="text-lg font-bold text-slate-800 flex items-center gap-2">
              <RotateCcw className="w-5 h-5 text-indigo-500" />
              Perbandingan Data Terbaru
            </DialogTitle>
            <DialogDescription className="text-sm text-slate-500">
              Tinjau perubahan berikut. Terapkan Perubahan akan langsung menyimpan draf slip gaji.
            </DialogDescription>
          </DialogHeader>
          <div className="my-4 space-y-3 max-h-[40vh] overflow-y-auto pr-1">
            {refreshDiff && refreshDiff.length > 0 ? (
              refreshDiff.map((diff, idx) => (
                <div key={idx} className="flex justify-between items-center p-3 rounded-xl border border-slate-100 bg-slate-50/50 text-xs font-semibold">
                  <div className="space-y-1">
                    <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${diff.type === 'earnings' ? 'bg-emerald-50 text-emerald-700' : 'bg-red-50 text-red-700'}`}>
                      {diff.type === 'earnings' ? 'Pendapatan' : 'Potongan'}
                    </span>
                    <p className="text-slate-700 font-bold mt-1">{diff.label}</p>
                  </div>
                  <div className="text-right tabular-nums space-y-0.5">
                    <p className="text-slate-400 line-through">
                      {diff.oldValue !== null ? formatIDR(diff.oldValue) : '(baru)'}
                    </p>
                    <p className="text-indigo-600 font-bold">
                      {diff.newValue !== null ? formatIDR(diff.newValue) : '(dihapus)'}
                    </p>
                  </div>
                </div>
              ))
            ) : (
              <p className="text-xs text-slate-500 text-center py-6">Tidak ada perbedaan data.</p>
            )}
          </div>
          {saveError && <p role="alert" className="text-sm text-rose-700">{saveError}</p>}
          <DialogFooter className="flex justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              onClick={() => setCompareOpen(false)}
              disabled={saving}
              className="rounded-xl"
            >
              Batal
            </Button>
            <Button
              type="button"
              onClick={handleApplyRefresh}
              disabled={saving}
              className="rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold"
            >
              {saving ? 'Menyimpan...' : 'Terapkan Perubahan'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
