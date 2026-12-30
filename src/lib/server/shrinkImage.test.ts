import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import sharp from 'sharp';
import { imageLimitFor, isArchivable, isSizeExempt, PDF_MAX_BYTES, PHOTO_MAX_BYTES, DOCUMENT_IMAGE_MAX_BYTES } from '../storagePolicy';
import { shrinkImage } from './shrinkImage';
import { prepareForStorage } from './storagePrepare';

// Random noise is the hardest thing for JPEG to compress.
const noise = (width: number, height: number) =>
  sharp(randomBytes(width * height * 3), { raw: { width, height, channels: 3 } });

test('each folder gets its limit', () => {
  assert.equal(imageLimitFor('satpam_shifts/a/b.jpg').maxBytes, PHOTO_MAX_BYTES);
  assert.equal(imageLimitFor('paid_leave/a/b.jpg').maxBytes, DOCUMENT_IMAGE_MAX_BYTES);
  assert.equal(isSizeExempt('payslips/x.pdf'), true);
  assert.equal(isArchivable('employee_documents/ktp/a/b.jpg'), false);
  assert.equal(isArchivable('paid_leave/a/b.jpg'), true);
});

test('a large photo is shrunk, turned upright and keeps its EXIF', async () => {
  const source = await noise(2000, 1000).withExif({ IFD0: { Make: 'TestCam' } }).withMetadata({ orientation: 6 }).jpeg({ quality: 95 }).toBuffer();
  const output = await shrinkImage(source, imageLimitFor('satpam_shifts/a.jpg'));
  assert.ok(output && output.length <= PHOTO_MAX_BYTES);
  const metadata = await sharp(output).metadata();
  assert.ok(metadata.height! > metadata.width!);
  assert.ok(!metadata.orientation || metadata.orientation === 1);
  assert.ok(metadata.exif?.includes('TestCam'));
});

test('unreadable bytes give null', async () => {
  assert.equal(await shrinkImage(Buffer.from('not an image'), imageLimitFor('paid_leave/a.jpg')), null);
});

test('small files pass through, oversized PDFs are refused, exempt folders are left alone', async () => {
  const pdf = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(PDF_MAX_BYTES)]);
  await assert.rejects(prepareForStorage(pdf, 'application/pdf', 'paid_leave/a.pdf'), /2 MB/);
  assert.equal((await prepareForStorage(pdf, 'application/pdf', 'payslips/a.pdf')).bytes, pdf);
  const small = await noise(50, 50).png().toBuffer();
  assert.equal((await prepareForStorage(small, 'image/png', 'paid_leave/a.png')).bytes, small);
});
