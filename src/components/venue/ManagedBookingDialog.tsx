"use client";

import { useId, useMemo, useRef, useState } from 'react';
import { CalendarCheck, ClipboardCheck, KeyRound, Loader2, Minus, Pencil, Plus, ThumbsDown, Trash2, XCircle, type LucideIcon } from 'lucide-react';
import BookingLetterDialog from '@/components/venue/BookingLetterDialog';
import { BookingDetails, BookingStatusBadge, bookingWhen, RequestSlotList, SOFT_BUTTON } from '@/components/venue/ManagedBookingParts';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { SearchSelect } from '@/components/ui/search-select';
import { CLASS_SCHEDULE_UNAVAILABLE } from '@/lib/classSchedule';
import { authenticatedJson } from '@/lib/payroll/client';
import { cn } from '@/lib/utils';
import { formatInspectionDate, inspectionLocationLabel } from '@/lib/venueInspection';
import {
  approvalProblems,
  approvedTogether,
  decidedTogether,
  describeHandoverItem,
  formatBookingHours,
  MAX_REVIEW_NOTE_LENGTH,
  revisionOptions,
  type AlternativeSlot,
  type ManagedBookingView,
  type ManagementAction,
  type ManagementCatalog,
  type RevisionLine,
} from '@/lib/venueManagement';
import { equipmentAvailability, formatFacility, isWholeBuilding, parseFacility, requestSlots } from '@/lib/venueReservation';

/**
 * One booking on Kelola Reservasi: its details, and each decision as a step in
 * the same dialog, so the reviewer never loses sight of which booking it is.
 * When its request has more slots that wait for the same decision, the reviewer
 * can decide on all of them at once.
 */

export type BookingStep = 'detail' | ManagementAction;

export interface ManagementOutcome {
  action: ManagementAction;
  changed: number;
  handoverCompleted: boolean;
}

interface Props {
  booking: ManagedBookingView | null;
  /** Where the dialog opens: the details, or straight at the handover. */
  initialStep: BookingStep;
  bookings: ManagedBookingView[];
  catalog: ManagementCatalog;
  /** Opens the details of another slot of the request. */
  onOpen: (booking: ManagedBookingView) => void;
  onClose: () => void;
  onDone: (outcome: ManagementOutcome) => void;
}

const TITLES: Record<ManagementAction, { title: string; icon: LucideIcon; tone: string }> = {
  validate: { title: 'Validasi Pengajuan', icon: ClipboardCheck, tone: 'text-emerald-600' },
  approve: { title: 'Setujui Pengajuan', icon: ClipboardCheck, tone: 'text-emerald-600' },
  reject: { title: 'Tolak Pengajuan', icon: ThumbsDown, tone: 'text-rose-500' },
  'request-revision': { title: 'Minta Revisi Fasilitas', icon: Pencil, tone: 'text-amber-500' },
  'confirm-revision': { title: 'Catat Persetujuan Pemohon', icon: ClipboardCheck, tone: 'text-emerald-600' },
  cancel: { title: 'Batalkan Peminjaman', icon: XCircle, tone: 'text-rose-500' },
  handover: { title: 'Penyerahan Kunci Dan Fasilitas', icon: KeyRound, tone: 'text-indigo-600' },
};

const TEXTAREA =
  'min-h-24 w-full resize-y rounded-sm border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-900 outline-none placeholder:text-slate-400 focus:border-indigo-400 focus:ring-2 focus:ring-indigo-400/20';

const FOOTER_BUTTON = 'min-h-11 w-full rounded-sm px-4 font-semibold sm:min-h-9 sm:w-auto';
const PRIMARY = `${FOOTER_BUTTON} bg-indigo-600 text-white shadow-md shadow-indigo-100 hover:bg-indigo-700`;
const DESTRUCTIVE = `${FOOTER_BUTTON} bg-rose-600 text-white shadow-md shadow-rose-100 hover:bg-rose-700`;
const NEUTRAL = `${FOOTER_BUTTON} border-slate-200 bg-white text-slate-700 hover:bg-slate-50`;

function slotKey(slot: AlternativeSlot): string {
  return `${slot.waktu} ${slot.jam}`;
}

