"use client";

import { useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, DoorOpen, GraduationCap } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { CLASS_STATUS } from '@/lib/classSchedule';
import { cn } from '@/lib/utils';
import { formatBookingHours, mondayOf, type ManagedBookingView } from '@/lib/venueManagement';
import { addDays, type ScheduleEntry, type SimpelBuilding } from '@/lib/venueReservation';
import { dayTimetable, type TimetableBlock, type TimetableRow } from '@/lib/venueTimetable';

/**
 * Jadwal: pick a day of the week, then read which room is used when. A row per
 * room and a column per hour; empty space is free time. On a phone the blocks
 * are too narrow for text, so tapping a room lists its day.
 */

type Entry = ScheduleEntry | ManagedBookingView;

const DAY_NAMES = ['Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu', 'Minggu'];
const NAV_BUTTON = 'h-9 rounded-sm border-slate-200 bg-white text-xs! font-semibold text-slate-700 shadow-sm hover:bg-slate-50';
const LANE_HEIGHT = 44;

const TONES: Record<string, { box: string; label: string }> = {
  [CLASS_STATUS]: { box: 'border-slate-300 bg-slate-200 text-slate-800 hover:bg-slate-300', label: 'Kuliah' },
  menunggu: { box: 'border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100', label: 'Menunggu' },
  disetujui: { box: 'border-emerald-300 bg-emerald-50 text-emerald-900 hover:bg-emerald-100', label: 'Disetujui' },
  selesai: { box: 'border-dashed border-slate-300 bg-white text-slate-500 hover:bg-slate-50', label: 'Selesai' },
};

const isBooking = (entry: Entry): entry is ManagedBookingView => 'tab' in entry;
const toneOf = (entry: Entry) => TONES[isBooking(entry) ? entry.tab : CLASS_STATUS];
const hoursOf = (entry: Entry) => formatBookingHours(entry.jam).replace(' WIB', '');
const titleOf = (entry: Entry) => entry.kegiatan || 'Tanpa nama kegiatan';

function dayLabel(date: string, options: Intl.DateTimeFormatOptions): string {
  const [year, month, day] = date.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day)).toLocaleDateString('id-ID', { timeZone: 'UTC', ...options });
}

interface OpenRoom {
  building: string;
  row: TimetableRow<Entry>;
}

/** Everything in one room on one day, with full names and hours. */
function RoomDayDialog({ open, room, date, onClose, onOpen }: { open: boolean; room: OpenRoom | null; date: string; onClose: () => void; onOpen: (booking: ManagedBookingView) => void }) {
  const popup = useRef<HTMLDivElement>(null);
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        ref={popup}
        initialFocus={popup}
        className="flex max-h-[calc(100dvh-1rem)] w-[calc(100%-1rem)] max-w-none flex-col rounded-md border-none bg-white p-5 shadow-2xl sm:max-h-[85dvh] sm:max-w-lg sm:p-6"
      >
        <DialogHeader className="pr-8">
          <DialogTitle className="text-lg font-bold leading-snug text-slate-900">{room?.row.room}</DialogTitle>
          <DialogDescription className="text-sm text-slate-500">
            {room?.building}, {dayLabel(date, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}
          </DialogDescription>
        </DialogHeader>
        <ul className="min-h-0 divide-y divide-slate-100 overflow-y-auto rounded-md border border-slate-200">
          {room?.row.blocks.map(({ entry }) => {
            const content = (
              <>
                <span className="w-24 shrink-0 tabular-nums text-slate-600">{hoursOf(entry)}</span>
                <span className="min-w-0 flex-1">
                  <span className="block font-semibold wrap-break-word text-slate-800">{titleOf(entry)}</span>
                  <span className="block text-xs text-slate-500">
                    {isBooking(entry) ? `${entry.pemohon} · ${toneOf(entry).label}` : entry.pemohon}
                  </span>
                </span>
              </>
            );
            return (
              <li key={entry.id} className="text-sm">
                {isBooking(entry) ? (
                  <button
                    type="button"
                    onClick={() => { onClose(); onOpen(entry); }}
                    className="flex w-full cursor-pointer items-center gap-3 px-3 py-2.5 text-left hover:bg-slate-50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-indigo-500"
                  >
                    {content}
                    <ChevronRight className="size-4 shrink-0 text-slate-400" aria-hidden />
                  </button>
                ) : (
                  <div className="flex gap-3 px-3 py-2.5">{content}</div>
                )}
              </li>
            );
          })}
        </ul>
      </DialogContent>
    </Dialog>
  );
}

