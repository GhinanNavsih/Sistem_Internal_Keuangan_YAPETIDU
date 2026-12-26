import { NextRequest, NextResponse } from 'next/server';
import { errorResponse, HttpError, requireAuthenticatedProfile, type AuthenticatedProfile } from '@/lib/server/auth';
import { requireSimpelConfigured, requireVenueManagement } from '@/lib/server/venueAccess';
import { listManagedBookings, performManagementAction, recordManagementAudit } from '@/lib/server/venueManagement';
import { simpelAdminDb } from '@/lib/simpel-admin';
import { isManagementAction, parseManagementRequest, type ManagementActor } from '@/lib/venueManagement';

export const dynamic = 'force-dynamic';

/**
 * Kelola Reservasi: a Kepala SatKer Pekarya runs SIMPEL UNIPDU's venue
 * bookings, whoever made them (the work SIMPEL's approval and handover pages do).
 *
 * GET lists every booking with what may be done to it. POST takes `{ action,
 * bookingId, … }`: `approve`, `reject`, `request-revision`, `confirm-revision`
 * (for an applicant without a SIMPEL account), `cancel` and `handover`;
 * `validate` (a student request still at BAK) is Super Admin only.
 */

async function authorize(request: NextRequest): Promise<AuthenticatedProfile> {
  const actor = await requireAuthenticatedProfile(request);
  requireVenueManagement(actor);
  requireSimpelConfigured();
  return actor;
}

export async function GET(request: NextRequest) {
  try {
    const actor = await authorize(request);
    return NextResponse.json(await listManagedBookings(simpelAdminDb(), actor.role));
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const profile = await authorize(request);
    const actor: ManagementActor = {
      uid: profile.uid,
      name: profile.displayName || profile.email || 'Petugas SAKU',
      role: profile.role,
      email: profile.email,
    };
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    const action = body?.action;
    if (!isManagementAction(action)) throw new HttpError(400, 'Aksi peminjaman tidak dikenal.');

    const input = parseManagementRequest(body);
    const result = await performManagementAction(simpelAdminDb(), actor, action, input);
    await recordManagementAudit(actor, action, input, result);
    return NextResponse.json({
      bookingId: result.booking.id,
      changed: result.changedIds.length,
      handoverCompleted: result.handoverCompleted,
    });
  } catch (error) {
    return errorResponse(error);
  }
}
