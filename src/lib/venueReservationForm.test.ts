import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addDays,
  contactNumberError,
  MAX_SURAT_BYTES,
  type ReservationSlotRequest,
  type SimpelBuilding,
  type SimpelRoom,
} from './venueReservation';
import {
  clampQuantity,
  completeTime,
  defaultReservationDate,
  durationLabel,
  editHours,
  firstInvalidStep,
  formatPhoneInput,
  formatReservationDate,
  formatReservationDateRange,
  formatShortDate,
  hoursPerDate,
  isBlankDraft,
  maskTimeInput,
  nextSlot,
  parseSavedDraft,
  progressPercent,
  RESERVATION_STEPS,
  serializeDraft,
  slotIssue,
  soleBookableRoom,
  stepIndex,
  stepperIncrement,
  suratByteLimits,
  validateStep,
  type Hours,
  type ReservationDraft,
  type SavedDraft,
  type StepContext,
} from './venueReservationForm';

const ROOM: SimpelRoom = {
  nama: 'Meeting Room 1',
  tipe: 'Meeting Room',
  kapasitas: 150,
  lantai: 1,
  status: 'Tersedia',
  fasilitasBawaan: [],
};
const ROOM_IN_MAINTENANCE: SimpelRoom = { ...ROOM, nama: 'Meeting Room 2', status: 'Maintenance' };
const BUILDING: SimpelBuilding = {
  id: 'GDG-03',
  nama: 'Gedung Kuliah Kampus Utama',
  singkatan: 'Kampus Utama',
  lokasi: 'Sektor Tengah',
  ruanganList: [ROOM, ROOM_IN_MAINTENANCE],
  inventarisList: [],
};

function draft(overrides: Partial<ReservationDraft> = {}): ReservationDraft {
  return {
    kegiatan: 'Rapat Koordinasi Loyalis',
    waktu: '2026-10-01',
    jamMulai: '08:00',
    jamSelesai: '10:00',
    gedungId: 'GDG-03',
    ruangan: 'Meeting Room 1',
    pemohon: 'Badan Administrasi Keuangan (BAK)',
    kontak: '0812-3456-7890',
    ...overrides,
  };
}

function context(overrides: Partial<StepContext> = {}): StepContext {
  return {
    today: '2026-09-19',
    nowMinutes: 10 * 60,
    building: BUILDING,
    room: ROOM,
    scheduleReady: true,
    conflictCount: 0,
    shortageText: null,
    ...overrides,
  };
}

const messages = (step: Parameters<typeof validateStep>[0], d: ReservationDraft, c: StepContext) =>
  validateStep(step, d, c).map((issue) => `${issue.field}: ${issue.message}`);

test('the form has three steps, and the easy questions come first', () => {
  assert.deepEqual(RESERVATION_STEPS.map((step) => step.id), ['acara', 'tempat', 'konfirmasi']);
  assert.equal(stepIndex('tempat'), 1);
});

test('progress counts the step you are on, so the first screen already shows a third', () => {
  assert.deepEqual([0, 1, 2].map(progressPercent), [33, 67, 100]);
});

test('step 1 needs a clean activity name', () => {
  assert.deepEqual(validateStep('acara', draft(), context()), []);
  assert.match(messages('acara', draft({ kegiatan: '' }), context())[0], /^kegiatan: .*wajib diisi/);
  assert.match(messages('acara', draft({ kegiatan: '   ' }), context())[0], /wajib diisi/);
  assert.match(messages('acara', draft({ kegiatan: '<b>rapat</b>' }), context())[0], /tanda < atau >/);
  assert.match(messages('acara', draft({ kegiatan: 'x'.repeat(151) }), context())[0], /maksimal 150/);
});

