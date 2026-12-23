import { NextRequest, NextResponse } from 'next/server';
import {
  errorResponse,
  HttpError,
  requireAuthenticatedProfile,
  type AuthenticatedProfile,
} from '@/lib/server/auth';
import { requireSimpelConfigured, requireVenueBooking } from '@/lib/server/venueAccess';
import { loadBookingSurat } from '@/lib/server/venueReservations';
import { satkerPeerUids } from '@/lib/server/satkerMaster';
import { simpelAdminDb } from '@/lib/simpel-admin';
import type { ReservationActor } from '@/lib/venueReservation';

export const dynamic = 'force-dynamic';

async function reservationActor(actor: AuthenticatedProfile): Promise<ReservationActor> {
  return {
    uid: actor.uid, role: actor.role, email: actor.email, displayName: actor.displayName,
    peerUids: await satkerPeerUids(actor),
  };
}

/**
 * Loads the attached booking confirmation letter (surat/SK) for a single booking on demand.
 */
export async function GET(request: NextRequest) {
  try {
    const actor = await requireAuthenticatedProfile(request);
    requireVenueBooking(actor);
    requireSimpelConfigured();
    const bookingId = request.nextUrl.searchParams.get('id') || '';
    if (!bookingId) {
      throw new HttpError(400, 'Parameter id reservasi wajib disertakan.');
    }
    const surat = await loadBookingSurat(simpelAdminDb(), await reservationActor(actor), bookingId);
    return NextResponse.json(surat);
  } catch (error) {
    return errorResponse(error);
  }
}
