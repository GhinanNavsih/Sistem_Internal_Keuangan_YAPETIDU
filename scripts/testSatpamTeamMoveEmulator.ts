/**
 * Moving Satpam between shift teams, through the real API routes: the team
 * editor's save, the duty plans it republishes, and the reports approved
 * afterwards without the Ketua publishing anything. Writes only to local emulators:
 * `npm run test:satpam-team-move:integration`.
 */
import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';

const PROJECT = 'demo-satpam-team-move';

function shiftPeriod(period: string, months: number): string {
  const [year, month] = period.split('-').map(Number);
  const shifted = new Date(Date.UTC(year, month - 1 + months, 1));
  return `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, '0')}`;
}

async function main() {
  if (
    process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID !== PROJECT ||
    !/^(localhost|127\.0\.0\.1):8188$/.test(process.env.FIRESTORE_EMULATOR_HOST || '') ||
    !/^(localhost|127\.0\.0\.1):9198$/.test(process.env.FIREBASE_AUTH_EMULATOR_HOST || '')
  ) {
    throw new Error('This test requires the demo Satpam Firestore and Auth emulators.');
  }
  const { adminDb: db } = await import('../src/lib/firebase-admin');
  const {
    SATPAM_DUTY_PLAN_ROTATION_VERSION,
    SATPAM_ROTATION_SLOTS,
    satpamAdvancePlanningPeriod,
    validateAndGenerateSatpamDutyPlan,
  } = await import('../src/lib/payroll/satpamDutyPlan');
  const { pekaryaPayrollPeriodForDate, pekaryaPayrollWindow } = await import('../src/lib/payroll/pekaryaSpj');
  const { jakartaToday } = await import('../src/lib/server/payrollPeriod');
  const { getSatpamShiftForTeam } = await import('../src/utils/satpamRotation');
  const teamsApi = await import('../src/app/api/admin/satpam-teams/route');
  const { saveSatpamTeams } = await import('../src/lib/server/satpamTeams');
  const { periodFridayDates } = await import('../src/lib/payroll/calendar');
  const { POST: submitShift } = await import('../src/app/api/satpam/shifts/route');
  const { POST: reviewShift } = await import('../src/app/api/satpam/shifts/review/route');
  const { GET: ketuaConfig } = await import('../src/app/api/satpam/config/route');

  const current = pekaryaPayrollPeriodForDate(jakartaToday());
  const next = satpamAdvancePlanningPeriod();
  const teams = [1, 2, 3];
  const rosterOf = (team: number) => Array.from({ length: 10 }, (_, index) => `T${team}_G${index + 1}`);

  async function signIn(key: string, profile: Record<string, unknown>) {
    const response = await fetch(
      `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: `${key}@example.test`, password: 'password123', returnSecureToken: true }),
      },
    );
    const identity = await response.json();
    assert.ok(identity.idToken, JSON.stringify(identity));
    await db.doc(`users/${identity.localId}`).set({ email: `${key}@example.test`, displayName: key, ...profile });
    return String(identity.idToken);
  }

  async function call(
    handler: (request: NextRequest) => Promise<Response>,
    token: string,
    body: Record<string, unknown> | null,
    expected = 200,
    url = 'http://localhost/test',
  ) {
    const response = await handler(new NextRequest(url, {
      method: body ? 'POST' : 'GET',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    }));
    const data = await response.json();
    assert.equal(response.status, expected, JSON.stringify(data));
    return data;
  }

  async function seedPlan(period: string, team: number, ids: string[], fixedPost9EmployeeId: string) {
    const window = pekaryaPayrollWindow(period);
    const ketuaShiftId = ids[0];
    const rotating = ids.filter((id) => id !== ketuaShiftId && id !== fixedPost9EmployeeId);
    const firstDayAssignments = SATPAM_ROTATION_SLOTS.map((slot, index) => ({ slot, employeeId: rotating[index] }));
    const generation = validateAndGenerateSatpamDutyPlan({
      periodStart: window.startsOn,
      periodEnd: window.endsOn,
      rosterEmployeeIds: ids,
      ketuaShiftId,
      fixedPost9EmployeeId,
      firstDayAssignments,
      shiftNameForDate: (date) => getSatpamShiftForTeam(team, date),
    });
    await db.doc(`SatpamDutyPlans/${period.replace('-', '')}__team_${team}`).set({
      period, teamId: `team_${team}`, schemaVersion: 2, rotationVersion: SATPAM_DUTY_PLAN_ROTATION_VERSION,
      status: 'published', revision: 1, ketuaShiftId, fixedPost9EmployeeId, rosterEmployeeIds: ids,
      firstDayAssignments, seedDays: generation.seedDays, generatedDays: generation.generatedDays,
      lateBackfillDates: [], staleDates: [],
    });
  }

  // ── Seed three regu of ten, their accounts, and published plans for this and next month.
  for (const team of teams) {
    const ids = rosterOf(team);
    for (const id of ids) {
      await db.doc(`Employees_BlueCollar/${id}`).set({
        name: `Satpam ${id}`,
        employment: { status: 'active', jobCategory: 'SATPAM' },
        flags: { isActive: true },
      });
    }
    await db.doc(`SatpamShiftTeams/team_${team}`).set({
      ketuaShiftId: ids[0], ketuaShiftName: `Satpam ${ids[0]}`, memberEmployeeIds: ids.slice(1),
    });
    for (const period of [current, next]) await seedPlan(period, team, ids, ids[1]);
  }
  // Like production: the current month's document carries no attendanceStatus.
  await db.doc(`PayrollPeriods/${current}`).set({ period: current });

  const admin = await signIn('admin', { role: 'super_admin' });
  const ketua = new Map<number, string>();
  for (const team of teams) {
    ketua.set(team, await signIn(`ketua${team}`, {
      role: 'ketua_shift_satpam', linkedEmployeeId: `T${team}_G1`, permittedCategories: ['SATPAM'],
    }));
  }
  const planStatus = async (period: string, team: number) =>
    (await db.doc(`SatpamDutyPlans/${period.replace('-', '')}__team_${team}`).get()).data()?.status;
  const stored = async (team: number) => (await db.doc(`SatpamShiftTeams/team_${team}`).get()).data()!;
  const roster = (team: number, members: string[]) => ({ teamId: `team_${team}`, ketuaShiftId: `T${team}_G1`, memberEmployeeIds: members });
  const withExpected = (team: number, members: string[]) => ({
    ...roster(team, members),
    expected: { ketuaShiftId: `T${team}_G1`, memberEmployeeIds: rosterOf(team).slice(1) },
  });
  const reason = 'Rotasi anggota antar regu';

  const editor = await call(teamsApi.GET, admin, null);
  assert.equal(editor.teams.length, 3);
  assert.equal(editor.guards.length, 30);
  assert.equal(editor.teams[0].ketuaEmail, 'ketua1@example.test');
  await call(teamsApi.GET, ketua.get(1)!, null, 403);

  // An account form saving a team unchanged leaves its plans alone.
  const unchanged = await call(teamsApi.POST, admin, { ...roster(3, rosterOf(3).slice(1)), reason });
  assert.deepEqual(unchanged.updatedPlans, []);
  assert.equal(await planStatus(next, 3), 'published');

  const team1 = ['T2_G3', ...rosterOf(1).slice(1).filter((id) => id !== 'T1_G3')];
  const team2 = ['T1_G3', ...rosterOf(2).slice(1).filter((id) => id !== 'T2_G3')];

  // One side of an exchange would leave a guard in two teams, or a team short.
  await call(teamsApi.POST, admin, { teams: [withExpected(1, team1)], reason }, 409);
  await call(teamsApi.POST, admin, { teams: [withExpected(1, rosterOf(1).slice(2))], reason }, 400);
  await call(teamsApi.POST, admin, { teams: [withExpected(1, team1), withExpected(2, team2)], reason: 'pendek' }, 400);

  // The exchange, saved together: published schedules follow, with nothing for the Ketua to do.
  const plan = async (period: string, team: number) =>
    (await db.doc(`SatpamDutyPlans/${period.replace('-', '')}__team_${team}`).get()).data()!;
  const beforeNext = await plan(next, 1);
  const beforeCurrent = await plan(current, 1);
  const saved = await call(teamsApi.POST, admin, { teams: [withExpected(1, team1), withExpected(2, team2)], reason });
  assert.deepEqual([...(await stored(1)).memberEmployeeIds].sort(), [...team1].sort());
  assert.deepEqual([...(await stored(2)).memberEmployeeIds].sort(), [...team2].sort());
  assert.deepEqual(saved.skippedPlans, []);

  // A newcomer holds exactly the posts and Libur days of the guard who left.
  type Day = { dutyDate: string; offDutyEmployeeId: string; assignments: Array<{ postId: string; employeeId: string }> };
  const swapped = (day: Day, from: string, to: string) => ({
    ...day,
    offDutyEmployeeId: day.offDutyEmployeeId === from ? to : day.offDutyEmployeeId,
    assignments: day.assignments.map((item) => ({ ...item, employeeId: item.employeeId === from ? to : item.employeeId })),
  });
  const afterNext = await plan(next, 1);
  assert.equal(afterNext.status, 'published');
  assert.deepEqual(afterNext.staleDates, []);
  assert.ok(afterNext.rosterEmployeeIds.includes('T2_G3') && !afterNext.rosterEmployeeIds.includes('T1_G3'));
  assert.deepEqual(afterNext.generatedDays, beforeNext.generatedDays.map((day: Day) => swapped(day, 'T1_G3', 'T2_G3')));
  assert.equal((await plan(next, 2)).status, 'published');
  assert.equal((await plan(next, 3)).revision, 1, 'an untouched regu keeps its plan');

  // This month: days already on duty keep their guards, later ones change.
  const today = jakartaToday();
  const afterCurrent = await plan(current, 1);
  assert.equal(afterCurrent.status, 'published');
  const effective = saved.updatedPlans.find((item: { teamId: string; period: string }) => item.teamId === 'team_1' && item.period === current).effectiveFrom;
  for (const [index, day] of (afterCurrent.generatedDays as Day[]).entries()) {
    const before = beforeCurrent.generatedDays[index] as Day;
    assert.deepEqual(day, effective && day.dutyDate >= effective ? swapped(before, 'T1_G3', 'T2_G3') : before, day.dutyDate);
  }
  if (effective) assert.ok(effective >= today, 'no past date changes');

  // A second save from the same stale screen is refused.
  await call(teamsApi.POST, admin, { teams: [withExpected(1, rosterOf(1).slice(1)), withExpected(2, rosterOf(2).slice(1))], reason }, 409);

  // The Ketua's report form for an upcoming date lists the new team.
  const upcoming = pekaryaPayrollWindow(next).startsOn;
  const config = await call(ketuaConfig, ketua.get(1)!, null, 200, `http://localhost/api/satpam/config?dutyDate=${upcoming}`);
  assert.ok(config.team.memberEmployeeIds.includes('T2_G3'));
  assert.ok(!config.team.memberEmployeeIds.includes('T1_G3'));
  assert.equal(config.dutyPlan.status, 'published');
  assert.ok(config.team.currentMemberEmployeeIds.includes('T2_G3'));

  // ── Reports around a change are approved without anyone publishing. A change
  // made during a past month stands in for "upcoming days", which cannot be
  // approved until they are over.
  const past = shiftPeriod(current, -2);
  const pastWindow = pekaryaPayrollWindow(past);
  const rosters = new Map<number, string[]>();
  for (const team of teams) {
    const ids = [`T${team}_G1`, ...((await stored(team)).memberEmployeeIds as string[])];
    rosters.set(team, ids);
    await seedPlan(past, team, ids, `T${team}_G2`);
  }
  // A Friday in the month, late at night: every regu's shift that day has started.
  const friday = periodFridayDates(past).find((date) => date > pastWindow.startsOn)!;
  // Regu 1 gives its Pos 9 guard to Regu 3 for a rotating one.
  const exchange = (team: number, out: string, incoming: string) =>
    rosters.get(team)!.slice(1).map((id) => (id === out ? incoming : id));
  const retro = await saveSatpamTeams(
    { uid: 'admin', email: 'admin@example.test', role: 'super_admin', displayName: 'admin', permittedCategories: [] },
    [
      { teamId: 'team_1', ketuaShiftId: 'T1_G1', memberEmployeeIds: exchange(1, 'T1_G2', 'T3_G4') },
      { teamId: 'team_3', ketuaShiftId: 'T3_G1', memberEmployeeIds: exchange(3, 'T3_G4', 'T1_G2') },
    ],
    reason,
    new Date(`${friday}T23:30:00+07:00`),
  );
  const retroFrom = retro.updatedPlans.find((item) => item.teamId === 'team_1' && item.period === past)!.effectiveFrom!;
  assert.ok(retroFrom > friday);
  const pastPlan = await plan(past, 1);
  assert.equal(pastPlan.fixedPost9EmployeeId, 'T3_G4', 'the newcomer takes over Pos 9');

  async function reportAndApprove(date: string) {
    const day = (pastPlan.generatedDays as Array<Day & { shiftName: string }>).find((item) => item.dutyDate === date)!;
    const submitted = await call(submitShift, ketua.get(1)!, {
      requestId: `team-move-report-${date}`,
      dutyDate: date,
      shiftName: day.shiftName,
      assignments: day.assignments,
    }, 201);
    const occurrence = (await db.doc(`ShiftOccurrences/${submitted.occurrenceId}`).get()).data()!;
    assert.ok(!occurrence.anomalyCodes?.includes('DUTY_PLAN_STALE'), JSON.stringify(occurrence.anomalyCodes));
    await call(reviewShift, admin, {
      requestId: `team-move-approve-${date}`,
      occurrenceId: submitted.occurrenceId,
      decisions: occurrence.reportIds.map((reportId: string) => ({ reportId, action: 'approve' })),
      confirmPayClassificationWarnings: true,
    });
    const reports = await db.getAll(...(occurrence.reportIds as string[]).map((id) => db.doc(`ActivityReports/${id}`)));
    assert.ok(reports.every((report) => report.data()!.status === 'approved'));
    return { day, reports: reports.map((report) => report.data()!) };
  }

  // The day kept from before the change is reported by the guards who served it,
  // all paid as regu members, not as outside substitutes.
  const kept = await reportAndApprove(friday);
  assert.ok(kept.day.assignments.some((item) => item.employeeId === 'T1_G2'));
  const formerPos9 = kept.reports.find((report) => report.employeeId === 'T1_G2')!;
  const regular = kept.reports.find((report) => report.employeeId === 'T1_G6');
  assert.equal(formerPos9.shiftType, (regular ?? formerPos9).shiftType, JSON.stringify(formerPos9));
  assert.equal(formerPos9.shiftType, 'Jumat & Libur');
  // A day after the change is reported by the new team.
  const later = await reportAndApprove((pastPlan.generatedDays as Day[]).find((day) => day.dutyDate > retroFrom
    && day.assignments.some((item) => item.employeeId === 'T3_G4'))!.dutyDate);
  assert.ok(later.reports.some((report) => report.employeeId === 'T3_G4'));
  assert.ok(!later.reports.some((report) => report.employeeId === 'T1_G2'));

  console.log('Satpam team move: all checks passed');
}

main().then(() => process.exit(0)).catch((error) => {
  console.error(error);
  process.exit(1);
});
