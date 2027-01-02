"use client";

import { Fragment, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CalendarCheck,
  CalendarDays,
  ChevronDown,
  ChevronRight,
  Filter,
  KeyRound,
  List,
  MapPin,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  ThumbsDown,
  ThumbsUp,
  XCircle,
} from 'lucide-react';
import { FacilityReportRowsSkeleton } from '@/components/FacilityReportsSkeleton';
import UraianNavToggles from '@/components/UraianNavToggles';
import BookingLetterDialog from '@/components/venue/BookingLetterDialog';
import ManagedBookingDialog, { type BookingStep, type ManagementOutcome } from '@/components/venue/ManagedBookingDialog';
import { BookingDetails, BookingStatusBadge, SOFT_BUTTON } from '@/components/venue/ManagedBookingParts';
import VenueReservationDialog from '@/components/venue/VenueReservationDialog';
import VenueSchedule from '@/components/venue/VenueSchedule';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { Card } from '@/components/ui/card';
import { FloatingSnackbar, type SnackbarMessage } from '@/components/ui/floating-snackbar';
import { Input } from '@/components/ui/input';
import { OptionSelect } from '@/components/ui/option-select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useAuth } from '@/lib/AuthContext';
import { CLASS_SCHEDULE_UNAVAILABLE } from '@/lib/classSchedule';
import { authenticatedJson } from '@/lib/payroll/client';
import { canManageVenues } from '@/lib/payroll/roles';
import { cn } from '@/lib/utils';
import { formatInspectionDate } from '@/lib/venueInspection';
import {
  formatBookingHours,
  mondayOf,
  sortManagedBookings,
  type ManagedBookingView,
  type ManagedTab,
  type ManagementCatalog,
} from '@/lib/venueManagement';
import { activityName, bookingInBuilding, isWholeBuilding, jakartaNow, requestSlots, type ReservationView, type ScheduleEntry } from '@/lib/venueReservation';

/**
 * Kelola Reservasi: the Kepala SatKer Pekarya decides SIMPEL's bookings and
 * hands over keys and equipment. It works like the head's other review pages
 * (Review Kegiatan, Kondisi Fasilitas): count tiles filter the list, a row
 * opens in place, and the next decision sits on the row.
 */

interface ListResponse {
  bookings: ManagedBookingView[];
  catalog: ManagementCatalog;
  today: string;
  /** False when SIAKAD's class schedule could not be read. */
  classesChecked: boolean;
}

type StatusFilter = ManagedTab | 'all';
type OpenStep = (booking: ManagedBookingView, step: BookingStep) => void;

const ALL_BUILDINGS = '__all';

const TILES: { id: StatusFilter; label: string; number: string; active: string; activeLabel: string; idle: string }[] = [
  { id: 'menunggu', label: 'Menunggu', number: 'text-amber-500', active: 'bg-amber-50 ring-2 ring-amber-400', activeLabel: 'text-amber-700', idle: 'hover:bg-amber-50/40 hover:ring-1 hover:ring-amber-200' },
  { id: 'disetujui', label: 'Disetujui', number: 'text-emerald-500', active: 'bg-emerald-50 ring-2 ring-emerald-400', activeLabel: 'text-emerald-700', idle: 'hover:bg-emerald-50/40 hover:ring-1 hover:ring-emerald-200' },
  { id: 'ditolak', label: 'Ditolak', number: 'text-rose-500', active: 'bg-rose-50 ring-2 ring-rose-400', activeLabel: 'text-rose-700', idle: 'hover:bg-rose-50/40 hover:ring-1 hover:ring-rose-200' },
  { id: 'selesai', label: 'Selesai', number: 'text-indigo-500', active: 'bg-indigo-50 ring-2 ring-indigo-400', activeLabel: 'text-indigo-700', idle: 'hover:bg-indigo-50/40 hover:ring-1 hover:ring-indigo-200' },
  { id: 'all', label: 'Total Reservasi', number: 'text-slate-700', active: 'bg-slate-100 ring-2 ring-slate-400', activeLabel: 'text-slate-700', idle: 'hover:bg-slate-50 hover:ring-1 hover:ring-slate-200' },
];

