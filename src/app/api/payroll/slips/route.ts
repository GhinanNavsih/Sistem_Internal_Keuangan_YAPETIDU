import { referralRecoveriesForSlip, assertReferralDeductions, referralEarningForSlip, assertReferralEarning } from '@/lib/server/loyalisReferralPayroll';
import { createHash } from 'node:crypto';
import { emptyBpjsContributions } from '@/lib/payroll/bpjsContributionDetails';
import { splitSocialAllowanceEarnings } from '@/lib/payroll/bpjsEarnings';
import { loadPeriodBpjsContributions } from '@/lib/server/bpjsContributions';
import { NextRequest } from 'next/server';
import { matchesSatpamQuarterlyBonus, SATPAM_QUARTERLY_BONUS_START } from '@/lib/payroll/satpamQuarterlyBonus';
import { satpamQuarterlyBonusAmount, satpamQuarterlyBonusRef } from '@/lib/server/satpamQuarterlyBonus';
import { ensurePekaryaAutoLeave } from '@/lib/server/pekaryaAutoLeave';
import { assertAutoLeaveReady, autoLeaveStateRef } from '@/lib/server/automaticLeavePosting';
import admin, { adminDb } from '@/lib/firebase-admin';
import {
  calculatePayrollTotals,
  isImmutablePayrollStatus,
  validateMoneyFields,
  type MoneyField,
} from '@/lib/payroll/domain';
import {
  allowsHistoricalPaperSpjEntry,
  allowsManualSpjEntry,
  isPekaryaJobCategory,
  pekaryaPayrollWindow,
  sumApprovedActivitySpj,
  sumApprovedEventSpj,
} from '@/lib/payroll/pekaryaSpj';
import { isSatpamDutyPlanRequired } from '@/lib/payroll/satpamDutyPlan';
import { categoryUsesAttendanceImport } from '@/utils/rekapConfig';
import { ATTENDANCE_HOLD_MESSAGE, isAttendanceHeld } from '@/lib/payroll/pekaryaAttendanceSync';
import {
  calculateTaxBase,
  describeTaxIneligibility,
  hasTerTax,
  isPtkpStatus,
  isLoyalisFinalPph21Period,
  readFinalPph21Inputs,
  resolveAutomaticLoyalisTaxState,
  resolveEmployeePtkpStatus,
  resolveSlipTaxes,
  resolveTaxSelection,
  resolveTerSlipTaxState,
  type PtkpStatus,
} from '@/lib/payroll/payrollTax';
import {
  resolveGapokFromMatrix,
  toSlipEmployeeView,
} from '@/lib/payroll/salaryMatrix';
import {
  forceGapokAmount,
  shouldValidateNewSlipSources,
  validateNewSlipGapok,
} from '@/lib/payroll/pekaryaSlipPreview';
import {
  ActiveSalaryMatrix,
  loadActiveSalaryMatrix,
} from '@/lib/server/pekaryaSlipPreview';
import { isPayrollEmployeeEligible } from '@/lib/payroll/payrollRoster';
import { jobCategoryForPayrollPeriod } from '@/lib/payroll/blueCollarCategory';
import { ATTENDANCE_PAYROLL_START_PERIOD, attendancePublicationMatchesPolicy, pekaryaSingleScanPolicy } from '@/lib/payroll/attendance';
import { employeeInPayrollPeriod } from '@/lib/employeeConversion';
import { synchronizeFamilyAllowanceEarnings } from '@/lib/payroll/familyAllowance';
import { mergeSatpamLegacyBonusIntoTunjangan } from '@/lib/payroll/satpamCompensation';
import { DRIFT_NOTICES_COLLECTION } from '@/lib/payroll/slipPropagation';
import {
  canOperatePayments,
  FINANCE_ROLES,
} from '@/lib/payroll/roles';
import { buildFinancialAuditRecord, newFinancialAuditRef } from '@/lib/server/audit';
import {
  errorResponse,
  HttpError,
  requireAuthenticatedProfile,
  requireRole,
} from '@/lib/server/auth';
import {
  pekaryaPublicationId,
  PEKARYA_PUBLICATIONS_COLLECTION,
} from '@/lib/server/attendanceStore';
import {
  prepareKoperasiPlanForDraft,
  verifyAndLockWithKoperasi,
} from '@/lib/server/payrollKoperasiSaga';
import {
  KoperasiBridgeError,
  replaceKoperasiLoanDeduction,
  replaceKoperasiSavingsDeductions,
} from '@/lib/server/koperasiPayrollBridge';

export const dynamic = 'force-dynamic';

type PayrollAction =
  | 'save_draft'
  | 'repair_missing_draft'
  | 'verify_and_lock'
  | 'create_payment'
  | 'mark_paid'
  | 'request_correction';

interface PayrollCommand {
  action: PayrollAction;
  employeeId: string;
  period: string;
  requestId: string;
  reason?: string;
  earnings?: unknown;
  deductions?: unknown;
  /** Refresh may only save the draft revision the person actually reviewed. */
  expectedRevision?: number | null;
  /**
   * Whether this employee is selected for income tax. Omitted by every caller
   * that is not changing the selection (bulk refresh, draft repair), in which
   * case the stored slip's own selection carries forward. The tax *amount* is
   * never sent — it is derived server-side from the rows being saved.
   */
  taxApplied?: boolean;
  taxMethod?: 'ter' | 'legacy_5pct';
  ptkpStatus?: PtkpStatus;
  finalPph21?: unknown;
  paymentBatchId?: string;
  bankReference?: string;
}

