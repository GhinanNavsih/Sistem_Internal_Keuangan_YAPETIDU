/**
 * Kelola Reservasi: a Kepala SatKer Pekarya runs the campus venue bookings the
 * way Biro Umum does in SIMPEL UNIPDU. A port of SIMPEL's "Persetujuan
 * Peminjaman" and "Penyerahan Fasilitas" pages (`src/app/dashboard/peminjaman`
 * and `penyerahan` in the simpel-unipdu repo): approve, reject with other free
 * hours, ask for an equipment revision, cancel an approved booking, and record
 * the handover of keys and equipment.
 *
 * The data stays SIMPEL's: every action writes the same fields SIMPEL's own
 * pages write, so either app can take the next step. Differences, all on the
 * safe side: a request whose hours have passed cannot be approved, a clash (with
 * a booking or a class in SIAKAD) is refused instead of leaving it to the
 * reviewer, and other free hours are never
 * in the past.
 *
 * Firebase-free: shared by the API route and the page, and unit-tested.
 */

import { CLASS_SCHEDULE_UNAVAILABLE, CLASS_STATUS, classEntriesOn, type ClassSession } from '@/lib/classSchedule';
import { isBookingEnded } from '@/lib/venueInspection';
import {
  activityName,
  addDays,
  bookingDetails,
  bookingNumbers,
  buildSimpelEmailHtml,
  describeShortages,
  findBuilding,
  findEquipmentShortages,
  combinedFixtures,
  findRooms,
  findRoomConflicts,
  formatFacility,
  handoverStarted,
  isGuestBooking,
  isValidDateString,
  isWholeBuilding,
  jakartaNow,
  jamRange,
  MAX_EQUIPMENT_LINES,
  parseFacility,
  requestIds,
  SIMPEL_BIRO_UMUM_EMAIL,
  SIMPEL_FIELD_STAFF_EMAIL,
  slotCaption,
  textFieldError,
  type BookingSlot,
  type NotificationDraft,
  type ScheduleEntry,
  type SimpelBooking,
  type SimpelBuilding,
  type SimpelEquipment,
  type SlotRequest,
} from '@/lib/venueReservation';

export const VENUE_MANAGEMENT_PATH = '/dashboard/kelola-reservasi';

export function isVenueManagementPath(pathname: string): boolean {
  return pathname === VENUE_MANAGEMENT_PATH || pathname.startsWith(`${VENUE_MANAGEMENT_PATH}/`);
}

export const MAX_REVIEW_NOTE_LENGTH = 500;
const MAX_REVISION_UNITS = 100_000;
const DEFAULT_APPROVAL_NOTE = 'Dokumen lengkap dan sesuai.';
const SAKU_EMAIL_FOOTER =
  'Email ini dikirim otomatis oleh Sistem SIMPEL UNIPDU dari pengelolaan reservasi melalui aplikasi SAKU. Mohon tidak membalas email ini.';

export type CampusClock = { date: string; minutes: number };

export interface ManagementCatalog {
  buildings: SimpelBuilding[];
  equipment: SimpelEquipment[];
}

// ─── Where a booking stands ─────────────────────────────────────────────────

const PENDING_STATUSES: readonly string[] = [
  'menunggu_bak',
  'menunggu_biro_umum',
  'menunggu_konfirmasi_mhs',
  'direvisi_mhs',
];

/** The two statuses that wait for Biro Umum's (here: the Kepala SatKer's) decision. */
const REVIEWABLE_STATUSES: readonly string[] = ['menunggu_biro_umum', 'direvisi_mhs'];

export const MANAGED_TABS = ['menunggu', 'disetujui', 'selesai', 'ditolak'] as const;
export type ManagedTab = (typeof MANAGED_TABS)[number];

/** SIMPEL's list tabs: an approved booking whose hours have passed counts as finished. */
export function managedTab(
  booking: Pick<SimpelBooking, 'status' | 'waktu' | 'jam' | 'sakuGroupDates'>,
  clock: CampusClock = jakartaNow(),
): ManagedTab {
  if (PENDING_STATUSES.includes(booking.status)) return 'menunggu';
  if (booking.status === 'selesai' || booking.status === 'dikembalikan') return 'selesai';
  if (booking.status === 'disetujui') return isBookingEnded(booking, clock) ? 'selesai' : 'disetujui';
  return 'ditolak';
}

export interface ManagedStatus {
  tone: 'success' | 'warning' | 'danger' | 'neutral';
  label: string;
  detail?: string;
}

/** Port of SIMPEL's `bookingStatus`: the approval state plus, once approved, the handover stage. */
export function managedStatus(booking: SimpelBooking, clock: CampusClock = jakartaNow()): ManagedStatus {
  switch (booking.status) {
    case 'menunggu_bak':
      return { tone: 'warning', label: 'Menunggu BAK' };
    case 'menunggu_biro_umum':
      return { tone: 'warning', label: 'Menunggu persetujuan' };
    case 'menunggu_konfirmasi_mhs':
      return { tone: 'warning', label: 'Revisi', detail: 'Menunggu konfirmasi pemohon' };
    case 'direvisi_mhs':
      return { tone: 'warning', label: 'Menunggu persetujuan', detail: 'Revisi dikonfirmasi pemohon' };
    case 'disetujui':
      if (isBookingEnded(booking, clock)) return { tone: 'neutral', label: 'Selesai' };
      if (!booking.serahTerimaSelesai) {
        const started = Boolean(booking.fasilitasDiserahkan?.length);
        return { tone: 'success', label: 'Disetujui', detail: started ? 'Sebagian diserahkan' : 'Menunggu penyerahan' };
      }
      if (!booking.peminjamDiterima) return { tone: 'success', label: 'Disetujui', detail: 'Fasilitas diserahkan' };
      if (!booking.peminjamSiapKembali) return { tone: 'success', label: 'Disetujui', detail: 'Sedang dipakai' };
      return { tone: 'success', label: 'Disetujui', detail: 'Menunggu pengembalian' };
    case 'selesai':
    case 'dikembalikan':
      return { tone: 'neutral', label: 'Selesai' };
    default:
      return booking.cancelledBy ? { tone: 'neutral', label: 'Dibatalkan' } : { tone: 'danger', label: 'Ditolak' };
  }
}

