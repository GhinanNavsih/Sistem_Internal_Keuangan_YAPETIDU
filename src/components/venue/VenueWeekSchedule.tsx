"use client";

import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { formatBookingHours, mondayOf, sortManagedBookings, type ManagedBookingView } from '@/lib/venueManagement';
import { addDays, isWholeBuilding } from '@/lib/venueReservation';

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

/** One week of bookings: seven columns on a wide screen, a day-by-day list on a phone. */
export default function VenueWeekSchedule({
  bookings,
  week,
  today,
  onWeekChange,
  onOpen,
}: {
  bookings: ManagedBookingView[];
  /** The Monday shown. */
  week: string;
  today: string;
  onWeekChange: (monday: string) => void;
  onOpen: (booking: ManagedBookingView) => void;
}) {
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
          const isToday = date === today;
          return (
            <section key={date} aria-label={`${name}, ${dayLabel(date, { day: 'numeric', month: 'long' })}`} className="min-w-0 lg:min-h-80">
              <h3 className={cn('px-4 py-2.5 text-xs font-semibold sm:px-6 lg:px-2 lg:text-center', isToday ? 'bg-indigo-50 text-indigo-700' : 'bg-slate-50/60 text-slate-500')}>
                {name} <span className="font-medium tabular-nums lg:block">{dayLabel(date, { day: 'numeric', month: 'short' })}</span>
              </h3>
              <div className="px-4 py-3 sm:px-6 lg:p-1">
                {items.length === 0 ? (
                  <p className="text-xs text-slate-400 lg:hidden">Tidak ada kegiatan</p>
                ) : (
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
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}
