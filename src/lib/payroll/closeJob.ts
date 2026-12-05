/**
 * The run behind "Tutup Permanen": check the period, save any draft the
 * roster is still missing, then ask the server to validate and seal the period.
 * It is kept free of React and Firebase so it can keep running while the
 * person moves between pages (the caller owns the long lived state) and so
 * its decisions are unit tested.
 */

export interface CloseJobIssue {
  employeeId: string;
  name: string;
  message: string;
}

/** Drafts saved so far while the roster is being completed. */
export interface CloseDraftProgress {
  completed: number;
  total: number;
}

/** One step report from the server, as streamed by `/api/payroll/periods`. */
export interface CloseStepProgress {
  /** Steps the server has finished. */
  completed: number;
  /** Steps it will take in all. */
  total: number;
  /** The step now running. */
  label: string;
  /** Items the running step has finished, when it reports them. */
  stepCompleted?: number;
  /** Items the running step will check in all. */
  stepTotal?: number;
}

export type CloseJobPhase = 'checking' | 'preparing' | 'closing';

export interface CloseJobProgress {
  phase: CloseJobPhase;
  message: string;
  draftProgress: CloseDraftProgress | null;
  serverProgress: CloseStepProgress | null;
}

export interface CloseJobOutcome {
  status: 'success' | 'warning' | 'error';
  message: string;
  failures: CloseJobIssue[];
  warnings: CloseJobIssue[];
  /** The close was sent, but whether it landed could not be checked. */
  outcomeUnknown: boolean;
  /** The period is known to be closed at the end of the run. */
  periodClosed: boolean;
}

export interface CloseServerResult {
  idempotent?: boolean;
  rosterSealRepaired?: boolean;
  warnings?: string[];
}

function fraction(completed: number, total: number): number {
  if (!Number.isFinite(total) || total <= 0 || !Number.isFinite(completed)) return 0;
  return Math.max(0, Math.min(1, completed / total));
}

/**
 * Percent done of the phase now running. It rounds down, so the bar never
 * shows 100% before the run has actually finished.
 */
export function closeJobPercent(progress: CloseJobProgress): number {
  if (progress.phase === 'preparing' && progress.draftProgress) {
    const { completed, total } = progress.draftProgress;
    return Math.floor(fraction(completed, total) * 100);
  }
  if (progress.phase === 'closing' && progress.serverProgress) {
    const { completed, total, stepCompleted, stepTotal } = progress.serverProgress;
    const withinStep = fraction(stepCompleted ?? 0, stepTotal ?? 0);
    const done = Math.min(completed + withinStep, total);
    return Math.min(99, Math.floor(fraction(done, total) * 100));
  }
  return 0;
}

/** "Langkah 2 dari 6" for the step the server is running. */
export function closeJobStepNumber(progress: CloseStepProgress): number {
  return Math.max(1, Math.min(progress.completed + 1, progress.total));
}

function errorStatus(error: unknown): number | null {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === 'number' && Number.isFinite(status) ? status : null;
}

function errorIssues(error: unknown): CloseJobIssue[] {
  const details = (error as { details?: unknown } | null)?.details;
  if (!Array.isArray(details)) return [];
  return details
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
    .map((item) => ({
      employeeId: String(item.employeeId ?? ''),
      name: String(item.name || item.employeeId || 'Pegawai'),
      message: String(item.message || 'Perlu diperiksa.'),
    }));
}

function describe(error: unknown): string {
  return error instanceof Error && error.message ? error.message : 'Gagal menutup periode.';
}