const EMPTY: Record<StatusFilter, string> = {
  menunggu: 'Tidak ada pengajuan yang menunggu',
  disetujui: 'Tidak ada peminjaman yang akan datang',
  selesai: 'Belum ada peminjaman yang selesai',
  ditolak: 'Tidak ada peminjaman yang ditolak atau dibatalkan',
  all: 'Belum ada reservasi',
};

const HEAD = 'text-xs font-semibold text-slate-500';

function outcomeMessage({ action, changed, handoverCompleted }: ManagementOutcome, booking: ManagedBookingView | null, request: ManagedBookingView[]): string {
  // A day of a daily run has its number in the name already: "Pelatihan (Hari 2/3)".
  const part = booking?.slotCaption.startsWith('jadwal') ? ` (${booking.slotCaption})` : '';
  const name = changed > 1 ? `${activityName(request)} (${changed} jadwal)` : `${booking?.kegiatan || 'Peminjaman'}${part}`;
  switch (action) {
    case 'validate':
      return `${name} divalidasi dan diteruskan untuk persetujuan.`;
    case 'approve':
      return `${name} disetujui dan masuk jadwal.`;
    case 'reject':
      return `${name} ditolak.`;
    case 'request-revision':
      return booking?.guest ? `Revisi ${name} disimpan. Hubungi pemohon di ${booking.kontak}.` : `Revisi ${name} dikirim ke pemohon.`;
    case 'confirm-revision':
      return `Persetujuan pemohon untuk ${name} dicatat.`;
    case 'cancel':
      return `${name} dibatalkan.`;
    case 'handover':
      return handoverCompleted ? `Penyerahan ${name} selesai.` : `Penyerahan ${name} disimpan sementara.`;
  }
}

/** The next decision, on the row itself. An approval that cannot succeed is not offered; the status says why. */
function NextActions({ booking, onStep }: { booking: ManagedBookingView; onStep: OpenStep }) {
  const can = (action: ManagedBookingView['actions'][number]) => booking.actions.includes(action);
  return (
    <>
      {can('approve') && booking.problems.length === 0 && (
        <Button type="button" className={SOFT_BUTTON.emerald} onClick={() => onStep(booking, 'approve')}>
          <ThumbsUp className="size-3.5" /> Setujui
        </Button>
      )}
      {can('confirm-revision') && (
        <Button type="button" className={SOFT_BUTTON.emerald} onClick={() => onStep(booking, 'confirm-revision')}>
          <ThumbsUp className="size-3.5" /> Pemohon setuju
        </Button>
      )}
      {can('validate') && (
        <Button type="button" className={SOFT_BUTTON.emerald} onClick={() => onStep(booking, 'validate')}>
          <ThumbsUp className="size-3.5" /> Validasi
        </Button>
      )}
      {can('reject') && (
        <Button type="button" variant="ghost" className="h-8 rounded-sm px-3 text-xs! font-semibold text-rose-600 hover:bg-rose-50 hover:text-rose-700" onClick={() => onStep(booking, 'reject')}>
          <ThumbsDown className="size-3.5" /> Tolak
        </Button>
      )}
      {can('handover') && (
        <Button type="button" className={SOFT_BUTTON.indigo} onClick={() => onStep(booking, 'handover')}>
          <KeyRound className="size-3.5" /> Serahkan
        </Button>
      )}
    </>
  );
}

