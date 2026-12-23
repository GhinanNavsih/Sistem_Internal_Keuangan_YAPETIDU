import { NextRequest, NextResponse } from 'next/server';
import {
  errorResponse,
  requireAuthenticatedProfile,
} from '@/lib/server/auth';
import { requireSimpelConfigured, requireVenueBooking } from '@/lib/server/venueAccess';
import { loadVenuePhotos } from '@/lib/server/venueReservations';
import { simpelAdminDb } from '@/lib/simpel-admin';

export const dynamic = 'force-dynamic';

/**
 * The cover photo of every building and room, for the "Di ruangan mana?" step.
 * Separate from the catalog because the photos are the heavy part and rarely
 * change, so the browser may keep the answer for a few minutes.
 */
export async function GET(request: NextRequest) {
  try {
    const actor = await requireAuthenticatedProfile(request);
    requireVenueBooking(actor);
    requireSimpelConfigured();
    return NextResponse.json(await loadVenuePhotos(simpelAdminDb()), {
      headers: { 'Cache-Control': 'private, max-age=300' },
    });
  } catch (error) {
    return errorResponse(error);
  }
}