test('step 1 also needs a date that is not past and hours that make sense', () => {
  assert.deepEqual(validateStep('acara', draft(), context()), []);
  assert.match(messages('acara', draft({ waktu: '' }), context())[0], /^waktu: Pilih tanggal/);
  assert.match(messages('acara', draft({ waktu: '2026-09-18' }), context())[0], /sudah lewat/);
  assert.match(messages('acara', draft({ waktu: addDays('2026-09-19', 367) }), context())[0], /satu tahun/);
  assert.match(messages('acara', draft({ jamMulai: '' }), context())[0], /^jam: Isi jam/);
  assert.match(messages('acara', draft({ jamMulai: '10:00', jamSelesai: '10:00' }), context())[0], /setelah jam mulai/);
  assert.match(
    messages('acara', draft({ waktu: '2026-09-19', jamMulai: '08:00', jamSelesai: '09:30' }), context())[0],
    /sudah lewat hari ini/,
  );
  // Today is fine while the event has not ended yet.
  assert.deepEqual(
    validateStep('acara', draft({ waktu: '2026-09-19', jamMulai: '09:00', jamSelesai: '12:00' }), context()),
    [],
  );
});

test("the date is not judged as past before the campus clock is known", () => {
  assert.deepEqual(validateStep('acara', draft({ waktu: '2020-01-01' }), context({ today: '' })), []);
});

test('step 2 needs an available room, and says why when it is not', () => {
  assert.deepEqual(validateStep('tempat', draft(), context()), []);
  assert.match(messages('tempat', draft(), context({ building: undefined, room: undefined }))[0], /^gedung: Pilih gedung/);
  assert.match(messages('tempat', draft(), context({ room: undefined }))[0], /^ruangan: Pilih ruangan/);
  assert.match(messages('tempat', draft(), context({ room: ROOM_IN_MAINTENANCE }))[0], /perawatan/);
  assert.match(messages('tempat', draft(), context({ scheduleReady: false }))[0], /^ketersediaan: Jadwal SIMPEL masih dimuat/);
  assert.match(messages('tempat', draft(), context({ conflictCount: 1 }))[0], /bentrok/);
  assert.match(
    messages('tempat', draft(), context({ shortageText: 'Peralatan tidak mencukupi: Kursi (sisa 2, diminta 5).' }))[0],
    /^ketersediaan: Peralatan tidak mencukupi.*Kursi \(sisa 2, diminta 5\)/,
  );
});

test('step 2 also needs every extra slot to be free', () => {
  assert.deepEqual(validateStep('tempat', draft(), context({ extraSlots: [null, null], slotCount: 3 })), []);
  assert.deepEqual(messages('tempat', draft(), context({ extraSlots: [null, 'Pilih ruangan.', 'Pilih tanggal.'], slotCount: 4 })), [
    'jadwalLain: Pilih ruangan.',
  ]);
  assert.match(messages('tempat', draft(), context({ extraSlots: [], slotCount: 31 }))[0], /^jadwalLain: Maksimal 30 jadwal/);
  assert.equal(firstInvalidStep(draft(), context({ extraSlots: ['Sudah terpakai jam 08:00 - 10:00 (Rapat).'], slotCount: 2 })), 'tempat');
});

const SLOT: ReservationSlotRequest = {
  gedungId: 'GDG-03', ruangan: 'Meeting Room 1', waktu: '2026-10-01', jamMulai: '08:00', jamSelesai: '10:00',
};

test('an extra slot starts as the previous one, a day later', () => {
  assert.deepEqual(nextSlot(SLOT), { ...SLOT, waktu: '2026-10-02' });
  assert.equal(nextSlot({ ...SLOT, waktu: '2026-12-31' }).waktu, '2027-01-01');
  assert.equal(nextSlot({ ...SLOT, waktu: '' }).waktu, '');
});

test('an extra slot says what it still needs, in the order of its fields', () => {
  const issue = (change: Partial<ReservationSlotRequest>) =>
    slotIssue({ ...SLOT, ...change }, [BUILDING], { date: '2026-09-19', minutes: 600 });
  assert.equal(issue({}), null);
  assert.equal(issue({ gedungId: '', ruangan: '', waktu: '' }), 'Pilih gedung.');
  assert.equal(issue({ ruangan: '', waktu: '' }), 'Pilih ruangan.');
  assert.equal(issue({ waktu: '', jamMulai: '' }), 'Pilih tanggal.');
  assert.match(issue({ jamSelesai: '' }) ?? '', /wajib diisi/);
  assert.match(issue({ jamSelesai: '08:00' }) ?? '', /setelah jam mulai/);
  assert.match(issue({ waktu: '2026-09-18' }) ?? '', /sudah lewat/);
  assert.match(issue({ ruangan: 'Meeting Room 2' }) ?? '', /perawatan/);
});

