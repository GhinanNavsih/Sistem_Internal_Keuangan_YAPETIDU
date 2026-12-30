import { parseImageExif } from '@/lib/exif';
import { PDF_MAX_BYTES } from '@/lib/storagePolicy';
import type { PhotoAuditMetadata } from '@/lib/payroll/domain';

// The largest photo a picker takes. Images are compressed down to
// MAX_PROOF_IMAGE_COMPRESSED_BYTES before upload (see compressProofImage below),
// and the server applies the stored size limits of src/lib/storagePolicy.ts.
export const MAX_PROOF_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_PROOF_IMAGE_COMPRESSED_BYTES = 1 * 1024 * 1024;
export const PROOF_IMAGE_MAX_DIMENSION = 1280;
export const PROOF_IMAGE_JPEG_QUALITY = 0.75;

export type { PhotoAuditMetadata, PhotoEvidence } from '@/lib/payroll/domain';

export interface PreparedProofImage {
  file: File;
  auditMetadata: PhotoAuditMetadata;
}

function nullableString(value: unknown, maxLength: number): string | null {
  return typeof value === 'string' && value.trim() && value.trim().length <= maxLength
    ? value.trim()
    : null;
}

export function normalizePhotoAuditMetadata(input: Partial<PhotoAuditMetadata> | undefined): PhotoAuditMetadata {
  const latitude = typeof input?.latitude === 'number' && Number.isFinite(input.latitude)
    ? input.latitude
    : null;
  const longitude = typeof input?.longitude === 'number' && Number.isFinite(input.longitude)
    ? input.longitude
    : null;

  return {
    capturedAt: nullableString(input?.capturedAt, 64),
    latitude: latitude !== null && latitude >= -90 && latitude <= 90 ? latitude : null,
    longitude: longitude !== null && longitude >= -180 && longitude <= 180 ? longitude : null,
    deviceName: nullableString(input?.deviceName, 200),
    hasExif: Boolean(input?.hasExif),
    locationName: nullableString(input?.locationName, 200),
    locationAddress: nullableString(input?.locationAddress, 500),
    locationPlaceId: nullableString(input?.locationPlaceId, 200),
  };
}

export async function extractPhotoAuditMetadata(file: File): Promise<PhotoAuditMetadata> {
  const exif = await parseImageExif(file);
  const deviceName = [exif.make, exif.model].filter(Boolean).join(' ').trim() || null;
  return normalizePhotoAuditMetadata({
    capturedAt: exif.isoDateString || null,
    latitude: exif.latitude ?? null,
    longitude: exif.longitude ?? null,
    deviceName,
    hasExif: exif.hasExif,
  });
}

function compressedFileName(fileName: string): string {
  const base = fileName.replace(/\.[^/.]+$/, '').replace(/[^A-Za-z0-9_-]/g, '_') || 'bukti';
  return `${base}.jpg`;
}

function isPdfFile(file: Pick<File, 'name' | 'type'>): boolean {
  return file.type === 'application/pdf' ||
    (!file.type && /\.pdf$/i.test(file.name));
}

async function loadImage(file: File): Promise<{ source: CanvasImageSource; width: number; height: number; dispose: () => void }> {
  if ('createImageBitmap' in window) {
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        dispose: () => bitmap.close(),
      };
    } catch {
      // Fall back to <img>; it supports a few formats that createImageBitmap does not.
    }
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new Image();
      element.onload = () => resolve(element);
      element.onerror = () => reject(new Error('Format gambar tidak dapat diproses. Gunakan JPG, PNG, atau WebP.'));
      element.src = objectUrl;
    });
    return {
      source: image,
      width: image.naturalWidth,
      height: image.naturalHeight,
      dispose: () => URL.revokeObjectURL(objectUrl),
    };
  } catch (error) {
    URL.revokeObjectURL(objectUrl);
    throw error;
  }
}

async function canvasToJpeg(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
  if (!blob) throw new Error('Gagal mengompresi gambar bukti.');
  return blob;
}

