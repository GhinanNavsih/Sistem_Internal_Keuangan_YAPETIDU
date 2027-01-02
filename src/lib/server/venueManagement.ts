import type { firestore } from 'firebase-admin';
import { adminDb } from '@/lib/firebase-admin';
import { classEntriesOn } from '@/lib/classSchedule';
import { HttpError } from '@/lib/server/auth';
import { loadClassSessions, type ClassLoader } from '@/lib/server/classSchedule';
import {
  BOOKING_FIELDS,
  bookingsOn,
  loadSimpelCatalog,
  notificationWrites,
  readRequest,
  SAFE_BOOKING_ID,
} from '@/lib/server/venueReservations';
import {
  SIMPEL_BOOKINGS_COLLECTION,
  SIMPEL_NOTIFICATIONS_COLLECTION,
  SIMPEL_RESERVATION_LOCKS_COLLECTION,
  simpelProjectId,
} from '@/lib/simpel-admin';
import { formatInspectionDate, inspectionLocationLabel } from '@/lib/venueInspection';
import {
  alternativeDates,
  alternativesError,
  approvalNotifications,
  approvalProblems,
  approvedTogether,
  canManageBooking,
  cancellationNotifications,
  cancellationPatch,
  handoverNotifications,
  managementNoteError,
  managementRefusal,
  planHandover,
  rejectionNotifications,
  rejectionPatch,
  rejectionReason,
  resolveRevision,
  REVISION_CONFIRMED_PATCH,
  revisionConfirmedNotifications,
  revisionNotifications,
  revisionPatch,
  toManagedBookingViews,
  validationNotifications,
  WHOLE_REQUEST_ACTIONS,
  type ManagedBookingView,
  type ManagementAction,
  type ManagementActor,
  type ManagementCatalog,
  type ManagementRequest,
} from '@/lib/venueManagement';
import {
  addDays,
  isValidDateString,
  jakartaNow,
  normalizeSimpelBooking,
  RESERVATION_HORIZON_DAYS,
  type NotificationDraft,
  type ScheduleEntry,
  type SimpelBooking,
} from '@/lib/venueReservation';

/**
 * Kelola Reservasi on SIMPEL's database: every booking for the review and
 * handover lists, and the decisions on them. Rules live in
 * `@/lib/venueManagement`; this file only reads, runs the transactions and
 * writes.
 */

type Firestore = firestore.Firestore;
type Transaction = firestore.Transaction;

const MANAGED_FIELDS = [...BOOKING_FIELDS, 'catatanRevisi', 'fasilitasOriginal'];

/** A booking can be a year ahead, and a refusal offers hours in the week after it. */
const lastClassDate = (today: string) => addDays(today, RESERVATION_HORIZON_DAYS + 7);

export async function listManagedBookings(
  db: Firestore,
  viewerRole: string,
  now: Date = new Date(),
  loadClasses: ClassLoader = loadClassSessions,
): Promise<{ bookings: ManagedBookingView[]; catalog: ManagementCatalog; today: string; classesChecked: boolean }> {
  const clock = jakartaNow(now);
  const [catalog, snapshot, classes] = await Promise.all([
    loadSimpelCatalog(db),
    db.collection(SIMPEL_BOOKINGS_COLLECTION).select(...MANAGED_FIELDS).get(),
    loadClasses(clock.date, lastClassDate(clock.date)),
  ]);
  const bookings = snapshot.docs.map((document) => normalizeSimpelBooking(document.id, document.data()));
  return {
    bookings: toManagedBookingViews(bookings, catalog, viewerRole, clock, classes),
    catalog,
    today: clock.date,
    classesChecked: classes !== null,
  };
}

/** The classes of one week for the schedule view; null when SIAKAD did not answer. */
export async function listWeekClasses(
  db: Firestore,
  monday: string,
  loadClasses: ClassLoader = loadClassSessions,
): Promise<ScheduleEntry[] | null> {
  const [{ buildings }, classes] = await Promise.all([loadSimpelCatalog(db), loadClasses(monday, addDays(monday, 6))]);
  if (!classes) return null;
  return Array.from({ length: 7 }, (_, index) => classEntriesOn(classes, buildings, addDays(monday, index))).flat();
}

async function readBookingsOn(db: Firestore, transaction: Transaction, dates: string[]): Promise<SimpelBooking[]> {
  const snapshot = await transaction.get(bookingsOn(db, dates));
  return snapshot.docs.map((document) => normalizeSimpelBooking(document.id, document.data()));
}

