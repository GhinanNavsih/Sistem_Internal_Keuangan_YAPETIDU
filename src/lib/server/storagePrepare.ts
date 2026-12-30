import { HttpError } from '@/lib/server/auth';
import { shrinkImage } from '@/lib/server/shrinkImage';
import { imageLimitFor, isSizeExempt, PDF_MAX_BYTES } from '@/lib/storagePolicy';
import { detectUploadFileType } from '@/lib/uploadFileTypes';

export interface PreparedUpload {
  bytes: Buffer;
  contentType: string;
}

/**
 * The bytes to actually store for an upload: images over their folder's limit
 * are shrunk, and PDFs over the limit are refused (they cannot be shrunk
 * here). Every upload to Storage goes through this.
 */
export async function prepareForStorage(bytes: Buffer, contentType: string, storagePath: string): Promise<PreparedUpload> {
  const unchanged = { bytes, contentType };
  if (isSizeExempt(storagePath)) return unchanged;

  const type = detectUploadFileType(bytes)?.mime ?? contentType;
  if (type === 'application/pdf') {
    if (bytes.length > PDF_MAX_BYTES) {
      throw new HttpError(400, 'Ukuran PDF maksimal 2 MB. Kompres PDF-nya, atau foto dokumennya lalu unggah fotonya.');
    }
    return unchanged;
  }
  if (!type.startsWith('image/')) return unchanged;

  const limit = imageLimitFor(storagePath);
  if (bytes.length <= limit.maxBytes) return unchanged;
  const shrunk = await shrinkImage(bytes, limit);
  if (!shrunk) {
    throw new HttpError(400, 'Foto ini tidak dapat diperkecil. Simpan sebagai JPG (atau ambil tangkapan layar) lalu unggah lagi.');
  }
  return { bytes: shrunk, contentType: 'image/jpeg' };
}
