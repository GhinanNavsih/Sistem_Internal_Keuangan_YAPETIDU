import { createHash } from 'node:crypto';
import { NextRequest } from 'next/server';
import { ensurePekaryaAutoLeave } from '@/lib/server/pekaryaAutoLeave';
import { assertAutoLeaveReady } from '@/lib/server/automaticLeavePosting';
import admin, { adminDb } from '@/lib/firebase-admin';
import { buildFinancialAuditRecord, newFinancialAuditRef } from '@/lib/server/audit';
import {
  errorResponse,
  HttpError,
  requireAuthenticatedProfile,
  requireRole,
} from '@/lib/server/auth';
import { pekaryaPayrollWindow } from '@/lib/payroll/pekaryaSpj';
import {
  ATTENDANCE_PAYROLL_START_PERIOD,
  attendancePublicationMatchesPolicy,
  pekaryaSingleScanPolicy,
} from '@/lib/payroll/attendance';
import {
  normalizePeriodPremiumDates,
  periodCalendarFromData,
} from '@/lib/payroll/calendar';
import { isSatpamDutyPlanRequired } from '@/lib/payroll/satpamDutyPlan';
import { matchesSatpamQuarterlyBonus, SATPAM_QUARTERLY_BONUS_START } from '@/lib/payroll/satpamQuarterlyBonus';
import { satpamQuarterlyBonusAmount, satpamQuarterlyBonusRef } from '@/lib/server/satpamQuarterlyBonus';
import { jobCategoryForPayrollPeriod } from '@/lib/payroll/blueCollarCategory';
import { validateMoneyFields } from '@/lib/payroll/domain';
import { isLoyalisFinalPph21Period, readFinalPph21Inputs } from '@/lib/payroll/payrollTax';
import {
  buildPayrollRoster,
  missingPayrollRosterEntries,
  PayrollRosterEntry,
} from '@/lib/payroll/payrollRoster';
import {
  ATTENDANCE_IMPORTS_COLLECTION,
  PEKARYA_PUBLICATIONS_COLLECTION,
  loadAttendanceEmployeeIdentities,
  pekaryaPublicationId,
} from '@/lib/server/attendanceStore';
import { syncSatpamDutyReconciliation } from '@/lib/server/satpamDutyPlan';
import { bonusTriwulanCloseBlocker } from '@/lib/server/bonusTriwulan';
import {
  hashKoperasiInstallmentPlan,
  KoperasiInstallmentPlan,
  koperasiLoanDeduction,
  savingsDeductionsMatch,
  validateKoperasiPayrollPlan,
  KoperasiBridgeError,
} from '@/lib/server/koperasiPayrollBridge';
import {
  isPeriodClosed,
  isPeriodMaterialized,
  livePeriodWindow,
} from '@/lib/server/payrollPeriod';

export const dynamic = 'force-dynamic';
// A close validates every Koperasi plan and syncs automatic leave, each of
// which can take minutes on a full roster.
export const maxDuration = 300;

type AttendanceStatus = 'open' | 'closed';
const LEGACY_ROSTER_REPAIR_PERIOD = '2026-07';

function hasPayrollRosterSeal(data: FirebaseFirestore.DocumentData | undefined): boolean {
  return data?.payrollRosterSeal?.schemaVersion === 1;
}

function payrollRosterHash(entries: readonly PayrollRosterEntry[]): string {
  return createHash('sha256')
    .update(JSON.stringify(entries.map((entry) => ({
      employeeId: entry.employeeId,
      employeeCollection: entry.employeeCollection,
    }))))
    .digest('hex');
}

