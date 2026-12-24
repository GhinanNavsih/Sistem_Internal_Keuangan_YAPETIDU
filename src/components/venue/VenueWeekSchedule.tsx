"use client";

import { useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, GraduationCap } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import { formatBookingHours, mondayOf, sortManagedBookings, type ManagedBookingView } from '@/lib/venueManagement';
import { addDays, isWholeBuilding, jamRange, type ScheduleEntry } from '@/lib/venueReservation';

const DAY_NAMES = ['Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu', 'Minggu'];
const NAV_BUTTON = 'h-9 rounded-sm border-slate-200 bg-white text-xs! font-semibold text-slate-700 shadow-sm hover:bg-slate-50';

function dayLabel(date: string, options: Intl.DateTimeFormatOptions): string {
  const [year, month, day] = date.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day)).toLocaleDateString('id-ID', { timeZone: 'UTC', ...options });
}

const TONES: Record<string, { box: string; word: string; label: string }> = {
  menunggu: { box: 'border-amber-200 bg-amber-50 hover:bg-amber-100/70', word: 'text-amber-700', label: 'Menunggu' },
  disetujui: { box: 'border-emerald-200 bg-emerald-50 hover:bg-emerald-100/70', word: 'text-emerald-700', label: 'Disetujui' },
  selesai: { box: 'border-slate-200 bg-slate-50 hover:bg-slate-100', word: 'text-slate-600', label: 'Selesai' },
};

