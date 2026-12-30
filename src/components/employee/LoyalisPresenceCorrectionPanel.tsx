"use client";

import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { FloatingSnackbar } from '@/components/ui/floating-snackbar';
import { AttendanceImportStatusBanner } from '@/components/AttendanceImportStatusBanner';
import { useAuth } from '@/lib/AuthContext';
import { db } from '@/lib/firebase';
import { usePayrollCacheInvalidation } from '@/lib/queries/hooks';
import { uploadProofFile } from '@/lib/uploads';
import { compressProofImage } from '@/lib/photoEvidence';
import {
  collection,
  getDocs,
  query,
  where,
  serverTimestamp,
  doc,
  setDoc
} from 'firebase/firestore';
import {
  Card,
  CardTitle,
  CardDescription
} from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import {
  Loader2,
  Calendar,
  Clock,
  Upload,
  AlertCircle,
  CheckCircle2,
  ChevronLeft,
  FileText,
  XCircle,
  HelpCircle,
  X,
  MoreVertical,
  Pencil,
  Trash2
} from 'lucide-react';
import Link from 'next/link';
import { authenticatedJson, createFinancialRequestId } from '@/lib/payroll/client';
import {
  asPresenceCorrectionRequest,
  correctionTimeLabel,
  EMPLOYEE_CANCEL_REASON,
  employeeRemovalAction,
  formatPresenceDate,
  isFullDayCorrectionType,
  isImageProofUrl,
  isPresenceCorrectionType,
  isPresenceCorrectionVisibleToEmployee,
  parseDateOnly,
  timestampToMillis,
  type PresenceCorrectionRequest,
  type PresenceCorrectionType,
} from '@/lib/payroll/presenceCorrections';
import { PresensiCorrectionHistorySkeleton } from '@/components/PresensiCorrectionSkeleton';
import { LeaveDateRangeEndField } from '@/components/employee/LeaveDateRangeEndField';
import {
  describeLeaveRangeOutcome,
  expandLeaveDateRange,
  leaveRangeErrorMessage,
  submitLeaveRange,
} from '@/lib/leaveDateRange';
import {
  fixedLeaveAllowedMonths,
  jakartaTodayDate,
} from '@/lib/payroll/leavePeriodWindow';

const CLOCK_TIME_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;
const MAX_PROOF_FILE_BYTES = 5 * 1024 * 1024;
const BROWSER_PREVIEWABLE_IMAGE_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/bmp',
  'image/avif',
  'image/svg+xml',
]);

async function prepareProofUploadFile(selectedFile: File): Promise<File> {
  if (!selectedFile.type.startsWith('image/')) {
    return selectedFile;
  }
  try {
    return await compressProofImage(selectedFile);
  } catch (error) {
    if (selectedFile.size <= MAX_PROOF_FILE_BYTES) {
      return selectedFile;
    }
    throw error;
  }
}

function isValidClockTime(value: string): boolean {
  return CLOCK_TIME_PATTERN.test(value);
}

type LoyalisWorkflowMode = 'all' | 'presence_correction' | 'sick_leave' | 'dinas_luar';

interface WorkflowCopy {
  pageTitle: string;
  createTitle: string;
  editTitle: string;
  description: string;
  dateLabel: string;
  endDateFieldId: string;
  rangeNoun: string;
  rangeButtonLabel: string;
  reasonLabel: string;
  proofLabel: string;
  periodError: string;
  missingReasonError: string;
  createSuccess: string;
  updateSuccess: string;
  overwriteSuccess: string;
  submitError: string;
  historyTitle: string;
  historyDescription: string;
  emptyHistory: string;
  duplicateNoun: string;
}

const DEFAULT_CORRECTION_COPY: WorkflowCopy = {
  pageTitle: 'Koreksi Presensi',
  createTitle: 'Ajukan Koreksi',
  editTitle: 'Ubah Koreksi',
  description: 'Koreksi hanya diizinkan untuk periode bulan berjalan.',
  dateLabel: 'Tanggal Presensi',
  endDateFieldId: 'sick-leave-end-date',
  rangeNoun: 'izin sakit',
  rangeButtonLabel: 'Izin Sakit',
  reasonLabel: 'Alasan / Keterangan',
  proofLabel: 'Bukti Kehadiran',
  periodError: 'Pengajuan koreksi hanya diizinkan untuk periode bulan berjalan.',
  missingReasonError: 'Masukkan alasan koreksi presensi Anda.',
  createSuccess: 'Koreksi presensi berhasil diajukan!',
  updateSuccess: 'Pengajuan koreksi berhasil diperbarui!',
  overwriteSuccess: 'Pengajuan koreksi sebelumnya berhasil ditimpa!',
  submitError: 'Gagal mengajukan koreksi presensi. Silakan coba lagi.',
  historyTitle: 'Riwayat Koreksi Presensi',
  historyDescription: 'Pengajuan koreksi presensi yang ditampilkan untuk akun Anda. Data yang dihapus tetap tersimpan untuk audit.',
  emptyHistory: 'Belum ada pengajuan koreksi presensi.',
  duplicateNoun: 'koreksi presensi',
};

