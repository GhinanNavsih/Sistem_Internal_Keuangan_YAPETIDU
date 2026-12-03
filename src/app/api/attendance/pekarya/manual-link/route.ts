import { FINANCE_ROLES, canVerifyPayroll } from '@/lib/payroll/roles';
import { createHash } from 'node:crypto';
import { NextRequest } from 'next/server';
import { markAutoLeaveDirty } from '@/lib/server/automaticLeavePosting';
import { ensurePekaryaAutoLeave, permittedAutoLeaveCategories } from '@/lib/server/pekaryaAutoLeave';
import { syncPekaryaAttendance } from '@/lib/server/pekaryaAttendanceSync';
import admin, { adminDb } from '@/lib/firebase-admin';
import { employeeInPayrollPeriod } from '@/lib/employeeConversion';
import {
  BONUS_TRIWULAN_COLLECTION,
  BONUS_TRIWULAN_START_PERIOD,
  SENAM_PAGI_COLLECTION,
} from '@/lib/payroll/bonusTriwulan';
import {
  ATTENDANCE_PAYROLL_START_PERIOD,
  classifyAttendanceDepartment,
  isDepartmentAllowedForPekaryaCategories,
  resolveEmployeeAttendanceNipy,
} from '@/lib/payroll/attendance';
import { jobCategoryForPayrollPeriod } from '@/lib/payroll/blueCollarCategory';
import { assertRequestId } from '@/lib/payroll/domain';
import { buildMovedLoyalisPresenceEntry } from '@/lib/payroll/loyalisImportRows';
import {
  type AttendanceIdentityIndex,
  attendanceJoinNipy,
  ATTENDANCE_MANUAL_LINKS_COLLECTION,
  attendanceManualLinkId,
  PEKARYA_PUBLICATIONS_COLLECTION,
  pekaryaPublicationId,
} from '@/lib/server/attendanceStore';
import { evaluateAndSyncBonusTriwulan } from '@/lib/server/bonusTriwulan';
import { loyalisPresenceRefs } from '@/lib/server/gantiLibur';
import {
  buildActiveLoyalisRows,
  loadLoyalisEmployeeOverlayInputs,
} from '@/lib/server/loyalisPresence';
import { loadDepartmentUnmatchedContext } from '@/lib/server/pekaryaAttendance';
import { buildFinancialAuditRecord, newFinancialAuditRef } from '@/lib/server/audit';
import {
  errorResponse,
  HttpError,
  requireAuthenticatedProfile,
  requireRole,
  requireSatkerHeadPage,
} from '@/lib/server/auth';
import { assertPeriodAcceptsInput } from '@/lib/server/payrollPeriod';
import { propagateUraianToDraftSlips } from '@/lib/server/uraianSlipPropagation';

export const dynamic = 'force-dynamic';

function assertPeriod(period: string) {
  if (
    !/^\d{4}-\d{2}$/.test(period) ||
    period < ATTENDANCE_PAYROLL_START_PERIOD
  ) {
    throw new HttpError(400, 'Presensi Pekarya berlaku mulai periode 2026-08.');
  }
}

/**
 * Resolves the blue-collar employee a link may point at, enforcing that the
 * actor is allowed to act on that employee's category. A null category list
 * means the actor is unrestricted.
 */
async function resolveLinkTarget(
  period: string,
  employeeId: string,
  permittedCategories: readonly string[] | null,
) {
  if (!employeeId) {
    throw new HttpError(400, 'employeeId wajib diisi.');
  }
  const snapshot = await adminDb
    .collection('Employees_BlueCollar')
    .doc(employeeId)
    .get();
  const employee = snapshot.data();
  if (
    !snapshot.exists ||
    employee?.employment?.status !== 'active' ||
    employee?.flags?.isActive === false ||
    employee?.flags?.isPayrollEligible === false
  ) {
    throw new HttpError(409, 'Pegawai blue collar aktif tidak ditemukan.');
  }
  const category = String(employee?.employment?.jobCategory || '')
    .trim()
    .toUpperCase();
  if (!category) {
    throw new HttpError(409, 'Kategori pegawai belum diisi pada data master.');
  }
  if (permittedCategories && !permittedCategories.includes(category)) {
    throw new HttpError(403, 'Kategori pegawai ini tidak diizinkan untuk Anda.');
  }
  // A real NIPY is preferred, but its absence no longer blocks the link: the
  // row joins on a synthetic per-employee token instead (attendanceJoinNipy),
  // so the reviewer isn't stuck waiting on a separate NIPY-assignment process
  // just to see attendance they can already identify by name. Publishing that
  // employee's pay still requires a real NIPY — see publishBlocked in
  // buildPekaryaAttendanceView, which this link does not bypass.
  const nipy = resolveEmployeeAttendanceNipy(employee || {});
  return {
    category,
    payrollCategory: jobCategoryForPayrollPeriod(employee || {}, period)
      .trim()
      .toUpperCase(),
    nipy,
    joinNipy: attendanceJoinNipy({ employeeId, nipy }),
    name: String(employee?.name || ''),
  };
}

