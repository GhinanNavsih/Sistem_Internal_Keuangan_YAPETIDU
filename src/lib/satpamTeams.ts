/**
 * Satpam shift teams (`SatpamShiftTeams/{team_1..3}`): a Ketua Shift plus nine
 * members. The duty plan rotation needs exactly ten per team, so members move
 * between teams in one save that leaves every team at nine again.
 *
 * Firebase-free: shared by the team editor on /dashboard/users, the server and
 * the tests.
 */
import { getSatpamShiftForTeam, type SatpamShift } from '@/utils/satpamRotation';
import { addCalendarDays, getShiftIsoBounds, satpamShiftTimes } from './payroll/domain';
import { jakartaTodayDate } from './payroll/leavePeriodWindow';

export const SATPAM_TEAM_IDS = ['team_1', 'team_2', 'team_3'] as const;
export const SATPAM_TEAM_MEMBER_COUNT = 9;
export const SATPAM_TEAM_REASON_MIN = 8;

export interface SatpamTeamRoster {
  teamId: string;
  ketuaShiftId: string;
  memberEmployeeIds: string[];
}

export interface SatpamTeamShift {
  dutyDate: string;
  shiftName: SatpamShift;
  /** "07:00" style, WIB. */
  start: string;
  end: string;
  /** The team is on duty at this moment. */
  onDuty: boolean;
}

/**
 * The shift a team is working at `now`, or else the one it has today. A night
 * shift that started yesterday and has not ended still counts as the current one.
 */
export function satpamTeamShiftAt(teamId: string, now: Date): SatpamTeamShift {
  const teamNumber = Number(teamId.split('_')[1]);
  const today = jakartaTodayDate(now);
  const shiftOn = (dutyDate: string): SatpamTeamShift => {
    const shiftName = getSatpamShiftForTeam(teamNumber, dutyDate);
    const { start, end } = satpamShiftTimes(dutyDate, shiftName);
    const bounds = getShiftIsoBounds(dutyDate, shiftName);
    const onDuty = now >= new Date(bounds.startsAtIso) && now < new Date(bounds.endsAtIso);
    return { dutyDate, shiftName, start, end, onDuty };
  };
  const yesterday = shiftOn(addCalendarDays(today, -1));
  return yesterday.onDuty ? yesterday : shiftOn(today);
}

// ── Carrying a team change into its published duty plans ──

/**
 * Who takes over whose duties when a team changes: the Ketua's go to the new
 * Ketua, members who stay keep theirs, and each place someone left goes to one
 * newcomer. Null when the two rosters cannot be paired one for one.
 */
export function satpamSubstitutions(
  before: { ketuaShiftId: string; rosterEmployeeIds: readonly string[] },
  after: Pick<SatpamTeamRoster, 'ketuaShiftId' | 'memberEmployeeIds'>,
): Map<string, string> | null {
  const beforeMembers = before.rosterEmployeeIds.filter((id) => id !== before.ketuaShiftId);
  const staying = new Set(beforeMembers.filter((id) => after.memberEmployeeIds.includes(id)));
  const vacated = beforeMembers.filter((id) => !staying.has(id));
  const incoming = after.memberEmployeeIds.filter((id) => !staying.has(id));
  if (!before.rosterEmployeeIds.includes(before.ketuaShiftId) || vacated.length !== incoming.length) return null;
  return new Map([
    [before.ketuaShiftId, after.ketuaShiftId],
    ...vacated.map((id, index) => [id, incoming[index]] as const),
  ]);
}

/** A plan day (or seed day) with each guard replaced by whoever takes over. */
export function substituteSatpamDay<
  T extends { assignments: ReadonlyArray<{ employeeId: string }>; offDutyEmployeeId: string },
>(day: T, substitutions: ReadonlyMap<string, string>): T {
  const take = (id: string) => substitutions.get(id) ?? id;
  return {
    ...day,
    assignments: day.assignments.map((assignment) => ({ ...assignment, employeeId: take(assignment.employeeId) })),
    offDutyEmployeeId: take(day.offDutyEmployeeId),
  };
}

type StoredPlanDay = {
  dutyDate?: unknown;
  assignments?: Array<{ postId?: unknown; employeeId?: unknown }>;
  offDutyEmployeeId?: unknown;
};

function planDayOf(plan: Record<string, unknown> | null | undefined, dutyDate: string): StoredPlanDay | null {
  const days = plan && Array.isArray(plan.generatedDays) ? (plan.generatedDays as StoredPlanDay[]) : [];
  return days.find((day) => day.dutyDate === dutyDate) ?? null;
}

/**
 * The team that reports one date: the ten guards on that date's plan day, which
 * keeps a day that had already started when members moved with the people who
 * actually served it. Falls back to the plan's roster; null without either, or
 * when the Ketua is on neither.
 */
