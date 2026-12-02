import test from 'node:test';
import assert from 'node:assert/strict';
import * as XLSX from 'xlsx';
import { calculateKjm, emptyKjmEdits, filterKjmCourses, groupKjmCourses, reviewKjm, type KjmCourse, type KjmEdits, type KjmEmployee } from './kjm';
import { buildKjmWorkbook, KJM_EXPORT_SHEET_NAMES } from './kjmExport';
import { parseKjmWorkbook } from './kjmWorkbook';
import { isPayableVakasiTambahan, vakasiApprovedEarningsForEmployee } from './vakasiTambahan';

const employee: KjmEmployee = { id: 'Loyalis_1', name: 'Test', nipy: '01123', active: true, type: 'Dosen', isDosen: true, education: 'S2-Sosial', role: 'Dosen' };
const rate = { degree: 'S2', group: 'Sosial', amount: 20000 };
const course: KjmCourse = { id: 'tetap_6', sheet: 'Tetap Asli', row: 6, lecturer: '01123-Test', nipy: '01123', program: 'PAI', code: 'MK1', name: 'Course', kelas: 'A', sks: 3, attendance: 16 };
const reviewed = (courses: KjmCourse[] = [course]): KjmEdits => ({ ...emptyKjmEdits(), consortiumReviewed: true,
  courses: Object.fromEntries(courses.map(item => [item.id, { consortium: false }])) });