/** A refused clash is almost always the reason, so the reviewer starts from it. */
function startingNote(chosen: ManagedBookingView[], step: BookingStep): string {
  const blocked = chosen.filter((slot) => slot.problems.length > 0);
  if (step !== 'reject' || blocked.length === 0) return '';
  const reasons = blocked.map((slot) =>
    (chosen.length > 1 ? `${bookingWhen(slot)}: ` : '') + slot.problems.map((problem) => problem.message).join(' '));
  const note = `Pengajuan belum dapat disetujui: ${reasons.join(' ')}`;
  return note.length > MAX_REVIEW_NOTE_LENGTH ? `${note.slice(0, MAX_REVIEW_NOTE_LENGTH - 1)}…` : note;
}

function NoteField({
  label,
  value,
  onChange,
  placeholder,
  required,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  required?: boolean;
}) {
  const id = useId();
  return (
    <Field label={label} htmlFor={id} required={required}>
      <textarea
        id={id}
        rows={3}
        value={value}
        maxLength={MAX_REVIEW_NOTE_LENGTH}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        className={TEXTAREA}
      />
    </Field>
  );
}

function RevisionEditor({
  booking,
  bookings,
  catalog,
  lines,
  onChange,
}: {
  booking: ManagedBookingView;
  bookings: ManagedBookingView[];
  catalog: ManagementCatalog;
  lines: RevisionLine[];
  onChange: (lines: RevisionLine[]) => void;
}) {
  const options = useMemo(() => revisionOptions(booking, catalog), [booking, catalog]);
  const unused = options.filter((name) => !lines.some((line) => line.name === name));
  const set = (index: number, change: Partial<RevisionLine>) =>
    onChange(lines.map((line, position) => (position === index ? { ...line, ...change } : line)));

  const stockOf = (line: RevisionLine) => {
    const stock = equipmentAvailability(
      { ...catalog, bookings, waktu: booking.waktu, jam: booking.jam, gedung: booking.gedung, ruangan: booking.ruangan, excludeId: booking.id },
      formatFacility(1, line.name),
    );
    return stock && stock.source !== 'room' ? Math.max(0, stock.remaining) : null;
  };

  return (
    <section className="space-y-2">
      <h3 className="text-sm font-medium text-slate-900">Fasilitas Yang Dipinjam</h3>
      {lines.length === 0 ? (
        <p className="text-xs text-slate-500">Hanya ruangan, tanpa fasilitas tambahan.</p>
      ) : (
        <ul className="divide-y divide-slate-100">
          {lines.map((line, index) => {
            const stock = stockOf(line);
            const short = stock !== null && line.qty > stock;
            return (
              <li key={line.name} className="space-y-1 py-2">
                <div className="flex items-center gap-2">
                  <div className="min-w-0 flex-1">
                    <SearchSelect
                      aria-label={`Fasilitas ${index + 1}`}
                      value={line.name}
                      onValueChange={(name) => name && set(index, { name })}
                      options={options
                        .filter((name) => name === line.name || unused.includes(name))
                        .map((name) => ({ value: name, label: name }))}
                    />
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <Button type="button" variant="ghost" size="icon" aria-label={`Kurangi ${line.name}`} disabled={line.qty <= 1} onClick={() => set(index, { qty: line.qty - 1 })}>
                      <Minus />
                    </Button>
                    <Input
                      type="number"
                      inputMode="numeric"
                      min={1}
                      aria-label={`Jumlah ${line.name}`}
                      value={line.qty}
                      onChange={(event) => set(index, { qty: Math.max(1, parseInt(event.target.value, 10) || 1) })}
                      className="w-16 text-center tabular-nums"
                    />
                    <Button type="button" variant="ghost" size="icon" aria-label={`Tambah ${line.name}`} onClick={() => set(index, { qty: line.qty + 1 })}>
                      <Plus />
                    </Button>
                    <Button type="button" variant="ghost" size="icon" aria-label={`Hapus ${line.name}`} title="Hapus" onClick={() => onChange(lines.filter((_, position) => position !== index))}>
                      <Trash2 className="text-slate-500" />
                    </Button>
                  </div>
                </div>
                {short && <p className="text-xs text-amber-700">Hanya tersedia {stock} pada jam ini.</p>}
              </li>
            );
          })}
        </ul>
      )}
      <Button type="button" className={SOFT_BUTTON.indigo} disabled={unused.length === 0} onClick={() => onChange([...lines, { name: unused[0], qty: 1 }])}>
        <Plus /> Tambah fasilitas
      </Button>
    </section>
  );
}

