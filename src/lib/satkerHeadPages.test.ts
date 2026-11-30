import assert from 'node:assert/strict';
import test from 'node:test';
import {
  allowedSatkerHeadPages,
  allowedUraianTabs,
  canOpenSatkerHeadPage,
  firstAllowedUraianPage,
  isSatkerHeadPathAllowed,
  SATKER_HEAD_PAGE_KEYS,
  SATKER_HEAD_PAGES,
  satkerHeadHomePath,
  satkerHeadPageSummary,
  satkerHeadPagesFor,
  validateAllowedPages,
  visibleSatkerHeadPages,
} from './satkerHeadPages';

const loyalisHead = { role: 'satker_head_loyalis' as const };
const pekaryaHead = { role: 'satker_head' as const, permittedCategories: ['KEBERSIHAN'] };
const pekaryaHeadWithoutReview = { role: 'satker_head' as const, permittedCategories: ['PEKARYA'] };

test('every page key has exactly one catalog entry', () => {
  assert.deepEqual(SATKER_HEAD_PAGES.map((page) => page.key).sort(), [...SATKER_HEAD_PAGE_KEYS].sort());
});

test('an account without allowedPages keeps every page of its role', () => {
  assert.equal(allowedSatkerHeadPages(loyalisHead)?.length, 8);
  assert.equal(allowedSatkerHeadPages(pekaryaHead)?.length, 5);
  for (const path of [
    '/dashboard/payroll/uraian/vakasi-karyawan',
    '/dashboard/payroll/uraian/kegiatan-satker',
    '/dashboard/payroll/uraian/presensi-loyalis-raw',
    '/dashboard/payroll/uraian/simulasi-perjalanan',
    '/dashboard/simulasi-perjalanan',
    '/dashboard/satker-finance',
    '/dashboard/surat-menyurat',
    '/dashboard/reservasi-ruang',
    '/dashboard/interaksi-sosmed',
    '/dashboard/payroll/uraian',
  ]) assert.equal(isSatkerHeadPathAllowed(loyalisHead, path), true, path);
  for (const path of [
    '/dashboard/payroll/activity-review',
    '/dashboard/payroll/pekarya-dashboard',
    '/dashboard/payroll/uraian/presensi-pekarya',
    '/dashboard/payroll/uraian/rekap-pekarya',
    '/dashboard/payroll/uraian/spj-pekarya',
    '/dashboard/payroll/facility-reports',
    '/dashboard/payroll/driver-journeys',
  ]) assert.equal(isSatkerHeadPathAllowed(pekaryaHead, path), true, path);
});

test('each role stays out of the other role’s pages and the rest of the dashboard', () => {
  for (const path of ['/dashboard/payroll/activity-review', '/dashboard/payroll/uraian/rekap-pekarya', '/dashboard/payroll/uraian/kjm', '/dashboard/users']) {
    assert.equal(isSatkerHeadPathAllowed(loyalisHead, path), false, path);
  }
  for (const path of ['/dashboard/satker-finance', '/dashboard/payroll/uraian/vakasi-karyawan', '/dashboard/payroll']) {
    assert.equal(isSatkerHeadPathAllowed(pekaryaHead, path), false, path);
  }
});

test('roles that are not Kepala SatKer are never narrowed', () => {
  assert.equal(allowedSatkerHeadPages({ role: 'super_admin', allowedPages: [] }), null);
  assert.equal(canOpenSatkerHeadPage({ role: 'finance_verifier' }, 'keuangan_satker'), true);
  assert.equal(isSatkerHeadPathAllowed({ role: 'super_admin' }, '/dashboard/users'), true);
  assert.equal(allowedUraianTabs({ role: 'loyalis_admin' }), null);
});

test('a narrowed account opens only its ticked pages', () => {
  const secretary = { role: 'satker_head_loyalis', allowedPages: ['surat_menyurat', 'reservasi_ruang'] };
  assert.equal(canOpenSatkerHeadPage(secretary, 'surat_menyurat'), true);
  assert.equal(canOpenSatkerHeadPage(secretary, 'keuangan_satker'), false);
  assert.equal(isSatkerHeadPathAllowed(secretary, '/dashboard/surat-menyurat'), true);
  assert.equal(isSatkerHeadPathAllowed(secretary, '/dashboard/satker-finance'), false);
  assert.equal(isSatkerHeadPathAllowed(secretary, '/dashboard/payroll/uraian/vakasi-karyawan'), false);
  assert.deepEqual(allowedUraianTabs(secretary), []);
  assert.equal(firstAllowedUraianPage(secretary), null);
  assert.equal(satkerHeadHomePath(secretary), '/dashboard/surat-menyurat');
});