test('regular Dosen obligation is 112, with only the non-Dosen jabatan reduction', () => {
  const r = calculateKjm(employee, 140, 0, rate);
  assert.equal(r.obligation, 112); assert.equal(r.total, 560000);
  assert.equal(calculateKjm({ ...employee, role: 'Dekan' }, 140, 0, rate).obligation, 84);
  assert.throws(() => calculateKjm({ ...employee, role: '' }, 140, 0, rate), /Jabatan/);
});
test('Kesehatan Dosen obligation is 4 SKS × 14 and excess starts above 56', () => {
  const e = { ...employee, education: 'S2-Kesehatan', role: 'Dosen' };
  const healthRate = { degree: 'S2', group: 'Kesehatan', amount: 37500 };
  const atObligation = calculateKjm(e, 56, 0, healthRate);
  assert.equal(atObligation.base, 56); assert.equal(atObligation.reduction, 0);
  assert.equal(atObligation.obligation, 56); assert.equal(atObligation.excess, 0); assert.equal(atObligation.total, 0);
  const overObligation = calculateKjm({ ...e, education: 'S3-kesehatan' }, 84, 0, healthRate);
  assert.equal(overObligation.obligation, 56); assert.equal(overObligation.excess, 28); assert.equal(overObligation.total, 1050000);
});
test('Keluarga has no obligation but is capped at 252', () => {
  const r = calculateKjm({ ...employee, type: 'Keluarga', role: '' }, 300, 0, rate);
  assert.equal(r.base, 0); assert.equal(r.reduction, 0); assert.equal(r.cap, 252); assert.equal(r.total, 5040000);
});
test('Admin with isDosen false has zero obligation and a fixed cap of 126', () => {
  const e = { ...employee, type: 'Admin', isDosen: false, role: 'Staf' };
  const result = calculateKjm(e, 200, 0, rate);
  assert.equal(result.cap, 126);
  assert.equal(result.excess, 126);
  assert.equal(result.obligation, 0);
  assert.equal(result.reduction, 0);
  assert.equal(calculateKjm(e, 100, 0, rate).excess, 100);
});
test('consortium takes priority inside counted excess, never exceeds total', () => {
  const r = calculateKjm(employee, 140, 60, rate);
  assert.equal(r.excess, 88); assert.equal(r.consortiumExcess, 60); assert.equal(r.regularExcess, 28);
  assert.equal(r.total, 2060000);
  const c = calculateKjm(employee, 0, 180, rate);
  assert.equal(c.regularExcess, 0); assert.equal(c.consortiumExcess, 68);
  assert.equal(calculateKjm(employee, 40, 0, rate).total, 0);
});
test('cap attendance before SKS weighting; preserve explicit zero correction', () => {
  const e = { ...employee, type: 'Keluarga' };
  assert.equal(reviewKjm([course], reviewed(), [e], [rate], '2026-09').results[0].regular, 42);
  const edits = reviewed(); edits.courses[course.id] = { ...edits.courses[course.id], attendance: 0, reason: 'Tidak diakui' };
  const r = reviewKjm([course], edits, [e], [rate], '2026-09');
  assert.equal(r.results[0].total, 0); assert.equal(r.issues.length, 0);
  assert.equal(course.attendance, 16);
});
test('an unchecked or missing consortium flag defaults to regular teaching', () => {
  const e = { ...employee, type: 'Keluarga' as const };
  const r = reviewKjm([course], { ...emptyKjmEdits(), consortiumReviewed: true }, [e], [rate], '2026-09');
  assert.equal(r.issues.length, 0); assert.equal(r.results[0].regular, 42); assert.equal(r.results[0].consortium, 0);
});
test('unmatched and duplicate NIPY cannot silently map; inactive cannot be reassigned', () => {
  assert.match(reviewKjm([course], reviewed(), [], [rate], '2026-09').issues.join(), /pilih pegawai/);
  assert.match(reviewKjm([course], reviewed(), [employee, { ...employee, id: 'Loyalis_2' }], [rate], '2026-09').issues.join(), /pilih pegawai/);
  const edits = reviewed(); edits.lecturers[course.lecturer] = { employeeId: 'Loyalis_2', reason: 'Mapping' };
  const r = reviewKjm([course], edits, [{ ...employee, active: false }, { ...employee, id: 'Loyalis_2', nipy: '999' }], [rate], '2026-09');
  assert.equal(r.results.length, 0); assert.match(r.ignored[0], /Non-Aktif/);
});
test('rate and attendance can be overridden without a reason; Khusus has no guessed rate', () => {
  const e = { ...employee, education: 'Khusus' };
  const edits = reviewed();
  assert.match(reviewKjm([course], edits, [e], [rate], '2026-09').issues.join(), /matrix/);
  edits.lecturers[course.lecturer] = { rateKey: 'S2-Sosial' };
  edits.courses[course.id] = { ...edits.courses[course.id], attendance: 14 };
  assert.equal(reviewKjm([course], edits, [e], [rate], '2026-09').issues.length, 0);
});
test('duplicate courses across sheets block approval until excluded', () => {
  const other = { ...course, id: 'kontrak_9', sheet: 'Kontrak Asli', row: 9 };
  const edits = reviewed([course, other]);
  assert.match(reviewKjm([course, other], edits, [employee], [rate], '2026-09').issues.join(), /duplikat/);
  edits.courses[other.id] = { ...edits.courses[other.id], exclude: true, reason: 'Duplikat sumber' };
  assert.equal(reviewKjm([course, other], edits, [employee], [rate], '2026-09').issues.length, 0);
});
test('review confirmation and lecturer eligibility are mandatory', () => {
  assert.match(reviewKjm([course], emptyKjmEdits(), [employee], [rate], '2026-09').issues.join(), /Konfirmasi/);
  assert.match(reviewKjm([course], reviewed(), [{ ...employee, isDosen: false }], [rate], '2026-09').issues.join(), /isDosen/);
});
test('course classification groups classes by program and code', () => {
  const otherClass = { ...course, id: 'tetap_7', name: 'Course (kelas lain)', kelas: 'B' };
  const groups = groupKjmCourses([course, otherClass]);
  assert.equal(groups.length, 1); assert.deepEqual(groups[0].courseIds, [course.id, otherClass.id]);
  assert.deepEqual(groups[0].classes, ['A', 'B']);
});
test('raw parser propagates lecturer context and ignores derived sheets', () => {
  const w = XLSX.utils.book_new();
  for (const name of ['Kontrak Asli', 'Tetap asli']) XLSX.utils.book_append_sheet(w, XLSX.utils.aoa_to_sheet([
    ['Program Studi PAI'], ['#', 'Kode MK', 'Nama Mata Kuliah', 'SKS', 'Kelas', 'Hadir'], ['01123-Test'], [1, 'MK1', 'Course', 3, '1A', 16, 48, 'WRONG DOSEN'],
  ]), name);
  XLSX.utils.book_append_sheet(w, XLSX.utils.aoa_to_sheet([['do not use', 999999999]]), 'Dosen Rekap');
  const r = parseKjmWorkbook(XLSX.write(w, { type: 'buffer', bookType: 'xlsx' }));
  assert.equal(r.length, 2); assert.equal(r[0].nipy, '01123'); assert.equal(r[0].lecturer, '01123-Test'); assert.equal(r[0].attendance, 16);
});
test('raw parser parses latest format with Program Studi column', () => {
  const w = XLSX.utils.book_new();
  for (const name of ['Kontrak Asli', 'Tetap Asli']) XLSX.utils.book_append_sheet(w, XLSX.utils.aoa_to_sheet([
    ['Detail Rekap Kehadiran Dosen'],
    ['01 Maret 2026 s.d 31 Agustus 2026'],
    ['Program Studi '],
    ['#', 'Program Studi', 'Kode MK', 'Nama Mata Kuliah', 'SKS', 'Kelas', 'Hadir', 'SKS*Hadir'],
    ['12011116316-Achmat Rosid S.Kom., M.Kom'],
    [1, 'Administrasi Bisnis', '31WP19017', 'SISTEM INFORMASI MANAJEMEN', 3, '4A1', 10, 30],
  ]), name);
  const r = parseKjmWorkbook(XLSX.write(w, { type: 'buffer', bookType: 'xlsx' }));
  assert.equal(r.length, 2);
  assert.equal(r[0].nipy, '12011116316');
  assert.equal(r[0].lecturer, '12011116316-Achmat Rosid S.Kom., M.Kom');
  assert.equal(r[0].program, 'Administrasi Bisnis');
  assert.equal(r[0].code, '31WP19017');
  assert.equal(r[0].name, 'SISTEM INFORMASI MANAJEMEN');
  assert.equal(r[0].sks, 3);
  assert.equal(r[0].attendance, 10);
});
function siaKadWorkbook(attendance: number | string) {
  const w = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(w, XLSX.utils.aoa_to_sheet([
    ['DETAIL PRESENSI MENGAJAR DOSEN PER MATA KULIAH'],
    ['Semester / Tahun: 20252'],
    [],
    ['No', 'NIPY', 'Nama Dosen Pengajar', 'Program Studi', 'Kode MK', 'Nama Mata Kuliah', 'Kelas', 'SKS',
      'Jumlah Mahasiswa', 'Jumlah Hadir (Pertemuan)', 'SKS * Hadir', 'Nomor Rekening'],
    [1, '01234567890', 'Dosen A', 'PAI', 'MK1', 'Praktik', '4A', 3, 20, 32, 96, '12345'],
    [],
    [2, 1234567890, 'Dosen A', 'PAI', 'MK1', 'Praktik', 4, 3, 25, attendance, 99, '12345'],
  ]), 'KJM');
  XLSX.utils.book_append_sheet(w, XLSX.utils.aoa_to_sheet([['Ringkasan']]), 'Dosen Rekap');
  return XLSX.write(w, { type: 'buffer', bookType: 'xlsx' });
}

