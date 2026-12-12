import assert from 'node:assert/strict';
import test from 'node:test';
import {
  parseFormResponses,
  planHandleImport,
  resolveHandles,
  type FormResponse,
} from './socialHandleImport';

function answer(overrides: Partial<FormResponse>): FormResponse {
  return {
    line: 2,
    timestamp: 46000,
    name: 'Budi Santoso',
    satker: 'SDM',
    instagramHandle: '',
    instagramLink: '',
    facebookName: '',
    facebookLink: '',
    tiktokName: '',
    tiktokLink: '',
    ...overrides,
  };
}

const HEADER = [
  'Timestamp', 'Nama', 'Satker', 'Akun Instagram', 'Link Profil Instagram',
  'Nama Akun Facebook', 'Link Profil Facebook', 'Nama Akun Tiktok', 'Link Profil Tiktok',
];

test('the response sheet is read by its column titles and rows without a name are skipped', () => {
  const parsed = parseFormResponses([
    HEADER,
    [46000.5, 'Budi', 'SDM', 'budi', 'https://instagram.com/budi', 'Budi S', '', '', ''],
    [46001, '', 'SDM', 'x', '', '', '', '', ''],
  ]);
  assert.ok('responses' in parsed);
  assert.equal(parsed.responses.length, 1);
  assert.equal(parsed.responses[0].line, 2);
  assert.equal(parsed.responses[0].instagramLink, 'https://instagram.com/budi');
  assert.deepEqual(parseFormResponses([['Nama']]), { error: 'Kolom "timestamp" tidak ditemukan pada baris judul.' });
});

test('the latest form headers select the first account columns', () => {
  const parsed = parseFormResponses([
    ['Timestamp', 'Nama Lengkap', 'Satker', 'Akun Instagram 1', 'Link Profil Instagram 1', 'Nama Akun Facebook 1', 'Link Profil Facebook 1', 'Nama Akun Tiktok 1', 'Link Profil Tiktok 1', 'Akun Instagram 2'],
    [1, 'Budi', 'SDM', 'first', '', '', '', '', '', 'second'],
  ]);
  assert.ok('responses' in parsed);
  assert.equal(parsed.responses[0].instagramHandle, 'first');
});

test('a profile link wins over a typed Instagram handle and the disagreement is noted', () => {
  const resolved = resolveHandles(answer({
    instagramHandle: 'Alifahnuriyati17',
    instagramLink: 'https://www.instagram.com/nuriyatialifah?bqrl=abc',
  }));
  assert.equal(resolved.instagram, 'nuriyatialifah');
  assert.equal(resolved.notes.length, 1);
  assert.match(resolved.notes[0], /memakai tautan/);
});

test('a typed Instagram handle stands without a link, but a name with spaces does not', () => {
  assert.equal(resolveHandles(answer({ instagramHandle: '@Azzam.Lubby' })).instagram, 'azzam.lubby');
  const dropped = resolveHandles(answer({ instagramHandle: 'Arina Irva' }));
  assert.equal(dropped.instagram, '');
  assert.match(dropped.notes[0], /bukan handle yang sah/);
  const spaced = resolveHandles(answer({ instagramHandle: 'An Nisha.18', instagramLink: 'https://www.instagram.com/an.nisha.18?x=1' }));
  assert.equal(spaced.instagram, 'an.nisha.18');
  assert.deepEqual(spaced.notes, []);
});

test('"tidak punya", 0 and dashes are not accounts', () => {
  const resolved = resolveHandles(answer({
    instagramHandle: '0', facebookName: 'Tidak punya', facebookLink: 'tidak punya',
    tiktokName: '-', tiktokLink: '-',
  }));
  assert.deepEqual(resolved, { instagram: '', tiktok: '', facebook: '', notes: [] });
});

test('a TikTok link typed into another column is still found', () => {
  const resolved = resolveHandles(answer({ facebookName: 'tiktok.com/@nuriyati301' }));
  assert.equal(resolved.tiktok, 'nuriyati301');
  assert.equal(resolved.facebook, '');
});

test('TikTok takes the link over the display name, and a bare @handle in the link column counts', () => {
  assert.equal(
    resolveHandles(answer({ tiktokName: 'Lulus Oktavia', tiktokLink: 'https://www.tiktok.com/@lulusoktavia83?lang=id' })).tiktok,
    'lulusoktavia83',
  );
  assert.equal(resolveHandles(answer({ tiktokName: 'Nur Mulyawati', tiktokLink: '@nur.mulyawati19' })).tiktok, 'nur.mulyawati19');
  assert.equal(resolveHandles(answer({ tiktokName: 'bang_ipunk22' })).tiktok, 'bang_ipunk22');
});

