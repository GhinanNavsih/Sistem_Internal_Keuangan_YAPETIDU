"use client";

import { useState } from 'react';
import { CheckCircle2, Loader2, Plus, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { SearchSelect } from '@/components/ui/search-select';
import { addDays, RESERVATION_HORIZON_DAYS, type ReservationSlotRequest, type SimpelBuilding } from '@/lib/venueReservation';
import { completeTime, maskTimeInput, nextSlot, soleBookableRoom } from '@/lib/venueReservationForm';

const SLOT_LABEL = 'text-sm font-bold text-slate-600';
const SLOT_INPUT = 'h-11 rounded-sm border-slate-200 bg-white text-sm focus:border-indigo-400 focus:ring-indigo-400/20';

/** What a slot says about itself: still being checked, free, or what is wrong with it. */
export type SlotNote = { state: 'checking' } | { state: 'free' } | { state: 'problem'; text: string };

function SlotStatus({ note }: { note: SlotNote }) {
  if (note.state === 'problem') {
    return <p role="alert" className="text-xs font-medium text-rose-600">{note.text}</p>;
  }
  return note.state === 'free' ? (
    <p className="flex items-center gap-1.5 text-xs font-semibold text-emerald-700">
      <CheckCircle2 className="size-3.5" aria-hidden /> Tersedia pada jam ini.
    </p>
  ) : (
    <p className="flex items-center gap-1.5 text-xs text-slate-400">
      <Loader2 className="size-3.5 animate-spin" aria-hidden /> Memeriksa jadwal...
    </p>
  );
}

/**
 * More places and dates for one reservation, after the place and days the form
 * asks for first. Each is a slot of its own: a room, a date and hours.
 */
export default function ExtraSlots({
  slots,
  onChange,
  buildings,
  today,
  previous,
  firstNumber,
  notes,
  full,
}: {
  slots: ReservationSlotRequest[];
  onChange: (slots: ReservationSlotRequest[]) => void;
  buildings: SimpelBuilding[];
  today: string;
  /** The slot before these; the first extra one starts as a copy of it. */
  previous: ReservationSlotRequest;
  /** These slots are numbered from here. */
  firstNumber: number;
  /** One per slot; null while there is nothing to say yet. */
  notes: (SlotNote | null)[];
  /** The reservation has as many slots as it can hold. */
  full: boolean;
}) {
  // Each block keeps a key of its own, so removing one does not leave its typed text in the next.
  const [keys, setKeys] = useState(() => slots.map((_, index) => index));

  const edit = (index: number, change: Partial<ReservationSlotRequest>) =>
    onChange(slots.map((slot, position) => (position === index ? { ...slot, ...change } : slot)));

  const add = () => {
    setKeys([...keys, Math.max(-1, ...keys) + 1]);
    onChange([...slots, nextSlot(slots.at(-1) ?? previous)]);
  };

  const remove = (index: number) => {
    setKeys(keys.filter((_, position) => position !== index));
    onChange(slots.filter((_, position) => position !== index));
  };

  return (
    <div className="space-y-3">
      {slots.map((slot, index) => {
        const number = firstNumber + index;
        const building = buildings.find((candidate) => candidate.id === slot.gedungId);
        const field = (name: string) => `reservasi-jadwal-${number}-${name}`;
        const note = notes[index];
        const timeInput = (name: 'jamMulai' | 'jamSelesai', label: string) => (
          <div className="space-y-1.5">
            <Label htmlFor={field(name)} className={SLOT_LABEL}>{label}</Label>
            <Input
              id={field(name)}
              type="text"
              inputMode="numeric"
              maxLength={5}
              placeholder="JJ:MM"
              autoComplete="off"
              value={slot[name]}
              onChange={(event) => edit(index, { [name]: maskTimeInput(event.target.value) })}
              onBlur={() => edit(index, { [name]: completeTime(slot[name]) })}
              className={SLOT_INPUT}
            />
          </div>
        );
        return (
          <fieldset
            key={keys[index]}
            // Enter picks from the list of buildings or rooms; it does not send the form.
            onKeyDown={(event) => {
              if (event.key === 'Enter' && (event.target as HTMLElement).getAttribute('role') === 'combobox') event.preventDefault();
            }}
            className="space-y-3 rounded-md border border-slate-200 bg-slate-50/60 p-4"
          >
            <legend className="sr-only">Jadwal {number}</legend>
            <div className="flex items-center justify-between gap-3">
              <p className="text-sm font-bold text-slate-800">Jadwal {number}</p>
              <Button type="button" variant="ghost" size="icon" aria-label={`Hapus jadwal ${number}`} title="Hapus" onClick={() => remove(index)} className="-my-1 rounded-sm text-slate-500 hover:bg-rose-50 hover:text-rose-600">
                <X />
              </Button>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="col-span-2 space-y-1.5 sm:col-span-1">
                <Label htmlFor={field('gedung')} className={SLOT_LABEL}>Gedung</Label>
                <SearchSelect
                  id={field('gedung')}
                  value={slot.gedungId}
                  onValueChange={(gedungId) =>
                    edit(index, { gedungId, ruangan: soleBookableRoom(buildings.find((candidate) => candidate.id === gedungId))?.nama ?? '' })
                  }
                  placeholder="Pilih gedung"
                  options={buildings.map((candidate) => ({
                    value: candidate.id,
                    label: candidate.nama,
                    keywords: [candidate.singkatan, candidate.lokasi],
                  }))}
                  className={SLOT_INPUT}
                />
                {building?.lokasi && <p className="text-[11px] text-slate-500">{building.lokasi}</p>}
              </div>
              <div className="col-span-2 space-y-1.5 sm:col-span-1">
                <Label htmlFor={field('ruangan')} className={SLOT_LABEL}>Ruangan</Label>
                <SearchSelect
                  // The rooms of another building are another list.
                  key={slot.gedungId}
                  id={field('ruangan')}
                  value={slot.ruangan}
                  onValueChange={(ruangan) => edit(index, { ruangan })}
                  disabled={!building}
                  placeholder="Pilih ruangan"
                  emptyText={building?.ruanganList.length === 0 ? 'Gedung ini belum memiliki ruangan di SIMPEL' : undefined}
                  options={(building?.ruanganList ?? []).map((room) => ({
                    value: room.nama,
                    label: room.status.toLowerCase() === 'maintenance' ? `${room.nama} (dalam perawatan)` : room.nama,
                  }))}
                  className={SLOT_INPUT}
                />
              </div>
              <div className="col-span-2 space-y-1.5">
                <Label htmlFor={field('tanggal')} className={SLOT_LABEL}>Tanggal</Label>
                <Input
                  id={field('tanggal')}
                  type="date"
                  value={slot.waktu}
                  min={today || undefined}
                  max={today ? addDays(today, RESERVATION_HORIZON_DAYS) : undefined}
                  onChange={(event) => edit(index, { waktu: event.target.value })}
                  className={SLOT_INPUT}
                />
              </div>
              {timeInput('jamMulai', 'Waktu Mulai')}
              {timeInput('jamSelesai', 'Waktu Selesai')}
            </div>
            {note && <SlotStatus note={note} />}
          </fieldset>
        );
      })}
      {!full && (
        <Button type="button" variant="outline" onClick={add} className="h-10 rounded-sm border-slate-200 bg-white px-4 text-sm font-semibold text-indigo-600 hover:bg-indigo-50 hover:text-indigo-700">
          <Plus /> Tambah tempat atau tanggal
        </Button>
      )}
    </div>
  );
}
