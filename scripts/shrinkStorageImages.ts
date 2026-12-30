/**
 * Shrinks images already in Firebase Storage that are over the size limits of
 * src/lib/storagePolicy.ts. Each keeps its path and download token, so every
 * link keeps working. The original is first written to the backup folder and
 * checked byte for byte. See docs/features/storage-costs.md.
 *
 * Dry run unless --apply:
 *   npx tsx scripts/shrinkStorageImages.ts
 *   npx tsx scripts/shrinkStorageImages.ts --apply [--backup=DIR] [--limit=N]
 *
 * Every rewrite is one upload, and 5,000 a month are free: keep --limit low.
 */
import './initEnv';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { adminStorage } from '../src/lib/firebase-admin';
import { shrinkImage } from '../src/lib/server/shrinkImage';
import { imageLimitFor, isSizeExempt } from '../src/lib/storagePolicy';

const argument = (name: string) => process.argv.find((value) => value.startsWith(`--${name}=`))?.slice(name.length + 3);
const apply = process.argv.includes('--apply');
const limit = Number(argument('limit') ?? 1500);
const backupDir = resolve(argument('backup') ?? join(homedir(), 'SAKU-storage-backup', 'originals'));
const megabytes = (bytes: number) => `${(bytes / 1e6).toFixed(1)} MB`;
const md5 = (bytes: Buffer) => createHash('md5').update(bytes).digest('base64');

function backupPath(name: string): string {
  const target = resolve(backupDir, name);
  if (!target.startsWith(backupDir + sep)) throw new Error(`Unsafe object name: ${name}`);
  return target;
}

async function main() {
  const [files] = await adminStorage.bucket().getFiles();
  const candidates = files.filter((file) =>
    !isSizeExempt(file.name) &&
    String(file.metadata.contentType).startsWith('image/') &&
    Number(file.metadata.size) > imageLimitFor(file.name).maxBytes,
  ).slice(0, limit);
  const before = candidates.reduce((sum, file) => sum + Number(file.metadata.size), 0);
  console.log(`${files.length} files in Storage; ${candidates.length} images over their limit, ${megabytes(before)}.`);
  if (!apply) {
    console.log('Dry run. Add --apply to back them up and shrink them.');
    return;
  }

  mkdirSync(backupDir, { recursive: true });
  const manifest = join(backupDir, 'manifest.jsonl');
  let next = 0;
  let done = 0;
  let saved = 0;
  const skipped: string[] = [];

  async function worker() {
    while (next < candidates.length) {
      const file = candidates[next++];
      try {
        const metadata = file.metadata;
        const [original] = await file.download();
        if (md5(original) !== metadata.md5Hash) throw new Error('download does not match');
        const target = backupPath(file.name);
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, original);
        if (md5(readFileSync(target)) !== metadata.md5Hash) throw new Error('backup does not match');

        const shrunk = await shrinkImage(original, imageLimitFor(file.name));
        if (!shrunk || shrunk.length >= original.length) {
          skipped.push(`${file.name} (cannot be made smaller)`);
          continue;
        }
        appendFileSync(manifest, `${JSON.stringify({ name: file.name, metadata })}\n`);
        await file.save(shrunk, {
          resumable: false,
          validation: 'crc32c',
          // Nothing is written if someone replaced the file meanwhile.
          preconditionOpts: { ifGenerationMatch: metadata.generation },
          metadata: {
            contentType: 'image/jpeg',
            cacheControl: metadata.cacheControl,
            contentDisposition: metadata.contentDisposition,
            metadata: {
              ...metadata.metadata,
              originalCreatedAt: String(metadata.metadata?.originalCreatedAt ?? metadata.timeCreated),
              shrunkAt: new Date().toISOString(),
            },
          },
        });
        saved += original.length - shrunk.length;
        done += 1;
        if (done % 100 === 0) console.log(`${done} done, ${megabytes(saved)} saved`);
      } catch (error) {
        skipped.push(`${file.name} (${error instanceof Error ? error.message : error})`);
      }
    }
  }

  await Promise.all(Array.from({ length: 6 }, worker));
  console.log(`Shrunk ${done} files and saved ${megabytes(saved)}. Originals are in ${backupDir}.`);
  if (skipped.length) console.log(`Skipped ${skipped.length}:\n${skipped.join('\n')}`);
}

main().catch((error) => { console.error(error); process.exit(1); });
