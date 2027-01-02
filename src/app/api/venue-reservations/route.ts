import { NextRequest, NextResponse } from 'next/server';
import { adminDb } from '@/lib/firebase-admin';
import {
  errorResponse,
  HttpError,
  requireAuthenticatedProfile,
  type AuthenticatedProfile,
} from '@/lib/server/auth';
import { requireSimpelConfigured, requireVenueBooking } from '@/lib/server/venueAccess';
import { saveReservationContact } from '@/lib/server/venueContact';
import { satkerPeerUids } from '@/lib/server/satkerMaster';
import {
  createReservation,
  listReservations,
  performReservationAction,
  recordReservationAudit,
} from '@/lib/server/venueReservations';
import { simpelAdminDb } from '@/lib/simpel-admin';
import {
  isReservationAction,
  parseReservationRequest,
  toReservationView,
  type ReservationActor,
  type SimpelBooking,
} from '@/lib/venueReservation';

export const dynamic = 'force-dynamic';

/**
 * Venue reservations in SIMPEL UNIPDU, made from SAKU.
 *
 * GET lists the caller's reservations (Super Admin: every one made through
 * SAKU). POST takes `{ action }`: `create` books one or more `slots` (a room, a
 * date and hours each), approved immediately when all of them are free;
 * `cancel`, `confirm-receipt` and `ready-return` move an existing reservation
 * along, owner or Super Admin only. `cancel` with `wholeRequest` covers every
 * slot of the request.
 */

async function authorize(request: NextRequest): Promise<AuthenticatedProfile> {
  const actor = await requireAuthenticatedProfile(request);
  requireVenueBooking(actor);
  requireSimpelConfigured();
  return actor;
}

/** The caller, with the accounts of its SatKer: their reservations count as its own. */
async function reservationActor(actor: AuthenticatedProfile): Promise<ReservationActor> {
  return {
    uid: actor.uid, role: actor.role, email: actor.email, displayName: actor.displayName,
    peerUids: await satkerPeerUids(actor),
  };
}

export async function GET(request: NextRequest) {
  try {
    const actor = await authorize(request);
    const reservations = await listReservations(simpelAdminDb(), await reservationActor(actor));
    return NextResponse.json({ reservations, viewerRole: actor.role });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const actor = await authorize(request);
    const caller = await reservationActor(actor);
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    const action = typeof body?.action === 'string' ? body.action : '';
    const db = simpelAdminDb();
    const views = (bookings: SimpelBooking[]) =>
      bookings.map((booking) => toReservationView(booking, caller.role, caller.uid, undefined, caller.peerUids));

    if (action === 'create') {
      const bookings = await createReservation(db, caller, parseReservationRequest(body));
      await Promise.all(bookings.map((booking) => recordReservationAudit(caller, 'create', booking)));
      // Next time the form starts with this number, on any device.
      await saveReservationContact(adminDb, caller.uid, { phone: bookings[0].kontak, pemohon: bookings[0].pemohon });
      const reservations = views(bookings);
      // `reservation` is what pages opened before requests could hold several slots read.
      return NextResponse.json({ reservation: reservations[0], reservations }, { status: 201 });
    }

    if (isReservationAction(action)) {
      const bookingId = typeof body?.bookingId === 'string' ? body.bookingId.trim() : '';
      const cancelReason = typeof body?.reason === 'string' ? body.reason : undefined;
      // `cancelGroup` is what pages opened before this name still send.
      const wholeRequest = body?.wholeRequest === true || body?.cancelGroup === true;
      const bookings = await performReservationAction(db, caller, bookingId, action, { cancelReason, wholeRequest });
      await Promise.all(bookings.map((booking) => recordReservationAudit(caller, action, booking)));
      return NextResponse.json({ reservations: views(bookings) });
    }

    throw new HttpError(400, 'Aksi reservasi tidak dikenal.');
  } catch (error) {
    return errorResponse(error);
  }
}
