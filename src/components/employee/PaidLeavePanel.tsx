"use client";

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CalendarCheck2,
  CheckCircle2,
  Clock3,
  Loader2,
  Save,
  Send,
  Undo2,
} from 'lucide-react';
import { GantiLiburAttachmentLinks } from '@/components/GantiLiburAttachmentLinks';
import { LeaveDateRangeEndField } from '@/components/employee/LeaveDateRangeEndField';
import {
  SuratResmiUploader,
  suratResmiItemsFromAttachments,
  suratResmiPaths,
  type SuratResmiItem,
} from '@/components/employee/SuratResmiUploader';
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
import {
  authenticatedJson,
  createFinancialRequestId,
} from '@/lib/payroll/client';
import type {
  AnnualPaidLeaveBalance,
  AnnualPaidLeaveRequest,
} from '@/lib/payroll/annualPaidLeave';
import {
  annualPaidLeaveEntitlementDays,
  isDateOnly,
} from '@/lib/payroll/annualPaidLeave';
import {
  describeLeaveRangeOutcome,
  expandLeaveDateRange,
  submitLeaveRange,
} from '@/lib/leaveDateRange';
import {
  evaluateForwardLeaveDateWindow,
  jakartaTodayDate,
  paidLeaveYearRange,
  type ForwardLeaveDateIssue,
} from '@/lib/payroll/leavePeriodWindow';

interface PaidLeaveResponse {
  employee: {
    id: string;
    name: string;
    kind: 'loyalis' | 'blue_collar';
    category: string;
    serviceDate: string;
    qualifyingDate: string;
    completedYearsToday: number;
    eligibleToday: boolean;
  };
  policy: {
    year: number;
    eligibleFrom: string;
    balanceReferenceDate: string;
  };
  balance: AnnualPaidLeaveBalance;
  requests: AnnualPaidLeaveRequest[];
}

function forwardLeaveIssueMessage(issue: ForwardLeaveDateIssue): string {
  switch (issue) {
    case 'invalid_date':
      return 'Tanggal cuti tidak valid.';
    case 'before_previous_month':
      return 'Pengajuan cuti hanya dapat memilih tanggal mulai bulan sebelumnya jika periode payroll masih terbuka.';
    case 'previous_month_closed':
      return 'Periode payroll bulan sebelumnya sudah ditutup; pilih bulan berjalan atau mendatang.';
    case 'period_closed':
      return 'Periode payroll pada tanggal cuti tersebut sudah ditutup.';
  }
}

function statusLabel(status: AnnualPaidLeaveRequest['status']): string {
  return {
    pending: 'Menunggu keputusan',
    approved: 'Disetujui',
    declined: 'Ditolak',
    withdrawn: 'Ditarik',
  }[status];
}

function statusClass(status: AnnualPaidLeaveRequest['status']): string {
  if (status === 'approved') return 'border-emerald-200 bg-emerald-50 text-emerald-800';
  if (status === 'declined') return 'border-rose-200 bg-rose-50 text-rose-800';
  if (status === 'withdrawn') return 'border-slate-200 bg-slate-50 text-slate-600';
  return 'border-amber-200 bg-amber-50 text-amber-800';
}

function formatDate(date: string): string {
  const [year, month, day] = date.split('-').map(Number);
  if (!year || !month || !day) return date;
  return new Intl.DateTimeFormat('id-ID', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'Asia/Jakarta',
  }).format(new Date(Date.UTC(year, month - 1, day)));
}