/** One day's classes, by building and hour. A weekday has around seventy, too many for its column. */
function DayClassesDialog({ date, classes, onClose }: { date: string | null; classes: ScheduleEntry[]; onClose: () => void }) {
  const popup = useRef<HTMLDivElement>(null);
  const buildings = [...new Set(classes.map((entry) => entry.gedung))].sort((a, b) => a.localeCompare(b, 'id'));
  return (
    <Dialog open={date !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        ref={popup}
        initialFocus={popup}
        className="flex max-h-[calc(100dvh-1rem)] w-[calc(100%-1rem)] max-w-none flex-col rounded-md border-none bg-white p-5 shadow-2xl sm:max-h-[85dvh] sm:max-w-xl sm:p-6"
      >
        <DialogHeader className="pr-8">
          <DialogTitle className="flex items-start gap-2 text-lg font-bold leading-snug text-slate-900">
            <GraduationCap className="mt-0.5 size-5 shrink-0 text-indigo-600" />
            {date && `Kelas ${dayLabel(date, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}`}
          </DialogTitle>
          <DialogDescription className="text-sm text-slate-500">{classes.length} kelas menurut jadwal SIAKAD</DialogDescription>
        </DialogHeader>
        <div className="-mx-1 min-h-0 space-y-4 overflow-y-auto px-1">
          {buildings.map((gedung) => (
            <section key={gedung}>
              <h3 className="sticky top-0 bg-white pb-1.5 text-xs font-semibold text-slate-500">{gedung}</h3>
              <ul className="divide-y divide-slate-100 rounded-md border border-slate-200">
                {classes
                  .filter((entry) => entry.gedung === gedung)
                  .sort((a, b) => jamRange(a.jam).start - jamRange(b.jam).start || a.ruangan.localeCompare(b.ruangan, 'id', { numeric: true }))
                  .map((entry) => (
                    <li key={entry.id} className="flex flex-col gap-x-3 px-3 py-2 text-sm sm:flex-row">
                      <span className="flex shrink-0 gap-3 text-slate-600">
                        <span className="w-24 tabular-nums">{formatBookingHours(entry.jam).replace(' WIB', '')}</span>
                        <span className="font-semibold text-slate-800 sm:w-32">{entry.ruangan}</span>
                      </span>
                      <span className="min-w-0 text-slate-600">{entry.kegiatan}</span>
                    </li>
                  ))}
              </ul>
            </section>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** One week of bookings and classes: seven columns on a wide screen, a day-by-day list on a phone. */
export default function VenueWeekSchedule({
  bookings,
  classes,
  week,
  today,
  onWeekChange,
  onOpen,
}: {
  bookings: ManagedBookingView[];
  classes: ScheduleEntry[];
  /** The Monday shown. */
  week: string;
  today: string;
  onWeekChange: (monday: string) => void;
  onOpen: (booking: ManagedBookingView) => void;
}) {
  const [classDay, setClassDay] = useState<string | null>(null);
  const days = DAY_NAMES.map((name, index) => ({ name, date: addDays(week, index) }));
  const lastDay = days[6].date;
  const sameMonth = week.slice(0, 7) === lastDay.slice(0, 7);
  const range = `${dayLabel(week, sameMonth ? { day: 'numeric' } : { day: 'numeric', month: 'short' })} – ${dayLabel(lastDay, { day: 'numeric', month: 'short', year: 'numeric' })}`;
  const held = sortManagedBookings(
    bookings.filter((booking) => booking.tab !== 'ditolak' && booking.waktu >= week && booking.waktu <= lastDay),
    'soonest',
  );

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-4 py-4 sm:px-6">
        <h2 className="text-lg font-semibold tabular-nums text-slate-900">{range}</h2>
        <div className="flex items-center gap-1.5">
          <Button type="button" variant="outline" className={cn(NAV_BUTTON, 'w-9 px-0')} aria-label="Minggu sebelumnya" title="Minggu sebelumnya" onClick={() => onWeekChange(addDays(week, -7))}>
            <ChevronLeft />
          </Button>
          <Button type="button" variant="outline" className={cn(NAV_BUTTON, 'px-3')} disabled={week === mondayOf(today)} onClick={() => onWeekChange(mondayOf(today))}>
            Minggu ini
          </Button>
          <Button type="button" variant="outline" className={cn(NAV_BUTTON, 'w-9 px-0')} aria-label="Minggu berikutnya" title="Minggu berikutnya" onClick={() => onWeekChange(addDays(week, 7))}>
            <ChevronRight />
          </Button>
        </div>
      </div>

      <div className="divide-y divide-slate-100 lg:grid lg:grid-cols-7 lg:divide-x lg:divide-y-0">
        {days.map(({ name, date }) => {
          const items = held.filter((booking) => booking.waktu === date);
          const dayClasses = classes.filter((entry) => entry.waktu === date);
          const isToday = date === today;
          return (
            <section key={date} aria-label={`${name}, ${dayLabel(date, { day: 'numeric', month: 'long' })}`} className="min-w-0 lg:min-h-80">
              <h3 className={cn('px-4 py-2.5 text-xs font-semibold sm:px-6 lg:px-2 lg:text-center', isToday ? 'bg-indigo-50 text-indigo-700' : 'bg-slate-50/60 text-slate-500')}>
                {name} <span className="font-medium tabular-nums lg:block">{dayLabel(date, { day: 'numeric', month: 'short' })}</span>
              </h3>
              <div className="px-4 py-3 sm:px-6 lg:p-1">
                {items.length === 0 && dayClasses.length === 0 && (
                  <p className="text-xs text-slate-400 lg:hidden">Tidak ada kegiatan</p>
                )}
                {items.length > 0 && (
                  <ul className="space-y-1.5">
                    {items.map((booking) => {
                      const tone = TONES[booking.tab];
                      return (
                        <li key={booking.id}>
                          <button
                            type="button"
                            onClick={() => onOpen(booking)}
                            className={cn('w-full cursor-pointer rounded-sm border p-2 text-left lg:max-xl:p-1.5 transition-colors focus-visible:outline-2 focus-visible:outline-indigo-500', tone.box)}
                          >
                            <span className="block whitespace-nowrap text-xs tracking-tight tabular-nums text-slate-600">{formatBookingHours(booking.jam).replace(' WIB', '')}</span>
                            <span lang="id" className="block text-xs font-semibold leading-snug wrap-break-word hyphens-auto text-slate-800">{booking.kegiatan}</span>
                            <span className="block text-xs leading-snug wrap-break-word text-slate-500">
                              {isWholeBuilding(booking.ruangan) ? booking.gedung : booking.ruangan}
                            </span>
                            <span className={cn('mt-0.5 block text-xs font-semibold', tone.word)}>{tone.label}</span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
                {dayClasses.length > 0 && (
                  <button
                    type="button"
                    aria-label={`Lihat ${dayClasses.length} kelas pada ${name}`}
                    onClick={() => setClassDay(date)}
                    className="mt-1.5 flex w-full cursor-pointer items-center gap-1.5 rounded-sm bg-slate-100 px-2 py-1.5 text-xs! font-semibold text-slate-600 transition-colors first:mt-0 hover:bg-slate-200/70 focus-visible:outline-2 focus-visible:outline-indigo-500"
                  >
                    <GraduationCap className="size-3.5 shrink-0" aria-hidden /> {dayClasses.length} kelas
                  </button>
                )}
              </div>
            </section>
          );
        })}
      </div>
      <DayClassesDialog date={classDay} classes={classes.filter((entry) => entry.waktu === classDay)} onClose={() => setClassDay(null)} />
    </div>
  );
}
