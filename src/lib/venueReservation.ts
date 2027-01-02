/**
 * Venue reservations: a Kepala SatKer Loyalis books a campus room (plus extra
 * equipment) in SIMPEL UNIPDU, the campus facility-lending app, from inside
 * SAKU.
 *
 * SIMPEL owns the data (its own Firebase project, see `@/lib/simpel-admin`) and
 * its staff do the physical work: Pekarya hand over keys and equipment, then
 * check them back in. SAKU only writes bookings into SIMPEL's collections, in
 * exactly the shape SIMPEL's own pages read and write (`SimpelBooking`), plus a
 * few extra fields SIMPEL ignores.
 *
 * A reservation is approved automatically when the room and equipment are free
 * for the requested hours, so these rules are the only check a booking gets
 * before Pekarya act on it. They mirror SIMPEL's own checks (`bookingSlots.ts`,
 * `bookingReview.ts` and `timeSlots.ts` in `src/app/utils` of the simpel-unipdu
 * repo), so both apps agree on what "free" means. Where the two differ, SAKU is
 * the stricter one.
 *
 * Firebase-free: shared by the API routes and the page, and unit-tested.
 */

export const VENUE_RESERVATION_PATH = '/dashboard/reservasi-ruang';

export function isVenueReservationPath(pathname: string): boolean {
  return pathname === VENUE_RESERVATION_PATH || pathname.startsWith(`${VENUE_RESERVATION_PATH}/`);
}

/** SIMPEL's inboxes. Its in-app bell shows notifications addressed to these. */
export const SIMPEL_BIRO_UMUM_EMAIL = 'biroumum@unipdu.ac.id';
export const SIMPEL_FIELD_STAFF_EMAIL = 'maintenance@unipdu.ac.id';
const SIMPEL_SENDER_EMAIL = 'simpel-system@unipdu.ac.id';

export const VENUE_TIME_ZONE = 'Asia/Jakarta';
export const MAX_KEGIATAN_LENGTH = 150;
export const MAX_PEMOHON_LENGTH = 120;
export const MAX_CANCEL_REASON_LENGTH = 300;
export const MAX_EQUIPMENT_LINES = 30;
export const RESERVATION_HORIZON_DAYS = 366;
export const MAX_MULTI_DAY_RANGE = 14;
/** Slots in one request. Firestore compares a field with at most 30 values, so one query covers every date. */
export const MAX_RESERVATION_SLOTS = 30;

/**
 * All letter files of a request together, the limit SIMPEL has for its letter. One booking holds
 * them as base64, which is a third larger, and Firestore allows 1 MiB per document.
 */
export const MAX_SURAT_BYTES = 700 * 1024;
export const SURAT_TOO_LARGE =
  'Semua berkas surat bersama maksimal 700 KB. Perkecil PDF-nya, unggah fotonya, atau kurangi jumlah berkas.';

/** The size of a file kept as a data URL. */
export function dataUrlBytes(dataUrl: string): number {
  const padding = dataUrl.endsWith('==') ? 2 : dataUrl.endsWith('=') ? 1 : 0;
  return Math.floor(((dataUrl.length - dataUrl.indexOf(',') - 1) * 3) / 4) - padding;
}

/** The status of a SIAKAD class, which stands in a room's schedule like a booking (`classSchedule.ts`). */
export const CLASS_STATUS = 'kelas';

// ─── SIMPEL data shapes ─────────────────────────────────────────────────────

/** Every status SIMPEL uses. SAKU reservations start at `disetujui`. */
export type SimpelBookingStatus =
  | 'menunggu_bak'
  | 'menunggu_biro_umum'
  | 'menunggu_konfirmasi_mhs'
  | 'direvisi_mhs'
  | 'disetujui'
  | 'ditolak'
  | 'selesai'
  | 'dikembalikan';

/** A document in SIMPEL's `simpel_bookings`, as SIMPEL's pages read it. */
export interface SimpelBooking {
  id: string;
  pemohon: string;
  tipePemohon: string;
  kontak: string;
  gedung: string;
  ruangan: string;
  /** YYYY-MM-DD */
  waktu: string;
  /** Free text, e.g. "08:00 - 10:00" or "07:30 - 11:45 WIB". */
  jam: string;
  kegiatan: string;
  /** A `SimpelBookingStatus`, kept as a string so unknown values survive a read. */
  status: string;
  /** Lines like "500x Kursi Lipat Plastik (Chitose)". */
  fasilitasTambahan: string[];
  tanggalDibuat: string;
  createdByEmail?: string;
  alasanPenolakan?: string;
  fasilitasDiserahkan?: string[];
  serahTerimaSelesai?: boolean;
  peminjamDiterima?: boolean;
  peminjamSiapKembali?: boolean;
  // Extra fields. SAKU writes these; SIMPEL only reads `source` and `cancelledBy`.
  source?: string;
  sakuUid?: string;
  sakuRole?: string;
  sakuDisplayName?: string;
  sakuEventId?: string;
  autoApproved?: boolean;
  createdAt?: string;
  cancelledBy?: 'pemohon' | 'biro_umum';
  cancelledAt?: string;
  peminjamDiterimaAt?: string;
  peminjamSiapKembaliAt?: string;
  // How the slots of one request are linked, see "Requests with several slots".
  sakuGroupId?: string;
  sakuGroupDates?: string[];
  sakuGroupIndex?: number;
  sakuGroupTotal?: number;
  suratName?: string;
  suratBase64?: string;
  /** Every file when there are several. The first one's content is `suratBase64`, the only one SIMPEL opens. */
  suratFiles?: Array<{ name: string; base64?: string }>;
  /** The booking of the same request that holds the letter. */
  suratBookingId?: string;
  /** Siakad's code for the applicant. Only compared, never sent to a page. */
  siakadOwner?: string;
  /** Set by the return check (SIMPEL's maintenance page or SAKU's Pemeriksaan Ruang). */
  checkInSelesai?: boolean;
  /** What Biro Umum asked the applicant to confirm, and the equipment list before that. */
  catatanRevisi?: string;
  fasilitasOriginal?: string[];
}

/**
 * `source` of a request sent from SIMPEL's public page by someone without an
 * account (`GUEST_SOURCE` in the simpel-unipdu repo). They have no inbox and
 * cannot confirm anything in SIMPEL: they are reached on `kontak`.
 */
export const SIMPEL_GUEST_SOURCE = 'tamu';

export function isGuestBooking(booking: Pick<SimpelBooking, 'source'>): boolean {
  return booking.source === SIMPEL_GUEST_SOURCE;
}

/** The fields the availability rules need from a booking. */
export type BookingSlot = Pick<
  SimpelBooking,
  'id' | 'status' | 'waktu' | 'jam' | 'gedung' | 'ruangan' | 'fasilitasTambahan'
>;

export interface SimpelRoom {
  nama: string;
  tipe: string;
  kapasitas: number | null;
  lantai: number | null;
  /** "Tersedia" | "Digunakan" | "Maintenance" */
  status: string;
  /** Built-in facilities, handed over automatically with the room. */
  fasilitasBawaan: string[];
}

export interface SimpelInventoryItem {
  nama: string;
  jumlah: number;
  kondisi: string;
}

/** A document in `simpel_gedung`, without its (large, base64) photos. */
export interface SimpelBuilding {
  id: string;
  nama: string;
  singkatan: string;
  lokasi: string;
  ruanganList: SimpelRoom[];
  /** Equipment kept in (and only lent within) this building. */
  inventarisList: SimpelInventoryItem[];
}

/** A document in `simpel_fasilitas`: campus-wide equipment. */
export interface SimpelEquipment {
  id: string;
  nama: string;
  kategori: string;
  totalStok: number;
}

// ─── Reading SIMPEL documents defensively ───────────────────────────────────

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function wholeNumber(value: unknown): number | null {
  const number = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(number) ? Math.floor(number) : null;
}

function textList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map(text).filter(Boolean);
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

export function normalizeSimpelBuilding(id: string, raw: unknown): SimpelBuilding {
  const data = record(raw);
  const rooms = Array.isArray(data.ruanganList) ? data.ruanganList : [];
  const items = Array.isArray(data.inventarisList) ? data.inventarisList : [];
  return {
    id,
    nama: text(data.nama),
    singkatan: text(data.singkatan),
    lokasi: text(data.lokasi),
    ruanganList: rooms
      .map(record)
      .map((room) => ({
        nama: text(room.nama),
        tipe: text(room.tipe),
        kapasitas: wholeNumber(room.kapasitas),
        lantai: wholeNumber(room.lantai),
        status: text(room.status) || 'Tersedia',
        fasilitasBawaan: textList(room.fasilitasBawaan),
      }))
      .filter((room) => room.nama),
    inventarisList: items
      .map(record)
      .map((item) => ({
        nama: text(item.nama),
        jumlah: Math.max(0, wholeNumber(item.jumlah) ?? 0),
        kondisi: text(item.kondisi),
      }))
      .filter((item) => item.nama),
  };
}