test('SIAKAD KJM export preserves source rows and uses meetings instead of weighted hours', () => {
  const courses = parseKjmWorkbook(siaKadWorkbook(0));
  assert.deepEqual(courses, [
    { id: 'kjm_5', sheet: 'KJM', row: 5, lecturer: '01234567890-Dosen A', nipy: '01234567890',
      program: 'PAI', code: 'MK1', name: 'Praktik', kelas: '4A', sks: 3, attendance: 32 },
    { id: 'kjm_7', sheet: 'KJM', row: 7, lecturer: '1234567890-Dosen A', nipy: '1234567890',
      nipyMayHaveLostLeadingZero: true, program: 'PAI', code: 'MK1', name: 'Praktik', kelas: '4', sks: 3, attendance: 0 },
  ]);
  assert.deepEqual(groupKjmCourses(filterKjmCourses(courses))[0].courseIds, ['kjm_5', 'kjm_7']);
  assert.throws(() => parseKjmWorkbook(siaKadWorkbook(' ')), /KJM:7: SKS\/hadir/);
});
test('numeric SIAKAD NIPY resolves either stored form and flags conflicting IDs', () => {
  const [, numeric] = parseKjmWorkbook(siaKadWorkbook(16));
  const employees = [{ ...employee, nipy: '01234567890' }, { ...employee, id: 'Loyalis_2', nipy: '1234567890' }];
  const review = (master: KjmEmployee[]) => reviewKjm([numeric], reviewed([numeric]), master, [rate], '2026-09');
  for (const match of employees) {
    const result = review([match]);
    assert.equal(result.assignments[numeric.lecturer], match.id);
    assert.equal(result.results[0].regular, 42);
  }
  const inactive = { ...employees[1], active: false };
  assert.deepEqual(review([inactive]).ignored, [`${numeric.lecturer}: Non-Aktif`]);
  const ambiguous = review([employees[0], inactive]);
  assert.equal(ambiguous.assignments[numeric.lecturer], undefined);
  assert.ok(ambiguous.issues.some(issue => issue.startsWith(numeric.lecturer)));
});
test('rekap excludes NERS, RPL, and Praktek/Praktik only from Tetap Asli', () => {
  const makeCourse = (id: string, sheet: string, changes: Partial<KjmCourse>): KjmCourse => ({ ...course, id, sheet, ...changes });
  const courses = [
    makeCourse('tetap_keep', 'Tetap Asli', { code: 'KEEP', program: 'PAI', kelas: 'A', name: 'Course', sks: 1, attendance: 14 }),
    makeCourse('tetap_ners', 'Tetap Asli', { code: 'NERS', program: 'ners', kelas: 'A', name: 'Course', sks: 1, attendance: 14 }),
    makeCourse('tetap_rpl', 'Tetap Asli', { code: 'RPL', program: 'PAI', kelas: '2rPl', name: 'Course', sks: 1, attendance: 14 }),
    makeCourse('tetap_praktek', 'Tetap Asli', { code: 'PRAKTEK', program: 'PAI', kelas: 'A', name: 'Praktek lapangan', sks: 1, attendance: 14 }),
    makeCourse('tetap_praktik', 'Tetap Asli', { code: 'PRAKTIK', program: 'PAI', kelas: 'A', name: 'Praktik lapangan', sks: 1, attendance: 14 }),
    makeCourse('kontrak_keep', 'Kontrak Asli', { code: 'KONTRAK', program: 'NERS', kelas: '1RPL', name: 'Praktik lapangan', sks: 1, attendance: 14 }),
  ];
  assert.deepEqual(filterKjmCourses(courses).map(item => item.id), ['tetap_keep', 'kontrak_keep']);
  const result = reviewKjm(courses, { ...emptyKjmEdits(), consortiumReviewed: true }, [employee], [rate], '2026-09');
  assert.equal(result.issues.length, 0); assert.equal(result.results[0].regular, 28);
});
test('KJM projection is payable only after approval and creates an itemized earning', () => {
  for (const status of [undefined, 'draft', 'voided']) assert.equal(isPayableVakasiTambahan({ sourceKind: 'kjm_import', status }), false);
  const event = { sourceKind: 'kjm_import', status: 'approved', eventName: 'Kelebihan Jam Mengajar 20251', eventWorkers: { Loyalis_1: { payGiven: 560000 } } };
  assert.equal(isPayableVakasiTambahan(event), true);
  assert.deepEqual(vakasiApprovedEarningsForEmployee([event], 'Loyalis_1'), [{ label: event.eventName, amount: 560000 }]);
});