function ExpandedBooking({ booking, bookings, onStep, onLetter }: Pick<ListProps, 'bookings' | 'onStep' | 'onLetter'> & { booking: ManagedBookingView }) {
  const revisable = booking.actions.includes('request-revision');
  const cancellable = booking.actions.includes('cancel');
  return (
    <div className="space-y-4">
      <BookingDetails
        booking={booking}
        request={requestSlots(bookings, booking)}
        onOpenLetter={() => onLetter(booking.id)}
        onOpenSlot={(slot) => onStep(slot, 'detail')}
      />
      {(revisable || cancellable) && (
        <div className="flex flex-wrap gap-2 border-t border-slate-200/70 pt-4">
          {revisable && (
            <Button type="button" className={SOFT_BUTTON.amber} onClick={() => onStep(booking, 'request-revision')}>
              <Pencil className="size-3.5" /> Minta revisi fasilitas
            </Button>
          )}
          {cancellable && (
            <Button type="button" className={SOFT_BUTTON.rose} onClick={() => onStep(booking, 'cancel')}>
              <XCircle className="size-3.5" /> Batalkan peminjaman
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

function StatusLines({ booking }: { booking: ManagedBookingView }) {
  return (
    <>
      {booking.statusView.detail && <span className="mt-1 block text-xs text-slate-500">{booking.statusView.detail}</span>}
      {booking.problems.map((problem) => (
        <span key={problem.short} className="mt-1 flex items-center gap-1 text-xs font-medium text-rose-600">
          <AlertTriangle className="size-3.5 shrink-0" aria-hidden /> {problem.short}
        </span>
      ))}
    </>
  );
}

interface ListProps {
  items: ManagedBookingView[];
  /** Every booking, shown or not: a request can have slots under another status. */
  bookings: ManagedBookingView[];
  expandedId: string | null;
  onToggle: (id: string) => void;
  onStep: OpenStep;
  onLetter: (id: string) => void;
}

function BookingsTable({ items, bookings, expandedId, onToggle, onStep, onLetter }: ListProps) {
  return (
    <Table className="min-w-[700px]">
      <TableHeader>
        <TableRow className="border-slate-100 bg-slate-50/60 hover:bg-slate-50/60">
          <TableHead className="w-10"><span className="sr-only">Rincian</span></TableHead>
          <TableHead className={HEAD}>Kegiatan</TableHead>
          <TableHead className={HEAD}>Tempat</TableHead>
          <TableHead className={HEAD}>Waktu</TableHead>
          <TableHead className={HEAD}>Status</TableHead>
          <TableHead className={cn(HEAD, 'pr-4 text-right')}>Tindakan</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {items.map((booking) => {
          const expanded = expandedId === booking.id;
          const wholeBuilding = isWholeBuilding(booking.ruangan);
          return (
            <Fragment key={booking.id}>
              <TableRow className={cn('cursor-pointer border-slate-100', expanded ? 'bg-indigo-50/40 hover:bg-indigo-50/60' : 'hover:bg-slate-50/70')} onClick={() => onToggle(booking.id)}>
                <TableCell className="pl-4">
                  <button
                    type="button"
                    aria-expanded={expanded}
                    aria-label={`${expanded ? 'Tutup' : 'Buka'} rincian ${booking.kegiatan}`}
                    onClick={(event) => { event.stopPropagation(); onToggle(booking.id); }}
                    className="flex size-7 cursor-pointer items-center justify-center rounded-sm hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-indigo-500"
                  >
                    <ChevronRight className={cn('size-4 transition-transform', expanded ? 'rotate-90 text-indigo-600' : 'text-slate-400')} />
                  </button>
                </TableCell>
                <TableCell className="max-w-xs whitespace-normal py-4">
                  <span className="block text-sm font-semibold text-slate-800">{booking.kegiatan || 'Tanpa nama kegiatan'}</span>
                  <span className="block text-xs text-slate-500">{booking.pemohon}</span>
                </TableCell>
                <TableCell className="max-w-xs whitespace-normal py-4">
                  <span className="flex items-start gap-1.5 text-sm font-medium text-slate-700">
                    <MapPin className="mt-0.5 size-3.5 shrink-0 text-indigo-500" />
                    {wholeBuilding ? booking.gedung : booking.ruangan}
                  </span>
                  <span className="block pl-5 text-xs text-slate-500">
                    {[wholeBuilding ? 'Seluruh gedung' : booking.gedung, booking.lokasi].filter(Boolean).join(' · ')}
                  </span>
                </TableCell>
                <TableCell className="whitespace-nowrap py-4 tabular-nums">
                  <span className="block text-sm font-medium text-slate-700">{formatInspectionDate(booking.waktu)}</span>
                  <span className="block text-xs text-slate-500">{formatBookingHours(booking.jam)}</span>
                  {booking.slotCaption && <span className="block text-xs text-slate-500">{booking.slotCaption}</span>}
                </TableCell>
                <TableCell className="whitespace-normal py-4">
                  <BookingStatusBadge booking={booking} />
                  <StatusLines booking={booking} />
                </TableCell>
                <TableCell className="py-4 pr-4" onClick={(event) => event.stopPropagation()}>
                  <div className="flex flex-col items-end gap-1.5 xl:flex-row xl:justify-end"><NextActions booking={booking} onStep={onStep} /></div>
                </TableCell>
              </TableRow>
              {expanded && (
                <TableRow className="border-slate-100 hover:bg-transparent">
                  <TableCell colSpan={6} className="whitespace-normal bg-slate-50/70 p-5 pl-14">
                    <ExpandedBooking booking={booking} bookings={bookings} onStep={onStep} onLetter={onLetter} />
                  </TableCell>
                </TableRow>
              )}
            </Fragment>
          );
        })}
      </TableBody>
    </Table>
  );
}

function BookingCards({ items, bookings, expandedId, onToggle, onStep, onLetter }: ListProps) {
  return (
    <div className="space-y-3 p-3">
      {items.map((booking) => {
        const expanded = expandedId === booking.id;
        const decidable = booking.actions.some((action) => action !== 'cancel' && action !== 'request-revision');
        return (
          <article key={booking.id} className="overflow-hidden rounded-md border border-slate-200/80 bg-white shadow-sm">
            <button
              type="button"
              aria-expanded={expanded}
              onClick={() => onToggle(booking.id)}
              className="w-full cursor-pointer touch-manipulation p-4 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-400"
            >
              <span className="flex items-start justify-between gap-2">
                <span className="min-w-0 text-sm font-semibold leading-snug wrap-break-word text-slate-800">{booking.kegiatan || 'Tanpa nama kegiatan'}</span>
                <ChevronDown className={cn('size-4 shrink-0 transition-transform', expanded ? 'rotate-180 text-indigo-600' : 'text-slate-400')} aria-hidden />
              </span>
              <span className="mt-0.5 block text-xs text-slate-500">{booking.pemohon}</span>
              <span className="mt-2 flex items-start gap-1.5 text-xs text-slate-600">
                <MapPin className="size-3.5 shrink-0 text-indigo-500" />
                <span className="min-w-0">
                  {isWholeBuilding(booking.ruangan) ? `${booking.gedung} (seluruh gedung)` : `${booking.ruangan}, ${booking.gedung}`}
                  {booking.lokasi && <span className="block text-slate-500">{booking.lokasi}</span>}
                </span>
              </span>
              <span className="mt-1 flex items-center gap-1.5 text-xs tabular-nums text-slate-600">
                <CalendarDays className="size-3.5 shrink-0 text-indigo-500" />
                {[`${formatInspectionDate(booking.waktu)}, ${formatBookingHours(booking.jam)}`, booking.slotCaption].filter(Boolean).join(' · ')}
              </span>
              <span className="mt-3 block"><BookingStatusBadge booking={booking} /><StatusLines booking={booking} /></span>
            </button>
            {expanded && (
              <div className="border-t border-slate-100 bg-slate-50/70 p-4">
                <ExpandedBooking booking={booking} bookings={bookings} onStep={onStep} onLetter={onLetter} />
              </div>
            )}
            {decidable && (
              <div className="flex gap-2 border-t border-slate-100 p-3 *:h-10 *:flex-1"><NextActions booking={booking} onStep={onStep} /></div>
            )}
          </article>
        );
      })}
    </div>
  );
}

function VenueManagementContent() {
  const { profile: realProfile, activeProfile } = useAuth();
  const profile = activeProfile || realProfile;
  const allowed = canManageVenues(profile);

  const [data, setData] = useState<ListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [message, setMessage] = useState<SnackbarMessage | null>(null);
  const [view, setView] = useState<'daftar' | 'jadwal'>('daftar');
  const [status, setStatus] = useState<StatusFilter>('menunggu');
  const [search, setSearch] = useState('');
  const [building, setBuilding] = useState(ALL_BUILDINGS);
  const [week, setWeek] = useState(() => mondayOf(jakartaNow().date));
  const [weekClasses, setWeekClasses] = useState<{ week: string; classes: ScheduleEntry[] | null } | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [opened, setOpened] = useState<{ id: string; step: BookingStep } | null>(null);
  const [letterId, setLetterId] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [formKey, setFormKey] = useState(0);

  const loadRequest = useRef(0);
  const load = useCallback(async () => {
    if (!allowed) return;
    const request = ++loadRequest.current;
    setLoading(true);
    try {
      const result = await authenticatedJson<ListResponse>('/api/venue-management');
      if (request !== loadRequest.current) return;
      setData(result);
      setLoadError('');
    } catch (error) {
      if (request !== loadRequest.current) return;
      setLoadError(error instanceof Error ? error.message : 'Daftar reservasi gagal dimuat.');
    } finally {
      if (request === loadRequest.current) setLoading(false);
    }
  }, [allowed]);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  // Classes are only needed by the schedule, one week at a time.
  useEffect(() => {
    if (!allowed || view !== 'jadwal') return;
    let cancelled = false;
    authenticatedJson<{ classes: ScheduleEntry[] | null }>(`/api/venue-management/kelas?week=${week}`)
      .then(({ classes }) => classes)
      .catch(() => null)
      .then((classes) => { if (!cancelled) setWeekClasses({ week, classes }); });
    return () => { cancelled = true; };
  }, [allowed, view, week, data]);

  const place = useMemo(() => data?.catalog.buildings.find((item) => item.id === building), [data, building]);
  const inPlace = useCallback((entry: { gedung: string }) => !place || bookingInBuilding(entry.gedung, place), [place]);
  const matches = useMemo(() => {
    const needle = search.trim().toLowerCase();
    if (!needle) return null;
    return (entry: { gedung: string; ruangan: string; kegiatan: string; pemohon: string }) =>
      [entry.kegiatan, entry.pemohon, entry.ruangan, entry.gedung].some((value) => value.toLowerCase().includes(needle));
  }, [search]);
  const placed = useMemo(() => (data?.bookings ?? []).filter(inPlace), [data, inPlace]);
  const filtered = useMemo(() => (matches ? placed.filter(matches) : placed), [placed, matches]);
  const classesLoaded = weekClasses?.week === week;
  const shownClasses = classesLoaded ? weekClasses.classes : [];
  const placedClasses = useMemo(
    () => (weekClasses?.week === week ? weekClasses.classes ?? [] : []).filter(inPlace),
    [weekClasses, week, inPlace],
  );
  const classesUnchecked = view === 'jadwal' ? shownClasses === null : data?.classesChecked === false;

  if (!allowed) {
    return (
      <div className="mx-auto mt-16 max-w-md rounded-md border border-slate-200 bg-white p-8 text-center text-sm text-slate-500 shadow-sm">
        Kelola Reservasi hanya tersedia untuk Kepala SatKer Pekarya dan Super Admin.
      </div>
    );
  }

  const visible = sortManagedBookings(
    status === 'all' ? filtered : filtered.filter((booking) => booking.tab === status),
    status === 'menunggu' || status === 'disetujui' ? 'soonest' : 'latest',
  );
  const narrowed = search.trim() !== '' || building !== ALL_BUILDINGS;
  const bookings = data?.bookings ?? [];
  const booking = opened ? bookings.find((item) => item.id === opened.id) ?? null : null;

  const list: ListProps = {
    items: visible,
    bookings,
    expandedId,
    onToggle: (id) => setExpandedId((current) => (current === id ? null : id)),
    onStep: (item, step) => setOpened({ id: item.id, step }),
    onLetter: setLetterId,
  };

  const handleDone = (outcome: ManagementOutcome) => {
    setMessage({ type: 'success', text: outcomeMessage(outcome, booking, booking ? requestSlots(bookings, booking) : []) });
    setOpened(null);
    void load();
  };

  const handleCreated = (created: ReservationView[]) => {
    setFormOpen(false);
    setMessage({ type: 'success', text: `${activityName(created)} masuk jadwal${created.length > 1 ? ` (${created.length} jadwal)` : ''}.` });
    void load();
  };

  const viewClass = (active: boolean) =>
    cn(
      'flex h-8 cursor-pointer items-center gap-1.5 rounded-sm px-4 text-xs! font-semibold transition-all',
      active ? 'bg-white text-indigo-600 shadow-sm' : 'text-slate-500 hover:text-slate-700',
    );

  return (
    <div className="relative min-h-screen overflow-x-hidden bg-gradient-to-br from-slate-50 via-indigo-50/80 to-slate-100 font-sans text-slate-800">
      <div className="pointer-events-none absolute right-0 top-0 hidden h-[600px] w-[600px] rounded-full bg-indigo-100/40 blur-[120px] sm:block" />
      <FloatingSnackbar message={message} onDismiss={() => setMessage(null)} />

      <div className="relative z-10 w-full space-y-5 px-3 py-4 sm:space-y-6 sm:p-6 lg:p-8">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex size-10 shrink-0 items-center justify-center rounded-sm bg-indigo-50 text-indigo-600 shadow-inner sm:size-11">
              <CalendarCheck className="size-5" />
            </div>
            <h1 className="text-3xl font-bold tracking-tight text-slate-900">Kelola Reservasi</h1>
          </div>
          <div className="flex shrink-0 gap-2">
            <Button type="button" variant="outline" onClick={() => void load()} disabled={loading} className="h-9 rounded-sm border-slate-200 bg-white px-3 text-slate-600 shadow-sm hover:bg-slate-50">
              <RefreshCw className={cn(loading && 'animate-spin')} /> Segarkan
            </Button>
            <Button type="button" onClick={() => setFormOpen(true)} disabled={!data} className="h-9 rounded-sm bg-indigo-600 px-3 font-semibold text-white shadow-md shadow-indigo-100 hover:bg-indigo-700">
              <Plus /> Reservasi baru
            </Button>
          </div>
        </div>

        {profile?.role === 'super_admin' && <div className="hidden lg:block"><UraianNavToggles /></div>}

        <Card className="rounded-md border-none bg-white p-4 shadow-sm">
          <div className="flex flex-col gap-3 md:flex-row md:items-center">
            <div role="group" aria-label="Tampilan" className="flex w-fit rounded-md bg-slate-100 p-1">
              <button type="button" aria-pressed={view === 'daftar'} onClick={() => setView('daftar')} className={viewClass(view === 'daftar')}>
                <List className="size-4" /> Daftar
              </button>
              <button type="button" aria-pressed={view === 'jadwal'} onClick={() => setView('jadwal')} className={viewClass(view === 'jadwal')}>
                <CalendarDays className="size-4" /> Jadwal
              </button>
            </div>
            <div className="flex min-w-0 items-center gap-2">
              <Filter className="size-4 shrink-0 text-slate-400" />
              <OptionSelect
                aria-label="Gedung"
                size="sm"
                value={building}
                onValueChange={setBuilding}
                className="font-semibold md:w-52"
                options={[
                  { value: ALL_BUILDINGS, label: 'Semua gedung' },
                  ...(data?.catalog.buildings ?? []).map((item) => ({ value: item.id, label: item.nama })),
                ]}
              />
            </div>
            <div className="relative flex-1 md:ml-auto md:max-w-xs">
              <Search className="absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-slate-400" />
              <Input
                type="search"
                aria-label="Cari reservasi"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Cari reservasi..."
                className="h-9 rounded-sm border-slate-200 bg-slate-50/50 pl-10 text-sm focus:border-indigo-400 focus:ring-indigo-400/20"
              />
            </div>
          </div>
        </Card>

        {loadError && (
          <div role="alert" className="flex flex-wrap items-center gap-3 rounded-md border border-rose-200 bg-rose-50 p-4 text-sm font-medium text-rose-700">
            <AlertTriangle className="size-5 shrink-0" />
            <p className="min-w-0 flex-1">{loadError}</p>
            <Button type="button" className={SOFT_BUTTON.rose} disabled={loading} onClick={() => void load()}>Coba lagi</Button>
          </div>
        )}

        {classesUnchecked && (
          <Callout tone="warning" className="rounded-md bg-amber-50">{CLASS_SCHEDULE_UNAVAILABLE}</Callout>
        )}

        {view === 'daftar' && (
          <div className="grid grid-cols-2 gap-2 sm:gap-3 lg:grid-cols-5">
            {TILES.map((tile) => {
              const active = status === tile.id;
              const count = tile.id === 'all' ? filtered.length : filtered.filter((item) => item.tab === tile.id).length;
              return (
                <button
                  key={tile.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => { setStatus(active ? 'all' : tile.id); setExpandedId(null); }}
                  className={cn(
                    'min-h-20 cursor-pointer rounded-sm p-3 text-center shadow-sm transition-all last:col-span-2 sm:p-4 lg:last:col-span-1',
                    active ? tile.active : cn('bg-white', tile.idle),
                  )}
                >
                  <span className={cn('block text-2xl font-extrabold tabular-nums', tile.number)}>{data ? count : '–'}</span>
                  <span className={cn('mt-0.5 block text-xs font-semibold', active ? tile.activeLabel : 'text-slate-500')}>{tile.label}</span>
                </button>
              );
            })}
          </div>
        )}

        {(data || loading) && (
          <Card className="gap-0 overflow-hidden rounded-md border-slate-200/80 bg-white p-0 shadow-sm">
            {!data ? (
              <div className="p-3 sm:p-4"><FacilityReportRowsSkeleton count={3} /></div>
            ) : view === 'jadwal' ? (
              <VenueSchedule
                buildings={place ? [place] : data.catalog.buildings}
                bookings={placed}
                classes={placedClasses}
                classesKnown={classesLoaded && shownClasses !== null}
                matches={matches}
                week={week}
                now={jakartaNow()}
                onWeekChange={setWeek}
                onOpen={(item) => setOpened({ id: item.id, step: 'detail' })}
              />
            ) : visible.length === 0 ? (
              <div className="py-14 text-center">
                <CalendarCheck className="mx-auto mb-2 size-8 text-slate-300" />
                <p className="px-4 text-sm font-semibold text-slate-500">{narrowed ? 'Tidak ada yang cocok dengan pencarian' : EMPTY[status]}</p>
              </div>
            ) : (
              <>
                <div className="lg:hidden"><BookingCards {...list} /></div>
                <div className="hidden lg:block"><BookingsTable {...list} /></div>
              </>
            )}
          </Card>
        )}
      </div>

      {data && (
        <ManagedBookingDialog
          booking={booking}
          initialStep={opened?.step ?? 'detail'}
          bookings={data.bookings}
          catalog={data.catalog}
          onOpen={(slot) => setOpened({ id: slot.id, step: 'detail' })}
          onClose={() => setOpened(null)}
          onDone={handleDone}
        />
      )}
      <BookingLetterDialog bookingId={letterId} onClose={() => setLetterId(null)} />
      <VenueReservationDialog
        key={formKey}
        open={formOpen}
        onOpenChange={setFormOpen}
        uid={profile?.uid || ''}
        defaultPemohon={profile?.displayName || ''}
        onCreated={handleCreated}
        onRestart={() => setFormKey((key) => key + 1)}
      />
    </div>
  );
}

export default function VenueManagementPage() {
  return (
    <Suspense fallback={null}>
      <VenueManagementContent />
    </Suspense>
  );
}
