"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CalendarCheck,
  CalendarDays,
  CheckCircle2,
  FileCheck,
  FileText,
  Loader2,
  Minus,
  Package,
  Plus,
  Timer,
  Upload,
  X,
} from 'lucide-react';
import ExtraSlots, { type SlotNote } from '@/components/venue/ExtraSlots';
import OptionPicker, { type PickerOption } from '@/components/venue/OptionPicker';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { CLASS_SCHEDULE_UNAVAILABLE, CLASS_STATUS } from '@/lib/classSchedule';
import { ApiError, authenticatedJson } from '@/lib/payroll/client';
import { compressImageNearLimit } from '@/lib/photoEvidence';
import { cn } from '@/lib/utils';
import { inspectionLocationLabel } from '@/lib/venueInspection';
import {
  addDays,
  bookingInBuilding,
  catalogItem,
  dataUrlBytes,
  equipmentAvailability,
  findRoom,
  findRoomConflicts,
  formatFacility,
  formatJam,
  getDateRangeList,
  globalEquipmentFor,
  isValidDateString,
  isWholeBuilding,
  jamRange,
  MAX_KEGIATAN_LENGTH,
  MAX_MULTI_DAY_RANGE,
  MAX_PEMOHON_LENGTH,
  MAX_RESERVATION_SLOTS,
  MAX_SURAT_BYTES,
  occupiesRoom,
  parseClock,
  RESERVATION_HORIZON_DAYS,
  resolveSlot,
  sharesRoom,
  slotNumbers,
  slotProblems,
  slotsOverlap,
  SURAT_TOO_LARGE,
  type ReservationSlotRequest,
  type ReservationView,
  type ScheduleEntry,
  type SimpelBuilding,
  type SimpelEquipment,
  type VenuePhotos,
} from '@/lib/venueReservation';
import {
  clampQuantity,
  completeTime,
  defaultReservationDate,
  durationLabel,
  firstInvalidStep,
  formatPhoneInput,
  formatReservationDate,
  formatReservationDateRange,
  isBlankDraft,
  maskTimeInput,
  parseSavedDraft,
  progressPercent,
  RESERVATION_STEPS,
  SCHEDULE_LOADING,
  serializeDraft,
  slotIssue,
  soleBookableRoom,
  stepIndex,
  stepperIncrement,
  suratByteLimits,
  validateStep,
  type DraftSkFile,
  type ReservationDraft,
  type ReservationField,
  type ReservationStepId,
  type SavedDraft,
  type StepContext,
} from '@/lib/venueReservationForm';

interface CatalogResponse {
  buildings: SimpelBuilding[];
  equipment: SimpelEquipment[];
  date: string | null;
  dates?: string[];
  schedule: ScheduleEntry[];
  /** False when SIAKAD's class schedule could not be read. */
  classesChecked: boolean;
  today: string;
  nowMinutes: number;
}

const SCHEDULE_STATUS_LABELS: Record<string, string> = {
  disetujui: 'Terjadwal',
  menunggu_bak: 'Menunggu BAK',
  menunggu_biro_umum: 'Menunggu Biro Umum',
  menunggu_konfirmasi_mhs: 'Menunggu Konfirmasi',
  direvisi_mhs: 'Direvisi',
  [CLASS_STATUS]: 'Kuliah',
};

// The field look of the employee "Lapor Kegiatan Baru" dialog: tall boxes, bold sentence-case labels.
const FIELD_LABEL = 'text-base font-bold text-slate-600';
const SUBLABEL = 'text-sm font-bold text-slate-600';
const INPUT_CLASS =
  'h-12 rounded-sm border-slate-200 text-base focus:border-indigo-400 focus:ring-indigo-400/20';

interface EquipmentOption {
  name: string;
  total: number;
  group: 'building' | 'global';
}

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Whose form this is: progress is remembered per user, in this browser only. */
  uid: string;
  defaultPemohon: string;
  /** The slots that were booked, in date order. */
  onCreated: (reservations: ReservationView[]) => void;
  /** Start over with an empty form (the parent re-mounts the dialog). */
  onRestart: () => void;
  /** Pre-fetched photos if parent component already loaded them. */
  initialPhotos?: VenuePhotos | null;
}

// ─── Remembering a half-filled form ─────────────────────────────────────────

const DRAFT_STORAGE_PREFIX = 'saku:venue-draft:';

function readDraft(uid: string): SavedDraft | null {
  if (typeof window === 'undefined' || !uid) return null;
  try {
    return parseSavedDraft(window.localStorage.getItem(`${DRAFT_STORAGE_PREFIX}${uid}`));
  } catch {
    return null;
  }
}

/** A blank form is not kept; passing null forgets the draft. */
function writeDraft(uid: string, draft: SavedDraft | null): void {
  if (typeof window === 'undefined' || !uid) return;
  const key = `${DRAFT_STORAGE_PREFIX}${uid}`;
  if (!draft || isBlankDraft(draft)) {
    try {
      window.localStorage.removeItem(key);
    } catch {
      // Storage can be blocked; ignore
    }
    return;
  }
  try {
    window.localStorage.setItem(key, serializeDraft(draft));
  } catch {
    // If storing with base64 images exceeds browser localStorage quota,
    // save the draft without the image files so text and selections are not lost.
    try {
      const withoutFiles = { ...draft, skFiles: undefined };
      window.localStorage.setItem(key, serializeDraft(withoutFiles));
    } catch {
      // Storage can be blocked (e.g. strict private window); ignore
    }
  }
}

/** What the server offers as a starting point (see `@/lib/venueReservationContact`). */
interface ContactResponse {
  phone: string | null;
  pemohon: string | null;
}

// ─── Small building blocks ──────────────────────────────────────────────────

/** A label above its input, a hint underneath, and a green tick once it is right. */
function Field({
  id,
  label,
  hint,
  error,
  valid,
  children,
}: {
  id: string;
  label: string;
  hint?: string;
  error?: string;
  valid: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <Label htmlFor={id} className={FIELD_LABEL}>
          {label}
        </Label>
        {valid && !error && <CheckCircle2 className="h-4 w-4 text-emerald-500" aria-hidden="true" />}
      </div>
      {children}
      {error ? (
        <p id={`${id}-message`} role="alert" className="text-[11px] font-medium text-rose-600">
          {error}
        </p>
      ) : hint ? (
        <p id={`${id}-message`} className="text-[11px] leading-relaxed text-slate-400">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

/** A label for a group of choices (they are not one input), with a tick once one is chosen. */
function GroupLabel({ id, children, done }: { id: string; children: React.ReactNode; done: boolean }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <p id={id} className={FIELD_LABEL}>
        {children}
      </p>
      {done && <CheckCircle2 className="h-4 w-4 text-emerald-500" aria-hidden="true" />}
    </div>
  );
}

function ClassScheduleNotice() {
  return (
    <p className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 p-2.5 text-xs font-medium text-amber-800">
      <AlertTriangle className="mt-px h-4 w-4 shrink-0" aria-hidden="true" />
      {CLASS_SCHEDULE_UNAVAILABLE}
    </p>
  );
}

function InlineError({ id, children }: { id?: string; children: React.ReactNode }) {
  return (
    <p id={id} role="alert" className="text-[11px] font-medium text-rose-600">
      {children}
    </p>
  );
}

/** Tap for small stocks; the number stays typeable for large ones (300 chairs). */
function EquipmentRow({
  name,
  note,
  max,
  unavailable,
  value,
  onChange,
}: {
  name: string;
  note: string;
  max: number;
  unavailable: boolean;
  value: number;
  onChange: (value: number) => void;
}) {
  const [adding, setAdding] = useState(false);
  const showStepper = value > 0 || adding;
  const increment = stepperIncrement(max);

  return (
    <li className="flex items-center justify-between gap-3 px-3.5 py-2.5">
      <span className="min-w-0">
        <span className={cn('block truncate text-sm font-semibold', unavailable && !showStepper ? 'text-slate-400' : 'text-slate-800')}>
          {name}
        </span>
        <span className="block text-[11px] text-slate-400">{note}</span>
      </span>

      {showStepper ? (
        <div
          role="group"
          aria-label={`Jumlah ${name}`}
          className="flex shrink-0 items-center gap-1.5"
          onBlur={(event) => {
            if (value === 0 && !event.currentTarget.contains(event.relatedTarget as Node | null)) setAdding(false);
          }}
        >
          <Button
            type="button"
            variant="outline"
            size="icon"
            aria-label={`Kurangi ${increment}`}
            disabled={value <= 0}
            onClick={() => onChange(Math.max(0, value - increment))}
            className="h-9 w-9 rounded-sm"
          >
            <Minus />
          </Button>
          <Input
            type="text"
            inputMode="numeric"
            pattern="[0-9]*"
            aria-label={`Jumlah ${name}`}
            placeholder="0"
            value={value === 0 ? '' : String(value)}
            onChange={(event) => onChange(clampQuantity(Number(event.target.value.replace(/\D/g, '')), max))}
            className="h-9 w-14 rounded-sm px-1 text-center text-sm font-bold tabular-nums"
          />
          <Button
            type="button"
            variant="outline"
            size="icon"
            aria-label={`Tambah ${increment}`}
            autoFocus={adding}
            disabled={value >= max}
            onClick={() => onChange(Math.min(max, value + increment))}
            className="h-9 w-9 rounded-sm"
          >
            <Plus />
          </Button>
        </div>
      ) : unavailable ? (
        <span className="shrink-0 text-[11px] font-semibold text-slate-400">Tidak tersedia</span>
      ) : (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => {
            setAdding(true);
            onChange(1);
          }}
          className="shrink-0 rounded-sm"
        >
          <Plus /> Tambah
        </Button>
      )}
    </li>
  );
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function readAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

/** The letter files, with photos made smaller where needed so that together they fit in one booking. */
async function fitSuratFiles(files: DraftSkFile[]): Promise<DraftSkFile[]> {
  const sizes = files.map(({ base64 }) => dataUrlBytes(base64));
  const limits = suratByteLimits(
    files.map(({ base64 }, index) => ({ size: sizes[index], isPhoto: base64.startsWith('data:image/') })),
  );
  if (!limits) throw new Error(SURAT_TOO_LARGE);
  return Promise.all(files.map(async (file, index) => {
    if (sizes[index] <= limits[index]) return file;
    const [head, content] = file.base64.split(',');
    const bytes = Uint8Array.from(atob(content), (char) => char.charCodeAt(0));
    const photo = new File([bytes], file.name, { type: head.slice('data:'.length).split(';')[0] });
    const smaller = await compressImageNearLimit(photo, limits[index]);
    return { name: file.name, base64: await readAsDataUrl(smaller), size: smaller.size };
  }));
}

async function compressImageToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      const canvas = document.createElement('canvas');
      let width = img.naturalWidth || img.width;
      let height = img.naturalHeight || img.height;
      const maxDim = 1600;
      if (width > maxDim || height > maxDim) {
        if (width > height) {
          height = Math.round((height * maxDim) / width);
          width = maxDim;
        } else {
          width = Math.round((width * maxDim) / height);
          height = maxDim;
        }
      }
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        const fallbackReader = new FileReader();
        fallbackReader.onload = () => resolve(fallbackReader.result as string);
        fallbackReader.onerror = reject;
        fallbackReader.readAsDataURL(file);
        return;
      }
      ctx.drawImage(img, 0, 0, width, height);
      resolve(canvas.toDataURL('image/jpeg', 0.82));
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      const fallbackReader = new FileReader();
      fallbackReader.onload = () => resolve(fallbackReader.result as string);
      fallbackReader.onerror = reject;
      fallbackReader.readAsDataURL(file);
    };
    img.src = objectUrl;
  });
}