export default function VenueSchedule({
  buildings,
  bookings,
  classes,
  classesKnown,
  matches,
  week,
  now,
  onWeekChange,
  onOpen,
}: {
  buildings: SimpelBuilding[];
  bookings: ManagedBookingView[];
  classes: ScheduleEntry[];
  /** False while SIAKAD's classes are loading or could not be read: no room is called free then. */
  classesKnown: boolean;
  /** The search, or null without one. Rooms with a match are shown, with the rest of their day faded. */
  matches: ((entry: Entry) => boolean) | null;
  /** The Monday shown. */
  week: string;
  now: { date: string; minutes: number };
  onWeekChange: (monday: string) => void;
  onOpen: (booking: ManagedBookingView) => void;
}) {
  const [picked, setPicked] = useState<string | null>(null);
  // The room stays set while its pop-up fades out.
  const [room, setRoom] = useState<OpenRoom | null>(null);
  const [roomOpen, setRoomOpen] = useState(false);
  const showRoom = (next: OpenRoom) => { setRoom(next); setRoomOpen(true); };

  const days = DAY_NAMES.map((name, index) => ({ name, date: addDays(week, index) }));
  const inWeek = (date: string | null): date is string => date !== null && days.some((day) => day.date === date);
  const date = inWeek(picked) ? picked : inWeek(now.date) ? now.date : week;
  const lastDay = days[6].date;
  const sameMonth = week.slice(0, 7) === lastDay.slice(0, 7);
  const range = `${dayLabel(week, sameMonth ? { day: 'numeric' } : { day: 'numeric', month: 'short' })} – ${dayLabel(lastDay, { day: 'numeric', month: 'short', year: 'numeric' })}`;

  const held = useMemo(() => bookings.filter((booking) => booking.tab !== 'ditolak'), [bookings]);
  const timetable = useMemo(
    () => dayTimetable<Entry>(buildings, [...held, ...classes].filter((entry) => entry.waktu === date)),
    [buildings, held, classes, date],
  );
  const shown = timetable.buildings
    .map((building) => ({
      ...building,
      rows: matches ? building.rows.filter((row) => row.blocks.some((block) => matches(block.entry))) : building.rows,
      free: matches || !classesKnown ? [] : building.free,
    }))
    .filter((building) => building.rows.length > 0 || building.free.length > 0);

  const { fromHour, untilHour } = timetable;
  const hours = Array.from({ length: untilHour - fromHour }, (_, index) => fromHour + index);
  const percent = (minutes: number) =>
    (Math.min(Math.max(minutes / 60, fromHour), untilHour) - fromHour) / (untilHour - fromHour) * 100;
  const nowAt = date === now.date && now.minutes > fromHour * 60 && now.minutes < untilHour * 60 ? percent(now.minutes) : null;

  const blockView = ({ entry, start, end, lane }: TimetableBlock<Entry>, open: OpenRoom) => {
    const tone = toneOf(entry);
    const name = titleOf(entry).replace(/^Kuliah /, '');
    return (
      <button
        key={entry.id}
        type="button"
        title={`${hoursOf(entry)}\n${titleOf(entry)}`}
        aria-label={`${hoursOf(entry)}, ${titleOf(entry)}, ${tone.label}`}
        onClick={() => (isBooking(entry) ? onOpen(entry) : showRoom(open))}
        style={{ left: `${percent(start)}%`, width: `${percent(end) - percent(start)}%`, top: lane * LANE_HEIGHT + 3, height: LANE_HEIGHT - 6 }}
        className={cn(
          'absolute min-w-1 cursor-pointer overflow-hidden rounded-sm border px-1.5 text-left text-xs! leading-tight transition-colors focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-indigo-500 max-lg:pointer-events-none',
          tone.box,
          matches && !matches(entry) && 'opacity-35',
        )}
      >
        <span className="line-clamp-2 wrap-break-word max-lg:hidden">{name}</span>
      </button>
    );
  };

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-4 sm:px-6">
        <h2 className="text-lg font-semibold tabular-nums text-slate-900">{range}</h2>
        <div className="flex items-center gap-1.5">
          <Button type="button" variant="outline" className={cn(NAV_BUTTON, 'w-9 px-0')} aria-label="Minggu sebelumnya" title="Minggu sebelumnya" onClick={() => onWeekChange(addDays(week, -7))}>
            <ChevronLeft />
          </Button>
          <Button type="button" variant="outline" className={cn(NAV_BUTTON, 'px-3')} disabled={date === now.date} onClick={() => { setPicked(null); onWeekChange(mondayOf(now.date)); }}>
            Hari ini
          </Button>
          <Button type="button" variant="outline" className={cn(NAV_BUTTON, 'w-9 px-0')} aria-label="Minggu berikutnya" title="Minggu berikutnya" onClick={() => onWeekChange(addDays(week, 7))}>
            <ChevronRight />
          </Button>
        </div>
      </div>

      <div role="group" aria-label="Pilih hari" className="grid grid-cols-7 border-y border-slate-100">
        {days.map((day) => {
          const active = day.date === date;
          const count = (entries: Entry[]) => entries.filter((entry) => entry.waktu === day.date && (!matches || matches(entry))).length;
          const classCount = count(classes);
          const bookingCount = count(held);
          return (
            <button
              key={day.date}
              type="button"
              aria-pressed={active}
              aria-label={`${day.name}, ${dayLabel(day.date, { day: 'numeric', month: 'long' })}: ${classCount} kelas, ${bookingCount} reservasi`}
              onClick={() => setPicked(day.date)}
              className={cn(
                'min-w-0 cursor-pointer border-b-2 px-0.5 py-2.5 text-center text-xs! transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-indigo-500',
                active ? 'border-indigo-600 bg-indigo-50 text-indigo-700' : 'border-transparent text-slate-500 hover:bg-slate-50',
              )}
            >
              <span className="block font-semibold"><span className="sm:hidden">{day.name.slice(0, 3)}</span><span className="max-sm:hidden">{day.name}</span></span>
              <span className={cn('block text-lg font-semibold tabular-nums', active ? 'text-indigo-700' : 'text-slate-800')}>{Number(day.date.slice(8))}</span>
              <span className="flex items-center justify-center gap-1 tabular-nums">
                {classCount > 0 ? <><GraduationCap className="size-3.5 shrink-0" aria-hidden />{classCount}<span className="max-lg:hidden">kelas</span></> : '–'}
              </span>
              <span className="block h-4 font-semibold tabular-nums text-slate-800">
                {bookingCount > 0 && <>{bookingCount}<span className="max-lg:hidden"> reservasi</span><span className="lg:hidden"> res.</span></>}
              </span>
            </button>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 px-4 py-3 sm:px-6">
        <h3 className="text-sm font-semibold text-slate-800">{dayLabel(date, { weekday: 'long', day: 'numeric', month: 'long' })}</h3>
        <ul aria-label="Keterangan warna" className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600">
          {Object.values(TONES).map((tone) => (
            <li key={tone.label} className="flex items-center gap-1.5"><span className={cn('size-3 rounded-xs border', tone.box)} aria-hidden /> {tone.label}</li>
          ))}
          {nowAt !== null && <li className="flex items-center gap-1.5"><span className="h-3 w-0.5 bg-indigo-500" aria-hidden /> Sekarang</li>}
        </ul>
        {shown.length > 0 && <p className="w-full text-xs text-slate-500 lg:hidden">Ketuk ruangan untuk melihat kegiatannya.</p>}
      </div>

      {shown.length === 0 ? (
        <p className="border-t border-slate-100 px-4 py-14 text-center text-sm font-semibold text-slate-500">
          {matches ? 'Tidak ada yang cocok pada hari ini' : 'Tidak ada kegiatan'}
        </p>
      ) : (
        <div className="border-t border-slate-100 lg:max-h-[75vh] lg:overflow-auto">
          <div className="lg:min-w-[900px]">
            <div className="sticky top-0 z-20 flex border-b border-slate-200 bg-white text-xs text-slate-500">
              <span className="sticky left-0 w-24 shrink-0 bg-white px-3 py-2 font-semibold lg:w-40 lg:px-6">Ruang</span>
              <span className="relative h-8 flex-1">
                {hours.map((hour, index) => (
                  <span
                    key={hour}
                    style={{ left: `${(index / hours.length) * 100}%` }}
                    className={cn('absolute top-2 tabular-nums', index > 0 && '-translate-x-1/2', index % 3 !== 0 && 'max-lg:hidden')}
                  >
                    {String(hour).padStart(2, '0')}<span className="max-lg:hidden">.00</span>
                  </span>
                ))}
              </span>
            </div>
            {shown.map((building) => (
              <section key={building.name} aria-label={building.name}>
                <h4 className="border-b border-slate-100 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-600 lg:px-6"><span className="lg:sticky lg:left-6">{building.name}</span></h4>
                {building.rows.map((row) => {
                  const open = { building: building.name, row };
                  return (
                    <div key={row.room} className="relative flex border-b border-slate-100">
                      <button
                        type="button"
                        onClick={() => showRoom(open)}
                        aria-label={`Lihat jadwal ${row.room}`}
                        className="sticky left-0 z-10 w-24 shrink-0 cursor-pointer bg-white px-3 text-left text-xs! font-semibold wrap-break-word text-slate-800 hover:text-indigo-600 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-indigo-500 max-lg:static max-lg:after:absolute max-lg:after:inset-0 lg:w-40 lg:px-6"
                      >
                        {row.room}
                      </button>
                      <div
                        className="relative flex-1 bg-[linear-gradient(to_right,var(--color-slate-100)_1px,transparent_1px)]"
                        style={{ height: row.lanes * LANE_HEIGHT, backgroundSize: `${100 / hours.length}% 100%` }}
                      >
                        {nowAt !== null && <span aria-hidden className="pointer-events-none absolute inset-y-0 w-0.5 bg-indigo-500" style={{ left: `${nowAt}%` }} />}
                        {row.blocks.map((block) => blockView(block, open))}
                      </div>
                    </div>
                  );
                })}
                {building.free.length > 0 && (
                  <p className="flex items-start gap-2 border-b border-slate-100 px-3 py-3 text-xs leading-relaxed text-slate-600 lg:px-6">
                    <DoorOpen className="mt-0.5 size-4 shrink-0 text-emerald-600" aria-hidden />
                    <span><span className="font-semibold text-emerald-700">Kosong seharian:</span> {building.free.join(', ')}</span>
                  </p>
                )}
              </section>
            ))}
          </div>
        </div>
      )}
      <RoomDayDialog open={roomOpen} room={room} date={date} onClose={() => setRoomOpen(false)} onOpen={onOpen} />
    </div>
  );
}