export function satpamReportRoster(
  plan: Record<string, unknown> | null | undefined,
  dutyDate: string,
  ketuaShiftId: string,
): string[] | null {
  const day = planDayOf(plan, dutyDate);
  const onDay = day
    ? [...(day.assignments ?? []).map((assignment) => assignment.employeeId), day.offDutyEmployeeId]
        .filter((id): id is string => typeof id === 'string' && id !== '')
    : [];
  if (new Set(onDay).size === SATPAM_TEAM_MEMBER_COUNT + 1 && onDay.includes(ketuaShiftId)) return onDay;
  const roster = plan?.rosterEmployeeIds;
  return Array.isArray(roster) && roster.length === SATPAM_TEAM_MEMBER_COUNT + 1
    ? roster.filter((id): id is string => typeof id === 'string')
    : null;
}

/** Who the plan puts on Pos 9 that date, if it says. */
export function satpamDayPos9(plan: Record<string, unknown> | null | undefined, dutyDate: string): string | null {
  if (plan?.status === 'stale') return null;
  const guard = planDayOf(plan, dutyDate)?.assignments?.find((assignment) => assignment.postId === 'Pos 9');
  return typeof guard?.employeeId === 'string' && guard.employeeId ? guard.employeeId : null;
}

export function satpamTeamLabel(teamId: string): string {
  const number = teamId.split('_')[1];
  return number ? `Regu ${number}` : teamId;
}

export function sameEmployeeIds(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  const set = new Set(left);
  return set.size === left.length && right.every((id) => set.has(id));
}

/** Takes a member out of whichever team holds them and puts them in `toTeamId`, or in none when null. */
export function moveSatpamMember<T extends SatpamTeamRoster>(
  teams: readonly T[],
  employeeId: string,
  toTeamId: string | null,
): T[] {
  return teams.map((team) => {
    const without = team.memberEmployeeIds.filter((id) => id !== employeeId);
    if (team.teamId === toTeamId) {
      // Moving someone back to where they were keeps the list as it was.
      return team.memberEmployeeIds.includes(employeeId)
        ? team
        : { ...team, memberEmployeeIds: [...without, employeeId] };
    }
    return without.length === team.memberEmployeeIds.length ? team : { ...team, memberEmployeeIds: without };
  });
}

/** The draft teams whose members differ from what is stored. */
export function changedSatpamTeams<T extends SatpamTeamRoster>(
  stored: readonly SatpamTeamRoster[],
  draft: readonly T[],
): T[] {
  return draft.filter((team) => {
    const before = stored.find((item) => item.teamId === team.teamId);
    return !before || !sameEmployeeIds(before.memberEmployeeIds, team.memberEmployeeIds);
  });
}

/** Who moved, from which team to which (null: not in any team). */
export function satpamMemberMoves(
  stored: readonly SatpamTeamRoster[],
  draft: readonly SatpamTeamRoster[],
): Array<{ employeeId: string; fromTeamId: string | null; toTeamId: string | null }> {
  const teamOf = (teams: readonly SatpamTeamRoster[]) =>
    new Map(teams.flatMap((team) => team.memberEmployeeIds.map((id) => [id, team.teamId] as const)));
  const before = teamOf(stored);
  const after = teamOf(draft);
  return [...new Set([...before.keys(), ...after.keys()])]
    .map((employeeId) => ({
      employeeId,
      fromTeamId: before.get(employeeId) ?? null,
      toTeamId: after.get(employeeId) ?? null,
    }))
    .filter((move) => move.fromTeamId !== move.toTeamId);
}

/** A guard listed twice across the teams (as Ketua or member), if any. */
export function duplicateSatpamGuard(
  teams: readonly SatpamTeamRoster[],
): { employeeId: string; teamIds: [string, string] } | null {
  const seen = new Map<string, string>();
  for (const team of teams) {
    for (const employeeId of [team.ketuaShiftId, ...team.memberEmployeeIds]) {
      if (!employeeId) continue;
      const first = seen.get(employeeId);
      if (first) return { employeeId, teamIds: [first, team.teamId] };
      seen.set(employeeId, team.teamId);
    }
  }
  return null;
}

/**
 * Why the draft cannot be saved yet, or null. Only changed teams are checked:
 * each needs nine members who are all active Satpam.
 */
export function satpamTeamDraftProblem(
  stored: readonly SatpamTeamRoster[],
  draft: readonly SatpamTeamRoster[],
  activeEmployeeIds: ReadonlySet<string>,
  nameOf: (employeeId: string) => string = (id) => id,
): string | null {
  const changed = changedSatpamTeams(stored, draft);
  for (const team of changed) {
    const count = team.memberEmployeeIds.length;
    if (count < SATPAM_TEAM_MEMBER_COUNT) {
      return `${satpamTeamLabel(team.teamId)} kurang ${SATPAM_TEAM_MEMBER_COUNT - count} anggota.`;
    }
    if (count > SATPAM_TEAM_MEMBER_COUNT) {
      return `${satpamTeamLabel(team.teamId)} kelebihan ${count - SATPAM_TEAM_MEMBER_COUNT} anggota.`;
    }
    const inactive = [team.ketuaShiftId, ...team.memberEmployeeIds].find((id) => !activeEmployeeIds.has(id));
    if (inactive) {
      return `${nameOf(inactive)} di ${satpamTeamLabel(team.teamId)} bukan Satpam aktif.`;
    }
  }
  const duplicate = duplicateSatpamGuard(draft);
  return duplicate ? `${nameOf(duplicate.employeeId)} terdaftar dua kali.` : null;
}