export function normalizeSimpelEquipment(id: string, raw: unknown): SimpelEquipment {
  const data = record(raw);
  return {
    id,
    nama: text(data.nama),
    kategori: text(data.kategori),
    totalStok: Math.max(0, wholeNumber(data.totalStok) ?? 0),
  };
}

export function normalizeSimpelBooking(id: string, raw: unknown): SimpelBooking {
  const data = record(raw);
  const optionalText = (key: string) => text(data[key]) || undefined;
  const optionalFlag = (key: string) => (data[key] === true ? true : undefined);
  const cancelledBy = data.cancelledBy === 'pemohon' || data.cancelledBy === 'biro_umum'
    ? data.cancelledBy
    : undefined;
  return {
    id,
    pemohon: text(data.pemohon),
    tipePemohon: text(data.tipePemohon),
    kontak: text(data.kontak),
    gedung: text(data.gedung),
    ruangan: text(data.ruangan),
    waktu: text(data.waktu),
    jam: text(data.jam),
    kegiatan: text(data.kegiatan),
    status: text(data.status),
    fasilitasTambahan: textList(data.fasilitasTambahan),
    tanggalDibuat: text(data.tanggalDibuat),
    createdByEmail: optionalText('createdByEmail'),
    alasanPenolakan: optionalText('alasanPenolakan'),
    fasilitasDiserahkan: Array.isArray(data.fasilitasDiserahkan) ? textList(data.fasilitasDiserahkan) : undefined,
    serahTerimaSelesai: optionalFlag('serahTerimaSelesai'),
    peminjamDiterima: optionalFlag('peminjamDiterima'),
    peminjamSiapKembali: optionalFlag('peminjamSiapKembali'),
    source: optionalText('source'),
    sakuUid: optionalText('sakuUid'),
    sakuRole: optionalText('sakuRole'),
    sakuDisplayName: optionalText('sakuDisplayName'),
    sakuEventId: optionalText('sakuEventId'),
    autoApproved: optionalFlag('autoApproved'),
    createdAt: optionalText('createdAt'),
    cancelledBy,
    cancelledAt: optionalText('cancelledAt'),
    peminjamDiterimaAt: optionalText('peminjamDiterimaAt'),
    peminjamSiapKembaliAt: optionalText('peminjamSiapKembaliAt'),
    sakuGroupId: optionalText('sakuGroupId'),
    sakuGroupDates: Array.isArray(data.sakuGroupDates) ? textList(data.sakuGroupDates) : undefined,
    sakuGroupIndex: wholeNumber(data.sakuGroupIndex) ?? undefined,
    sakuGroupTotal: wholeNumber(data.sakuGroupTotal) ?? undefined,
    checkInSelesai: optionalFlag('checkInSelesai'),
    catatanRevisi: optionalText('catatanRevisi'),
    fasilitasOriginal: Array.isArray(data.fasilitasOriginal) ? textList(data.fasilitasOriginal) : undefined,
    // Only the name: the letter itself is megabytes and is read on its own.
    suratName: optionalText('suratName'),
    suratBookingId: optionalText('suratBookingId'),
    siakadOwner: optionalText('siakadOwner'),
  };
}

/** Firestore rejects `undefined`; drop those keys before any write. */
export function withoutUndefined<T extends object>(value: T): T {
  return Object.fromEntries(
    Object.entries(value).filter(([, entry]) => entry !== undefined),
  ) as T;
}

// ─── Requests with several slots ────────────────────────────────────────────
// A request can hold several slots: a place, a date and hours. Each slot is a booking of its own,
// so clashes, approval and handover work per place and date, and bookings made before this need no
// change. `sakuGroupId` links the slots of a request; `sakuGroupIndex` and `sakuGroupTotal` number
// them by date. `sakuGroupDates` is only written for one place at the same hours on consecutive
// days: both apps read it as one event that lasts several days. The letter is stored once, and
// `suratBookingId` leads from the other slots to it.
//
// SIMPEL (`src/app/utils/bookingSlots.ts`) and Siakad (`server/src/services/reservations/bookings.js`)
// store requests in the same shape; keep the three in step.

/** The same for every slot of a request. The applicant is part of it, so a copied group number joins nobody else's. */
export function requestKey(
  booking: Pick<SimpelBooking, 'id' | 'sakuGroupId' | 'source' | 'siakadOwner' | 'sakuUid' | 'createdByEmail'>,
): string {
  const { id, sakuGroupId, source, siakadOwner, sakuUid, createdByEmail } = booking;
  return sakuGroupId ? [sakuGroupId, source, siakadOwner, sakuUid, createdByEmail].map((part) => part ?? '').join('|') : id;
}

/** For each booking, the first slot of its request: what a page groups them by. */
export function requestIds(bookings: readonly SimpelBooking[]): Map<string, string> {
  const first = new Map<string, SimpelBooking>();
  for (const booking of bookings) {
    const key = requestKey(booking);
    const known = first.get(key);
    if (!known || byDateAndHours(booking, known) < 0) first.set(key, booking);
  }
  return new Map(bookings.map((booking) => [booking.id, first.get(requestKey(booking))?.id ?? booking.id]));
}

/** Every slot of an item's request, in date order; just the item when it stands alone. */
export function requestSlots<T extends { requestId: string; waktu: string; jam: string }>(items: readonly T[], item: T): T[] {
  return items.filter((other) => other.requestId === item.requestId).sort(byDateAndHours);
}

export function byDateAndHours(left: Pick<SimpelBooking, 'waktu' | 'jam'>, right: Pick<SimpelBooking, 'waktu' | 'jam'>): number {
  return left.waktu.localeCompare(right.waktu) || jamRange(left.jam).start - jamRange(right.jam).start;
}

/** Which part of its request a booking is: "hari 2/3", "jadwal 2/4", or "" when it stands alone. */
export function slotCaption(booking: Pick<SimpelBooking, 'sakuGroupDates' | 'sakuGroupIndex' | 'sakuGroupTotal'>): string {
  const { sakuGroupDates, sakuGroupIndex, sakuGroupTotal } = booking;
  if (!sakuGroupTotal || sakuGroupTotal < 2) return '';
  return `${sakuGroupDates?.length ? 'hari' : 'jadwal'} ${sakuGroupIndex || 1}/${sakuGroupTotal}`;
}

// ─── Venue photos ───────────────────────────────────────────────────────────