test('a clash is reported before a shortage', () => {
  const result = messages('tempat', draft(), context({ conflictCount: 2, shortageText: 'Peralatan tidak mencukupi: Kursi.' }));
  assert.equal(result.length, 1);
  assert.match(result[0], /bentrok/);
});

test('step 3 needs a name and a valid phone number', () => {
  assert.deepEqual(validateStep('konfirmasi', draft(), context()), []);
  const both = validateStep('konfirmasi', draft({ pemohon: '', kontak: '12' }), context());
  assert.deepEqual(both.map((issue) => issue.field), ['pemohon', 'kontak']);
  assert.match(messages('konfirmasi', draft({ kontak: '' }), context())[0], /^kontak: Nomor WhatsApp wajib diisi/);
});

test('the earliest unfinished step is the one to go back to', () => {
  assert.equal(firstInvalidStep(draft(), context()), null);
  assert.equal(firstInvalidStep(draft({ kontak: '' }), context()), 'konfirmasi');
  assert.equal(firstInvalidStep(draft({ jamMulai: '' }), context()), 'acara');
  assert.equal(firstInvalidStep(draft({ kegiatan: '', jamMulai: '', kontak: '' }), context()), 'acara');
  assert.equal(firstInvalidStep(draft(), context({ conflictCount: 1 })), 'tempat');
});

test('a time box accepts only digits and puts the ":" in by itself', () => {
  assert.equal(maskTimeInput('0930'), '09:30');
  assert.equal(maskTimeInput('09:30'), '09:30', 'typing the colon is harmless');
  assert.equal(maskTimeInput('9'), '09', 'a lone 3-9 can only be the hour');
  assert.equal(maskTimeInput('1'), '1', 'a lone 0-2 may still grow into 10-23');
  assert.equal(maskTimeInput('093'), '09:3');
  assert.equal(maskTimeInput('abc'), '');
  assert.equal(maskTimeInput('12345'), '12:34', 'nothing past HH:MM');
});

test('a time box never holds an impossible time', () => {
  assert.equal(maskTimeInput('2599'), '23:59');
  assert.equal(maskTimeInput('99'), '23');
  assert.equal(maskTimeInput('1075'), '10:59');
  assert.equal(maskTimeInput('0860'), '08:59');
  for (const raw of ['', '0', '08', '08:0', '08:00', '2359', '9999', '  7 : 5 ']) {
    const once = maskTimeInput(raw);
    assert.equal(maskTimeInput(once), once, `idempotent for "${raw}"`);
  }
});

test('leaving a half-typed time box completes it', () => {
  assert.equal(completeTime('8'), '08:00');
  assert.equal(completeTime('08'), '08:00');
  assert.equal(completeTime('08:3'), '08:30');
  assert.equal(completeTime('08:30'), '08:30');
  assert.equal(completeTime(''), '');
});

test('the date starts as tomorrow on the campus clock', () => {
  assert.equal(defaultReservationDate('2026-09-19'), '2026-09-20');
  assert.equal(defaultReservationDate('2026-12-31'), '2027-01-01');
  assert.equal(defaultReservationDate('2026-02-28'), '2026-03-01');
  assert.equal(defaultReservationDate(''), '', 'clock not known yet');
  assert.equal(defaultReservationDate('bukan tanggal'), '');
});

test('durations read the way people say them', () => {
  assert.equal(durationLabel('08:00', '10:00'), '2 jam');
  assert.equal(durationLabel('08:00', '09:30'), '1 jam 30 menit');
  assert.equal(durationLabel('08:00', '08:45'), '45 menit');
  assert.equal(durationLabel('10:00', '08:00'), null);
  assert.equal(durationLabel('', '08:00'), null);
});

