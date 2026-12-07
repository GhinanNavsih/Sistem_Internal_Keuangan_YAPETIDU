"use client";

import React from 'react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { OptionSelect } from '@/components/ui/option-select';
import SatkerInitialsField from '@/components/SatkerInitialsField';

export interface SatkerOption {
  id: string;
  name: string;
  initials: string;
}

/** What the account form says about the account's Master SatKer. */
export type SatkerChoice =
  | { mode: 'keep' }
  | { mode: 'existing'; satkerId: string }
  | { mode: 'new'; name: string; initials: string };

const NEW_VALUE = '__new__';
const KEEP_VALUE = '__keep__';

/** The part of an /api/admin/users body that places the account in a SatKer. */
export function satkerChoicePayload(choice: SatkerChoice): Record<string, unknown> {
  if (choice.mode === 'existing') return { satkerId: choice.satkerId };
  if (choice.mode === 'new') return { newSatker: { name: choice.name, initials: choice.initials } };
  return {};
}

/** Why the form cannot be sent yet, or null. */
export function satkerChoiceProblem(choice: SatkerChoice, satkers: readonly SatkerOption[]): string | null {
  if (choice.mode === 'existing' && !choice.satkerId) return 'Pilih SatKer untuk akun Kepala SatKer Loyalis.';
  if (choice.mode === 'new') {
    if (!choice.name.trim()) return 'Nama SatKer wajib diisi.';
    if (!choice.initials.trim()) return 'Inisial SatKer wajib diisi.';
    const taken = satkers.find((satker) => satker.initials.toUpperCase() === choice.initials.trim().toUpperCase());
    if (taken) return `Inisial ${choice.initials.trim().toUpperCase()} sudah dipakai SatKer ${taken.name}.`;
  }
  return null;
}

/**
 * Picks the Master SatKer of a Kepala SatKer Loyalis account on the account
 * forms: an existing SatKer, or a new one by name and initials. Several
 * accounts may pick the same SatKer and then share its data.
 */
export default function SatkerPicker({
  id,
  satkers,
  value,
  onChange,
  keepLabel,
}: {
  id: string;
  satkers: readonly SatkerOption[];
  value: SatkerChoice;
  onChange: (next: SatkerChoice) => void;
  /** Offered first when the account may stay as it is, e.g. "Belum terdaftar (BPM)". */
  keepLabel?: string;
}) {
  const selected = value.mode === 'keep' ? KEEP_VALUE : value.mode === 'new' ? NEW_VALUE : value.satkerId;
  const takenBy = value.mode === 'new' && value.initials.trim()
    ? satkers.find((satker) => satker.initials.toUpperCase() === value.initials.trim().toUpperCase())?.name
    : undefined;

  return (
    <div className="space-y-3">
      <div>
        <Label htmlFor={id} className="text-xs font-semibold text-slate-600 block mb-1.5">SatKer</Label>
        <OptionSelect
          id={id}
          value={selected}
          placeholder="Pilih SatKer…"
          options={[
            ...(keepLabel ? [{ value: KEEP_VALUE, label: keepLabel }] : []),
            ...satkers.map((satker) => ({
              value: satker.id,
              label: satker.initials ? `${satker.name} (${satker.initials})` : satker.name,
            })),
            { value: NEW_VALUE, label: '+ SatKer baru…' },
          ]}
          onValueChange={(next) => {
            if (next === KEEP_VALUE) onChange({ mode: 'keep' });
            else if (next === NEW_VALUE) onChange({ mode: 'new', name: '', initials: '' });
            else onChange({ mode: 'existing', satkerId: next });
          }}
          className="text-sm font-bold"
        />
        <p className="mt-1 text-[11px] text-slate-500 leading-relaxed">
          Akun dalam satu SatKer berbagi data SatKer itu. Halaman tiap akun diatur di Master Kepala SatKer.
        </p>
      </div>
      {value.mode === 'new' && (
        <>
          <div>
            <Label htmlFor={`${id}-name`} className="text-xs font-semibold text-slate-600 block mb-1.5">Nama SatKer</Label>
            <Input
              id={`${id}-name`}
              value={value.name}
              onChange={(event) => onChange({ ...value, name: event.target.value })}
              placeholder="Contoh: Badan Penjaminan Mutu"
              maxLength={150}
              className="rounded-sm border-slate-200 focus:border-indigo-500 focus:ring-indigo-500/20 h-[42px] bg-white text-sm font-semibold"
            />
          </div>
          <SatkerInitialsField
            id={`${id}-initials`}
            value={value.initials}
            onChange={(initials) => onChange({ ...value, initials })}
            takenBy={takenBy}
          />
        </>
      )}
    </div>
  );
}
