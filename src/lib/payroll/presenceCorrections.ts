import type { LeaveTypeChangeHistory } from './loyalisLeaveTypes';
import type { GantiLiburAttachment } from './gantiLiburAttachments';

export type PresenceCorrectionType =
  | 'tap_in'
  | 'tap_out'
  | 'both'
  | 'izin_resmi'
  | 'dinas_luar'
  | 'cuti_tahunan'
  | 'ganti_libur';

export type PresenceCorrectionStatus = 'pending' | 'approved' | 'rejected';

export interface PresenceCorrectionRequest extends LeaveTypeChangeHistory {
  id: string;
  period?: string;
  date: string;
  type: PresenceCorrectionType;
  checkInTime?: string | null;
  checkOutTime?: string | null;
  reason?: string;
  proofUrl?: string;
  revision?: number;
  attachments?: GantiLiburAttachment[];
  status: PresenceCorrectionStatus;
  employeeId: string;
  employeeName?: string;
  rejectionReason?: string | null;
  resolvedBy?: string;
  /** Set when the employee withdrew a pending request; it is stored as `rejected`. */
  cancelledByEmployee?: boolean;
  cancelledAt?: unknown;
  hiddenFromEmployee?: boolean;
  hiddenAt?: unknown;
  hiddenByUid?: string;
  hiddenByRole?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface LoyalisRawLog {
  [key: string]: string | number | boolean | null | undefined;
  Tanggal?: string;
}

const DATE_ONLY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isPresenceCorrectionType(value: unknown): value is PresenceCorrectionType {
  return (
    value === 'tap_in' ||
    value === 'tap_out' ||
    value === 'both' ||
    value === 'izin_resmi' ||
    value === 'dinas_luar' ||
    value === 'cuti_tahunan' ||
    value === 'ganti_libur'
  );
}

/**
 * Full-day presence corrections submitted as attendance corrections rather than leave requests.
 */
export function isFullDayCorrectionType(
  value: unknown,
): value is 'izin_resmi' | 'dinas_luar' {
  return value === 'izin_resmi' || value === 'dinas_luar';
}

/**
 * All submission types that credit a standard full 07:30-14:00 workday.
 */
export function isFullDayRequestType(value: unknown): boolean {
  return (
    isFullDayCorrectionType(value) ||
    value === 'cuti_tahunan' ||
    value === 'ganti_libur'
  );
}

export function asPresenceCorrectionRequest(
  id: string,
  data: Record<string, unknown>,
): PresenceCorrectionRequest {
  return { id, ...data } as PresenceCorrectionRequest;
}

export const EMPLOYEE_CANCEL_REASON = 'Dibatalkan oleh pegawai.';

/**
 * What "Hapus" means for the employee. A request still waiting for a decision
 * is withdrawn, because hiding it would leave it pending for the admin who
 * could still approve it. A decided request is only hidden from the employee's
 * own history.
 */
export function employeeRemovalAction(status: unknown): 'cancel' | 'hide' {
  return status === 'pending' ? 'cancel' : 'hide';
}

/**
 * Employee history uses an additive soft-delete marker. Missing and false
 * values stay visible so existing correction documents remain unchanged.
 */
export function isPresenceCorrectionVisibleToEmployee(request: {
  hiddenFromEmployee?: boolean;
}): boolean {
  return request.hiddenFromEmployee !== true;
}

export function parseDateOnly(value: unknown): Date | null {
  if (typeof value !== 'string') return null;

  const match = DATE_ONLY_PATTERN.exec(value);
  if (!match) return null;

  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  if (
    date.getFullYear() !== Number(match[1]) ||
    date.getMonth() !== Number(match[2]) - 1 ||
    date.getDate() !== Number(match[3])
  ) {
    return null;
  }

  return date;
}

export function formatPresenceDate(
  value: unknown,
  options: Intl.DateTimeFormatOptions,
): string {
  const date = parseDateOnly(value);
  return date ? date.toLocaleDateString('id-ID', options) : '-';
}

export function formatCreatedAt(value: unknown): string {
  if (value instanceof Date && Number.isFinite(value.getTime())) {
    return value.toLocaleString('id-ID');
  }

  if (typeof value === 'string' || typeof value === 'number') {
    const date = new Date(value);
    return Number.isFinite(date.getTime()) ? date.toLocaleString('id-ID') : '-';
  }

  if (typeof value === 'object' && value !== null) {
    const timestamp = value as {
      toDate?: () => Date;
      seconds?: number;
      nanoseconds?: number;
    };

    if (typeof timestamp.toDate === 'function') {
      const date = timestamp.toDate();
      return date instanceof Date && Number.isFinite(date.getTime())
        ? date.toLocaleString('id-ID')
        : '-';
    }

    if (typeof timestamp.seconds === 'number' && Number.isFinite(timestamp.seconds)) {
      const milliseconds = timestamp.seconds * 1000 + (timestamp.nanoseconds || 0) / 1_000_000;
      const date = new Date(milliseconds);
      return Number.isFinite(date.getTime()) ? date.toLocaleString('id-ID') : '-';
    }
  }

  return '-';
}

export function timestampToMillis(value: unknown): number {
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value.getTime() : 0;
  }

  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (typeof value === 'string') {
    const milliseconds = Date.parse(value);
    return Number.isFinite(milliseconds) ? milliseconds : 0;
  }