test('the date reads in Indonesian, and a bad date is left as typed', () => {
  assert.match(formatReservationDate('2026-10-01'), /2026/);
  assert.equal(formatReservationDate('bukan tanggal'), 'bukan tanggal');
});

test('a building with exactly one bookable room can be picked for the user', () => {
  assert.equal(soleBookableRoom(BUILDING)?.nama, 'Meeting Room 1');
  assert.equal(soleBookableRoom({ ...BUILDING, ruanganList: [ROOM, { ...ROOM, nama: 'Meeting Room 3' }] }), undefined);
  assert.equal(soleBookableRoom({ ...BUILDING, ruanganList: [ROOM_IN_MAINTENANCE] }), undefined);
  assert.equal(soleBookableRoom({ ...BUILDING, ruanganList: [] }), undefined);
  assert.equal(soleBookableRoom(undefined), undefined);
});

const NOW = new Date('2026-09-21T03:00:00Z');
const SAVED: SavedDraft = {
  step: 1,
  kegiatan: 'Rapat Koordinasi',
  waktuInput: '2026-10-01',
  jamMulai: '08:00',
  jamSelesai: '10:00',
  gedungId: 'GDG-03',
  ruangan: 'Meeting Room 1',
  quantities: { 'Mic Wireless Shure SM58 Duo Set': 2 },
};
const stored = (overrides: Record<string, unknown> = {}) =>
  JSON.stringify({ ...JSON.parse(serializeDraft(SAVED, NOW)), ...overrides });

test('a half-filled form is saved and comes back exactly as left', () => {
  assert.deepEqual(parseSavedDraft(serializeDraft(SAVED, NOW), NOW), SAVED);
  // The date is still the default (tomorrow) until the user picks one.
  const defaultDate = { ...SAVED, waktuInput: null };
  assert.deepEqual(parseSavedDraft(serializeDraft(defaultDate, NOW), NOW), defaultDate);
});

test('extra slots come back too, and damaged ones are dropped', () => {
  const withSlots: SavedDraft = { ...SAVED, extraSlots: [SLOT, { ...SLOT, ruangan: '', waktu: '', jamSelesai: '1' }] };
  assert.deepEqual(parseSavedDraft(serializeDraft(withSlots, NOW), NOW), withSlots);
  const damaged = [{ ...SLOT, gedungId: 5 }, { ...SLOT, jamMulai: 'abc' }, null, 'junk', { ...SLOT, waktu: '2026-13-45' }];
  assert.deepEqual(parseSavedDraft(stored({ extraSlots: damaged }), NOW)?.extraSlots, [{ ...SLOT, waktu: '' }]);
  assert.equal(parseSavedDraft(stored({ extraSlots: 'junk' }), NOW)?.extraSlots, undefined);
  assert.equal(parseSavedDraft(stored({ extraSlots: Array(50).fill(SLOT) }), NOW)?.extraSlots?.length, 29);
});

test('only what was entered is kept, never a phone number', () => {
  const keys = Object.keys(JSON.parse(serializeDraft(SAVED, NOW))).sort();
  assert.deepEqual(keys, ['gedungId', 'jamMulai', 'jamSelesai', 'kegiatan', 'quantities', 'ruangan', 'savedAt', 'step', 'v', 'waktuInput']);
});

test('a draft older than a week, or from the future, is dropped', () => {
  const day = 24 * 60 * 60 * 1000;
  assert.notEqual(parseSavedDraft(serializeDraft(SAVED, new Date(NOW.getTime() - 6 * day)), NOW), null);
  assert.equal(parseSavedDraft(serializeDraft(SAVED, new Date(NOW.getTime() - 8 * day)), NOW), null);
  assert.equal(parseSavedDraft(serializeDraft(SAVED, new Date(NOW.getTime() + day)), NOW), null);
});

test('a damaged or unknown entry counts as no draft', () => {
  for (const raw of [null, '', 'not json', '{}', '[]', '"text"', '42', stored({ v: 2 }), stored({ savedAt: 'yesterday' })]) {
    assert.equal(parseSavedDraft(raw, NOW), null, String(raw));
  }
  for (const bad of [{ kegiatan: 5 }, { kegiatan: 'x'.repeat(151) }, { jamMulai: 'abc' }, { jamSelesai: '12:345' }, { gedungId: null }, { ruangan: {} }]) {
    assert.equal(parseSavedDraft(stored(bad), NOW), null, JSON.stringify(bad));
  }
});

