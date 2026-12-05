"use client";

import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { doc, getDocFromServer } from 'firebase/firestore';
import { db } from '@/lib/firebase';
import { useAuth } from '@/lib/AuthContext';
import { authenticatedProgressJson } from '@/lib/payroll/client';
import { usePayrollCacheInvalidation } from '@/lib/queries/hooks';
import {
  runCloseJob,
  type CloseDraftProgress,
  type CloseJobIssue,
  type CloseJobOutcome,
  type CloseJobProgress,
  type CloseServerResult,
} from '@/lib/payroll/closeJob';

export interface PayrollCloseJob {
  /** Changes with every run, so a page can tell one run's end from another. */
  id: number;
  /** YYYY-MM. */
  period: string;
  status: 'running' | 'done';
  progress: CloseJobProgress;
  outcome: CloseJobOutcome | null;
  /** Shown as the full dialog; otherwise as the floating bar. */
  expanded: boolean;
  /** The account that started it; another account never sees it. */
  startedBy: string | null;
  /** When the run ended (ms since epoch); null while running. */
  finishedAt: number | null;
  /**
   * The result replaced the progress view while the dialog was open, so a
   * click aimed at "Jalankan di Latar Belakang" may land on the result's
   * button instead.
   */
  finishedWhileExpanded: boolean;
}

export interface StartPayrollCloseOptions<Slip> {
  period: string;
  /** Every employee on the period's payroll roster. */
  targetIds: string[];
  loadSavedSlips: () => Promise<Record<string, Slip>>;
  prepareMissingDrafts: (
    saved: Record<string, Slip>,
    onProgress: (progress: CloseDraftProgress) => void,
  ) => Promise<{ failures: CloseJobIssue[]; warnings: CloseJobIssue[] }>;
}

interface PayrollCloseJobContextType {
  job: PayrollCloseJob | null;
  isPayrollCloseRunning: boolean;
  /** False when another close is already running. */
  startPayrollCloseJob: <Slip>(options: StartPayrollCloseOptions<Slip>) => boolean;
  expandPayrollCloseJob: () => void;
  /** Keeps the run going behind the floating bar. */
  collapsePayrollCloseJob: () => void;
  /** Clears a finished run. */
  dismissPayrollCloseJob: () => void;
}

const PayrollCloseJobContext = createContext<PayrollCloseJobContextType | null>(null);

async function readPeriodClosed(period: string): Promise<boolean> {
  const snapshot = await getDocFromServer(doc(db, 'PayrollPeriods', period));
  return snapshot.data()?.attendanceStatus === 'closed';
}

/**
 * Owns "Tutup Permanen" for the whole app. The run lives here, above every
 * layout, rather than in the payroll page, so moving to any other page does
 * not interrupt it; a reload or closing the tab still does, and the server
 * finishes a close it has already received either way.
 */
export function PayrollCloseJobProvider({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  const { invalidatePayrollPeriod } = usePayrollCacheInvalidation();
  const [job, setJob] = useState<PayrollCloseJob | null>(null);
  const runningRef = useRef(false);
  const nextIdRef = useRef(1);
  const userId = user?.uid ?? null;

  const startPayrollCloseJob = useCallback(
    <Slip,>(options: StartPayrollCloseOptions<Slip>): boolean => {
      if (runningRef.current) return false;
      runningRef.current = true;
      const id = nextIdRef.current++;
      const { period } = options;
      const update = (change: (current: PayrollCloseJob) => PayrollCloseJob) =>
        setJob((current) => (current && current.id === id ? change(current) : current));

      setJob({
        id,
        period,
        status: 'running',
        progress: {
          phase: 'checking',
          message: `Memeriksa draf tersimpan untuk periode ${period}.`,
          draftProgress: null,
          serverProgress: null,
        },
        outcome: null,
        expanded: true,
        startedBy: userId,
        finishedAt: null,
        finishedWhileExpanded: false,
      });

      void runCloseJob<Slip>({
        period,
        targetIds: options.targetIds,
        readPeriodClosed: () => readPeriodClosed(period),
        loadSavedSlips: options.loadSavedSlips,
        prepareMissingDrafts: options.prepareMissingDrafts,
        closePeriod: (onProgress) =>
          authenticatedProgressJson<CloseServerResult>(
            '/api/payroll/periods',
            {
              method: 'POST',
              body: JSON.stringify({ period, attendanceStatus: 'closed' }),
            },
            onProgress,
          ),
        onProgress: (progress) => update((current) => ({ ...current, progress })),
      })
        .catch((error: unknown): CloseJobOutcome => {
          // runCloseJob reports step failures itself; this is an unexpected throw.
          console.error('Penutupan periode terhenti:', error);
          return {
            status: 'error',
            message: error instanceof Error ? error.message : 'Terjadi kesalahan sistem.',
            failures: [],
            warnings: [],
            outcomeUnknown: false,
            periodClosed: false,
          };
        })
        .then((outcome) => {
          // Proposal Kegiatan reads this period doc from cache to decide
          // whether edits are still allowed, so a close drops it at once.
          if (outcome.periodClosed) void invalidatePayrollPeriod(period);
          update((current) => ({
            ...current,
            status: 'done',
            outcome,
            finishedAt: Date.now(),
            finishedWhileExpanded: current.expanded,
          }));
        })
        .finally(() => {
          runningRef.current = false;
        });
      return true;
    },
    [invalidatePayrollPeriod, userId],
  );

  const expandPayrollCloseJob = useCallback(() => {
    setJob((current) =>
      current ? { ...current, expanded: true, finishedWhileExpanded: false } : current,
    );
  }, []);

  const collapsePayrollCloseJob = useCallback(() => {
    setJob((current) => (current ? { ...current, expanded: false } : current));
  }, []);

  const dismissPayrollCloseJob = useCallback(() => {
    if (runningRef.current) return;
    setJob(null);
  }, []);

  // A reload or closed tab ends the run partway: warn first.
  const isPayrollCloseRunning = job?.status === 'running';
  useEffect(() => {
    if (!isPayrollCloseRunning) return;
    const handler = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [isPayrollCloseRunning]);

  return (
    <PayrollCloseJobContext.Provider
      value={{
        job,
        isPayrollCloseRunning,
        startPayrollCloseJob,
        expandPayrollCloseJob,
        collapsePayrollCloseJob,
        dismissPayrollCloseJob,
      }}
    >
      {children}
    </PayrollCloseJobContext.Provider>
  );
}

export function usePayrollCloseJob(): PayrollCloseJobContextType {
  const context = useContext(PayrollCloseJobContext);
  if (!context) {
    throw new Error('usePayrollCloseJob must be used within PayrollCloseJobProvider');
  }
  return context;
}