export interface ManagementResult {
  /** The booking as it stands after the decision. */
  booking: SimpelBooking;
  /** Every booking the decision changed: more than one only when it covers a whole request. */
  changedIds: string[];
  handoverCompleted: boolean;
}

/**
 * One decision, in one transaction on SIMPEL's database. The booking is re-read
 * inside it, so a decision SIMPEL's staff took a moment ago is respected, and
 * only the fields the decision owns are written. With `wholeRequest` it covers
 * every slot of the request that waits for the same decision: all of them, or
 * none when one is in the way. An approval also takes the lock of each date,
 * the same one a new request takes, so the last free slot or item cannot go to
 * both. Classes come from SIAKAD just before that; if it does not answer, the
 * decision stands without them (the page says so).
 */
export async function performManagementAction(
  db: Firestore,
  actor: ManagementActor,
  action: ManagementAction,
  request: ManagementRequest,
  now: Date = new Date(),
  loadClasses: ClassLoader = loadClassSessions,
): Promise<ManagementResult> {
  if (!SAFE_BOOKING_ID.test(request.bookingId)) throw new HttpError(400, 'ID peminjaman tidak valid.');
  const noteError = managementNoteError(action, request.note);
  if (noteError) throw new HttpError(400, noteError);

  // The catalog changes rarely; reading it outside the transaction keeps locks off SIMPEL's building documents.
  const clock = jakartaNow(now);
  const needsClasses = action === 'approve' || request.alternatives.length > 0;
  const [catalog, sessions] = await Promise.all([
    loadSimpelCatalog(db),
    needsClasses ? loadClasses(clock.date, lastClassDate(clock.date)) : null,
  ]);
  const classesOn = (date: string) => classEntriesOn(sessions ?? [], catalog.buildings, date);
  const bookings = db.collection(SIMPEL_BOOKINGS_COLLECTION);

  return db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(bookings.doc(request.bookingId));
    if (!snapshot.exists) throw new HttpError(404, 'Peminjaman tidak ditemukan di SIMPEL.');
    const booking = normalizeSimpelBooking(snapshot.id, snapshot.data());
    if (!canManageBooking(booking, action, actor.role, clock)) {
      throw new HttpError(409, managementRefusal(booking, action, clock));
    }
    const chosen = request.wholeRequest && WHOLE_REQUEST_ACTIONS.includes(action)
      ? (await readRequest(db, transaction, booking, MANAGED_FIELDS)).filter((slot) => canManageBooking(slot, action, actor.role, clock))
      : [booking];

    const finish = (
      patchOf: (slot: SimpelBooking) => Record<string, unknown>,
      drafts: (updated: SimpelBooking[]) => NotificationDraft[],
    ) => {
      const updated = chosen.map((slot) => {
        const patch = patchOf(slot);
        transaction.update(bookings.doc(slot.id), patch);
        return normalizeSimpelBooking(slot.id, { ...slot, ...patch });
      });
      for (const notification of notificationWrites(drafts(updated), now)) {
        transaction.create(db.collection(SIMPEL_NOTIFICATIONS_COLLECTION).doc(notification.id), notification);
      }
      return {
        booking: updated.find((slot) => slot.id === booking.id) ?? updated[0],
        changedIds: updated.map((slot) => slot.id),
        handoverCompleted: false,
      };
    };

    switch (action) {
      case 'validate':
        return finish(() => ({ status: 'menunggu_biro_umum' }), (updated) => validationNotifications(updated, request.note));

      case 'approve': {
        if (!chosen.every((slot) => isValidDateString(slot.waktu))) throw new HttpError(409, 'Tanggal peminjaman ini tidak valid.');
        const dates = [...new Set(chosen.map((slot) => slot.waktu))].sort();
        const locks = dates.map((date) => db.collection(SIMPEL_RESERVATION_LOCKS_COLLECTION).doc(date));
        await transaction.getAll(...locks);
        const sameDays = await readBookingsOn(db, transaction, dates);
        const held = approvedTogether([...sameDays, ...dates.flatMap(classesOn)], chosen.map((slot) => slot.id));
        const problems = chosen.flatMap((slot) => {
          const messages = approvalProblems(slot, catalog, held, clock).map((problem) => problem.message);
          if (messages.length === 0) return [];
          const where = chosen.length > 1 ? `${inspectionLocationLabel(slot)}, ${formatInspectionDate(slot.waktu)}: ` : '';
          return [where + messages.join(' ')];
        });
        if (problems.length > 0) throw new HttpError(409, problems.join(' '));
        for (const lock of locks) {
          transaction.set(
            lock,
            { waktu: lock.id, lastBookingId: booking.id, updatedAt: now.toISOString() },
            { merge: true },
          );
        }
        return finish(() => ({ status: 'disetujui' }), (updated) => approvalNotifications(updated, actor, request.note));
      }

      case 'reject': {
        if (request.alternatives.length > 0) {
          if (chosen.length > 1) throw new HttpError(400, 'Jadwal lain hanya dapat ditawarkan untuk satu jadwal.');
          const offered = new Set(request.alternatives.map((slot) => slot.waktu));
          const dates = alternativeDates(booking, clock).filter((date) => offered.has(date));
          const sameDays = dates.length > 0 ? await readBookingsOn(db, transaction, dates) : [];
          const held = [...sameDays, ...dates.flatMap(classesOn)];
          const error = alternativesError(booking, request.alternatives, catalog.buildings, held, clock);
          if (error) throw new HttpError(409, error);
        }
        return finish(() => rejectionPatch(request.note, request.alternatives), (updated) =>
          rejectionNotifications(updated, actor, rejectionReason(request.note, request.alternatives)),
        );
      }

      case 'request-revision': {
        const revision = resolveRevision(booking, catalog, request.revision);
        if (!revision.ok) throw new HttpError(400, revision.error);
        return finish(() => revisionPatch(booking, request.note, revision.fasilitas), ([updated]) =>
          revisionNotifications(updated, actor, request.note),
        );
      }

      case 'confirm-revision':
        return finish(() => ({ ...REVISION_CONFIRMED_PATCH }), ([updated]) => revisionConfirmedNotifications(updated, actor));

      case 'cancel':
        return finish(
          (slot) => cancellationPatch(request.note, now.toISOString(), slot.id !== booking.id),
          (updated) => cancellationNotifications(updated, actor, request.note),
        );

      case 'handover': {
        const plan = planHandover(booking, catalog.buildings, request.handedOver, request.completeHandover);
        if (!plan.ok) throw new HttpError(409, plan.error);
        const result = finish(() => plan.patch, ([updated]) => (plan.completed ? handoverNotifications(updated, actor) : []));
        return { ...result, handoverCompleted: plan.completed };
      }
    }
  });
}

