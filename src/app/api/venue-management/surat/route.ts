import { NextRequest, NextResponse } from 'next/server';
import { errorResponse, requireAuthenticatedProfile } from '@/lib/server/auth';
import { requireSimpelConfigured, requireVenueManagement } from '@/lib/server/venueAccess';
import { readBookingSurat } from '@/lib/server/venueReservations';
import { simpelAdminDb } from '@/lib/simpel-admin';

export const dynamic = 'force-dynamic';

/** The letter attached to any booking, loaded only when a reviewer opens it (it can be several MB). */
export async function GET(request: NextRequest) {
  try {
    const actor = await requireAuthenticatedProfile(request);
    requireVenueManagement(actor);
    requireSimpelConfigured();
    const bookingId = request.nextUrl.searchParams.get('id')?.trim() || '';
    const { surat } = await readBookingSurat(simpelAdminDb(), bookingId);
    return NextResponse.json({ files: surat.files });
  } catch (error) {
    return errorResponse(error);
  }
}