/** Whether this day's own hours have passed, whatever the rest of a multi-day series does. */
function hoursPassed(booking: Pick<SimpelBooking, 'waktu' | 'jam'>, clock: CampusClock): boolean {
  return isBookingEnded({ waktu: booking.waktu, jam: booking.jam }, clock);
}

/** SIMPEL's handover queue: approved, not handed over yet, not over. */
export function awaitsHandover(booking: SimpelBooking, clock: CampusClock = jakartaNow()): boolean {
  return booking.status === 'disetujui' && !booking.serahTerimaSelesai && !isBookingEnded(booking, clock);
}

// ─── Who may do what ────────────────────────────────────────────────────────

export const MANAGEMENT_ACTIONS = ['validate', 'approve', 'reject', 'request-revision', 'confirm-revision', 'cancel', 'handover'] as const;
export type ManagementAction = (typeof MANAGEMENT_ACTIONS)[number];

export function isManagementAction(value: unknown): value is ManagementAction {
  return typeof value === 'string' && (MANAGEMENT_ACTIONS as readonly string[]).includes(value);
}

/** Decisions that can cover every slot of a request at once. Equipment and keys are settled per place and date. */
export const WHOLE_REQUEST_ACTIONS: readonly ManagementAction[] = ['validate', 'approve', 'reject', 'cancel'];

/**
 * The buttons SIMPEL shows Biro Umum. A student request still waiting for BAK
 * is BAK's to validate or refuse, which in SAKU is Super Admin. An applicant
 * without an account cannot answer a revision in SIMPEL, so the reviewer records
 * their answer ("Pemohon setuju", or a refusal).
 */
export function canManageBooking(
  booking: SimpelBooking,
  action: ManagementAction,
  viewerRole: string,
  clock: CampusClock = jakartaNow(),
): boolean {
  const { status } = booking;
  const waitsForBak = status === 'menunggu_bak';
  const waitsForGuest = status === 'menunggu_konfirmasi_mhs' && isGuestBooking(booking);
  switch (action) {
    case 'validate':
      return waitsForBak && viewerRole === 'super_admin' && !hoursPassed(booking, clock);
    case 'approve':
      return REVIEWABLE_STATUSES.includes(status) && !hoursPassed(booking, clock);
    case 'reject':
      return REVIEWABLE_STATUSES.includes(status) || waitsForGuest || (waitsForBak && viewerRole === 'super_admin');
    case 'request-revision':
      return status === 'menunggu_biro_umum' && !hoursPassed(booking, clock);
    case 'confirm-revision':
      return waitsForGuest && !hoursPassed(booking, clock);
    case 'cancel':
      return status === 'disetujui' && !handoverStarted(booking) && !hoursPassed(booking, clock);
    case 'handover':
      return awaitsHandover(booking, clock);
  }
}

export function allowedManagementActions(
  booking: SimpelBooking,
  viewerRole: string,
  clock: CampusClock = jakartaNow(),
): ManagementAction[] {
  return MANAGEMENT_ACTIONS.filter((action) => canManageBooking(booking, action, viewerRole, clock));
}

/** Why an action was refused, for the 409 answer. */
export function managementRefusal(
  booking: SimpelBooking,
  action: ManagementAction,
  clock: CampusClock = jakartaNow(),
): string {
  const { status } = booking;
  if (status === 'menunggu_bak' && action !== 'validate') {
    return 'Pengajuan ini masih menunggu validasi BAK.';
  }
  if (action === 'cancel' && status === 'disetujui' && handoverStarted(booking)) {
    return 'Penyerahan sudah dimulai, jadi peminjaman ini tidak dapat dibatalkan.';
  }
  if (action === 'handover' && booking.serahTerimaSelesai) {
    return 'Penyerahan peminjaman ini sudah selesai.';
  }
  if (hoursPassed(booking, clock) && (PENDING_STATUSES.includes(status) || status === 'disetujui')) {
    return 'Waktu kegiatan ini sudah lewat.';
  }
  const { label, detail } = managedStatus(booking, clock);
  return `Status peminjaman ini sudah berubah: ${(detail ? `${label} (${detail})` : label).toLowerCase()}.`;
}

// ─── Clashes and other free hours ───────────────────────────────────────────

function slotRequest(
  booking: Pick<SimpelBooking, 'waktu' | 'jam' | 'gedung' | 'ruangan'>,
  buildings: SimpelBuilding[],
): SlotRequest {
  return {
    waktu: booking.waktu,
    jam: booking.jam,
    building: findBuilding(buildings, booking.gedung) ?? { nama: booking.gedung, singkatan: '' },
    ruangan: booking.ruangan,
  };
}