test('the landing page is the first allowed page, as before for legacy accounts', () => {
  assert.equal(satkerHeadHomePath(loyalisHead), '/dashboard/payroll/uraian/vakasi-karyawan');
  assert.equal(satkerHeadHomePath(pekaryaHead), '/dashboard/payroll/activity-review');
  assert.equal(
    satkerHeadHomePath({ role: 'satker_head_loyalis', allowedPages: ['interaksi_sosmed', 'kegiatan_satker'] }),
    '/dashboard/payroll/uraian/kegiatan-satker',
  );
});

test('a page needing a job category is not the landing page without it', () => {
  const driverLead = { role: 'satker_head', permittedCategories: ['SATPAM'], allowedPages: ['pre_otorisasi', 'rekap_uraian'] };
  assert.deepEqual(visibleSatkerHeadPages(driverLead)?.map((page) => page.key), ['rekap_uraian']);
  assert.equal(satkerHeadHomePath(driverLead), '/dashboard/payroll/uraian/rekap-pekarya');
  // The tick still lets the account through the guard; the page decides on the category.
  assert.equal(isSatkerHeadPathAllowed(driverLead, '/dashboard/payroll/driver-journeys'), true);
});

test('a Pekarya head without a review category lands on the rekap, as before', () => {
  assert.equal(satkerHeadHomePath(pekaryaHeadWithoutReview), '/dashboard/payroll/uraian/rekap-pekarya');
  assert.deepEqual(visibleSatkerHeadPages(pekaryaHeadWithoutReview)?.map((page) => page.key), ['rekap_uraian', 'presensi_pekarya']);
  assert.deepEqual(visibleSatkerHeadPages({ ...pekaryaHeadWithoutReview, allowedPages: ['review_kegiatan'] }), []);
});

test('uraian tabs follow the ticked pages', () => {
  assert.deepEqual(allowedUraianTabs(loyalisHead), ['vakasi_karyawan', 'kegiatan_satker', 'presensi_loyalis_raw', 'simulasi_perjalanan']);
  assert.deepEqual(allowedUraianTabs(pekaryaHead), ['presensi', 'kegiatan_spj', 'presensi_pekarya']);
  assert.equal(firstAllowedUraianPage(pekaryaHead)?.homePath, '/dashboard/payroll/uraian/rekap-pekarya');
  assert.deepEqual(allowedUraianTabs({ role: 'satker_head', allowedPages: ['presensi_pekarya'] }), ['presensi_pekarya']);
  assert.equal(
    firstAllowedUraianPage({ role: 'satker_head_loyalis', allowedPages: ['keuangan_satker', 'presensi_loyalis'] })?.homePath,
    '/dashboard/payroll/uraian/presensi-loyalis-raw',
  );
});

test('validateAllowedPages keeps the role’s pages, needs one, and clears the field for all', () => {
  assert.deepEqual(validateAllowedPages('satker_head_loyalis', ['surat_menyurat']), { ok: true, allowedPages: ['surat_menyurat'] });
  assert.deepEqual(
    validateAllowedPages('satker_head_loyalis', ['surat_menyurat', 'vakasi_karyawan', 'surat_menyurat']),
    { ok: true, allowedPages: ['vakasi_karyawan', 'surat_menyurat'] },
  );
  assert.deepEqual(
    validateAllowedPages('satker_head', satkerHeadPagesFor('satker_head').map((page) => page.key)),
    { ok: true, allowedPages: undefined },
  );
  assert.equal(validateAllowedPages('satker_head', []).ok, false);
  assert.equal(validateAllowedPages('satker_head', ['keuangan_satker']).ok, false);
  assert.equal(validateAllowedPages('satker_head', 'review_kegiatan').ok, false);
  assert.equal(validateAllowedPages('loyalis', ['surat_menyurat']).ok, false);
});

test('page summary for the account list', () => {
  assert.equal(satkerHeadPageSummary(loyalisHead), 'Semua halaman');
  assert.equal(satkerHeadPageSummary({ role: 'satker_head_loyalis', allowedPages: ['surat_menyurat'] }), '1 dari 8 halaman');
  assert.equal(satkerHeadPageSummary({ role: 'super_admin' }), null);
});