export async function GET(request: NextRequest) {
  try {
    await requireAuthenticatedProfile(request);
    const snapshot = await adminDb.collection('PayrollPeriods').get();
    const byPeriod = new Map(
      snapshot.docs
        .filter((document) => /^\d{4}-\d{2}$/.test(document.id))
        .map((document) => [document.id, document.data()]),
    );

    // Periods accept input by default, so the answer is no longer "which
    // documents say open" -- an untouched month has no document at all. The
    // reportable set is the live window around today plus any existing period
    // that has not been permanently closed.
    const candidates = new Set<string>(byPeriod.keys());
    for (const period of livePeriodWindow()) candidates.add(period);

    const openPeriods = Array.from(candidates)
      .filter((period) => !isPeriodClosed(byPeriod.get(period)))
      .map((period) => {
        const window = pekaryaPayrollWindow(period);
        const calendar = periodCalendarFromData(period, byPeriod.get(period));
        return {
          period,
          startDate: window.startsOn,
          endDate: window.endsOn,
          calendarRevision: calendar.revision,
          premiumDates: calendar.premiumDates,
          materialized: isPeriodMaterialized(byPeriod.get(period)),
        };
      })
      .sort((left, right) => left.startDate.localeCompare(right.startDate));
    return Response.json(
      { openPeriods },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (error) {
    return errorResponse(error);
  }
}

/**
 * Progress the close reports as it goes. `plan` says how many steps this
 * request will take; `step` marks the previous one finished and names the one
 * starting. Percent done is finished steps over planned steps, so the bar only
 * moves when the server has actually completed something.
 */
interface PeriodProgress {
  plan(total: number): void;
  step(label: string): void;
  /** Items the running step has finished out of `of`, for a long step. */
  detail(done: number, of: number): void;
}

const NO_PROGRESS: PeriodProgress = { plan() {}, step() {}, detail() {} };

/** Koperasi plan checks run at once; each is one call to the Koperasi app. */
const KOPERASI_VALIDATION_CONCURRENCY = 10;

export async function POST(request: NextRequest) {
  // A client that wants progress asks for one JSON event per line; everyone
  // else keeps the plain JSON answer.
  if (request.headers.get('x-progress-stream') !== '1') {
    return handlePeriodPost(request, NO_PROGRESS);
  }

  const encoder = new TextEncoder();
  // Once the person's browser goes away the close still runs to the end, so a
  // period is never left half checked; only the reporting stops.
  let listening = true;
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: Record<string, unknown>) => {
        if (!listening) return;
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
        } catch {
          listening = false;
        }
      };
      let total = 0;
      let started = 0;
      let currentLabel = '';
      const progress: PeriodProgress = {
        plan(count) {
          total = count;
        },
        step(label) {
          currentLabel = label;
          send({ type: 'progress', completed: started, total, label });
          started += 1;
        },
        detail(done, of) {
          send({
            type: 'progress',
            completed: Math.max(0, started - 1),
            total,
            label: currentLabel,
            stepCompleted: done,
            stepTotal: of,
          });
        },
      };
      try {
        const response = await handlePeriodPost(request, progress);
        const payload = await response.json().catch(() => ({}));
        if (response.ok) {
          send({ type: 'done', status: response.status, result: payload });
        } else {
          send({
            type: 'error',
            status: response.status,
            message: payload?.error || `Permintaan gagal (${response.status}).`,
            details: payload?.details,
          });
        }
      } catch (error) {
        send({
          type: 'error',
          status: 500,
          message: error instanceof Error ? error.message : 'Terjadi kesalahan internal.',
        });
      } finally {
        if (listening) {
          try {
            controller.close();
          } catch {
            // Already cancelled by the client.
          }
        }
      }
    },
    cancel() {
      listening = false;
    },
  });
  return new Response(stream, {
    headers: {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Cache-Control': 'no-store, no-transform',
      'X-Accel-Buffering': 'no',
    },
  });
}

