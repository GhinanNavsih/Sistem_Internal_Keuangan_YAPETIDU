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
  SAFE_BOOKING_ID,
} from '@/lib/server/venueReservations';
import {
  SIMPEL_BOOKINGS_COLLECTION,
  SIMPEL_NOTIFICATIONS_COLLECTION,
  SIMPEL_RESERVATION_LOCKS_COLLECTION,
  simpelProjectId,
} from '@/lib/simpel-admin';
import {
  alternativeDates,
  alternativesError,
  approvalNotifications,
  approvalProblems,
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

async function readBookingsOn(db: Firestore, transaction: Transaction, waktu: string): Promise<SimpelBooking[]> {
  const snapshot = await transaction.get(bookingsOn(db, waktu));
  return snapshot.docs.map((document) => normalizeSimpelBooking(document.id, document.data()));
}

export interface ManagementResult {
  /** The booking as it stands after the decision. */
  booking: SimpelBooking;
  /** Every booking the decision changed: more than one only when a series is cancelled. */
  changedIds: string[];
  handoverCompleted: boolean;
}

/**
 * One decision, in one transaction on SIMPEL's database. The booking is re-read
 * inside it, so a decision SIMPEL's staff took a moment ago is respected, and
 * only the fields the decision owns are written. An approval also takes the
 * date's lock, the same one a new SAKU reservation takes, so the last free
 * slot or item cannot go to both. Classes come from SIAKAD just before that; if
 * it does not answer, the decision stands without them (the page says so).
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
  const bookingRef = db.collection(SIMPEL_BOOKINGS_COLLECTION).doc(request.bookingId);

  return db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(bookingRef);
    if (!snapshot.exists) throw new HttpError(404, 'Peminjaman tidak ditemukan di SIMPEL.');
    const current = snapshot.data() || {};
    const booking = normalizeSimpelBooking(snapshot.id, current);
    if (!canManageBooking(booking, action, actor.role, clock)) {
      throw new HttpError(409, managementRefusal(booking, action, clock));
    }

    const notify = (drafts: NotificationDraft[]) => {
      for (const notification of notificationWrites(drafts, now)) {
        transaction.create(db.collection(SIMPEL_NOTIFICATIONS_COLLECTION).doc(notification.id), notification);
      }
    };
    const finish = (patch: Record<string, unknown>, drafts: (updated: SimpelBooking) => NotificationDraft[]) => {
      const updated = normalizeSimpelBooking(booking.id, { ...current, ...patch });
      transaction.update(bookingRef, patch);
      notify(drafts(updated));
      return { booking: updated, changedIds: [booking.id], handoverCompleted: false };
    };

    switch (action) {
      case 'validate':
        return finish({ status: 'menunggu_biro_umum' }, (updated) => validationNotifications(updated, request.note));

      case 'approve': {
        if (!isValidDateString(booking.waktu)) throw new HttpError(409, 'Tanggal peminjaman ini tidak valid.');
        const lockRef = db.collection(SIMPEL_RESERVATION_LOCKS_COLLECTION).doc(booking.waktu);
        await transaction.get(lockRef);
        const sameDay = await readBookingsOn(db, transaction, booking.waktu);
        const problems = approvalProblems(booking, catalog, [...sameDay, ...classesOn(booking.waktu)], clock);
        if (problems.length > 0) {
          throw new HttpError(409, problems.map((problem) => problem.message).join(' '));
        }
        transaction.set(
          lockRef,
          { waktu: booking.waktu, lastBookingId: booking.id, updatedAt: now.toISOString() },
          { merge: true },
        );
        return finish({ status: 'disetujui' }, (updated) => approvalNotifications(updated, actor, request.note));
      }

      case 'reject': {
        if (request.alternatives.length > 0) {
          const offered = new Set(request.alternatives.map((slot) => slot.waktu));
          const dates = alternativeDates(booking, clock).filter((date) => offered.has(date));
          const bookings = (await Promise.all(dates.map((date) => readBookingsOn(db, transaction, date)))).flat();
          const held = [...bookings, ...dates.flatMap(classesOn)];
          const error = alternativesError(booking, request.alternatives, catalog.buildings, held, clock);
          if (error) throw new HttpError(409, error);
        }
        return finish(rejectionPatch(request.note, request.alternatives), (updated) =>
          rejectionNotifications(updated, actor, rejectionReason(request.note, request.alternatives)),
        );
      }

      case 'request-revision': {
        const revision = resolveRevision(booking, catalog, request.revision);
        if (!revision.ok) throw new HttpError(400, revision.error);
        return finish(revisionPatch(booking, request.note, revision.fasilitas), (updated) =>
          revisionNotifications(updated, actor, request.note),
        );
      }

      case 'confirm-revision':
        return finish({ ...REVISION_CONFIRMED_PATCH }, (updated) => revisionConfirmedNotifications(updated, actor));

      case 'cancel': {
        const siblings: SimpelBooking[] = [];
        if (request.cancelSeries && booking.sakuGroupId) {
          const group = await transaction.get(
            db
              .collection(SIMPEL_BOOKINGS_COLLECTION)
              .where('sakuGroupId', '==', booking.sakuGroupId)
              .select(...BOOKING_FIELDS),
          );
          for (const document of group.docs) {
            const member = normalizeSimpelBooking(document.id, document.data());
            if (member.id !== booking.id && canManageBooking(member, 'cancel', actor.role, clock)) siblings.push(member);
          }
        }
        const patch = cancellationPatch(request.note, now.toISOString(), false);
        const updated = normalizeSimpelBooking(booking.id, { ...current, ...patch });
        transaction.update(bookingRef, patch);
        for (const sibling of siblings) {
          transaction.update(
            db.collection(SIMPEL_BOOKINGS_COLLECTION).doc(sibling.id),
            cancellationPatch(request.note, now.toISOString(), true),
          );
        }
        const cancelled = [booking, ...siblings];
        notify(cancellationNotifications(updated, actor, request.note, cancelled.map((item) => item.waktu).sort()));
        return { booking: updated, changedIds: cancelled.map((item) => item.id), handoverCompleted: false };
      }

      case 'handover': {
        const plan = planHandover(booking, catalog.buildings, request.handedOver, request.completeHandover);
        if (!plan.ok) throw new HttpError(409, plan.error);
        const result = finish(plan.patch, (updated) => (plan.completed ? handoverNotifications(updated, actor) : []));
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
