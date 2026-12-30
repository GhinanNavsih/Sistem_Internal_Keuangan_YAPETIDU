/**
 * Moves old files out of Firebase Storage. Each is copied to the destination
 * folder, checked byte for byte, then replaced by a tiny "archived" notice at
 * the same path and download token, so links still open and say where to look.
 * See docs/features/storage-costs.md.
 *
 * Dry run unless --apply:
 *   npx tsx scripts/archiveStorageFiles.ts
 *   npx tsx scripts/archiveStorageFiles.ts --apply --dest=DIR [--months=7] [--limit=N]
 *
 * Point --dest at a Google Drive for desktop folder or an external disk.
 */
import './initEnv';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { jsPDF } from 'jspdf';
import sharp from 'sharp';
import { adminStorage } from '../src/lib/firebase-admin';
import { isArchivable } from '../src/lib/storagePolicy';

const argument = (name: string) => process.argv.find((value) => value.startsWith(`--${name}=`))?.slice(name.length + 3);
const apply = process.argv.includes('--apply');
const months = Number(argument('months') ?? 7);
/** Uploads are free up to 5,000 a month; stay under it, counting this month's. */
const MONTHLY_UPLOAD_BUDGET = 4500;
/** Smaller files would barely shrink by becoming a notice. */
const MIN_BYTES = 20 * 1024;
const megabytes = (bytes: number) => `${(bytes / 1e6).toFixed(1)} MB`;
const md5 = (bytes: Buffer) => createHash('md5').update(bytes).digest('base64');
const escapeXml = (value: string) => value.replace(/[<>&]/g, (c) => (c === '<' ? '&lt;' : c === '>' ? '&gt;' : '&amp;'));

async function notice(name: string, isPdf: boolean): Promise<Buffer> {
  const lines = ['Berkas ini sudah diarsipkan.', 'Minta ke Super Admin dengan nama berkas:', ...(name.match(/.{1,60}/g) ?? [])];
  if (isPdf) {
    const document = new jsPDF({ unit: 'pt', format: 'a5', compress: true });
    document.setFontSize(11);
    document.text(lines, 30, 40);
    return Buffer.from(document.output('arraybuffer'));
  }
  const height = 40 + lines.length * 24;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="${height}"><rect width="100%" height="100%" fill="#f1f5f9"/>${lines
    .map((line, i) => `<text x="20" y="${40 + i * 24}" font-family="sans-serif" font-size="16" fill="#334155">${escapeXml(line)}</text>`)
    .join('')}</svg>`;
  return sharp(Buffer.from(svg)).jpeg({ quality: 60, mozjpeg: true }).toBuffer();
}

async function main() {
  const [files] = await adminStorage.bucket().getFiles();
  const now = new Date();
  const cutoff = new Date(now);
  cutoff.setMonth(cutoff.getMonth() - months);
  const monthStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);
  const uploadsThisMonth = files.filter((file) => Date.parse(String(file.metadata.timeCreated)) >= monthStart).length;
  const limit = Math.min(Number(argument('limit') ?? MONTHLY_UPLOAD_BUDGET), Math.max(0, MONTHLY_UPLOAD_BUDGET - uploadsThisMonth));

  const old = files.filter((file) => {
    const type = String(file.metadata.contentType);
    // Shrinking rewrites a file, so its first upload date is kept in metadata.
    const created = String(file.metadata.metadata?.originalCreatedAt ?? file.metadata.timeCreated);
    return isArchivable(file.name)
      && !file.metadata.metadata?.archivedAt
      && (type.startsWith('image/') || type === 'application/pdf')
      && Number(file.metadata.size) >= MIN_BYTES
      && new Date(created) < cutoff;
  }).sort((a, b) => Number(b.metadata.size) - Number(a.metadata.size));
  const chosen = old.slice(0, limit);
  const size = (list: typeof files) => list.reduce((sum, file) => sum + Number(file.metadata.size), 0);
  console.log(`${old.length} files older than ${months} months (${megabytes(size(old))}).`);
  console.log(`This run takes ${chosen.length} of them (${megabytes(size(chosen))}); ${uploadsThisMonth} uploads already this month.`);
  if (!apply) {
    console.log('Dry run. Add --apply --dest=DIR to archive them.');
    return;
  }
  const destination = argument('dest');
  if (!destination) throw new Error('--dest=DIR is required with --apply.');
  const root = resolve(destination);
  mkdirSync(root, { recursive: true });

  let done = 0;
  const skipped: string[] = [];
  for (const file of chosen) {
    try {
      const metadata = file.metadata;
      const target = resolve(root, file.name);
      if (!target.startsWith(root + sep)) throw new Error('unsafe name');
      const [original] = await file.download();
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, original);
      if (md5(readFileSync(target)) !== metadata.md5Hash) throw new Error('copy does not match');

      const isPdf = metadata.contentType === 'application/pdf';
      const replacement = await notice(file.name, isPdf);
      appendFileSync(join(root, 'manifest.jsonl'), `${JSON.stringify({ name: file.name, metadata })}\n`);
      await file.save(replacement, {
        resumable: false,
        preconditionOpts: { ifGenerationMatch: metadata.generation },
        metadata: {
          contentType: isPdf ? 'application/pdf' : 'image/jpeg',
          metadata: {
            ...metadata.metadata,
            originalCreatedAt: String(metadata.metadata?.originalCreatedAt ?? metadata.timeCreated),
            archivedAt: now.toISOString(),
          },
        },
      });
      done += 1;
    } catch (error) {
      skipped.push(`${file.name} (${error instanceof Error ? error.message : error})`);
    }
  }
  console.log(`Archived ${done} files to ${root}.`);
  if (skipped.length) console.log(`Skipped ${skipped.length}:\n${skipped.join('\n')}`);
}

main().catch((error) => { console.error(error); process.exit(1); });
