import { randomBytes, randomInt } from 'node:crypto';
import type { firestore } from 'firebase-admin';
import { adminDb } from '@/lib/firebase-admin';
import { classEntriesOn } from '@/lib/classSchedule';
import { HttpError } from '@/lib/server/auth';
import { loadClassSessions, type ClassLoader } from '@/lib/server/classSchedule';
import {
  SIMPEL_BOOKINGS_COLLECTION,
  SIMPEL_BUILDINGS_COLLECTION,
  SIMPEL_EQUIPMENT_COLLECTION,
  SIMPEL_NOTIFICATIONS_COLLECTION,
  SIMPEL_RESERVATION_LOCKS_COLLECTION,
  simpelProjectId,
} from '@/lib/simpel-admin';
import {
  buildSakuBookings,
  buildSimpelNotification,
  buildVenuePhotos,
  byDateAndHours,
  canPerformReservationAction,
  findBuilding,
  isActivePhase,
  isValidDateString,
  jakartaNow,
  jamRange,
  MAX_CANCEL_REASON_LENGTH,
  normalizeSimpelBooking,
  normalizeSimpelBuilding,
  normalizeSimpelEquipment,
  reservationActionNotifications,
  reservationActionPatch,
  reservationActionRefusal,
  reservationCreatedNotifications,
  reservationPhase,
  requestIds,
  requestKey,
  sakuBookingId,
  sakuGroupId,
  slotProblems,
  toReservationView,
  isOwnReservation,
  validateReservationRequest,
  type ListedReservation,
  type NotificationDraft,
  type ReservationAction,
  type ReservationActor,
  type ReservationSlot,
  type SimpelBooking,
  type SimpelBuilding,
  type SimpelEquipment,
  type SlotProblem,
  type VenuePhotos,
  type VenueReservationRequest,
} from '@/lib/venueReservation';
import { formatReservationDate } from '@/lib/venueReservationForm';

/**
 * Reading and writing SIMPEL's database for venue reservations. Every function
 * takes the Firestore handle so the same code runs against SIMPEL, a scratch
 * copy, or the emulator. Rules live in `@/lib/venueReservation`; this file only
 * adds the reads, the transactions and the writes.
 */

type Firestore = firestore.Firestore;

// Bookings can carry a base64 letter of several MB; only read what the rules use.
export const BOOKING_FIELDS = [
  'pemohon',
  'tipePemohon',
  'kontak',
  'gedung',
  'ruangan',
  'waktu',
  'jam',
  'kegiatan',
  'status',
  'fasilitasTambahan',
  'tanggalDibuat',
  'createdByEmail',
  'alasanPenolakan',
  'fasilitasDiserahkan',
  'serahTerimaSelesai',
  'peminjamDiterima',
  'peminjamSiapKembali',
  'source',
  'sakuUid',
  'sakuRole',
  'sakuDisplayName',
  'sakuEventId',
  'autoApproved',
  'createdAt',
  'cancelledBy',
  'cancelledAt',
  'peminjamDiterimaAt',
  'peminjamSiapKembaliAt',
  'sakuGroupId',
  'sakuGroupDates',
  'sakuGroupIndex',
  'sakuGroupTotal',
  'suratName',
  'suratBookingId',
  'siakadOwner',
];

export const SAFE_BOOKING_ID = /^[A-Za-z0-9_-]{1,120}$/;

/**
 * Only SIMPEL's buildings and their room lists, without inventory, equipment,
 * bookings or base64 photos. Used where a page just needs the campus location
 * hierarchy (e.g. facility report submissions).
 */
export async function loadSimpelBuildings(db: Firestore): Promise<SimpelBuilding[]> {
  const buildingSnapshot = await db
    .collection(SIMPEL_BUILDINGS_COLLECTION)
    .select('nama', 'singkatan', 'lokasi', 'ruanganList')
    .get();
  return buildingSnapshot.docs
    .map((document) => normalizeSimpelBuilding(document.id, document.data()))
    .filter((building) => building.nama)
    .sort((left, right) => left.nama.localeCompare(right.nama, 'id'));
}

