"use client";

import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Loader2,
  Maximize2,
  X,
} from 'lucide-react';
import { useAuth } from '@/lib/AuthContext';
import { usePayrollCloseJob, type PayrollCloseJob } from '@/lib/PayrollCloseJobContext';
import { closeJobPercent, closeJobStepNumber } from '@/lib/payroll/closeJob';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

function describeProgress(job: PayrollCloseJob): { stepText: string; label: string } {
  const { progress } = job;
  if (progress.phase === 'preparing' && progress.draftProgress) {
    const { completed, total } = progress.draftProgress;
    return {
      stepText: `${completed} dari ${total} pegawai diperiksa`,
      label: 'Menyiapkan draf yang belum tersimpan',
    };
  }
  if (progress.phase === 'closing' && progress.serverProgress) {
    const server = progress.serverProgress;
    const items = server.stepTotal
      ? ` (${server.stepCompleted ?? 0}/${server.stepTotal})`
      : '';
    return {
      stepText: `Langkah ${closeJobStepNumber(server)} dari ${server.total}`,
      label: `${server.label}${items}`,
    };
  }
  if (progress.phase === 'closing') {
    return { stepText: 'Menghubungkan ke server', label: 'Menghubungkan ke server...' };
  }
  return { stepText: 'Memeriksa draf tersimpan', label: 'Memeriksa draf tersimpan...' };
}

/** How long a result that just replaced the progress view is protected. */
const RESULT_SETTLE_MS = 1000;

function outcomeTitle(job: PayrollCloseJob): string {
  const outcome = job.outcome;
  if (!outcome) return 'Menutup Periode Permanen';
  if (outcome.status === 'success') return 'Periode Berhasil Ditutup';
  if (outcome.status === 'warning') return 'Periode Ditutup dengan Catatan';
  return outcome.outcomeUnknown ? 'Status Penutupan Belum Diketahui' : 'Periode Belum Ditutup';
}

/**
 * "Tutup Permanen" progress and result. It sits in the root layout, so the run
 * and its report follow the person to every page: the dialog can be sent to a
 * floating bar and brought back at any time.
 */
