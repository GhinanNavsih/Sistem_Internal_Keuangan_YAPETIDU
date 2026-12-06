import assert from 'node:assert/strict';
import test from 'node:test';
import {
  changedSatpamTeams,
  duplicateSatpamGuard,
  moveSatpamMember,
  sameEmployeeIds,
  satpamDayPos9,
  satpamMemberMoves,
  satpamReportRoster,
  satpamSubstitutions,
  substituteSatpamDay,
  satpamTeamDraftProblem,
  satpamTeamLabel,
  satpamTeamShiftAt,
  type SatpamTeamRoster,
} from './satpamTeams';

const members = (team: number) => Array.from({ length: 9 }, (_, index) => `t${team}m${index + 1}`);
const stored: SatpamTeamRoster[] = [1, 2, 3].map((team) => ({
  teamId: `team_${team}`,
  ketuaShiftId: `k${team}`,
  memberEmployeeIds: members(team),
}));
const active = new Set([...stored.flatMap((team) => [team.ketuaShiftId, ...team.memberEmployeeIds]), 'new']);

test('an untouched draft has no changes and no problem', () => {
  assert.deepEqual(changedSatpamTeams(stored, stored), []);
  assert.deepEqual(satpamMemberMoves(stored, stored), []);
  assert.equal(satpamTeamDraftProblem(stored, stored, active), null);
});

test('moving one member leaves both teams unsavable until a swap balances them', () => {
  const one = moveSatpamMember(stored, 't1m1', 'team_2');
  assert.equal(one[0].memberEmployeeIds.length, 8);
  assert.equal(one[1].memberEmployeeIds.length, 10);
  assert.equal(satpamTeamDraftProblem(stored, one, active), 'Regu 1 kurang 1 anggota.');

  const swapped = moveSatpamMember(one, 't2m1', 'team_1');
  assert.equal(satpamTeamDraftProblem(stored, swapped, active), null);
  assert.deepEqual(changedSatpamTeams(stored, swapped).map((team) => team.teamId), ['team_1', 'team_2']);
  assert.deepEqual(
    satpamMemberMoves(stored, swapped).sort((a, b) => a.employeeId.localeCompare(b.employeeId)),
    [
      { employeeId: 't1m1', fromTeamId: 'team_1', toTeamId: 'team_2' },
      { employeeId: 't2m1', fromTeamId: 'team_2', toTeamId: 'team_1' },
    ],
  );
});

test('moving someone back, or to their own team, is no change', () => {
  const there = moveSatpamMember(stored, 't1m1', 'team_3');
  const back = moveSatpamMember(there, 't1m1', 'team_1');
  assert.deepEqual(changedSatpamTeams(stored, back), []);
  assert.deepEqual(moveSatpamMember(stored, 't1m1', 'team_1'), stored);
});

test('removing a member and adding someone outside the teams', () => {
  const removed = moveSatpamMember(stored, 't3m9', null);
  assert.equal(satpamTeamDraftProblem(stored, removed, active), 'Regu 3 kurang 1 anggota.');
  const added = moveSatpamMember(removed, 'new', 'team_3');
  assert.equal(satpamTeamDraftProblem(stored, added, active), null);
  assert.deepEqual(
    satpamMemberMoves(stored, added).map((move) => [move.employeeId, move.fromTeamId, move.toTeamId]),
    [['t3m9', 'team_3', null], ['new', null, 'team_3']],
  );
});

test('an inactive guard in a changed team blocks saving', () => {
  const removed = moveSatpamMember(stored, 't3m9', null);
  const added = moveSatpamMember(removed, 'gone', 'team_3');
  assert.equal(satpamTeamDraftProblem(stored, added, active, () => 'Budi'), 'Budi di Regu 3 bukan Satpam aktif.');
});

test('a guard in two teams is reported, Ketua included', () => {
  assert.equal(duplicateSatpamGuard(stored), null);
  const clash = [stored[0], { ...stored[1], memberEmployeeIds: [...stored[1].memberEmployeeIds.slice(1), 'k1'] }];
  assert.deepEqual(duplicateSatpamGuard(clash), { employeeId: 'k1', teamIds: ['team_1', 'team_2'] });
});