function parseCommand(raw: unknown): PayrollCommand {
  if (!raw || typeof raw !== 'object') {
    throw new HttpError(400, 'Perintah payroll tidak valid.');
  }
  const command = raw as Partial<PayrollCommand>;
  const actions: PayrollAction[] = [
    'save_draft',
    'repair_missing_draft',
    'verify_and_lock',
    'create_payment',
    'mark_paid',
    'request_correction',
  ];
  if (!command.action || !actions.includes(command.action)) {
    throw new HttpError(400, 'Aksi payroll tidak valid.');
  }
  if (
    typeof command.employeeId !== 'string' ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(command.employeeId) ||
    typeof command.period !== 'string' ||
    !/^\d{4}_\d{2}$/.test(command.period) ||
    typeof command.requestId !== 'string' ||
    !/^[A-Za-z0-9_-]{8,128}$/.test(command.requestId)
  ) {
    throw new HttpError(400, 'employeeId, period, atau requestId tidak valid.');
  }
  if (command.taxApplied !== undefined && typeof command.taxApplied !== 'boolean') {
    throw new HttpError(400, 'taxApplied tidak valid.');
  }
  if (command.taxMethod !== undefined && command.taxMethod !== 'ter' && command.taxMethod !== 'legacy_5pct') {
    throw new HttpError(400, 'taxMethod tidak valid.');
  }
  if (command.ptkpStatus !== undefined && !isPtkpStatus(command.ptkpStatus)) {
    throw new HttpError(400, 'ptkpStatus tidak valid.');
  }
  if (command.expectedRevision !== undefined && command.expectedRevision !== null &&
    (typeof command.expectedRevision !== 'number' || !Number.isSafeInteger(command.expectedRevision) || command.expectedRevision < 0)) {
    throw new HttpError(400, 'Revisi draf tidak valid.');
  }
  if (command.finalPph21 !== undefined && (command.action !== 'save_draft' || command.expectedRevision === undefined)) {
    throw new HttpError(400, 'Simpan rekonsiliasi PPh 21 pada revisi draf yang telah ditinjau.');
  }
  return command as PayrollCommand;
}