export async function loadSimpelCatalog(
  db: Firestore,
): Promise<{ buildings: SimpelBuilding[]; equipment: SimpelEquipment[] }> {
  const [buildingSnapshot, equipmentSnapshot] = await Promise.all([
    // Leaves out the building photos, which SIMPEL stores inline as base64.
    db.collection(SIMPEL_BUILDINGS_COLLECTION).select('nama', 'singkatan', 'lokasi', 'ruanganList', 'inventarisList').get(),
    db.collection(SIMPEL_EQUIPMENT_COLLECTION).select('nama', 'kategori', 'totalStok').get(),
  ]);
  const byName = (left: { nama: string }, right: { nama: string }) => left.nama.localeCompare(right.nama, 'id');
  return {
    buildings: buildingSnapshot.docs
      .map((document) => normalizeSimpelBuilding(document.id, document.data()))
      .filter((building) => building.nama)
      .sort(byName),
    equipment: equipmentSnapshot.docs
      .map((document) => normalizeSimpelEquipment(document.id, document.data()))
      .filter((item) => item.nama)
      .sort(byName),
  };
}

/**
 * The cover photo of every building and room. Kept apart from the catalog: the
 * catalog is reloaded whenever the date changes, and the photos (embedded in
 * SIMPEL's documents) are the heavy part, so the form fetches them once.
 */
export async function loadVenuePhotos(db: Firestore): Promise<VenuePhotos> {
  const snapshot = await db
    .collection(SIMPEL_BUILDINGS_COLLECTION)
    .select('nama', 'singkatan', 'imageUrl', 'images', 'ruanganList')
    .get();
  return buildVenuePhotos(snapshot.docs.map((document) => ({ id: document.id, data: document.data() })));
}

/** Every booking on these dates: at most 30, Firestore's limit for one `in` query. */
export function bookingsOn(db: Firestore, dates: string[]) {
  return db
    .collection(SIMPEL_BOOKINGS_COLLECTION)
    .where('waktu', 'in', dates)
    .select(...BOOKING_FIELDS);
}

export async function loadBookingsOnDates(db: Firestore, dates: string[]): Promise<SimpelBooking[]> {
  const uniqueDates = Array.from(new Set(dates.filter(isValidDateString)));
  if (uniqueDates.length === 0) return [];
  const snapshot = await bookingsOn(db, uniqueDates).get();
  return snapshot.docs.map((document) => normalizeSimpelBooking(document.id, document.data()));
}

/** A Kepala SatKer sees their own reservations and everyone else's active reservations; Super Admin sees all SAKU bookings and all active reservations. */
export async function listReservations(
  db: Firestore,
  caller: Pick<ReservationActor, 'uid' | 'role' | 'peerUids'>,
): Promise<ListedReservation[]> {
  const [snapshot, places] = await Promise.all([
    db.collection(SIMPEL_BOOKINGS_COLLECTION).select(...BOOKING_FIELDS).get(),
    db.collection(SIMPEL_BUILDINGS_COLLECTION).select('nama', 'singkatan', 'lokasi').get(),
  ]);

  const allBookings = snapshot.docs.map((document) => normalizeSimpelBooking(document.id, document.data()));
  const buildings = places.docs.map((document) => normalizeSimpelBuilding(document.id, document.data()));
  const requests = requestIds(allBookings);

  const visibleBookings = allBookings.filter((booking) => {
    const isCallerOwner = isOwnReservation(booking.sakuUid, caller);
    const active = isActivePhase(reservationPhase(booking));

    // Show all active reservations across the university
    if (active) return true;
    // Show caller's own historical reservations
    if (isCallerOwner) return true;
    // Super admin sees all historical SAKU reservations
    if (caller.role === 'super_admin' && booking.source === 'saku') return true;

    return false;
  });

  return visibleBookings
    .sort(
      (left, right) =>
        right.waktu.localeCompare(left.waktu) || jamRange(right.jam).start - jamRange(left.jam).start,
    )
    .map((booking) => ({
      ...toReservationView(booking, caller.role, caller.uid, undefined, caller.peerUids),
      requestId: requests.get(booking.id) ?? booking.id,
      lokasi: findBuilding(buildings, booking.gedung)?.lokasi ?? '',
    }));
}

