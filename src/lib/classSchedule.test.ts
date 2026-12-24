import assert from 'node:assert/strict';
import test from 'node:test';
import { classEntriesOn, parseClassSessions, readableCourse } from './classSchedule';
import { loadClassSessions } from './server/classSchedule';
import { findRoomConflicts, normalizeSimpelBuilding } from './venueReservation';

const BUILDINGS = [
  normalizeSimpelBuilding('GDG-03', { nama: 'Gedung Kuliah Kampus Utama', singkatan: 'Kampus Utama', ruanganList: [{ nama: 'Ruang 202' }, { nama: 'Ruang 204' }] }),
  normalizeSimpelBuilding('GDG-08', { nama: 'Gedung FIK', singkatan: 'FIK', ruanganList: [{ nama: 'Ruang 202' }] }),
];

// Saturdays, 16:01–17:30, until the end of January.
const ROW = {
  buildingId: 'GDG-03', room: 'ruang 202', type: 'kuliah', day: 6, from: '2026-09-12', until: '2027-01-31',
  start: '16:01', end: '17:30', course: 'Keuangan Bisnis', className: 'RPL',
};
const EXAM = { ...ROW, type: 'uas', day: 1, from: '2027-01-18', until: '2027-01-18', start: '08:00', end: '10:00' };

test('a class repeats weekly inside its dates, an exam happens once', () => {
  const sessions = parseClassSessions({ sessions: [ROW, EXAM] });
  const on = (date: string) => classEntriesOn(sessions, BUILDINGS, date).map((entry) => `${entry.jam} ${entry.kegiatan}`);
  assert.deepEqual(on('2026-12-26'), ['16:01 - 17:30 Kuliah Keuangan Bisnis (RPL)']);
  assert.deepEqual(on('2027-01-30'), ['16:01 - 17:30 Kuliah Keuangan Bisnis (RPL)']);
  assert.deepEqual(on('2026-12-27'), [], 'another weekday');
  assert.deepEqual(on('2026-09-05'), [], 'before the semester');
  assert.deepEqual(on('2027-02-06'), [], 'after the semester');
  assert.deepEqual(on('2027-01-18'), ['08:00 - 10:00 UAS Keuangan Bisnis (RPL)']);
  assert.deepEqual(on('2027-01-25'), [], 'the exam does not repeat');
  assert.deepEqual(on('bukan tanggal'), []);
});

test('a class holds its own room, not the same number in another building', () => {
  const classes = classEntriesOn(parseClassSessions({ sessions: [ROW] }), BUILDINGS, '2026-12-26');
  const clash = (ruangan: string, jam: string, building = BUILDINGS[0]) =>
    findRoomConflicts(classes, { waktu: '2026-12-26', jam, building, ruangan }).length;
  assert.equal(clash('Ruang 202', '16:00 - 18:00'), 1);
  assert.equal(clash('Ruang 202', '15:00 - 16:01'), 0, 'ends as the class starts');
  assert.equal(clash('Ruang 204', '16:00 - 18:00'), 0);
  assert.equal(clash('-', '16:00 - 18:00'), 1, 'the whole building includes the room');
  assert.equal(clash('Ruang 202', '16:00 - 18:00', BUILDINGS[1]), 0);
});

test('rows that cannot be read are skipped, a wrong answer is refused', () => {
  const broken = [
    null, {}, { ...ROW, day: 7 }, { ...ROW, start: '17:30' }, { ...ROW, end: 'sore' }, { ...ROW, until: '' }, { ...ROW, room: ' ' },
  ];
  assert.equal(parseClassSessions({ sessions: [...broken, ROW] }).length, 1);
  assert.throws(() => parseClassSessions({ message: 'ok' }));
  assert.throws(() => parseClassSessions(null));
  const unknown = parseClassSessions({ sessions: [{ ...ROW, room: 'ruang 999' }, { ...ROW, buildingId: 'GDG-99' }] });
  assert.deepEqual(classEntriesOn(unknown, BUILDINGS, '2026-12-26'), [], 'rooms SIMPEL does not list');
});

test('course names in capitals become readable, abbreviations stay', () => {
  assert.equal(readableCourse('MANAJEMEN SUMBER DAYA MANUSIA'), 'Manajemen Sumber Daya Manusia');
  assert.equal(readableCourse('KEPERAWATAN DEWASA, INTEGUMEN, DAN PERSYARAFAN II'), 'Keperawatan Dewasa, Integumen, dan Persyarafan II');
  assert.equal(readableCourse('TIK UNTUK PENDIDIKAN VIII'), 'TIK untuk Pendidikan VIII');
  assert.equal(readableCourse('Hukum Bisnis'), 'Hukum Bisnis');
});

test('asking SIAKAD: the key goes in a header, and any failure means "not checked"', async (t) => {
  const before = { key: process.env.SAKU_SCHEDULE_KEY, url: process.env.SIAKAD_SCHEDULE_URL };
  t.after(() => {
    for (const [name, value] of [['SAKU_SCHEDULE_KEY', before.key], ['SIAKAD_SCHEDULE_URL', before.url]] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  t.mock.method(console, 'error', () => undefined);
  let answer: () => Response = () => Response.json({ sessions: [ROW] });
  const request = t.mock.method(globalThis, 'fetch', async () => answer());

  delete process.env.SAKU_SCHEDULE_KEY;
  delete process.env.SIAKAD_SCHEDULE_URL;
  assert.equal(await loadClassSessions('2026-12-24', '2026-12-30'), null);
  assert.equal(request.mock.callCount(), 0, 'without a key nothing is sent');

  process.env.SAKU_SCHEDULE_KEY = 'rahasia';
  assert.equal((await loadClassSessions('2026-12-24', '2026-12-30'))?.length, 1);
  const [url, options] = request.mock.calls[0].arguments as unknown as [URL, RequestInit];
  assert.equal(String(url), 'https://siakad.unipdu.ac.id/api/peminjaman-ruang/jadwal-kelas?from=2026-12-24&until=2026-12-30');
  assert.deepEqual(options.headers, { 'X-API-Key': 'rahasia' });

  for (const failure of [
    () => new Response('', { status: 503 }),
    () => new Response('<html>'),
    () => Response.json({ message: 'x' }),
    () => { throw new TypeError('fetch failed'); },
  ]) {
    answer = failure;
    assert.equal(await loadClassSessions('2026-12-24', '2026-12-30'), null);
  }
});