test('buildKjmWorkbook generates 3 sheets matching the 3 KJM sections', () => {
  const mkCourse = (id: string, overrides: Partial<KjmCourse> = {}): KjmCourse => ({
    ...course,
    id,
    ...overrides,
  });
  const courses: KjmCourse[] = [
    mkCourse('tetap_6', { code: 'MK1', name: 'Matematika', kelas: 'A', sks: 3, attendance: 16 }),
    mkCourse('tetap_7', { row: 7, code: 'MK1', name: 'Matematika', kelas: 'B', sks: 3, attendance: 12 }),
    mkCourse('tetap_8', { row: 8, code: 'MK2', name: 'Konsorsium Etika', kelas: 'A', sks: 2, attendance: 10 }),
    mkCourse('tetap_9', { row: 9, program: 'NERS', code: 'MK3', name: 'Keperawatan', kelas: 'A', sks: 2, attendance: 14 }),
    mkCourse('tetap_10', {
      row: 10,
      lecturer: '99999-NonAktif',
      nipy: '99999',
      code: 'MK4',
      name: 'Arsip',
      kelas: 'A',
      sks: 2,
      attendance: 10,
    }),
  ];
  const inactiveEmployee: KjmEmployee = {
    ...employee,
    id: 'Loyalis_Inactive',
    name: 'NonAktif',
    nipy: '99999',
    active: false,
  };
  const edits: KjmEdits = {
    consortiumReviewed: true,
    lecturers: {
      [course.lecturer]: { reason: 'Sesuai SK' },
    },
    courses: {
      tetap_6: { consortium: false, attendance: 15 },
      tetap_7: { consortium: false, exclude: true },
      tetap_8: { consortium: true },
    },
  };
  const employees = [employee, inactiveEmployee];
  const rev = reviewKjm(courses, edits, employees, [rate], '2026-09');
  const { workbook, filename } = buildKjmWorkbook({
    draft: {
      fileName: 'KJM 20252 REVISI JANUARI (1).xlsx',
      period: '2026-09',
      semester: '2025/2',
      status: 'draft',
      courses,
      rateVersion: 'v1',
    },
    edits,
    review: rev,
    employees,
    rateVersion: 'v2',
  });

  assert.equal(filename, 'KJM_2026-09_Sem_2025-2_KJM_20252_REVISI_JANUARI_1.xlsx');
  assert.deepEqual(workbook.SheetNames, [...KJM_EXPORT_SHEET_NAMES]);
  assert.ok(workbook.SheetNames.every(name => name.length <= 31));

  // Verify round-trip XLSX write/read
  const parsed = XLSX.read(XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }), { type: 'buffer' });
  assert.deepEqual(parsed.SheetNames, [...KJM_EXPORT_SHEET_NAMES]);

  const sheet1 = XLSX.utils.sheet_to_json<unknown[]>(parsed.Sheets[KJM_EXPORT_SHEET_NAMES[0]], { header: 1, defval: '' });
  assert.equal(sheet1[2][0], 'Konfirmasi pemeriksaan Reguler/Konsorsium: Sudah dikonfirmasi');
  // 3 visible groups: MK1 (tetap_6+tetap_7), MK2 (tetap_8), MK4 (tetap_10); NERS (tetap_9) is filtered out
  assert.equal(sheet1[4][1], 'Program Studi');
  assert.equal(sheet1[5][2], 'MK1');
  assert.equal(sheet1[5][4], 'A, B');
  assert.equal(sheet1[5][6], 2);
  assert.equal(sheet1[5][8], 'Tidak');
  assert.equal(sheet1[5][9], 'Sebagian');
  assert.equal(sheet1[6][2], 'MK2');
  assert.equal(sheet1[6][7], 'Konsorsium');
  assert.equal(sheet1[6][8], 'Ya');

  const sheet2 = XLSX.utils.sheet_to_json<unknown[]>(parsed.Sheets[KJM_EXPORT_SHEET_NAMES[1]], { header: 1, defval: '' });
  assert.match(String(sheet2[2][0]), /4 baris · 2 identitas sumber · 1 baris dikecualikan otomatis dari Tetap Asli/);
  assert.equal(sheet2[5][2], '01123');
  assert.equal(sheet2[5][19], 16); // Hadir Asli
  assert.equal(sheet2[5][20], 15); // Hadir Dikoreksi
  assert.equal(sheet2[5][21], 42); // SKS * min(15, 14)
  assert.equal(sheet2[6][21], 0);  // Excluded course -> 0
  assert.equal(sheet2[6][23], 'Ya');
  assert.equal(sheet2[7][22], 'Konsorsium');
  assert.equal(sheet2[8][3], 'Diabaikan: Non-Aktif');
  assert.equal(sheet2[9][1], 'TOTAL SKS × DIAKUI');
  assert.equal(sheet2[9][21], 62); // 42 + 0 + 20 + 0

  const sheet3 = XLSX.utils.sheet_to_json<unknown[]>(parsed.Sheets[KJM_EXPORT_SHEET_NAMES[2]], { header: 1, defval: '' });
  assert.match(String(sheet3[2][0]), /Matrix: v2/);
  assert.equal(sheet3[5][1], '01123');
  assert.equal(sheet3[5][6], 42); // Jam Reguler
  assert.equal(sheet3[5][7], 20); // Jam Konsorsium
  assert.equal(sheet3[5][8], 62); // Total Jam Dihitung
  assert.equal(sheet3[5][20], rev.total);
  assert.equal(sheet3[6][2], 'TOTAL');
  assert.equal(sheet3[6][20], rev.total);
  assert.equal(sheet3[8][0], 'IDENTITAS DIABAIKAN (1)');
  assert.equal(sheet3[9][1], '99999-NonAktif: Non-Aktif');
});