export function notificationWrites(drafts: NotificationDraft[], now: Date) {
  // One millisecond apart so ids never collide within a batch.
  return drafts.map((draft, index) => buildSimpelNotification(draft, new Date(now.getTime() + index), randomInt(1000)));
}

/** What a refusal says: every slot in the way, by its number in the form. */
function refusalText(slots: ReservationSlot[], problems: (SlotProblem | null)[]): string | null {
  const several = slots.length > 1;
  const lines = slots.flatMap(({ room, waktu }, index) => {
    const where = `${room.nama}, ${formatReservationDate(waktu)}`;
    const problem = problems[index];
    return problem ? [`${several ? `Jadwal ${index + 1} (${where})` : where}: ${problem.text}`] : [];
  });
  if (lines.length === 0) return null;
  return (several ? `${lines.length} dari ${slots.length} jadwal belum bisa dipesan. ` : '') + lines.join(' ');
}

/**
 * Stores a request as one booking per slot: all of them, or none when any slot
 * is taken. SIMPEL and Siakad take the same lock per date before they check the
 * schedule, so two requests for one date wait for each other, whichever app
 * they come from. SIAKAD's class schedule is asked first; when it cannot be
 * read the booking goes on.
 */
export async function createReservation(
  db: Firestore,
  caller: ReservationActor,
  request: VenueReservationRequest,
  now: Date = new Date(),
  loadClasses: ClassLoader = loadClassSessions,
): Promise<SimpelBooking[]> {
  const clock = jakartaNow(now);
  // The catalog changes rarely, so it is read outside the transaction to avoid
  // holding locks on SIMPEL's building documents.
  const catalog = await loadSimpelCatalog(db);
  const validation = validateReservationRequest(request, catalog, clock);
  if (!validation.ok) throw new HttpError(400, validation.error);
  const reservation = validation.value;
  const { slots } = reservation;

  // In date order, so two requests cannot each hold a lock the other needs.
  const dates = [...new Set(slots.map((slot) => slot.waktu))].sort();
  const classes = (await loadClasses(dates[0], dates[dates.length - 1])) ?? [];
  const lessons = dates.flatMap((date) => classEntriesOn(classes, catalog.buildings, date));

  const suffix = () => randomBytes(3).toString('hex');
  const created = buildSakuBookings({
    ids: slots.map((_, index) => sakuBookingId(now.getTime() + index, suffix())),
    groupId: sakuGroupId(now.getTime(), suffix()),
    reservation,
    actor: caller,
    nowIso: now.toISOString(),
    today: clock.date,
  });
  const notifications = notificationWrites(reservationCreatedNotifications(created), now);
  const bookings = db.collection(SIMPEL_BOOKINGS_COLLECTION);
  const locks = dates.map((date) => db.collection(SIMPEL_RESERVATION_LOCKS_COLLECTION).doc(date));

  await db.runTransaction(async (transaction) => {
    await transaction.getAll(...locks);
    const sameDays = await transaction.get(bookingsOn(db, dates));
    const held = sameDays.docs.map((document) => normalizeSimpelBooking(document.id, document.data()));

    const refusal = refusalText(
      slots,
      slotProblems(slots, reservation.fasilitasTambahan, catalog, [...held, ...lessons]),
    );
    if (refusal) throw new HttpError(409, refusal);

    for (const booking of created) transaction.create(bookings.doc(booking.id), booking);
    for (const lock of locks) {
      transaction.set(
        lock,
        { waktu: lock.id, lastBookingId: created[0].id, updatedAt: now.toISOString() },
        { merge: true },
      );
    }
    for (const notification of notifications) {
      transaction.create(db.collection(SIMPEL_NOTIFICATIONS_COLLECTION).doc(notification.id), notification);
    }
  });

  return created;
}