function scaleCanvas(canvas: HTMLCanvasElement, scale: number): HTMLCanvasElement {
  const scaled = document.createElement('canvas');
  scaled.width = Math.max(1, Math.round(canvas.width * scale));
  scaled.height = Math.max(1, Math.round(canvas.height * scale));
  const context = scaled.getContext('2d');
  if (!context) throw new Error('Perangkat tidak mendukung kompresi gambar.');
  context.drawImage(canvas, 0, 0, scaled.width, scaled.height);
  return scaled;
}

async function drawScaledCanvas(file: File): Promise<HTMLCanvasElement> {
  const image = await loadImage(file);
  try {
    if (!image.width || !image.height) throw new Error('Ukuran gambar tidak valid.');
    const scale = Math.min(1, PROOF_IMAGE_MAX_DIMENSION / Math.max(image.width, image.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Perangkat tidak mendukung kompresi gambar.');
    context.drawImage(image.source, 0, 0, canvas.width, canvas.height);
    return canvas;
  } finally {
    image.dispose();
  }
}

export async function compressProofImage(file: File): Promise<File> {
  if (isPdfFile(file)) {
    if (file.size > PDF_MAX_BYTES) {
      throw new Error('Bukti PDF lebih dari 2 MB. Pilih berkas yang lebih kecil atau gunakan foto.');
    }
    return file;
  }
  if (!file.type.startsWith('image/')) {
    throw new Error('Bukti harus berupa gambar atau PDF.');
  }
  return compressProofImageToLimit(file, MAX_PROOF_IMAGE_COMPRESSED_BYTES);
}

/**
 * Progressively degrades quality and then dimensions until the result fits
 * under maxBytes, instead of failing after one attempt at the default
 * quality. Backs compressProofImage's default cap and any caller needing a
 * different one — e.g. facility report photos, capped the same way.
 */
export async function compressProofImageToLimit(file: File, maxBytes: number): Promise<File> {
  if (!file.type.startsWith('image/')) {
    throw new Error('Bukti harus berupa gambar.');
  }
  // Preserve images that already meet the facility-report cap. Larger images
  // are converted to JPEG below before quality and dimensions are reduced.
  if (file.size <= maxBytes) return file;

  let canvas = await drawScaledCanvas(file);

  let quality = PROOF_IMAGE_JPEG_QUALITY;
  let blob = await canvasToJpeg(canvas, quality);
  while (blob.size > maxBytes && quality > 0.35) {
    quality -= 0.15;
    blob = await canvasToJpeg(canvas, quality);
  }
  while (blob.size > maxBytes && Math.max(canvas.width, canvas.height) > 480) {
    canvas = scaleCanvas(canvas, 0.75);
    blob = await canvasToJpeg(canvas, 0.6);
  }
  if (blob.size > maxBytes) {
    const limitMb = Math.round((maxBytes / (1024 * 1024)) * 10) / 10;
    throw new Error(`Foto masih lebih dari ${limitMb} MB setelah dikompresi maksimal. Pilih foto lain yang lebih kecil.`);
  }
  return new File([blob], compressedFileName(file.name), { type: 'image/jpeg', lastModified: Date.now() });
}

// Compression that aims at the limit instead of far below it: full resolution
// (capped for canvas limits) and the highest JPEG quality that still fits.
const NEAR_LIMIT_MAX_DIMENSION = 4096;
const NEAR_LIMIT_MIN_DIMENSION = 1280;
const NEAR_LIMIT_MAX_QUALITY = 0.92;
const NEAR_LIMIT_MIN_QUALITY = 0.5;

async function drawOpaqueCanvas(file: File): Promise<HTMLCanvasElement> {
  const image = await loadImage(file);
  try {
    if (!image.width || !image.height) throw new Error('Ukuran gambar tidak valid.');
    const scale = Math.min(1, NEAR_LIMIT_MAX_DIMENSION / Math.max(image.width, image.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Perangkat tidak mendukung kompresi gambar.');
    // JPEG has no transparency: a transparent PNG would turn black without this.
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image.source, 0, 0, canvas.width, canvas.height);
    return canvas;
  } finally {
    image.dispose();
  }
}

/** The best-looking JPEG of this canvas that is at most maxBytes, or null when even the lowest quality is too big. */
async function jpegNearLimit(canvas: HTMLCanvasElement, maxBytes: number): Promise<Blob | null> {
  const best = await canvasToJpeg(canvas, NEAR_LIMIT_MAX_QUALITY);
  if (best.size <= maxBytes) return best;
  let fitting = await canvasToJpeg(canvas, NEAR_LIMIT_MIN_QUALITY);
  if (fitting.size > maxBytes) return null;
  let low = NEAR_LIMIT_MIN_QUALITY;
  let high = NEAR_LIMIT_MAX_QUALITY;
  for (let step = 0; step < 6; step++) {
    const quality = (low + high) / 2;
    const blob = await canvasToJpeg(canvas, quality);
    if (blob.size <= maxBytes) { fitting = blob; low = quality; } else { high = quality; }
  }
  return fitting;
}

/**
 * Shrinks a photo to at most maxBytes without squeezing it further than needed:
 * the result is as close to the limit as the quality search gets. Photos already
 * under the limit are returned untouched. Only if the lowest acceptable quality
 * is still too big does it reduce the dimensions, step by step.
 */
export async function compressImageNearLimit(file: File, maxBytes: number): Promise<File> {
  if (file.size <= maxBytes) return file;
  let canvas = await drawOpaqueCanvas(file);
  for (;;) {
    const blob = await jpegNearLimit(canvas, maxBytes);
    if (blob) return new File([blob], compressedFileName(file.name), { type: 'image/jpeg', lastModified: Date.now() });
    if (Math.max(canvas.width, canvas.height) <= NEAR_LIMIT_MIN_DIMENSION) break;
    canvas = scaleCanvas(canvas, 0.85);
  }
  const limitMb = Math.round((maxBytes / (1024 * 1024)) * 10) / 10;
  throw new Error(`Foto masih lebih dari ${limitMb} MB setelah dikompresi. Pilih foto lain yang lebih kecil.`);
}

/**
 * Any accepted proof (photo or PDF) as a file of at most maxBytes. Photos are
 * compressed with compressImageNearLimit; a PDF cannot be compressed in the
 * browser, so a PDF over the limit is refused.
 */
export async function fitUploadToLimit(file: File, maxBytes: number): Promise<File> {
  if (file.size <= maxBytes) return file;
  const limitMb = Math.round((maxBytes / (1024 * 1024)) * 10) / 10;
  if (isPdfFile(file)) throw new Error(`PDF lebih dari ${limitMb} MB tidak dapat dikompresi. Pilih PDF yang lebih kecil atau gunakan foto.`);
  return compressImageNearLimit(file, maxBytes);
}

async function resolveNearestPlace(metadata: PhotoAuditMetadata): Promise<PhotoAuditMetadata> {
  if (metadata.latitude === null || metadata.longitude === null) return metadata;
  try {
    const response = await fetch('/api/maps/nearest-place', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ latitude: metadata.latitude, longitude: metadata.longitude }),
    });
    if (!response.ok) return metadata;
    const place = await response.json() as { name?: string; address?: string; placeId?: string };
    return normalizePhotoAuditMetadata({
      ...metadata,
      locationName: place.name ?? null,
      locationAddress: place.address ?? null,
      locationPlaceId: place.placeId ?? null,
    });
  } catch {
    // Place lookup improves the audit label but must never block proof upload.
    return metadata;
  }
}

export async function prepareProofImage(file: File): Promise<PreparedProofImage> {
  const [auditMetadata, compressedFile] = await Promise.all([
    extractPhotoAuditMetadata(file),
    compressProofImage(file),
  ]);
  return {
    file: compressedFile,
    auditMetadata: await resolveNearestPlace(auditMetadata),
  };
}

export async function prepareProofImageWithLimit(file: File, maxBytes: number): Promise<PreparedProofImage> {
  const [auditMetadata, compressedFile] = await Promise.all([
    extractPhotoAuditMetadata(file),
    compressProofImageToLimit(file, maxBytes),
  ]);
  return {
    file: compressedFile,
    auditMetadata: await resolveNearestPlace(auditMetadata),
  };
}