export async function runCloseJob<Slip>(input: {
  /** YYYY-MM. */
  period: string;
  /** Every employee on the period's payroll roster. */
  targetIds: readonly string[];
  /** Reads the period's closure from the server, never a cache. */
  readPeriodClosed: () => Promise<boolean>;
  /** The period's saved slips, keyed by employee id. */
  loadSavedSlips: () => Promise<Record<string, Slip>>;
  /** Saves a draft for every roster employee missing from `saved`. */
  prepareMissingDrafts: (
    saved: Record<string, Slip>,
    onProgress: (progress: CloseDraftProgress) => void,
  ) => Promise<{ failures: CloseJobIssue[]; warnings: CloseJobIssue[] }>;
  /** Validates and seals the period on the server. */
  closePeriod: (onProgress: (progress: CloseStepProgress) => void) => Promise<CloseServerResult>;
  onProgress: (progress: CloseJobProgress) => void;
}): Promise<CloseJobOutcome> {
  const { period } = input;
  const progress: CloseJobProgress = {
    phase: 'checking',
    message: `Memeriksa draf tersimpan untuk periode ${period}.`,
    draftProgress: null,
    serverProgress: null,
  };
  const publish = () =>
    input.onProgress({
      ...progress,
      draftProgress: progress.draftProgress ? { ...progress.draftProgress } : null,
      serverProgress: progress.serverProgress ? { ...progress.serverProgress } : null,
    });
  const outcome = (
    status: CloseJobOutcome['status'],
    message: string,
    extra: Partial<Omit<CloseJobOutcome, 'status' | 'message'>> = {},
  ): CloseJobOutcome => ({
    status,
    message,
    failures: [],
    warnings,
    outcomeUnknown: false,
    periodClosed: false,
    ...extra,
  });

  let warnings: CloseJobIssue[] = [];
  let closeRequested = false;
  publish();
  try {
    const [alreadyClosed, saved] = await Promise.all([
      input.readPeriodClosed(),
      input.loadSavedSlips(),
    ]);
    if (alreadyClosed) {
      return outcome('warning', `Periode ${period} sudah ditutup sebelumnya.`, { periodClosed: true });
    }

    const missingCount = input.targetIds.filter((id) => !saved[id]).length;
    if (missingCount > 0) {
      progress.phase = 'preparing';
      progress.message = `Menyiapkan draf yang belum tersimpan untuk periode ${period}.`;
      progress.draftProgress = { completed: 0, total: missingCount };
      publish();
      const prepared = await input.prepareMissingDrafts(saved, (draftProgress) => {
        progress.draftProgress = draftProgress;
        publish();
      });
      warnings = prepared.warnings;
      let failures = prepared.failures;
      if (failures.length > 0) {
        // A concurrent save or an interrupted response may have created a draft.
        const latest = await input.loadSavedSlips().catch(() => null);
        if (latest) failures = failures.filter(({ employeeId }) => !latest[employeeId]);
      }
      if (failures.length > 0) {
        return outcome(
          'error',
          `${failures.length} draf belum dapat disiapkan. Draf yang sudah tersimpan tetap tersedia saat Anda mencoba lagi.`,
          { failures },
        );
      }
    }

    progress.phase = 'closing';
    progress.message = `Memvalidasi draf dan menyegel periode ${period}.`;
    progress.draftProgress = null;
    publish();
    closeRequested = true;
    const result = await input.closePeriod((serverProgress) => {
      progress.serverProgress = serverProgress;
      publish();
    });

    const responseWarnings = Array.isArray(result?.warnings)
      ? result.warnings.filter(Boolean).join(' ')
      : '';
    const warningMessage =
      responseWarnings ||
      (result?.rosterSealRepaired
        ? `Periode ${period} ditutup permanen, tetapi segel roster payroll diperbaiki dari data penutupan sebelumnya.`
        : result?.idempotent
          ? `Periode ${period} sudah ditutup sebelumnya. Tidak ada perubahan baru yang diperlukan.`
          : '');
    return outcome(
      warningMessage || warnings.length > 0 ? 'warning' : 'success',
      warningMessage || `Periode ${period} ditutup permanen; verifikasi payroll kini dapat dimulai.`,
      { periodClosed: true },
    );
  } catch (error) {
    // A refusal (4xx) means the server decided; anything else after the close
    // was sent may have landed, so the period is read again before reporting.
    const status = errorStatus(error);
    if (closeRequested && (status === null || status >= 500)) {
      const closedNow = await input.readPeriodClosed().then(
        (closed) => closed,
        () => null,
      );
      if (closedNow === true) {
        return outcome('warning', `Periode ${period} sudah ditutup; status telah diperiksa kembali.`, {
          periodClosed: true,
        });
      }
      if (closedNow === null) {
        return outcome(
          'error',
          'Status penutupan belum dapat diperiksa. Muat ulang halaman untuk memeriksa status periode.',
          { outcomeUnknown: true },
        );
      }
    }
    return outcome('error', describe(error), { failures: errorIssues(error) });
  }
}