async function handlePeriodPost(
  request: NextRequest,
  progress: PeriodProgress,
): Promise<Response> {
  try {
    const actor = await requireAuthenticatedProfile(request);
    requireRole(actor, ['super_admin', 'finance_verifier']);
    const body = await request.json();
    const period = typeof body.period === 'string' ? body.period : '';
    const attendanceStatus = body.attendanceStatus as AttendanceStatus;
    const holidays = Array.isArray(body.holidays)
      ? body.holidays.filter(
          (holiday: unknown): holiday is string =>
            typeof holiday === 'string' &&
            /^\d{4}-\d{2}-\d{2}$/.test(holiday),
        )
      : [];
    const reason =
      typeof body.reason === 'string' && body.reason.trim().length > 0
        ? body.reason.trim()
        : (attendanceStatus === 'open'
            ? `Membuka periode ${period} dengan ${holidays.length} tanggal merah`
            : `Menutup periode ${period}`);

    if (!/^\d{4}-\d{2}$/.test(period)) {
      throw new HttpError(400, 'Periode wajib menggunakan format YYYY-MM.');
    }
    if (!['open', 'closed'].includes(attendanceStatus)) {
      throw new HttpError(400, 'Status periode tidak valid.');
    }

    // Closing is forward-only. A repeated request is a read-only success so it
    // cannot move timestamps, alter the frozen calendar, or emit a second audit.
    const currentPeriodSnapshot = await adminDb
      .collection('PayrollPeriods')
      .doc(period)
      .get();
    let autoCloseStates: FirebaseFirestore.DocumentSnapshot[] = [];
    let closePublications: Array<{ category: string; ref: FirebaseFirestore.DocumentReference }> = [];
    if (
      attendanceStatus === 'closed' &&
      isPeriodClosed(currentPeriodSnapshot.data()) &&
      (
        hasPayrollRosterSeal(currentPeriodSnapshot.data()) ||
        period !== LEGACY_ROSTER_REPAIR_PERIOD
      )
    ) {
      return Response.json(
        { ...currentPeriodSnapshot.data(), idempotent: true },
        { headers: { 'Cache-Control': 'no-store' } },
      );
    }

    const closesWithAttendanceChecks =
      attendanceStatus === 'closed' && period >= ATTENDANCE_PAYROLL_START_PERIOD;
    progress.plan(attendanceStatus === 'closed' ? (closesWithAttendanceChecks ? 6 : 3) : 1);
    if (attendanceStatus === 'closed') progress.step('Memeriksa iuran dan pinjaman Koperasi');

    const validatedKoperasiPlans = new Map<string, string>();
    if (attendanceStatus === 'closed') {
      const drafts = await adminDb.collection('PayrollSlipStates').where('period', '==', period.replace('-', '_')).get();
      const plannedDrafts = drafts.docs.filter((doc) => {
        const data = doc.data();
        return data.status === 'draft' && data.koperasiInstallmentPlan &&
          (data.koperasiInstallmentPlan.schemaVersion === 2 || period >= '2026-11');
      });
      const invalidPlans: Array<{ employeeId: string; name: string; message: string }> = [];
      let bridgeUnavailable = false;
      let halted = false;
      let nextIndex = 0;
      let checked = 0;
      progress.detail(0, plannedDrafts.length);
      // A pool rather than fixed batches, so one slow Koperasi answer does not
      // hold up the nine calls beside it.
      const validateDraft = async (doc: FirebaseFirestore.QueryDocumentSnapshot) => {
        const data = doc.data();
        const plan = data.koperasiInstallmentPlan as KoperasiInstallmentPlan;
        const employeeId = String(data.employeeId || doc.id.slice(period.length + 1));
        const [blue, loyalis] = await adminDb.getAll(adminDb.doc(`Employees_BlueCollar/${employeeId}`), adminDb.doc(`Employees_Loyalis/${employeeId}`));
        const employee = blue.exists ? blue.data()! : loyalis.data();
        if (!employee) {
          invalidPlans.push({ employeeId, name: employeeId, message: 'Pegawai payroll tidak ditemukan.' });
          return;
        }
        const name = employee.name || employee.personal_info?.name || '';
        try { await validateKoperasiPayrollPlan({ operationId: `validate_${createHash('sha256').update(doc.id).digest('hex').slice(0, 40)}`, slipId: doc.id,
          payrollPeriod: period, employee: { id: employeeId, name,
            koperasiAuthUid: employee.koperasiAuthUid || null, koperasiUserId: employee.koperasiUserId || null },
          expectedDeduction: plan.expectedDeduction, plan, actor: { uid: actor.uid, name: actor.displayName, role: actor.role } }); }
        catch (error) {
          if (!(error instanceof KoperasiBridgeError)) throw error;
          bridgeUnavailable ||= error.status >= 500;
          invalidPlans.push({ employeeId, name: name || employeeId, message: error.message });
          return;
        }
        validatedKoperasiPlans.set(doc.id, plan.planHash);
      };
      await Promise.all(
        Array.from(
          { length: Math.min(KOPERASI_VALIDATION_CONCURRENCY, plannedDrafts.length) },
          async () => {
            while (!bridgeUnavailable && !halted && nextIndex < plannedDrafts.length) {
              const doc = plannedDrafts[nextIndex++];
              try {
                await validateDraft(doc);
              } catch (error) {
                halted = true;
                throw error;
              }
              checked += 1;
              progress.detail(checked, plannedDrafts.length);
            }
          },
        ),
      );
      if (invalidPlans.length > 0) {
        throw new HttpError(
          bridgeUnavailable ? 503 : 409,
          bridgeUnavailable ? 'Validasi Koperasi belum selesai. Coba lagi setelah layanan tersedia.' : 'Validasi rencana Koperasi gagal untuk pegawai di bawah ini.',
          invalidPlans,
        );
      }
    }

    if (closesWithAttendanceChecks) {
      progress.step('Menyinkronkan cuti otomatis Pekarya');
      await ensurePekaryaAutoLeave(period, actor);
      autoCloseStates = await assertAutoLeaveReady(period, ['SATPAM', 'SOPIR', 'PEKARYA', 'TEKNISI', 'KEBERSIHAN', 'KEBERSIHAN_PONTI', 'PONTI']);
      progress.step('Memeriksa presensi, kalender, dan Bonus Triwulan');
      const [
        periodBeforeClose,
        attendanceImport,
        loyalisPresence,
        identityData,
        reopenedShiftSnapshot,
      ] = await Promise.all([
        adminDb.collection('PayrollPeriods').doc(period).get(),
        adminDb.collection(ATTENDANCE_IMPORTS_COLLECTION).doc(period).get(),
        adminDb.collection('LoyalisPresence').doc(period.replace('-', '_')).get(),
        loadAttendanceEmployeeIdentities(period),
        adminDb
          .collection('ShiftOccurrences')
          .where('payrollPeriod', '==', period)
          .get(),
      ]);
      if (
        !attendanceImport.exists ||
        !attendanceImport.data()?.activeRevisionId
      ) {
        throw new HttpError(
          409,
          'Import presensi terpadu harus diaktifkan sebelum periode ditutup.',
        );
      }
      // An unmaterialized period never had a calendar revision to reconcile;
      // closure pins it for the first time.
      if (
        isPeriodMaterialized(periodBeforeClose.data()) &&
        periodBeforeClose.data()?.calendarReconciliationStatus !== 'complete'
      ) {
        throw new HttpError(
          409,
          'Rekonsiliasi perubahan kalender belum selesai.',
        );
      }
      const importRevision = Number(attendanceImport.data()?.activeRevision || 0);
      if (
        !loyalisPresence.exists ||
        loyalisPresence.data()?.sourceImportStale === true ||
        loyalisPresence.data()?.sourceCalendarStale === true ||
        Number(loyalisPresence.data()?.sourceImportRevision || 0) !==
          importRevision ||
        Number(loyalisPresence.data()?.sourceCalendarRevision || 0) !==
          Number(periodBeforeClose.data()?.workCalendar?.revision || 1)
      ) {
        throw new HttpError(
          409,
          'Presensi Loyalis belum diproses dari revisi import aktif.',
        );
      }
      // Senam Pagi must be recorded and the Bonus Triwulan payout current, or
      // a change approved after the last save would never reach the slips.
      const bonusTriwulanBlocker = await bonusTriwulanCloseBlocker(period);
      if (bonusTriwulanBlocker) {
        throw new HttpError(409, bonusTriwulanBlocker);
      }
      progress.step('Memeriksa identitas pegawai dan publikasi presensi');
      const missingNipy = identityData.identities.filter(
        (identity) =>
          identity.active &&
          (identity.employeeCollection === 'Employees_BlueCollar' ||
            identity.employeeCollection === 'Employees_Loyalis') &&
          !identity.nipy,
      );
      const duplicateNipy = Array.from(identityData.byNipy.values()).filter(
        (items) => items.filter((item) => item.active).length > 1,
      );
      if (missingNipy.length > 0 || duplicateNipy.length > 0) {
        throw new HttpError(
          409,
          `Identitas NIPY belum siap: ${missingNipy.length} kosong dan ${duplicateNipy.length} duplikat.`,
        );
      }
      const categories = Array.from(
        new Set(
          identityData.identities.flatMap((identity) =>
            identity.active &&
            identity.employeeCollection === 'Employees_BlueCollar' &&
            identity.jobCategory &&
            identity.jobCategory !== 'SATPAM'
              ? [identity.jobCategory]
              : [],
          ),
        ),
      );
      const publicationSnapshots =
        categories.length > 0
          ? await adminDb.getAll(
              ...categories.map((category) =>
                adminDb
                  .collection(PEKARYA_PUBLICATIONS_COLLECTION)
                  .doc(pekaryaPublicationId(period, category)),
              ),
            )
          : [];
      closePublications = publicationSnapshots.map((snapshot, index) => ({ category: categories[index], ref: snapshot.ref }));
      const calendarRevision = periodCalendarFromData(
        period,
        periodBeforeClose.data()!,
      ).revision;
      const staleCategory = publicationSnapshots.find(
        (snapshot, index) =>
          !snapshot.exists ||
          snapshot.data()?.state !== 'published' ||
          snapshot.data()?.stale === true ||
          !attendancePublicationMatchesPolicy(snapshot.data(),
            pekaryaSingleScanPolicy(categories[index], periodBeforeClose.data(), snapshot.data())) ||
          Number(snapshot.data()?.importRevision || 0) !== importRevision ||
          Number(snapshot.data()?.calendarRevision || 0) !== calendarRevision,
      );
      if (staleCategory) {
        throw new HttpError(
          409,
          'Semua kategori Pekarya non-Satpam harus tersinkron dengan revisi presensi, kalender, dan aturan scan terbaru. Buka Presensi Pekarya lalu tekan Sinkronkan Ulang.',
        );
      }
      const calendarReopened = reopenedShiftSnapshot.docs.find((snapshot) => {
        if (
          !['pending_review', 'under_review'].includes(
            String(snapshot.data().status || ''),
          )
        ) {
          return false;
        }
        const codes = snapshot.data().anomalyCodes;
        return (
          Array.isArray(codes) &&
          codes.includes('CALENDAR_CHANGED_AFTER_APPROVAL')
        );
      });
      if (calendarReopened) {
        throw new HttpError(
          409,
          'Ada shift Satpam yang dibuka kembali karena perubahan kalender.',
        );
      }
    }

    if (attendanceStatus === 'closed') {
      progress.step('Merekonsiliasi rencana dinas Satpam');
      const satpamPeriodSnapshot = await adminDb
        .collection('PayrollPeriods')
        .doc(period)
        .get();
      // Periods are open by default, so a month with no stored document still
      // owes its duty plans and reviewed reports before it can close.
      if (
        isSatpamDutyPlanRequired(
          period,
          satpamPeriodSnapshot.data() || null,
        )
      ) {
        const teamsSnapshot = await adminDb.collection('SatpamShiftTeams').get();
        const dutyReconciliation = await syncSatpamDutyReconciliation(
          period,
          actor.uid,
        );
        if (dutyReconciliation.plans.length !== teamsSnapshot.size) {
          throw new HttpError(
            409,
            `Rencana dinas Satpam belum lengkap: ${dutyReconciliation.plans.length} dari ${teamsSnapshot.size} regu.`,
          );
        }
        if (!dutyReconciliation.periodComplete) {
          throw new HttpError(
            409,
            'Periode belum dapat ditutup sebelum seluruh shift Satpam berakhir.',
          );
        }
        if (dutyReconciliation.blockers.length > 0) {
          throw new HttpError(
            409,
            `Rekonsiliasi Satpam belum selesai: ${dutyReconciliation.blockers.join(' ')}`,
          );
        }
      }
    }

    progress.step(
      attendanceStatus === 'closed'
        ? 'Memvalidasi draf, menyegel roster, dan menyimpan audit'
        : 'Membuka periode',
    );
    const result = await adminDb.runTransaction(async (transaction) => {
      const latestAutoStates = await Promise.all(autoCloseStates.map((state) => transaction.get(state.ref)));
      if (latestAutoStates.some((state, index) => state.data()?.dirty === true ||
          Number(state.data()?.revision || 0) !== Number(autoCloseStates[index].data()?.revision || 0))) {
        throw new HttpError(409, 'Presensi atau cuti otomatis berubah sebelum penutupan. Ulangi rekonsiliasi.');
      }
      const periodRef = adminDb.collection('PayrollPeriods').doc(period);
      const calendarRef = adminDb
        .collection('PayrollHolidayCalendars')
        .doc(period.slice(0, 4));
      const periodSlipsQuery = adminDb
        .collection('PayrollSlipStates')
        .where('period', '==', period.replace('-', '_'));
      const blueEmployeesQuery = adminDb.collection('Employees_BlueCollar');
      const loyalisEmployeesQuery = adminDb.collection('Employees_Loyalis');
      const [
        snapshot,
        calendarSnapshot,
        periodSlipsSnapshot,
        blueEmployeesSnapshot,
        loyalisEmployeesSnapshot,
      ] = await Promise.all([
        transaction.get(periodRef),
        transaction.get(calendarRef),
        transaction.get(periodSlipsQuery),
        transaction.get(blueEmployeesQuery),
        transaction.get(loyalisEmployeesQuery),
      ]);
      const before = snapshot.exists ? snapshot.data()! : null;
      const latestPublications = await Promise.all(closePublications.map(({ ref }) => transaction.get(ref)));
      if (latestPublications.some((publication, index) => !attendancePublicationMatchesPolicy(publication.data(),
        pekaryaSingleScanPolicy(closePublications[index].category, before, publication.data())))) {
        throw new HttpError(409, 'Aturan scan presensi berubah sebelum penutupan. Buka Presensi Pekarya lalu tekan Sinkronkan Ulang.');
      }
      let validatedPayrollRosterSeal: Record<string, unknown> | null = null;
      // Periods are open by default, so closing a month that nobody explicitly
      // opened is normal and must materialize it rather than be rejected.
      if (before?.attendanceStatus === 'closed' && attendanceStatus === 'open') {
        throw new HttpError(
          409,
          'Periode yang sudah ditutup tidak dapat dibuka kembali; gunakan proses koreksi.',
        );
      }
      if (
        before?.attendanceStatus === 'closed' &&
        attendanceStatus === 'closed' &&
        (hasPayrollRosterSeal(before) || period !== LEGACY_ROSTER_REPAIR_PERIOD)
      ) {
        return { ...before, idempotent: true };
      }
      if (attendanceStatus === 'open' && !isPeriodClosed(before)) {
        throw new HttpError(
          409,
          'Periode sudah menerima input secara otomatis; tindakan membuka periode tidak diperlukan lagi.',
        );
      }
      if (attendanceStatus === 'closed') {
        const roster = buildPayrollRoster(
          blueEmployeesSnapshot.docs.map((document) => ({
            id: document.id,
            data: document.data(),
          })),
          loyalisEmployeesSnapshot.docs.map((document) => ({
            id: document.id,
            data: document.data(),
          })),
          period,
        );
        if (roster.duplicateEmployeeIds.length > 0) {
          throw new HttpError(
            409,
            `ID pegawai payroll dipakai di lebih dari satu koleksi: ${roster.duplicateEmployeeIds.slice(0, 10).join(', ')}.`,
          );
        }
        const slipIdPrefix = `${period.replace('-', '_')}_`;
        const slipsByEmployeeId = new Map(
          periodSlipsSnapshot.docs.map((document) => {
            const data = document.data();
            const employeeId = String(
              data.employeeId || document.id.slice(slipIdPrefix.length),
            );
            return [employeeId, data] as const;
          }),
        );
        if (!isPeriodClosed(before) && period >= SATPAM_QUARTERLY_BONUS_START && isSatpamDutyPlanRequired(period, before)) {
          const quarterly = (await transaction.get(satpamQuarterlyBonusRef(period))).data();
          if (quarterly?.ready !== true) {
            throw new HttpError(409, 'Bonus Presensi Triwulanan Satpam belum final. Periksa rekonsiliasi Satpam dan riwayat dua periode sebelumnya.');
          }
          const staleSatpamDrafts = blueEmployeesSnapshot.docs.filter((employee) => {
            const slip = slipsByEmployeeId.get(employee.id);
            return slip && jobCategoryForPayrollPeriod(employee.data(), period) === 'SATPAM' &&
              !matchesSatpamQuarterlyBonus(slip.earnings, satpamQuarterlyBonusAmount(quarterly, employee.id));
          });
          if (staleSatpamDrafts.length) {
            throw new HttpError(409, 'Draf Satpam belum memuat Bonus Presensi Triwulanan terbaru.', staleSatpamDrafts.map((employee) => ({
              employeeId: employee.id,
              name: String(employee.data().name || employee.id),
              message: 'Muat ulang draf dari hasil Rekap Uraian terbaru.',
            })));
          }
        }
        const missingEntries = missingPayrollRosterEntries(
          roster.entries,
          new Set(slipsByEmployeeId.keys()),
        );
        if (missingEntries.length > 0) {
          throw new HttpError(
            409,
            `${missingEntries.length} pegawai payroll belum memiliki draf tersimpan. Coba tutup periode lagi untuk menyiapkan draf yang kurang.`,
            missingEntries.map(({ employeeId, name }) => ({ employeeId, name: name || employeeId, message: 'Draf slip belum tersimpan.' })),
          );
        }

        const invalidStatuses = roster.entries.filter((entry) => {
          const status = slipsByEmployeeId.get(entry.employeeId)?.status;
          if (before?.attendanceStatus === 'closed') {
            return !['draft', 'locked', 'payment_created', 'paid', 'confirmed'].includes(status);
          }
          return status !== 'draft';
        });
        if (invalidStatuses.length > 0) {
          throw new HttpError(
            409,
            `${invalidStatuses.length} slip memiliki status yang tidak sesuai untuk penyegelan roster payroll.`,
            invalidStatuses.map(({ employeeId, name }) => ({ employeeId, name: name || employeeId, message: 'Status slip tidak sesuai untuk penutupan periode.' })),
          );
        }

        const loyalisById = new Map(loyalisEmployeesSnapshot.docs.map((document) => [document.id, document.data()]));
        const missingFinalPph21 = roster.entries.filter(({ employeeId, employeeCollection }) => {
          const slip = slipsByEmployeeId.get(employeeId);
          return employeeCollection === 'Employees_Loyalis' && slip?.status === 'draft' &&
            isLoyalisFinalPph21Period(loyalisById.get(employeeId), period) && !readFinalPph21Inputs(slip.finalPph21, period);
        });
        if (missingFinalPph21.length > 0) {
          throw new HttpError(409, `${missingFinalPph21.length} slip Loyalis memerlukan rekonsiliasi PPh 21 masa pajak terakhir sebelum periode ditutup.`,
            missingFinalPph21.map(({ employeeId, name }) => ({
              employeeId, name: name || employeeId, message: 'Lengkapi rekonsiliasi pada bagian Pajak di slip.',
            })));
        }
        const enrollments = await transaction.get(adminDb.collection('KoperasiEnrollments').where('firstPayrollPeriod', '==', period));
        if (enrollments.docs.some(doc => doc.data().state !== 'completed')) throw new HttpError(409, 'Selesaikan pendaftaran Koperasi yang masih berlangsung sebelum menutup periode.');
        const invalidDrafts = periodSlipsSnapshot.docs.filter((document) => {
          const data = document.data();
          if (data.status !== 'draft') return false;
          const plan = data.koperasiInstallmentPlan as
            | KoperasiInstallmentPlan
            | undefined;
          try {
            const expectedDeduction = koperasiLoanDeduction(
              validateMoneyFields(data.deductions, 'deductions'),
            );
            const planTotal = Array.isArray(plan?.loans)
              ? plan.loans.reduce(
                  (total, loan) => total + Number(loan.installmentAmount || 0),
                  0,
                )
              : -1;
            const draftEmployeeId = String(data.employeeId || document.id.slice(slipIdPrefix.length));
            const employee = [...blueEmployeesSnapshot.docs, ...loyalisEmployeesSnapshot.docs].find(doc => doc.id === draftEmployeeId)?.data();
            return !plan ||
              Boolean(plan.savings && (employee?.koperasiUserId !== plan.savings.memberId || employee?.koperasiAuthUid !== plan.savings.uid)) ||
              (plan.schemaVersion === 2 && validatedKoperasiPlans.get(document.id) !== plan.planHash) ||
              ![1, 2].includes(plan.schemaVersion) ||
              !savingsDeductionsMatch(plan, validateMoneyFields(data.deductions, 'deductions')) ||
              plan.payrollPeriod !== period ||
              typeof plan.planHash !== 'string' ||
              plan.expectedDeduction !== expectedDeduction ||
              planTotal !== expectedDeduction ||
              hashKoperasiInstallmentPlan(plan) !== plan.planHash;
          } catch {
            return true;
          }
        });
        if (invalidDrafts.length > 0) {
          const namesById = new Map(roster.entries.map(({ employeeId, name }) => [employeeId, name]));
          throw new HttpError(
            409,
            `${invalidDrafts.length} draf belum memiliki rencana cicilan Koperasi yang valid. Simpan ulang draf yang tercantum sebelum menutup periode.`,
            invalidDrafts.map((document) => {
              const employeeId = String(document.data().employeeId || document.id.slice(slipIdPrefix.length));
              return { employeeId, name: namesById.get(employeeId) || employeeId, message: 'Rencana cicilan Koperasi belum valid.' };
            }),
          );
        }

        const now = admin.firestore.FieldValue.serverTimestamp();
        const payrollRosterSeal = {
          schemaVersion: 1,
          employeeIds: roster.entries.map((entry) => entry.employeeId),
          rosterHash: payrollRosterHash(roster.entries),
          totalEmployeeCount: roster.entries.length,
          pekaryaCount: roster.entries.filter(
            (entry) => entry.employeeCollection === 'Employees_BlueCollar',
          ).length,
          loyalisCount: roster.entries.filter(
            (entry) => entry.employeeCollection === 'Employees_Loyalis',
          ).length,
          sealedAt: now,
          sealedBy: actor.uid,
        };
        validatedPayrollRosterSeal = payrollRosterSeal;

        // July 2026 was already closed before roster completeness became a
        // closure invariant. Once its missing drafts have been repaired, seal
        // only the roster metadata; never move its original closure timestamp
        // or rewrite its frozen calendar.
        if (before?.attendanceStatus === 'closed') {
          const after = {
            ...before,
            payrollRosterSeal,
            koperasiPlannedDraftCount: periodSlipsSnapshot.docs.filter(
              (document) => document.data().status === 'draft',
            ).length,
            rosterSealRepairedAt: now,
            rosterSealRepairedBy: actor.uid,
            updatedAt: now,
            updatedBy: actor.uid,
          };
          transaction.set(periodRef, {
            payrollRosterSeal,
            koperasiPlannedDraftCount: after.koperasiPlannedDraftCount,
            rosterSealRepairedAt: now,
            rosterSealRepairedBy: actor.uid,
            updatedAt: now,
            updatedBy: actor.uid,
          }, { merge: true });
          transaction.create(
            newFinancialAuditRef(),
            buildFinancialAuditRecord(actor, {
              action: 'PAYROLL_PERIOD_ROSTER_REPAIRED',
              entityType: 'PayrollPeriod',
              entityId: period,
              reason: `Menyegel roster lengkap ${roster.entries.length} pegawai pada periode tertutup ${period}`,
              before,
              after,
            }),
          );
          return { ...after, rosterSealRepaired: true };
        }
      }

      // Sync calendar snapshot or create auto-version if calendar doesn't exist yet
      const year = period.slice(0, 4);
      const calData = calendarSnapshot.exists ? calendarSnapshot.data()! : { version: `ID-${year}-V1`, dates: [] };
      const existingDates: string[] = Array.isArray(calData.dates) ? calData.dates : [];
      const mergedDates = Array.from(new Set([...existingDates, ...holidays])).sort();
      const periodPremiumDates = normalizePeriodPremiumDates(
        period,
        [...existingDates, ...holidays],
      );

      const now = admin.firestore.FieldValue.serverTimestamp();
      transaction.set(
        calendarRef,
        {
          year,
          version: calData.version || `ID-${year}-V1`,
          dates: mergedDates,
          updatedAt: now,
          updatedBy: actor.uid,
        },
        { merge: true },
      );

      const after = {
        period,
        attendanceStatus,
        holidays: before?.holidays || periodPremiumDates,
        datePolicy: 'shift_start_date',
        timeZone: 'Asia/Jakarta',
        holidayCalendarVersion: calData.version || `ID-${year}-V1`,
        // A month that collected work without ever being explicitly opened has
        // no frozen calendar yet. Closure is the last moment it can be pinned,
        // so the closed snapshot records exactly what the period was rated on.
        ...(isPeriodMaterialized(before)
          ? {}
          : {
              satpamDutyPlanRequired:
                before?.satpamDutyPlanRequired === true ||
                period >= ATTENDANCE_PAYROLL_START_PERIOD,
              satpamDutyPlanSchemaVersion: 1,
              workCalendar: {
                revision: 1,
                annualVersion: calData.version || `ID-${year}-V1`,
                premiumDates: periodPremiumDates,
                reason,
                updatedAt: now,
                updatedBy: actor.uid,
              },
              calendarReconciliationStatus: 'complete',
            }),
        ...(attendanceStatus === 'closed'
          ? {
              sealedAt: now,
              sealedBy: actor.uid,
              dataSealVersion: 1,
              koperasiPlanVersion: 1,
              koperasiPlannedDraftCount: periodSlipsSnapshot.docs.filter(
                (document) => document.data().status === 'draft',
              ).length,
              payrollRosterSeal: validatedPayrollRosterSeal,
            }
          : {}),
        updatedAt: now,
        updatedBy: actor.uid,
        schemaVersion: 1,
      };
      transaction.set(periodRef, after, { merge: true });
      transaction.create(
        newFinancialAuditRef(),
        buildFinancialAuditRecord(actor, {
          action: attendanceStatus === 'open' ? 'PAYROLL_PERIOD_OPENED' : 'PAYROLL_PERIOD_CLOSED',
          entityType: 'PayrollPeriod',
          entityId: period,
          reason,
          before,
          after,
        }),
      );
      return after;
    });

    if (attendanceStatus === 'open') await ensurePekaryaAutoLeave(period, actor);
    return Response.json(result, {
      status:
        'idempotent' in result && result.idempotent === true ? 200 : 201,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (error) {
    return errorResponse(error);
  }
}
