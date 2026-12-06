import { NextRequest } from 'next/server';
import {
  errorResponse,
  HttpError,
  requireAuthenticatedProfile,
  requireRole,
} from '@/lib/server/auth';
import { loadSatpamTeamEditor, saveSatpamTeams, type SatpamTeamSave } from '@/lib/server/satpamTeams';
import {
  SATPAM_TEAM_IDS,
  SATPAM_TEAM_MEMBER_COUNT,
  SATPAM_TEAM_REASON_MIN,
} from '@/lib/satpamTeams';

export const dynamic = 'force-dynamic';

const noStore = { 'Cache-Control': 'no-store' };

function parseRoster(raw: unknown): SatpamTeamSave {
  if (!raw || typeof raw !== 'object') {
    throw new HttpError(400, 'Payload regu tidak valid.');
  }
  const value = raw as Record<string, unknown>;
  if (!(SATPAM_TEAM_IDS as readonly string[]).includes(String(value.teamId))) {
    throw new HttpError(400, 'Nomor regu tidak valid.');
  }
  if (typeof value.ketuaShiftId !== 'string' || !value.ketuaShiftId.trim()) {
    throw new HttpError(400, 'Ketua Shift wajib dipilih.');
  }
  if (
    !Array.isArray(value.memberEmployeeIds) ||
    value.memberEmployeeIds.length !== SATPAM_TEAM_MEMBER_COUNT ||
    value.memberEmployeeIds.some((id) => typeof id !== 'string' || !id.trim())
  ) {
    throw new HttpError(400, 'Regu wajib memiliki tepat sembilan anggota selain Ketua Shift.');
  }
  const memberEmployeeIds = value.memberEmployeeIds.map((id) => String(id).trim());
  if (new Set(memberEmployeeIds).size !== SATPAM_TEAM_MEMBER_COUNT) {
    throw new HttpError(400, 'Anggota regu tidak boleh duplikat.');
  }
  const ketuaShiftId = value.ketuaShiftId.trim();
  if (memberEmployeeIds.includes(ketuaShiftId)) {
    throw new HttpError(400, 'Ketua Shift tidak boleh didaftarkan ulang sebagai anggota.');
  }
  return { teamId: String(value.teamId), ketuaShiftId, memberEmployeeIds };
}

function parseReason(value: unknown): string {
  if (typeof value !== 'string' || value.trim().length < SATPAM_TEAM_REASON_MIN) {
    throw new HttpError(400, 'Alasan perubahan regu minimal delapan karakter.');
  }
  return value.trim();
}

/** The team editor's list: several teams, each with the roster it was loaded with. */
function parseTeams(value: unknown): SatpamTeamSave[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > SATPAM_TEAM_IDS.length) {
    throw new HttpError(400, 'Daftar regu tidak valid.');
  }
  const teams = value.map((raw) => {
    const roster = parseRoster(raw);
    const expected = (raw as Record<string, unknown>).expected as Record<string, unknown> | undefined;
    if (
      !expected ||
      typeof expected.ketuaShiftId !== 'string' ||
      !Array.isArray(expected.memberEmployeeIds) ||
      expected.memberEmployeeIds.some((id) => typeof id !== 'string')
    ) {
      throw new HttpError(400, 'Susunan regu sebelumnya wajib disertakan.');
    }
    return {
      ...roster,
      expected: { ketuaShiftId: expected.ketuaShiftId, memberEmployeeIds: expected.memberEmployeeIds as string[] },
    };
  });
  if (new Set(teams.map((team) => team.teamId)).size !== teams.length) {
    throw new HttpError(400, 'Regu yang sama dikirim dua kali.');
  }
  return teams;
}

export async function GET(request: NextRequest) {
  try {
    const actor = await requireAuthenticatedProfile(request);
    requireRole(actor, ['super_admin']);
    return Response.json(await loadSatpamTeamEditor(), { headers: noStore });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const actor = await requireAuthenticatedProfile(request);
    requireRole(actor, ['super_admin']);
    const raw = await request.json().catch(() => null) as Record<string, unknown> | null;
    if (!raw || typeof raw !== 'object') {
      throw new HttpError(400, 'Payload regu tidak valid.');
    }

    // `teams`: the team editor, exchanging members across teams in one save.
    // Otherwise one team, as the Ketua Shift account forms send it.
    const several = raw.teams !== undefined;
    const inputs = several ? parseTeams(raw.teams) : [parseRoster(raw)];
    const result = await saveSatpamTeams(actor, inputs, parseReason(raw.reason));

    return Response.json(
      {
        message: 'Konfigurasi regu berhasil disimpan.',
        ...(several ? { teams: result.teams } : { team: result.teams[0] }),
        updatedPlans: result.updatedPlans,
        skippedPlans: result.skippedPlans,
        warnings: result.warnings,
      },
      { headers: noStore },
    );
  } catch (error) {
    return errorResponse(error);
  }
}