// ─── The form ───────────────────────────────────────────────────────────────

/**
 * The reservation form, as three short steps (see `combating_form_fatigue_guide.md`
 * and `@/lib/venueReservationForm`). Room clashes and remaining equipment are
 * computed here with the same rules the server applies (`@/lib/venueReservation`),
 * so the form blocks what the server would refuse. The server still re-checks
 * inside a transaction, since someone else may book in the meantime.
 */
export default function VenueReservationDialog({
  open,
  onOpenChange,
  uid,
  defaultPemohon,
  onCreated,
  onRestart,
  initialPhotos,
}: Props) {
  const [catalog, setCatalog] = useState<CatalogResponse | null>(null);
  const [catalogLoading, setCatalogLoading] = useState(true);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  // Cover photos of the buildings and rooms, fetched once; a nicety, so a failure just leaves placeholders.
  const [photos, setPhotos] = useState<VenuePhotos | null>(initialPhotos ?? null);
  const [photosLoading, setPhotosLoading] = useState(!initialPhotos);
  const latestRequest = useRef(0);
  const bodyRef = useRef<HTMLDivElement>(null);
  const roomsRef = useRef<HTMLDivElement>(null);
  const jamSelesaiInputRef = useRef<HTMLInputElement>(null);
  // Set when a gedung with rooms is picked: the view then moves down to those rooms.
  const scrollToRooms = useRef(false);

  const focusWaktuSelesai = useCallback(() => {
    requestAnimationFrame(() => {
      jamSelesaiInputRef.current?.focus();
      jamSelesaiInputRef.current?.select();
    });
  }, []);

  // A form closed half-way is picked up again where it was left.
  const [restored] = useState(() => readDraft(uid));
  const submitted = useRef(false);
  const [step, setStep] = useState(restored?.step ?? 0);
  // Errors stay quiet until a field has been left, or "Lanjut" was tapped on its step.
  const [touched, setTouched] = useState<Partial<Record<ReservationField, boolean>>>({});
  const [attempted, setAttempted] = useState<Partial<Record<ReservationStepId, boolean>>>({});

  const [kegiatan, setKegiatan] = useState(restored?.kegiatan ?? '');
  // null until the user picks a date themselves; until then the date is tomorrow.
  const [waktuInput, setWaktuInput] = useState<string | null>(restored?.waktuInput ?? null);
  const [isMultiDay, setIsMultiDay] = useState(restored?.isMultiDay ?? false);
  const [waktuSelesai, setWaktuSelesai] = useState(restored?.waktuSelesai ?? '');
  const [jamMulai, setJamMulai] = useState(restored?.jamMulai ?? '');
  const [jamSelesai, setJamSelesai] = useState(restored?.jamSelesai ?? '');
  const [gedungId, setGedungId] = useState(restored?.gedungId ?? '');
  const [ruangan, setRuangan] = useState(restored?.ruangan ?? '');
  // More places and dates, after the ones above.
  const [extraSlots, setExtraSlots] = useState<ReservationSlotRequest[]>(restored?.extraSlots ?? []);
  const [quantities, setQuantities] = useState<Record<string, number>>(restored?.quantities ?? {});
  const [pemohon, setPemohon] = useState(defaultPemohon);
  const [editPemohon, setEditPemohon] = useState(false);
  const [kontak, setKontak] = useState('');
  // The number the server offered: shown as a row while the field still holds it,
  // and as an input once the user types their own.
  const [prefill, setPrefill] = useState<string | null>(null);
  const [editKontak, setEditKontak] = useState(false);

  const MAX_SK_FILES = 5;
  const skFileInputRef = useRef<HTMLInputElement>(null);
  const [skFiles, setSkFiles] = useState<DraftSkFile[]>(() => restored?.skFiles ?? []);
  const [uploadingSk, setUploadingSk] = useState(false);
  const [skError, setSkError] = useState<string | null>(null);
  const [previewSk, setPreviewSk] = useState<{ name: string; base64: string } | null>(null);

  const handleSkFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = event.target.files;
    if (!fileList || fileList.length === 0) return;

    const filesToProcess = Array.from(fileList);
    if (skFiles.length + filesToProcess.length > MAX_SK_FILES) {
      setSkError(`Maksimal ${MAX_SK_FILES} berkas bukti/SK yang dapat diunggah.`);
      if (skFileInputRef.current) skFileInputRef.current.value = '';
      return;
    }

    setUploadingSk(true);
    setSkError(null);

    const allowedExts = ['pdf', 'jpg', 'jpeg', 'png', 'webp', 'heic', 'heif', 'bmp', 'gif', 'svg'];
    const newItems: DraftSkFile[] = [];

    try {
      for (const file of filesToProcess) {
        const ext = file.name.split('.').pop()?.toLowerCase() || '';
        const isImage = file.type.startsWith('image/') || allowedExts.includes(ext);
        const isPdf = file.type === 'application/pdf' || ext === 'pdf';

        if (!isImage && !isPdf) {
          setSkError(`Format berkas "${file.name}" tidak didukung. Harap pilih gambar (JPG, PNG, HEIC, dll) atau PDF.`);
          setUploadingSk(false);
          if (skFileInputRef.current) skFileInputRef.current.value = '';
          return;
        }

        // A photo is made smaller below, a PDF is kept as it is.
        if (file.size > (isPdf ? MAX_SURAT_BYTES : 10 * 1024 * 1024)) {
          setSkError(isPdf ? SURAT_TOO_LARGE : `Ukuran foto "${file.name}" terlalu besar. Maksimal 10 MB per foto.`);
          setUploadingSk(false);
          if (skFileInputRef.current) skFileInputRef.current.value = '';
          return;
        }

        if (isPdf) {
          newItems.push({ name: file.name, base64: await readAsDataUrl(file), size: file.size });
        } else {
          const base64 = await compressImageToDataUrl(file);
          newItems.push({ name: file.name, base64, size: dataUrlBytes(base64) });
        }
      }

      const fitted = await fitSuratFiles([...skFiles, ...newItems]).catch(() => null);
      if (fitted) setSkFiles(fitted);
      else setSkError(SURAT_TOO_LARGE);
    } catch {
      setSkError('Gagal memproses beberapa berkas. Silakan coba kembali.');
    } finally {
      setUploadingSk(false);
      if (skFileInputRef.current) skFileInputRef.current.value = '';
    }
  };

  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitConflict, setSubmitConflict] = useState(false);

  const today = catalog?.today ?? '';
  const waktu = waktuInput ?? defaultReservationDate(today);

  const dates = useMemo(() => {
    if (!isMultiDay) {
      return isValidDateString(waktu) ? [waktu] : [];
    }
    return getDateRangeList(waktu, waktuSelesai);
  }, [isMultiDay, waktu, waktuSelesai]);

  const loadCatalog = useCallback(async (targetDates: string[]) => {
    const requestId = ++latestRequest.current;
    setCatalogLoading(true);
    setCatalogError(null);
    try {
      let query = '';
      if (targetDates.length === 1) {
        query = `?date=${encodeURIComponent(targetDates[0])}`;
      } else if (targetDates.length > 1) {
        query = `?dates=${encodeURIComponent(targetDates.join(','))}`;
      }
      const result = await authenticatedJson<CatalogResponse>(`/api/venue-reservations/catalog${query}`);
      if (requestId === latestRequest.current) setCatalog(result);
    } catch (error) {
      if (requestId === latestRequest.current) {
        setCatalogError(error instanceof Error ? error.message : 'Gagal memuat data SIMPEL.');
      }
    } finally {
      if (requestId === latestRequest.current) setCatalogLoading(false);
    }
  }, []);

  // Every date of the reservation, as one text so it only counts as changed when a date does.
  const wantedDates = [...new Set([...(dates.length > 0 ? dates : [waktu]), ...extraSlots.map((slot) => slot.waktu)])]
    .filter(isValidDateString)
    .sort()
    .slice(0, MAX_RESERVATION_SLOTS)
    .join(',');

  // Stock and the room schedule depend on the dates, so reload whenever they change.
  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => void loadCatalog(wantedDates ? wantedDates.split(',') : []), 0);
    return () => window.clearTimeout(timer);
  }, [open, wantedDates, loadCatalog]);

  // The WhatsApp number (and unit name) to start from. It is a convenience: if it
  // fails or arrives late, the form works the same, and it never overwrites what
  // the user has already typed.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      authenticatedJson<ContactResponse>('/api/venue-reservations/contact')
        .then((contact) => {
          if (cancelled) return;
          if (contact.phone) {
            const phone = formatPhoneInput(contact.phone);
            setKontak((current) => current || phone);
            setPrefill(phone);
          }
          const savedPemohon = contact.pemohon;
          if (savedPemohon) setPemohon((current) => (current === defaultPemohon ? savedPemohon : current));
        })
        .catch(() => undefined);
    }, 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, defaultPemohon]);

  useEffect(() => {
    if (initialPhotos) {
      setPhotos(initialPhotos);
      setPhotosLoading(false);
    }
  }, [initialPhotos]);

  useEffect(() => {
    if (!open || photos) return;
    const timer = window.setTimeout(() => {
      authenticatedJson<VenuePhotos>('/api/venue-reservations/photos')
        .then(setPhotos)
        .catch(() => undefined)
        .finally(() => setPhotosLoading(false));
    }, 0);
    return () => window.clearTimeout(timer);
  }, [open, photos]);

  // Save the progress a moment after each change, so closing the form loses nothing.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (submitted.current) return;
      writeDraft(uid, {
        step,
        kegiatan,
        waktuInput,
        isMultiDay,
        waktuSelesai: isMultiDay ? waktuSelesai : null,
        jamMulai,
        jamSelesai,
        gedungId,
        ruangan,
        extraSlots: extraSlots.length > 0 ? extraSlots : undefined,
        quantities,
        skFiles: skFiles.length > 0 ? skFiles : undefined,
      });
    }, 400);
    return () => window.clearTimeout(timer);
  }, [uid, step, kegiatan, waktuInput, isMultiDay, waktuSelesai, jamMulai, jamSelesai, gedungId, ruangan, extraSlots, quantities, skFiles]);

  // Every step starts at the top.
  useEffect(() => {
    bodyRef.current?.scrollTo({ top: 0 });
  }, [step]);

  // The rooms sit below the building photos, so bring them into view once a gedung is picked.
  // Someone choosing with the arrow keys is left where they are: Tab takes them to the rooms.
  useEffect(() => {
    if (!scrollToRooms.current) return;
    scrollToRooms.current = false;
    const active = document.activeElement;
    if (active instanceof HTMLElement && active.matches(':focus-visible')) return;
    const smooth = !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    roomsRef.current?.scrollIntoView({ block: 'start', behavior: smooth ? 'smooth' : 'auto' });
  }, [gedungId]);

  const buildings = useMemo(() => catalog?.buildings ?? [], [catalog]);
  const equipment = useMemo(() => catalog?.equipment ?? [], [catalog]);

  const isLoaded = (date: string) => Boolean(catalog && (catalog.dates?.includes(date) || catalog.date === date));
  const scheduleReady = dates.length > 0 && dates.every(isLoaded);
  const schedule = useMemo(() => catalog?.schedule ?? [], [catalog]);
  const classesUnchecked = scheduleReady && catalog?.classesChecked === false;

  // One building, or one bookable room, is picked for the user (a decision saved).
  const effectiveGedungId = gedungId || (buildings.length === 1 ? buildings[0].id : '');
  const building = buildings.find((candidate) => candidate.id === effectiveGedungId);
  const effectiveRuangan = ruangan || soleBookableRoom(building)?.nama || '';
  const room = findRoom(building, effectiveRuangan);

  const startMinutes = parseClock(jamMulai);
  const endMinutes = parseClock(jamSelesai);
  const timeValid = startMinutes !== null && endMinutes !== null && endMinutes > startMinutes;
  const jam = timeValid ? formatJam(jamMulai, jamSelesai) : '';
  const duration = durationLabel(jamMulai, jamSelesai);
  const roomInMaintenance = room?.status.toLowerCase() === 'maintenance';

  const roomSchedule = useMemo(() => {
    if (!building || !room) return [];
    return schedule
      .filter(
        (entry) =>
          dates.includes(entry.waktu) &&
          occupiesRoom(entry) &&
          (isWholeBuilding(entry.ruangan) || sharesRoom(entry.ruangan, room.nama)) &&
          bookingInBuilding(entry.gedung, building),
      )
      .sort((left, right) => left.waktu.localeCompare(right.waktu) || jamRange(left.jam).start - jamRange(right.jam).start);
  }, [building, room, schedule, dates]);

  const conflictsByDate = useMemo(() => {
    if (!building || !room || !jam || !scheduleReady || dates.length === 0) return [];
    const list: { date: string; conflicts: ScheduleEntry[] }[] = [];
    for (const d of dates) {
      const dayBookings = schedule.filter((b) => b.waktu === d);
      const c = findRoomConflicts(dayBookings, { waktu: d, jam, building, ruangan: room.nama });
      if (c.length > 0) list.push({ date: d, conflicts: c });
    }
    return list;
  }, [building, room, jam, scheduleReady, schedule, dates]);

  const conflictCount = useMemo(
    () => conflictsByDate.reduce((sum, item) => sum + item.conflicts.length, 0),
    [conflictsByDate],
  );

  const equipmentOptions: EquipmentOption[] = useMemo(() => {
    if (!building) return [];
    return [
      ...building.inventarisList.map((item) => ({ name: item.nama, total: item.jumlah, group: 'building' as const })),
      ...globalEquipmentFor(building, equipment).map((item) => ({
        name: item.nama,
        total: item.totalStok,
        group: 'global' as const,
      })),
    ];
  }, [building, equipment]);

  // Every slot of the reservation, numbered the way the server does: the days at the first place, then the extra ones.
  const clock = { date: today, minutes: catalog?.nowMinutes ?? 0 };
  const firstSlot = { gedungId: effectiveGedungId, ruangan: effectiveRuangan, waktu: dates.at(-1) ?? waktu, jamMulai, jamSelesai };
  const requestedSlots: ReservationSlotRequest[] = [...dates.map((date) => ({ ...firstSlot, waktu: date })), ...extraSlots];
  const several = requestedSlots.length > 1;
  // The ones that are filled in and whose date has been loaded; null for the others.
  const knownSlots = requestedSlots.map((slot) => {
    const resolved = isLoaded(slot.waktu) ? resolveSlot(slot, buildings, clock) : null;
    return typeof resolved === 'string' ? null : resolved;
  });

  const optionState = (option: EquipmentOption) => {
    if (!building || !room || !jam || !scheduleReady) {
      return { max: 0, note: 'Pilih tanggal, jam & ruangan dulu', disabled: true };
    }
    // It is prepared for every slot, so the slot with the least left decides.
    let least = { remaining: Number.POSITIVE_INFINITY, total: option.total };
    for (const slot of knownSlots) {
      if (!slot) continue;
      if (!catalogItem(option.name, slot.building, equipment)) {
        return { max: 0, note: `Tidak ada di ${slot.building.nama}`, disabled: true };
      }
      const left = equipmentAvailability(
        { buildings, equipment, bookings: schedule, waktu: slot.waktu, jam: slot.jam, gedung: slot.building.nama, ruangan: slot.room.nama },
        formatFacility(1, option.name),
      );
      if (!left) return { max: 0, note: 'Tidak dikenali SIMPEL', disabled: true };
      if (left.source !== 'room' && left.remaining < least.remaining) least = left;
    }
    if (least.remaining === Number.POSITIVE_INFINITY) {
      return { max: option.total, note: 'Sudah ada di ruangan', disabled: option.total < 1 };
    }
    const remaining = Math.max(0, least.remaining);
    return {
      max: Math.min(remaining, option.total),
      note: remaining > 0 ? `Sisa ${remaining} dari ${least.total}` : several ? 'Habis pada salah satu jadwal' : 'Habis pada jam ini',
      disabled: remaining < 1,
    };
  };

  const equipmentNames = new Set(equipmentOptions.map((option) => option.name));
  const selectedLines = Object.entries(quantities)
    .filter(([name, qty]) => qty > 0 && equipmentNames.has(name))
    .map(([name, qty]) => ({ name, qty }));

  // The same check the server makes when the reservation is sent.
  const problems = slotProblems(
    knownSlots,
    selectedLines.map((line) => formatFacility(line.qty, line.name)),
    { buildings, equipment },
    schedule,
  );
  // The same shortage in several slots is said once.
  const shortages = new Map<string, number[]>();
  problems.forEach((problem, index) => {
    if (problem?.aboutEquipment) shortages.set(problem.text, [...(shortages.get(problem.text) ?? []), index + 1]);
  });
  const shortageText = [...shortages]
    .map(([text, numbers]) => (several ? `Jadwal ${slotNumbers(numbers)}: ` : '') + text)
    .join(' ');

  // What the current step still needs.
  const stepId = RESERVATION_STEPS[step].id;
  const isLast = step === RESERVATION_STEPS.length - 1;

  const extraNotes = extraSlots.map((slot, index): SlotNote => {
    const issue = slotIssue(slot, buildings, clock);
    if (catalog && issue) return { state: 'problem', text: issue };
    if (!isLoaded(slot.waktu)) return { state: 'checking' };
    const problem = problems[dates.length + index];
    return problem ? { state: 'problem', text: problem.text } : { state: 'free' };
  });
  // What is still missing from a slot is only pointed out once "Lanjut" has been tapped.
  const isFilledIn = (slot: ReservationSlotRequest) =>
    Boolean(slot.gedungId && slot.ruangan && slot.waktu) && parseClock(slot.jamMulai) !== null && parseClock(slot.jamSelesai) !== null;
  const draft: ReservationDraft = {
    kegiatan,
    waktu,
    isMultiDay,
    waktuSelesai: isMultiDay ? waktuSelesai : undefined,
    jamMulai,
    jamSelesai,
    gedungId: effectiveGedungId,
    ruangan: effectiveRuangan,
    pemohon,
    kontak,
  };
  const stepContext: StepContext = {
    today,
    nowMinutes: catalog?.nowMinutes ?? 0,
    building,
    room,
    scheduleReady,
    conflictCount,
    shortageText: shortageText || null,
    extraSlots: extraNotes.map((note) => (note.state === 'problem' ? note.text : note.state === 'checking' ? SCHEDULE_LOADING : null)),
    slotCount: requestedSlots.length,
  };
  const issues = validateStep(stepId, draft, stepContext);
  const issueFor = (field: ReservationField) => issues.find((issue) => issue.field === field)?.message;
  const errorFor = (field: ReservationField) =>
    touched[field] || attempted[stepId] ? issueFor(field) : undefined;
  const touch = (field: ReservationField) =>
    setTouched((current) => (current[field] ? current : { ...current, [field]: true }));

  const focusFirstProblem = () => {
    window.requestAnimationFrame(() => {
      const body = bodyRef.current;
      const input = body?.querySelector<HTMLElement>('input[aria-invalid="true"]');
      if (input) input.focus();
      else body?.querySelector<HTMLElement>('[role="alert"]')?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    });
  };

  const goTo = (index: number) => {
    setStep(index);
    setSubmitError(null);
    setSubmitConflict(false);
  };

  const next = () => {
    if (issues.length > 0) {
      setAttempted((current) => ({ ...current, [stepId]: true }));
      focusFirstProblem();
      return;
    }
    goTo(step + 1);
  };

  const selectBuilding = (value: string) => {
    setGedungId(value);
    setRuangan('');
    setQuantities({});
    scrollToRooms.current = (buildings.find((candidate) => candidate.id === value)?.ruanganList.length ?? 0) > 0;
  };

  const submit = async () => {
    if (submitting) return;
    // Re-check everything: the user may have jumped back and changed something.
    const invalid = firstInvalidStep(draft, stepContext);
    if (invalid) {
      setAttempted((current) => ({ ...current, [invalid]: true }));
      setStep(stepIndex(invalid));
      focusFirstProblem();
      return;
    }
    if (!building || !room) return;

    setSubmitting(true);
    setSubmitError(null);
    setSubmitConflict(false);
    try {
      const result = await authenticatedJson<{ reservations: ReservationView[] }>('/api/venue-reservations', {
        method: 'POST',
        body: JSON.stringify({
          action: 'create',
          slots: requestedSlots,
          kegiatan: kegiatan.trim(),
          pemohon: pemohon.trim(),
          kontak: kontak.trim(),
          equipment: selectedLines,
          suratFiles: skFiles.length > 0 ? skFiles.map((f) => ({ name: f.name, base64: f.base64 })) : undefined,
        }),
      });
      submitted.current = true;
      writeDraft(uid, null);
      onCreated(result.reservations);
    } catch (error) {
      setSubmitError(error instanceof Error ? error.message : 'Gagal membuat reservasi.');
      // Someone else may have taken the slot or the last items; show what is left now.
      if (error instanceof ApiError && error.status === 409) {
        setSubmitConflict(true);
        void loadCatalog(wantedDates.split(','));
      }
    } finally {
      setSubmitting(false);
    }
  };

  const buildingOptions: PickerOption[] = buildings.map((candidate) => ({
    value: candidate.id,
    label: candidate.nama,
    image: photos?.buildings[candidate.id] ?? null,
    description: [
      candidate.lokasi,
      candidate.ruanganList.length === 0 ? 'belum ada ruangan' : `${candidate.ruanganList.length} ruangan`,
    ]
      .filter(Boolean)
      .join(' · '),
  }));

  const roomPhotos = building ? photos?.rooms[building.id] : undefined;
  const roomOptions: PickerOption[] = (building?.ruanganList ?? []).map((candidate) => {
    const inMaintenance = candidate.status.toLowerCase() === 'maintenance';
    return {
      value: candidate.nama,
      label: candidate.nama,
      image: roomPhotos?.[candidate.nama] ?? null,
      description: inMaintenance
        ? 'Sedang dalam perawatan'
        : [candidate.lantai !== null ? `Lantai ${candidate.lantai}` : '', candidate.kapasitas ? `${candidate.kapasitas} orang` : '']
            .filter(Boolean)
            .join(' · '),
      disabled: inMaintenance,
    };
  });

  const hours = `${jamMulai}–${jamSelesai} WIB`;
  const daysAndHours = `${isMultiDay && waktuSelesai ? formatReservationDateRange(waktu, waktuSelesai) : formatReservationDate(waktu)}, ${hours}`;
  const place = building && room ? inspectionLocationLabel({ gedung: building.nama, ruangan: room.nama, lokasi: building.lokasi }) : '-';

  const summaryRows: { label: string; value: React.ReactNode; step: number }[] = [
    { label: 'Kegiatan', value: kegiatan.trim(), step: stepIndex('acara') },
    ...(skFiles.length > 0
      ? [
          {
            label: skFiles.length === 1 ? 'Surat Konfirmasi (SK)' : `Berkas Bukti / SK (${skFiles.length})`,
            value: skFiles.map((f) => f.name).join(', '),
            step: stepIndex('acara'),
          },
        ]
      : []),
    ...(extraSlots.length > 0
      ? [
          {
            label: `Jadwal (${requestedSlots.length})`,
            value: (
              <ol className="max-h-80 space-y-2.5 overflow-y-auto pr-1">
                {requestedSlots.map((slot, index) => {
                  const known = knownSlots[index];
                  const problem = problems[index];
                  return (
                    <li key={index}>
                      <span className="block tabular-nums">
                        {index + 1}. {formatReservationDate(slot.waktu)}, {slot.jamMulai}–{slot.jamSelesai} WIB
                      </span>
                      {known && (
                        <span className="block text-xs font-normal text-slate-500">
                          {inspectionLocationLabel({ gedung: known.building.nama, ruangan: known.room.nama, lokasi: known.building.lokasi })}
                        </span>
                      )}
                      {problem && <span className="block text-xs font-medium text-rose-600">{problem.text}</span>}
                    </li>
                  );
                })}
              </ol>
            ),
            step: stepIndex('tempat'),
          },
        ]
      : [
          {
            label: 'Waktu',
            value: isMultiDay && waktuSelesai
              ? `${daysAndHours} (${dates.length} hari berturut-turut, berlaku setiap hari)`
              : daysAndHours + (duration ? ` (${duration})` : ''),
            step: stepIndex('acara'),
          },
          { label: 'Tempat', value: place, step: stepIndex('tempat') },
        ]),
    {
      label: several ? 'Peralatan untuk setiap jadwal' : 'Peralatan',
      value: selectedLines.length > 0 ? selectedLines.map((line) => formatFacility(line.qty, line.name)).join(', ') : 'Tanpa peralatan tambahan',
      step: stepIndex('tempat'),
    },
  ];

  return (
    <>
      <Dialog open={open} onOpenChange={(nextOpen) => { if (!nextOpen && !submitting) onOpenChange(false); }}>
      <DialogContent
        className={cn(
          'flex max-h-[92vh] w-[95vw] flex-col gap-0 overflow-hidden rounded-md border-none bg-white p-0 shadow-2xl transition-[max-width] duration-300',
          // The venue step is two columns, so it gets nearly the whole screen; the other steps stay narrow.
          stepId === 'tempat' ? 'sm:max-w-[min(96vw,1440px)]' : 'sm:max-w-2xl',
        )}
      >
        <DialogHeader className="shrink-0 gap-2.5 border-b border-slate-100 p-5 sm:p-6">
          <DialogTitle className="text-lg font-bold text-slate-900">Reservasi Ruang Baru</DialogTitle>
          <div className="space-y-2 pt-1">
            <div className="flex items-center justify-between text-[11px] font-bold text-slate-500">
              <span aria-live="polite">
                Langkah {step + 1} dari {RESERVATION_STEPS.length} · {RESERVATION_STEPS[step].label}
              </span>
              <span>{progressPercent(step)}%</span>
            </div>
            <div
              role="progressbar"
              aria-label="Kemajuan pengisian"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={progressPercent(step)}
              className="flex gap-1"
            >
              {RESERVATION_STEPS.map((item, index) => (
                <span
                  key={item.id}
                  className={cn('h-1.5 flex-1 rounded-sm transition-colors', index <= step ? 'bg-indigo-500' : 'bg-slate-200')}
                />
              ))}
            </div>
          </div>
        </DialogHeader>

        <form
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            if (isLast) void submit();
            else next();
          }}
          className="flex min-h-0 flex-1 flex-col"
        >
          <div ref={bodyRef} className="relative min-h-0 flex-1 overflow-y-auto p-5 sm:p-6">
            {catalogError && (
              <div role="alert" className="mb-5 flex items-start gap-2 rounded-md border border-rose-200 bg-rose-50 p-3 text-xs font-medium text-rose-700">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <div className="space-y-2">
                  <p>{catalogError}</p>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => void loadCatalog(wantedDates ? wantedDates.split(',') : [])}
                    className="rounded-sm border-rose-200 text-rose-700 hover:bg-rose-100"
                  >
                    Coba lagi
                  </Button>
                </div>
              </div>
            )}

            <div key={step} className="animate-in space-y-5 duration-200 fade-in-0 slide-in-from-right-2 motion-reduce:animate-none">
              <h3 className="text-base font-bold text-slate-900">{RESERVATION_STEPS[step].title}</h3>

              {/* 1 · Kegiatan & waktu: the easy questions first */}
              {stepId === 'acara' && (
                <>
                  <Field
                    id="reservasi-kegiatan"
                    label="Nama kegiatan"
                    hint="Tampil di jadwal SIMPEL dan dilihat Pekarya & Biro Umum."
                    error={errorFor('kegiatan')}
                    valid={!issueFor('kegiatan')}
                  >
                    <div className="flex items-start gap-2">
                      <Input
                        id="reservasi-kegiatan"
                        name="kegiatan"
                        value={kegiatan}
                        maxLength={MAX_KEGIATAN_LENGTH}
                        placeholder="Contoh: Rapat Koordinasi Loyalis"
                        autoComplete="off"
                        enterKeyHint="next"
                        autoFocus
                        aria-invalid={!!errorFor('kegiatan') || undefined}
                        aria-describedby="reservasi-kegiatan-message"
                        onChange={(event) => setKegiatan(event.target.value)}
                        onBlur={() => touch('kegiatan')}
                        className={cn(INPUT_CLASS, 'flex-1 min-w-0')}
                      />
                      <input
                        ref={skFileInputRef}
                        type="file"
                        multiple
                        accept=".jpg,.jpeg,.png,.webp,.heic,.heif,.pdf,image/*,application/pdf"
                        onChange={handleSkFileChange}
                        className="hidden"
                      />
                      <Button
                        type="button"
                        variant={skFiles.length > 0 ? 'secondary' : 'outline'}
                        onClick={() => skFileInputRef.current?.click()}
                        disabled={uploadingSk || skFiles.length >= MAX_SK_FILES}
                        className={cn(
                          'h-12 shrink-0 rounded-sm px-3 sm:px-4 text-xs sm:text-sm font-bold border transition-all cursor-pointer flex items-center gap-1.5',
                          skFiles.length > 0
                            ? 'border-indigo-200 bg-indigo-50 text-indigo-700 hover:bg-indigo-100'
                            : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50 hover:text-slate-900 shadow-sm'
                        )}
                        title={
                          skFiles.length >= MAX_SK_FILES
                            ? 'Maksimal 5 berkas tercapai'
                            : skFiles.length > 0
                              ? 'Tambah Berkas Lampiran / Bukti Tambahan'
                              : 'Upload Surat Konfirmasi Peminjaman / SK (Gambar atau PDF)'
                        }
                      >
                        {uploadingSk ? (
                          <>
                            <Loader2 className="h-4 w-4 animate-spin text-indigo-600" />
                            <span>Memproses...</span>
                          </>
                        ) : skFiles.length > 0 ? (
                          <>
                            <Plus className="h-4 w-4 text-indigo-600 shrink-0" />
                            <span>Tambah Berkas</span>
                          </>
                        ) : (
                          <>
                            <Upload className="h-4 w-4 text-slate-500 shrink-0" />
                            <span>Upload SK</span>
                          </>
                        )}
                      </Button>
                    </div>

                    {skFiles.length > 0 && (
                      <div className="mt-2.5 space-y-1.5">
                        <div className="flex items-center justify-between px-0.5 text-[11px] font-semibold text-slate-500">
                          <span>Berkas Terlampir ({skFiles.length}/{MAX_SK_FILES}):</span>
                          {skFiles.length >= MAX_SK_FILES && (
                            <span className="text-amber-600 font-normal">Maksimal 5 berkas tercapai</span>
                          )}
                        </div>
                        {skFiles.map((file, idx) => (
                          <div
                            key={`${file.name}-${idx}`}
                            className="flex items-center justify-between gap-2 rounded-md border border-indigo-100 bg-indigo-50/70 p-2.5 text-xs text-indigo-950"
                          >
                            <div className="flex min-w-0 items-center gap-2">
                              <FileText className="h-4 w-4 shrink-0 text-indigo-600" />
                              <span className="truncate font-semibold text-slate-800">{file.name}</span>
                              <span className="shrink-0 text-[11px] text-slate-400">({formatFileSize(file.size)})</span>
                            </div>
                            <div className="flex shrink-0 items-center gap-1">
                              <button
                                type="button"
                                onClick={() => setPreviewSk({ name: file.name, base64: file.base64 })}
                                className="rounded-sm px-2 py-1 text-xs font-semibold text-indigo-700 hover:bg-indigo-100 cursor-pointer"
                              >
                                Lihat
                              </button>
                              <button
                                type="button"
                                disabled={uploadingSk}
                                onClick={() => {
                                  setSkFiles((prev) => prev.filter((_, i) => i !== idx));
                                  setSkError(null);
                                }}
                                className="rounded-sm p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600 cursor-pointer disabled:pointer-events-none disabled:opacity-50"
                                title={`Hapus ${file.name}`}
                              >
                                <X className="h-4 w-4" />
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}

                    {skError && (
                      <p role="alert" className="mt-1 text-[11px] font-medium text-rose-600">
                        {skError}
                      </p>
                    )}
                  </Field>
                  <div className="space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <Label className={FIELD_LABEL}>Durasi Kegiatan</Label>
                      <div className="inline-flex rounded-md bg-slate-100 p-1">
                        <button
                          type="button"
                          onClick={() => {
                            setIsMultiDay(false);
                            setWaktuSelesai('');
                          }}
                          className={cn(
                            'rounded-sm px-3 py-1 text-xs font-bold transition-all cursor-pointer',
                            !isMultiDay ? 'bg-white text-indigo-700 shadow-sm' : 'text-slate-500 hover:text-slate-800',
                          )}
                        >
                          Satu Hari
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setIsMultiDay(true);
                            if (!waktuSelesai && waktu) {
                              setWaktuSelesai(addDays(waktu, 1));
                            }
                          }}
                          className={cn(
                            'rounded-sm px-3 py-1 text-xs font-bold transition-all cursor-pointer',
                            isMultiDay ? 'bg-white text-indigo-700 shadow-sm' : 'text-slate-500 hover:text-slate-800',
                          )}
                        >
                          Beberapa Hari
                        </button>
                      </div>
                    </div>

                    {!isMultiDay ? (
                      <Field
                        id="reservasi-tanggal"
                        label="Tanggal"
                        error={errorFor('waktu')}
                        valid={!issueFor('waktu')}
                      >
                        <Input
                          id="reservasi-tanggal"
                          name="tanggal"
                          type="date"
                          value={waktu}
                          min={today || undefined}
                          max={today ? addDays(today, RESERVATION_HORIZON_DAYS) : undefined}
                          aria-invalid={!!errorFor('waktu') || undefined}
                          aria-describedby="reservasi-tanggal-message"
                          onChange={(event) => setWaktuInput(event.target.value)}
                          onBlur={() => touch('waktu')}
                          className={INPUT_CLASS}
                        />
                      </Field>
                    ) : (
                      <div className="space-y-2">
                        <div className="grid grid-cols-2 gap-3">
                          <Field
                            id="reservasi-tanggal-mulai"
                            label="Tanggal Mulai"
                            error={errorFor('waktu')}
                            valid={!issueFor('waktu')}
                          >
                            <Input
                              id="reservasi-tanggal-mulai"
                              name="tanggal-mulai"
                              type="date"
                              value={waktu}
                              min={today || undefined}
                              max={today ? addDays(today, RESERVATION_HORIZON_DAYS) : undefined}
                              aria-invalid={!!errorFor('waktu') || undefined}
                              aria-describedby="reservasi-tanggal-mulai-message"
                              onChange={(event) => {
                                const newStart = event.target.value;
                                setWaktuInput(newStart);
                                if (waktuSelesai && newStart && waktuSelesai < newStart) {
                                  setWaktuSelesai(newStart);
                                }
                              }}
                              onBlur={() => touch('waktu')}
                              className={INPUT_CLASS}
                            />
                          </Field>
                          <Field
                            id="reservasi-tanggal-selesai"
                            label="Tanggal Selesai"
                            error={errorFor('waktuSelesai')}
                            valid={!issueFor('waktuSelesai')}
                          >
                            <Input
                              id="reservasi-tanggal-selesai"
                              name="tanggal-selesai"
                              type="date"
                              value={waktuSelesai}
                              min={waktu || today || undefined}
                              max={
                                waktu
                                  ? addDays(waktu, MAX_MULTI_DAY_RANGE - 1)
                                  : today
                                    ? addDays(today, RESERVATION_HORIZON_DAYS)
                                    : undefined
                              }
                              aria-invalid={!!errorFor('waktuSelesai') || undefined}
                              aria-describedby="reservasi-tanggal-selesai-message"
                              onChange={(event) => setWaktuSelesai(event.target.value)}
                              onBlur={() => touch('waktuSelesai')}
                              className={INPUT_CLASS}
                            />
                          </Field>
                        </div>
                        {errorFor('waktuSelesai') && (
                          <InlineError id="reservasi-tanggal-selesai-message">{errorFor('waktuSelesai')}</InlineError>
                        )}
                        {dates.length > 1 && (
                          <p className="inline-flex items-center gap-1.5 rounded-sm bg-indigo-50 px-2.5 py-1 text-xs font-semibold text-indigo-700">
                            <CalendarDays className="h-3.5 w-3.5" />
                            {formatReservationDateRange(waktu, waktuSelesai)} berturut-turut
                          </p>
                        )}
                      </div>
                    )}
                  </div>

                  <div className="space-y-2">
                    <div className="grid grid-cols-2 gap-3">
                      <Field id="reservasi-mulai" label="Waktu Mulai" valid={parseClock(jamMulai) !== null && !errorFor('jam')}>
                        <div className="relative">
                          <Timer className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" aria-hidden="true" />
                          <Input
                            id="reservasi-mulai"
                            name="jam-mulai"
                            type="text"
                            inputMode="numeric"
                            maxLength={5}
                            placeholder="JJ:MM"
                            value={jamMulai}
                            aria-invalid={!!errorFor('jam') || undefined}
                            aria-describedby={errorFor('jam') ? 'reservasi-jam-message' : undefined}
                            onChange={(event) => {
                              const masked = maskTimeInput(event.target.value);
                              setJamMulai(masked);
                              if (masked.length === 5 && parseClock(masked) !== null) {
                                focusWaktuSelesai();
                              }
                            }}
                            onKeyDown={(event) => {
                              if (event.key === 'Enter') {
                                event.preventDefault();
                                const completed = completeTime(jamMulai);
                                setJamMulai(completed);
                                if (parseClock(completed) !== null) {
                                  focusWaktuSelesai();
                                }
                              }
                            }}
                            onBlur={() => {
                              setJamMulai(completeTime(jamMulai));
                              touch('jam');
                            }}
                            className={cn(INPUT_CLASS, 'pl-9')}
                          />
                        </div>
                      </Field>
                      <Field id="reservasi-selesai" label="Waktu Selesai" valid={timeValid && !errorFor('jam')}>
                        <div className="relative">
                          <Timer className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" aria-hidden="true" />
                          <Input
                            ref={jamSelesaiInputRef}
                            id="reservasi-selesai"
                            name="jam-selesai"
                            type="text"
                            inputMode="numeric"
                            maxLength={5}
                            placeholder="JJ:MM"
                            value={jamSelesai}
                            aria-invalid={!!errorFor('jam') || undefined}
                            aria-describedby={errorFor('jam') ? 'reservasi-jam-message' : undefined}
                            onFocus={(event) => event.target.select()}
                            onChange={(event) => setJamSelesai(maskTimeInput(event.target.value))}
                            onBlur={() => {
                              setJamSelesai(completeTime(jamSelesai));
                              touch('jam');
                            }}
                            className={cn(INPUT_CLASS, 'pl-9')}
                          />
                        </div>
                      </Field>
                    </div>
                    {errorFor('jam') && <InlineError id="reservasi-jam-message">{errorFor('jam')}</InlineError>}
                  </div>
                </>
              )}

              {/* 2 · Tempat on the left, the optional equipment on the right */}
              {stepId === 'tempat' && (
                <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
                  <div className="space-y-5">
                    {extraSlots.length > 0 && (
                      <div className="flex items-start justify-between gap-3 rounded-md border border-slate-200 bg-slate-50/70 px-3.5 py-2.5">
                        <p className="min-w-0 text-sm font-semibold text-slate-800">
                          Jadwal {dates.length > 1 ? `1–${dates.length}` : 1}
                          <span className="block text-xs font-normal tabular-nums text-slate-500">{daysAndHours}</span>
                        </p>
                        <button
                          type="button"
                          onClick={() => goTo(stepIndex('acara'))}
                          className="shrink-0 text-xs font-semibold text-indigo-600 hover:underline cursor-pointer"
                        >
                          Ubah waktu
                        </button>
                      </div>
                    )}
                    <div className="space-y-2">
                      <GroupLabel id="reservasi-gedung-label" done={!!building}>
                        Gedung
                      </GroupLabel>
                      {!catalog && catalogLoading ? (
                        <p className="flex items-center gap-2 text-xs text-slate-400">
                          <Loader2 className="h-3.5 w-3.5 animate-spin" /> Memuat gedung dari SIMPEL...
                        </p>
                      ) : buildings.length === 0 ? (
                        <p className="text-xs text-slate-500">SIMPEL belum memiliki data gedung.</p>
                      ) : (
                        <OptionPicker
                          name="gedung"
                          labelledBy="reservasi-gedung-label"
                          options={buildingOptions}
                          value={effectiveGedungId}
                          onChange={selectBuilding}
                          placeholder="Pilih gedung"
                          invalid={!!errorFor('gedung')}
                          photosLoading={photosLoading}
                        />
                      )}
                      {errorFor('gedung') && <InlineError>{errorFor('gedung')}</InlineError>}
                    </div>

                    {building && (
                      <div ref={roomsRef} className="scroll-mt-6 space-y-2">
                        <GroupLabel id="reservasi-ruangan-label" done={!!room}>
                          Ruangan
                        </GroupLabel>
                        {building.ruanganList.length === 0 ? (
                          <p className="text-[11px] font-medium leading-relaxed text-amber-700">
                            {building.nama} belum memiliki ruangan di SIMPEL, jadi belum bisa dipesan. Minta Biro Umum
                            menambahkannya lewat menu Gedung &amp; Ruangan di SIMPEL.
                          </p>
                        ) : (
                          <OptionPicker
                            name="ruangan"
                            labelledBy="reservasi-ruangan-label"
                            options={roomOptions}
                            value={effectiveRuangan}
                            onChange={setRuangan}
                            placeholder="Pilih ruangan"
                            invalid={!!errorFor('ruangan')}
                            photosLoading={photosLoading}
                          />
                        )}
                        {errorFor('ruangan') && <InlineError>{errorFor('ruangan')}</InlineError>}
                        {room && room.fasilitasBawaan.length > 0 && (
                          <p className="text-[11px] leading-relaxed text-slate-500">
                            Sudah termasuk: {room.fasilitasBawaan.join(', ')}
                          </p>
                        )}
                      </div>
                    )}

                    {room && !roomInMaintenance && (
                      <div className="space-y-2">
                        <p className={SUBLABEL}>
                          {isMultiDay && dates.length > 1
                            ? `Jadwal ruangan pada rentang ${formatReservationDateRange(waktu, waktuSelesai)}`
                            : 'Jadwal ruangan ini pada tanggal tersebut'}
                        </p>
                        {!scheduleReady ? (
                          <p className="flex items-center gap-2 text-xs text-slate-400">
                            <Loader2 className="h-3.5 w-3.5 animate-spin" /> Memuat jadwal SIMPEL...
                          </p>
                        ) : (
                          <>
                            {roomSchedule.length > 0 && (
                              <ul className="max-h-56 space-y-1.5 overflow-y-auto pr-1">
                                {roomSchedule.map((entry) => {
                                  const clash = timeValid && slotsOverlap(entry.jam, jam) && dates.includes(entry.waktu);
                                  return (
                                    <li
                                      key={entry.id}
                                      className={cn(
                                        'flex items-start justify-between gap-3 rounded-md border p-2.5 text-xs',
                                        clash ? 'border-rose-200 bg-rose-50 text-rose-800' : 'border-slate-200 bg-white text-slate-700',
                                      )}
                                    >
                                      <span>
                                        {isMultiDay && dates.length > 1 && (
                                          <span className="block text-[11px] font-bold text-slate-500">
                                            {formatReservationDate(entry.waktu)}
                                          </span>
                                        )}
                                        <span className="font-bold">{entry.jam} WIB</span> · {entry.kegiatan || 'Kegiatan'}
                                        <span className="block text-[11px] text-slate-500">{entry.pemohon}</span>
                                      </span>
                                      <span className={cn('shrink-0 text-[10px] font-bold uppercase', clash ? 'text-rose-700' : 'text-slate-400')}>
                                        {clash ? 'Bentrok' : SCHEDULE_STATUS_LABELS[entry.status] || entry.status}
                                      </span>
                                    </li>
                                  );
                                })}
                              </ul>
                            )}
                            {conflictCount > 0 ? (
                              <InlineError>
                                {isMultiDay && conflictsByDate.length > 0
                                  ? `Jadwal bentrok pada ${conflictsByDate.map((c) => `${c.date} (${c.conflicts.map((b) => b.jam).join(', ')})`).join('; ')}. Ganti jam atau pilih ruangan lain.`
                                  : 'Jam yang dipilih bentrok dengan jadwal di atas. Ganti jam atau pilih ruangan lain.'}
                              </InlineError>
                            ) : (
                              <p className="flex items-center gap-2 rounded-md border border-emerald-200 bg-emerald-50 p-2.5 text-xs font-semibold text-emerald-700">
                                <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                                {roomSchedule.length === 0
                                  ? 'Belum ada jadwal lain di ruangan ini.'
                                  : `Tidak bentrok dengan jadwal di atas${isMultiDay && dates.length > 1 ? ` pada seluruh ${dates.length} hari.` : '.'}`}
                              </p>
                            )}
                            {classesUnchecked && <ClassScheduleNotice />}
                          </>
                        )}
                      </div>
                    )}
                    {errorFor('ketersediaan') && <InlineError>{errorFor('ketersediaan')}</InlineError>}

                    {((room && !roomInMaintenance) || extraSlots.length > 0) && (
                      <section className="space-y-3 border-t border-slate-100 pt-5">
                        <h4 className={FIELD_LABEL}>
                          Tempat atau tanggal lain <span className="text-xs font-medium text-slate-400">(opsional)</span>
                        </h4>
                        <ExtraSlots
                          slots={extraSlots}
                          onChange={setExtraSlots}
                          buildings={buildings}
                          today={today}
                          previous={firstSlot}
                          firstNumber={dates.length + 1}
                          notes={extraNotes.map((note, index) => (attempted.tempat || isFilledIn(extraSlots[index]) ? note : null))}
                          full={requestedSlots.length >= MAX_RESERVATION_SLOTS}
                        />
                        {requestedSlots.length > MAX_RESERVATION_SLOTS && (
                          <InlineError>Maksimal {MAX_RESERVATION_SLOTS} jadwal dalam satu reservasi.</InlineError>
                        )}
                      </section>
                    )}
                  </div>

                  <aside
                    aria-label="Peralatan tambahan"
                    className="space-y-3 rounded-md border border-slate-200 bg-slate-50/60 p-4 lg:sticky lg:top-6 lg:max-h-[calc(92vh-15rem)] lg:overflow-y-auto"
                  >
                    <div className="flex items-center justify-between gap-3">
                      <h4 className={cn(FIELD_LABEL, 'flex items-center gap-2')}>
                        <Package className="h-4 w-4 text-slate-400" aria-hidden="true" />
                        Peralatan tambahan
                        <span className="text-xs font-medium text-slate-400">(opsional)</span>
                      </h4>
                      {selectedLines.length > 0 && (
                        <span className="rounded-sm bg-indigo-50 px-2 py-0.5 text-[11px] font-bold text-indigo-700">
                          {selectedLines.length} dipilih
                        </span>
                      )}
                    </div>

                    {several && room && !roomInMaintenance && (
                      <p className="text-xs text-slate-500">Disiapkan untuk setiap jadwal.</p>
                    )}

                    {!room || roomInMaintenance ? (
                      <p className="text-xs text-slate-400">Pilih ruangan terlebih dahulu.</p>
                    ) : equipmentOptions.length === 0 ? (
                      <p className="text-xs text-slate-400">SIMPEL belum mencatat peralatan untuk gedung ini.</p>
                    ) : (
                      (['building', 'global'] as const).map((group) => {
                        const options = equipmentOptions.filter((option) => option.group === group);
                        if (options.length === 0) return null;
                        return (
                          <div key={group} className="space-y-1.5">
                            <p className={SUBLABEL}>
                              {group === 'building' ? `Inventaris ${building?.singkatan || building?.nama}` : 'Logistik umum kampus'}
                            </p>
                            <ul className="divide-y divide-slate-100 rounded-md border border-slate-200 bg-white">
                              {options.map((option) => {
                                const state = optionState(option);
                                return (
                                  <EquipmentRow
                                    key={`${group}-${option.name}`}
                                    name={option.name}
                                    note={state.note}
                                    max={state.max}
                                    unavailable={state.disabled}
                                    value={quantities[option.name] ?? 0}
                                    onChange={(value) => setQuantities((current) => ({ ...current, [option.name]: value }))}
                                  />
                                );
                              })}
                            </ul>
                          </div>
                        );
                      })
                    )}
                    {shortageText && <InlineError>{shortageText}</InlineError>}
                  </aside>
                </div>
              )}

              {/* 3 · Konfirmasi: the phone number comes last */}
              {stepId === 'konfirmasi' && (
                <>
                  {submitError && (
                    <div role="alert" className="flex items-start gap-2 rounded-md border border-rose-200 bg-rose-50 p-3 text-xs font-medium text-rose-700">
                      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                      <div className="space-y-2">
                        <p>{submitError}</p>
                        {submitConflict && (
                          <div className="flex flex-wrap gap-2">
                            {/* The hours of the extra slots are on the place step. */}
                            {extraSlots.length === 0 && (
                              <Button type="button" variant="outline" size="sm" onClick={() => goTo(stepIndex('acara'))} className="rounded-sm border-rose-200 text-rose-700 hover:bg-rose-100">
                                Ubah jam
                              </Button>
                            )}
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={() => {
                                goTo(stepIndex('tempat'));
                                focusFirstProblem();
                              }}
                              className="rounded-sm border-rose-200 text-rose-700 hover:bg-rose-100"
                            >
                              {extraSlots.length === 0 ? 'Ubah ruangan atau peralatan' : 'Ubah jadwal atau peralatan'}
                            </Button>
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  {classesUnchecked && <ClassScheduleNotice />}

                  <dl className="divide-y divide-slate-100 rounded-md border border-slate-200">
                    {summaryRows.map((row) => (
                      <div key={row.label} className="flex items-start justify-between gap-3 px-3.5 py-2.5">
                        <div className="min-w-0">
                          <dt className="text-[11px] font-bold uppercase text-slate-500">{row.label}</dt>
                          <dd className="text-sm font-semibold leading-snug text-slate-800 break-words">{row.value}</dd>
                        </div>
                        <button
                          type="button"
                          onClick={() => goTo(row.step)}
                          aria-label={`Ubah ${row.label}`}
                          className="shrink-0 text-xs font-semibold text-indigo-600 hover:underline cursor-pointer"
                        >
                          Ubah
                        </button>
                      </div>
                    ))}
                  </dl>

                  {several && (
                    <div className="flex items-start gap-2.5 rounded-md border border-indigo-100 bg-indigo-50/70 p-3.5 text-xs text-indigo-800">
                      <CalendarCheck className="mt-0.5 h-4 w-4 shrink-0 text-indigo-600" />
                      <div className="space-y-1">
                        <p className="font-semibold">
                          {extraSlots.length > 0 ? `${requestedSlots.length} Jadwal Dalam Satu Reservasi` : `Reservasi Multi-Hari (${dates.length} Hari Kegiatan)`}
                        </p>
                        <p className="text-slate-600 leading-relaxed">
                          {extraSlots.length > 0
                            ? 'Setiap jadwal menjadi satu peminjaman di SIMPEL UNIPDU, jadi bisa dibatalkan satu per satu.'
                            : `Sistem akan otomatis membuat ${dates.length} peminjaman terjadwal di SIMPEL UNIPDU untuk masing-masing hari (${dates.map((d) => formatReservationDate(d)).join(', ')}).`}
                        </p>
                      </div>
                    </div>
                  )}

                  {editPemohon || issueFor('pemohon') ? (
                    <Field
                      id="reservasi-pemohon"
                      label="Atas nama (pemohon / unit)"
                      hint="Nama yang tampil di SIMPEL."
                      error={errorFor('pemohon')}
                      valid={!issueFor('pemohon')}
                    >
                      <Input
                        id="reservasi-pemohon"
                        name="pemohon"
                        value={pemohon}
                        maxLength={MAX_PEMOHON_LENGTH}
                        autoComplete="organization"
                        enterKeyHint="next"
                        aria-invalid={!!errorFor('pemohon') || undefined}
                        aria-describedby="reservasi-pemohon-message"
                        onChange={(event) => setPemohon(event.target.value)}
                        onBlur={() => touch('pemohon')}
                        className={INPUT_CLASS}
                      />
                    </Field>
                  ) : (
                    <div className="flex items-center justify-between gap-3 rounded-md border border-slate-200 bg-slate-50/70 px-3.5 py-2.5">
                      <div className="min-w-0">
                        <p className="text-[11px] font-bold uppercase text-slate-500">Atas nama</p>
                        <p className="truncate text-sm font-semibold text-slate-800">{pemohon}</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setEditPemohon(true)}
                        className="shrink-0 text-xs font-semibold text-indigo-600 hover:underline cursor-pointer"
                      >
                        Ubah
                      </button>
                    </div>
                  )}

                  {/* A number filled in for the user is shown, not asked for; the input only
                      appears if there is none, or they want to change it. */}
                  {prefill !== null && kontak === prefill && !editKontak && !issueFor('kontak') ? (
                    <div className="flex items-center justify-between gap-3 rounded-md border border-slate-200 bg-slate-50/70 px-3.5 py-2.5">
                      <div className="min-w-0">
                        <p className="text-[11px] font-bold uppercase text-slate-500">Nomor WhatsApp</p>
                        <p className="text-sm font-semibold text-slate-800">{kontak}</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setEditKontak(true)}
                        className="shrink-0 text-xs font-semibold text-indigo-600 hover:underline cursor-pointer"
                      >
                        Ubah
                      </button>
                    </div>
                  ) : (
                    <Field
                      id="reservasi-kontak"
                      label="Nomor WhatsApp"
                      hint="Dipakai Pekarya untuk koordinasi serah terima. Cukup sekali: nomor ini disimpan di akun Anda untuk reservasi berikutnya."
                      error={errorFor('kontak')}
                      valid={!issueFor('kontak')}
                    >
                      <Input
                        id="reservasi-kontak"
                        name="tel"
                        type="tel"
                        inputMode="tel"
                        autoComplete="tel"
                        enterKeyHint="done"
                        placeholder="0812-3456-7890"
                        value={kontak}
                        autoFocus={!kontak || editKontak}
                        aria-invalid={!!errorFor('kontak') || undefined}
                        aria-describedby="reservasi-kontak-message"
                        onChange={(event) => setKontak(formatPhoneInput(event.target.value))}
                        onBlur={() => touch('kontak')}
                        className={INPUT_CLASS}
                      />
                    </Field>
                  )}
                </>
              )}
            </div>
          </div>

          <div className="shrink-0 border-t border-slate-100 bg-white px-5 py-4 sm:px-6">
            <div className="flex items-center justify-between gap-3">
              {step > 0 ? (
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => goTo(step - 1)}
                  disabled={submitting}
                  className="h-12 rounded-sm px-4 text-base font-bold text-slate-600"
                >
                  <ArrowLeft /> Kembali
                </Button>
              ) : restored ? (
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => {
                    submitted.current = true;
                    writeDraft(uid, null);
                    onRestart();
                  }}
                  disabled={submitting}
                  className="h-12 rounded-sm px-4 text-base font-bold text-slate-500"
                >
                  Mulai dari awal
                </Button>
              ) : (
                <span />
              )}
              <Button
                type="submit"
                disabled={submitting}
                className="h-12 rounded-sm bg-indigo-600 px-6 text-base font-bold text-white hover:bg-indigo-700"
              >
                {submitting && <Loader2 className="animate-spin" />}
                {isLast ? 'Buat Reservasi' : 'Lanjut'}
                {!isLast && <ArrowRight />}
              </Button>
            </div>
          </div>
        </form>
      </DialogContent>
    </Dialog>

    {/* Lightbox / Preview SK Dialog */}
    <Dialog open={previewSk !== null} onOpenChange={(open) => { if (!open) setPreviewSk(null); }}>
      <DialogContent className="max-w-3xl w-[95vw] p-4 sm:p-6 rounded-md border-none shadow-2xl bg-white">
        {previewSk && (
          <div className="space-y-3">
            <DialogHeader>
              <div className="flex items-center justify-between gap-2 pr-6">
                <div>
                  <DialogTitle className="text-base font-bold text-slate-900 truncate">
                    {previewSk.name}
                  </DialogTitle>
                  <p className="text-xs text-slate-500">
                    Surat Konfirmasi Peminjaman Tempat / SK
                  </p>
                </div>
              </div>
            </DialogHeader>
            <div className="overflow-hidden rounded-md border border-slate-200 bg-slate-50 flex items-center justify-center min-h-[300px]">
              {previewSk.base64.startsWith('data:application/pdf') || /\.pdf$/i.test(previewSk.name) ? (
                <iframe
                  src={previewSk.base64}
                  title={previewSk.name}
                  className="h-[65vh] w-full rounded-sm border-none"
                />
              ) : (
                /* eslint-disable-next-line @next/next/no-img-element */
                <img
                  src={previewSk.base64}
                  alt={previewSk.name}
                  className="max-h-[65vh] w-full object-contain"
                />
              )}
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  </>
  );
}