export interface BookingProblem {
  /** For the list row, e.g. "Ruangan bentrok". */
  short: string;
  /** For the detail view and the server's refusal. */
  message: string;
}

/**
 * What stands in the way of approving a request: hours already passed, a class
 * in the room, a room already given to an approved booking, or equipment that is
 * out. `bookings` is that day's bookings with its classes (`classEntriesOn`). As in SIMPEL,
 * other pending requests do not block: approving one of them is the decision.
 */
export function approvalProblems(
  booking: BookingSlot,
  catalog: ManagementCatalog,
  bookings: readonly (BookingSlot & { kegiatan?: string })[],
  clock: CampusClock = jakartaNow(),
): BookingProblem[] {
  if (!isValidDateString(booking.waktu)) {
    return [{ short: 'Tanggal tidak valid', message: 'Tanggal peminjaman ini tidak valid.' }];
  }
  if (hoursPassed(booking, clock)) {
    return [{ short: 'Waktu sudah lewat', message: 'Waktu kegiatan ini sudah lewat.' }];
  }
  const problems = classProblems(booking, catalog.buildings, bookings);
  const approved = bookings.filter((other) => other.status === 'disetujui');
  const conflicts = findRoomConflicts(approved, slotRequest(booking, catalog.buildings), booking.id);
  if (conflicts.length > 0) {
    const place = isWholeBuilding(booking.ruangan) ? 'Gedung' : 'Ruangan';
    const taken = conflicts.map((other) => `${other.kegiatan || 'kegiatan lain'} (${other.jam})`).join('; ');
    problems.push({ short: `${place} bentrok`, message: `${place} sudah dipakai: ${taken}.` });
  }
  const shortages = findEquipmentShortages(
    {
      buildings: catalog.buildings,
      equipment: catalog.equipment,
      bookings: approved,
      waktu: booking.waktu,
      jam: booking.jam,
      gedung: booking.gedung,
      ruangan: booking.ruangan,
      excludeId: booking.id,
    },
    booking.fasilitasTambahan,
  );
  if (shortages.length > 0) {
    problems.push({ short: 'Stok kurang', message: `Stok fasilitas tidak cukup: ${describeShortages(shortages)}.` });
  }
  return problems;
}

/** The bookings as they stand once the slots with these ids are approved together: each then uses up what the others need. */
export function approvedTogether<T extends BookingSlot>(bookings: readonly T[], ids: readonly string[]): T[] {
  return bookings.map((booking) => (ids.includes(booking.id) ? { ...booking, status: 'disetujui' } : booking));
}

/** Classes SIAKAD has in the room at those hours. */
function classProblems(
  booking: BookingSlot,
  buildings: SimpelBuilding[],
  bookings: readonly (BookingSlot & { kegiatan?: string })[],
): BookingProblem[] {
  const classes = findRoomConflicts(
    bookings.filter((other) => other.status === CLASS_STATUS),
    slotRequest(booking, buildings),
  );
  if (classes.length === 0) return [];
  const place = isWholeBuilding(booking.ruangan) ? 'Gedung' : 'Ruangan';
  const named = classes.slice(0, 3).map((entry) => `${entry.kegiatan} (${entry.jam})`).join('; ');
  const rest = classes.length > 3 ? `; dan ${classes.length - 3} kelas lain` : '';
  return [{ short: 'Ada kuliah', message: `${place} bentrok dengan jadwal SIAKAD: ${named}${rest}.` }];
}

/** Things worth knowing before deciding that do not block an approval. */
export function approvalCautions(
  booking: SimpelBooking,
  catalog: ManagementCatalog,
  bookings: readonly (BookingSlot & { kegiatan?: string })[],
): string[] {
  const cautions: string[] = [];
  const pending = bookings.filter((other) => PENDING_STATUSES.includes(other.status));
  const rivals = findRoomConflicts(pending, slotRequest(booking, catalog.buildings), booking.id);
  if (rivals.length > 0) {
    const names = rivals.map((other) => `${other.kegiatan || 'kegiatan lain'} (${other.jam})`).join('; ');
    cautions.push(`Ada pengajuan lain untuk tempat dan jam yang sama: ${names}.`);
  }
  const rooms = findRooms(findBuilding(catalog.buildings, booking.gedung), booking.ruangan);
  const closed = rooms.filter((room) => room.status.toLowerCase() === 'maintenance');
  if (closed.length > 0) {
    const place = rooms.length > 1 ? closed.map((room) => room.nama).join(', ') : 'Ruangan ini';
    cautions.push(`${place} sedang dalam perawatan.`);
  }
  return cautions;
}

export interface AlternativeSlot {
  waktu: string;
  jam: string;
}

/** SIMPEL's fixed hours to offer when a request is refused. */
export const ALTERNATIVE_HOURS = [
  '08:00 - 10:00',
  '10:00 - 12:00',
  '13:00 - 15:00',
  '15:00 - 17:00',
  '18:00 - 22:00',
] as const;
const ALTERNATIVE_DAYS = 7;
export const MAX_ALTERNATIVES = 5;

function slotIsFree(
  booking: SimpelBooking,
  slot: AlternativeSlot,
  buildings: SimpelBuilding[],
  bookings: readonly BookingSlot[],
): boolean {
  // Pending requests count here: the applicant's own form would refuse those hours.
  return findRoomConflicts([...bookings], slotRequest({ ...booking, ...slot }, buildings), booking.id).length === 0;
}

