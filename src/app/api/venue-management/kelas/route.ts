import { NextRequest, NextResponse } from 'next/server';
import { errorResponse, HttpError, requireAuthenticatedProfile } from '@/lib/server/auth';
import { requireSimpelConfigured, requireVenueManagement } from '@/lib/server/venueAccess';
import { listWeekClasses } from '@/lib/server/venueManagement';
import { simpelAdminDb } from '@/lib/simpel-admin';
import { mondayOf } from '@/lib/venueManagement';
import { isValidDateString } from '@/lib/venueReservation';

export const dynamic = 'force-dynamic';

/** SIAKAD's classes in the week that starts on `?week=`; `classes` is null when SIAKAD did not answer. */
export async function GET(request: NextRequest) {
  try {
    const actor = await requireAuthenticatedProfile(request);
    requireVenueManagement(actor);
    requireSimpelConfigured();
    const week = request.nextUrl.searchParams.get('week')?.trim() || '';
    if (!isValidDateString(week)) throw new HttpError(400, 'Minggu yang diminta tidak valid.');
    return NextResponse.json({ classes: await listWeekClasses(simpelAdminDb(), mondayOf(week)) });
  } catch (error) {
    return errorResponse(error);
  }
}
