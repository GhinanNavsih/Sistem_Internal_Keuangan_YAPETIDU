"use client";

import { FileText } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Callout } from '@/components/ui/callout';
import { cn } from '@/lib/utils';
import { formatInspectionDate, inspectionLocationLabel } from '@/lib/venueInspection';
import { formatBookingHours, type ManagedBookingView } from '@/lib/venueManagement';

/** Pieces of Kelola Reservasi shared by its list, schedule and dialogs. Styles follow UI_THEME_GUIDE.md. */

/** Row and panel buttons: soft tint, small radius. `text-xs!` keeps phones from enlarging them. */
export const SOFT_BUTTON = {
  emerald: 'h-8 rounded-sm border border-emerald-200 bg-emerald-50 px-3 text-xs! font-semibold text-emerald-700 hover:bg-emerald-100 hover:text-emerald-700',
  indigo: 'h-8 rounded-sm border border-indigo-200 bg-indigo-50 px-3 text-xs! font-semibold text-indigo-600 hover:bg-indigo-100 hover:text-indigo-600',
  amber: 'h-8 rounded-sm border border-amber-200 bg-amber-50 px-3 text-xs! font-semibold text-amber-700 hover:bg-amber-100 hover:text-amber-700',
  rose: 'h-8 rounded-sm border border-rose-200 bg-rose-50 px-3 text-xs! font-semibold text-rose-600 hover:bg-rose-100 hover:text-rose-700',
} as const;

const BADGE_TONES: Record<ManagedBookingView['statusView']['tone'], string> = {
  warning: 'border-amber-200 bg-amber-50 text-amber-700',
  success: 'border-emerald-200 bg-emerald-50 text-emerald-700',
  danger: 'border-rose-200 bg-rose-50 text-rose-700',
  neutral: 'border-slate-200 bg-slate-100 text-slate-700',
};

export function BookingStatusBadge({ booking }: { booking: ManagedBookingView }) {
  return (
    <Badge variant="outline" className={cn('rounded-sm font-semibold', BADGE_TONES[booking.statusView.tone])}>
      {booking.statusView.label}
    </Badge>
  );
}

export function bookingWhen(booking: ManagedBookingView): string {
  return `${formatInspectionDate(booking.waktu)}, ${formatBookingHours(booking.jam)}`;
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <p className="text-xs text-slate-500">{label}</p>
      <div className="mt-0.5 text-sm font-medium wrap-break-word text-slate-800">{children}</div>
    </div>
  );
}

/** Everything the row leaves out. The same panel opens under a row and from the schedule. */
export function BookingDetails({
  booking,
  withSchedule = false,
  onOpenLetter,
}: {
  booking: ManagedBookingView;
  /** Also shows place, time and status, for where no row above already does. */
  withSchedule?: boolean;
  onOpenLetter: () => void;
}) {
  const { problems, cautions, reason, revisionNote } = booking;
  const revised =
    booking.fasilitasOriginal !== null && booking.fasilitasOriginal.join('|') !== booking.fasilitasTambahan.join('|');
  return (
    <div className="space-y-4">
      {problems.map((problem) => (
        <Callout key={problem.short} tone="error" className="rounded-md">{problem.message}</Callout>
      ))}
      {cautions.map((caution) => (
        <Callout key={caution} tone="warning" className="rounded-md">{caution}</Callout>
      ))}
      {booking.tab === 'ditolak' && reason && (
        <div className="rounded-md border border-slate-200 bg-white p-3">
          <Fact label="Alasan"><span className="whitespace-pre-line">{reason}</span></Fact>
        </div>
      )}
      {booking.tab === 'menunggu' && revisionNote && (
        <div className="rounded-md border border-slate-200 bg-white p-3">
          <Fact label="Catatan Revisi"><span className="whitespace-pre-line">{revisionNote}</span></Fact>
        </div>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        {withSchedule && (
          <>
            <Fact label="Tempat">{inspectionLocationLabel(booking)}</Fact>
            <Fact label="Waktu">{bookingWhen(booking)}</Fact>
          </>
        )}
        <Fact label="Pemohon">
          {booking.pemohon || '—'}
          {(booking.applicantType || booking.guest || booking.ownerName) && (
            <span className="block text-xs font-normal text-slate-500">
              {[booking.applicantType, booking.guest && 'tanpa akun', booking.ownerName && `dibuat di SAKU oleh ${booking.ownerName}`].filter(Boolean).join(' · ')}
            </span>
          )}
        </Fact>
        <Fact label="Kontak">
          {booking.kontak ? (
            <a href={`tel:${booking.kontak.replace(/[^+\d]/g, '')}`} className="text-indigo-600 hover:underline">{booking.kontak}</a>
          ) : '—'}
          {booking.guest && (
            <span className="block text-xs font-normal text-slate-500">Sampaikan keputusan atau revisi lewat nomor ini.</span>
          )}
        </Fact>
        <Fact label="Fasilitas">
          {booking.fasilitasTambahan.length === 0 ? 'Hanya ruangan' : (
            <ul className="space-y-0.5">{booking.fasilitasTambahan.map((line) => <li key={line}>{line}</li>)}</ul>
          )}
          {revised && (
            <span className="mt-1 block text-xs font-normal text-slate-500">
              Semula: {booking.fasilitasOriginal?.join(', ') || 'hanya ruangan'}
            </span>
          )}
        </Fact>
        <Fact label="Surat">
          {booking.suratName ? (
            <button
              type="button"
              onClick={onOpenLetter}
              className="inline-flex max-w-full cursor-pointer items-center gap-1.5 text-sm! text-indigo-600 hover:underline"
            >
              <FileText className="size-4 shrink-0" />
              <span className="truncate">{booking.suratName}</span>
            </button>
          ) : 'Tidak dilampirkan'}
        </Fact>
        {booking.submittedOn && <Fact label="Diajukan">{formatInspectionDate(booking.submittedOn)}</Fact>}
      </div>
    </div>
  );
}
