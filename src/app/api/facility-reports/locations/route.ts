import { NextRequest, NextResponse } from 'next/server';
import {
  canSubmitFacilityReport,
  type FacilityLocationBuilding,
} from '@/lib/facilityReports';
import {
  errorResponse,
  HttpError,
  requireAuthenticatedProfile,
} from '@/lib/server/auth';
import { loadSimpelBuildings } from '@/lib/server/venueReservations';
import { isSimpelAdminConfigured, simpelAdminDb } from '@/lib/simpel-admin';

export const dynamic = 'force-dynamic';

/**
 * Campus buildings and rooms from SIMPEL for the facility report submission
 * form's cascading dropdown. Deliberately excludes bookings, equipment stock,
 * SIAKAD class schedules, and base64 venue photos.
 */
export async function GET(request: NextRequest) {
  try {
    const actor = await requireAuthenticatedProfile(request);
    if (!canSubmitFacilityReport(actor) && actor.role !== 'super_admin') {
      throw new HttpError(403, 'Anda tidak memiliki akses untuk melaporkan kondisi fasilitas.');
    }

    if (!isSimpelAdminConfigured()) {
      return NextResponse.json({ buildings: [], available: false });
    }

    const rawBuildings = await loadSimpelBuildings(simpelAdminDb());
    const buildings: FacilityLocationBuilding[] = rawBuildings.map((building) => ({
      id: building.id,
      nama: building.nama,
      singkatan: building.singkatan,
      lokasi: building.lokasi,
      ruanganList: building.ruanganList.map((room) => ({
        nama: room.nama,
        lantai: room.lantai,
        kapasitas: room.kapasitas,
        status: room.status,
      })),
    }));

    return NextResponse.json(
      { buildings, available: true },
      { headers: { 'Cache-Control': 'private, max-age=300' } },
    );
  } catch (error) {
    return errorResponse(error);
  }
}
