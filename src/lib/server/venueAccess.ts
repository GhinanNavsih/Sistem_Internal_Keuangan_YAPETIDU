import { VENUE_MANAGEMENT_ROLES, VENUE_RESERVATION_ROLES } from '@/lib/payroll/roles';
import {
  HttpError,
  requireSatkerHeadLoyalisOrRoles,
  requireSatkerHeadPage,
  type AuthenticatedProfile,
} from '@/lib/server/auth';
import { isSimpelAdminConfigured } from '@/lib/simpel-admin';

/** Who may use the venue routes, so every route asks the same question. */

export function requireSimpelConfigured(): void {
  if (!isSimpelAdminConfigured()) {
    throw new HttpError(
      503,
      'Integrasi SIMPEL UNIPDU belum dikonfigurasi di server. Hubungi administrator sistem.',
    );
  }
}

/**
 * Booking a room: the Reservasi Ruang page (Kepala SatKer Loyalis), or "Buat
 * reservasi" on Kelola Reservasi (Kepala SatKer Pekarya). Each head needs its
 * own page switched on; the check only looks at pages of the caller's role.
 */
export function requireVenueBooking(actor: AuthenticatedProfile): void {
  requireSatkerHeadPage(actor, ['reservasi_ruang', 'kelola_reservasi']);
  requireSatkerHeadLoyalisOrRoles(actor, [...VENUE_RESERVATION_ROLES, ...VENUE_MANAGEMENT_ROLES]);
}

/** Running everyone's bookings: Kelola Reservasi only. */
export function requireVenueManagement(actor: AuthenticatedProfile): void {
  if (!VENUE_MANAGEMENT_ROLES.includes(actor.role)) {
    throw new HttpError(403, 'Kelola Reservasi hanya untuk Kepala SatKer Pekarya.');
  }
  requireSatkerHeadPage(actor, 'kelola_reservasi');
}
