/**
 * Size limits that keep Firebase Storage inside the free 5 GB. Firebase-free and
 * browser-safe, so pages and the server apply the same numbers.
 * See docs/features/storage-costs.md.
 */
export const PHOTO_MAX_BYTES = 250 * 1024;
export const DOCUMENT_IMAGE_MAX_BYTES = 1024 * 1024;
export const PDF_MAX_BYTES = 2 * 1024 * 1024;

export const STORAGE_FREE_BYTES = 5_000_000_000;
export const STORAGE_WARN_BYTES = 4_000_000_000;

/** Evidence photos of a person, place or object; no small text to read. */
const PHOTO_FOLDERS = new Set(['satpam_shifts', 'activity_proofs', 'facility_reports', 'facility_report_proofs']);
/** Written by the server itself or read back as data: never resized or capped. */
const EXEMPT_FOLDERS = new Set(['payslips', 'attendance-imports']);
/** Never moved to the archive: the exempt folders, plus KTP scans that stay in daily use. */
const UNARCHIVED_FOLDERS = new Set([...EXEMPT_FOLDERS, 'employee_documents']);

const folderOf = (storagePath: string) => storagePath.split('/')[0];

export function isSizeExempt(storagePath: string): boolean {
  return EXEMPT_FOLDERS.has(folderOf(storagePath));
}

export function isArchivable(storagePath: string): boolean {
  return !UNARCHIVED_FOLDERS.has(folderOf(storagePath));
}

export interface ImageLimit {
  maxBytes: number;
  /** Longest side tried first when the image has to be shrunk. */
  maxDimension: number;
}

export function imageLimitFor(storagePath: string): ImageLimit {
  return PHOTO_FOLDERS.has(folderOf(storagePath))
    ? { maxBytes: PHOTO_MAX_BYTES, maxDimension: 1280 }
    : { maxBytes: DOCUMENT_IMAGE_MAX_BYTES, maxDimension: 2400 };
}
