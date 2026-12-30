import sharp from 'sharp';
import type { ImageLimit } from '../storagePolicy';

const QUALITY_STEPS = [80, 70, 60, 50];
const DIMENSION_STEPS = [1, 0.8, 0.65, 0.5];

/**
 * A JPEG of this image at most `maxBytes`, or null when it cannot be decoded
 * (an iPhone HEIC, a damaged file) or cannot be made that small. EXIF (capture
 * time, GPS) is kept, and the picture is stored the right way up.
 */
export async function shrinkImage(source: Buffer, { maxBytes, maxDimension }: ImageLimit): Promise<Buffer | null> {
  try {
    for (const step of DIMENSION_STEPS) {
      const dimension = Math.round(maxDimension * step);
      for (const quality of QUALITY_STEPS) {
        const output = await sharp(source)
          .rotate()
          .resize({ width: dimension, height: dimension, fit: 'inside', withoutEnlargement: true })
          .flatten({ background: '#ffffff' })
          .keepExif()
          .jpeg({ quality, mozjpeg: true })
          .toBuffer();
        if (output.byteLength <= maxBytes) return output;
      }
    }
  } catch {
    return null;
  }
  return null;
}