test('odd values are cleaned up rather than trusted', () => {
  const cleaned = parseSavedDraft(
    stored({
      step: 9,
      waktuInput: '2026-13-45',
      quantities: { Kursi: 3, Negatif: -1, Pecahan: 1.5, Teks: 'dua', Besar: 1_000_000 },
    }),
    NOW,
  );
  assert.equal(cleaned?.step, 0, 'a step that does not exist');
  assert.equal(cleaned?.waktuInput, null, 'not a real date');
  assert.deepEqual(cleaned?.quantities, { Kursi: 3 });
  assert.equal(parseSavedDraft(stored({ step: 2 }), NOW)?.step, 2);
});

test('a form with nothing entered is not worth keeping', () => {
  const blank: SavedDraft = { step: 0, kegiatan: '  ', waktuInput: null, jamMulai: '', jamSelesai: '', gedungId: '', ruangan: '', quantities: {} };
  assert.equal(isBlankDraft(blank), true);
  assert.equal(isBlankDraft({ ...blank, waktuInput: '' }), true, 'a cleared date is not an entry');
  assert.equal(isBlankDraft({ ...blank, quantities: { Kursi: 0 } }), true);
  for (const filled of [{ kegiatan: 'Rapat' }, { waktuInput: '2026-10-01' }, { jamMulai: '0' }, { gedungId: 'GDG-01' }, { quantities: { Kursi: 2 } }]) {
    assert.equal(isBlankDraft({ ...blank, ...filled }), false, JSON.stringify(filled));
  }
  assert.equal(parseSavedDraft(serializeDraft(blank, NOW), NOW), null);
});

test('quantities stay within stock, and big stocks move in tens', () => {
  assert.equal(clampQuantity(5, 3), 3);
  assert.equal(clampQuantity(-2, 3), 0);
  assert.equal(clampQuantity(2.9, 5), 2);
  assert.equal(clampQuantity(Number.NaN, 5), 0);
  assert.equal(stepperIncrement(10), 1);
  assert.equal(stepperIncrement(30), 1);
  assert.equal(stepperIncrement(31), 10);
  assert.equal(stepperIncrement(500), 10);
});

test('phone numbers: digits, spaces and + ( ) -, between 8 and 15 digits', () => {
  assert.equal(contactNumberError('0812-3456-7890'), null);
  assert.equal(contactNumberError('+62 812 3456 7890'), null);
  assert.equal(contactNumberError('081234567890'), null);
  assert.match(contactNumberError('') ?? '', /wajib diisi/);
  assert.match(contactNumberError('   ') ?? '', /wajib diisi/);
  assert.match(contactNumberError('123') ?? '', /tidak valid/);
  assert.match(contactNumberError('0812abc34567') ?? '', /tidak valid/);
  assert.match(contactNumberError('1234567890123456') ?? '', /tidak valid/, '16 digits');
});

// Whatever masking rule is chosen for formatPhoneInput, these must keep holding.
test('phone masking keeps its contract for local numbers', () => {
  for (const raw of ['0812', '0812345', '081234567890', '0812-3456-7890', '0812 3456 7890', '0812345678901']) {
    const once = formatPhoneInput(raw);
    assert.equal(typeof once, 'string');
    assert.equal(formatPhoneInput(once), once, `idempotent for "${raw}"`);
    assert.equal(once.replace(/\D/g, ''), raw.replace(/\D/g, ''), `keeps every digit of "${raw}"`);
    assert.match(once, /^[0-9+()\-\s]*$/, `only allowed characters for "${raw}"`);
  }
  assert.equal(formatPhoneInput(''), '');
  assert.equal(contactNumberError(formatPhoneInput('081234567890')), null);
});