test('the shift a team has now follows the weekly rotation', () => {
  // Reference week from Sunday 12 July 2026: Regu 1 Pagi, Regu 2 Malam, Regu 3 Sore.
  const morning = new Date('2026-07-14T10:00:00+07:00');
  assert.deepEqual(
    ['team_1', 'team_2', 'team_3'].map((id) => {
      const shift = satpamTeamShiftAt(id, morning);
      return [shift.shiftName, shift.onDuty, shift.dutyDate];
    }),
    [['Pagi', true, '2026-07-14'], ['Malam', false, '2026-07-14'], ['Sore', false, '2026-07-14']],
  );
});

test('after midnight the night team is still on the previous day’s shift', () => {
  const night = satpamTeamShiftAt('team_2', new Date('2026-07-15T02:00:00+07:00'));
  assert.deepEqual([night.shiftName, night.onDuty, night.dutyDate], ['Malam', true, '2026-07-14']);
  // The week turns over: the next week Regu 1 has the night.
  assert.equal(satpamTeamShiftAt('team_1', new Date('2026-07-21T10:00:00+07:00')).shiftName, 'Malam');
});

const planRoster = ['k1', ...members(1)];
const day = {
  dutyDate: '2026-12-10',
  assignments: planRoster.slice(0, 9).map((employeeId, index) => ({ postId: `Pos ${index + 1}`, employeeId })),
  offDutyEmployeeId: planRoster[9],
};

test('a newcomer takes over the duties of whoever left', () => {
  const swap = satpamSubstitutions(
    { ketuaShiftId: 'k1', rosterEmployeeIds: planRoster },
    { ketuaShiftId: 'k1', memberEmployeeIds: [...members(1).filter((id) => id !== 't1m3'), 't2m1'] },
  )!;
  assert.equal(swap.get('t1m3'), 't2m1');
  const after = substituteSatpamDay(day, swap);
  assert.equal(after.assignments[3].employeeId, 't2m1');
  assert.deepEqual(after.assignments[3].postId, 'Pos 4');
  assert.equal(after.assignments[2].employeeId, 't1m2');
  assert.equal(after.offDutyEmployeeId, 't1m9');
});

test('a Ketua promoted from the members trades places with the old Ketua', () => {
  const promotion = satpamSubstitutions(
    { ketuaShiftId: 'k1', rosterEmployeeIds: planRoster },
    { ketuaShiftId: 't1m1', memberEmployeeIds: [...members(1).slice(1), 'k1'] },
  )!;
  assert.equal(promotion.get('k1'), 't1m1');
  assert.equal(promotion.get('t1m1'), 'k1');
  const after = substituteSatpamDay(day, promotion);
  assert.equal(new Set([...after.assignments.map((item) => item.employeeId), after.offDutyEmployeeId]).size, 10);
});

test('rosters that cannot be paired are refused', () => {
  assert.equal(
    satpamSubstitutions({ ketuaShiftId: 'k1', rosterEmployeeIds: planRoster.slice(0, 9) }, { ketuaShiftId: 'k1', memberEmployeeIds: members(1) }),
    null,
  );
});

test('a date is reported by the people on that plan day, not by the later roster', () => {
  const plan = {
    status: 'published',
    rosterEmployeeIds: ['k1', ...members(1).slice(1), 'new'],
    generatedDays: [day],
  };
  assert.deepEqual([...satpamReportRoster(plan, '2026-12-10', 'k1')!].sort(), [...planRoster].sort());
  assert.deepEqual(satpamReportRoster(plan, '2026-12-11', 'k1'), plan.rosterEmployeeIds);
  assert.equal(satpamDayPos9(plan, '2026-12-10'), 't1m8');
  assert.equal(satpamDayPos9({ ...plan, status: 'stale' }, '2026-12-10'), null);
  assert.equal(satpamReportRoster(null, '2026-12-10', 'k1'), null);
});

test('small helpers', () => {
  assert.equal(satpamTeamLabel('team_2'), 'Regu 2');
  assert.equal(sameEmployeeIds(['a', 'b'], ['b', 'a']), true);
  assert.equal(sameEmployeeIds(['a', 'a'], ['a', 'b']), false);
  assert.equal(sameEmployeeIds(['a'], ['a', 'b']), false);
});