export function PaidLeavePanel() {
  const today = useMemo(() => jakartaTodayDate(), []);
  const currentMonth = today.slice(0, 7);
  const currentYear = Number(today.slice(0, 4));
  const [year, setYear] = useState(currentYear);
  const [leaveDate, setLeaveDate] = useState(today);
  // Optional last day of a multi-day leave; empty means just `leaveDate`.
  const [endDate, setEndDate] = useState('');
  const [reason, setReason] = useState('');
  const [files, setFiles] = useState<SuratResmiItem[]>([]);
  // The request the reason and files were last filled in from ('' for none).
  const [filledFrom, setFilledFrom] = useState('');
  const [data, setData] = useState<PaidLeaveResponse | null>(null);
  const [openPayrollMonths, setOpenPayrollMonths] = useState<string[]>([]);
  const [periodsLoaded, setPeriodsLoaded] = useState(false);
  const [loading, setLoading] = useState(true);
  const [working, setWorking] = useState(false);
  const [workingLabel, setWorkingLabel] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [response, periodsResponse] = await Promise.all([
        authenticatedJson<PaidLeaveResponse>(
          `/api/employee/paid-leave?year=${year}`,
          { method: 'GET' },
        ),
        authenticatedJson<{ openPeriods: { period: string }[] }>(
          '/api/payroll/periods',
          { method: 'GET' },
        ).catch(() => null),
      ]);
      setData(response);
      if (periodsResponse) {
        setOpenPayrollMonths((periodsResponse.openPeriods || []).map((item) => item.period));
        setPeriodsLoaded(true);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Data cuti gagal dimuat.');
    } finally {
      setLoading(false);
    }
  }, [year]);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  // A date the employee has already submitted shows what they submitted. A
  // date with no request keeps whatever is being typed, unless the form was
  // showing another date's request, which is then cleared.
  const dateRequest = data?.requests.find((request) => request.leaveDate === leaveDate);
  const dateRequestKey = dateRequest ? `${dateRequest.id}:${dateRequest.revision}` : '';
  if (data && dateRequestKey !== filledFrom) {
    setFilledFrom(dateRequestKey);
    if (dateRequest) {
      setReason(dateRequest.reason || '');
      setFiles(suratResmiItemsFromAttachments(dateRequest.attachments));
    } else if (filledFrom) {
      setReason('');
      setFiles([]);
    }
  }

  // A pending request can still be edited (reason and letters; the date stays);
  // an approved one is final.
  const pendingRequest = dateRequest?.status === 'pending' ? dateRequest : undefined;
  const approvedRequest = dateRequest?.status === 'approved' ? dateRequest : undefined;
  const selectedDateEntitlement = data && isDateOnly(leaveDate)
    ? annualPaidLeaveEntitlementDays(data.employee.serviceDate, leaveDate)
    : 0;
  const eligibleForSelectedDate = selectedDateEntitlement > 0;
  const underSelectedDateLimit = Boolean(
    data &&
      data.balance.reservedDays + data.balance.usedDays < selectedDateEntitlement,
  );

  // A date that already holds a request is that request's edit view, so the
  // end date only applies to a date with nothing active on it.
  const rangeAvailable = !pendingRequest && !approvedRequest;
  const rangeEnd = rangeAvailable ? endDate : '';
  const range = expandLeaveDateRange(leaveDate, rangeEnd);
  const isRange = range.dates.length > 1;
  const isActiveOn = useCallback(
    (date: string) =>
      Boolean(
        data?.requests.some(
          (request) =>
            request.leaveDate === date &&
            (request.status === 'pending' || request.status === 'approved'),
        ),
      ),
    [data],
  );
  const newRangeDates = range.dates.filter((date) => !isActiveOn(date));
  // Each new day is checked the way the server will: the days already held
  // plus the ones before it in this range must stay under that date's limit.
  const rangeWithinBalance = Boolean(
    data &&
      newRangeDates.length > 0 &&
      newRangeDates.every(
        (date, index) =>
          data.balance.reservedDays + data.balance.usedDays + index <
          annualPaidLeaveEntitlementDays(data.employee.serviceDate, date),
      ),
  );
  // The surat resmi is optional, but a file still uploading or failed holds the
  // submission back.
  const proofReady = files.every((item) => item.status === 'done');
  const pendingRequestChanged = Boolean(
    pendingRequest &&
      (reason.trim() !== (pendingRequest.reason || '').trim() ||
        suratResmiPaths(files).join('|') !==
          (pendingRequest.attachments || []).map((item) => item.path).join('|')),
  );
  const datePeriodCheck = useMemo(
    () =>
      evaluateForwardLeaveDateWindow({
        leaveDate,
        currentMonth,
        openPeriods: openPayrollMonths,
        periodsLoaded,
      }),
    [leaveDate, currentMonth, openPayrollMonths, periodsLoaded],
  );
  const previousMonthOpen = datePeriodCheck.previousMonthOpen;
  const { yearOptions, minDate, maxDate } = useMemo(
    () => paidLeaveYearRange({ today, year, previousMonthOpen }),
    [today, year, previousMonthOpen],
  );
  const datePeriodIssue = useMemo(() => {
    if (pendingRequest || approvedRequest) return null;
    if (!isDateOnly(leaveDate)) return null;
    const datesToCheck = isRange ? newRangeDates : [leaveDate];
    for (const day of datesToCheck) {
      const check = evaluateForwardLeaveDateWindow({
        leaveDate: day,
        currentMonth,
        openPeriods: openPayrollMonths,
        periodsLoaded,
      });
      if (!check.allowed && check.issue !== 'invalid_date') return check.issue;
    }
    return null;
  }, [
    pendingRequest,
    approvedRequest,
    leaveDate,
    isRange,
    newRangeDates,
    currentMonth,
    openPayrollMonths,
    periodsLoaded,
  ]);
  // The pending request already holds its day, so only new requests are held
  // to the entitlement and balance.
  const canSubmit = Boolean(
    data &&
      reason.trim().length <= 500 &&
      proofReady &&
      (pendingRequest
        ? pendingRequestChanged
        : !datePeriodIssue &&
          (isRange
            ? !range.error && rangeWithinBalance
            : !range.error && !approvedRequest && eligibleForSelectedDate && underSelectedDateLimit)),
  );

  const submitOne = async (date: string) => {
    const previous = data?.requests.find((request) => request.leaveDate === date);
    await authenticatedJson('/api/employee/paid-leave', {
      method: 'POST',
      body: JSON.stringify({
        action: 'submit',
        requestId: createFinancialRequestId('annual-paid-leave'),
        leaveDate: date,
        reason,
        attachmentPaths: suratResmiPaths(files),
        expectedRevision: previous?.revision || 0,
      }),
    });
  };

  const submitRange = async () => {
    setWorking(true);
    setError('');
    setMessage('');
    try {
      const outcome = await submitLeaveRange(
        range.dates,
        isActiveOn,
        submitOne,
        (done, total) => setWorkingLabel(`Mengirim pengajuan cuti ${Math.min(done + 1, total)} dari ${total}…`),
      );
      const summary = describeLeaveRangeOutcome(outcome, 'cuti', formatDate);
      if (summary.failed) setError(summary.text);
      else setMessage(`${summary.text} Setiap hari dicadangkan sampai diputuskan.`);
      if (outcome.succeeded.length > 0) setEndDate('');
      await load();
    } finally {
      setWorking(false);
      setWorkingLabel('');
    }
  };

  const submit = async () => {
    if (!canSubmit) return;
    if (isRange) {
      await submitRange();
      return;
    }
    const previous = data?.requests.find((request) => request.leaveDate === leaveDate);
    setWorking(true);
    setWorkingLabel(pendingRequest ? 'Menyimpan perubahan…' : 'Mengirim pengajuan cuti…');
    setError('');
    setMessage('');
    try {
      await authenticatedJson('/api/employee/paid-leave', {
        method: 'POST',
        body: JSON.stringify({
          action: pendingRequest ? 'update' : 'submit',
          requestId: createFinancialRequestId(
            pendingRequest ? 'annual-paid-leave-update' : 'annual-paid-leave',
          ),
          leaveDate,
          reason,
          attachmentPaths: suratResmiPaths(files),
          expectedRevision: previous?.revision || 0,
        }),
      });
      setMessage(
        pendingRequest
          ? 'Perubahan pengajuan cuti disimpan.'
          : 'Pengajuan cuti dikirim. Satu hari sekarang dicadangkan sampai diputuskan.',
      );
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Pengajuan cuti gagal dikirim.');
    } finally {
      setWorking(false);
      setWorkingLabel('');
    }
  };

  const withdraw = async (request: AnnualPaidLeaveRequest) => {
    setWorking(true);
    setWorkingLabel('Menarik pengajuan cuti…');
    setError('');
    setMessage('');
    try {
      await authenticatedJson('/api/employee/paid-leave', {
        method: 'POST',
        body: JSON.stringify({
          action: 'withdraw',
          requestId: createFinancialRequestId('annual-paid-leave-withdraw'),
          leaveDate: request.leaveDate,
          reason: '',
          expectedRevision: request.revision,
        }),
      });
      setMessage('Pengajuan ditarik dan satu hari cadangan dikembalikan.');
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Pengajuan tidak dapat ditarik.');
    } finally {
      setWorking(false);
      setWorkingLabel('');
    }
  };

  return (
    <>
      <Card className="overflow-hidden rounded-md border-emerald-200 bg-white shadow-sm">
        <CardHeader className="rounded-t-md border-b border-emerald-100 bg-emerald-50/70 p-5">
          <CardTitle className="flex items-center gap-2 text-xl">
            <CalendarCheck2 className="h-6 w-6 text-emerald-700" />
            Ambil Cuti
          </CardTitle>
        </CardHeader>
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

          <div className="space-y-2">
            <Label htmlFor="paid-leave-year">Tahun hak cuti</Label>
            <Select
              value={String(year)}
              onValueChange={(value) => {
                const nextYear = Number(value);
                const nextBounds = paidLeaveYearRange({
                  today,
                  year: nextYear,
                  previousMonthOpen,
                });
                setYear(nextYear);
                setEndDate('');
                setLeaveDate((current) => {
                  if (current >= nextBounds.minDate && current <= nextBounds.maxDate) {
                    return current;
                  }
                  return today >= nextBounds.minDate && today <= nextBounds.maxDate
                    ? today
                    : nextBounds.minDate;
                });
              }}
            >
              <SelectTrigger id="paid-leave-year" className="h-14 w-full rounded-sm px-4 text-base font-bold">
                <SelectValue />
              </SelectTrigger>
              <SelectContent className="rounded-md">
                {yearOptions.map((option) => (
                  <SelectItem key={option} value={String(option)} className="min-h-11 px-3 py-2.5">
                    {option}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {loading || !data ? (
            <div className="flex min-h-40 items-center justify-center gap-2 text-slate-500">
              <Loader2 className="h-5 w-5 animate-spin" />
              Memuat hak cuti…
            </div>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                {[
                  ['Hak', data.balance.entitlementDays, 'text-slate-900'],
                  ['Menunggu', data.balance.reservedDays, 'text-amber-700'],
                  ['Terpakai', data.balance.usedDays, 'text-indigo-700'],
                  ['Sisa', data.balance.availableDays, 'text-emerald-700'],
                ].map(([label, value, color]) => (
                  <div key={String(label)} className="rounded-md border border-slate-200 bg-white p-3 text-center shadow-sm">
                    <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">{label}</p>
                    <p className={`mt-1 text-2xl font-black ${color}`}>{value}</p>
                  </div>
                ))}
              </div>

              <div className="space-y-2">
                <Label htmlFor="paid-leave-date">Tanggal cuti</Label>
                <Input
                  id="paid-leave-date"
                  type="date"
                  min={minDate}
                  max={maxDate}
                  value={leaveDate}
                  disabled={working}
                  onChange={(event) => {
                    setLeaveDate(event.target.value);
                    setError('');
                  }}
                  className="rounded-sm border-slate-200"
                />
                {datePeriodIssue && (
                  <p className="text-sm font-semibold text-rose-700">
                    {forwardLeaveIssueMessage(datePeriodIssue)}
                  </p>
                )}
              </div>

              {rangeAvailable && (
                <LeaveDateRangeEndField
                  id="paid-leave-end-date"
                  value={endDate}
                  onChange={(value) => {
                    setEndDate(value);
                    setError('');
                  }}
                  min={leaveDate}
                  max={maxDate}
                  dayCount={newRangeDates.length}
                  error={range.error}
                  disabled={working}
                  noun="cuti"
                />
              )}
              {isRange && !range.error && newRangeDates.length < range.dates.length && (
                <p className="text-sm text-slate-600">
                  {range.dates.length - newRangeDates.length} tanggal sudah memiliki pengajuan cuti dan akan dilewati.
                </p>
              )}
              {isRange && !range.error && newRangeDates.length > 0 && !rangeWithinBalance && (
                <p className="text-sm font-semibold text-rose-700">
                  Sisa hak cuti tidak cukup untuk {newRangeDates.length} hari. Pendekkan rentang tanggal.
                </p>
              )}

              <div className="space-y-2">
                <Label htmlFor="paid-leave-reason">Alasan (opsional)</Label>
                <textarea
                  id="paid-leave-reason"
                  value={reason}
                  maxLength={500}
                  readOnly={Boolean(approvedRequest)}
                  onChange={(event) => setReason(event.target.value)}
                  className="min-h-28 w-full rounded-sm border border-slate-300 p-3 text-base read-only:bg-slate-50"
                  placeholder="Contoh: Keperluan keluarga"
                />
              </div>

              <div className="space-y-2">
                <Label>Surat resmi (opsional)</Label>
                <SuratResmiUploader
                  endpoint="/api/uploads/paid-leave"
                  files={files}
                  onFilesChange={setFiles}
                  onError={setError}
                  disabled={working}
                  locked={Boolean(approvedRequest)}
                />
              </div>

              <Button
                type="button"
                className="rounded-sm min-h-12 w-full gap-2 bg-emerald-600 hover:bg-emerald-700"
                disabled={working || !canSubmit}
                onClick={() => void submit()}
              >
                {working ? (
                  <Loader2 className="h-5 w-5 animate-spin" />
                ) : pendingRequest ? (
                  <Save className="h-5 w-5" />
                ) : (
                  <Send className="h-5 w-5" />
                )}
                {pendingRequest ? 'Simpan Perubahan' : isRange ? `Kirim ${newRangeDates.length} Hari Cuti` : 'Kirim Pengajuan Cuti'}
              </Button>

              {data.requests.length > 0 && (
                <section className="space-y-3 border-t border-slate-200 pt-5">
                  <h3 className="font-bold text-slate-900">Riwayat Cuti {year}</h3>
                  {data.requests.map((request) => (
                    <article key={request.id} className="rounded-md border border-slate-200 p-4">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <p className="font-bold text-slate-900">
                            {formatDate(request.leaveDate)}
                            {request.source === 'auto_absence' && (
                              <span className="ml-2 rounded-sm border border-slate-200 bg-slate-50 px-2 py-0.5 align-middle text-xs font-semibold text-slate-600">
                                Cuti otomatis
                              </span>
                            )}
                          </p>
                          <p className="mt-1 text-sm text-slate-600">{request.reason || 'Tanpa alasan tertulis'}</p>
                          <GantiLiburAttachmentLinks attachments={request.attachments} className="mt-2" />
                          {!request.attachments?.length && request.proofUrl && (
                            <a href={request.proofUrl} target="_blank" rel="noopener noreferrer" className="mt-2 inline-flex text-sm text-indigo-600 underline">Lihat bukti pengajuan</a>
                          )}
                          <span className={`mt-2 inline-flex items-center gap-1.5 rounded-sm border px-2.5 py-1 text-xs font-bold ${request.typeChangedTo ? 'border-slate-200 bg-slate-100 text-slate-600' : statusClass(request.status)}`}>
                            {request.status === 'approved' ? <CheckCircle2 className="h-3.5 w-3.5" /> : <Clock3 className="h-3.5 w-3.5" />}
                            {request.typeChangedTo ? 'Jenis Diubah' : statusLabel(request.status)}
                          </span>
                          {request.decisionReason && (
                            <p className="mt-2 text-xs text-slate-500">Keputusan: {request.decisionReason}</p>
                          )}
                        </div>
                        {request.status === 'pending' && (
                          <Button
                            type="button"
                            variant="outline"
                            className="rounded-sm min-h-11 shrink-0 gap-2"
                            disabled={working}
                            onClick={() => void withdraw(request)}
                          >
                            <Undo2 className="h-4 w-4" />
                            Tarik
                          </Button>
                        )}
                      </div>
                    </article>
                  ))}
                </section>
              )}
            </>
          )}
        </CardContent>
      </Card>

      {working && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/40 p-4 backdrop-blur-sm">
          <div role="status" aria-live="assertive" className="w-full max-w-sm rounded-md bg-white p-6 text-center shadow-2xl">
            <Loader2 className="mx-auto h-10 w-10 animate-spin text-emerald-600" />
            <p className="mt-4 font-bold text-slate-900">{workingLabel}</p>
            <p className="mt-1 text-sm text-slate-500">Mohon jangan tutup halaman ini.</p>
          </div>
        </div>
      )}
    </>
  );
}