/** SIMPEL keeps its photos inside the documents, as small embedded images (a few tens of KB each). */
const PHOTO_DATA_URL = /^data:image\/(?:png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]+$/;
const PHOTO_HTTPS_URL = /^https:\/\/[^\s"'<>]+$/;
export const MAX_PHOTO_CHARS = 300_000;

/**
 * The first usable photo among the candidates (single values or lists). Only
 * embedded raster images and https links qualify, since the value goes straight
 * into an <img>, and an oversized one would weigh down every reservation form.
 */
export function pickVenuePhoto(...candidates: unknown[]): string | null {
  for (const candidate of candidates.flat()) {
    if (typeof candidate !== 'string') continue;
    const value = candidate.trim();
    if (!value || value.length > MAX_PHOTO_CHARS) continue;
    if (PHOTO_DATA_URL.test(value) || PHOTO_HTTPS_URL.test(value)) return value;
  }
  return null;
}

/** One cover photo per building and per room, keyed the way the form and cards look them up. */
export interface VenuePhotos {
  buildings: Record<string, string | null>;
  /** building id → room name → photo */
  rooms: Record<string, Record<string, string | null>>;
  /** normalized building name or abbreviation → building cover photo */
  byBuildingName?: Record<string, string | null>;
  /** normalized building name or abbreviation → normalized room name → room photo */
  byRoomName?: Record<string, Record<string, string | null>>;
}

export function normVenueKey(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ');
}

export function buildVenuePhotos(docs: { id: string; data: unknown }[]): VenuePhotos {
  const photos: VenuePhotos = {
    buildings: {},
    rooms: {},
    byBuildingName: {},
    byRoomName: {},
  };
  for (const { id, data } of docs) {
    const doc = record(data);
    const buildingPhoto = pickVenuePhoto(doc.imageUrl, doc.images);
    photos.buildings[id] = buildingPhoto;

    const buildingName = text(doc.nama);
    const buildingAbbr = text(doc.singkatan);
    const buildingKeys = [
      buildingName ? normVenueKey(buildingName) : '',
      buildingAbbr ? normVenueKey(buildingAbbr) : '',
    ].filter(Boolean);

    for (const key of buildingKeys) {
      photos.byBuildingName![key] = buildingPhoto;
    }

    const rooms: Record<string, string | null> = {};
    const normRooms: Record<string, string | null> = {};
    for (const entry of Array.isArray(doc.ruanganList) ? doc.ruanganList : []) {
      const room = record(entry);
      const name = text(room.nama);
      if (name) {
        const roomPhoto = pickVenuePhoto(room.images, room.imageUrl);
        rooms[name] = roomPhoto;
        normRooms[normVenueKey(name)] = roomPhoto;
      }
    }
    photos.rooms[id] = rooms;
    for (const key of buildingKeys) {
      photos.byRoomName![key] = { ...normRooms };
    }
  }
  return photos;
}

/**
 * Resolves the best available photo for a venue reservation.
 * Tries the specific room photo first, then falls back to the building cover photo.
 */
export function resolveVenuePhoto(
  photos: VenuePhotos | null | undefined,
  gedung: string,
  ruangan?: string,
): string | null {
  if (!photos) return null;
  const gKey = normVenueKey(gedung || '');
  const rKey = ruangan ? normVenueKey(ruangan) : '';

  // 1. Check room photo via building name or abbreviation
  if (rKey && photos.byRoomName?.[gKey]?.[rKey]) {
    return photos.byRoomName[gKey][rKey];
  }

  // 2. Check room photo via building ID
  if (rKey && photos.rooms?.[gedung]?.[ruangan!]) {
    return photos.rooms[gedung][ruangan!];
  }

  // 3. Fallback: search across buildings for the room name if building name slightly differs
  if (rKey && photos.byRoomName) {
    for (const [bKey, roomMap] of Object.entries(photos.byRoomName)) {
      if ((bKey.includes(gKey) || gKey.includes(bKey)) && roomMap[rKey]) {
        return roomMap[rKey];
      }
    }
  }

  // 4. Fallback: building photo via building name or abbreviation
  if (photos.byBuildingName?.[gKey]) {
    return photos.byBuildingName[gKey];
  }

  // 5. Fallback: partial match on building name
  if (photos.byBuildingName) {
    for (const [bKey, photo] of Object.entries(photos.byBuildingName)) {
      if ((bKey.includes(gKey) || gKey.includes(bKey)) && photo) {
        return photo;
      }
    }
  }

  // 6. Fallback: building photo via building ID
  if (photos.buildings?.[gedung]) {
    return photos.buildings[gedung];
  }

  return null;
}

// ─── Time ───────────────────────────────────────────────────────────────────

export interface TimeRange {
  /** Minutes since midnight. */
  start: number;
  end: number;
}

const MINUTES_PER_DAY = 24 * 60;
export const WHOLE_DAY: TimeRange = { start: 0, end: MINUTES_PER_DAY };
const JAM_PATTERN = /^(\d{1,2})[:.](\d{2})\s*-\s*(\d{1,2})[:.](\d{2})$/;
const CLOCK_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;

/**
 * Reads SIMPEL's free-text `jam`. Returns null when it can't: callers treat that
 * as the whole day, so an unreadable entry can block too much but never lets a
 * clash through.
 */
export function parseJam(jam: string | null | undefined): TimeRange | null {
  if (!jam) return null;
  const normalized = jam
    .replace(/wib/gi, '')
    .replace(/[‒-―]/g, '-')
    .replace(/\s*(s\/d|s\.d\.?|sampai(\s+dengan)?)\s*/gi, ' - ')
    .trim();
  const match = normalized.match(JAM_PATTERN);
  if (!match) return null;

  const [startHour, startMinute, endHour, endMinute] = match.slice(1).map(Number);
  if (startMinute > 59 || endMinute > 59) return null;
  const start = startHour * 60 + startMinute;
  const end = endHour * 60 + endMinute;
  if (start >= MINUTES_PER_DAY || end > MINUTES_PER_DAY || end <= start) return null;
  return { start, end };
}

export function jamRange(jam: string | null | undefined): TimeRange {
  return parseJam(jam) ?? WHOLE_DAY;
}

/** Touching ends do not clash: 08:00-10:00 and 10:00-12:00 can both be booked. */
export function slotsOverlap(a: string | null | undefined, b: string | null | undefined): boolean {
  const first = jamRange(a);
  const second = jamRange(b);
  return first.start < second.end && second.start < first.end;
}

/** Strict "HH:MM" (00:00-23:59), the format of an `<input type="time">`. */
export function parseClock(value: string): number | null {
  const match = value.trim().match(CLOCK_PATTERN);
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

/** The `jam` SAKU writes; SIMPEL shows it with " WIB" appended. */
export function formatJam(start: string, end: string): string {
  return `${start.trim()} - ${end.trim()}`;
}

/** Today's date and the minutes since midnight, on the campus clock. */
export function jakartaNow(date: Date = new Date()): { date: string; minutes: number } {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: VENUE_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const part = (type: string) => parts.find((entry) => entry.type === type)?.value ?? '';
  return {
    date: `${part('year')}-${part('month')}-${part('day')}`,
    minutes: Number(part('hour')) * 60 + Number(part('minute')),
  };
}

export function isValidDateString(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

export function addDays(dateString: string, days: number): string {
  const [year, month, day] = dateString.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

/**
 * Returns all dates from startDate to endDate (inclusive), formatted as YYYY-MM-DD.
 * If endDate is not provided or equals startDate, returns [startDate].
 * Returns an empty array if dates are invalid, endDate < startDate, or exceeds MAX_MULTI_DAY_RANGE.
 */
export function getDateRangeList(startDate: string, endDate?: string | null): string[] {
  if (!isValidDateString(startDate)) return [];
  if (!endDate || endDate === startDate) return [startDate];
  if (!isValidDateString(endDate)) return [];
  if (endDate < startDate) return [];

  const dates: string[] = [];
  let current = startDate;
  for (let i = 0; i < MAX_MULTI_DAY_RANGE; i++) {
    dates.push(current);
    if (current === endDate) break;
    current = addDays(current, 1);
  }
  if (dates[dates.length - 1] !== endDate) {
    return [];
  }
  return dates;
}

// ─── Equipment lines ────────────────────────────────────────────────────────

/** SIMPEL always writes a quantity, including "1x". */
export function formatFacility(qty: number, name: string): string {
  return `${qty}x ${name}`;
}

export function parseFacility(line: string): { qty: number; name: string } {
  const match = line.match(/^(\d+)x\s*(.*)$/);
  if (match) return { qty: parseInt(match[1], 10), name: match[2].trim() };
  return { qty: 1, name: line.trim() };
}

// ─── Matching, the way SIMPEL does it ───────────────────────────────────────
// SIMPEL stores names, not ids, and compares them loosely: two names match when
// one contains the other. These helpers reproduce that so both apps count the
// same bookings.

function lower(value: string): string {
  return value.toLowerCase().trim();
}

function eitherContains(a: string, b: string): boolean {
  if (!a || !b) return false;
  return a.includes(b) || b.includes(a);
}

function withoutQuantity(line: string): string {
  return lower(line.replace(/^\d+x\s*/, ''));
}

/** SIMPEL's lookup of the building behind a booking's free-text `gedung`. */
export function findBuilding(
  buildings: SimpelBuilding[],
  gedungName: string,
): SimpelBuilding | undefined {
  const target = lower(gedungName);
  if (!target) return undefined;
  return buildings.find(
    (building) =>
      eitherContains(lower(building.nama), target) ||
      (lower(building.singkatan) !== '' && lower(building.singkatan).includes(target)),
  );
}

export function findRoom(building: SimpelBuilding | undefined, roomName: string): SimpelRoom | undefined {
  const target = lower(roomName);
  return building?.ruanganList.find((room) => lower(room.nama) === target);
}

/**
 * The names in a booking's `ruangan`: SIMPEL stores several rooms as one text,
 * "Lapangan 1, Lapangan 2". A listed room may have a comma in its own name.
 * Empty for a whole-building booking.
 */
export function roomNames(ruangan: string, listed: readonly string[]): string[] {
  if (isWholeBuilding(ruangan)) return [];
  if (listed.some((name) => lower(name) === lower(ruangan))) return [ruangan.trim()];
  return ruangan.split(',').map((name) => name.trim()).filter((name) => !isWholeBuilding(name));
}

/** The listed rooms a booking holds, in the building's order. Port of SIMPEL's `getMatchingRooms`. */
export function findRooms(building: SimpelBuilding | undefined, ruangan: string): SimpelRoom[] {
  if (!building) return [];
  const names = roomNames(ruangan, building.ruanganList.map((room) => room.nama)).map(lower);
  if (names.length === 1) return building.ruanganList.filter((room) => lower(room.nama) === names[0]).slice(0, 1);
  return building.ruanganList.filter((room) => names.includes(lower(room.nama)));
}

/**
 * The fixtures of a booking's rooms, added up: "Net (1)" twice is "Net (2)".
 * Port of SIMPEL's `combineRoomsBuiltInFacilities`, quirks included, because
 * both apps compare these strings at the handover.
 */
export function combinedFixtures(rooms: readonly SimpelRoom[]): string[] {
  if (rooms.length < 2) return rooms[0]?.fasilitasBawaan ?? [];
  const totals = new Map<string, { name: string; qty: number; prefixed: boolean }>();
  for (const line of rooms.flatMap((room) => room.fasilitasBawaan)) {
    const clean = line.trim();
    if (!clean) continue;
    const suffix = clean.match(/^(.*?)\s*\((\d+)\)$/);
    const prefix = suffix ? null : clean.match(/^(\d+)x\s*(.*)$/i);
    const name = suffix ? suffix[1].trim() : prefix ? prefix[2].trim() : clean;
    const qty = parseInt(suffix?.[2] ?? prefix?.[1] ?? '1', 10) || 1;
    const total = totals.get(lower(name));
    if (total) total.qty += qty;
    else totals.set(lower(name), { name, qty, prefixed: !!prefix });
  }
  return [...totals.values()].map(({ name, qty, prefixed }) => (prefixed ? `${qty}x ${name}` : `${name} (${qty})`));
}

/**
 * Whether a booking's `gedung` refers to this building. Older SIMPEL bookings
 * use short names ("GOR Unipdu", "Gedung GKB A"), so besides SIMPEL's own
 * contains-either-way rule this also accepts the abbreviation. Matching too
 * much only blocks more, which is the safe direction.
 */
export function bookingInBuilding(
  bookingGedung: string,
  building: Pick<SimpelBuilding, 'nama' | 'singkatan'>,
): boolean {
  const target = lower(bookingGedung);
  const nama = lower(building.nama);
  if (!target || !nama) return false;
  if (eitherContains(target, nama)) return true;
  if (target.replace(/\s+/g, '') === nama.replace(/\s+/g, '')) return true;
  const singkatan = lower(building.singkatan);
  return singkatan.length >= 3 && eitherContains(target, singkatan);
}

// ─── Availability ───────────────────────────────────────────────────────────

/** Rejected, finished and returned bookings no longer hold the room. */
const RELEASED_STATUSES = new Set(['ditolak', 'selesai', 'dikembalikan']);

/**
 * Pending requests hold the room too, as they do in SIMPEL's booking form: a
 * request made first keeps its claim while Biro Umum reviews it.
 */
export function occupiesRoom(booking: Pick<SimpelBooking, 'status'>): boolean {
  return !RELEASED_STATUSES.has(booking.status);
}

export interface SlotRequest {
  waktu: string;
  jam: string;
  building: Pick<SimpelBuilding, 'nama' | 'singkatan'>;
  ruangan: string;
}

/** A booking without a room takes the whole building; SIMPEL stores that as "" or "-". */
export function isWholeBuilding(ruangan: string): boolean {
  const room = ruangan.trim();
  return room === '' || room === '-';
}

/** Whether two `ruangan` texts name a room in common. Port of SIMPEL's `roomsOverlap`. */
export function sharesRoom(a: string, b: string): boolean {
  const rooms = lower(b).split(',').map((room) => room.trim());
  return lower(a).split(',').some((room) => room.trim() !== '' && rooms.includes(room.trim()));
}

/**
 * Bookings that already hold this room at overlapping hours on that date. A
 * whole-building booking clashes with every room in the building, both ways,
 * as in SIMPEL's `holdersOf`.
 */
export function findRoomConflicts<T extends BookingSlot>(
  bookings: T[],
  request: SlotRequest,
  excludeId?: string,
): T[] {
  const wholeBuilding = isWholeBuilding(request.ruangan);
  return bookings.filter(
    (booking) =>
      booking.id !== excludeId &&
      occupiesRoom(booking) &&
      booking.waktu === request.waktu &&
      (wholeBuilding || isWholeBuilding(booking.ruangan) || sharesRoom(booking.ruangan, request.ruangan)) &&
      bookingInBuilding(booking.gedung, request.building) &&
      slotsOverlap(booking.jam, request.jam),
  );
}

export type EquipmentSource = 'room' | 'building' | 'global';

export interface EquipmentAvailability {
  /** The catalog name the request resolved to. */
  name: string;
  /** room: built into the room (always available); building/global: counted stock. */
  source: EquipmentSource;
  total: number;
  allocated: number;
  remaining: number;
}

export interface AvailabilityContext {
  buildings: SimpelBuilding[];
  equipment: SimpelEquipment[];
  /** Every booking on `waktu` (others are ignored). */
  bookings: BookingSlot[];
  waktu: string;
  jam: string;
  gedung: string;
  ruangan: string;
  excludeId?: string;
}

/**
 * The equipment part of SIMPEL's `approvalProblem`, for one line. Three tiers: built into the room (free), this building's
 * inventory (shared by bookings in the same building), campus-wide stock
 * (shared by everyone). Only approved bookings consume stock, as in SIMPEL.
 * Returns null when the item is in no catalog.
 */
export function equipmentAvailability(
  context: AvailabilityContext,
  line: string,
): EquipmentAvailability | null {
  const wanted = withoutQuantity(line);
  if (!wanted) return null;

  const building = findBuilding(context.buildings, context.gedung);
  const fixtures = findRooms(building, context.ruangan).flatMap((room) => room.fasilitasBawaan);
  if (fixtures.some((builtIn) => eitherContains(lower(builtIn), wanted))) {
    return {
      name: parseFacility(line).name,
      source: 'room',
      total: Number.POSITIVE_INFINITY,
      allocated: 0,
      remaining: Number.POSITIVE_INFINITY,
    };
  }

  let name: string;
  let total: number;
  let isGlobal = false;
  const buildingItem = building?.inventarisList.find((item) => eitherContains(lower(item.nama), wanted));
  if (buildingItem) {
    name = buildingItem.nama;
    total = buildingItem.jumlah;
  } else {
    const globalItem = context.equipment.find((item) => eitherContains(lower(item.nama), wanted));
    if (!globalItem) return null;
    name = globalItem.nama;
    total = globalItem.totalStok;
    isGlobal = true;
  }

  let allocated = 0;
  for (const booking of context.bookings) {
    if (
      booking.id === context.excludeId ||
      booking.status !== 'disetujui' ||
      booking.waktu !== context.waktu ||
      !slotsOverlap(booking.jam, context.jam)
    ) {
      continue;
    }
    // Building items are only lent within their building; global items anywhere.
    const sameBuilding = !!building && eitherContains(lower(booking.gedung), lower(building.nama));
    if (!isGlobal && !sameBuilding) continue;

    const bookingFixtures = findRooms(findBuilding(context.buildings, booking.gedung), booking.ruangan)
      .flatMap((room) => room.fasilitasBawaan);
    for (const bookedLine of booking.fasilitasTambahan) {
      const booked = withoutQuantity(bookedLine);
      if (!booked) continue;
      // Built into that booking's room, so it never came out of shared stock.
      if (bookingFixtures.some((builtIn) => eitherContains(lower(builtIn), booked))) continue;
      if (eitherContains(booked, wanted)) allocated += parseFacility(bookedLine).qty;
    }
  }

  return { name, source: isGlobal ? 'global' : 'building', total, allocated, remaining: total - allocated };
}

export interface EquipmentShortage {
  name: string;
  requested: number;
  remaining: number;
}

export function findEquipmentShortages(
  context: AvailabilityContext,
  lines: string[],
): EquipmentShortage[] {
  const shortages: EquipmentShortage[] = [];
  for (const line of lines) {
    const availability = equipmentAvailability(context, line);
    if (!availability || availability.source === 'room') continue;
    const { qty } = parseFacility(line);
    if (availability.remaining < qty) {
      shortages.push({ name: availability.name, requested: qty, remaining: Math.max(0, availability.remaining) });
    }
  }
  return shortages;
}

export function describeShortages(shortages: EquipmentShortage[]): string {
  return shortages
    .map((item) => `${item.name} (sisa ${item.remaining}, diminta ${item.requested})`)
    .join(', ');
}

/** Campus-wide items offered with a building, minus those the building stocks itself (as SIMPEL's form does). */
export function globalEquipmentFor(
  building: SimpelBuilding | undefined,
  equipment: SimpelEquipment[],
): SimpelEquipment[] {
  return equipment.filter(
    (item) =>
      !building?.inventarisList.some((buildingItem) => eitherContains(lower(buildingItem.nama), lower(item.nama))),
  );
}

// ─── A reservation request ──────────────────────────────────────────────────

export interface EquipmentRequestLine {
  name: string;
  qty: number;
}

/** One place, date and time window, as the form sends it. */
export interface ReservationSlotRequest {
  gedungId: string;
  ruangan: string;
  waktu: string;
  jamMulai: string;
  jamSelesai: string;
}

export interface VenueReservationRequest {
  slots: ReservationSlotRequest[];
  kegiatan: string;
  pemohon: string;
  kontak: string;
  /** Prepared for every slot. */
  equipment: EquipmentRequestLine[];
  /** Optional link to a SAKU event (e.g. a Proposal Kegiatan id). */
  sakuEventId?: string;
  suratName?: string;
  suratBase64?: string;
  suratFiles?: Array<{ name: string; base64: string }>;
}

function readSlots(data: Record<string, unknown>): ReservationSlotRequest[] {
  const slot = (raw: Record<string, unknown>): ReservationSlotRequest => ({
    gedungId: text(raw.gedungId),
    ruangan: text(raw.ruangan),
    waktu: text(raw.waktu),
    jamMulai: text(raw.jamMulai),
    jamSelesai: text(raw.jamSelesai),
  });
  // One more than allowed, so a request that is too long is refused rather than cut short.
  if (Array.isArray(data.slots)) return data.slots.slice(0, MAX_RESERVATION_SLOTS + 1).map(record).map(slot);

  // A form opened before requests could hold several places sends one place and a range of dates.
  const first = slot(data);
  const until = text(data.waktuSelesai);
  if (!until) return [first];
  const dates = getDateRangeList(first.waktu, until);
  return dates.length > 0 ? dates.map((waktu) => ({ ...first, waktu })) : [{ ...first, waktu: '' }];
}

/** Coerces an untrusted JSON body into the request shape; validation comes next. */
export function parseReservationRequest(body: unknown): VenueReservationRequest {
  const data = record(body);
  const equipment = Array.isArray(data.equipment) ? data.equipment : [];
  const suratFilesRaw = Array.isArray(data.suratFiles) ? data.suratFiles : [];
  const suratFiles = suratFilesRaw
    .map(record)
    .filter((f) => typeof f.name === 'string' && typeof f.base64 === 'string' && (f.base64 as string).startsWith('data:'))
    .map((f) => ({ name: text(f.name), base64: f.base64 as string }));
  // A form opened before the files were sent as a list has one letter, in fields of its own.
  const singleName = suratFiles[0]?.name || text(data.suratName) || undefined;
  const singleBase64 = suratFiles[0]?.base64 ||
    (typeof data.suratBase64 === 'string' && data.suratBase64.startsWith('data:') ? data.suratBase64 : undefined);

  return {
    slots: readSlots(data),
    kegiatan: text(data.kegiatan),
    pemohon: text(data.pemohon),
    kontak: text(data.kontak),
    equipment: equipment.map(record).map((line) => ({
      name: text(line.name),
      qty: typeof line.qty === 'number' ? line.qty : Number(line.qty),
    })),
    sakuEventId: text(data.sakuEventId) || undefined,
    suratName: singleName,
    suratBase64: singleBase64,
    suratFiles: suratFiles.length > 0 ? suratFiles : undefined,
  };
}

/** A slot whose place is in SIMPEL's catalog and whose time is still ahead. */
export interface ReservationSlot {
  building: SimpelBuilding;
  room: SimpelRoom;
  waktu: string;
  jam: string;
}

export interface ValidatedReservation {
  /** In the order they were sent. */
  slots: ReservationSlot[];
  kegiatan: string;
  pemohon: string;
  kontak: string;
  /** Canonical lines, e.g. "2x Mic Wireless Shure". */
  fasilitasTambahan: string[];
  sakuEventId?: string;
  suratName?: string;
  suratBase64?: string;
  suratFiles?: Array<{ name: string; base64: string }>;
}

export type ValidationResult =
  | { ok: true; value: ValidatedReservation }
  | { ok: false; error: string };

export function textFieldError(value: string, label: string, maxLength: number): string | null {
  if (!value) return `${label} wajib diisi.`;
  if (value.length > maxLength) return `${label} maksimal ${maxLength} karakter.`;
  // SIMPEL renders these values as HTML in its notification bell.
  if (/[<>]/.test(value)) return `${label} tidak boleh memuat tanda < atau >.`;
  return null;
}

/** The number Pekarya call to coordinate the handover: digits, spaces and + ( ) -, 8 to 15 digits. */
export function contactNumberError(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return 'Nomor WhatsApp wajib diisi.';
  const digits = trimmed.replace(/\D/g, '');
  if (!/^[0-9+()\-\s]+$/.test(trimmed) || digits.length < 8 || digits.length > 15) {
    return 'Nomor telepon / WhatsApp tidak valid.';
  }
  return null;
}

/** Looks up a slot's place and checks its date and hours. A text says what is wrong with it. */
export function resolveSlot(
  slot: ReservationSlotRequest,
  buildings: SimpelBuilding[],
  now: { date: string; minutes: number },
): ReservationSlot | string {
  const { waktu, jamMulai, jamSelesai } = slot;
  if (!isValidDateString(waktu)) return 'Tanggal reservasi tidak valid.';
  if (waktu < now.date) return 'Tanggal reservasi sudah lewat.';
  if (waktu > addDays(now.date, RESERVATION_HORIZON_DAYS)) {
    return 'Reservasi hanya dapat dibuat paling lama satu tahun ke depan.';
  }

  const start = parseClock(jamMulai);
  const end = parseClock(jamSelesai);
  if (start === null || end === null) return 'Jam mulai dan jam selesai wajib diisi (format JJ:MM).';
  if (end <= start) return 'Jam selesai harus setelah jam mulai.';
  if (waktu === now.date && end <= now.minutes) return 'Jam reservasi hari ini sudah lewat.';

  const building = buildings.find((candidate) => candidate.id === slot.gedungId);
  if (!building) return 'Gedung tidak ditemukan di SIMPEL.';
  const room = findRoom(building, slot.ruangan);
  if (!room) return 'Ruangan tidak ditemukan di gedung tersebut.';
  if (lower(room.status) === 'maintenance') {
    return `Ruangan ${room.nama} sedang dalam perawatan dan tidak dapat dipesan.`;
  }
  return { building, room, waktu, jam: formatJam(jamMulai, jamSelesai) };
}

/** The catalog entry an equipment name stands for in one building: its own inventory first, then campus stock. */
export function catalogItem(
  name: string,
  building: SimpelBuilding,
  equipment: SimpelEquipment[],
): { nama: string; total: number } | null {
  const own = building.inventarisList.find((item) => lower(item.nama) === lower(name));
  if (own) return { nama: own.nama, total: own.jumlah };
  const shared = equipment.find((item) => lower(item.nama) === lower(name));
  return shared ? { nama: shared.nama, total: shared.totalStok } : null;
}

/**
 * Everything that can be checked without looking at other bookings. There is
 * no human review after this, so it is deliberately strict.
 */
export function validateReservationRequest(
  request: VenueReservationRequest,
  catalog: { buildings: SimpelBuilding[]; equipment: SimpelEquipment[] },
  now: { date: string; minutes: number },
): ValidationResult {
  const fail = (error: string): ValidationResult => ({ ok: false, error });

  if (request.slots.length === 0) return fail('Pilih tempat dan waktu kegiatan.');
  if (request.slots.length > MAX_RESERVATION_SLOTS) {
    return fail(`Maksimal ${MAX_RESERVATION_SLOTS} jadwal dalam satu reservasi.`);
  }
  const slots: ReservationSlot[] = [];
  for (const [index, requested] of request.slots.entries()) {
    const slot = resolveSlot(requested, catalog.buildings, now);
    if (typeof slot === 'string') return fail(request.slots.length > 1 ? `Jadwal ${index + 1}: ${slot}` : slot);
    slots.push(slot);
  }

  const textError =
    textFieldError(request.kegiatan, 'Nama kegiatan', MAX_KEGIATAN_LENGTH) ||
    textFieldError(request.pemohon, 'Nama pemohon / unit', MAX_PEMOHON_LENGTH);
  if (textError) return fail(textError);

  const contactError = contactNumberError(request.kontak);
  if (contactError) return fail(contactError);

  if (request.sakuEventId && !/^[A-Za-z0-9_-]{1,120}$/.test(request.sakuEventId)) {
    return fail('ID kegiatan terkait tidak valid.');
  }

  const letters = request.suratFiles ?? (request.suratBase64 ? [{ base64: request.suratBase64 }] : []);
  if (letters.reduce((bytes, { base64 }) => bytes + dataUrlBytes(base64), 0) > MAX_SURAT_BYTES) {
    return fail(SURAT_TOO_LARGE);
  }

  if (request.equipment.length > MAX_EQUIPMENT_LINES) {
    return fail(`Maksimal ${MAX_EQUIPMENT_LINES} jenis peralatan per reservasi.`);
  }
  const buildings = [...new Set(slots.map((slot) => slot.building))];
  const seen = new Set<string>();
  const fasilitasTambahan: string[] = [];
  for (const line of request.equipment) {
    if (!line.name) return fail('Nama peralatan tidak boleh kosong.');
    const key = lower(line.name);
    if (seen.has(key)) return fail(`Peralatan "${line.name}" dipilih lebih dari sekali.`);
    seen.add(key);

    // Each slot gets the equipment, so every building has to have it.
    const items = buildings.map((building) => catalogItem(line.name, building, catalog.equipment));
    const missing = items.indexOf(null);
    if (missing >= 0) {
      return fail(`Peralatan "${line.name}" tidak ada di ${buildings.length > 1 ? buildings[missing].nama : 'katalog SIMPEL'}.`);
    }
    const found = items.filter((item) => item !== null);
    const [{ nama }] = found;
    if (!Number.isInteger(line.qty) || line.qty < 1) {
      return fail(`Jumlah ${nama} harus bilangan bulat minimal 1.`);
    }
    const stock = Math.min(...found.map((item) => item.total));
    if (line.qty > stock) return fail(`Jumlah ${nama} melebihi stok SIMPEL (${stock}).`);
    fasilitasTambahan.push(formatFacility(line.qty, nama));
  }

  return {
    ok: true,
    value: {
      slots,
      kegiatan: request.kegiatan,
      pemohon: request.pemohon,
      kontak: request.kontak,
      fasilitasTambahan,
      sakuEventId: request.sakuEventId,
      suratName: request.suratName,
      suratBase64: request.suratBase64,
      suratFiles: request.suratFiles,
    },
  };
}

const NUMBER_LIST = new Intl.ListFormat('id-ID');

/** Slot numbers in a sentence: "2", "1 dan 2" or "1, 2, dan 3". */
export function slotNumbers(numbers: readonly number[]): string {
  return NUMBER_LIST.format(numbers.map(String));
}

export interface SlotProblem {
  /** A full sentence, e.g. "Sudah terpakai jam 08:00 - 10:00 (Rapat Senat)." */
  text: string;
  /** The place is free, but not everything asked for can be there. */
  aboutEquipment: boolean;
}

/**
 * What stands in the way of each slot, in the order given; null for a slot that can be booked,
 * or that the form has not filled in yet. `bookings` holds every date asked for, classes
 * included. The form and the server share this, so the form shows what the server would refuse.
 */
export function slotProblems(
  slots: readonly (ReservationSlot | null)[],
  fasilitasTambahan: string[],
  catalog: { buildings: SimpelBuilding[]; equipment: SimpelEquipment[] },
  bookings: readonly (BookingSlot & { kegiatan?: string })[],
): (SlotProblem | null)[] {
  // Slots at the same hours also use up each other's equipment.
  const own: BookingSlot[] = slots.flatMap((slot, index) => slot ? [{
    id: `jadwal-${index}`,
    status: 'disetujui',
    waktu: slot.waktu,
    jam: slot.jam,
    gedung: slot.building.nama,
    ruangan: slot.room.nama,
    fasilitasTambahan,
  }] : []);
  return slots.map((slot, index) => {
    if (!slot) return null;
    const { building, room, waktu, jam } = slot;
    const taken = findRoomConflicts([...bookings], { waktu, jam, building, ruangan: room.nama });
    if (taken.length > 0) {
      const holders = taken.map((entry) => `${entry.jam} (${entry.kegiatan || 'kegiatan lain'})`).join('; ');
      const how = taken.every(({ status }) => status === CLASS_STATUS) ? 'Dipakai kuliah' : 'Sudah terpakai';
      return { text: `${how} jam ${holders}.`, aboutEquipment: false };
    }
    const doubled = slots.flatMap((other, position) =>
      other && position !== index && other.building.id === building.id && other.room.nama === room.nama &&
      other.waktu === waktu && slotsOverlap(other.jam, jam) ? [position + 1] : []);
    if (doubled.length > 0) return { text: `Bertumpuk dengan jadwal ${slotNumbers(doubled)}.`, aboutEquipment: false };
    const missing = fasilitasTambahan
      .map((line) => parseFacility(line).name)
      .filter((name) => !catalogItem(name, building, catalog.equipment));
    if (missing.length > 0) return { text: `${missing.join(', ')} tidak ada di ${building.nama}.`, aboutEquipment: true };
    const shortages = findEquipmentShortages(
      { ...catalog, bookings: [...bookings, ...own], waktu, jam, gedung: building.nama, ruangan: room.nama, excludeId: `jadwal-${index}` },
      fasilitasTambahan,
    );
    return shortages.length > 0 ? { text: `Peralatan tidak mencukupi: ${describeShortages(shortages)}.`, aboutEquipment: true } : null;
  });
}

export interface ReservationActor {
  uid: string;
  role: string;
  email: string | null;
  displayName: string;
  /**
   * The accounts of the caller's SatKer (Master SatKer), the caller included.
   * Their reservations count as the caller's own. Absent means just the caller.
   */
  peerUids?: readonly string[];
}

/** Whether a booking made by `sakuUid` belongs to the caller or to the caller's SatKer. */
export function isOwnReservation(
  sakuUid: unknown,
  caller: Pick<ReservationActor, 'uid' | 'peerUids'>,
): boolean {
  if (typeof sakuUid !== 'string' || !sakuUid) return false;
  return sakuUid === caller.uid || Boolean(caller.peerUids?.includes(sakuUid));
}

/**
 * The id is not count-based like SIMPEL's own (`PJM-0<count+101>`), so two
 * writers can never produce the same one.
 */
export function sakuBookingId(nowMillis: number, randomSuffix: string): string {
  return `PJM-S-${nowMillis.toString(36).toUpperCase()}-${randomSuffix.toUpperCase()}`;
}

/** Links the bookings of a request with several slots. */
export function sakuGroupId(nowMillis: number, randomSuffix: string): string {
  return `GRP-S-${nowMillis.toString(36).toUpperCase()}-${randomSuffix.toUpperCase()}`;
}

/** Whether slots in date order are one place at the same hours on consecutive days. */
function isDailyRun(slots: readonly ReservationSlot[]): boolean {
  const [first] = slots;
  return slots.length > 1 && slots.every((slot, index) => index === 0 || (
    slot.building.id === first.building.id && slot.room.nama === first.room.nama && slot.jam === first.jam &&
    slot.waktu === addDays(slots[index - 1].waktu, 1)
  ));
}

/** One booking per slot, in date order: normal SIMPEL bookings, already approved, plus SAKU's extra fields. */
export function buildSakuBookings(input: {
  /** One per slot. */
  ids: readonly string[];
  groupId: string;
  reservation: ValidatedReservation;
  actor: ReservationActor;
  nowIso: string;
  today: string;
}): SimpelBooking[] {
  const { ids, reservation, actor } = input;
  const slots = [...reservation.slots].sort(byDateAndHours);
  const total = slots.length;
  const daily = isDailyRun(slots);
  return slots.map((slot, position) => withoutUndefined<SimpelBooking>({
    id: ids[position],
    pemohon: reservation.pemohon,
    // An existing SIMPEL type, so SIMPEL's pages need no change. Staff requests
    // use it too, and they skip the student (BAK) review as this does.
    tipePemohon: 'tu',
    kontak: reservation.kontak,
    gedung: slot.building.nama,
    ruangan: slot.room.nama,
    waktu: slot.waktu,
    jam: slot.jam,
    kegiatan: daily ? `${reservation.kegiatan} (Hari ${position + 1}/${total})` : reservation.kegiatan,
    status: 'disetujui',
    fasilitasTambahan: reservation.fasilitasTambahan,
    tanggalDibuat: input.today,
    createdByEmail: actor.email || undefined,
    source: 'saku',
    sakuUid: actor.uid,
    sakuRole: actor.role,
    sakuDisplayName: actor.displayName || undefined,
    sakuEventId: reservation.sakuEventId,
    autoApproved: true,
    createdAt: input.nowIso,
    ...(total > 1 ? { sakuGroupId: input.groupId, sakuGroupIndex: position + 1, sakuGroupTotal: total } : {}),
    sakuGroupDates: daily ? slots.map(({ waktu }) => waktu) : undefined,
    suratName: reservation.suratName || undefined,
    // Firestore allows 1 MiB per booking and 10 MiB per write, so the letter is stored once.
    ...(position === 0 ? {
      suratBase64: reservation.suratBase64 || undefined,
      suratFiles: reservation.suratFiles && reservation.suratFiles.length > 1
        ? reservation.suratFiles.map((file, index) => (index === 0 ? { name: file.name } : file))
        : undefined,
    } : { suratBookingId: reservation.suratBase64 ? ids[0] : undefined }),
  }));
}

// ─── Lifecycle ──────────────────────────────────────────────────────────────

export type ReservationPhase =
  | 'menunggu'
  | 'terjadwal'
  | 'diserahkan'
  | 'diterima'
  | 'menunggu_checkin'
  | 'selesai'
  | 'dibatalkan'
  | 'ditolak';

export const RESERVATION_PHASE_LABELS: Record<ReservationPhase, string> = {
  menunggu: 'Menunggu Biro Umum',
  terjadwal: 'Terjadwal',
  diserahkan: 'Fasilitas Diserahkan',
  diterima: 'Sedang Dipakai',
  menunggu_checkin: 'Menunggu Check-in Pekarya',
  selesai: 'Selesai',
  dibatalkan: 'Dibatalkan',
  ditolak: 'Ditolak',
};

export type LifecycleFields = Pick<
  SimpelBooking,
  | 'status'
  | 'serahTerimaSelesai'
  | 'peminjamDiterima'
  | 'peminjamSiapKembali'
  | 'fasilitasDiserahkan'
  | 'cancelledBy'
> & {
  waktu?: string;
};

/** Where a booking stands, following SIMPEL's flags in the order SIMPEL sets them. */
export function reservationPhase(
  booking: LifecycleFields,
  today: string = jakartaNow().date,
): ReservationPhase {
  if (booking.status === 'selesai' || booking.status === 'dikembalikan') return 'selesai';
  if (booking.status === 'ditolak') return booking.cancelledBy ? 'dibatalkan' : 'ditolak';

  // If the reservation date is strictly in the past (campus timezone), the event
  // has already concluded, so its phase evaluates to 'selesai'.
  if (booking.waktu && isValidDateString(booking.waktu) && booking.waktu < today) {
    return 'selesai';
  }

  if (booking.status !== 'disetujui') return 'menunggu';
  if (!booking.serahTerimaSelesai) return 'terjadwal';
  if (!booking.peminjamDiterima) return 'diserahkan';
  if (!booking.peminjamSiapKembali) return 'diterima';
  return 'menunggu_checkin';
}

export function isActivePhase(phase: ReservationPhase): boolean {
  return phase !== 'selesai' && phase !== 'dibatalkan' && phase !== 'ditolak';
}

export const RESERVATION_ACTIONS = ['cancel', 'confirm-receipt', 'ready-return'] as const;
export type ReservationAction = (typeof RESERVATION_ACTIONS)[number];

export function isReservationAction(value: unknown): value is ReservationAction {
  return typeof value === 'string' && (RESERVATION_ACTIONS as readonly string[]).includes(value);
}

export function handoverStarted(
  booking: Pick<SimpelBooking, 'serahTerimaSelesai' | 'fasilitasDiserahkan'>,
): boolean {
  return !!booking.serahTerimaSelesai || (booking.fasilitasDiserahkan?.length ?? 0) > 0;
}

/** The buttons SIMPEL shows its own borrowers, in the same order. */
export function canPerformReservationAction(
  booking: LifecycleFields,
  action: ReservationAction,
  today: string = jakartaNow().date,
): boolean {
  const phase = reservationPhase(booking, today);
  switch (action) {
    case 'cancel':
      // Once Pekarya start handing things over, cancelling is Biro Umum's call.
      return (phase === 'menunggu' || phase === 'terjadwal') && !handoverStarted(booking);
    case 'confirm-receipt':
      return phase === 'diserahkan';
    case 'ready-return':
      return phase === 'diterima';
  }
}

export function allowedReservationActions(
  booking: LifecycleFields,
  today: string = jakartaNow().date,
): ReservationAction[] {
  return RESERVATION_ACTIONS.filter((action) => canPerformReservationAction(booking, action, today));
}

/** Why an action was refused, for the 409 answer. */
export function reservationActionRefusal(
  booking: LifecycleFields,
  action: ReservationAction,
  today: string = jakartaNow().date,
): string {
  const phase = reservationPhase(booking, today);
  if (!isActivePhase(phase)) {
    return `Reservasi ini sudah ${RESERVATION_PHASE_LABELS[phase].toLowerCase()}.`;
  }
  switch (action) {
    case 'cancel':
      return 'Serah terima sudah dimulai, jadi reservasi tidak dapat dibatalkan dari SAKU. Hubungi Biro Umum.';
    case 'confirm-receipt':
      return phase === 'terjadwal' || phase === 'menunggu'
        ? 'Fasilitas belum diserahkan oleh Pekarya.'
        : 'Penerimaan fasilitas sudah dikonfirmasi.';
    case 'ready-return':
      if (phase === 'menunggu_checkin') return 'Pengembalian sudah dilaporkan. Menunggu check-in Pekarya.';
      return phase === 'diserahkan'
        ? 'Konfirmasi penerimaan fasilitas terlebih dahulu.'
        : 'Fasilitas belum diserahkan oleh Pekarya.';
  }
}

/** The only fields an action writes, so nothing SIMPEL set in the meantime is overwritten. */
export function reservationActionPatch(
  action: ReservationAction,
  options: { nowIso: string; cancelReason?: string; cancelledByAdmin?: boolean },
): Record<string, unknown> {
  switch (action) {
    case 'cancel': {
      const who = options.cancelledByAdmin
        ? 'Dibatalkan melalui SAKU oleh Super Admin'
        : 'Dibatalkan oleh pemohon melalui SAKU';
      const reason = options.cancelReason?.trim();
      return {
        status: 'ditolak',
        alasanPenolakan: reason ? `${who}: ${reason}` : who,
        cancelledBy: 'pemohon',
        cancelledAt: options.nowIso,
      };
    }
    case 'confirm-receipt':
      return { peminjamDiterima: true, peminjamDiterimaAt: options.nowIso };
    case 'ready-return':
      return { peminjamSiapKembali: true, peminjamSiapKembaliAt: options.nowIso };
  }
}

// ─── What the page receives ─────────────────────────────────────────────────

export interface ReservationView {
  id: string;
  kegiatan: string;
  pemohon: string;
  kontak: string;
  gedung: string;
  ruangan: string;
  waktu: string;
  jam: string;
  fasilitasTambahan: string[];
  status: string;
  phase: ReservationPhase;
  handoverStarted: boolean;
  alasanPenolakan: string | null;
  createdAt: string | null;
  ownerUid: string | null;
  ownerName: string | null;
  allowedActions: ReservationAction[];
  /** "jadwal 2/4", see `slotCaption`. */
  slotCaption: string;
  isOwner: boolean;
  suratName: string | null;
  hasSurat: boolean;
  suratCount: number;
}

export function toReservationView(
  booking: SimpelBooking,
  viewerRole?: string,
  viewerUid?: string,
  today: string = jakartaNow().date,
  /** The viewer's SatKer accounts: their bookings count as the viewer's own. */
  viewerPeerUids?: readonly string[],
): ReservationView {
  const isOwner = Boolean(viewerUid && isOwnReservation(booking.sakuUid, { uid: viewerUid, peerUids: viewerPeerUids }));
  const canAct = viewerRole === 'super_admin' || isOwner || (!viewerRole && !viewerUid);
  // The letter opens only for these viewers, so nobody else is offered it.
  const letter = canAct ? booking : null;

  return {
    id: booking.id,
    kegiatan: booking.kegiatan,
    pemohon: booking.pemohon,
    kontak: booking.kontak,
    gedung: booking.gedung,
    ruangan: booking.ruangan,
    waktu: booking.waktu,
    jam: booking.jam,
    fasilitasTambahan: booking.fasilitasTambahan,
    status: booking.status,
    phase: reservationPhase(booking, today),
    handoverStarted: handoverStarted(booking),
    alasanPenolakan: booking.alasanPenolakan ?? null,
    createdAt: booking.createdAt ?? null,
    ownerUid: booking.sakuUid ?? null,
    ownerName: booking.sakuDisplayName ?? null,
    allowedActions: canAct ? allowedReservationActions(booking, today) : [],
    slotCaption: slotCaption(booking),
    isOwner: viewerUid ? isOwner : true,
    suratName: letter?.suratName ?? null,
    hasSurat: Boolean(letter?.suratName || letter?.suratBase64 || letter?.suratFiles?.length),
    suratCount: letter?.suratFiles?.length || (letter?.suratName || letter?.suratBase64 ? 1 : 0),
  };
}

/** A reservation in the list, with what only the whole list and the catalog can tell. */
export interface ListedReservation extends ReservationView {
  /** Shared by the slots of one request, see `requestIds`. */
  requestId: string;
  /** Where on campus the building stands; '' when SIMPEL does not say. */
  lokasi: string;
}

/** Another booking on the chosen date: enough to show the room's schedule and count stock. */
export interface ScheduleEntry extends BookingSlot {
  kegiatan: string;
  pemohon: string;
}

export function toScheduleEntry(booking: SimpelBooking): ScheduleEntry {
  return {
    id: booking.id,
    status: booking.status,
    waktu: booking.waktu,
    jam: booking.jam,
    gedung: booking.gedung,
    ruangan: booking.ruangan,
    fasilitasTambahan: booking.fasilitasTambahan,
    kegiatan: booking.kegiatan,
    pemohon: booking.pemohon,
  };
}

// ─── Notifications in SIMPEL's bell (`simpel_emails`) ───────────────────────

export interface SimpelNotification {
  id: string;
  to: string;
  from: string;
  subject: string;
  bodyHtml: string;
  timestamp: string;
  read: boolean;
}

export interface NotificationDraft {
  to: string;
  subject: string;
  bodyHtml: string;
}

export function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

/** SIMPEL's own email template (`getEmailTemplateHtml`), with every value escaped. */
export function buildSimpelEmailHtml(
  title: string,
  intro: string,
  details: { label: string; value: string }[],
  alertText?: string,
  footer = 'Email ini dikirim otomatis oleh Sistem SIMPEL UNIPDU atas reservasi dari aplikasi SAKU. Mohon tidak membalas email ini.',
): string {
  const rows = details
    .map(
      (detail) => `
    <tr>
      <td style="padding: 8px; border-bottom: 1px solid #e2e8f0; font-weight: bold; color: #4a5568; width: 140px;">${escapeHtml(detail.label)}</td>
      <td style="padding: 8px; border-bottom: 1px solid #e2e8f0; color: #2d3748;">${escapeHtml(detail.value)}</td>
    </tr>
  `,
    )
    .join('');
  const alertBlock = alertText
    ? `
    <div style="background-color: #fffaf0; border-left: 4px solid #dd6b20; padding: 12px; margin-top: 15px; border-radius: 4px; font-size: 11px; color: #c05621;">
      <strong>PENTING:</strong> ${escapeHtml(alertText)}
    </div>
  `
    : '';

  return `
    <div style="font-family: 'Inter', Helvetica, Arial, sans-serif; background-color: #f7fafc; padding: 20px; border-radius: 12px; border: 1px solid #e2e8f0; max-width: 600px; margin: 0 auto; box-shadow: 0 4px 6px rgba(0,0,0,0.05);">
      <div style="border-bottom: 3px double #1a202c; padding-bottom: 15px; margin-bottom: 20px; text-align: center;">
        <h2 style="margin: 0; color: #059669; font-size: 16px; text-transform: uppercase; letter-spacing: 0.5px;">Universitas Pesantren Tinggi Darul 'Ulum Jombang</h2>
        <p style="margin: 3px 0 0 0; color: #718096; font-size: 10px; font-weight: bold;">SISTEM INFORMASI MANAJEMEN PEMINJAMAN FASILITAS KAMPUS (SIMPEL)</p>
      </div>
      <div style="background-color: #ffffff; padding: 20px; border-radius: 8px; border: 1px solid #edf2f7;">
        <h3 style="margin-top: 0; color: #2d3748; font-size: 14px; border-left: 3px solid #059669; padding-left: 8px;">${escapeHtml(title)}</h3>
        <p style="font-size: 12px; color: #4a5568; line-height: 1.6;">${escapeHtml(intro)}</p>
        <table style="width: 100%; border-collapse: collapse; font-size: 11px; margin-top: 15px;">
          <tbody>
            ${rows}
          </tbody>
        </table>
        ${alertBlock}
      </div>
      <div style="margin-top: 20px; text-align: center; font-size: 9px; color: #a0aec0;">
        <p>${escapeHtml(footer)}</p>
      </div>
    </div>
  `;
}

/** Same id and timestamp format SIMPEL uses, so its bell sorts and shows these alike. */
export function buildSimpelNotification(
  draft: NotificationDraft,
  now: Date,
  random: number,
): SimpelNotification {
  const timestamp = now.toLocaleDateString('id-ID', {
    timeZone: VENUE_TIME_ZONE,
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
  return {
    id: `EML-${now.getTime()}-${Math.floor(random) % 1000}`,
    to: draft.to,
    from: SIMPEL_SENDER_EMAIL,
    subject: draft.subject,
    bodyHtml: draft.bodyHtml,
    timestamp: `${timestamp} WIB`,
    read: false,
  };
}

// A notice can be about several slots of one request; everyone then gets one that lists them all.

/** "PJM-1", or "PJM-1 (+ 2 jadwal lainnya)". */
export function bookingNumbers(bookings: readonly SimpelBooking[]): string {
  return bookings[0].id + (bookings.length > 1 ? ` (+ ${bookings.length - 1} jadwal lainnya)` : '');
}

/** What several slots are for. Each day of an event on consecutive days is named "Pelatihan (Hari 1/3)"; together they are "Pelatihan". */
export function activityName(bookings: readonly Pick<SimpelBooking, 'kegiatan'>[]): string {
  const [{ kegiatan }] = bookings;
  return bookings.length > 1 ? kegiatan.replace(/ \(Hari \d+\/\d+\)$/, '') : kegiatan;
}

export function bookingDetails(bookings: readonly SimpelBooking[]) {
  const [first] = bookings;
  const several = bookings.length > 1;
  const equipmentOf = (booking: SimpelBooking) => booking.fasilitasTambahan.join(', ') || 'Tidak ada';
  // A revision can change the equipment of one slot only.
  const sameEquipment = bookings.every((booking) => equipmentOf(booking) === equipmentOf(first));
  const place = (booking: SimpelBooking) => `${booking.gedung} - ${booking.ruangan}`;
  const time = (booking: SimpelBooking) => `${booking.waktu} (${booking.jam} WIB)`;
  return [
    { label: 'Nomor PJM', value: bookingNumbers(bookings) },
    { label: 'Nama Pemohon', value: first.pemohon },
    { label: 'Kontak', value: first.kontak },
    ...(several
      ? bookings.map((booking, index) => ({
        // The slot's own number in its request, also when only some of the slots are decided.
        label: `Jadwal ${booking.sakuGroupIndex || index + 1}`,
        value: `${time(booking)}, ${place(booking)}${sameEquipment ? '' : `. Peralatan: ${equipmentOf(booking)}`}`,
      }))
      : [
        { label: 'Gedung & Ruangan', value: place(first) },
        { label: 'Tanggal & Jam', value: time(first) },
      ]),
    { label: 'Nama Kegiatan', value: activityName(bookings) },
    ...(sameEquipment ? [{ label: 'Peralatan Tambahan', value: equipmentOf(first) }] : []),
    ...(!several && slotCaption(first) ? [{ label: 'Bagian Pengajuan', value: slotCaption(first) }] : []),
  ];
}

export function reservationCreatedNotifications(bookings: readonly SimpelBooking[]): NotificationDraft[] {
  const details = bookingDetails(bookings);
  const numbers = bookingNumbers(bookings);
  return [
    {
      to: SIMPEL_FIELD_STAFF_EMAIL,
      subject: `[SIMPEL] Penugasan Serah Terima: Reservasi SAKU ${numbers}`,
      bodyHtml: buildSimpelEmailHtml(
        'Penugasan Serah Terima Fasilitas Baru',
        `Yth. Pekarya / PJ Fasilitas, reservasi ${numbers} dari aplikasi SAKU otomatis disetujui karena ruangan dan peralatan tersedia pada jam tersebut. Silakan siapkan ruangan dan lakukan serah terima kepada pemohon pada hari pelaksanaan.`,
        details,
        "Buka menu 'Penyerahan Fasilitas' untuk mencatat serah terima.",
      ),
    },
    {
      to: SIMPEL_BIRO_UMUM_EMAIL,
      subject: `[SIMPEL] Info: Reservasi SAKU ${numbers} Terjadwal Otomatis`,
      bodyHtml: buildSimpelEmailHtml(
        'Reservasi Otomatis dari SAKU',
        `Yth. Tim Biro Umum, ${bookings[0].pemohon} membuat reservasi melalui aplikasi SAKU. Reservasi ini langsung terjadwal karena ruangan dan peralatan tersedia pada jam tersebut.`,
        details,
        "Jika reservasi ini perlu dibatalkan, buka menu 'Persetujuan Peminjaman' dan klik 'Batalkan' sebelum serah terima dimulai.",
      ),
    },
  ];
}

/** `bookings`: the slots the action changed. Only a cancellation can cover several. */
export function reservationActionNotifications(
  bookings: readonly SimpelBooking[],
  action: ReservationAction,
): NotificationDraft[] {
  const [booking] = bookings;
  const details = bookingDetails(bookings);
  const numbers = bookingNumbers(bookings);
  switch (action) {
    case 'cancel':
      return [SIMPEL_FIELD_STAFF_EMAIL, SIMPEL_BIRO_UMUM_EMAIL].map((to) => ({
        to,
        subject: `[SIMPEL] Reservasi SAKU ${numbers} Dibatalkan`,
        bodyHtml: buildSimpelEmailHtml(
          'Reservasi Dibatalkan dari SAKU',
          `Reservasi ${numbers} untuk kegiatan "${activityName(bookings)}" dibatalkan melalui aplikasi SAKU, sehingga ruangan kembali tersedia dan serah terima tidak perlu disiapkan.`,
          [...details, { label: 'Keterangan', value: booking.alasanPenolakan || '-' }],
        ),
      }));
    case 'confirm-receipt':
      return [
        {
          to: SIMPEL_FIELD_STAFF_EMAIL,
          subject: `[SIMPEL] Konfirmasi Terima: PJM ${booking.id} Telah Diterima Pemohon`,
          bodyHtml: buildSimpelEmailHtml(
            'Konfirmasi Penerimaan Fasilitas oleh Pemohon',
            `Halo Pekarya / PJ Fasilitas Lapangan, pemohon ${booking.pemohon} telah mengonfirmasi melalui SAKU bahwa seluruh fasilitas dan akses ruangan untuk reservasi ${booking.id} telah diterima di lokasi kegiatan.`,
            [...details, { label: 'Status Serah Terima', value: 'DITERIMA & DIKONFIRMASI OLEH PEMOHON' }],
          ),
        },
      ];
    case 'ready-return':
      return [
        {
          to: SIMPEL_FIELD_STAFF_EMAIL,
          subject: `[SIMPEL] PEMBERITAHUAN: Acara ${booking.id} Selesai & Siap Dikembalikan`,
          bodyHtml: buildSimpelEmailHtml(
            'Pemberitahuan Kesiapan Pengembalian Logistik',
            `Yth. Pekarya & Staff Maintenance, pemohon ${booking.pemohon} melaporkan melalui SAKU bahwa kegiatan "${booking.kegiatan}" telah selesai. Kunci & fasilitas ruangan siap diperiksa untuk serah terima pengembalian.`,
            [...details, { label: 'Tindakan Anda', value: "Buka menu 'Maintenance & Pengembalian' untuk melakukan check-in." }],
          ),
        },
      ];
  }
}
