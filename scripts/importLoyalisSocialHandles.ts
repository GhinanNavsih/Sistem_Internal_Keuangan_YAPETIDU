/**
 * Loads the social media handles Loyalis gave in the Google Form "Pendataan
 * Akun Media Sosial Tendik" into `LoyalisSocialHandles/{employeeId}`, which
 * Interaksi Sosmed matches HuMas's exported interaction lists against. The
 * rules (name matching, which handle wins, what is dropped) are in
 * src/lib/socialHandleImport.ts.
 *
 * Dry run by default: prints who matched, who did not, and every handle that
 * was overruled or dropped. Nothing is written without --apply.
 *
 *   npx tsx scripts/importLoyalisSocialHandles.ts --file responses.xlsx [--map map.json]
 *   npx tsx scripts/importLoyalisSocialHandles.ts --file responses.xlsx [--map map.json] --apply
 *
 * A name that is not matched, or only nearly matched, is settled in a JSON
 * file passed as --map: { "<name in the form>": "<employee id>" | null }
 * (null = not a Loyalis here). Only active (AKTIF) Loyalis are matched.
 * Applying replaces the handle document of each matched Loyalis, so run it
 * again with the newest export; people who are not in the file are untouched.
 */
import './initEnv';
import { readFileSync } from 'node:fs';
import * as XLSX from 'xlsx';
import admin, { adminDb } from '../src/lib/firebase-admin';
import {
  parseFormResponses,
  planHandleImport,
  type RosterEntry,
} from '../src/lib/socialHandleImport';
import { SOCIAL_PLATFORMS } from '../src/lib/socialInteractions';

function argument(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

async function main() {
  const file = argument('--file');
  const mapFile = argument('--map');
  const apply = process.argv.includes('--apply');
  if (!file) throw new Error('Pass the responses workbook with --file.');

  const workbook = XLSX.read(readFileSync(file), { type: 'buffer' });
  const grid = XLSX.utils.sheet_to_json<unknown[]>(workbook.Sheets[workbook.SheetNames[0]], {
    header: 1,
    defval: '',
  });
  const parsed = parseFormResponses(grid);
  if ('error' in parsed) throw new Error(parsed.error);

  const overrides: Record<string, string | null> = mapFile
    ? JSON.parse(readFileSync(mapFile, 'utf8'))
    : {};

  const snapshot = await adminDb.collection('Employees_Loyalis').get();
  const roster: RosterEntry[] = [];
  const unit = new Map<string, string>();
  const leavers: RosterEntry[] = [];
  for (const document of snapshot.docs) {
    const data = document.data();
    const entry = { employeeId: document.id, employeeName: String(data.personal_info?.name || '') };
    unit.set(document.id, String(data.employment_profile?.department_unit || ''));
    if (data.personal_info?.status === 'AKTIF') roster.push(entry);
    else leavers.push(entry);
  }

  const plan = planHandleImport(parsed.responses, roster, overrides);
  const leaverNames = planHandleImport(parsed.responses, leavers).entries;

  console.log(`\n${parsed.responses.length} jawaban formulir, ${roster.length} Loyalis aktif.`);
  console.log(`Cocok: ${plan.entries.length} orang. Belum cocok: ${plan.unmatched.length}. Handle ganda: ${plan.shared.length}.`);
  for (const platform of SOCIAL_PLATFORMS) {
    console.log(`  ${platform}: ${plan.entries.filter((entry) => entry[platform]).length} terisi`);
  }

  console.log('\n── Cocok ──');
  for (const entry of plan.entries) {
    console.log(`baris ${entry.lines.join(',')} "${entry.formName}" → ${entry.employeeName} (${entry.method})`);
    console.log(`   satker form: ${entry.satker || '-'} | data: ${unit.get(entry.employeeId) || '-'}`);
    console.log(`   IG: ${entry.instagram || '-'} | TikTok: ${entry.tiktok || '-'} | FB: ${entry.facebook || '-'}`);
    for (const note of entry.notes) console.log(`   ! ${note}`);
  }

  if (plan.unmatched.length > 0) {
    console.log('\n── Belum cocok (selesaikan dengan --map) ──');
    for (const item of plan.unmatched) {
      const left = leaverNames.find((entry) => entry.lines.some((line) => item.lines.includes(line)));
      console.log(`baris ${item.lines.join(',')} "${item.formName}" (${item.satker || '-'}): ${item.note}`);
      if (left) console.log(`   Cocok dengan ${left.employeeName}, tetapi statusnya bukan AKTIF.`);
      for (const suggestion of item.suggestions) {
        console.log(`   usul: ${suggestion.employeeName} [${suggestion.employeeId}]`);
      }
    }
  }

  if (plan.shared.length > 0) {
    console.log('\n── Handle yang didaftarkan lebih dari satu Loyalis (tidak akan dihitung) ──');
    for (const item of plan.shared) {
      console.log(`${item.platform} "${item.handle}": ${item.employeeNames.join('; ')}`);
    }
  }

  const answered = new Set(plan.entries.map((entry) => entry.employeeId));
  console.log(`\nLoyalis aktif yang belum mengisi (atau belum cocok): ${roster.filter((entry) => !answered.has(entry.employeeId)).length}`);

  if (!apply) {
    console.log('\nDry run: tidak ada yang ditulis. Tambahkan --apply untuk menulis LoyalisSocialHandles.');
    return;
  }

  const batch = adminDb.batch();
  for (const entry of plan.entries) {
    const document: Record<string, unknown> = {
      source: 'google_form',
      formLines: entry.lines,
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    };
    for (const platform of SOCIAL_PLATFORMS) {
      if (entry[platform]) document[platform] = entry[platform];
    }
    batch.set(adminDb.collection('LoyalisSocialHandles').doc(entry.employeeId), document);
  }
  await batch.commit();
  console.log(`\nDitulis: ${plan.entries.length} dokumen LoyalisSocialHandles.`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