/** The dates SIMPEL looks at: the seven days after the requested one, never in the past. */
export function alternativeDates(booking: Pick<SimpelBooking, 'waktu'>, clock: CampusClock = jakartaNow()): string[] {
  const from = isValidDateString(booking.waktu) && booking.waktu > clock.date ? booking.waktu : clock.date;
  return Array.from({ length: ALTERNATIVE_DAYS }, (_, index) => addDays(from, index + 1));
}

/** The first free hours at the same place. Port of SIMPEL's `getAlternativeSchedules`. */
export function alternativeSlots(
  booking: SimpelBooking,
  buildings: SimpelBuilding[],
  /** Bookings and classes. */
  bookings: readonly BookingSlot[],
  clock: CampusClock = jakartaNow(),
): AlternativeSlot[] {
  const free: AlternativeSlot[] = [];
  for (const waktu of alternativeDates(booking, clock)) {
    for (const jam of ALTERNATIVE_HOURS) {
      if (slotIsFree(booking, { waktu, jam }, buildings, bookings)) free.push({ waktu, jam });
      if (free.length >= MAX_ALTERNATIVES) return free;
    }
  }
  return free;
}

/** Checks the hours a reviewer offers against the current bookings. */
export function alternativesError(
  booking: SimpelBooking,
  slots: readonly AlternativeSlot[],
  buildings: SimpelBuilding[],
  bookings: readonly BookingSlot[],
  clock: CampusClock = jakartaNow(),
): string | null {
  if (slots.length > MAX_ALTERNATIVES) return `Maksimal ${MAX_ALTERNATIVES} jadwal lain dapat ditawarkan.`;
  const dates = alternativeDates(booking, clock);
  for (const slot of slots) {
    if (!dates.includes(slot.waktu) || !(ALTERNATIVE_HOURS as readonly string[]).includes(slot.jam)) {
      return 'Jadwal lain yang ditawarkan tidak valid.';
    }
    if (!slotIsFree(booking, slot, buildings, bookings)) {
      return `Jadwal ${slot.waktu} jam ${slot.jam} baru saja terisi. Pilih jadwal lain.`;
    }
  }
  return null;
}

// ─── Handover ───────────────────────────────────────────────────────────────

const BUILT_IN_SUFFIX = ' (Bawaan Ruangan)';

/**
 * Everything handed over for a booking: the requested equipment, the room's
 * own fixtures, or just the key when there is neither. The strings are exactly
 * SIMPEL's (`getEffectiveFacilitiesForBooking`): its page ticks an item off by
 * comparing them, and the return check reads them back.
 */
export function handoverItems(
  booking: Pick<SimpelBooking, 'gedung' | 'ruangan' | 'fasilitasTambahan'>,
  buildings: SimpelBuilding[],
): string[] {
  const rooms = findRooms(findBuilding(buildings, booking.gedung), booking.ruangan);
  const builtIn = combinedFixtures(rooms).map((item) => (/^\d+x/.test(item) ? item : `1x ${item}`));
  const requested = booking.fasilitasTambahan;
  const requestedNames = new Set(requested.map((line) => parseFacility(line).name.toLowerCase()));
  const items = [
    ...requested,
    ...builtIn
      .filter((line) => !requestedNames.has(parseFacility(line).name.toLowerCase()))
      .map((line) => `${line}${BUILT_IN_SUFFIX}`),
  ];
  return items.length > 0 ? items : [`1x Akses Kunci Ruangan ${booking.ruangan}`];
}

/** How an item reads on screen: its name, how many, and whether it belongs to the room. */
export function describeHandoverItem(
  line: string,
  booking: Pick<SimpelBooking, 'gedung' | 'ruangan'>,
): { name: string; qty: number; builtIn: boolean } {
  const builtIn = line.endsWith(BUILT_IN_SUFFIX);
  const { qty, name } = parseFacility(builtIn ? line.slice(0, -BUILT_IN_SUFFIX.length) : line);
  if (name.startsWith('Akses Kunci Ruangan')) {
    return { name: `Kunci ${isWholeBuilding(booking.ruangan) ? booking.gedung : booking.ruangan}`, qty: 1, builtIn: false };
  }
  return { name, qty, builtIn };
}

export type HandoverResult =
  | { ok: true; patch: Record<string, unknown>; completed: boolean }
  | { ok: false; error: string };

/**
 * Records what was handed over. Items already recorded stay recorded, as in
 * SIMPEL; finishing needs every item, and is what tells the borrower and the
 * return check that the room is out.
 */
export function planHandover(
  booking: SimpelBooking,
  buildings: SimpelBuilding[],
  chosen: readonly string[],
  complete: boolean,
): HandoverResult {
  const items = handoverItems(booking, buildings);
  if (chosen.some((line) => !items.includes(line))) {
    return { ok: false, error: 'Daftar barang peminjaman ini berubah. Muat ulang lalu periksa lagi.' };
  }
  const recorded = booking.fasilitasDiserahkan ?? [];
  const delivered = [...recorded, ...items.filter((line) => chosen.includes(line) && !recorded.includes(line))];
  if (complete) {
    const missing = items.filter((line) => !delivered.includes(line));
    if (missing.length > 0) {
      return { ok: false, error: `Masih ada ${missing.length} barang yang belum diserahkan.` };
    }
    return { ok: true, patch: { fasilitasDiserahkan: items, serahTerimaSelesai: true }, completed: true };
  }
  if (delivered.length === recorded.length) {
    return { ok: false, error: 'Pilih barang yang sudah diserahkan.' };
  }
  return { ok: true, patch: { fasilitasDiserahkan: delivered }, completed: false };
}

