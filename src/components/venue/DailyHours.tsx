"use client";

import { useRef, type ComponentProps, type RefObject } from 'react';
import { CheckCircle2, Timer } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { parseClock } from '@/lib/venueReservation';
import { completeTime, formatShortDate, maskTimeInput, type DayHours, type Hours } from '@/lib/venueReservationForm';
import { cn } from '@/lib/utils';

const TIME_INPUT =
  'h-12 rounded-sm border-slate-200 pl-9 text-base focus:border-indigo-400 focus:ring-indigo-400/20';
const COLUMNS = 'grid grid-cols-2 gap-x-3 gap-y-1.5 sm:grid-cols-[10rem_minmax(0,1fr)_minmax(0,1fr)]';

/** A box for one time, typed as digits only. With `next`, a full time moves on to that box. */
export function TimeInput({
  value,
  onValueChange,
  next,
  onBlur,
  ...props
}: Omit<ComponentProps<typeof Input>, 'value' | 'onChange'> & {
  value: string;
  onValueChange: (value: string) => void;
  next?: RefObject<HTMLInputElement | null>;
}) {
  const complete = () => {
    const completed = completeTime(value);
    if (completed !== value) onValueChange(completed);
    return completed;
  };
  const moveOn = (time: string) => {
    if (next && time.length === 5 && parseClock(time) !== null) requestAnimationFrame(() => next.current?.focus());
  };

  return (
    <div className="relative">
      <Timer className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" aria-hidden="true" />
      <Input
        type="text"
        inputMode="numeric"
        maxLength={5}
        placeholder="JJ:MM"
        autoComplete="off"
        className={TIME_INPUT}
        {...props}
        value={value}
        onFocus={(event) => event.target.select()}
        onChange={(event) => {
          const typed = maskTimeInput(event.target.value);
          onValueChange(typed);
          moveOn(typed);
        }}
        onKeyDown={(event) => {
          if (!next || event.key !== 'Enter') return;
          event.preventDefault();
          moveOn(complete());
        }}
        onBlur={(event) => {
          complete();
          onBlur?.(event);
        }}
      />
    </div>
  );
}

function DayRow({
  day,
  error,
  valid,
  onChange,
  onLeave,
}: {
  day: DayHours;
  error?: string;
  valid: boolean;
  onChange: (change: Partial<Hours>) => void;
  onLeave: () => void;
}) {
  const endRef = useRef<HTMLInputElement>(null);
  const id = `reservasi-jam-${day.waktu}`;
  const label = formatShortDate(day.waktu);
  const startMissing = parseClock(day.jamMulai) === null;
  const describedBy = error ? `${id}-message` : undefined;

  return (
    <li
      className={cn(COLUMNS, 'items-center')}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) onLeave();
      }}
    >
      <p className="col-span-2 flex items-center justify-between gap-2 text-sm font-bold tabular-nums text-slate-700 sm:col-span-1">
        {label}
        {valid && <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" aria-hidden="true" />}
      </p>
      <TimeInput
        id={`${id}-mulai`}
        aria-label={`Waktu mulai ${label}`}
        aria-invalid={(error && startMissing) || undefined}
        aria-describedby={describedBy}
        value={day.jamMulai}
        onValueChange={(jamMulai) => onChange({ jamMulai })}
        next={endRef}
      />
      <TimeInput
        ref={endRef}
        id={`${id}-selesai`}
        aria-label={`Waktu selesai ${label}`}
        aria-invalid={(error && !startMissing) || undefined}
        aria-describedby={describedBy}
        value={day.jamSelesai}
        onValueChange={(jamSelesai) => onChange({ jamSelesai })}
      />
      {error && (
        <p id={`${id}-message`} role="alert" className="col-span-2 text-[11px] font-medium text-rose-600 sm:col-start-2">
          {error}
        </p>
      )}
    </li>
  );
}

/** One row of start and end time for every date of a reservation that lasts several days. */
export default function DailyHours({
  days,
  issueFor,
  errorFor,
  onChange,
  onLeave,
  onCopyFirst,
}: {
  days: DayHours[];
  /** What is still wrong with a date, whether or not it is shown yet. */
  issueFor: (date: string) => string | undefined;
  errorFor: (date: string) => string | undefined;
  onChange: (date: string, change: Partial<Hours>) => void;
  onLeave: (date: string) => void;
  /** Gives every date the hours of the first one. */
  onCopyFirst: () => void;
}) {
  if (days.length === 0) {
    return <p className="text-xs text-slate-500">Pilih tanggal mulai dan tanggal selesai untuk mengisi jam setiap hari.</p>;
  }

  const [first] = days;
  const differs = days.some((day) => day.jamMulai !== first.jamMulai || day.jamSelesai !== first.jamSelesai);

  return (
    <div className="space-y-2">
      <div className={cn(COLUMNS, 'text-base font-bold text-slate-600')} aria-hidden="true">
        <span className="hidden sm:block">Tanggal</span>
        <span>Waktu Mulai</span>
        <span>Waktu Selesai</span>
      </div>
      <ul aria-label="Jam setiap hari" className="space-y-2.5">
        {days.map((day) => (
          <DayRow
            key={day.waktu}
            day={day}
            error={errorFor(day.waktu)}
            valid={!issueFor(day.waktu)}
            onChange={(change) => onChange(day.waktu, change)}
            onLeave={() => onLeave(day.waktu)}
          />
        ))}
      </ul>
      {differs && !issueFor(first.waktu) && (
        <button
          type="button"
          onClick={onCopyFirst}
          className="cursor-pointer text-xs font-semibold text-indigo-600 hover:underline"
        >
          Samakan semua dengan hari pertama
        </button>
      )}
    </div>
  );
}