function snapshotHash(payload: unknown): string {
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

function requireReason(command: PayrollCommand): string {
  const reason = command.reason?.trim() || '';
  if (reason.length < 8 || reason.length > 500) {
    throw new HttpError(400, 'Alasan wajib diisi antara 8 dan 500 karakter.');
  }
  return reason;
}

const LEGACY_CLOSED_DRAFT_REPAIR_PERIOD = '2026_07';

function isDraftWriteAction(action: PayrollAction): boolean {
  return action === 'save_draft' || action === 'repair_missing_draft';
}

/** First day of the payroll month a "YYYY_MM" period token names. */
function periodTargetDate(period: string): Date {
  const [year, month] = period.split('_').map(Number);
  return new Date(year, month - 1, 1);
}

function bridgeHttpError(error: KoperasiBridgeError): HttpError {
  return new HttpError(
    error.status >= 500 ? 503 : 409,
    `${error.message}${error.message.includes('Slip tetap berstatus draf') ? '' : ' Slip tetap berstatus draf.'}`,
  );
}

export async function POST(request: NextRequest) {
  try {
    const actor = await requireAuthenticatedProfile(request);
    requireRole(actor, FINANCE_ROLES);
    const command = parseCommand(await request.json());
    const slipId = `${command.period}_${command.employeeId}`;
    const autoPeriod = command.period.replace('_', '-');
    const autoEmployee = await adminDb.doc(`Employees_BlueCollar/${command.employeeId}`).get();
    const autoCategory = autoEmployee.exists ? jobCategoryForPayrollPeriod(autoEmployee.data()!, autoPeriod).trim().toUpperCase() : null;
    if (autoCategory && (isDraftWriteAction(command.action) || command.action === 'verify_and_lock')) {
      await ensurePekaryaAutoLeave(autoPeriod, actor, [autoCategory], [command.employeeId]);
      await assertAutoLeaveReady(autoPeriod, [autoCategory]);
    }
    const autoRevision = autoCategory ? Number((await autoLeaveStateRef(autoPeriod, autoCategory).get()).data()?.revision || 0) : null;

    // Reject an outdated attendance policy before preparing external loan
    // plans; the transaction below repeats this check against the latest data.
    if (isDraftWriteAction(command.action) && autoCategory && autoPeriod >= ATTENDANCE_PAYROLL_START_PERIOD) {
      const [periodSnapshot, publication] = await adminDb.getAll(
        adminDb.doc(`PayrollPeriods/${autoPeriod}`),
        adminDb.collection(PEKARYA_PUBLICATIONS_COLLECTION).doc(pekaryaPublicationId(autoPeriod, autoCategory)),
      );
      const policy = pekaryaSingleScanPolicy(autoCategory, periodSnapshot.data(), publication.data());
      if (periodSnapshot.data()?.attendanceStatus !== 'closed' && policy !== 'offset_150_minutes' &&
          !attendancePublicationMatchesPolicy(publication.data(), policy)) {
        throw new HttpError(409, 'Presensi belum tersinkron dengan aturan scan terbaru. Buka Presensi Pekarya lalu tekan Sinkronkan Ulang sebelum menyimpan slip.');
      }
    }

    if (command.action === 'verify_and_lock') {
      const result = await verifyAndLockWithKoperasi(command, actor);
      return Response.json(result, {
        status: result.idempotent ? 200 : 201,
        headers: { 'Cache-Control': 'no-store' },
      });
    }

    let effectiveCommand = command;
    let koperasiInstallmentPlan = null;
    let repairedKoperasiDeduction: number | null = null;
    if (isDraftWriteAction(command.action)) {
      try {
        koperasiInstallmentPlan = await prepareKoperasiPlanForDraft(
          effectiveCommand,
          actor,
        );
      } catch (error) {
        const details = error instanceof KoperasiBridgeError
          ? error.details as { actualDeduction?: unknown } | null
          : null;
        const actualDeduction = Number(details?.actualDeduction);
        if (
          command.action === 'repair_missing_draft' &&
          error instanceof KoperasiBridgeError &&
          error.code === 'DEDUCTION_MISMATCH' &&
          Number.isSafeInteger(actualDeduction) &&
          actualDeduction >= 0
        ) {
          effectiveCommand = {
            ...command,
            deductions: replaceKoperasiLoanDeduction(
              validateMoneyFields(command.deductions, 'deductions'),
              actualDeduction,
            ),
          };
          repairedKoperasiDeduction = actualDeduction;
          try {
            koperasiInstallmentPlan = await prepareKoperasiPlanForDraft(
              effectiveCommand,
              actor,
            );
          } catch (retryError) {
            if (retryError instanceof KoperasiBridgeError) {
              throw bridgeHttpError(retryError);
            }
            throw retryError;
          }
        } else if (error instanceof KoperasiBridgeError) {
          throw bridgeHttpError(error);
        } else {
          throw error;
        }
      }
    }

    if (koperasiInstallmentPlan) {
      effectiveCommand = { ...effectiveCommand, deductions: replaceKoperasiSavingsDeductions(
        validateMoneyFields(effectiveCommand.deductions, 'deductions'), koperasiInstallmentPlan,
      ) };
    }

    // The active matrices are read before the transaction: a new slip's Gaji
    // Pokok must equal what the matrix says, and nothing else, so a client
    // cannot persist a stale `salaryProfile.baseSalaryAmount` as though it
    // were the current figure.
    const activeMatrices: {
      blue: ActiveSalaryMatrix;
      loyalis: ActiveSalaryMatrix;
    } | null = isDraftWriteAction(command.action)
      ? {
          blue: await loadActiveSalaryMatrix('SalaryMatrix'),
          loyalis: await loadActiveSalaryMatrix('SalaryMatrix_WhiteCollar'),
        }
      : null;

    const result = await adminDb.runTransaction(async (transaction) => {
      if (autoCategory && isDraftWriteAction(command.action)) {
        const state = await transaction.get(autoLeaveStateRef(autoPeriod, autoCategory));
        if (state.data()?.dirty === true || Number(state.data()?.revision || 0) !== autoRevision) {
          throw new HttpError(409, 'Cuti otomatis berubah; muat ulang perhitungan slip.');
        }
      }
      const slipRef = adminDb.collection('PayrollSlipStates').doc(slipId);
      const idempotencyRef = adminDb
        .collection('FinancialIdempotencyKeys')
        .doc(`${actor.uid}__${command.requestId}`);
      const periodRef = adminDb
        .collection('PayrollPeriods')
        .doc(command.period.replace('_', '-'));
      const blueEmployeeRef = adminDb
        .collection('Employees_BlueCollar')
        .doc(command.employeeId);
      const loyalisEmployeeRef = adminDb
        .collection('Employees_Loyalis')
        .doc(command.employeeId);
      const periodSlipsQuery = adminDb
        .collection('PayrollSlipStates')
        .where('period', '==', command.period);
      const [
        slipSnapshot,
        idempotencySnapshot,
        periodSnapshot,
        blueEmployeeSnapshot,
        loyalisEmployeeSnapshot,
        periodSlipsSnapshot,
      ] = await Promise.all([
        transaction.get(slipRef),
        transaction.get(idempotencyRef),
        transaction.get(periodRef),
        transaction.get(blueEmployeeRef),
        transaction.get(loyalisEmployeeRef),
        transaction.get(periodSlipsQuery),
      ]);
      const referralRecoveries = await referralRecoveriesForSlip(transaction, slipId);
      const referralEarning = await referralEarningForSlip(transaction, command.period, command.employeeId);
      const before = slipSnapshot.exists ? slipSnapshot.data()! : null;
      if (isDraftWriteAction(command.action)) {
        const migration = await transaction.get(adminDb.doc(`KoperasiEnrollments/migration__${command.period.replace('_', '-')}`));
        if (migration.data()?.state === 'pending') throw new HttpError(409, 'Migrasi iuran Koperasi sedang berlangsung. Coba lagi setelah migrasi selesai.');
      }
      const koperasiOperation = isDraftWriteAction(command.action)
        ? await transaction.get(adminDb.collection('PayrollKoperasiProgressions').doc(slipId)) : null;
      if (koperasiOperation && ['external_pending', 'retryable'].includes(koperasiOperation.data()?.status)) {
        throw new HttpError(409, 'Penguncian Koperasi sedang berlangsung. Ulangi Verifikasi & Kunci sebelum mengubah draf.');
      }

      const commandHash = snapshotHash(command);

      if (idempotencySnapshot.exists) {
        const previous = idempotencySnapshot.data()!;
        if (previous.requestHash !== commandHash || previous.entityId !== slipId) {
          throw new HttpError(409, 'requestId sudah digunakan untuk perintah berbeda.');
        }
        return {
          slipId,
          status: isDraftWriteAction(command.action) && before ? before.status : previous.resultingStatus,
          idempotent: true,
          ...(isDraftWriteAction(command.action) && before ? {
            earnings: before.earnings,
            deductions: before.deductions,
            taxes: before.taxes || [],
            taxApplied: before.taxApplied,
            totalTax: before.totalTax,
            netSalary: before.netSalary,
            taxMethod: before.taxMethod,
            ptkpStatus: before.ptkpStatus,
            terCategory: before.terCategory,
            terRate: before.terRate,
            pph21Gross: before.pph21Gross,
            pph21BpjsPending: before.pph21BpjsPending,
            pph21BpjsEstimated: before.pph21BpjsEstimated,
            finalPph21: before.finalPph21,
            bpjsContributions: before.bpjsContributions,
            revision: Number(before.revision || 0),
          } : {}),
        };
      }
      if (!blueEmployeeSnapshot.exists && !loyalisEmployeeSnapshot.exists) {
        throw new HttpError(404, 'Pegawai payroll tidak ditemukan.');
      }
      const canRunOutsideClosedPeriod = ['request_correction'].includes(
        command.action,
      );
      const periodData = periodSnapshot.data();
      const periodClosed = periodData?.attendanceStatus === 'closed';
      if (command.action === 'save_draft' && periodClosed) {
        throw new HttpError(
          409,
          'Periode payroll sudah ditutup. Draf dan seluruh sumber nilainya telah dibekukan.',
        );
      }
      if (command.action === 'repair_missing_draft') {
        if (
          command.period !== LEGACY_CLOSED_DRAFT_REPAIR_PERIOD ||
          !periodClosed ||
          Number(periodData?.dataSealVersion || 0) !== 1 ||
          periodData?.payrollRosterSeal?.schemaVersion === 1
        ) {
          throw new HttpError(
            409,
            'Perbaikan draf tertutup hanya diizinkan untuk transisi Juli 2026 yang belum memiliki segel roster.',
          );
        }
        if (before) {
          throw new HttpError(
            409,
            'Draf pegawai sudah tersedia dan tidak boleh ditimpa oleh proses perbaikan. Muat ulang halaman.',
          );
        }
        if (blueEmployeeSnapshot.exists && loyalisEmployeeSnapshot.exists) {
          throw new HttpError(
            409,
            'ID pegawai ditemukan di dua koleksi payroll; perbaiki master data terlebih dahulu.',
          );
        }
        const eligible = blueEmployeeSnapshot.exists
          ? isPayrollEmployeeEligible(
              'Employees_BlueCollar',
              blueEmployeeSnapshot.data()!,
              command.period,
            )
          : isPayrollEmployeeEligible(
              'Employees_Loyalis',
              loyalisEmployeeSnapshot.data()!,
              command.period,
            );
        if (!eligible) {
          throw new HttpError(
            409,
            'Pegawai tidak termasuk roster payroll aktif yang dapat diperbaiki.',
          );
        }
      }
      if (
        !isDraftWriteAction(command.action) &&
        !canRunOutsideClosedPeriod &&
        !periodClosed
      ) {
        throw new HttpError(
          409,
          'Tutup periode payroll sebelum verifikasi, penguncian, atau pembayaran.',
        );
      }

      const now = admin.firestore.FieldValue.serverTimestamp();
      let after: Record<string, unknown>;
      let reason = command.reason?.trim() || 'Operasi payroll terotorisasi';
      let auditAction = command.action.toUpperCase();
      // Set only when a new slip's Gaji Pokok was written without matching
      // the active matrix instead of being refused — either the matrix could
      // not resolve one at all, or the row was removed from the slip
      // outright. Surfaced to the caller as a non-blocking warning, never
      // silent.
      let gapokWarning: string | null = null;
      // Set only when a new SATPAM slip's Harian/Jumat & Libur/bonus figures
      // were written without an automated duty-plan source instead of being
      // refused — see the SATPAM branch below for who this covers and why.
      let satpamDutyWarning: string | null = null;

      let canonicalPekaryaSpj: number | null = null;
      let canonicalAttendance:
        | { harian: number; jumatLibur: number }
        | null = null;
      let canonicalSatpamDuty:
        | { harian: number; jumatLibur: number; bonusPresensiBulanan: number }
        | null = null;
      const validateNewSlipSources = shouldValidateNewSlipSources(before);
      if (isDraftWriteAction(command.action) && before && blueEmployeeSnapshot.exists && !periodClosed &&
          command.period.replace('_', '-') >= ATTENDANCE_PAYROLL_START_PERIOD) {
        const category = jobCategoryForPayrollPeriod(blueEmployeeSnapshot.data()!, command.period.replace('_', '-'));
        const policy = pekaryaSingleScanPolicy(category, periodData);
        if (policy !== 'offset_150_minutes') {
          const publication = await transaction.get(adminDb.collection(PEKARYA_PUBLICATIONS_COLLECTION)
            .doc(pekaryaPublicationId(command.period.replace('_', '-'), category)));
          if (!attendancePublicationMatchesPolicy(publication.data(), policy)) {
            throw new HttpError(409, 'Presensi belum tersinkron dengan aturan scan terbaru. Buka Presensi Pekarya lalu tekan Sinkronkan Ulang sebelum menyimpan slip.');
          }
        }
      }
      // Canonical source validation applies when the slip is materialized for
      // the first time (including the legacy missing-draft repair). An existing
      // editable draft is a stored snapshot: ordinary saves preserve Finance's
      // values, and the explicit Refresh flow is what opts into newer matrix,
      // SPJ, attendance, or SATPAM reconciliation inputs.
      if (
        isDraftWriteAction(command.action) &&
        blueEmployeeSnapshot.exists &&
        validateNewSlipSources
      ) {
        const employee = blueEmployeeSnapshot.data()!;
        const periodToken = command.period.replace('_', '-');
        const jobCategory = jobCategoryForPayrollPeriod(employee, periodToken);
        if (!isPekaryaJobCategory(jobCategory)) {
          throw new HttpError(409, 'Kategori Pekarya pada master data tidak valid.');
        }
        const periodWindow = pekaryaPayrollWindow(periodToken);
        const canonicalSnapshots = await Promise.all([
          ...periodWindow.sourceMonths.map((sourceMonth) =>
            transaction.get(
              adminDb
                .collection('ActivityReports')
                .where('employeeId', '==', command.employeeId)
                .where('period', '==', sourceMonth),
            ),
          ),
          transaction.get(
            adminDb.collection('KegiatanSpj').where('period', '==', periodToken),
          ),
        ]);
        const activitySnapshots = canonicalSnapshots.slice(
          0,
          periodWindow.sourceMonths.length,
        );
        const eventSnapshot = canonicalSnapshots[canonicalSnapshots.length - 1];
        const activityReports = activitySnapshots.flatMap((snapshot) =>
          snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() })),
        );
        const events = eventSnapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
        canonicalPekaryaSpj =
          sumApprovedActivitySpj(
            activityReports,
            command.employeeId,
            jobCategory,
            periodToken,
          ) +
          sumApprovedEventSpj(events, command.employeeId, jobCategory, periodToken);

        if (
          allowsManualSpjEntry(jobCategory, periodToken) ||
          allowsHistoricalPaperSpjEntry(
            jobCategory,
            periodToken,
            command.employeeId,
          )
        ) {
          // The manual-SPJ categories had no digital activity reporting in the
          // July 2026 transition period, so the Kepala Satker's manual rekap
          // entry — not the activity sum — is the official SPJ. BC_053 and
          // BC_054 are the two historical paper-based KEBERSIHAN exceptions;
          // their locked July Rekap Uraian values are authoritative as well.
          const manualSpjSnapshot = await transaction.get(
            adminDb
              .collection('UraianGaji')
              .doc(`${command.period}_${jobCategory}`),
          );
          const storedSpj = Number(
            manualSpjSnapshot.data()?.entries?.[command.employeeId]?.values
              ?.spj,
          );
          if (Number.isFinite(storedSpj) && storedSpj >= 0) {
            canonicalPekaryaSpj = storedSpj;
          }
        }

        if (
          periodToken >= '2026-08' &&
          jobCategory !== 'SATPAM' &&
          categoryUsesAttendanceImport(jobCategory)
        ) {
          const publicationRef = adminDb
            .collection(PEKARYA_PUBLICATIONS_COLLECTION)
            .doc(pekaryaPublicationId(periodToken, jobCategory));
          const uraianRef = adminDb
            .collection('UraianGaji')
            .doc(`${command.period}_${jobCategory}`);
          const importRef = adminDb
            .collection('AttendanceImports')
            .doc(periodToken);
          const [publicationSnapshot, uraianSnapshot, importSnapshot] =
            await Promise.all([
              transaction.get(publicationRef),
              transaction.get(uraianRef),
              transaction.get(importRef),
            ]);
          const publication = publicationSnapshot.data();
          const calendarRevision = Number(
            periodSnapshot.data()?.workCalendar?.revision || 1,
          );
          if (
            !publicationSnapshot.exists ||
            publication?.state !== 'published' ||
            publication?.stale === true ||
            !attendancePublicationMatchesPolicy(publication,
              pekaryaSingleScanPolicy(jobCategory, periodSnapshot.data(), publication)) ||
            publication?.importRevisionId !==
              importSnapshot.data()?.activeRevisionId ||
            Number(publication?.calendarRevision || 0) !== calendarRevision
          ) {
            throw new HttpError(
              409,
              `Presensi ${jobCategory} belum tersinkron dengan revisi import, kalender, dan aturan scan terbaru. Buka Presensi Pekarya lalu tekan Sinkronkan Ulang.`,
            );
          }
          const entry = uraianSnapshot.data()?.entries?.[command.employeeId];
          if (!entry) {
            throw new HttpError(
              409,
              'Hasil presensi resmi pegawai belum tersedia di Rekap Uraian.',
            );
          }
          if (isAttendanceHeld(entry)) {
            throw new HttpError(409, ATTENDANCE_HOLD_MESSAGE);
          }
          canonicalAttendance = {
            harian: Number(entry.values?.harian || 0),
            jumatLibur: Number(entry.values?.jumatLibur || 0),
          };
        } else if (
          jobCategory === 'SATPAM' &&
          isSatpamDutyPlanRequired(
            periodToken,
            periodSnapshot.data() || null,
          )
        ) {
          const uraianSnapshot = await transaction.get(
            adminDb
              .collection('UraianGaji')
              .doc(`${command.period}_SATPAM`),
          );
          const entry =
            uraianSnapshot.data()?.entries?.[command.employeeId];
          if (!entry) {
            throw new HttpError(
              409,
              'Hasil kewajiban dinas & bonus Satpam pegawai belum tersedia di Rekap Uraian.',
            );
          }
          const reconciliationBlockerCount = Number(
            uraianSnapshot.data()?.satpamDutyReconciliation?.blockerCount || 0,
          );
          if (reconciliationBlockerCount > 0) {
            throw new HttpError(
              409,
              'Rekonsiliasi kewajiban dinas dan bonus Satpam belum final.',
            );
          }
          if (entry.satpamDutySource) {
            // Reconciled through the automated 3-regu roster: the earnings
            // submitted below must match this exactly (enforced further down).
            canonicalSatpamDuty = {
              harian: Number(entry.values?.harian || 0),
              jumatLibur: Number(entry.values?.jumatLibur || 0),
              bonusPresensiBulanan: Number(
                entry.values?.bonusPresensiBulanan || 0,
              ),
            };
          } else {
            // No automated source — this covers a SATPAM employee the 3-regu
            // duty-plan roster structurally never accounts for (e.g. the
            // overall Ketua Satpam, who leads the regus rather than sitting
            // on one), whose Harian/Jumat & Libur/bonus figures a super admin
            // enters by hand in Rekap Uraian instead. The period-wide
            // reconciliation above already has zero blockers, so there is
            // nothing stale to refuse over — canonicalSatpamDuty is left
            // unset, which means the earnings validation further down simply
            // trusts whatever was submitted rather than comparing it to a
            // figure that was never computed for this employee.
            satpamDutyWarning =
              'Kewajiban dinas & bonus Satpam pegawai ini diinput manual di Rekap Uraian, di luar rekonsiliasi rencana dinas otomatis.';
          }
        }
      }

      switch (command.action) {
        case 'save_draft':
        case 'repair_missing_draft': {
          const isLegacyRepair = command.action === 'repair_missing_draft';
          if (command.expectedRevision !== undefined &&
            (command.expectedRevision === null ? Boolean(before) :
              !before || Number(before.revision || 0) !== command.expectedRevision)) {
            throw new HttpError(409, 'Draf slip telah berubah sejak perbandingan dibuka. Klik Refresh dan tinjau ulang sebelum menyimpan.');
          }
          if (before && before.status !== 'draft') {
            throw new HttpError(
              409,
              `Slip berstatus ${before.status}; hanya draf yang dapat diubah.`,
            );
          }
          // A Pekarya converted to Loyalis is paid by exactly one record per
          // month; a new slip may never open on the other side of the switch.
          if (
            !before &&
            !employeeInPayrollPeriod(
              blueEmployeeSnapshot.exists ? 'Employees_BlueCollar' : 'Employees_Loyalis',
              blueEmployeeSnapshot.exists
                ? blueEmployeeSnapshot.data()
                : loyalisEmployeeSnapshot.data(),
              command.period,
            )
          ) {
            throw new HttpError(
              409,
              'Pegawai ini sudah dialihkan dari Pekarya ke Loyalis; slip bulan ini milik catatan pegawai yang lain.',
            );
          }
          const validatedEarnings = validateMoneyFields(
            effectiveCommand.earnings,
            'earnings',
          );
          const isSatpam =
            blueEmployeeSnapshot.exists &&
            jobCategoryForPayrollPeriod(
              blueEmployeeSnapshot.data()!,
              command.period.replace('_', '-'),
            ) === 'SATPAM';
          let earnings = isSatpam
            ? mergeSatpamLegacyBonusIntoTunjangan(validatedEarnings)
            : validatedEarnings;
          if (isSatpam && autoPeriod >= SATPAM_QUARTERLY_BONUS_START) {
            const quarterly = await transaction.get(satpamQuarterlyBonusRef(autoPeriod));
            if (!matchesSatpamQuarterlyBonus(earnings, satpamQuarterlyBonusAmount(quarterly.data(), command.employeeId))) {
              throw new HttpError(409, 'Bonus Presensi Triwulanan Satpam tidak cocok dengan hasil terbaru. Muat ulang draf.');
            }
          }
          const deductions = validateMoneyFields(effectiveCommand.deductions, 'deductions');
          assertReferralDeductions(deductions, referralRecoveries);
          assertReferralEarning(earnings, referralEarning);
          // A slip being created for the first time must carry exactly the
          // matrix's Gaji Pokok. Drafts that already exist keep whatever
          // manual edit Finance made until the next Refresh recalculates them.
          if (validateNewSlipSources && activeMatrices) {
            const isBlueCollar = blueEmployeeSnapshot.exists;
            const employeeData = isBlueCollar
              ? blueEmployeeSnapshot.data()!
              : loyalisEmployeeSnapshot.data()!;
            const active = isBlueCollar
              ? activeMatrices.blue
              : activeMatrices.loyalis;
            const resolution = resolveGapokFromMatrix(
              toSlipEmployeeView(
                { id: command.employeeId, ...employeeData },
                isBlueCollar ? 'blue' : 'loyalis',
              ),
              active.matrix,
              periodTargetDate(command.period),
            );
            const gapokValidation = validateNewSlipGapok(
              earnings,
              resolution,
              active.version,
            );
            if (gapokValidation?.level === 'blocking') {
              throw new HttpError(409, gapokValidation.message);
            }
            if (gapokValidation?.level === 'warning') {
              gapokWarning = gapokValidation.message;
              // Two different reasons reach this branch: the matrix could not
              // resolve a figure (resolution.amount is 0; any Gaji Pokok row
              // the client submitted anyway is untrustworthy, so it's forced
              // to that 0), or the matrix resolved fine but the row was
              // removed from the slip (no row exists to force, so this is a
              // no-op and the slip is saved without one) — either way, never
              // the client's own unverified figure.
              earnings = forceGapokAmount(earnings, resolution.amount);
            }
          }
          if (loyalisEmployeeSnapshot.exists) {
            earnings = synchronizeFamilyAllowanceEarnings(
              earnings,
              loyalisEmployeeSnapshot.data()?.family_allowance_metrics,
              command.period,
            );
          }
          const employeeRef = (blueEmployeeSnapshot.exists ? blueEmployeeSnapshot : loyalisEmployeeSnapshot).ref;
          const contribution = await loadPeriodBpjsContributions(employeeRef, command.period.replace('_', '-'), transaction);
          earnings = splitSocialAllowanceEarnings(earnings, contribution);
          const plannedLoanIds = new Set(
            koperasiInstallmentPlan?.loans.map((loan) => loan.loanId) || [],
          );
          const conflictingSlip = periodSlipsSnapshot.docs.find((document) => {
            if (document.id === slipId) return false;
            const otherLoanIds = document.data()?.koperasiInstallmentPlan?.loans;
            return Array.isArray(otherLoanIds) && otherLoanIds.some(
              (loan: { loanId?: unknown }) =>
                typeof loan.loanId === 'string' && plannedLoanIds.has(loan.loanId),
            );
          });
          const savingsMemberId = koperasiInstallmentPlan?.savings?.memberId;
          if (savingsMemberId && periodSlipsSnapshot.docs.some(document => document.id !== slipId && document.data()?.koperasiInstallmentPlan?.savings?.memberId === savingsMemberId)) {
            throw new HttpError(409, 'Anggota Koperasi sudah digunakan pada slip pegawai lain dalam periode ini.');
          }
          if (conflictingSlip) {
            throw new HttpError(
              409,
              `Pinjaman Koperasi juga cocok dengan slip ${conflictingSlip.id}. Perbaiki tautan UID pegawai sebelum menyimpan draf.`,
            );
          }
          if (canonicalPekaryaSpj !== null) {
            const spjFields = earnings.filter(
              (field) => field.label.trim().toUpperCase() === 'SPJ',
            );
            const submittedSpj = spjFields.reduce((sum, field) => sum + field.amount, 0);
            if (spjFields.length > 1 || submittedSpj !== canonicalPekaryaSpj) {
              throw new HttpError(
                409,
                `SPJ tidak sinkron. Nilai resmi adalah Rp${canonicalPekaryaSpj.toLocaleString('id-ID')}; muat ulang dan simpan rekap Pekarya.`,
              );
            }
          }
          if (canonicalAttendance) {
            // Unlike the Satpam duty-plan branch below, this is the non-Satpam
            // attendance path (see where canonicalAttendance is assigned) —
            // those categories label this row "Presensi Harian", never
            // Satpam's "Vakasi Harian".
            const submittedHarian = earnings.filter(
              (field) => field.label.trim().toUpperCase() === 'PRESENSI HARIAN',
            );
            const submittedPremium = earnings.filter(
              (field) => field.label.trim().toUpperCase() === 'JUMAT & LIBUR',
            );
            if (
              submittedHarian.length !== 1 ||
              submittedPremium.length !== 1 ||
              submittedHarian[0].amount !== canonicalAttendance.harian ||
              submittedPremium[0].amount !== canonicalAttendance.jumatLibur
            ) {
              throw new HttpError(
                409,
                'Nilai Harian/Jumat & Libur tidak sama dengan publikasi Presensi Pekarya terbaru. Muat ulang draf.',
              );
            }
          }
          if (canonicalSatpamDuty) {
            const submittedHarian = earnings.filter(
              (field) => field.label.trim().toUpperCase() === 'VAKASI HARIAN',
            );
            const submittedPremium = earnings.filter(
              (field) => field.label.trim().toUpperCase() === 'JUMAT & LIBUR',
            );
            const submittedBonus = earnings.filter(
              (field) =>
                field.label.trim().toUpperCase() ===
                'BONUS PRESENSI BULANAN',
            );
            if (
              submittedHarian.length !== 1 ||
              submittedPremium.length !== 1 ||
              submittedBonus.length !== 1 ||
              submittedHarian[0].amount !== canonicalSatpamDuty.harian ||
              submittedPremium[0].amount !== canonicalSatpamDuty.jumatLibur ||
              submittedBonus[0].amount !==
                canonicalSatpamDuty.bonusPresensiBulanan
            ) {
              throw new HttpError(
                409,
                'Nilai Harian, Jumat & Libur, atau Bonus Presensi Satpam tidak sama dengan rekonsiliasi terbaru. Muat ulang draf.',
              );
            }
          }
          const isLoyalis = !blueEmployeeSnapshot.exists && loyalisEmployeeSnapshot.exists;
          const finalPph21 = effectiveCommand.finalPph21 === undefined
            ? before?.finalPph21 : readFinalPph21Inputs(effectiveCommand.finalPph21, command.period);
          if (effectiveCommand.finalPph21 !== undefined &&
              (!isLoyalis || !isLoyalisFinalPph21Period(loyalisEmployeeSnapshot.data(), command.period) ||
                (effectiveCommand.finalPph21 !== null && !finalPph21))) {
            throw new HttpError(400, 'Data PPh 21 masa pajak terakhir tidak valid untuk slip ini.');
          }
          const autoLoyalisTax = isLoyalis
            ? resolveAutomaticLoyalisTaxState({
              employee: loyalisEmployeeSnapshot.data(), period: command.period, bpjs: contribution, finalPph21,
            }, earnings, deductions)
            : null;
          const isTerTax =
            effectiveCommand.taxMethod === 'ter' ||
            before?.taxMethod === 'ter' ||
            hasTerTax(before?.taxes);

          let taxState: NonNullable<ReturnType<typeof resolveAutomaticLoyalisTaxState>> |
            ReturnType<typeof resolveTerSlipTaxState> |
            { taxes: MoneyField[]; taxApplied: boolean; taxMethod?: 'legacy_5pct' };
          if (autoLoyalisTax) {
            taxState = autoLoyalisTax;
          } else if (isTerTax) {
            const employeeData = blueEmployeeSnapshot.exists
              ? blueEmployeeSnapshot.data()!
              : loyalisEmployeeSnapshot.data()!;
            const ptkpStatus =
              (isPtkpStatus(effectiveCommand.ptkpStatus) ? effectiveCommand.ptkpStatus : undefined) ||
              (isPtkpStatus(before?.ptkpStatus) ? before.ptkpStatus : undefined) ||
              resolveEmployeePtkpStatus(employeeData, command.period);
            taxState = resolveTerSlipTaxState(earnings, ptkpStatus);
          } else {
            const previousTaxApplied = resolveTaxSelection(before);
            const taxApplied = effectiveCommand.taxApplied ?? previousTaxApplied;
            const taxes = resolveSlipTaxes(earnings, deductions, taxApplied);
            if (taxApplied && !previousTaxApplied && taxes.length === 0) {
              throw new HttpError(
                409,
                describeTaxIneligibility(calculateTaxBase(earnings, deductions)) ||
                  'Slip ini tidak memenuhi syarat pajak penghasilan.',
              );
            }
            taxState = { taxes, taxApplied, ...(taxApplied ? { taxMethod: 'legacy_5pct' } : {}) };
          }
          const totals = calculatePayrollTotals(earnings, deductions, taxState.taxes);
          after = {
            employeeId: command.employeeId,
            period: command.period,
            status: 'draft',
            earnings,
            deductions,
            ...taxState,
            ...(autoLoyalisTax ? {
              bpjsContributions: {
                ...(contribution ?? emptyBpjsContributions(autoPeriod)), period: autoPeriod,
              },
            } : {}),
            ...totals,
            revision: Number(before?.revision || 0) + 1,
            generatedAt: before?.generatedAt || now,
            updatedAt: now,
            updatedBy: actor.uid,
            koperasiInstallmentPlan,
            ...(isLegacyRepair
              ? {
                  closureRepair: {
                    schemaVersion: 1,
                    source: 'legacy_2026_07_missing_draft',
                    repairedAt: now,
                    repairedBy: actor.uid,
                    koperasiDeductionAdjusted:
                      repairedKoperasiDeduction !== null,
                    repairedKoperasiDeduction,
                  },
                }
              : {}),
            // Trace of a save that went through on the Gaji Pokok warning
            // above, not silence: this is either "the matrix had nothing to
            // resolve" or "the row was removed from the slip", never Finance
            // quietly entering zero. The full message (not just a boolean) is
            // kept because those two reasons call for different follow-up.
            ...(gapokWarning
              ? { gapokWarningAtSave: gapokWarning }
              : {}),
            // Same idea for SATPAM duty/bonus figures entered by hand for an
            // employee the automated roster reconciliation never covers.
            ...(satpamDutyWarning
              ? { satpamDutyWarningAtSave: satpamDutyWarning }
              : {}),
            schemaVersion: 2,
          };
          reason = command.reason?.trim() || (isLegacyRepair
            ? 'Perbaikan draf payroll yang hilang pada penutupan Juli 2026'
            : 'Penyimpanan draf payroll');
          auditAction = isLegacyRepair
            ? 'PAYROLL_MISSING_DRAFT_REPAIRED'
            : auditAction;
          if (isLegacyRepair) {
            transaction.create(slipRef, after);
            transaction.set(periodRef, {
              legacyDraftRepairCount: admin.firestore.FieldValue.increment(1),
              legacyDraftRepairEmployeeIds:
                admin.firestore.FieldValue.arrayUnion(command.employeeId),
              legacyDraftRepairLastAt: now,
              legacyDraftRepairLastBy: actor.uid,
            }, { merge: true });
          } else {
            transaction.set(slipRef, after);
          }
          // A manual save re-derives from current data, so any profile drift
          // recorded against this slip has now been dealt with.
          transaction.delete(
            adminDb.collection(DRIFT_NOTICES_COLLECTION).doc(slipId),
          );
          break;
        }

        case 'verify_and_lock':
          // Handled before entering the single-project transaction because
          // Koperasi progression is a resumable cross-project saga.
          throw new HttpError(500, 'Jalur Verifikasi & Kunci tidak valid.');

        case 'create_payment': {
          if (!canOperatePayments(actor.role)) {
            throw new HttpError(403, 'Hanya Badan Keuangan yang dapat membuat pembayaran.');
          }
          if (!before || before.status !== 'locked') {
            throw new HttpError(409, 'Pembayaran hanya dapat dibuat dari slip terkunci.');
          }
          const paymentBatchId = command.paymentBatchId?.trim() || '';
          if (!/^[A-Za-z0-9_-]{8,128}$/.test(paymentBatchId)) {
            throw new HttpError(400, 'paymentBatchId tidak valid.');
          }
          const paymentRef = adminDb.collection('PayrollPayments').doc(slipId);
          const paymentSnapshot = await transaction.get(paymentRef);
          if (paymentSnapshot.exists) {
            throw new HttpError(409, 'Pembayaran employee-period ini sudah pernah dibuat.');
          }
          transaction.create(paymentRef, {
            employeeId: command.employeeId,
            period: command.period,
            slipId,
            paymentBatchId,
            amount: before.netSalary,
            currency: 'IDR',
            status: 'created',
            lockedSnapshotHash: before.lockedSnapshotHash || null,
            createdAt: now,
            createdBy: actor.uid,
            schemaVersion: 1,
          });
          after = {
            ...before,
            status: 'payment_created',
            paymentBatchId,
            paymentCreatedAt: now,
            paymentCreatedBy: actor.uid,
            updatedAt: now,
          };
          reason = command.reason?.trim() || 'Instruksi pembayaran dibuat';
          transaction.set(slipRef, after);
          break;
        }

        case 'mark_paid': {
          if (!canOperatePayments(actor.role)) {
            throw new HttpError(403, 'Hanya Badan Keuangan yang dapat mencatat pembayaran.');
          }
          if (!before || before.status !== 'payment_created') {
            throw new HttpError(409, 'Slip belum memiliki instruksi pembayaran.');
          }
          const bankReference = command.bankReference?.trim() || '';
          if (bankReference.length < 6 || bankReference.length > 128) {
            throw new HttpError(400, 'Referensi bank wajib diisi.');
          }
          const paymentRef = adminDb.collection('PayrollPayments').doc(slipId);
          const paymentSnapshot = await transaction.get(paymentRef);
          if (!paymentSnapshot.exists || paymentSnapshot.data()?.status !== 'created') {
            throw new HttpError(409, 'Status instruksi pembayaran tidak valid.');
          }
          transaction.update(paymentRef, {
            status: 'paid',
            bankReference,
            paidAt: now,
            paidBy: actor.uid,
          });
          after = {
            ...before,
            status: 'paid',
            bankReference,
            paidAt: now,
            paidBy: actor.uid,
            updatedAt: now,
          };
          reason = requireReason(command);
          transaction.set(slipRef, after);
          break;
        }

        // The email-sent flag is owned solely by POST /api/payroll/send-email,
        // which actually delivers the message and gates on the same locked
        // status, plus PayrollDeliveryEvents idempotency. A second, never-called
        // 'record_email_sent' action used to write the same three fields here.

        case 'request_correction': {
          if (!before || !isImmutablePayrollStatus(before.status)) {
            throw new HttpError(409, 'Koreksi terkunci hanya berlaku untuk slip final.');
          }
          reason = requireReason(command);
          const correctionRef = adminDb.collection('PayrollCorrectionRequests').doc();
          transaction.create(correctionRef, {
            slipId,
            employeeId: command.employeeId,
            period: command.period,
            lockedSnapshotHash: before.lockedSnapshotHash || null,
            reason,
            status: 'pending',
            requestedAt: now,
            requestedBy: actor.uid,
            schemaVersion: 1,
          });
          after = before;
          auditAction = 'PAYROLL_CORRECTION_REQUESTED';
          break;
        }
      }

      transaction.create(
        newFinancialAuditRef(),
        buildFinancialAuditRecord(actor, {
          action: auditAction,
          entityType: 'PayrollSlipState',
          entityId: slipId,
          reason,
          requestId: command.requestId,
          before,
          after,
        }),
      );
      transaction.create(idempotencyRef, {
        actorUid: actor.uid,
        requestId: command.requestId,
        requestHash: commandHash,
        entityType: 'PayrollSlipState',
        entityId: slipId,
        resultingStatus: after.status,
        createdAt: now,
      });

      return {
        slipId,
        status: after.status,
        idempotent: false,
        // Non-blocking: the save already went through. The caller shows these
        // as warnings, distinct from the errors that abort the write above.
        ...([gapokWarning, satpamDutyWarning].filter((warning): warning is string => Boolean(warning))
          .length > 0
          ? {
              warnings: [gapokWarning, satpamDutyWarning].filter(
                (warning): warning is string => Boolean(warning),
              ),
            }
          : {}),
        // The tax rows the server actually derived, so the dashboard's local
        // slip state matches Firestore without a re-read.
        ...(isDraftWriteAction(command.action)
          ? {
              earnings: after.earnings,
              deductions: after.deductions,
              revision: after.revision,
              taxes: after.taxes,
              taxApplied: after.taxApplied,
              totalTax: after.totalTax,
              netSalary: after.netSalary,
              taxMethod: after.taxMethod,
              ptkpStatus: after.ptkpStatus,
              terCategory: after.terCategory,
              terRate: after.terRate,
              pph21Gross: after.pph21Gross,
              pph21BpjsPending: after.pph21BpjsPending,
              pph21BpjsEstimated: after.pph21BpjsEstimated,
              finalPph21: after.finalPph21,
              bpjsContributions: after.bpjsContributions,
            }
          : {}),
        ...(isDraftWriteAction(command.action) && koperasiInstallmentPlan
          ? {
              koperasiPlan: {
                loanCount: koperasiInstallmentPlan.loans.length,
                expectedDeduction: koperasiInstallmentPlan.expectedDeduction,
                matchType: koperasiInstallmentPlan.matchType,
                repairedDeduction: repairedKoperasiDeduction,
              },
            }
          : {}),
      };
    });

    return Response.json(result, {
      status: result.idempotent ? 200 : 201,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (error) {
    return errorResponse(error);
  }
}