/**
 * Resolves the Loyalis employee a moved row should attach to. When `employeeId`
 * is omitted (`allowAutoMatch`), a unique NIPY match on `sourceNipy` connects
 * the employee automatically; an explicit `employeeId: ''` moves unlinked so
 * the user can match it later on Presensi Loyalis.
 */
async function resolveLoyalisMoveTarget(
  period: string,
  employeeId: string,
  sourceNipy: string,
  allowAutoMatch: boolean,
  identities: AttendanceIdentityIndex,
): Promise<{ employeeId: string; name: string; nipy: string } | null> {
  if (employeeId) {
    const snapshot = await adminDb
      .collection('Employees_Loyalis')
      .doc(employeeId)
      .get();
    const employee = snapshot.data();
    if (
      !snapshot.exists ||
      employee?.personal_info?.status !== 'AKTIF' ||
      !employeeInPayrollPeriod('Employees_Loyalis', employee, period)
    ) {
      throw new HttpError(
        409,
        'Pegawai Loyalis aktif untuk periode ini tidak ditemukan.',
      );
    }
    return {
      employeeId,
      name: String(employee?.personal_info?.name || ''),
      nipy: resolveEmployeeAttendanceNipy(employee || {}),
    };
  }
  if (!allowAutoMatch || !sourceNipy) return null;
  const matches = (identities.byNipy.get(sourceNipy) || []).filter(
    (identity) =>
      identity.employeeCollection === 'Employees_Loyalis' &&
      identity.active &&
      identity.eligibleInPeriod !== false,
  );
  if (matches.length !== 1) return null;
  return {
    employeeId: matches[0].employeeId,
    name: matches[0].name,
    nipy: matches[0].nipy,
  };
}

/**
 * Best-effort reconciliation + draft slip propagation for one Loyalis employee
 * after a server-side `LoyalisPresence` entry update.
 */
async function syncMovedLoyalisEmployee(
  period: string,
  employeeId: string,
  requestId: string,
  actor: Awaited<ReturnType<typeof requireAuthenticatedProfile>>,
  options: { stratum1Changed?: boolean } = {},
): Promise<{ status: 'synced' | 'failed'; reason?: string }> {
  try {
    await propagateUraianToDraftSlips(
      {
        scope: 'loyalis',
        periodKey: period.replace('-', '_'),
        periodToken: period,
        jobCategory: '',
        requestId: `loyalis-move-sync-${requestId}`,
      },
      actor,
      { employeeIds: [employeeId] },
    );
    if (period >= BONUS_TRIWULAN_START_PERIOD && options.stratum1Changed) {
      try {
        const [senamSnap, bonusSnap] = await adminDb.getAll(
          adminDb.collection(SENAM_PAGI_COLLECTION).doc(period),
          adminDb.collection(BONUS_TRIWULAN_COLLECTION).doc(period),
        );
        if (senamSnap.exists || bonusSnap.exists) {
          await evaluateAndSyncBonusTriwulan(
            actor,
            period,
            `loyalis-move-bonus-${requestId}`,
          );
        }
      } catch {
        // Senam Pagi may not be recorded yet; Bonus Triwulan stays explicit.
      }
    }
    return { status: 'synced' };
  } catch (error) {
    return {
      status: 'failed',
      reason:
        error instanceof Error
          ? error.message
          : 'Sinkronisasi presensi Loyalis gagal.',
    };
  }
}

/**
 * A link moves one employee's attendance, so only that employee's cuti otomatis
 * is rechecked, as the scan-correction route does. Rechecking the whole month
 * made every link wait on every employee. Without a known employee the whole
 * month is rechecked, as before.
 */