const WORKFLOW_COPY: Record<LoyalisWorkflowMode, WorkflowCopy> = {
  all: DEFAULT_CORRECTION_COPY,
  presence_correction: DEFAULT_CORRECTION_COPY,
  sick_leave: {
    pageTitle: 'Izin Sakit',
    createTitle: 'Ajukan Izin Sakit',
    editTitle: 'Ubah Izin Sakit',
    description: 'Izin sakit dapat diajukan untuk bulan berjalan atau bulan sebelumnya yang periode payroll-nya masih terbuka.',
    dateLabel: 'Tanggal Sakit',
    endDateFieldId: 'sick-leave-end-date',
    rangeNoun: 'izin sakit',
    rangeButtonLabel: 'Izin Sakit',
    reasonLabel: 'Keterangan Sakit',
    proofLabel: 'Bukti Pendukung',
    periodError: 'Pengajuan izin sakit hanya diizinkan untuk bulan berjalan atau bulan sebelumnya selama periode payroll masih terbuka.',
    missingReasonError: 'Masukkan keterangan izin sakit Anda.',
    createSuccess: 'Izin sakit berhasil diajukan!',
    updateSuccess: 'Izin sakit berhasil diperbarui!',
    overwriteSuccess: 'Pengajuan izin sakit sebelumnya berhasil ditimpa!',
    submitError: 'Gagal mengajukan izin sakit. Silakan coba lagi.',
    historyTitle: 'Riwayat Izin Sakit',
    historyDescription: 'Daftar izin sakit yang Anda ajukan.',
    emptyHistory: 'Belum ada pengajuan izin sakit.',
    duplicateNoun: 'izin sakit',
  },
  dinas_luar: {
    pageTitle: 'Surat Tugas / Dinas Luar',
    createTitle: 'Ajukan Surat Tugas / Dinas Luar',
    editTitle: 'Ubah Surat Tugas / Dinas Luar',
    description: '',
    dateLabel: 'Tanggal Dinas Luar',
    endDateFieldId: 'dinas-luar-end-date',
    rangeNoun: 'surat tugas / dinas luar',
    rangeButtonLabel: 'Dinas Luar',
    reasonLabel: 'Keterangan Tugas',
    proofLabel: 'Bukti Surat Tugas',
    periodError: 'Pengajuan surat tugas / dinas luar hanya diizinkan untuk bulan berjalan atau bulan sebelumnya selama periode payroll masih terbuka.',
    missingReasonError: 'Masukkan keterangan surat tugas / dinas luar Anda.',
    createSuccess: 'Surat tugas / dinas luar berhasil diajukan!',
    updateSuccess: 'Surat tugas / dinas luar berhasil diperbarui!',
    overwriteSuccess: 'Pengajuan surat tugas / dinas luar sebelumnya berhasil ditimpa!',
    submitError: 'Gagal mengajukan surat tugas / dinas luar. Silakan coba lagi.',
    historyTitle: 'Riwayat Surat Tugas / Dinas Luar',
    historyDescription: 'Daftar pengajuan surat tugas / dinas luar yang Anda ajukan.',
    emptyHistory: 'Belum ada pengajuan surat tugas / dinas luar.',
    duplicateNoun: 'surat tugas / dinas luar',
  },
};

