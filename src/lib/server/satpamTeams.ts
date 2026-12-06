import admin, { adminDb } from '@/lib/firebase-admin';
import { type AuthenticatedProfile, HttpError } from '@/lib/server/auth';
import { buildFinancialAuditRecord, newFinancialAuditRef } from '@/lib/server/audit';
import {
  isSatpamPlanDayStarted,
  type SatpamDutyPlanDay,
  type SatpamDutyPlanSeedDay,
  type SatpamRotationSlotAssignment,
} from '@/lib/payroll/satpamDutyPlan';
import { isImmutablePayrollStatus } from '@/lib/payroll/domain';
import { pekaryaPayrollPeriodForDate } from '@/lib/payroll/pekaryaSpj';
import { jakartaToday } from '@/lib/server/payrollPeriod';
import {
  ensureCurrentSatpamDutyPlans,
  SATPAM_DUTY_PLANS_COLLECTION,
  SATPAM_DUTY_PLAN_REVISIONS_COLLECTION,
  syncSatpamDutyReconciliation,
} from '@/lib/server/satpamDutyPlan';
import {
  duplicateSatpamGuard,
  sameEmployeeIds,
  SATPAM_TEAM_IDS,
  satpamSubstitutions,
  satpamTeamLabel,
  substituteSatpamDay,
  type SatpamTeamRoster,
} from '@/lib/satpamTeams';

export const SATPAM_TEAM_COLLECTION = 'SatpamShiftTeams';

export interface SatpamTeamSave extends SatpamTeamRoster {
  /**
   * What the editor loaded. When given, the save is refused if the team changed
   * since, and a team whose Ketua and members are already these is left alone.
   */
  expected?: { ketuaShiftId: string; memberEmployeeIds: string[] };
}

export interface SatpamPlanChange {
  teamId: string;
  period: string;
  /** The first date the new members are on the schedule; null when no day was left to change. */
  effectiveFrom: string | null;
}

/** A plan left as it was, because the month's payroll can no longer change. */
export interface SatpamPlanSkip {
  teamId: string;
  period: string;
}

function isActiveSatpam(data: FirebaseFirestore.DocumentData | undefined): boolean {
  return Boolean(
    data &&
      data.employment?.jobCategory === 'SATPAM' &&
      (data.employment?.status === 'active' || data.flags?.isActive === true),
  );
}

function storedRoster(snapshot: FirebaseFirestore.DocumentSnapshot): SatpamTeamRoster {
  const data = snapshot.data() || {};
  return {
    teamId: snapshot.id,
    ketuaShiftId: String(data.ketuaShiftId || ''),
    memberEmployeeIds: Array.isArray(data.memberEmployeeIds)
      ? data.memberEmployeeIds.filter((id: unknown): id is string => typeof id === 'string')
      : [],
  };
}

/** Teams, and the Satpam they can draw on, for the team editor. */
export async function loadSatpamTeamEditor() {
  const [teams, guards, ketuaAccounts] = await Promise.all([
    adminDb.collection(SATPAM_TEAM_COLLECTION).get(),
    adminDb.collection('Employees_BlueCollar').where('employment.jobCategory', '==', 'SATPAM').get(),
    adminDb.collection('users').where('role', '==', 'ketua_shift_satpam').get(),
  ]);
  const emailByEmployee = new Map(
    ketuaAccounts.docs
      .filter((doc) => doc.data().disabled !== true)
      .map((doc) => [String(doc.data().linkedEmployeeId || ''), String(doc.data().email || '')]),
  );
  const rosters = SATPAM_TEAM_IDS.flatMap((teamId) => {
    const snapshot = teams.docs.find((doc) => doc.id === teamId);
    return snapshot ? [storedRoster(snapshot)] : [];
  });
  const names = new Map(guards.docs.map((doc) => [doc.id, String(doc.data().name || doc.id)]));
  const active = new Set(guards.docs.filter((doc) => isActiveSatpam(doc.data())).map((doc) => doc.id));
  // Someone still on a team but no longer a Satpam is listed too, so they can be taken out.
  const listed = new Set([...active, ...rosters.flatMap((team) => [team.ketuaShiftId, ...team.memberEmployeeIds])]);
  const missing = [...listed].filter((id) => id && !names.has(id));
  if (missing.length) {
    const snapshots = await adminDb.getAll(...missing.map((id) => adminDb.collection('Employees_BlueCollar').doc(id)));
    snapshots.forEach((doc) => names.set(doc.id, String(doc.data()?.name || doc.id)));
  }
  return {
    teams: rosters.map((team) => ({ ...team, ketuaEmail: emailByEmployee.get(team.ketuaShiftId) ?? null })),
    guards: [...listed]
      .filter(Boolean)
      .map((id) => ({ id, name: names.get(id) || id, active: active.has(id) }))
      .sort((left, right) => left.name.localeCompare(right.name, 'id')),
  };
}