const AUDIT_ACTIONS: Record<ManagementAction, string> = {
  validate: 'VENUE_BOOKING_VALIDATED',
  approve: 'VENUE_BOOKING_APPROVED',
  reject: 'VENUE_BOOKING_REJECTED',
  'request-revision': 'VENUE_BOOKING_REVISION_REQUESTED',
  'confirm-revision': 'VENUE_BOOKING_REVISION_CONFIRMED',
  cancel: 'VENUE_BOOKING_CANCELLED',
  handover: 'VENUE_BOOKING_HANDED_OVER',
};

/**
 * Written to SAKU's own `audit_logs` after SIMPEL accepted the decision. A
 * failed audit write is logged, not thrown: the decision already stands, and an
 * error here would invite a duplicate retry.
 */
export async function recordManagementAudit(
  actor: ManagementActor,
  action: ManagementAction,
  request: ManagementRequest,
  result: ManagementResult,
): Promise<void> {
  const { booking } = result;
  try {
    await adminDb.collection('audit_logs').add({
      action: AUDIT_ACTIONS[action],
      actorUid: actor.uid,
      actorEmail: actor.email,
      actorRole: actor.role,
      bookingId: booking.id,
      bookingOwnerUid: booking.sakuUid || null,
      simpelProjectId: simpelProjectId(),
      details: {
        gedung: booking.gedung,
        ruangan: booking.ruangan,
        waktu: booking.waktu,
        jam: booking.jam,
        kegiatan: booking.kegiatan,
        pemohon: booking.pemohon,
        status: booking.status,
        note: request.note || null,
        changedIds: result.changedIds,
        ...(action === 'handover'
          ? { fasilitasDiserahkan: booking.fasilitasDiserahkan ?? [], completed: result.handoverCompleted }
          : {}),
        ...(action === 'request-revision' ? { fasilitasTambahan: booking.fasilitasTambahan } : {}),
      },
      timestamp: new Date().toISOString(),
    });
  } catch (err) {
    console.error('Failed to write venue management audit log:', err);
  }
}