// ─── Equipment revision ─────────────────────────────────────────────────────

export interface RevisionLine {
  name: string;
  qty: number;
}

/** What a revision may list: the building's inventory, campus equipment, and whatever was asked for. */
export function revisionOptions(
  booking: Pick<SimpelBooking, 'gedung' | 'fasilitasTambahan'>,
  catalog: ManagementCatalog,
): string[] {
  const names = [
    ...booking.fasilitasTambahan.map((line) => parseFacility(line).name),
    ...(findBuilding(catalog.buildings, booking.gedung)?.inventarisList ?? []).map((item) => item.nama),
    ...catalog.equipment.map((item) => item.nama),
  ];
  const seen = new Set<string>();
  return names.filter((name) => {
    const key = name.toLowerCase();
    if (!name || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function resolveRevision(
  booking: Pick<SimpelBooking, 'gedung' | 'fasilitasTambahan'>,
  catalog: ManagementCatalog,
  lines: readonly RevisionLine[],
): { ok: true; fasilitas: string[] } | { ok: false; error: string } {
  if (lines.length > MAX_EQUIPMENT_LINES) return { ok: false, error: `Maksimal ${MAX_EQUIPMENT_LINES} jenis fasilitas.` };
  const options = new Map(revisionOptions(booking, catalog).map((name) => [name.toLowerCase(), name]));
  const used = new Set<string>();
  const fasilitas: string[] = [];
  for (const line of lines) {
    const key = line.name.trim().toLowerCase();
    const name = options.get(key);
    if (!name) return { ok: false, error: `Fasilitas "${line.name}" tidak ada di daftar SIMPEL.` };
    if (used.has(key)) return { ok: false, error: `${name} tercantum lebih dari sekali.` };
    if (!Number.isInteger(line.qty) || line.qty < 1 || line.qty > MAX_REVISION_UNITS) {
      return { ok: false, error: `Jumlah ${name} harus bilangan bulat minimal 1.` };
    }
    used.add(key);
    fasilitas.push(formatFacility(line.qty, name));
  }
  return { ok: true, fasilitas };
}

// ─── A request from the page ────────────────────────────────────────────────

export interface ManagementRequest {
  bookingId: string;
  /** Approval note, rejection or cancellation reason, or revision note. */
  note: string;
  alternatives: AlternativeSlot[];
  revision: RevisionLine[];
  /** Decide on every slot of the request that waits for the same decision. */
  wholeRequest: boolean;
  handedOver: string[];
  completeHandover: boolean;
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function records(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.map(record) : [];
}

/** Coerces an untrusted JSON body into the request shape; validation comes next. */
export function parseManagementRequest(body: unknown): ManagementRequest {
  const data = record(body);
  return {
    bookingId: text(data.bookingId),
    note: text(data.note),
    alternatives: records(data.alternatives).map((slot) => ({ waktu: text(slot.waktu), jam: text(slot.jam) })),
    revision: records(data.revision).map((line) => ({
      name: text(line.name),
      qty: typeof line.qty === 'number' ? line.qty : Number(line.qty),
    })),
    // `cancelSeries` is what pages opened before this name still send.
    wholeRequest: data.wholeRequest === true || data.cancelSeries === true,
    handedOver: Array.isArray(data.handedOver)
      ? data.handedOver.filter((line): line is string => typeof line === 'string')
      : [],
    completeHandover: data.completeHandover === true,
  };
}

const NOTE_LABELS: Record<Exclude<ManagementAction, 'handover' | 'confirm-revision'>, string> = {
  validate: 'Catatan',
  approve: 'Catatan',
  reject: 'Alasan penolakan',
  'request-revision': 'Catatan revisi',
  cancel: 'Alasan pembatalan',
};

/** A note is optional when approving; everything sent back to the applicant needs one. */
export function managementNoteError(action: ManagementAction, note: string): string | null {
  if (action === 'handover' || action === 'confirm-revision') return null;
  if (!note && (action === 'approve' || action === 'validate')) return null;
  return textFieldError(note, NOTE_LABELS[action], MAX_REVIEW_NOTE_LENGTH);
}

// ─── What each decision writes ──────────────────────────────────────────────

/** SIMPEL puts the offered hours inside the reason itself, in this exact form. */
export function rejectionReason(note: string, alternatives: readonly AlternativeSlot[]): string {
  if (alternatives.length === 0) return note;
  const lines = alternatives.map((slot) => `- ${slot.waktu} @ ${slot.jam} WIB`).join('\n');
  return `${note}\n\nTawaran Jadwal Alternatif:\n${lines}`;
}

/** The only fields a decision writes, so nothing SIMPEL set in the meantime is overwritten. */
export function rejectionPatch(note: string, alternatives: readonly AlternativeSlot[]): Record<string, unknown> {
  return { status: 'ditolak', alasanPenolakan: rejectionReason(note, alternatives) };
}

export function revisionPatch(
  booking: Pick<SimpelBooking, 'fasilitasTambahan' | 'fasilitasOriginal'>,
  note: string,
  fasilitas: string[],
): Record<string, unknown> {
  return {
    status: 'menunggu_konfirmasi_mhs',
    catatanRevisi: note,
    fasilitasTambahan: fasilitas,
    fasilitasOriginal: booking.fasilitasOriginal ?? booking.fasilitasTambahan,
  };
}

/** What SIMPEL writes when an applicant confirms a revision; the request can then be approved. */
export const REVISION_CONFIRMED_PATCH = { status: 'direvisi_mhs' } as const;

/** `cancelledBy: 'biro_umum'` is the value both apps already read as "cancelled by the campus". */
export function cancellationPatch(note: string, nowIso: string, sibling: boolean): Record<string, unknown> {
  return {
    status: 'ditolak',
    alasanPenolakan: sibling
      ? `Dibatalkan bersama rangkaian kegiatan oleh Biro Umum: ${note}`
      : `Dibatalkan oleh Biro Umum: ${note}`,
    cancelledBy: 'biro_umum',
    cancelledAt: nowIso,
  };
}

// ─── Notifications in SIMPEL's bell ─────────────────────────────────────────

export interface ManagementActor {
  uid: string;
  name: string;
  role: string;
  email: string | null;
}

type Detail = { label: string; value: string };
type DropFirst<T extends unknown[]> = T extends [unknown, ...infer Rest] ? Rest : never;

function mail(to: string, subject: string, title: string, intro: string, details: Detail[], alert?: string): NotificationDraft {
  return { to, subject, bodyHtml: buildSimpelEmailHtml(title, intro, details, alert, SAKU_EMAIL_FOOTER) };
}

/** The applicant's copy. A booking made without a SIMPEL account has no inbox to send it to. */
function applicantMail(booking: SimpelBooking, ...message: DropFirst<Parameters<typeof mail>>): NotificationDraft[] {
  return booking.createdByEmail ? [mail(booking.createdByEmail, ...message)] : [];
}

/** Biro Umum hears about every decision taken in its place, so both sides see the same state. */
function biroUmumNotice(bookings: readonly SimpelBooking[], actor: ManagementActor, outcome: string, extra: Detail[]): NotificationDraft {
  const numbers = bookingNumbers(bookings);
  return mail(
    SIMPEL_BIRO_UMUM_EMAIL,
    `[SIMPEL] Info: Peminjaman ${numbers} ${outcome}`,
    `Peminjaman ${outcome}`,
    `Yth. Tim Biro Umum, ${actor.name} (${actor.role === 'super_admin' ? 'Super Admin SAKU' : 'Kepala SatKer Pekarya'}) memproses peminjaman ${numbers} melalui aplikasi SAKU.`,
    [...bookingDetails(bookings), ...extra],
  );
}

// The slots of one decision go out in one notice each, see `bookingDetails`.

export function validationNotifications(bookings: readonly SimpelBooking[], note: string): NotificationDraft[] {
  const [booking] = bookings;
  const numbers = bookingNumbers(bookings);
  const details = bookingDetails(bookings);
  const catatan = note || DEFAULT_APPROVAL_NOTE;
  return [
    ...applicantMail(
      booking,
      `[SIMPEL] Pengajuan ${numbers} Disetujui oleh BAK`,
      'Validasi Tahap 1 Sukses (BAK)',
      `Halo ${booking.pemohon}, pengajuan Anda telah disetujui oleh BAK (Kemahasiswaan) dan diteruskan untuk persetujuan jadwal dan fasilitas.`,
      [...details, { label: 'Catatan Validasi BAK', value: catatan }],
    ),
    mail(
      SIMPEL_BIRO_UMUM_EMAIL,
      `[SIMPEL] Tindakan Diperlukan: Plotting Jadwal & Logistik ${numbers}`,
      'Tugas Plotting Jadwal Baru',
      `Yth. Tim Biro Umum, pengajuan ${numbers} telah divalidasi oleh BAK dan memerlukan persetujuan jadwal serta ketersediaan fasilitas.`,
      [...details, { label: 'Catatan BAK', value: catatan }],
    ),
  ];
}

export function approvalNotifications(
  bookings: readonly SimpelBooking[],
  actor: ManagementActor,
  note: string,
): NotificationDraft[] {
  const [booking] = bookings;
  const numbers = bookingNumbers(bookings);
  const details = bookingDetails(bookings);
  const catatan = { label: 'Catatan', value: note || DEFAULT_APPROVAL_NOTE };
  return [
    ...applicantMail(
      booking,
      `[SIMPEL] BERHASIL: Pengajuan ${numbers} Telah Disetujui & Dijadwalkan`,
      'Peminjaman Fasilitas Disetujui & Dijadwalkan',
      `Selamat ${booking.pemohon}, pengajuan peminjaman fasilitas Anda telah disetujui dan masuk jadwal.`,
      [...details, catatan],
      'Hubungi petugas gedung pada hari pelaksanaan untuk serah terima kunci dan fasilitas.',
    ),
    mail(
      SIMPEL_FIELD_STAFF_EMAIL,
      `[SIMPEL] Penugasan Logistik: Pengajuan ${numbers} Disetujui`,
      'Penugasan Serah Terima Fasilitas Baru',
      `Yth. Pekarya / PJ Fasilitas, peminjaman ${numbers} telah disetujui. Silakan siapkan ruangan dan fasilitas berikut untuk pemohon pada tanggal pelaksanaan.`,
      details,
    ),
    biroUmumNotice(bookings, actor, 'Disetujui', [catatan]),
  ];
}

export function rejectionNotifications(
  bookings: readonly SimpelBooking[],
  actor: ManagementActor,
  reason: string,
): NotificationDraft[] {
  const [booking] = bookings;
  const alasan = { label: 'Alasan Penolakan', value: reason };
  return [
    ...applicantMail(
      booking,
      `[SIMPEL] PEMBERITAHUAN: Pengajuan ${bookingNumbers(bookings)} Ditolak`,
      'Permohonan Peminjaman Ditolak',
      `Halo ${booking.pemohon}, mohon maaf permohonan peminjaman fasilitas Anda untuk kegiatan "${activityName(bookings)}" belum dapat disetujui.`,
      [
        ...bookingDetails(bookings),
        alasan,
        { label: 'Tindakan Anda', value: 'Silakan ajukan kembali dengan mengubah berkas, jadwal, atau ruangan.' },
      ],
    ),
    biroUmumNotice(bookings, actor, 'Ditolak', [alasan]),
  ];
}

export function revisionNotifications(booking: SimpelBooking, actor: ManagementActor, note: string): NotificationDraft[] {
  const catatan = { label: 'Catatan Revisi', value: note };
  return [
    ...applicantMail(
      booking,
      `[SIMPEL] Tindakan Diperlukan: Revisi Pengajuan Peminjaman ${booking.id}`,
      'Tinjauan Ulang & Revisi Peminjaman',
      `Halo ${booking.pemohon}, pengajuan peminjaman fasilitas Anda untuk kegiatan "${booking.kegiatan}" memerlukan konfirmasi karena ada penyesuaian fasilitas.`,
      [
        ...bookingDetails([booking]),
        catatan,
        {
          label: 'Tindakan Anda',
          value: "Buka peminjaman Anda di SIMPEL lalu klik 'Konfirmasi revisi' untuk melanjutkan.",
        },
      ],
    ),
    biroUmumNotice([booking], actor, 'Diminta Revisi', [catatan]),
  ];
}

/** The applicant said yes on the phone, so only Biro Umum needs to see it. */
export function revisionConfirmedNotifications(booking: SimpelBooking, actor: ManagementActor): NotificationDraft[] {
  return [biroUmumNotice([booking], actor, 'Direvisi Dengan Persetujuan Pemohon', [])];
}

export function cancellationNotifications(
  bookings: readonly SimpelBooking[],
  actor: ManagementActor,
  note: string,
): NotificationDraft[] {
  const [booking] = bookings;
  const numbers = bookingNumbers(bookings);
  const alasan = { label: 'Alasan Pembatalan', value: note };
  const details = [...bookingDetails(bookings), alasan];
  return [
    ...applicantMail(
      booking,
      `[SIMPEL] PEMBERITAHUAN: Peminjaman ${numbers} Dibatalkan`,
      'Peminjaman Fasilitas Dibatalkan',
      `Halo ${booking.pemohon}, peminjaman fasilitas untuk kegiatan "${activityName(bookings)}" telah dibatalkan oleh pengelola fasilitas kampus.`,
      details,
    ),
    mail(
      SIMPEL_FIELD_STAFF_EMAIL,
      `[SIMPEL] Penyerahan Dibatalkan: PJM ${numbers}`,
      'Serah Terima Fasilitas Tidak Diperlukan',
      `Yth. Pekarya / PJ Fasilitas, peminjaman ${numbers} telah dibatalkan sehingga serah terima fasilitas tidak perlu disiapkan.`,
      details,
    ),
    biroUmumNotice(bookings, actor, 'Dibatalkan', [alasan]),
  ];
}

export function handoverNotifications(booking: SimpelBooking, actor: ManagementActor): NotificationDraft[] {
  const details = [
    ...bookingDetails([booking]),
    { label: 'Petugas Penyerahan', value: actor.name },
    { label: 'Daftar Barang & Ruangan', value: (booking.fasilitasDiserahkan ?? []).join(', ') },
  ];
  return [
    ...applicantMail(
      booking,
      `[SIMPEL] Serah Terima Fasilitas PJM ${booking.id} Sukses`,
      'Serah Terima Logistik Sukses',
      `Halo ${booking.pemohon}, seluruh fasilitas dan ruangan untuk kegiatan "${booking.kegiatan}" telah diserahkan dan siap digunakan.`,
      details,
      'Harap jaga kondisi barang dan ruangan selama pemakaian, dan kembalikan tepat waktu setelah acara selesai.',
    ),
    mail(
      SIMPEL_BIRO_UMUM_EMAIL,
      `[SIMPEL] Logistik Diserahkan: PJM ${booking.id} Telah Siap`,
      'Laporan Serah Terima Logistik Sukses',
      `Yth. Tim Biro Umum, ${actor.name} melaporkan melalui SAKU bahwa seluruh fasilitas untuk peminjaman ${booking.id} telah diserahkan.`,
      details,
    ),
  ];
}

// ─── What the page receives ─────────────────────────────────────────────────

/** "08:00–10:00 WIB" from SIMPEL's free text. */
export function formatBookingHours(jam: string): string {
  const hours = jam.replace(/\s*WIB\s*$/i, '').replace(/\s*-\s*/, '–').trim();
  return hours ? `${hours} WIB` : 'Jam tidak tercatat';
}

/** The Monday of the week a date falls in. */
export function mondayOf(date: string): string {
  const [year, month, day] = date.split('-').map(Number);
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  return addDays(date, -((weekday + 6) % 7));
}

export interface ManagedBookingView extends BookingSlot {
  /** Shared by the slots of one request, see `requestIds`. */
  requestId: string;
  /** "jadwal 2/4", see `slotCaption`. */
  slotCaption: string;
  /** Where on campus the building stands; '' when SIMPEL does not say. */
  lokasi: string;
  kegiatan: string;
  pemohon: string;
  applicantType: string;
  /** Requested without a SIMPEL account: they hear a decision only on `kontak`. */
  guest: boolean;
  kontak: string;
  /** Who booked it in SAKU, when it came from SAKU. */
  ownerName: string | null;
  submittedOn: string | null;
  tab: ManagedTab;
  statusView: ManagedStatus;
  fasilitasOriginal: string[] | null;
  revisionNote: string | null;
  reason: string | null;
  suratName: string | null;
  problems: BookingProblem[];
  cautions: string[];
  alternatives: AlternativeSlot[];
  handover: { items: string[]; delivered: string[]; waiting: boolean };
  actions: ManagementAction[];
}

/** The slots of a request that one decision can cover: those that wait for it too. */
export function decidedTogether(slots: readonly ManagedBookingView[], action: ManagementAction): ManagedBookingView[] {
  return WHOLE_REQUEST_ACTIONS.includes(action) ? slots.filter((slot) => slot.actions.includes(action)) : [];
}

/** SIMPEL's `tipePemohonLabel`. */
export function applicantTypeLabel(type: string): string {
  if (type === 'kemahasiswaan' || type === 'mahasiswa') return 'Kemahasiswaan';
  if (type === 'satker' || type === 'dosen' || type === 'tu') return 'SatKer / dosen';
  if (type === 'pihak_luar') return 'Pihak luar';
  return type;
}

export function toManagedBookingViews(
  bookings: SimpelBooking[],
  catalog: ManagementCatalog,
  viewerRole: string,
  clock: CampusClock = jakartaNow(),
  /** SIAKAD's classes, or null when they could not be read. */
  classes: readonly ClassSession[] | null = [],
): ManagedBookingView[] {
  const classesByDate = new Map<string, ScheduleEntry[]>();
  const classesOn = (date: string) => {
    let entries = classesByDate.get(date);
    if (!entries) classesByDate.set(date, (entries = classEntriesOn(classes ?? [], catalog.buildings, date)));
    return entries;
  };
  const byDate = new Map<string, SimpelBooking[]>();
  for (const booking of bookings) {
    const sameDay = byDate.get(booking.waktu);
    if (sameDay) sameDay.push(booking);
    else byDate.set(booking.waktu, [booking]);
  }
  const requests = requestIds(bookings);
  return bookings.map((booking) => {
    const sameDay = byDate.get(booking.waktu) ?? [];
    const actions = allowedManagementActions(booking, viewerRole, clock);
    const tab = managedTab(booking, clock);
    const undecided = REVIEWABLE_STATUSES.includes(booking.status) || booking.status === 'menunggu_bak';
    const held = undecided || tab === 'disetujui' ? [...sameDay, ...classesOn(booking.waktu)] : sameDay;
    return {
      id: booking.id,
      status: booking.status,
      waktu: booking.waktu,
      jam: booking.jam,
      gedung: booking.gedung,
      ruangan: booking.ruangan,
      fasilitasTambahan: booking.fasilitasTambahan,
      requestId: requests.get(booking.id) ?? booking.id,
      slotCaption: slotCaption(booking),
      lokasi: findBuilding(catalog.buildings, booking.gedung)?.lokasi ?? '',
      kegiatan: booking.kegiatan,
      pemohon: booking.pemohon,
      applicantType: applicantTypeLabel(booking.tipePemohon),
      guest: isGuestBooking(booking),
      kontak: booking.kontak,
      ownerName: booking.sakuDisplayName ?? null,
      submittedOn: booking.tanggalDibuat || null,
      tab,
      statusView: managedStatus(booking, clock),
      fasilitasOriginal: booking.fasilitasOriginal ?? null,
      revisionNote: booking.catatanRevisi ?? null,
      reason: booking.alasanPenolakan ?? null,
      suratName: booking.suratName ?? null,
      problems: undecided
        ? approvalProblems(booking, catalog, held, clock)
        // Approved before the class was scheduled, or in SIMPEL, which does not look at classes.
        : tab === 'disetujui' ? classProblems(booking, catalog.buildings, held) : [],
      cautions: undecided
        ? [...approvalCautions(booking, catalog, sameDay), ...(classes ? [] : [CLASS_SCHEDULE_UNAVAILABLE])]
        : [],
      alternatives: actions.includes('reject')
        ? alternativeSlots(
            booking,
            catalog.buildings,
            [...bookings, ...alternativeDates(booking, clock).flatMap(classesOn)],
            clock,
          )
        : [],
      handover: {
        items: booking.status === 'disetujui' ? handoverItems(booking, catalog.buildings) : [],
        delivered: booking.fasilitasDiserahkan ?? [],
        waiting: awaitsHandover(booking, clock),
      },
      actions,
    };
  });
}

/** What still has to happen comes first by date; what is over comes latest first. */
export function sortManagedBookings<T extends Pick<ManagedBookingView, 'waktu' | 'jam' | 'id'>>(
  items: readonly T[],
  order: 'soonest' | 'latest',
): T[] {
  const direction = order === 'soonest' ? 1 : -1;
  return [...items].sort(
    (left, right) =>
      direction *
      (left.waktu.localeCompare(right.waktu) ||
        jamRange(left.jam).start - jamRange(right.jam).start ||
        left.id.localeCompare(right.id)),
  );
}