test('formatReservationDateRange formats single-day, same month, crossing months and years correctly', () => {
  // Same start and end date
  assert.equal(
    formatReservationDateRange('2026-10-01', '2026-10-01'),
    formatReservationDate('2026-10-01'),
  );

  // Same month
  assert.equal(
    formatReservationDateRange('2026-10-01', '2026-10-04'),
    'Kam, 1 Okt – Min, 4 Okt 2026 (4 hari)',
  );

  // Different month same year
  assert.equal(
    formatReservationDateRange('2026-10-30', '2026-11-02'),
    'Jum, 30 Okt – Sen, 2 Nov 2026 (4 hari)',
  );

  // Different year
  assert.equal(
    formatReservationDateRange('2026-12-30', '2027-01-02'),
    'Rab, 30 Des – Sab, 2 Jan 2027 (4 hari)',
  );

  // Fallback for null or invalid
  assert.equal(formatReservationDateRange('2026-10-01', null), formatReservationDate('2026-10-01'));
});

test('step 1 validates multi-day date range requirements when isMultiDay is true', () => {
  const baseMultiDay = draft({
    isMultiDay: true,
    waktu: '2026-10-01',
    waktuSelesai: '2026-10-03',
  });

  // Valid multi-day draft
  assert.deepEqual(validateStep('acara', baseMultiDay, context()), []);

  // Missing waktuSelesai
  assert.match(
    messages('acara', { ...baseMultiDay, waktuSelesai: '' }, context())[0],
    /^waktuSelesai: Pilih tanggal selesai/,
  );

  // waktuSelesai before waktu
  assert.match(
    messages('acara', { ...baseMultiDay, waktuSelesai: '2026-09-30' }, context())[0],
    /^waktuSelesai: Tanggal selesai harus setelah tanggal mulai/,
  );

  // Range exceeds 14 days
  assert.match(
    messages('acara', { ...baseMultiDay, waktuSelesai: '2026-10-20' }, context())[0],
    /^waktuSelesai: Rentang multi-hari maksimal 14 hari/,
  );
});

const MORNING: Hours = { jamMulai: '08:00', jamSelesai: '10:00' };
const AFTERNOON: Hours = { jamMulai: '13:00', jamSelesai: '15:30' };
const BLANK: Hours = { jamMulai: '', jamSelesai: '' };
const JAN = (day: number) => `2027-01-0${day}`;
/** What the rows show, as "3 08:00-10:00". */
const shown = (dates: string[], typed: Record<string, Hours>, fallback = BLANK) =>
  hoursPerDate(dates, typed, fallback).map((day) => `${Number(day.waktu.slice(-2))} ${day.jamMulai}-${day.jamSelesai}`);

test('every date of the range gets its own hours, starting from those of the single day', () => {
  assert.deepEqual(shown([JAN(3), JAN(4)], {}), ['3 -', '4 -']);
  assert.deepEqual(shown([JAN(3), JAN(4)], {}, MORNING), ['3 08:00-10:00', '4 08:00-10:00']);
  assert.deepEqual(shown([JAN(3), JAN(4)], { [JAN(4)]: AFTERNOON, [JAN(3)]: MORNING }), ['3 08:00-10:00', '4 13:00-15:30']);
  assert.deepEqual(shown([], { [JAN(3)]: MORNING }), []);
});

test('changing the range keeps the hours of the dates that stay', () => {
  const typed = { [JAN(3)]: MORNING, [JAN(4)]: AFTERNOON, [JAN(5)]: { jamMulai: '19:00', jamSelesai: '21:00' } };
  assert.deepEqual(shown([JAN(4), JAN(5)], typed), ['4 13:00-15:30', '5 19:00-21:00'], 'a later start');
  assert.deepEqual(shown([JAN(3), JAN(4)], typed), ['3 08:00-10:00', '4 13:00-15:30'], 'an earlier end');
  // A new date starts as a copy of the day before it, or of the first known day when there is none.
  assert.deepEqual(shown([JAN(2), JAN(3), JAN(4), JAN(5), JAN(6)], typed), [
    '2 08:00-10:00', '3 08:00-10:00', '4 13:00-15:30', '5 19:00-21:00', '6 19:00-21:00',
  ]);
  // Also for a date that only shows a copy: 4 January stays as it is when 3 January leaves the range.
  const onlyFirst = { [JAN(3)]: MORNING };
  assert.deepEqual(shown([JAN(3), JAN(4)], onlyFirst)[1], shown([JAN(4), JAN(5)], onlyFirst)[0]);
});

