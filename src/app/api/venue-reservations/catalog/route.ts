import { NextRequest, NextResponse } from 'next/server';
import {
  errorResponse,
  HttpError,
  requireAuthenticatedProfile,
} from '@/lib/server/auth';
import { classEntriesOn } from '@/lib/classSchedule';
import { loadClassSessions } from '@/lib/server/classSchedule';
import { requireSimpelConfigured, requireVenueBooking } from '@/lib/server/venueAccess';
import { loadBookingsOnDates, loadSimpelCatalog } from '@/lib/server/venueReservations';
import { simpelAdminDb } from '@/lib/simpel-admin';
import {
  getDateRangeList,
  isValidDateString,
  jakartaNow,
  MAX_RESERVATION_SLOTS,
  toScheduleEntry,
  type ScheduleEntry,
} from '@/lib/venueReservation';

export const dynamic = 'force-dynamic';

/**
 * What the reservation form needs: SIMPEL's buildings, rooms and equipment,
 * plus every booking on `?date=YYYY-MM-DD` or multiple dates (`?dates=...` or
 * `?startDate=...&endDate=...`) so the page can show a room's schedule and
 * count remaining equipment with the same rules the server uses. The schedule
 * includes SIAKAD's classes; `classesChecked` is false when SIAKAD did not answer.
 */
export async function GET(request: NextRequest) {
  try {
    const actor = await requireAuthenticatedProfile(request);
    requireVenueBooking(actor);
    requireSimpelConfigured();

    const singleDate = request.nextUrl.searchParams.get('date')?.trim() || '';
    const datesParam = request.nextUrl.searchParams.get('dates')?.trim() || '';
    const startDate = request.nextUrl.searchParams.get('startDate')?.trim() || '';
    const endDate = request.nextUrl.searchParams.get('endDate')?.trim() || '';

    let dates: string[] = [];
    if (datesParam) {
      dates = datesParam.split(',').map((d) => d.trim()).filter(Boolean);
    } else if (startDate && endDate) {
      dates = getDateRangeList(startDate, endDate);
    } else if (singleDate) {
      dates = [singleDate];
    }

    for (const d of dates) {
      if (!isValidDateString(d)) {
        throw new HttpError(400, `Tanggal tidak valid: ${d}`);
      }
    }
    if (dates.length > MAX_RESERVATION_SLOTS) {
      throw new HttpError(400, `Maksimal ${MAX_RESERVATION_SLOTS} tanggal dapat diperiksa sekaligus.`);
    }

    const db = simpelAdminDb();
    const sortedDates = [...dates].sort();
    const [catalog, dayBookings, classes] = await Promise.all([
      loadSimpelCatalog(db),
      dates.length > 0 ? loadBookingsOnDates(db, dates) : Promise.resolve([]),
      dates.length > 0 ? loadClassSessions(sortedDates[0], sortedDates[sortedDates.length - 1]) : Promise.resolve([]),
    ]);
    const schedule: ScheduleEntry[] = [
      ...dayBookings.map(toScheduleEntry),
      ...dates.flatMap((date) => classEntriesOn(classes ?? [], catalog.buildings, date)),
    ];
    const clock = jakartaNow();

    return NextResponse.json({
      buildings: catalog.buildings,
      equipment: catalog.equipment,
      date: dates[0] || singleDate || null,
      dates,
      schedule,
      classesChecked: classes !== null,
      today: clock.date,
      nowMinutes: clock.minutes,
    });
  } catch (error) {
    return errorResponse(error);
  }
}