test('Facebook matches on the display name; a share link alone cannot be matched', () => {
  assert.equal(
    resolveHandles(answer({ facebookName: 'Yu Ndah', facebookLink: 'https://www.facebook.com/share/19h3m8ihzv/' })).facebook,
    'yu ndah',
  );
  const shareOnly = resolveHandles(answer({ facebookLink: 'https://www.facebook.com/share/19h3m8ihzv/' }));
  assert.equal(shareOnly.facebook, '');
  assert.match(shareOnly.notes[0], /\/share\//);
  assert.equal(resolveHandles(answer({ facebookLink: 'https://www.facebook.com/wahyuning.ucik' })).facebook, 'wahyuning.ucik');
  const email = resolveHandles(answer({ facebookName: 'cakqomar@yahoo.co.id' }));
  assert.equal(email.facebook, '');
  assert.match(email.notes[0], /email/);
});

const roster = [
  { employeeId: 'L1', employeeName: 'Budi Santoso, S.Pd' },
  { employeeId: 'L2', employeeName: 'Irva Arina Alawiyah, SE' },
  { employeeId: 'L3', employeeName: 'Muhamad Iqbal Prasetya' },
  { employeeId: 'L4', employeeName: 'Nurul Laili' },
  { employeeId: 'L5', employeeName: 'Nurul Lailiyah' },
];

test('names are matched ignoring titles, and known spellings come from the repo overrides', () => {
  const plan = planHandleImport([
    answer({ line: 2, name: 'budi santoso', instagramHandle: 'budi' }),
    answer({ line: 3, name: 'Irva Arina Alawiyyah', instagramHandle: 'irva' }),
  ], roster);
  assert.deepEqual(plan.entries.map((entry) => [entry.employeeId, entry.method]), [['L1', 'exact'], ['L2', 'exact']]);
  assert.equal(plan.unmatched.length, 0);
});

test('two people with similar names are not mixed up', () => {
  const plan = planHandleImport([
    answer({ line: 2, name: 'Nurul Lailiyah', satker: 'FAI', instagramHandle: 'nurul_lailiyah31' }),
    answer({ line: 3, name: 'Nurul Laili', satker: 'LPPM', instagramHandle: 'hiruki_kudo' }),
  ], roster);
  assert.deepEqual(
    plan.entries.map((entry) => [entry.employeeId, entry.instagram]).sort(),
    [['L4', 'hiruki_kudo'], ['L5', 'nurul_lailiyah31']],
  );
});

test('a typo-sized name match is held for confirmation, and --map settles it', () => {
  const held = planHandleImport([answer({ line: 2, name: 'Muhammad Iqbal Prasetya', instagramHandle: 'iqbal' })], roster);
  assert.equal(held.entries.length, 0);
  assert.equal(held.unmatched.length, 1);
  assert.match(held.unmatched[0].note, /dikonfirmasi/);
  assert.equal(held.unmatched[0].suggestions[0].employeeId, 'L3');

  const settled = planHandleImport(
    [answer({ line: 2, name: 'Muhammad Iqbal Prasetya', instagramHandle: 'iqbal' })],
    roster,
    { 'Muhammad Iqbal Prasetya': 'L3' },
  );
  assert.deepEqual(settled.entries.map((entry) => [entry.employeeId, entry.method]), [['L3', 'override']]);
  const skipped = planHandleImport(
    [answer({ line: 2, name: 'Muhammad Iqbal Prasetya' })],
    roster,
    { 'Muhammad Iqbal Prasetya': null },
  );
  assert.equal(skipped.entries.length, 0);
});

test('confirmed spelling variants are grouped with the existing response', () => {
  const plan = planHandleImport([
    answer({ line: 2, name: 'Teguh Priyo Utomk', timestamp: 1, instagramHandle: 'older' }),
    answer({ line: 3, name: 'Teguh Priyo Utomo', timestamp: 2, instagramHandle: 'newer' }),
  ], [{ employeeId: 'L1', employeeName: 'Teguh Priyo Utomo, S.Kom.' }], { 'Teguh Priyo Utomk': 'L1' });
  assert.equal(plan.entries.length, 1);
  assert.deepEqual(plan.entries[0].lines, [2, 3]);
  assert.equal(plan.entries[0].instagram, 'newer');
  assert.equal(plan.unmatched.length, 0);
});

test('someone who answered twice is merged: the later answer wins, the earlier fills gaps', () => {
  const plan = planHandleImport([
    answer({ line: 2, timestamp: 1, name: 'Budi Santoso', instagramHandle: 'budi_lama', tiktokName: 'budi_tt' }),
    answer({ line: 5, timestamp: 2, name: 'Budi Santoso ', instagramHandle: 'budi_baru' }),
  ], roster);
  assert.equal(plan.entries.length, 1);
  assert.equal(plan.entries[0].instagram, 'budi_baru');
  assert.equal(plan.entries[0].tiktok, 'budi_tt');
  assert.deepEqual(plan.entries[0].lines, [2, 5]);
  assert.match(plan.entries[0].notes.join(' '), /2 jawaban/);
});

test('a handle two matched Loyalis registered is reported', () => {
  const plan = planHandleImport([
    answer({ line: 2, name: 'Budi Santoso', instagramHandle: 'rumah_bersama' }),
    answer({ line: 3, name: 'Nurul Laili', instagramHandle: '@Rumah_Bersama' }),
  ], roster);
  assert.equal(plan.shared.length, 1);
  assert.equal(plan.shared[0].handle, 'rumah_bersama');
  assert.deepEqual(plan.shared[0].employeeNames.sort(), ['Budi Santoso, S.Pd', 'Nurul Laili']);
});
