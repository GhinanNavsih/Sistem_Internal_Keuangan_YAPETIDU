import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeSimpelBuilding } from './venueReservation';
import { dayTimetable } from './venueTimetable';

const BUILDINGS = [
  normalizeSimpelBuilding('GDG-03', {
    nama: 'Gedung Kuliah Kampus Utama', singkatan: 'Kampus Utama',
    ruanganList: [{ nama: 'Ruang 210' }, { nama: 'Ruang 202' }, { nama: 'Ruang 101' }],
  }),
  normalizeSimpelBuilding('GDG-08', { nama: 'Gedung FIK', singkatan: 'FIK', ruanganList: [{ nama: 'Ruang 202' }] }),
];
const entry = (id: string, jam: string, ruangan = 'Ruang 202', gedung = 'Gedung Kuliah Kampus Utama') => ({ id, jam, ruangan, gedung });
const day = (...entries: ReturnType<typeof entry>[]) => dayTimetable(BUILDINGS, entries);

test('rooms in use get a row, the others are listed as free', () => {
  const { buildings, fromHour, untilHour } = day(entry('a', '08:00 - 09:30', 'ruang 202'), entry('b', '10:00 - 11:30', 'Ruang 210'));
  assert.deepEqual(buildings.map(({ name, rows, free }) => [name, rows.map((row) => row.room), free]), [
    ['Gedung FIK', [], ['Ruang 202']],
    ['Gedung Kuliah Kampus Utama', ['Ruang 202', 'Ruang 210'], ['Ruang 101']],
  ]);
  assert.deepEqual([fromHour, untilHour], [7, 17]);
});

test('overlapping hours use separate lanes, touching ones share a lane', () => {
  const row = day(entry('a', '08:00 - 10:00'), entry('b', '09:00 - 11:00'), entry('c', '10:00 - 12:00')).buildings[1].rows[0];
  assert.deepEqual(row.blocks.map((block) => [block.entry.id, block.lane]), [['a', 0], ['b', 1], ['c', 0]]);
  assert.equal(row.lanes, 2);
});

test('a whole-building booking fills every room, so none is listed as free', () => {
  const campus = day(entry('a', '08:00 - 16:00', '-'), entry('b', '16:00 - 18:00')).buildings[1];
  assert.deepEqual(campus.rows.map((row) => [row.room, row.blocks.map((block) => block.entry.id)]), [
    ['Ruang 101', ['a']], ['Ruang 202', ['a', 'b']], ['Ruang 210', ['a']],
  ]);
  assert.deepEqual(campus.free, []);
});

test('a booking for several rooms fills a row in each', () => {
  const campus = day(entry('a', '08:00 - 10:00', 'Ruang 101, Ruang 210')).buildings[1];
  assert.deepEqual(campus.rows.map((row) => [row.room, row.blocks.length]), [['Ruang 101', 1], ['Ruang 210', 1]]);
  assert.deepEqual(campus.free, ['Ruang 202']);
});

test('places SIMPEL does not list are still shown', () => {
  const { buildings } = day(entry('a', '08:00 - 09:00', 'Ruang Lama'), entry('b', '08:00 - 09:00', '-', 'Lapangan'));
  assert.deepEqual(buildings.map(({ name, rows }) => [name, rows.map((row) => row.room)]), [
    ['Gedung FIK', []], ['Gedung Kuliah Kampus Utama', ['Ruang Lama']], ['Lapangan', ['Seluruh gedung']],
  ]);
});

test('the hours stretch to fit, except for hours nobody can read', () => {
  const early = day(entry('a', '05:30 - 07:00'), entry('b', '18:00 - 21:15'));
  assert.deepEqual([early.fromHour, early.untilHour], [5, 22]);
  const unreadable = day(entry('a', 'pagi'));
  assert.deepEqual([unreadable.fromHour, unreadable.untilHour], [7, 17]);
  assert.deepEqual(unreadable.buildings[1].rows[0].blocks.map(({ start, end }) => [start, end]), [[0, 1440]]);
});
