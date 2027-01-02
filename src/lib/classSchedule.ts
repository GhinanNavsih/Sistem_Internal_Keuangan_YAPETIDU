/**
 * SIAKAD's class schedule as something that holds a room. Pure and tested; the
 * request to SIAKAD is in `@/lib/server/classSchedule`.
 *
 * Classes are turned into the same `ScheduleEntry` shape as SIMPEL's bookings,
 * with the status `kelas`, so the room rules in `venueReservation.ts` treat a
 * class like any other activity in the room. They are never written to SIMPEL.
 */
import {
  CLASS_STATUS,
  findRoom,
  formatJam,
  isValidDateString,
  parseClock,
  type ScheduleEntry,
  type SimpelBuilding,
} from './venueReservation';

export { CLASS_STATUS };

export const CLASS_SCHEDULE_UNAVAILABLE =
  'Jadwal kuliah di SIAKAD belum bisa dicek. Pastikan sendiri ruangan tidak dipakai kuliah.';

/** One class at one place: weekly on `day` (0 is Sunday) between two dates. An exam lasts one day. */
export interface ClassSession {
  buildingId: string;
  /** Room name in lower case, as SIAKAD's room matching knows it. */
  room: string;
  type: string;
  day: number;
  from: string;
  until: string;
  start: string;
  end: string;
  name: string;
}

const TYPE_LABELS: Record<string, string> = { uts: 'UTS', uas: 'UAS' };

const SMALL_WORDS = new Set(['dan', 'di', 'ke', 'dari', 'untuk', 'pada', 'dalam', 'dengan', 'of', 'for', 'and', 'the', 'in', 'to']);

/** SIAKAD writes course names in capitals. Short words may be abbreviations (TIK, K3), so those stay. */
export function readableCourse(name: string): string {
  if (name !== name.toUpperCase()) return name;
  return name.replace(/\p{L}+/gu, (word, offset: number) => {
    const lower = word.toLowerCase();
    if (offset > 0 && SMALL_WORDS.has(lower)) return lower;
    if (word.length <= 3 || /^[IVX]+$/.test(word)) return word;
    return word[0] + lower.slice(1);
  });
}

/** Throws when the answer is not a class schedule at all; skips a row it cannot read. */
export function parseClassSessions(body: unknown): ClassSession[] {
  const rows = (body as { sessions?: unknown } | null)?.sessions;
  if (!Array.isArray(rows)) throw new Error('SIAKAD returned no class schedule.');
  return rows.flatMap((row: Record<string, unknown> | null) => {
    const text = (key: string) => (typeof row?.[key] === 'string' ? (row[key] as string).trim() : '');
    const session = {
      buildingId: text('buildingId'),
      room: text('room').toLowerCase(),
      type: text('type'),
      day: Number(row?.day),
      from: text('from'),
      until: text('until'),
      start: text('start'),
      end: text('end'),
      name: [readableCourse(text('course')) || 'Mata kuliah', text('className') && `(${text('className')})`].filter(Boolean).join(' '),
    };
    const start = parseClock(session.start);
    const end = parseClock(session.end);
    const valid =
      session.buildingId && session.room && isValidDateString(session.from) && isValidDateString(session.until) &&
      session.day >= 0 && session.day <= 6 && start !== null && end !== null && start < end;
    return valid ? [session] : [];
  });
}

/**
 * The classes held on one date. A room SIMPEL does not list is skipped: it
 * cannot be booked either.
 */
export function classEntriesOn(
  sessions: readonly ClassSession[],
  buildings: SimpelBuilding[],
  date: string,
): ScheduleEntry[] {
  if (!isValidDateString(date)) return [];
  const day = new Date(`${date}T00:00:00Z`).getUTCDay();
  return sessions.flatMap((session, index) => {
    if (session.day !== day || date < session.from || date > session.until) return [];
    const building = buildings.find((candidate) => candidate.id === session.buildingId);
    const room = findRoom(building, session.room);
    if (!building || !room) return [];
    return [{
      id: `kelas-${date}-${index}`,
      status: CLASS_STATUS,
      waktu: date,
      jam: formatJam(session.start, session.end),
      gedung: building.nama,
      ruangan: room.nama,
      fasilitasTambahan: [],
      kegiatan: `${TYPE_LABELS[session.type] ?? 'Kuliah'} ${session.name}`,
      pemohon: 'Jadwal SIAKAD',
    }];
  });
}