  if (typeof value === 'object' && value !== null) {
    const timestamp = value as { toMillis?: () => number; seconds?: number; nanoseconds?: number };
    if (typeof timestamp.toMillis === 'function') {
      const milliseconds = timestamp.toMillis();
      return Number.isFinite(milliseconds) ? milliseconds : 0;
    }
    if (typeof timestamp.seconds === 'number' && Number.isFinite(timestamp.seconds)) {
      return timestamp.seconds * 1000 + (timestamp.nanoseconds || 0) / 1_000_000;
    }
  }

  return 0;
}

/** Both Firestore SDKs expose seconds/nanoseconds, but round toMillis differently. */
export function timestampVersion(value: unknown): string {
  if (value && typeof value === 'object') {
    const timestamp = value as { seconds?: number; nanoseconds?: number };
    if (typeof timestamp.seconds === 'number' && typeof timestamp.nanoseconds === 'number') {
      return `s${timestamp.seconds}n${timestamp.nanoseconds}`;
    }
  }
  return `ms${timestampToMillis(value)}`;
}

export function parseDateKey(value: unknown): number {
  if (typeof value !== 'string') return Number.POSITIVE_INFINITY;
  const [day, month, year] = value.split('-').map(Number);
  if (![day, month, year].every(Number.isFinite)) return Number.POSITIVE_INFINITY;
  return new Date(year, month - 1, day).getTime();
}

export function parseDateToDDMMYYYY(value: unknown): string {
  if (typeof value !== 'string') return '';
  const match = DATE_ONLY_PATTERN.exec(value);
  return match ? `${match[3]}-${match[2]}-${match[1]}` : '';
}

export function correctionTypeLabel(type: PresenceCorrectionType): string {
  switch (type) {
    case 'izin_resmi':
      return 'Izin Resmi (Hari Penuh)';
    case 'dinas_luar':
      return 'Surat Tugas / Dinas Luar';
    case 'cuti_tahunan':
      return 'Cuti Tahunan';
    case 'ganti_libur':
      return 'Ganti Libur';
    case 'both':
      return 'Masuk & Pulang';
    case 'tap_in':
      return 'Masuk Saja';
    case 'tap_out':
      return 'Pulang Saja';
  }
}

export function correctionTimeLabel(request: PresenceCorrectionRequest): string {
  if (isFullDayRequestType(request.type)) {
    return '07:30 — 14:00 (Hari Penuh)';
  }
  if (request.type === 'tap_out') return request.checkOutTime || '--:--';
  if (request.type === 'tap_in') return request.checkInTime || '--:--';
  return `${request.checkInTime || '--:--'} — ${request.checkOutTime || '--:--'}`;
}

export type ProofPreviewKind = 'image' | 'pdf' | 'text' | 'other';

export interface ProofUrlMetadata {
  kind: ProofPreviewKind;
  fileName: string;
  extension: string;
}

const IMAGE_PROOF_EXTENSIONS = new Set([
  'jpg',
  'jpeg',
  'jpe',
  'jfif',
  'png',
  'gif',
  'webp',
  'bmp',
  'avif',
  'svg',
]);
const TEXT_PROOF_EXTENSIONS = new Set(['txt', 'csv', 'log', 'md']);

/**
 * Classifies a proof URL (including encoded Firebase Storage paths) into an
 * inline-preview category along with a readable filename and extension.
 */
export function proofUrlMetadata(value: string): ProofUrlMetadata {
  const trimmed = value.trim();
  const normalized = trimmed.toLowerCase();

  let decodedPath = normalized;
  let originalDecodedPath = trimmed;
  try {
    const parsed = new URL(trimmed);
    decodedPath = decodeURIComponent(parsed.pathname).toLowerCase();
    originalDecodedPath = decodeURIComponent(parsed.pathname);
  } catch {
    const pathOnly = trimmed.split(/[?#]/)[0];
    try {
      decodedPath = decodeURIComponent(pathOnly).toLowerCase();
      originalDecodedPath = decodeURIComponent(pathOnly);
    } catch {
      decodedPath = pathOnly.toLowerCase();
      originalDecodedPath = pathOnly;
    }
  }

  const rawSegment = (originalDecodedPath.split('/').filter(Boolean).pop() || '').trim();
  const fileName = rawSegment.replace(/^\d{10,15}_/, '') || rawSegment;
  const dotIndex = fileName.lastIndexOf('.');
  const extension = dotIndex > 0 ? fileName.slice(dotIndex + 1).toLowerCase() : '';

  if (
    IMAGE_PROOF_EXTENSIONS.has(extension) ||
    normalized.startsWith('data:image/') ||
    normalized.includes('image%2f') ||
    normalized.includes('image/')
  ) {
    return { kind: 'image', fileName, extension };
  }
  if (
    extension === 'pdf' ||
    normalized.startsWith('data:application/pdf') ||
    decodedPath.endsWith('.pdf') ||
    normalized.includes('application%2fpdf') ||
    normalized.includes('application/pdf')
  ) {
    return { kind: 'pdf', fileName, extension: extension || 'pdf' };
  }
  if (TEXT_PROOF_EXTENSIONS.has(extension)) {
    return { kind: 'text', fileName, extension };
  }
  return { kind: 'other', fileName, extension };
}

/**
 * Returns whether a proof URL appears to reference a browser-renderable image.
 */
export function isImageProofUrl(value: string): boolean {
  return proofUrlMetadata(value).kind === 'image';
}