async function reconcileLinkedEmployee(
  period: string,
  actor: Awaited<ReturnType<typeof requireAuthenticatedProfile>>,
  employeeId: string | null,
  categories: readonly string[],
) {
  const permitted = permittedAutoLeaveCategories(actor);
  if (!employeeId) {
    await ensurePekaryaAutoLeave(period, actor, permitted);
    return;
  }
  const scoped = [...new Set(categories.map((item) => item.trim().toUpperCase()))].filter(
    (item) => permitted.includes(item),
  );
  // An employee outside the automatic-leave categories has nothing to recheck.
  if (scoped.length > 0) {
    await ensurePekaryaAutoLeave(period, actor, scoped, [employeeId]);
  }
}

export async function POST(request: NextRequest) {
  try {
    const actor = await requireAuthenticatedProfile(request);
    requireSatkerHeadPage(actor, 'presensi_pekarya');
    const body = (await request.json()) as Record<string, unknown>;
    const period = String(body.period || '');
    const sourceKey = String(body.sourceKey || '').trim();
    const allowAutoLoyalisMatch =
      body.employeeId === undefined || body.employeeId === null;
    const employeeId = String(body.employeeId || '').trim();
    const requestId = String(body.requestId || '');
    const rawTargetSystem =
      body.targetSystem === undefined || body.targetSystem === null
        ? 'pekarya'
        : String(body.targetSystem).trim().toLowerCase();
    if (rawTargetSystem !== 'pekarya' && rawTargetSystem !== 'loyalis') {
      throw new HttpError(400, 'targetSystem tidak valid.');
    }
    const targetSystem = rawTargetSystem;

    requireRole(
      actor,
      targetSystem === 'loyalis'
        ? [...FINANCE_ROLES, 'satker_head', 'loyalis_admin']
        : [...FINANCE_ROLES, 'satker_head'],
    );
    try {
      assertRequestId(requestId);
    } catch (error) {
      throw new HttpError(
        400,
        error instanceof Error ? error.message : 'requestId tidak valid.',
      );
    }
    assertPeriod(period);
    if (!sourceKey) {
      throw new HttpError(400, 'sourceKey wajib diisi.');
    }

    const linkRef = adminDb
      .collection(ATTENDANCE_MANUAL_LINKS_COLLECTION)
      .doc(attendanceManualLinkId(period, sourceKey));
    const idempotencyRef = adminDb
      .collection('FinancialIdempotencyKeys')
      .doc(`${actor.uid}__${requestId}`);
    const requestHash = createHash('sha256')
      .update(
        JSON.stringify(
          targetSystem === 'loyalis'
            ? { period, sourceKey, employeeId, targetSystem }
            : { period, sourceKey, employeeId },
        ),
      )
      .digest('hex');

    // Check idempotency before rejecting missing unmatched rows, since a prior
    // completed request already moved `sourceKey` out of the unmatched queue.
    const preflightIdempotency = await idempotencyRef.get();
    if (preflightIdempotency.exists) {
      if (preflightIdempotency.data()?.requestHash !== requestHash) {
        throw new HttpError(
          409,
          'requestId sudah digunakan untuk penghubungan lain.',
        );
      }
      return Response.json(
        {
          linked: true,
          idempotent: true,
          ...(targetSystem === 'loyalis' ? { movedToLoyalis: true } : {}),
          employeeId: String(preflightIdempotency.data()?.employeeId || employeeId),
          sourceKey,
        },
        { status: 201 },
      );
    }

    // The row must genuinely be unresolved in the active import — otherwise a
    // link would silently move somebody else's already-matched attendance.
    const { unmatched, rawRows, identities, manualLinks } =
      await loadDepartmentUnmatchedContext(period, {
        allowMissingActiveImport: true,
      });
    const sourceRow = unmatched.find((row) => row.sourceKey === sourceKey);
    if (!sourceRow) {
      throw new HttpError(
        409,
        'Baris presensi ini sudah tidak menunggu penghubungan. Muat ulang halaman.',
      );
    }

    if (targetSystem === 'loyalis') {
      if (
        sourceRow.unrouted ||
        classifyAttendanceDepartment(sourceRow.department) !== 'pekarya'
      ) {
        throw new HttpError(
          409,
          'Baris tanpa departemen sudah masuk ke Presensi Loyalis.',
        );
      }
      if (
        actor.role === 'satker_head' &&
        !isDepartmentAllowedForPekaryaCategories(
          sourceRow.department,
          actor.permittedCategories,
        )
      ) {
        throw new HttpError(
          403,
          'Departemen baris presensi ini tidak diizinkan untuk Anda.',
        );
      }

      const presenceRefs = loyalisPresenceRefs(period);
      const [resolvedTarget, prePresenceSnapshots] = await Promise.all([
        resolveLoyalisMoveTarget(
          period,
          employeeId,
          sourceRow.sourceNipy,
          allowAutoLoyalisMatch,
          identities,
        ),
        Promise.all(presenceRefs.map((reference) => reference.get())),
      ]);
      const preExistingPresence = prePresenceSnapshots
        .find((snapshot) => snapshot.exists)
        ?.data();
      const preHasEntries = Boolean(
        preExistingPresence?.entries &&
          typeof preExistingPresence.entries === 'object' &&
          Object.keys(preExistingPresence.entries).length > 0,
      );

      let freshImportRow: Awaited<ReturnType<typeof buildActiveLoyalisRows>>[number] | null = null;
      let overlayInputs: Awaited<ReturnType<typeof loadLoyalisEmployeeOverlayInputs>> | null = null;
      if (resolvedTarget && preHasEntries) {
        const extraLinks = new Map([
          [
            sourceKey,
            {
              system: 'loyalis' as const,
              employeeId: resolvedTarget.employeeId,
              employeeCollection: 'Employees_Loyalis',
              nipy: resolvedTarget.nipy,
              sourceNipy: sourceRow.sourceNipy,
              sourceName: sourceRow.sourceName,
            },
          ],
        ]);
        const [loyalisRows, overlay] = await Promise.all([
          buildActiveLoyalisRows(period, {
            extraManualLinks: extraLinks,
            preloaded: {
              rows: rawRows,
              identities: identities.identities,
              manualLinks,
            },
          }),
          loadLoyalisEmployeeOverlayInputs(period, resolvedTarget.employeeId),
        ]);
        freshImportRow =
          loyalisRows.find((row) => row.employeeId === resolvedTarget.employeeId) ||
          null;
        overlayInputs = overlay;
      }

      const txResult = await adminDb.runTransaction(async (transaction) => {
        const [periodSnapshot, idempotencySnapshot, ...presenceSnapshots] =
          await Promise.all([
            transaction.get(adminDb.collection('PayrollPeriods').doc(period)),
            transaction.get(idempotencyRef),
            ...presenceRefs.map((reference) => transaction.get(reference)),
          ]);
        if (idempotencySnapshot.exists) {
          if (idempotencySnapshot.data()?.requestHash !== requestHash) {
            throw new HttpError(
              409,
              'requestId sudah digunakan untuk penghubungan lain.',
            );
          }
          return {
            idempotent: true,
            loyalisPresenceUpdated: false,
            loyalisPresenceMarkedStale: false,
            stratum1Changed: false,
          };
        }
        assertPeriodAcceptsInput(periodSnapshot.data());
        const now = admin.firestore.FieldValue.serverTimestamp();

        transaction.set(linkRef, {
          period,
          sourceKey,
          sourceNipy: sourceRow.sourceNipy,
          sourceName: sourceRow.sourceName,
          department: sourceRow.department,
          system: 'loyalis',
          employeeId: resolvedTarget?.employeeId || '',
          employeeCollection: 'Employees_Loyalis',
          employeeName: resolvedTarget?.name || '',
          nipy: resolvedTarget?.nipy || '',
          hasRealNipy: Boolean(resolvedTarget?.nipy),
          jobCategory: 'LOYALIS',
          linkedBy: actor.uid,
          linkedByRole: actor.role,
          linkedAt: now,
          requestId,
          schemaVersion: 1,
        });
        transaction.create(idempotencyRef, {
          requestHash,
          entityType: 'AttendanceManualLink',
          entityId: linkRef.id,
          employeeId: resolvedTarget?.employeeId || '',
          targetSystem: 'loyalis',
          createdAt: now,
        });

        const existingPresenceSnap = presenceSnapshots.find(
          (snapshot) => snapshot.exists,
        );
        const existingPresence = existingPresenceSnap?.data();
        const hasEntries = Boolean(
          existingPresence?.entries &&
            typeof existingPresence.entries === 'object' &&
            Object.keys(existingPresence.entries).length > 0,
        );
        let loyalisPresenceUpdated = false;
        let loyalisPresenceMarkedStale = false;
        let stratum1Changed = false;

        if (existingPresenceSnap && existingPresence && hasEntries) {
          if (resolvedTarget && freshImportRow && overlayInputs) {
            const workingDays =
              Number(existingPresence.workingDays) > 0
                ? Number(existingPresence.workingDays)
                : 25;
            const expectedHours =
              Number(existingPresence.expectedHours) > 0
                ? Number(existingPresence.expectedHours)
                : 6.5;
            const mode =
              existingPresence.mode === 'absent' ? 'absent' : 'worked';
            const previousEntry =
              existingPresence.entries[resolvedTarget.employeeId];
            const updatedEntry = buildMovedLoyalisPresenceEntry({
              employee: resolvedTarget,
              freshImportRow,
              existingEntry: previousEntry,
              workingDays,
              expectedHours,
              mode,
              offDays: overlayInputs.offDays,
              approvedCorrections: overlayInputs.approvedCorrections,
              approvedPaidLeaves: overlayInputs.approvedPaidLeaves,
            });
            const wasStratum1 =
              previousEntry?.isNotFoundInExcel !== true &&
              Number(previousEntry?.stratum) === 1;
            const isNowStratum1 = Number(updatedEntry.stratum) === 1;
            stratum1Changed = wasStratum1 !== isNowStratum1;
            transaction.update(existingPresenceSnap.ref, {
              [`entries.${resolvedTarget.employeeId}`]: updatedEntry,
              lastPekaryaMoveAt: now,
              lastPekaryaMovedEmployeeIds:
                admin.firestore.FieldValue.arrayUnion(resolvedTarget.employeeId),
              updatedAt: now,
            });
            loyalisPresenceUpdated = true;
          } else {
            transaction.update(existingPresenceSnap.ref, {
              sourceImportStale: true,
              lastPekaryaMoveAt: now,
              updatedAt: now,
            });
            loyalisPresenceMarkedStale = true;
          }
        }

        transaction.create(
          newFinancialAuditRef(),
          buildFinancialAuditRecord(actor, {
            action: 'ATTENDANCE_MANUAL_LINK_CREATED',
            entityType: 'AttendanceManualLink',
            entityId: linkRef.id,
            requestId,
            reason: resolvedTarget
              ? `Memindahkan baris presensi ${sourceRow.sourceName || sourceKey} (${sourceRow.department}) ke Presensi Loyalis (${resolvedTarget.name}).`
              : `Memindahkan baris presensi ${sourceRow.sourceName || sourceKey} (${sourceRow.department}) ke Presensi Loyalis.`,
            before: null,
            after: {
              period,
              sourceKey,
              sourceNipy: sourceRow.sourceNipy,
              department: sourceRow.department,
              system: 'loyalis',
              employeeId: resolvedTarget?.employeeId || '',
              nipy: resolvedTarget?.nipy || '',
              dates: sourceRow.dates,
            },
          }),
        );

        return {
          idempotent: false,
          loyalisPresenceUpdated,
          loyalisPresenceMarkedStale,
          stratum1Changed,
        };
      });

      const loyalisSync =
        !txResult.idempotent &&
        txResult.loyalisPresenceUpdated &&
        resolvedTarget
          ? await syncMovedLoyalisEmployee(
              period,
              resolvedTarget.employeeId,
              requestId,
              actor,
              { stratum1Changed: txResult.stratum1Changed },
            )
          : null;

      return Response.json(
        {
          linked: true,
          movedToLoyalis: true,
          idempotent: txResult.idempotent,
          employeeId: resolvedTarget?.employeeId || '',
          employeeName: resolvedTarget?.name || '',
          sourceKey,
          dates: sourceRow.dates,
          loyalisPresenceUpdated: txResult.loyalisPresenceUpdated,
          loyalisPresenceMarkedStale: txResult.loyalisPresenceMarkedStale,
          loyalisSync,
        },
        { status: 201 },
      );
    }

    const permittedCategories = actor.permittedCategories.map((item) =>
      item.trim().toUpperCase(),
    );
    const target = await resolveLinkTarget(
      period,
      employeeId,
      canVerifyPayroll(actor.role) ? null : permittedCategories,
    );

    const publicationRef = adminDb
      .collection(PEKARYA_PUBLICATIONS_COLLECTION)
      .doc(pekaryaPublicationId(period, target.category));

    await adminDb.runTransaction(async (transaction) => {
      const [periodSnapshot, idempotencySnapshot, publicationSnapshot] =
        await Promise.all([
          transaction.get(adminDb.collection('PayrollPeriods').doc(period)),
          transaction.get(idempotencyRef),
          transaction.get(publicationRef),
        ]);
      if (idempotencySnapshot.exists) {
        if (idempotencySnapshot.data()?.requestHash !== requestHash) {
          throw new HttpError(
            409,
            'requestId sudah digunakan untuk penghubungan lain.',
          );
        }
        return;
      }
      assertPeriodAcceptsInput(periodSnapshot.data());
      const now = admin.firestore.FieldValue.serverTimestamp();
      markAutoLeaveDirty(transaction, period, target.category);
      transaction.set(linkRef, {
        period,
        sourceKey,
        sourceNipy: sourceRow.sourceNipy,
        sourceName: sourceRow.sourceName,
        department: sourceRow.department,
        system: 'pekarya',
        employeeId,
        employeeCollection: 'Employees_BlueCollar',
        employeeName: target.name,
        // The join value the attendance pipeline actually matches on — a real
        // NIPY when the employee has one, otherwise the synthetic token.
        nipy: target.joinNipy,
        hasRealNipy: Boolean(target.nipy),
        jobCategory: target.category,
        linkedBy: actor.uid,
        linkedByRole: actor.role,
        linkedAt: now,
        requestId,
        schemaVersion: 1,
      });
      transaction.create(idempotencyRef, {
        requestHash,
        entityType: 'AttendanceManualLink',
        entityId: linkRef.id,
        employeeId,
        createdAt: now,
      });
      // Linked days change what the employee is owed, so a rekap published
      // before the link no longer reflects the attendance behind it.
      if (publicationSnapshot.exists) {
        transaction.update(publicationRef, {
          state: 'stale',
          stale: true,
          staleReason: 'attendance_manual_link',
          staleAt: now,
        });
      }
      transaction.create(
        newFinancialAuditRef(),
        buildFinancialAuditRecord(actor, {
          action: 'ATTENDANCE_MANUAL_LINK_CREATED',
          entityType: 'AttendanceManualLink',
          entityId: linkRef.id,
          requestId,
          reason: `Menghubungkan baris presensi ${sourceRow.sourceName || sourceKey} ke ${target.name}.`,
          before: null,
          after: {
            period,
            sourceKey,
            sourceNipy: sourceRow.sourceNipy,
            department: sourceRow.department,
            employeeId,
            nipy: target.nipy,
            joinNipy: target.joinNipy,
            dates: sourceRow.dates,
          },
        }),
      );
    });

    await reconcileLinkedEmployee(period, actor, employeeId, [
      target.category,
      target.payrollCategory,
    ]);
    // The linked days are pay: they reach the rekap and draft slips now.
    const attendanceSync = await syncPekaryaAttendance(
      period,
      [target.category, target.payrollCategory].filter(Boolean),
      actor,
      'manual_link',
    );
    return Response.json(
      { linked: true, employeeId, sourceKey, dates: sourceRow.dates, attendanceSync },
      { status: 201 },
    );
  } catch (error) {
    return errorResponse(error);
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const actor = await requireAuthenticatedProfile(request);
    requireSatkerHeadPage(actor, 'presensi_pekarya');
    requireRole(actor, [...FINANCE_ROLES, 'satker_head', 'loyalis_admin']);
    const period = request.nextUrl.searchParams.get('period') || '';
    const sourceKey = request.nextUrl.searchParams.get('sourceKey') || '';
    assertPeriod(period);
    if (!sourceKey) {
      throw new HttpError(400, 'sourceKey wajib diisi.');
    }
    const linkRef = adminDb
      .collection(ATTENDANCE_MANUAL_LINKS_COLLECTION)
      .doc(attendanceManualLinkId(period, sourceKey));

    const presenceRefs = loyalisPresenceRefs(period);
    const removed = await adminDb.runTransaction(async (transaction) => {
      const [periodSnapshot, linkSnapshot, ...presenceSnapshots] =
        await Promise.all([
          transaction.get(adminDb.collection('PayrollPeriods').doc(period)),
          transaction.get(linkRef),
          ...presenceRefs.map((reference) => transaction.get(reference)),
        ]);
      if (!linkSnapshot.exists) {
        throw new HttpError(404, 'Penghubungan presensi tidak ditemukan.');
      }
      assertPeriodAcceptsInput(periodSnapshot.data());
      const before = linkSnapshot.data()!;
      const system = before.system === 'loyalis' ? 'loyalis' : 'pekarya';
      const now = admin.firestore.FieldValue.serverTimestamp();

      if (system === 'loyalis') {
        if (
          actor.role === 'satker_head' &&
          !isDepartmentAllowedForPekaryaCategories(
            before.department,
            actor.permittedCategories,
          )
        ) {
          throw new HttpError(
            403,
            'Departemen baris presensi ini tidak diizinkan untuk Anda.',
          );
        }
        transaction.delete(linkRef);
        const existingPresenceSnap = presenceSnapshots.find(
          (snapshot) => snapshot.exists,
        );
        const existingPresence = existingPresenceSnap?.data();
        const hasEntries = Boolean(
          existingPresence?.entries &&
            typeof existingPresence.entries === 'object' &&
            Object.keys(existingPresence.entries).length > 0,
        );
        if (existingPresenceSnap && hasEntries) {
          transaction.update(existingPresenceSnap.ref, {
            sourceImportStale: true,
            updatedAt: now,
          });
        }
        transaction.create(
          newFinancialAuditRef(),
          buildFinancialAuditRecord(actor, {
            action: 'ATTENDANCE_MANUAL_LINK_REMOVED',
            entityType: 'AttendanceManualLink',
            entityId: linkRef.id,
            reason: `Membatalkan pemindahan baris presensi ${before.sourceName || sourceKey} dari Presensi Loyalis.`,
            before,
            after: null,
          }),
        );
        return {
          system: 'loyalis' as const,
          employeeId: String(before.employeeId || ''),
          category: '',
        };
      }

      if (actor.role === 'loyalis_admin') {
        throw new HttpError(
          403,
          'Anda tidak memiliki kewenangan untuk tindakan ini.',
        );
      }
      const category = String(before.jobCategory || '')
        .trim()
        .toUpperCase();
      if (
        !canVerifyPayroll(actor.role) &&
        !actor.permittedCategories
          .map((item) => item.trim().toUpperCase())
          .includes(category)
      ) {
        throw new HttpError(403, 'Kategori pegawai ini tidak diizinkan untuk Anda.');
      }
      // Read before writing: a category that was never published must not gain
      // a publication document that only says it is stale.
      const publicationRef = category
        ? adminDb
            .collection(PEKARYA_PUBLICATIONS_COLLECTION)
            .doc(pekaryaPublicationId(period, category))
        : null;
      const publicationSnapshot = publicationRef
        ? await transaction.get(publicationRef)
        : null;
      transaction.delete(linkRef);
      markAutoLeaveDirty(transaction, period, category);
      if (publicationRef && publicationSnapshot?.exists) {
        transaction.update(publicationRef, {
          state: 'stale',
          stale: true,
          staleReason: 'attendance_manual_link',
          staleAt: now,
        });
      }
      transaction.create(
        newFinancialAuditRef(),
        buildFinancialAuditRecord(actor, {
          action: 'ATTENDANCE_MANUAL_LINK_REMOVED',
          entityType: 'AttendanceManualLink',
          entityId: linkRef.id,
          reason: `Membatalkan penghubungan baris presensi ${before.sourceName || sourceKey}.`,
          before,
          after: null,
        }),
      );
      return {
        system: 'pekarya' as const,
        employeeId: String(before.employeeId || ''),
        category,
      };
    });

    if (removed.system === 'loyalis') {
      return Response.json({
        removed: true,
        system: 'loyalis',
        sourceKey,
      });
    }

    // The employee's category for this month can differ from the one stored on
    // the link; with no employee on record the whole month is rechecked.
    const employeeSnapshot = removed.employeeId
      ? await adminDb.collection('Employees_BlueCollar').doc(removed.employeeId).get()
      : null;
    const affectedCategories = [
      removed.category,
      ...(employeeSnapshot?.exists
        ? [jobCategoryForPayrollPeriod(employeeSnapshot.data() || {}, period)]
        : []),
    ];
    await reconcileLinkedEmployee(
      period,
      actor,
      employeeSnapshot?.exists ? removed.employeeId : null,
      affectedCategories,
    );
    const attendanceSync = await syncPekaryaAttendance(
      period,
      affectedCategories.filter(Boolean),
      actor,
      'manual_link',
    );
    return Response.json({ removed: true, sourceKey, attendanceSync });
  } catch (error) {
    return errorResponse(error);
  }
}
