/**
 * One day of Jadwal as a timetable: a row per room, a block per class or
 * booking. Pure and tested; `VenueDayTimetable` draws it.
 */
import { findBuilding, isWholeBuilding, parseJam, roomNames, WHOLE_DAY, type SimpelBuilding } from './venueReservation';

export interface TimetableEntry {
  id: string;
  jam: string;
  gedung: string;
  ruangan: string;
}

export interface TimetableBlock<T> {
  entry: T;
  /** Minutes since midnight. Unreadable hours count as the whole day, as in the clash rules. */
  start: number;
  end: number;
  /** Line inside the row: entries at overlapping hours sit under each other. */
  lane: number;
}

export interface TimetableRow<T> {
  room: string;
  lanes: number;
  blocks: TimetableBlock<T>[];
}

export interface TimetableBuilding<T> {
  name: string;
  /** Rooms in use that day. */
  rows: TimetableRow<T>[];
  /** Rooms with nothing on all day. */
  free: string[];
}

export interface DayTimetable<T> {
  buildings: TimetableBuilding<T>[];
  /** First and last full hour shown. */
  fromHour: number;
  untilHour: number;
}

const WHOLE_BUILDING_ROW = 'Seluruh gedung';
const OFFICE_HOURS = { from: 7, until: 17 };

const byName = (a: string, b: string) => a.localeCompare(b, 'id', { numeric: true });

function toRow<T extends TimetableEntry>(room: string, entries: T[]): TimetableRow<T> {
  const laneEnds: number[] = [];
  const blocks = entries
    .map((entry) => ({ entry, ...(parseJam(entry.jam) ?? WHOLE_DAY) }))
    .sort((a, b) => a.start - b.start || a.end - b.end || a.entry.id.localeCompare(b.entry.id))
    .map((block) => {
      const open = laneEnds.findIndex((end) => end <= block.start);
      const lane = open === -1 ? laneEnds.length : open;
      laneEnds[lane] = block.end;
      return { ...block, lane };
    });
  return { room, lanes: Math.max(1, laneEnds.length), blocks };
}

/** `entries` are one day's activities. A booking appears in each room it holds, a whole-building one in every room. */
export function dayTimetable<T extends TimetableEntry>(buildings: SimpelBuilding[], entries: readonly T[]): DayTimetable<T> {
  const groups = new Map<string, { rooms: string[]; whole: T[]; byRoom: Map<string, T[]> }>();
  for (const building of buildings) {
    groups.set(building.nama, { rooms: building.ruanganList.map((room) => room.nama), whole: [], byRoom: new Map() });
  }
  for (const entry of entries) {
    const name = findBuilding(buildings, entry.gedung)?.nama ?? (entry.gedung.trim() || 'Gedung lain');
    let group = groups.get(name);
    if (!group) groups.set(name, (group = { rooms: [], whole: [], byRoom: new Map() }));
    if (isWholeBuilding(entry.ruangan)) {
      group.whole.push(entry);
      continue;
    }
    for (const wanted of roomNames(entry.ruangan, group.rooms)) {
      let room = group.rooms.find((candidate) => candidate.trim().toLowerCase() === wanted.toLowerCase());
      // A room SIMPEL no longer lists still shows what is booked in it.
      if (!room) group.rooms.push((room = wanted));
      group.byRoom.set(room, [...(group.byRoom.get(room) ?? []), entry]);
    }
  }

  const hours = entries.flatMap((entry) => parseJam(entry.jam) ?? []);
  return {
    buildings: [...groups]
      .map(([name, { rooms, whole, byRoom }]) => {
        const listed = whole.length > 0 && rooms.length === 0 ? [WHOLE_BUILDING_ROW] : [...rooms].sort(byName);
        const inUse = (room: string) => whole.length > 0 || byRoom.has(room);
        return {
          name,
          rows: listed.filter(inUse).map((room) => toRow(room, [...whole, ...(byRoom.get(room) ?? [])])),
          free: listed.filter((room) => !inUse(room)),
        };
      })
      .filter((building) => building.rows.length > 0 || building.free.length > 0)
      .sort((a, b) => byName(a.name, b.name)),
    fromHour: Math.min(OFFICE_HOURS.from, ...hours.map(({ start }) => Math.floor(start / 60))),
    untilHour: Math.max(OFFICE_HOURS.until, ...hours.map(({ end }) => Math.ceil(end / 60))),
  };
}