/**
 * Saves one or more shift teams together, so members can be exchanged between
 * teams. Each team must end with an active Ketua account and active Satpam, and
 * no guard may be on two teams once the whole save is applied.
 *
 * The duty plans of this month and later are republished in the same
 * transaction: a newcomer takes over the duties of whoever left, so the Ketua
 * has nothing to publish. Days that have started or been reported keep their
 * guards; the new members apply from the day after the latest shift any saved
 * team has already started, so nobody is put on duty twice that day.
 */
export async function saveSatpamTeams(
  actor: AuthenticatedProfile,
  inputs: SatpamTeamSave[],
  reason: string,
  now: Date = new Date(),
) {
  // A month whose plan nobody has asked for yet would be published from last
  // month's rotation, which names the old members. Publish it first.
  await ensureCurrentSatpamDutyPlans(now);
  const currentPeriod = pekaryaPayrollPeriodForDate(jakartaToday(now));

  const result = await adminDb.runTransaction(async (transaction) => {
    const teamsSnapshot = await transaction.get(adminDb.collection(SATPAM_TEAM_COLLECTION));
    const stored = new Map(teamsSnapshot.docs.map((doc) => [doc.id, storedRoster(doc)]));

    const changes = inputs.filter((input) => {
      const current = stored.get(input.teamId);
      if (!input.expected) return true;
      if (
        !current ||
        current.ketuaShiftId !== input.expected.ketuaShiftId ||
        !sameEmployeeIds(current.memberEmployeeIds, input.expected.memberEmployeeIds)
      ) {
        throw new HttpError(409, `${satpamTeamLabel(input.teamId)} sudah berubah. Muat ulang sebelum menyimpan.`);
      }
      return (
        current.ketuaShiftId !== input.ketuaShiftId ||
        !sameEmployeeIds(current.memberEmployeeIds, input.memberEmployeeIds)
      );
    });
    const updatedPlans: SatpamPlanChange[] = [];
    const skippedPlans: SatpamPlanSkip[] = [];
    if (changes.length === 0) return { teams: [], updatedPlans, skippedPlans };

    // Saving an account form without moving anyone must not rewrite a plan.
    const moved = changes.filter((input) => {
      const current = stored.get(input.teamId);
      return (
        !current ||
        current.ketuaShiftId !== input.ketuaShiftId ||
        !sameEmployeeIds(current.memberEmployeeIds, input.memberEmployeeIds)
      );
    });
    const guardIds = [...new Set(changes.flatMap((team) => [team.ketuaShiftId, ...team.memberEmployeeIds]))];
    const [employeeSnapshots, ketuaProfileSnapshots, planQueries] = await Promise.all([
      Promise.all(guardIds.map((id) => transaction.get(adminDb.collection('Employees_BlueCollar').doc(id)))),
      Promise.all(changes.map((team) => transaction.get(
        adminDb.collection('users').where('linkedEmployeeId', '==', team.ketuaShiftId).limit(2),
      ))),
      Promise.all(moved.map((team) => transaction.get(
        adminDb.collection(SATPAM_DUTY_PLANS_COLLECTION).where('teamId', '==', team.teamId),
      ))),
    ]);
    const candidates = planQueries
      .flatMap((query, index) => query.docs.map((snapshot) => ({ snapshot, team: moved[index] })))
      .filter(({ snapshot }) => {
        const plan = snapshot.data();
        return (
          String(plan.period || '') >= currentPeriod &&
          ['published', 'pending_backfill_review', 'stale'].includes(String(plan.status))
        );
      });
    const periods = [...new Set(candidates.map(({ snapshot }) => String(snapshot.data().period)))];
    const periodFacts = new Map(await Promise.all(periods.map(async (period) => {
      const [periodDoc, occurrences, slips] = await Promise.all([
        transaction.get(adminDb.collection('PayrollPeriods').doc(period)),
        transaction.get(adminDb.collection('ShiftOccurrences').where('payrollPeriod', '==', period)),
        transaction.get(adminDb.collection('PayrollSlipStates').where('period', '==', period.replace('-', '_'))),
      ]);
      return [period, {
        closed: periodDoc.data()?.attendanceStatus === 'closed',
        locked: slips.docs.some((slip) => isImmutablePayrollStatus(slip.data().status)),
        reported: new Set(occurrences.docs.map((doc) => `${doc.data().teamId}__${doc.data().dutyDate}`)),
      }] as const;
    })));

    const employees = new Map(employeeSnapshots.map((snapshot) => [snapshot.id, snapshot.data()]));
    const nameOf = (id: string) => String(employees.get(id)?.name || id);
    const invalid = guardIds.find((id) => !isActiveSatpam(employees.get(id)));
    if (invalid) {
      throw new HttpError(409, `Satpam ${nameOf(invalid)} tidak aktif atau tidak valid.`);
    }
    changes.forEach((team, index) => {
      const hasAccount = ketuaProfileSnapshots[index].docs.some(
        (snapshot) => snapshot.data().role === 'ketua_shift_satpam' && snapshot.data().disabled !== true,
      );
      if (!hasAccount) {
        throw new HttpError(409, 'Ketua Shift wajib memiliki akun aktif dengan peran ketua_shift_satpam.');
      }
    });

    // The teams as they will be, so an exchange is judged by its end result.
    const resulting = new Map(stored);
    changes.forEach((team) => resulting.set(team.teamId, team));
    const duplicate = duplicateSatpamGuard([...resulting.values()]);
    if (duplicate) {
      const savedIds = new Set(changes.map((team) => team.teamId));
      const other = duplicate.teamIds.find((teamId) => !savedIds.has(teamId)) ?? duplicate.teamIds[1];
      throw new HttpError(
        409,
        `Satpam ${nameOf(duplicate.employeeId)} masih terdaftar pada ${satpamTeamLabel(other)}. Selesaikan konfigurasi regu tersebut terlebih dahulu.`,
      );
    }

    // The latest date any of these teams has already gone on duty. The new
    // members apply after it, for all of them alike.
    const startedThrough = candidates
      .flatMap(({ snapshot }) => (snapshot.data().generatedDays || []) as SatpamDutyPlanDay[])
      .filter((day) => isSatpamPlanDayStarted(day, now))
      .reduce((latest, day) => (day.dutyDate > latest ? day.dutyDate : latest), '');

    const saved = changes.map((input) => {
      const before = teamsSnapshot.docs.find((snapshot) => snapshot.id === input.teamId)?.data() || null;
      const after = {
        ketuaShiftId: input.ketuaShiftId,
        ketuaShiftName: nameOf(input.ketuaShiftId),
        memberEmployeeIds: input.memberEmployeeIds,
        rosterSize: 10,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        updatedByUid: actor.uid,
        schemaVersion: 2,
      };
      transaction.set(adminDb.collection(SATPAM_TEAM_COLLECTION).doc(input.teamId), after, { merge: true });
      transaction.create(
        newFinancialAuditRef(),
        buildFinancialAuditRecord(actor, {
          action: 'SATPAM_TEAM_CONFIGURED',
          entityType: 'SatpamShiftTeam',
          entityId: input.teamId,
          reason,
          before: before
            ? {
                ketuaShiftId: before.ketuaShiftId || null,
                memberEmployeeIds: before.memberEmployeeIds || [],
              }
            : null,
          after: {
            ketuaShiftId: after.ketuaShiftId,
            memberEmployeeIds: after.memberEmployeeIds,
          },
        }),
      );
      return { teamId: input.teamId, ...after };
    });

    for (const { snapshot, team } of candidates) {
      const plan = snapshot.data();
      const period = String(plan.period);
      const facts = periodFacts.get(period)!;
      if (facts.closed) continue;
      const roster = Array.isArray(plan.rosterEmployeeIds) ? plan.rosterEmployeeIds as string[] : [];
      const substitutions = satpamSubstitutions({ ketuaShiftId: String(plan.ketuaShiftId || ''), rosterEmployeeIds: roster }, team);
      // Locked slips also stop the Ketua republishing, so marking the plan
      // outdated would leave its reports unapprovable with no way out.
      if (facts.locked || !substitutions) {
        skippedPlans.push({ teamId: team.teamId, period });
        continue;
      }
      const take = (id: string) => substitutions.get(id) ?? id;
      let effectiveFrom: string | null = null;
      const generatedDays = ((plan.generatedDays || []) as SatpamDutyPlanDay[]).map((day) => {
        if (day.dutyDate <= startedThrough || facts.reported.has(`${team.teamId}__${day.dutyDate}`)) return day;
        effectiveFrom ??= day.dutyDate;
        return substituteSatpamDay(day, substitutions);
      });
      const rosterEmployeeIds = roster.map(take);
      const fixedPost9EmployeeId = take(String(plan.fixedPost9EmployeeId || ''));
      const revision = Number(plan.revision || 0) + 1;
      const timestamp = admin.firestore.FieldValue.serverTimestamp();
      const planAfter = {
        ...plan,
        ketuaShiftId: team.ketuaShiftId,
        fixedPost9EmployeeId,
        rosterEmployeeIds,
        rotatingEmployeeIds: ((plan.rotatingEmployeeIds || []) as string[]).map(take),
        firstDayAssignments: ((plan.firstDayAssignments || []) as SatpamRotationSlotAssignment[])
          .map((assignment) => ({ ...assignment, employeeId: take(assignment.employeeId) })),
        // Next month's automatic plan continues the rotation from the seed days.
        seedDays: ((plan.seedDays || []) as SatpamDutyPlanSeedDay[]).map((day) => substituteSatpamDay(day, substitutions)),
        generatedDays,
        rosterSnapshot: rosterEmployeeIds.map((employeeId) => ({
          employeeId,
          name: nameOf(employeeId),
          nipy: String(employees.get(employeeId)?.nipy || ''),
          dutyRole: employeeId === team.ketuaShiftId
            ? 'ketua'
            : employeeId === fixedPost9EmployeeId ? 'fixed_pos_9' : 'rotating',
        })),
        // Whoever served an earlier day stays in the month's reconciliation.
        reconciliationEmployeeIds: [...new Set([
          ...rosterEmployeeIds,
          ...generatedDays.flatMap((day) => [day.offDutyEmployeeId, ...day.assignments.map((item) => item.employeeId)]),
        ])],
        status: plan.status === 'pending_backfill_review' ? plan.status : 'published',
        staleDates: [],
        revision,
        publishedAt: timestamp,
        publishedBy: actor.uid,
        updatedAt: timestamp,
        updatedBy: actor.uid,
      };
      transaction.set(snapshot.ref, planAfter);
      transaction.create(
        adminDb.collection(SATPAM_DUTY_PLAN_REVISIONS_COLLECTION).doc(`${snapshot.id}__r${revision}`),
        {
          planId: snapshot.id,
          revision,
          action: 'team_roster_republished',
          reason,
          effectiveFrom,
          before: plan,
          after: planAfter,
          actorUid: actor.uid,
          createdAt: timestamp,
        },
      );
      transaction.create(
        newFinancialAuditRef(),
        buildFinancialAuditRecord(actor, {
          action: 'SATPAM_DUTY_PLAN_REPUBLISHED_AFTER_TEAM_CHANGE',
          entityType: 'SatpamDutyPlan',
          entityId: snapshot.id,
          reason,
          before: plan,
          after: planAfter,
          metadata: {
            effectiveFrom,
            revision,
            substitutions: Object.fromEntries([...substitutions].filter(([from, to]) => from !== to)),
            fixedPost9EmployeeId,
          },
        }),
      );
      if (period >= '2026-09') {
        transaction.set(adminDb.doc(`PekaryaAutoLeaveStates/${period.replace('-', '_')}__SATPAM`), {
          period, category: 'SATPAM', dirty: true, revision: admin.firestore.FieldValue.increment(1),
        }, { merge: true });
      }
      updatedPlans.push({ teamId: team.teamId, period, effectiveFrom });
    }

    return { teams: saved, updatedPlans, skippedPlans };
  });

  // The same follow-up a Ketua's publish runs. The teams and plans are saved
  // either way, so a failure here is reported rather than thrown.
  const warnings: string[] = [];
  for (const period of new Set(result.updatedPlans.map((plan) => plan.period))) {
    try {
      await syncSatpamDutyReconciliation(period, actor.uid);
      const { ensurePekaryaAutoLeave } = await import('./pekaryaAutoLeave');
      await ensurePekaryaAutoLeave(
        period,
        { ...actor, displayName: 'Rekonsiliasi jadwal dinas', permittedCategories: ['SATPAM'] },
        ['SATPAM'],
      );
    } catch (error) {
      console.error(`Satpam reconciliation after a team change failed for ${period}:`, error);
      warnings.push(period);
    }
  }

  return { ...result, warnings };
}