test('the first hours typed fill the open dates once, and later changes stay on their own date', () => {
  const dates = [JAN(3), JAN(4), JAN(5)];
  let typed: Record<string, Hours> = {};
  const type = (date: string, change: Partial<Hours>) => {
    typed = editHours(hoursPerDate(dates, typed, BLANK), typed, date, change);
    return shown(dates, typed);
  };
  assert.deepEqual(type(JAN(3), { jamMulai: '08:00' }), ['3 08:00-', '4 -', '5 -'], 'half a day is not copied');
  assert.deepEqual(type(JAN(3), { jamSelesai: '10:00' }), ['3 08:00-10:00', '4 08:00-10:00', '5 08:00-10:00']);
  assert.deepEqual(type(JAN(3), { jamMulai: '09:00' }), ['3 09:00-10:00', '4 08:00-10:00', '5 08:00-10:00']);
  assert.deepEqual(type(JAN(4), { jamSelesai: '12:00' }), ['3 09:00-10:00', '4 08:00-12:00', '5 08:00-10:00']);
  // A date that is emptied stays empty while it is retyped.
  type(JAN(4), { jamMulai: '' });
  assert.deepEqual(type(JAN(4), { jamSelesai: '' }), ['3 09:00-10:00', '4 -', '5 08:00-10:00']);
});

test('step 1 checks the hours of every date and says which date is wrong', () => {
  const several = (...days: Hours[]) => draft({
    isMultiDay: true,
    waktu: '2026-09-19',
    waktuSelesai: '2026-09-21',
    // Not used once every date has its own.
    jamMulai: '',
    jamSelesai: '',
    days: days.map((hours, index) => ({ waktu: addDays('2026-09-19', index), ...hours })),
  });
  const problems = (...days: Hours[]) => validateStep('acara', several(...days), context()).map(({ field, date, message }) => [field, date, message]);
  assert.deepEqual(problems(AFTERNOON, MORNING, AFTERNOON), []);
  assert.deepEqual(problems(MORNING, BLANK, { jamMulai: '10:00', jamSelesai: '09:00' }), [
    // It is 10:00 on 19 September, so only that day can be over already.
    ['jam', '2026-09-19', 'Jam ini sudah lewat hari ini.'],
    ['jam', '2026-09-20', 'Isi jam mulai dan jam selesai.'],
    ['jam', '2026-09-21', 'Jam selesai harus setelah jam mulai.'],
  ]);
});

test('the rows are labelled with a short day and date', () => {
  assert.equal(formatShortDate('2027-01-03'), 'Min, 3 Jan 2027');
  assert.equal(formatShortDate('2027-01-04'), 'Sen, 4 Jan 2027');
  assert.equal(formatShortDate('bukan-tanggal'), 'bukan-tanggal');
});

test('the hours per date are saved with the form, and damaged ones are dropped', () => {
  const several: SavedDraft = {
    ...SAVED, isMultiDay: true, waktuSelesai: '2026-10-02',
    jamPerHari: { '2026-10-01': MORNING, '2026-10-02': { jamMulai: '13:00', jamSelesai: '' } },
  };
  assert.deepEqual(parseSavedDraft(serializeDraft(several, NOW), NOW), several);
  const damaged = { '2026-10-01': MORNING, '2026-13-45': MORNING, '2026-10-03': { jamMulai: 'abc', jamSelesai: '' }, '2026-10-04': null, junk: 5 };
  assert.deepEqual(parseSavedDraft(stored({ jamPerHari: damaged }), NOW)?.jamPerHari, { '2026-10-01': MORNING });
  assert.equal(parseSavedDraft(stored({ jamPerHari: 'junk' }), NOW)?.jamPerHari, undefined);
  const blank: SavedDraft = { step: 0, kegiatan: '', waktuInput: null, jamMulai: '', jamSelesai: '', gedungId: '', ruangan: '', quantities: {} };
  assert.equal(isBlankDraft({ ...blank, jamPerHari: { '2026-10-01': BLANK } }), true);
  assert.equal(isBlankDraft({ ...blank, jamPerHari: { '2026-10-01': MORNING } }), false);
});