export function LoyalisPresenceCorrectionPanel({
  workflowMode = 'all',
  embedded = false,
}: {
  workflowMode?: LoyalisWorkflowMode;
  embedded?: boolean;
}) {
  const { profile: rawProfile, activeProfile } = useAuth();
  const profile = activeProfile || rawProfile;
  const { invalidateLoyalisPresenceCorrections } = usePayrollCacheInvalidation();
  const [loading, setLoading] = useState(false);
  const [submitLoading, setSubmitLoading] = useState(false);
  const [requests, setRequests] = useState<PresenceCorrectionRequest[]>([]);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Form states
  const [date, setDate] = useState(() => {
    const today = new Date();
    const y = today.getFullYear();
    const m = String(today.getMonth() + 1).padStart(2, '0');
    const d = String(today.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  });
  // Optional last day of a multi-day izin sakit; empty means just `date`.
  const [endDate, setEndDate] = useState('');
  const [type, setType] = useState<PresenceCorrectionType>(
    workflowMode === 'dinas_luar'
      ? 'dinas_luar'
      : workflowMode === 'presence_correction'
        ? 'both'
        : 'izin_resmi',
  );
  const effectiveType: PresenceCorrectionType =
    workflowMode === 'sick_leave'
      ? 'izin_resmi'
      : workflowMode === 'dinas_luar'
        ? 'dinas_luar'
        : workflowMode === 'presence_correction' && isFullDayCorrectionType(type)
          ? 'both'
          : type;
  const [checkInTime, setCheckInTime] = useState('');
  const [checkOutTime, setCheckOutTime] = useState('');
  const [reason, setReason] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [checkInFocused, setCheckInFocused] = useState(false);
  const [checkOutFocused, setCheckOutFocused] = useState(false);
  const [filePreview, setFilePreview] = useState<string | null>(null);

  // Actions states
  const [activeMenuId, setActiveMenuId] = useState<string | null>(null);
  const [editingRequestId, setEditingRequestId] = useState<string | null>(null);
  const [existingProofUrl, setExistingProofUrl] = useState<string | null>(null);
  const [deletingRequestId, setDeletingRequestId] = useState<string | null>(null);

  // Check if existing attachment URL is a browser-renderable image
  const isExistingProofImage = useMemo(() => {
    return Boolean(existingProofUrl && isImageProofUrl(existingProofUrl));
  }, [existingProofUrl]);

  // Cleanup object URL to prevent memory leaks
  useEffect(() => {
    return () => {
      if (filePreview) {
        URL.revokeObjectURL(filePreview);
      }
    };
  }, [filePreview]);

  // Full-day leave/duty requests may be filed for the current month or the
  // immediately preceding month when that payroll period is still open.
  // Presence corrections stay on the current month.
  const [openPayrollMonths, setOpenPayrollMonths] = useState<string[]>([]);
  const isFullDayWorkflow = workflowMode === 'sick_leave' || workflowMode === 'dinas_luar';
  const workflowCopy = WORKFLOW_COPY[workflowMode];

  useEffect(() => {
    if (workflowMode === 'presence_correction') return;
    let cancelled = false;
    authenticatedJson<{ openPeriods: { period: string }[] }>('/api/payroll/periods', {
      method: 'GET',
    })
      .then((response) => {
        if (!cancelled) setOpenPayrollMonths((response.openPeriods || []).map((item) => item.period));
      })
      .catch(() => {
        // Falls back to the current month, which the server always accepts.
      });
    return () => {
      cancelled = true;
    };
  }, [workflowMode]);

  const currentMonthToken = useMemo(() => jakartaTodayDate().slice(0, 7), []);

  // Months the date picker accepts: the current month, plus (for full-day
  // leave/duty) the immediately preceding month when still open.
  const { allowedMonths, minDate, maxDate } = useMemo(
    () =>
      fixedLeaveAllowedMonths({
        currentMonth: currentMonthToken,
        openPeriods: openPayrollMonths,
        includePreviousIfOpen: isFullDayCorrectionType(effectiveType),
      }),
    [currentMonthToken, effectiveType, openPayrollMonths],
  );

  // A multi-day full-day submission is only for a new request; editing one
  // request keeps its single date.
  const range = useMemo(
    () => expandLeaveDateRange(date, isFullDayWorkflow && !editingRequestId ? endDate : ''),
    [date, endDate, isFullDayWorkflow, editingRequestId],
  );
  const isRange = range.dates.length > 1;

  // Check if check-out time is earlier than check-in time when type is 'both'
  const isTimeRangeInvalid = useMemo(() => {
    if (isFullDayCorrectionType(effectiveType)) return false;
    if (effectiveType !== 'both' || !checkInTime || !checkOutTime) return false;
    if (!isValidClockTime(checkInTime) || !isValidClockTime(checkOutTime)) return false;
    const [hIn, mIn] = checkInTime.split(':').map(Number);
    const [hOut, mOut] = checkOutTime.split(':').map(Number);
    return (hOut * 60 + mOut) <= (hIn * 60 + mIn);
  }, [effectiveType, checkInTime, checkOutTime]);

  const employeeId = profile?.linkedEmployeeId || profile?.uid;

  // Fetch employee's submitted requests. The list is sorted in memory so the
  // employee query does not require a composite Firestore index.
  const fetchRequests = useCallback(async (showError = true) => {
    if (!employeeId) return;
    setLoading(true);
    try {
      const q = query(
        collection(db, 'LoyalisPresenceCorrections'),
        where('employeeId', '==', employeeId),
      );
      const snap = await getDocs(q);
      const list = snap.docs
        .map((snapshot) => asPresenceCorrectionRequest(snapshot.id, snapshot.data()))
        .filter(isPresenceCorrectionVisibleToEmployee)
        .sort((a, b) => timestampToMillis(b.createdAt) - timestampToMillis(a.createdAt));
      setRequests(list);
    } catch (err) {
      console.error('Error fetching requests:', err);
      if (showError) {
        setMessage({ type: 'error', text: 'Gagal memuat riwayat koreksi presensi.' });
      }
    } finally {
      setLoading(false);
    }
  }, [employeeId]);

  const visibleRequests = useMemo(() => requests.filter((request) => {
    if (workflowMode === 'sick_leave') return request.type === 'izin_resmi';
    if (workflowMode === 'dinas_luar') return request.type === 'dinas_luar';
    if (workflowMode === 'presence_correction') return !isFullDayCorrectionType(request.type);
    return true;
  }), [requests, workflowMode]);

  useEffect(() => {
    // This effect intentionally starts an async data load; the loader updates
    // state when the Firestore request resolves.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void fetchRequests();
  }, [fetchRequests]);

  const handleStartEdit = (req: PresenceCorrectionRequest) => {
    setActiveMenuId(null);
    setEditingRequestId(req.id);
    setDate(req.date);
    setType(isPresenceCorrectionType(req.type) ? req.type : 'izin_resmi');
    setCheckInTime(req.checkInTime || '');
    setCheckOutTime(req.checkOutTime || '');
    setReason(req.reason || '');
    setFile(null);
    setFilePreview(null);
    setExistingProofUrl(req.proofUrl || null);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleCancelEdit = () => {
    setEditingRequestId(null);
    setExistingProofUrl(null);
    setDate(jakartaTodayDate());
    setEndDate('');
    setType(
      workflowMode === 'presence_correction'
        ? 'both'
        : workflowMode === 'dinas_luar'
          ? 'dinas_luar'
          : 'izin_resmi',
    );
    setReason('');
    setCheckInTime('');
    setCheckOutTime('');
    setFile(null);
    setFilePreview(null);
    setUploadProgress(null);
    setCheckInFocused(false);
    setCheckOutFocused(false);
  };

  const patchRequest = (id: string, patch: Partial<PresenceCorrectionRequest>) =>
    setRequests((current) =>
      current.map((request) => (request.id === id ? { ...request, ...patch } : request)),
    );

  const handleDeleteRequest = async (id: string) => {
    setActiveMenuId(null);
    const target = requests.find((request) => request.id === id);
    const cancelling = employeeRemovalAction(target?.status) === 'cancel';
    const confirmed = window.confirm(
      cancelling
        ? 'Batalkan pengajuan ini? Pengajuan tidak akan diproses dan statusnya menjadi Dibatalkan.'
        : 'Hapus pengajuan ini dari riwayat Anda? Data tetap tersimpan untuk kebutuhan audit.',
    );
    if (!confirmed) return;

    setDeletingRequestId(id);
    setMessage(null);
    try {
      const result = await authenticatedJson<{ requestId: string; hiddenFromEmployee: boolean; cancelled: boolean }>(
        `/api/employee/presensi-correction?requestId=${encodeURIComponent(id)}`,
        { method: 'DELETE' },
      );
      if (result.cancelled) {
        patchRequest(id, {
          status: 'rejected',
          rejectionReason: EMPLOYEE_CANCEL_REASON,
          cancelledByEmployee: true,
        });
      } else {
        setRequests((current) => current.filter((request) => request.id !== id));
      }
      if (editingRequestId === id) {
        handleCancelEdit();
      }
      void invalidateLoyalisPresenceCorrections();
      setMessage({
        type: 'success',
        text: result.cancelled
          ? 'Pengajuan dibatalkan.'
          : 'Pengajuan dihapus dari riwayat Anda. Data tetap tersimpan di database.',
      });
    } catch (err: unknown) {
      console.error('Error removing presence correction:', err);
      setMessage({
        type: 'error',
        text: err instanceof Error ? err.message : 'Gagal menghapus pengajuan dari riwayat.',
      });
    } finally {
      setDeletingRequestId(null);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files[0]) {
      const selectedFile = e.target.files[0];

      if (selectedFile.size < 1) {
        setMessage({ type: 'error', text: 'Ukuran berkas tidak boleh kosong.' });
        setFile(null);
        setFilePreview(null);
        e.target.value = '';
        return;
      }

      if (selectedFile.size > MAX_PROOF_FILE_BYTES) {
        setMessage({ type: 'error', text: 'Ukuran file tidak boleh melebihi 5MB.' });
        setFile(null);
        setFilePreview(null);
        e.target.value = '';
        return;
      }
      setFile(selectedFile);
      const mime = selectedFile.type.toLowerCase();
      if (BROWSER_PREVIEWABLE_IMAGE_TYPES.has(mime) || (!mime && isImageProofUrl(selectedFile.name))) {
        setFilePreview(URL.createObjectURL(selectedFile));
      } else {
        setFilePreview(null);
      }
      setMessage(null);
    }
  };

  // One izin sakit document per date, all sharing the same reason and proof.
  // Dates that already hold a visible request are left alone (changing one
  // goes through its own edit), and a date whose earlier request was archived
  // gets a fresh document instead of replacing the archive.
  const submitRangeRequests = async () => {
    setSubmitLoading(true);
    setUploadProgress(null);
    setMessage(null);
    try {
      const empId = profile?.linkedEmployeeId || profile?.uid || 'unknown';
      const existing = await getDocs(
        query(collection(db, 'LoyalisPresenceCorrections'), where('employeeId', '==', empId)),
      );
      const visibleDates = new Set<string>();
      const archivedDates = new Set<string>();
      for (const snapshot of existing.docs) {
        const data = snapshot.data();
        const day = typeof data.date === 'string' ? data.date : '';
        (data.hiddenFromEmployee === true || data.typeChangedTo ? archivedDates : visibleDates).add(day);
      }

      let proofUrl = '';
      if (file) {
        setUploadProgress(0);
        proofUrl = await uploadProofFile(
          '/api/uploads/presence-corrections',
          await prepareProofUploadFile(file),
          { employeeId: empId },
        );
        setUploadProgress(100);
      }

      const rangeNoun = workflowCopy.rangeNoun;
      const fullDayType = effectiveType === 'dinas_luar' ? 'dinas_luar' : 'izin_resmi';
      const outcome = await submitLeaveRange(
        range.dates,
        (day) => visibleDates.has(day),
        async (day) => {
          const [year, month, dayOfMonth] = day.split('-');
          const baseDocId = `${empId}_${year.slice(-2)}${month}${dayOfMonth}`;
          const docId = archivedDates.has(day)
            ? `${baseDocId}_${createFinancialRequestId('retry')}`
            : baseDocId;
          await setDoc(doc(db, 'LoyalisPresenceCorrections', docId), {
            period: day.slice(0, 7),
            date: day,
            type: fullDayType,
            checkInTime: '07:30',
            checkOutTime: '14:00',
            reason: reason.trim(),
            proofUrl,
            employeeId: empId,
            employeeName: profile?.displayName || 'Karyawan',
            status: 'pending',
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        },
        (done, total) =>
          setMessage({ type: 'success', text: `Mengirim ${rangeNoun} ${Math.min(done + 1, total)} dari ${total}…` }),
      );

      const summary = describeLeaveRangeOutcome(outcome, rangeNoun, (day) =>
        formatPresenceDate(day, { day: 'numeric', month: 'short', year: 'numeric' }),
      );
      setMessage({ type: summary.failed ? 'error' : 'success', text: summary.text });
      if (outcome.succeeded.length > 0) handleCancelEdit();
      await fetchRequests(false);
      void invalidateLoyalisPresenceCorrections();
    } catch (err: unknown) {
      console.error(err);
      setMessage({
        type: 'error',
        text: err instanceof Error ? err.message : workflowCopy.submitError,
      });
    } finally {
      setSubmitLoading(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!date || !parseDateOnly(date)) {
      setMessage({ type: 'error', text: 'Pilih tanggal terlebih dahulu.' });
      return;
    }

    if (range.error) {
      setMessage({ type: 'error', text: leaveRangeErrorMessage(range.error) });
      return;
    }

    if (!range.dates.every((day) => allowedMonths.has(day.slice(0, 7)))) {
      setMessage({
        type: 'error',
        text: workflowCopy.periodError,
      });
      return;
    }
    if (!reason.trim()) {
      setMessage({
        type: 'error',
        text: workflowCopy.missingReasonError,
      });
      return;
    }

    if (isRange) {
      await submitRangeRequests();
      return;
    }

    const checkIn = isFullDayCorrectionType(effectiveType) ? '07:30' : (checkInTime.trim() || '08:00');
    const checkOut = isFullDayCorrectionType(effectiveType) ? '14:00' : (checkOutTime.trim() || '14:00');

    if (effectiveType !== 'tap_out' && !isValidClockTime(checkIn)) {
      setMessage({ type: 'error', text: 'Masukkan jam masuk dalam format HH:MM yang valid.' });
      return;
    }
    if (effectiveType !== 'tap_in' && !isValidClockTime(checkOut)) {
      setMessage({ type: 'error', text: 'Masukkan jam pulang dalam format HH:MM yang valid.' });
      return;
    }

    if (effectiveType === 'both') {
      const [hIn, mIn] = checkIn.split(':').map(Number);
      const [hOut, mOut] = checkOut.split(':').map(Number);
      if ((hOut * 60 + mOut) <= (hIn * 60 + mIn)) {
        setMessage({ type: 'error', text: 'Jam Pulang harus lebih lambat dari Jam Masuk.' });
        return;
      }
    }

    setSubmitLoading(true);
    setUploadProgress(null);
    setMessage(null);

    try {
      const empId = profile?.linkedEmployeeId || profile?.uid || 'unknown';
      let proofUrl = existingProofUrl || '';
      let overwriteDocId: string | null = null;
      let createFreshDocument = false;

      // Check for duplicate submission for the same date (only if not currently editing)
      if (!editingRequestId) {
        const q = query(
          collection(db, 'LoyalisPresenceCorrections'),
          where('employeeId', '==', empId),
          where('date', '==', date)
        );
        const querySnap = await getDocs(q);
        const existingDoc = querySnap.docs.find((candidate) => candidate.data().hiddenFromEmployee !== true && !candidate.data().typeChangedTo);
        if (existingDoc) {
          const confirmDate = new Date(date).toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric' });
          const confirmOverwrite = window.confirm(
            `Anda sudah mengajukan ${workflowCopy.duplicateNoun} untuk tanggal ${confirmDate}. Apakah Anda yakin ingin menimpa pengajuan tersebut dengan data baru?`
          );
          if (!confirmOverwrite) {
            setSubmitLoading(false);
            return;
          }
          overwriteDocId = existingDoc.id;
          if (!file) {
            proofUrl = existingDoc.data().proofUrl || '';
          }
        } else if (!querySnap.empty) {
          // A hidden record is retained as an archived history item. Use a
          // new document for a later submission on the same date instead of
          // replacing that archived record.
          createFreshDocument = true;
        }
      }

      // 1. Optional File Upload to Firebase Storage
      if (file) {
        setUploadProgress(0);
        try {
          const uploadFile = await prepareProofUploadFile(file);
          proofUrl = await uploadProofFile('/api/uploads/presence-corrections', uploadFile, { employeeId: empId });
          setUploadProgress(100);
        } catch (error) {
          console.error('File upload failed:', error);
          throw error;
        }
      }

      // Convert date "2026-07-11" to "260711" (yymmdd)
      const dateParts = date.split('-');
      const yy = dateParts[0].slice(-2);
      const mm = dateParts[1];
      const dd = dateParts[2];
      const baseDocId = `${empId}_${yy}${mm}${dd}`;
      const customDocId = createFreshDocument
        ? `${baseDocId}_${createFinancialRequestId('retry')}`
        : baseDocId;

      // 2. Save document to Firestore
      const requestData: Record<string, unknown> = {
        period: date.slice(0, 7),
        date,
        type: effectiveType,
        checkInTime: effectiveType === 'tap_out' ? null : checkIn,
        checkOutTime: effectiveType === 'tap_in' ? null : checkOut,
        reason: reason.trim(),
        proofUrl,
        updatedAt: serverTimestamp(),
      };

      const targetId = editingRequestId || overwriteDocId;

      if (targetId) {
        // Route existing-request edits through the authenticated API so the
        // user gets the specific ownership/period error instead of a generic
        // Firestore permission failure.
        await authenticatedJson<{ requestId: string; date: string; status: string }>(
          '/api/employee/presensi-correction',
          {
            method: 'PUT',
            body: JSON.stringify({
              requestId: targetId,
              date,
              type: effectiveType,
              checkInTime: effectiveType === 'tap_out' ? null : checkIn,
              checkOutTime: effectiveType === 'tap_in' ? null : checkOut,
              reason: reason.trim(),
              proofUrl,
            }),
          },
        );

        setMessage({
          type: 'success',
          text: editingRequestId ? workflowCopy.updateSuccess : workflowCopy.overwriteSuccess,
        });
      } else {
        const newRequest = {
          ...requestData,
          employeeId: empId,
          employeeName: profile?.displayName || 'Karyawan',
          status: 'pending',
          createdAt: serverTimestamp(),
        };
        await setDoc(doc(db, 'LoyalisPresenceCorrections', customDocId), newRequest);
        setMessage({
          type: 'success',
          text: workflowCopy.createSuccess,
        });
      }

      // Reset form
      handleCancelEdit();

      // Refresh this page's own per-employee view, and drop the admin-side
      // whole-collection cache so reviewers see the submission without a
      // reload. The two reads stay separate — an employee must never pull
      // everyone else's correction requests.
      await fetchRequests(false);
      void invalidateLoyalisPresenceCorrections();
    } catch (err: unknown) {
      console.error(err);
      setMessage({
        type: 'error',
        text: err instanceof Error ? err.message : workflowCopy.submitError,
      });
    } finally {
      setSubmitLoading(false);
    }
  };

  return (
      <div className={embedded ? 'space-y-6' : 'min-h-screen bg-slate-50/50 py-8 px-4 sm:px-6'}>
      <style>{`
        input[type="time"]::-webkit-datetime-edit {
          display: inline-flex;
          justify-content: center;
          width: 100%;
          text-align: center;
        }
      `}</style>
      <div className={embedded ? 'space-y-6' : 'max-w-6xl mx-auto space-y-6'}>

        {/* Back header */}
        {!embedded && <div className="flex items-center justify-between">
          <Link href="/employee/payslip">
            <Button variant="ghost" className="rounded-sm flex items-center gap-1.5 text-slate-500 hover:text-slate-800 font-semibold cursor-pointer">
              <ChevronLeft className="w-4 h-4" />
              Kembali ke Slip Gaji
            </Button>
          </Link>
          <div className="text-right">
            <h1 className="text-lg font-extrabold text-slate-950 uppercase tracking-tight">
              {workflowCopy.pageTitle}
            </h1>
            <p className="text-xs text-slate-400 font-medium">Pegawai Loyalis YAPETIDU</p>
          </div>
        </div>}

        <FloatingSnackbar message={message} />

        {!embedded && (
          <AttendanceImportStatusBanner
            period={minDate.slice(0, 7)}
            variant="loyalis"
          />
        )}

        <div className={embedded ? 'grid grid-cols-1 gap-6' : 'grid grid-cols-1 lg:grid-cols-12 gap-6'}>

          {/* Form Card */}
          <div className={embedded ? '' : 'lg:col-span-5'}>
            <Card className="bg-white rounded-md border-none shadow-[0_4px_25px_rgba(0,0,0,0.02)] p-6 space-y-6">
              <div>
                <CardTitle className="text-base font-extrabold text-slate-850 tracking-wide uppercase flex items-center gap-2">
                  <Calendar className="w-5 h-5 text-indigo-500" />
                  {editingRequestId ? workflowCopy.editTitle : workflowCopy.createTitle}
                </CardTitle>
                {workflowCopy.description && (
                  <CardDescription className="text-xs text-slate-450 mt-1">
                    {workflowCopy.description}
                  </CardDescription>
                )}
              </div>

              <form onSubmit={handleSubmit} className="space-y-4">
                <div className="space-y-1.5">
                  <label htmlFor="loyalis-correction-date" className="text-[11px] font-bold text-slate-500 uppercase tracking-wider block">
                    {workflowCopy.dateLabel}
                  </label>
                  <Input
                    id="loyalis-correction-date"
                    type="date"
                    value={date}
                    min={minDate}
                    max={maxDate}
                    onChange={(e) => setDate(e.target.value)}
                    className="rounded-sm border-slate-200 bg-white shadow-none h-11 text-sm font-semibold focus:ring-2 focus:ring-indigo-500/20"
                  />
                </div>

                {isFullDayWorkflow && !editingRequestId && (
                  <LeaveDateRangeEndField
                    id={workflowCopy.endDateFieldId}
                    value={endDate}
                    onChange={setEndDate}
                    min={date}
                    max={maxDate}
                    dayCount={range.dates.length}
                    error={range.error}
                    disabled={submitLoading}
                    noun={workflowCopy.rangeNoun}
                    hideHint={workflowMode === 'dinas_luar'}
                  />
                )}

                {!isFullDayWorkflow && <div className="space-y-1.5">
                  <label htmlFor="loyalis-correction-type" className="text-[11px] font-bold text-slate-500 uppercase tracking-wider block">Tipe Koreksi</label>
                  <Select
                    value={effectiveType}
                    onValueChange={(value) => {
                      if (isPresenceCorrectionType(value)) setType(value);
                    }}
                  >
                    <SelectTrigger id="loyalis-correction-type" className="w-full rounded-sm border-slate-200 bg-white h-11 text-sm font-semibold focus:ring-2 focus:ring-indigo-500/20">
                      <SelectValue>
                        {effectiveType === 'both' && 'Keduanya (Masuk & Pulang)'}
                        {effectiveType === 'tap_in' && 'Hanya Scan Masuk'}
                        {effectiveType === 'tap_out' && 'Hanya Scan Pulang'}
                        {effectiveType === 'izin_resmi' && 'Izin Resmi (Hari Penuh)'}
                        {effectiveType === 'dinas_luar' && 'Surat Tugas / Dinas Luar'}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent className="bg-white rounded-md border border-slate-100 shadow-xl">
                      <SelectItem value="both">Keduanya (Masuk & Pulang)</SelectItem>
                      <SelectItem value="tap_in">Hanya Scan Masuk</SelectItem>
                      <SelectItem value="tap_out">Hanya Scan Pulang</SelectItem>
                      {workflowMode === 'all' && <SelectItem value="izin_resmi">Izin Resmi (Hari Penuh)</SelectItem>}
                      {workflowMode === 'all' && <SelectItem value="dinas_luar">Surat Tugas / Dinas Luar</SelectItem>}
                    </SelectContent>
                  </Select>
                </div>}

                <div className="grid grid-cols-2 gap-4">
                  {isFullDayCorrectionType(effectiveType) ? (
                    <div className={`col-span-2 flex items-center gap-2 p-3.5 rounded-md text-[11px] font-bold border ${
                      effectiveType === 'dinas_luar'
                        ? 'bg-sky-50 text-sky-700 border-sky-200'
                        : 'bg-emerald-50 text-emerald-700 border-emerald-200'
                    }`}>
                      <Clock className={`w-4 h-4 shrink-0 ${effectiveType === 'dinas_luar' ? 'text-sky-600' : 'text-emerald-600'}`} />
                      <span>
                        {effectiveType === 'dinas_luar'
                          ? 'Surat Tugas / Dinas Luar akan otomatis dihitung sebagai kehadiran penuh:'
                          : `${workflowMode === 'sick_leave' ? 'Izin Sakit' : 'Izin Resmi'} akan otomatis dihitung sebagai hari penuh:`}{' '}
                        <strong className="font-mono">07:30 — 14:00</strong>
                      </span>
                    </div>
                  ) : effectiveType !== 'tap_out' && (
                    <div className="space-y-1.5">
                      <label htmlFor="loyalis-check-in" className="text-[11px] font-bold text-slate-500 uppercase tracking-wider block">Jam Masuk</label>
                      <Input
                        id="loyalis-check-in"
                        type={checkInFocused || checkInTime ? "time" : "text"}
                        value={checkInTime}
                        onChange={(e) => setCheckInTime(e.target.value)}
                        onFocus={() => setCheckInFocused(true)}
                        onBlur={() => setCheckInFocused(false)}
                        placeholder="07:30"
                        className="rounded-sm border-slate-200 bg-white shadow-none h-11 text-sm font-semibold font-mono text-center focus:ring-2 focus:ring-indigo-500/20"
                      />
                    </div>
                  )}
                  {effectiveType !== 'tap_in' && !isFullDayCorrectionType(effectiveType) && (
                    <div className="space-y-1.5">
                      <label htmlFor="loyalis-check-out" className="text-[11px] font-bold text-slate-500 uppercase tracking-wider block">Jam Pulang</label>
                      <Input
                        id="loyalis-check-out"
                        type={checkOutFocused || checkOutTime ? "time" : "text"}
                        value={checkOutTime}
                        onChange={(e) => setCheckOutTime(e.target.value)}
                        onFocus={() => setCheckOutFocused(true)}
                        onBlur={() => setCheckOutFocused(false)}
                        placeholder="14:00"
                        className="rounded-sm border-slate-200 bg-white shadow-none h-11 text-sm font-semibold font-mono text-center focus:ring-2 focus:ring-indigo-500/20"
                      />
                    </div>
                  )}
                  {isTimeRangeInvalid && (
                    <div className="col-span-2 flex items-center gap-2 p-3.5 rounded-md text-[11px] font-bold bg-amber-50 text-amber-700 border border-amber-200 animate-in fade-in duration-200">
                      <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
                      <span>Peringatan: Jam Pulang harus lebih lambat dari Jam Masuk.</span>
                    </div>
                  )}
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="loyalis-correction-reason" className="text-[11px] font-bold text-slate-500 uppercase tracking-wider block">
                    {workflowCopy.reasonLabel}
                  </label>
                  <textarea
                    id="loyalis-correction-reason"
                    rows={3}
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    placeholder={
                      effectiveType === 'dinas_luar'
                        ? 'Contoh: Dinas luar mengantar berkas sesuai surat tugas...'
                        : effectiveType === 'izin_resmi'
                          ? 'Contoh: Sakit dan keterangan pendukung'
                          : 'Contoh: Terburu-buru karena rapat yayasan pukul 08:00 WIB...'
                    }
                    className="w-full p-3 rounded-sm border border-slate-200 bg-white shadow-none text-sm font-medium focus:outline-none focus:ring-2 focus:ring-indigo-500/20 placeholder:text-slate-350"
                  />
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="loyalis-correction-proof" className="text-[11px] font-bold text-slate-500 uppercase tracking-wider block">
                    {workflowCopy.proofLabel}
                  </label>
                  {!file && !existingProofUrl ? (
                    <div className="relative border-2 border-dashed border-slate-200 rounded-sm p-4 flex flex-col items-center justify-center hover:bg-slate-50/50 transition-colors">
                      <input
                        id="loyalis-correction-proof"
                        type="file"
                        onChange={handleFileChange}
                        className="absolute inset-0 opacity-0 cursor-pointer w-full h-full"
                      />
                      <Upload className="w-6 h-6 text-slate-400 mb-2" />
                      <span className="text-xs font-bold text-slate-650 text-center">
                        Klik atau seret file bukti di sini
                      </span>
                      <span className="text-[10px] text-slate-400 mt-1">Maks. 5 MB, PDF maks. 2 MB (semua jenis berkas diterima)</span>
                    </div>
                  ) : (
                    <div className="relative border border-slate-150 rounded-md p-3 bg-slate-50 flex items-center gap-3 animate-in zoom-in-95 duration-150">
                      {filePreview ? (
                        <div className="relative w-12 h-12 rounded-sm overflow-hidden border border-slate-200 shrink-0 bg-white">
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img
                            src={filePreview}
                            alt="Preview"
                            onError={() => setFilePreview(null)}
                            className="w-full h-full object-cover"
                          />
                        </div>
                      ) : existingProofUrl && isExistingProofImage ? (
                        <div className="relative w-12 h-12 rounded-sm overflow-hidden border border-slate-200 shrink-0 bg-white">
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img src={existingProofUrl} alt="Preview" className="w-full h-full object-cover" />
                        </div>
                      ) : (
                        <div className="w-12 h-12 rounded-sm bg-indigo-50 border border-indigo-100 flex items-center justify-center shrink-0">
                          <FileText className="w-6 h-6 text-indigo-550" />
                        </div>
                      )}
                      <div className="flex-1 min-w-0">
                        <p className="text-xs font-bold text-slate-750 truncate">
                          {file ? file.name : 'Bukti Terlampir (Sebelumnya)'}
                        </p>
                        <p className="text-[10px] text-slate-400 font-semibold mt-0.5">
                          {file ? `${(file.size / 1024).toFixed(0)} KB` : 'Lampiran Terunggah'}
                        </p>
                      </div>
                      <Button
                        type="button"
                        variant="ghost"
                        onClick={() => {
                          setFile(null);
                          setFilePreview(null);
                          setExistingProofUrl(null);
                        }}
                        className="h-8 w-8 p-0 rounded-sm hover:bg-slate-200/60 text-slate-450 hover:text-slate-750 shrink-0 flex items-center justify-center cursor-pointer"
                      >
                        <X className="w-4 h-4" />
                      </Button>
                    </div>
                  )}
                  {uploadProgress !== null && (
                    <div className="w-full bg-slate-100 h-1.5 rounded-sm overflow-hidden mt-2">
                      <div className="bg-indigo-500 h-full transition-all duration-150" style={{ width: `${uploadProgress}%` }} />
                    </div>
                  )}
                </div>

                <div className="flex gap-2.5">
                  {editingRequestId && (
                    <Button
                      type="button"
                      variant="outline"
                      onClick={handleCancelEdit}
                      className="flex-1 border-slate-200 text-slate-600 font-bold h-11 rounded-sm active:scale-[0.98] transition-all cursor-pointer"
                    >
                      Batal
                    </Button>
                  )}
                  <Button
                    type="submit"
                    disabled={submitLoading}
                    className={`bg-indigo-600 hover:bg-indigo-700 text-white font-bold h-11 rounded-sm flex items-center justify-center gap-1.5 cursor-pointer shadow-md active:scale-[0.98] transition-all ${editingRequestId ? 'flex-1' : 'w-full'}`}
                  >
                    {submitLoading ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        {uploadProgress !== null ? `Mengunggah (${uploadProgress}%)...` : 'Menyimpan...'}
                      </>
                    ) : (
                      editingRequestId ? 'Simpan Perubahan' : isRange ? `Kirim ${range.dates.length} Hari ${workflowCopy.rangeButtonLabel}` : 'Kirim Pengajuan'
                    )}
                  </Button>
                </div>
              </form>
            </Card>
          </div>

          {/* History Card */}
          <div className={embedded ? 'space-y-6' : 'lg:col-span-7 space-y-6'}>
            <Card className="bg-white rounded-md border-none shadow-[0_4px_25px_rgba(0,0,0,0.02)] p-6">
              <div className="mb-4">
                <CardTitle className="text-base font-extrabold text-slate-850 tracking-wide uppercase flex items-center gap-2">
                  <Clock className="w-5 h-5 text-indigo-500" />
                  {workflowCopy.historyTitle}
                </CardTitle>
                <CardDescription className="text-xs text-slate-450 mt-1">
                  {workflowCopy.historyDescription}
                </CardDescription>
              </div>

              {loading ? (
                <PresensiCorrectionHistorySkeleton />
              ) : visibleRequests.length === 0 ? (
                <div className="py-16 text-center border border-dashed border-slate-100 rounded-md text-slate-400">
                  <HelpCircle className="w-10 h-10 mx-auto mb-2 text-slate-300" />
                  <p className="text-xs font-bold">
                    {workflowCopy.emptyHistory}
                  </p>
                </div>
              ) : (
                <div className="space-y-3">
                  {visibleRequests.map((req) => (
                    <div
                      key={req.id}
                      className={`relative rounded-md border p-4 transition-colors ${editingRequestId === req.id
                        ? 'border-indigo-200 bg-indigo-50/30 ring-1 ring-indigo-100'
                        : 'border-slate-100 bg-slate-50/30 hover:bg-slate-50/60'
                        }`}
                    >
                      {/* Top row: Date + Status + Action */}
                      <div className="flex items-center justify-between mb-2.5">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-bold text-slate-700 font-mono">
                            {formatPresenceDate(req.date, { day: 'numeric', month: 'short', year: 'numeric' })}
                          </span>
                          {req.type === 'dinas_luar' ? (
                            <span className="text-[10px] bg-sky-100/80 text-sky-700 px-1.5 py-0.5 rounded-sm font-bold">
                              Surat Tugas / Dinas Luar
                            </span>
                          ) : req.type === 'izin_resmi' ? (
                            <span className="text-[10px] bg-emerald-100/60 text-emerald-700 px-1.5 py-0.5 rounded-sm font-bold">
                              {workflowMode === 'sick_leave' ? 'Izin Sakit' : 'Izin Resmi'}
                            </span>
                          ) : req.type === 'both' ? (
                            <span className="text-[10px] bg-slate-200/60 text-slate-600 px-1.5 py-0.5 rounded-sm font-bold">Masuk & Pulang</span>
                          ) : req.type === 'tap_in' ? (
                            <span className="text-[10px] bg-indigo-100/60 text-indigo-700 px-1.5 py-0.5 rounded-sm font-bold">Masuk Saja</span>
                          ) : (
                            <span className="text-[10px] bg-amber-100/60 text-amber-700 px-1.5 py-0.5 rounded-sm font-bold">Pulang Saja</span>
                          )}
                        </div>
                        <div className="flex items-center gap-1.5">
                          <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-sm text-[10px] font-bold ${req.status === 'approved'
                            ? 'bg-emerald-50 text-emerald-700 border border-emerald-100'
                            : req.cancelledByEmployee || req.typeChangedTo
                              ? 'bg-slate-100 text-slate-600 border border-slate-200'
                              : req.status === 'rejected'
                                ? 'bg-rose-50 text-rose-700 border border-rose-100'
                                : 'bg-amber-50 text-amber-700 border border-amber-100'
                            }`}>
                            {req.typeChangedTo ? (
                              <><XCircle className="w-3 h-3" /> Jenis Diubah</>
                            ) : req.status === 'approved' ? (
                              <><CheckCircle2 className="w-3 h-3" /> Disetujui</>
                            ) : req.cancelledByEmployee ? (
                              <><XCircle className="w-3 h-3" /> Dibatalkan</>
                            ) : req.status === 'rejected' ? (
                              <><XCircle className="w-3 h-3" /> Ditolak</>
                            ) : (
                              <><Clock className="w-3 h-3" /> Pending</>
                            )}
                          </span>
                          <div className="relative">
                            <Button
                              type="button"
                              variant="ghost"
                              onClick={() => setActiveMenuId(activeMenuId === req.id ? null : req.id)}
                              className="h-7 w-7 p-0 rounded-sm hover:bg-slate-200/50 text-slate-400 hover:text-slate-700 flex items-center justify-center cursor-pointer"
                            >
                              <MoreVertical className="w-4 h-4" />
                            </Button>

                            {activeMenuId === req.id && (
                              <>
                                <div
                                  className="fixed inset-0 z-40"
                                  onClick={() => setActiveMenuId(null)}
                                />
                                <div className="absolute right-0 mt-1 w-28 bg-white rounded-md border border-slate-100 shadow-xl py-1 z-50 animate-in fade-in zoom-in-95 duration-100">
                                  {!req.typeChangedTo && (req.status === 'pending' || req.status === 'rejected') && (
                                    <button
                                      type="button"
                                      onClick={() => handleStartEdit(req)}
                                      className="w-full px-3 py-2 text-left text-xs font-semibold text-slate-650 hover:bg-slate-50 flex items-center gap-2 cursor-pointer"
                                    >
                                      <Pencil className="w-3.5 h-3.5 text-indigo-500" />
                                      Ubah
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => handleDeleteRequest(req.id)}
                                    disabled={deletingRequestId === req.id}
                                    className="w-full px-3 py-2 text-left text-xs font-semibold text-rose-600 hover:bg-rose-50 flex items-center gap-2 cursor-pointer border-t border-slate-50 disabled:cursor-wait disabled:opacity-60"
                                  >
                                    {deletingRequestId === req.id ? (
                                      <Loader2 className="w-3.5 h-3.5 text-rose-500 animate-spin" />
                                    ) : (
                                      <Trash2 className="w-3.5 h-3.5 text-rose-500" />
                                    )}
                                    {req.status === 'pending' ? 'Batalkan' : 'Hapus'}
                                  </button>
                                </div>
                              </>
                            )}
                          </div>
                        </div>
                      </div>

                      {/* Time row */}
                      <div className="flex items-center gap-2 mb-2">
                        <Clock className="w-3.5 h-3.5 text-slate-350 shrink-0" />
                        <span className="text-[11px] font-semibold font-mono text-slate-500">
                          {correctionTimeLabel(req)}
                        </span>
                      </div>

                      {/* Reason */}
                      <p className="text-xs text-slate-500 font-medium leading-relaxed">{req.reason}</p>

                      {/* Proof link */}
                      {req.proofUrl && (
                        <a
                          href={req.proofUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-[10px] text-indigo-500 font-bold hover:underline mt-2 cursor-pointer"
                        >
                          <FileText className="w-3.5 h-3.5" />
                          Lihat Lampiran Bukti
                        </a>
                      )}

                      {/* Rejection reason */}
                      {req.rejectionReason && !req.cancelledByEmployee && (
                        <div className="text-[10px] text-rose-600 bg-rose-50 border border-rose-100/50 p-2.5 rounded-md mt-2.5 font-medium">
                          <strong>Catatan Penolakan:</strong> {req.rejectionReason}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </Card>
          </div>

        </div>
      </div>
    </div>
  );
}