export default function PayrollCloseGlobalUI() {
  const { user } = useAuth();
  const {
    job,
    expandPayrollCloseJob,
    collapsePayrollCloseJob,
    dismissPayrollCloseJob,
  } = usePayrollCloseJob();

  if (!job || (job.startedBy && job.startedBy !== user?.uid)) return null;

  // A result that took the progress view's place a moment ago has not been
  // read yet: a click or Esc meant for the running view keeps it in the bar.
  const closeResult = () => {
    if (
      job.finishedWhileExpanded &&
      job.finishedAt !== null &&
      Date.now() - job.finishedAt < RESULT_SETTLE_MS
    ) {
      collapsePayrollCloseJob();
    } else {
      dismissPayrollCloseJob();
    }
  };

  const running = job.status === 'running';
  const outcome = job.outcome;
  const percent = running ? closeJobPercent(job.progress) : 100;
  const { stepText, label } = describeProgress(job);
  const failures = outcome?.failures ?? [];
  const warnings = outcome?.warnings ?? [];
  const title = outcomeTitle(job);

  const titleTone = running
    ? 'text-indigo-700'
    : outcome?.status === 'success'
      ? 'text-emerald-700'
      : outcome?.status === 'warning'
        ? 'text-amber-700'
        : 'text-rose-700';
  const StatusIcon = running
    ? Loader2
    : outcome?.status === 'success'
      ? CheckCircle2
      : outcome?.status === 'warning'
        ? AlertTriangle
        : AlertCircle;

  const barTone = running
    ? 'bg-white border-slate-200'
    : outcome?.status === 'success'
      ? 'bg-emerald-50 border-emerald-200'
      : outcome?.status === 'warning'
        ? 'bg-amber-50 border-amber-200'
        : 'bg-rose-50 border-rose-200';
  const railTone = running
    ? 'bg-indigo-600'
    : outcome?.status === 'success'
      ? 'bg-emerald-500'
      : outcome?.status === 'warning'
        ? 'bg-amber-500'
        : 'bg-rose-500';

  return (
    <>
      {!job.expanded && (
        <div
          className="fixed inset-x-0 bottom-0 z-[9997] flex justify-center px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pointer-events-none"
        >
          <div
            className={`pointer-events-auto relative w-full max-w-xl overflow-hidden rounded-md border shadow-xl transition-colors duration-300 ${barTone}`}
          >
            <div className="absolute bottom-0 left-0 right-0 h-1 bg-slate-100">
              <div
                role="progressbar"
                aria-valuenow={percent}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-label={`Kemajuan penutupan periode ${job.period}`}
                className={`h-full transition-[width] duration-500 ease-out ${railTone}`}
                style={{ width: `${percent}%` }}
              />
            </div>
            <div className="flex items-center justify-between gap-3 px-4 py-3">
              <button
                type="button"
                onClick={expandPayrollCloseJob}
                className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 text-left"
                aria-label="Lihat detail penutupan periode"
              >
                <StatusIcon
                  className={`h-5 w-5 flex-shrink-0 ${titleTone} ${running ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline gap-2">
                    <p className="truncate text-sm font-semibold text-slate-800">
                      {running ? 'Menutup Periode Permanen' : title}
                    </p>
                    {running && (
                      <span className="flex-shrink-0 text-xs font-semibold tabular-nums text-slate-500">
                        {percent}%
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 truncate text-xs text-slate-500">
                    <span className="font-medium tabular-nums">{job.period}</span> ·{' '}
                    {running ? `${stepText} · ${label}` : outcome?.message}
                  </p>
                </div>
              </button>
              <div className="flex flex-shrink-0 items-center gap-1">
                <button
                  type="button"
                  onClick={expandPayrollCloseJob}
                  title="Lihat detail"
                  aria-label="Lihat detail"
                  className="cursor-pointer rounded-sm p-1.5 text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-700"
                >
                  <Maximize2 className="h-4 w-4" />
                </button>
                {/* Always laid out, so "Lihat detail" never moves under the
                    pointer when the run ends and this appears. */}
                <button
                  type="button"
                  onClick={dismissPayrollCloseJob}
                  title="Tutup"
                  aria-label="Tutup"
                  aria-hidden={running}
                  disabled={running}
                  tabIndex={running ? -1 : undefined}
                  className={`cursor-pointer rounded-sm p-1.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-600 ${running ? 'invisible' : ''}`}
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      <Dialog
        open={job.expanded}
        onOpenChange={(open) => {
          if (open) return;
          // Closing a running close only sends it to the background.
          if (running) collapsePayrollCloseJob();
          else closeResult();
        }}
      >
        <DialogContent className="sm:max-w-md rounded-md">
          <DialogHeader>
            <DialogTitle className={`flex items-center gap-2 text-lg ${titleTone}`}>
              <StatusIcon className={`h-5 w-5 ${running ? 'animate-spin' : ''}`} aria-hidden="true" />
              {title}
            </DialogTitle>
            <DialogDescription className="pt-2 text-sm text-slate-500">
              {running ? job.progress.message : outcome?.message}
            </DialogDescription>
          </DialogHeader>

          {running ? (
            <div
              role="status"
              aria-live="polite"
              aria-busy="true"
              className="space-y-3 rounded-md border border-indigo-100 bg-indigo-50/60 px-4 py-4"
            >
              <div className="flex items-center justify-between text-xs font-semibold text-indigo-700">
                <span>{stepText}</span>
                <span className="tabular-nums">{percent}%</span>
              </div>
              <div
                role="progressbar"
                aria-label="Kemajuan penutupan periode"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={percent}
                className="h-2 w-full overflow-hidden rounded-sm bg-indigo-100"
              >
                <div
                  className="h-full rounded-sm bg-indigo-600 transition-[width] duration-500 ease-out"
                  style={{ width: `${percent}%` }}
                />
              </div>
              <div className="flex items-center gap-2 text-xs font-semibold text-indigo-700">
                <Loader2 className="h-4 w-4 shrink-0 animate-spin" aria-hidden="true" />
                {label}
              </div>
              <p className="text-[11px] leading-relaxed text-indigo-600/80">
                Anda boleh berpindah halaman selama proses berjalan. Jangan muat ulang atau tutup tab sampai selesai.
              </p>
            </div>
          ) : (
            <div
              className={`rounded-md border px-4 py-3 ${
                outcome?.status === 'success'
                  ? 'border-emerald-100 bg-emerald-50/70 text-emerald-800'
                  : outcome?.status === 'warning'
                    ? 'border-amber-100 bg-amber-50/70 text-amber-800'
                    : 'border-rose-100 bg-rose-50/70 text-rose-800'
              }`}
            >
              <p className="text-sm font-semibold">
                {outcome?.status === 'success'
                  ? 'Penutupan periode selesai dan verifikasi payroll dapat dimulai.'
                  : outcome?.status === 'warning'
                    ? 'Penutupan periode selesai. Tinjau catatan di atas sebelum melanjutkan.'
                    : outcome?.outcomeUnknown
                      ? 'Periksa status periode sebelum mencoba lagi.'
                      : 'Perbaiki masalah yang ditampilkan, lalu coba tutup periode lagi.'}
              </p>
            </div>
          )}

          {failures.length > 0 || warnings.length > 0 ? (
            <div className="max-h-60 space-y-3 overflow-y-auto text-sm">
              {([
                ['Draf yang Perlu Diperbaiki', failures],
                ['Catatan Draf Tersimpan', warnings],
              ] as const).map(([heading, issues]) => issues.length > 0 ? (
                <div key={heading} className="rounded-md border border-slate-200 px-4 py-3">
                  <h3 className="font-semibold text-slate-800">{heading}</h3>
                  <ul className="mt-2 space-y-2">
                    {issues.map(({ employeeId, name, message }, index) => (
                      <li key={`${employeeId}-${index}`}>
                        <p className="font-medium text-slate-800">{name}</p>
                        <p className="text-slate-600">{message}</p>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null)}
            </div>
          ) : null}

          <DialogFooter className="rounded-b-md pt-2">
            {running ? (
              <Button
                key="background"
                type="button"
                variant="outline"
                onClick={collapsePayrollCloseJob}
                className="rounded-sm border-slate-200 text-slate-600 hover:bg-slate-50"
              >
                Jalankan di Latar Belakang
              </Button>
            ) : (
              <Button
                key="done"
                type="button"
                onClick={closeResult}
                className="rounded-sm bg-indigo-600 text-white hover:bg-indigo-700"
              >
                {outcome?.status === 'error' ? 'Tutup' : 'Selesai'}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