test('draft serialization and parsing preserves isMultiDay and waktuSelesaiInput', () => {
  const sampleDraft: SavedDraft = {
    step: 0,
    kegiatan: 'Pelatihan Multi-Hari',
    waktuInput: '2026-10-01',
    waktuSelesai: '2026-10-04',
    isMultiDay: true,
    jamMulai: '08:00',
    jamSelesai: '12:00',
    gedungId: 'GDG-03',
    ruangan: 'Meeting Room 1',
    quantities: {},
  };

  const serialized = serializeDraft(sampleDraft, new Date('2026-09-19T00:00:00Z'));
  const parsed = parseSavedDraft(serialized, new Date('2026-09-19T00:00:00Z'));

  assert.equal(parsed?.isMultiDay, true);
  assert.equal(parsed?.waktuInput, '2026-10-01');
  assert.equal(parsed?.waktuSelesai, '2026-10-04');
});

test('draft serialization and parsing preserves uploaded skFiles', () => {
  const sampleWithFiles: SavedDraft = {
    step: 0,
    kegiatan: 'Kegiatan Dengan Berkas',
    waktuInput: '2026-10-01',
    jamMulai: '09:00',
    jamSelesai: '11:00',
    gedungId: 'GDG-01',
    ruangan: 'Lapangan Utama',
    quantities: {},
    skFiles: [
      { name: 'Surat_SK.pdf', base64: 'data:application/pdf;base64,JVBERi0...', size: 10240 },
      { name: 'Lampiran.png', base64: 'data:image/png;base64,iVBORw0...', size: 20480 },
    ],
  };

  const serialized = serializeDraft(sampleWithFiles, new Date('2026-09-19T00:00:00Z'));
  const parsed = parseSavedDraft(serialized, new Date('2026-09-19T00:00:00Z'));

  assert.equal(parsed?.skFiles?.length, 2);
  assert.equal(parsed?.skFiles?.[0].name, 'Surat_SK.pdf');
  assert.equal(parsed?.skFiles?.[0].size, 10240);
  assert.equal(parsed?.skFiles?.[1].name, 'Lampiran.png');

  // isBlankDraft returns false when skFiles is present even if text fields are empty
  const onlyFiles: SavedDraft = {
    step: 0,
    kegiatan: '',
    waktuInput: null,
    jamMulai: '',
    jamSelesai: '',
    gedungId: '',
    ruangan: '',
    quantities: {},
    skFiles: [{ name: 'Surat_SK.pdf', base64: 'data:application/pdf;base64,JVBERi0...', size: 10240 }],
  };
  assert.equal(isBlankDraft(onlyFiles), false);
});

test('letter photos share what the PDFs leave of the room in one booking', () => {
  const photo = (kb: number) => ({ size: kb * 1024, isPhoto: true });
  const pdf = (kb: number) => ({ size: kb * 1024, isPhoto: false });
  const limits = (...files: Parameters<typeof suratByteLimits>[0]) =>
    suratByteLimits(files)?.map((bytes) => Math.round(bytes / 1024)) ?? null;

  assert.deepEqual(limits(photo(300), pdf(150), photo(250)), [300, 150, 250], 'nothing changes when everything fits');
  assert.deepEqual(limits(photo(900)), [700]);
  assert.deepEqual(limits(photo(500), photo(100), photo(450)), [300, 100, 300], 'a small photo leaves room for the others');
  assert.deepEqual(limits(pdf(400), photo(500), photo(500)), [400, 150, 150]);
  assert.equal(limits(pdf(400), pdf(301), photo(10)), null, 'a PDF cannot be made smaller');
  assert.deepEqual(limits(), []);

  const uneven = suratByteLimits([photo(999), photo(998), photo(997)])!;
  assert.ok(uneven.reduce((sum, bytes) => sum + bytes, 0) <= MAX_SURAT_BYTES);
});