function BookingPanel({ booking, initialStep, bookings, catalog, onOpen, onClose, onDone }: Props & { booking: ManagedBookingView }) {
  const scopeName = useId();
  const [step, setStep] = useState<BookingStep>(initialStep);
  const [note, setNote] = useState(() => startingNote([booking], initialStep));
  const [slots, setSlots] = useState<AlternativeSlot[]>([]);
  const [lines, setLines] = useState<RevisionLine[]>(() => booking.fasilitasTambahan.map(parseFacility));
  const [wholeRequest, setWholeRequest] = useState(false);
  const [ticked, setTicked] = useState<string[]>([]);
  const [busy, setBusy] = useState<'save' | 'finish' | null>(null);
  const [error, setError] = useState('');
  const [letterOpen, setLetterOpen] = useState(false);

  const can = (action: ManagementAction) => booking.actions.includes(action);
  const blocked = booking.problems.length > 0;
  const { items, delivered } = booking.handover;
  const outstanding = items.filter((item) => !delivered.includes(item) && !ticked.includes(item));
  const request = requestSlots(bookings, booking);
  // The slots this decision could cover, and the ones it is about to.
  const together = step === 'detail' ? [] : decidedTogether(request, step);
  const chosen = wholeRequest ? together : [booking];

  const go = (next: BookingStep) => {
    setError('');
    setSlots([]);
    setWholeRequest(false);
    setNote(startingNote([booking], next));
    setStep(next);
  };

  const chooseScope = (whole: boolean) => {
    // A reason nobody has edited follows the choice; other hours are only offered for one slot.
    if (note === startingNote(chosen, step)) setNote(startingNote(whole ? together : [booking], step));
    setSlots([]);
    setWholeRequest(whole);
  };

  // Slots approved together also use up each other's equipment.
  const held = step === 'approve' && wholeRequest ? approvedTogether(bookings, chosen.map((slot) => slot.id)) : [];
  const blockersOf = (slot: ManagedBookingView) => (slot.problems.length > 0 || step !== 'approve' ? slot.problems : approvalProblems(slot, catalog, held));
  const blockedSlots = step === 'approve' && wholeRequest ? chosen.filter((slot) => blockersOf(slot).length > 0) : [];
  const classesUnchecked = step === 'approve' && chosen.some((slot) => slot.cautions.includes(CLASS_SCHEDULE_UNAVAILABLE));
  const cautionsOf = (slot: ManagedBookingView) => (step === 'approve' ? slot.cautions.filter((caution) => caution !== CLASS_SCHEDULE_UNAVAILABLE) : []);

  const scope = together.length > 1 && (
    <fieldset className="space-y-1">
      <legend className="mb-1 text-sm font-medium text-slate-900">Berlaku Untuk</legend>
      {[
        // Two rooms at the same hours differ only in the room.
        { value: false, label: `Jadwal ini saja (${isWholeBuilding(booking.ruangan) ? booking.gedung : booking.ruangan}, ${bookingWhen(booking)})` },
        { value: true, label: `${together.length} jadwal sekaligus` },
      ].map((choice) => (
        <label key={String(choice.value)} className="flex min-h-8 cursor-pointer items-center gap-2.5 text-sm text-slate-700">
          <input type="radio" name={scopeName} checked={wholeRequest === choice.value} disabled={busy !== null} onChange={() => chooseScope(choice.value)} className="size-4 accent-indigo-600" />
          {choice.label}
        </label>
      ))}
      {wholeRequest && (
        <div className="pt-1">
          <RequestSlotList
            slots={chosen}
            currentId={booking.id}
            notesOf={(slot) => [
              ...blockersOf(slot).map((problem) => ({ text: problem.message, blocks: true })),
              ...cautionsOf(slot).map((caution) => ({ text: caution, blocks: false })),
            ]}
          />
        </div>
      )}
    </fieldset>
  );
  /** "Setujui", or "Setujui 4 jadwal". */
  const counted = (verb: string) => (wholeRequest ? `${verb} ${chosen.length} jadwal` : verb);

  const submit = async (action: ManagementAction, body: Record<string, unknown>, kind: 'save' | 'finish' = 'finish') => {
    if (busy) return;
    setBusy(kind);
    setError('');
    try {
      const result = await authenticatedJson<{ changed: number; handoverCompleted: boolean }>('/api/venue-management', {
        method: 'POST',
        body: JSON.stringify({ action, bookingId: booking.id, note: note.trim(), ...body }),
      });
      onDone({ action, ...result });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Perubahan gagal disimpan.');
      setBusy(null);
    }
  };

  const spinner = (kind: 'save' | 'finish' = 'finish') => (busy === kind ? <Loader2 className="animate-spin" /> : null);
  const noteMissing = !note.trim();
  // Someone without an account hears nothing from SIMPEL, so the reviewer has to call.
  const told = booking.guest
    ? `Pekarya diberi tahu di SIMPEL. Pemohon tidak punya akun, jadi hubungi ${booking.kontak}.`
    : 'Pemohon dan Pekarya diberi tahu di SIMPEL.';
  const back = initialStep === 'detail' ? () => go('detail') : onClose;

  let body: React.ReactNode;
  let footer: React.ReactNode;

  if (step === 'detail') {
    body = <BookingDetails booking={booking} request={request} withSchedule onOpenLetter={() => setLetterOpen(true)} onOpenSlot={onOpen} />;
    footer = booking.actions.length === 0 ? null : (
      <>
        {can('cancel') && <Button type="button" className={cn(SOFT_BUTTON.rose, FOOTER_BUTTON)} onClick={() => go('cancel')}>Batalkan peminjaman</Button>}
        {can('reject') && <Button type="button" className={cn(SOFT_BUTTON.rose, FOOTER_BUTTON)} onClick={() => go('reject')}>Tolak</Button>}
        {can('request-revision') && <Button type="button" className={cn(SOFT_BUTTON.amber, FOOTER_BUTTON)} onClick={() => go('request-revision')}>Minta revisi</Button>}
        {can('confirm-revision') && <Button type="button" className={PRIMARY} onClick={() => go('confirm-revision')}>Pemohon setuju</Button>}
        {can('approve') && !blocked && <Button type="button" className={PRIMARY} onClick={() => go('approve')}>Setujui</Button>}
        {can('validate') && <Button type="button" className={PRIMARY} onClick={() => go('validate')}>Validasi</Button>}
        {can('handover') && <Button type="button" className={PRIMARY} onClick={() => go('handover')}>Serahkan</Button>}
      </>
    );
  } else {
    const backButton = (
      <Button type="button" variant="outline" className={NEUTRAL} disabled={busy !== null} onClick={back}>
        {initialStep === 'detail' ? 'Kembali' : 'Batal'}
      </Button>
    );
    if (step === 'approve' || step === 'validate') {
      body = (
        <div className="space-y-4">
          {scope}
          {blockedSlots.length > 0 && (
            <Callout tone="error" className="rounded-md">
              {blockedSlots.length} dari {chosen.length} jadwal belum bisa disetujui.{' '}
              {blockedSlots.length < chosen.length ? 'Tolak jadwal itu lebih dulu, lalu setujui sisanya.' : 'Putuskan jadwalnya satu per satu.'}
            </Callout>
          )}
          <p className="text-sm text-slate-600">
            {step === 'validate'
              ? 'Pengajuan diteruskan untuk persetujuan jadwal dan fasilitas.'
              : wholeRequest
                ? `${chosen.length} jadwal ini disetujui sekaligus. ${told}`
                : `${inspectionLocationLabel(booking)} dijadwalkan pada ${bookingWhen(booking)}. ${told}`}
          </p>
          {!wholeRequest && cautionsOf(booking).map((caution) => (
            <Callout key={caution} tone="warning" className="rounded-md">{caution}</Callout>
          ))}
          {classesUnchecked && <Callout tone="warning" className="rounded-md">{CLASS_SCHEDULE_UNAVAILABLE}</Callout>}
          <NoteField label="Catatan Untuk Pemohon" value={note} onChange={setNote} placeholder="Contoh: Ambil kunci di kantor Biro Umum." />
        </div>
      );
      footer = (
        <>
          {backButton}
          <Button type="button" className={PRIMARY} disabled={busy !== null || blockedSlots.length > 0} onClick={() => void submit(step, { wholeRequest })}>
            {spinner()}{counted(step === 'approve' ? 'Setujui' : 'Validasi')}
          </Button>
        </>
      );
    } else if (step === 'reject') {
      body = (
        <div className="space-y-4">
          {scope}
          {booking.guest && <p className="text-sm text-slate-600">Pemohon tidak punya akun. Sampaikan alasannya ke {booking.kontak}.</p>}
          <NoteField label="Alasan Penolakan" required value={note} onChange={setNote} placeholder="Contoh: Ruangan dipakai ujian pada jam tersebut." />
          {!wholeRequest && booking.alternatives.length > 0 && (
            <fieldset className="space-y-2">
              <legend className="mb-2 text-sm font-medium text-slate-900">Tawarkan Jadwal Lain</legend>
              {booking.alternatives.map((slot) => {
                const checked = slots.some((item) => slotKey(item) === slotKey(slot));
                return (
                  <label key={slotKey(slot)} className="flex min-h-8 cursor-pointer items-center gap-2.5 text-sm tabular-nums text-slate-700">
                    <Checkbox
                      checked={checked}
                      onCheckedChange={(next) =>
                        setSlots((current) => (next ? [...current, slot] : current.filter((item) => slotKey(item) !== slotKey(slot))))
                      }
                    />
                    {formatInspectionDate(slot.waktu)}, {formatBookingHours(slot.jam)}
                  </label>
                );
              })}
            </fieldset>
          )}
        </div>
      );
      footer = (
        <>
          {backButton}
          <Button type="button" className={DESTRUCTIVE} disabled={busy !== null || noteMissing} onClick={() => void submit('reject', { wholeRequest, alternatives: slots })}>
            {spinner()}{wholeRequest ? counted('Tolak') : together.length > 1 ? 'Tolak jadwal ini' : 'Tolak pengajuan'}
          </Button>
        </>
      );
    } else if (step === 'request-revision') {
      body = (
        <div className="space-y-5">
          <RevisionEditor booking={booking} bookings={bookings} catalog={catalog} lines={lines} onChange={setLines} />
          <NoteField label="Catatan Revisi" required value={note} onChange={setNote} placeholder="Contoh: Kursi hanya tersedia 200 unit." />
          <p className="text-xs text-slate-500">
            {booking.guest
              ? `Pemohon tidak punya akun. Hubungi ${booking.kontak}, lalu catat persetujuannya di sini.`
              : 'Pemohon perlu mengonfirmasi perubahan ini di SIMPEL sebelum pengajuan bisa disetujui.'}
          </p>
        </div>
      );
      footer = (
        <>
          {backButton}
          <Button type="button" className={PRIMARY} disabled={busy !== null || noteMissing} onClick={() => void submit('request-revision', { revision: lines })}>
            {spinner()}{booking.guest ? 'Simpan revisi' : 'Kirim revisi'}
          </Button>
        </>
      );
    } else if (step === 'confirm-revision') {
      body = (
        <div className="space-y-3">
          <p className="text-sm text-slate-600">
            Lanjutkan jika pemohon ({booking.kontak}) sudah menyetujui fasilitas ini. Pengajuan lalu bisa disetujui.
          </p>
          <ul className="space-y-0.5 text-sm font-medium text-slate-800">
            {booking.fasilitasTambahan.length === 0 ? <li>Hanya ruangan</li> : booking.fasilitasTambahan.map((line) => <li key={line}>{line}</li>)}
          </ul>
        </div>
      );
      footer = (
        <>
          {backButton}
          <Button type="button" className={PRIMARY} disabled={busy !== null} onClick={() => void submit('confirm-revision', {})}>
            {spinner()}Pemohon setuju
          </Button>
        </>
      );
    } else if (step === 'cancel') {
      body = (
        <div className="space-y-4">
          {scope}
          <p className="text-sm text-slate-600">
            {wholeRequest
              ? `${chosen.length} jadwal ini dibebaskan. ${told}`
              : `Jadwal ${inspectionLocationLabel(booking)} pada ${bookingWhen(booking)} dibebaskan. ${told}`}
          </p>
          <NoteField label="Alasan Pembatalan" required value={note} onChange={setNote} placeholder="Contoh: Gedung sedang diperbaiki." />
        </div>
      );
      footer = (
        <>
          {backButton}
          <Button type="button" className={DESTRUCTIVE} disabled={busy !== null || noteMissing} onClick={() => void submit('cancel', { wholeRequest })}>
            {spinner()}{wholeRequest ? counted('Batalkan') : together.length > 1 ? 'Batalkan jadwal ini' : 'Batalkan peminjaman'}
          </Button>
        </>
      );
    } else {
      const chosen = { note: '', handedOver: ticked };
      body = (
        <div className="space-y-3">
          <div className="flex items-start justify-between gap-3">
            <p className="text-xs text-slate-500">{inspectionLocationLabel(booking)}<br />{bookingWhen(booking)}</p>
            <Button type="button" className={cn(SOFT_BUTTON.indigo, 'shrink-0')} disabled={outstanding.length === 0 || busy !== null} onClick={() => setTicked(items.filter((item) => !delivered.includes(item)))}>
              Tandai semua
            </Button>
          </div>
          <ul className="divide-y divide-slate-100 border-y border-slate-100">
            {items.map((item) => {
              const { name, qty, builtIn } = describeHandoverItem(item, booking);
              const recorded = delivered.includes(item);
              return (
                <li key={item}>
                  <label className={cn('flex min-h-11 items-center gap-3 py-2', recorded ? 'cursor-default' : 'cursor-pointer')}>
                    <Checkbox
                      checked={recorded || ticked.includes(item)}
                      disabled={recorded || busy !== null}
                      onCheckedChange={(next) =>
                        setTicked((current) => (next ? [...current, item] : current.filter((entry) => entry !== item)))
                      }
                    />
                    <span className="min-w-0 flex-1 text-sm text-slate-900">
                      {name}
                      {(builtIn || recorded) && (
                        <span className="block text-xs text-slate-500">
                          {[builtIn && 'Bawaan ruangan', recorded && 'Sudah diserahkan'].filter(Boolean).join(' · ')}
                        </span>
                      )}
                    </span>
                    {qty > 1 && <span className="shrink-0 text-sm tabular-nums text-slate-500">{qty} unit</span>}
                  </label>
                </li>
              );
            })}
          </ul>
        </div>
      );
      footer = (
        <>
          {backButton}
          {outstanding.length > 0 && ticked.length > 0 && (
            <Button type="button" variant="outline" className={NEUTRAL} disabled={busy !== null} onClick={() => void submit('handover', chosen, 'save')}>
              {spinner('save')}Simpan sementara
            </Button>
          )}
          <Button type="button" className={PRIMARY} disabled={busy !== null || outstanding.length > 0} onClick={() => void submit('handover', { ...chosen, completeHandover: true })}>
            {spinner()}{outstanding.length > 0 ? `${outstanding.length} barang belum ditandai` : 'Selesaikan penyerahan'}
          </Button>
        </>
      );
    }
  }

  const heading = step === 'detail'
    ? { title: booking.kegiatan || 'Peminjaman', icon: CalendarCheck, tone: 'text-indigo-600' }
    : TITLES[step];
  const Icon = heading.icon;

  return (
    <>
      <DialogHeader className="pr-8">
        <DialogTitle className="flex items-start gap-2 text-lg font-bold leading-snug text-slate-900">
          <Icon className={cn('mt-0.5 size-5 shrink-0', heading.tone)} />
          {heading.title}
        </DialogTitle>
        <DialogDescription render={<div />} className="text-sm leading-relaxed text-slate-500">
          {step === 'detail' ? (
            <span className="flex flex-wrap items-center gap-2">
              <BookingStatusBadge booking={booking} />
              {booking.statusView.detail}
            </span>
          ) : (
            <><strong className="font-semibold text-slate-700">{booking.kegiatan}</strong> oleh {booking.pemohon}</>
          )}
        </DialogDescription>
      </DialogHeader>
      <div className="space-y-4 py-2">
        {body}
        {error && <Callout tone="error" className="rounded-md">{error}</Callout>}
      </div>
      {footer && <div className="flex flex-col-reverse gap-2 sm:flex-row sm:flex-wrap sm:justify-end">{footer}</div>}
      <BookingLetterDialog bookingId={letterOpen ? booking.id : null} onClose={() => setLetterOpen(false)} />
    </>
  );
}

export default function ManagedBookingDialog({ booking, initialStep, ...rest }: Props) {
  // Focus the dialog itself, so it opens at the top with the problems in view and no button highlighted.
  const popup = useRef<HTMLDivElement>(null);
  return (
    <Dialog open={booking !== null} onOpenChange={(open) => !open && rest.onClose()}>
      <DialogContent
        ref={popup}
        initialFocus={popup}
        className="max-h-[calc(100dvh-1rem)] w-[calc(100%-1rem)] max-w-none overflow-y-auto rounded-md border-none bg-white p-5 shadow-2xl sm:max-w-lg sm:p-6"
      >
        {booking && <BookingPanel key={`${booking.id}:${initialStep}`} booking={booking} initialStep={initialStep} {...rest} />}
      </DialogContent>
    </Dialog>
  );
}