/** Every slot of a booking's request, in date order; just the booking when it stands alone. */
export async function readRequest(
  db: Firestore,
  transaction: firestore.Transaction,
  booking: SimpelBooking,
  fields: string[] = BOOKING_FIELDS,
): Promise<SimpelBooking[]> {
  if (!booking.sakuGroupId) return [booking];
  const group = await transaction.get(
    db.collection(SIMPEL_BOOKINGS_COLLECTION).where('sakuGroupId', '==', booking.sakuGroupId).select(...fields),
  );
  return group.docs
    .map((document) => normalizeSimpelBooking(document.id, document.data()))
    .filter((member) => requestKey(member) === requestKey(booking))
    .sort(byDateAndHours);
}

/**
 * Cancel, confirm receipt, or report ready-to-return. Reads the booking inside
 * the transaction, so a handover Pekarya recorded a moment ago is respected,
 * and writes only the fields the action owns.
 * `wholeRequest` cancels every slot of the request that can still be cancelled.
 * Returns the bookings it changed.
 */
export async function performReservationAction(
  db: Firestore,
  caller: Pick<ReservationActor, 'uid' | 'role' | 'peerUids'>,
  bookingId: string,
  action: ReservationAction,
  options: { cancelReason?: string; wholeRequest?: boolean } = {},
  now: Date = new Date(),
): Promise<SimpelBooking[]> {
  if (!SAFE_BOOKING_ID.test(bookingId)) throw new HttpError(400, 'ID reservasi tidak valid.');
  const cancelReason = options.cancelReason?.trim() || undefined;
  if (cancelReason && cancelReason.length > MAX_CANCEL_REASON_LENGTH) {
    throw new HttpError(400, `Alasan pembatalan maksimal ${MAX_CANCEL_REASON_LENGTH} karakter.`);
  }
  if (cancelReason && /[<>]/.test(cancelReason)) {
    throw new HttpError(400, 'Alasan pembatalan tidak boleh memuat tanda < atau >.');
  }

  const bookings = db.collection(SIMPEL_BOOKINGS_COLLECTION);
  return db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(bookings.doc(bookingId));
    if (!snapshot.exists) throw new HttpError(404, 'Reservasi tidak ditemukan.');
    const booking = normalizeSimpelBooking(snapshot.id, snapshot.data());

    if (booking.source !== 'saku') {
      throw new HttpError(403, 'Peminjaman ini tidak dibuat dari SAKU. Kelola melalui SIMPEL.');
    }
    const isOwner = isOwnReservation(booking.sakuUid, caller);
    if (!isOwner && caller.role !== 'super_admin') {
      throw new HttpError(403, 'Reservasi ini bukan milik SatKer Anda.');
    }

    const chosen = action === 'cancel' && options.wholeRequest ? await readRequest(db, transaction, booking) : [booking];
    const today = jakartaNow(now).date;
    const open = chosen.filter((member) => canPerformReservationAction(member, action, today));
    if (open.length === 0) throw new HttpError(409, reservationActionRefusal(booking, action, today));

    const patch = reservationActionPatch(action, {
      nowIso: now.toISOString(),
      cancelReason,
      cancelledByAdmin: !isOwner,
    });
    const updated = open.map((member) => normalizeSimpelBooking(member.id, { ...member, ...patch }));
    for (const member of open) transaction.update(bookings.doc(member.id), patch);
    for (const notification of notificationWrites(reservationActionNotifications(updated, action), now)) {
      transaction.create(db.collection(SIMPEL_NOTIFICATIONS_COLLECTION).doc(notification.id), notification);
    }
    return updated;
  });
}

const AUDIT_ACTIONS: Record<ReservationAction | 'create', string> = {
  create: 'VENUE_RESERVATION_CREATED',
  cancel: 'VENUE_RESERVATION_CANCELLED',
  'confirm-receipt': 'VENUE_RESERVATION_RECEIPT_CONFIRMED',
  'ready-return': 'VENUE_RESERVATION_READY_TO_RETURN',
};

/**
 * Written to SAKU's own `audit_logs` after SIMPEL accepted the change. A failed
 * audit write is logged, not thrown: the reservation already exists, and an
 * error here would invite a duplicate retry.
 */
export async function recordReservationAudit(
  caller: ReservationActor,
  action: ReservationAction | 'create',
  booking: SimpelBooking,
): Promise<void> {
  try {
    await adminDb.collection('audit_logs').add({
      action: AUDIT_ACTIONS[action],
      actorUid: caller.uid,
      actorEmail: caller.email,
      actorRole: caller.role,
      bookingId: booking.id,
      bookingOwnerUid: booking.sakuUid || null,
      simpelProjectId: simpelProjectId(),
      details: {
        gedung: booking.gedung,
        ruangan: booking.ruangan,
        waktu: booking.waktu,
        jam: booking.jam,
        kegiatan: booking.kegiatan,
        status: booking.status,
      },
      timestamp: new Date().toISOString(),
    });
  } catch (err) {
    console.error('Failed to write venue reservation audit log:', err);
  }
}

export interface BookingSurat {
  suratName: string | null;
  suratBase64: string | null;
  files: Array<{ name: string; base64: string }>;
}

/** The letter attached to a booking. The caller must already have checked who is asking. */
export async function readBookingSurat(
  db: Firestore,
  bookingId: string,
): Promise<{ surat: BookingSurat; sakuUid: unknown }> {
  if (!SAFE_BOOKING_ID.test(bookingId)) {
    throw new HttpError(400, 'ID reservasi tidak valid.');
  }
  const bookings = db.collection(SIMPEL_BOOKINGS_COLLECTION);
  const snapshot = await bookings.doc(bookingId).get();
  if (!snapshot.exists) {
    throw new HttpError(404, 'Reservasi tidak ditemukan di SIMPEL.');
  }
  let data = snapshot.data() || {};
  const booking = normalizeSimpelBooking(bookingId, data);
  // A request stores its letter once, with one of its slots.
  if (booking.suratBookingId && SAFE_BOOKING_ID.test(booking.suratBookingId)) {
    const holder = await bookings.doc(booking.suratBookingId).get();
    if (holder.exists && requestKey(normalizeSimpelBooking(holder.id, holder.data())) === requestKey(booking)) {
      data = holder.data() || {};
    }
  }
  const rawFiles = Array.isArray(data.suratFiles) ? data.suratFiles : [];
  const files: Array<{ name: string; base64: string }> = rawFiles.length > 0
    ? rawFiles
        // The first file's content is `suratBase64`; older bookings hold it in both places.
        .map((f, index) => ({ name: f?.name, base64: f?.base64 ?? (index === 0 ? data.suratBase64 : undefined) }))
        .filter((f) => typeof f.name === 'string' && typeof f.base64 === 'string')
    : typeof data.suratBase64 === 'string' && data.suratBase64
      ? [{ name: typeof data.suratName === 'string' && data.suratName ? data.suratName : 'Berkas SK', base64: data.suratBase64 }]
      : [];

  return {
    surat: {
      suratName: typeof data.suratName === 'string' ? data.suratName : null,
      suratBase64: typeof data.suratBase64 === 'string' ? data.suratBase64 : null,
      files,
    },
    sakuUid: booking.sakuUid,
  };
}

export async function loadBookingSurat(
  db: Firestore,
  caller: ReservationActor,
  bookingId: string,
): Promise<BookingSurat> {
  const { surat, sakuUid } = await readBookingSurat(db, bookingId);
  if (!isOwnReservation(sakuUid, caller) && caller.role !== 'super_admin') {
    throw new HttpError(403, 'Anda tidak memiliki akses untuk melihat dokumen reservasi ini.');
  }
  return surat;
}
