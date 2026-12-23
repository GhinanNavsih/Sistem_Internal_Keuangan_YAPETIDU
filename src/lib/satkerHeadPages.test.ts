import assert from 'node:assert/strict';
import test from 'node:test';
import {
  allowedSatkerHeadPages,
  allowedUraianTabs,
  canOpenSatkerHeadPage,
  effectiveSatkerHeadRole,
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
  assert.equal(allowedSatkerHeadPages(loyalisHead)?.length, 7);
  assert.equal(allowedSatkerHeadPages(pekaryaHead)?.length, 6);
  for (const path of [
    '/dashboard/payroll/uraian/vakasi-karyawan',
    '/dashboard/payroll/uraian/kegiatan-satker',
    '/dashboard/payroll/uraian/simulasi-perjalanan',
    '/dashboard/simulasi-perjalanan',
    '/dashboard/satker-finance',
    '/dashboard/surat-menyurat',
    '/dashboard/reservasi-ruang',
    '/dashboard/interaksi-sosmed',
    '/dashboard/payroll/uraian',
  ]) assert.equal(isSatkerHeadPathAllowed(loyalisHead, path), true, path);
  assert.equal(isSatkerHeadPathAllowed(loyalisHead, '/dashboard/payroll/uraian/presensi-loyalis-raw'), false);
  for (const path of [
    '/dashboard/payroll/activity-review',
    '/dashboard/payroll/pekarya-dashboard',
    '/dashboard/payroll/uraian/presensi-pekarya',
    '/dashboard/payroll/uraian/rekap-pekarya',
    '/dashboard/payroll/uraian/spj-pekarya',
    '/dashboard/payroll/facility-reports',
    '/dashboard/payroll/driver-journeys',
    '/dashboard/kelola-reservasi',
  ]) assert.equal(isSatkerHeadPathAllowed(pekaryaHead, path), true, path);
});

test('each role stays out of the other role’s pages and the rest of the dashboard', () => {
  for (const path of ['/dashboard/payroll/activity-review', '/dashboard/payroll/uraian/rekap-pekarya', '/dashboard/payroll/uraian/kjm', '/dashboard/kelola-reservasi', '/dashboard/users']) {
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
  assert.deepEqual(visibleSatkerHeadPages(pekaryaHeadWithoutReview)?.map((page) => page.key), ['rekap_uraian', 'presensi_pekarya', 'kelola_reservasi']);
  assert.deepEqual(visibleSatkerHeadPages({ ...pekaryaHeadWithoutReview, allowedPages: ['review_kegiatan'] }), []);
});

test('uraian tabs follow the ticked pages', () => {
  assert.deepEqual(allowedUraianTabs(loyalisHead), ['vakasi_karyawan', 'kegiatan_satker', 'simulasi_perjalanan']);
  assert.deepEqual(allowedUraianTabs(pekaryaHead), ['presensi', 'kegiatan_spj', 'presensi_pekarya']);
  assert.equal(firstAllowedUraianPage(pekaryaHead)?.homePath, '/dashboard/payroll/uraian/rekap-pekarya');
  assert.deepEqual(allowedUraianTabs({ role: 'satker_head', allowedPages: ['presensi_pekarya'] }), ['presensi_pekarya']);
  assert.equal(
    firstAllowedUraianPage({ role: 'satker_head_loyalis', allowedPages: ['keuangan_satker', 'kegiatan_satker'] })?.homePath,
    '/dashboard/payroll/uraian/kegiatan-satker',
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
  assert.equal(satkerHeadPageSummary({ role: 'satker_head_loyalis', allowedPages: ['surat_menyurat'] }), '1 dari 7 halaman');
  assert.equal(satkerHeadPageSummary({ role: 'super_admin' }), null);
});

test('a Karyawan Loyalis attached to a SatKer gets the Kepala SatKer Loyalis page catalog; bare Loyalis does not', () => {
  assert.equal(effectiveSatkerHeadRole({ role: 'loyalis', satkerId: 'fst' }), 'satker_head_loyalis');
  assert.equal(effectiveSatkerHeadRole({ role: 'loyalis', satkerId: '' }), null);
  assert.equal(effectiveSatkerHeadRole({ role: 'loyalis' }), null);

  const member = {
    role: 'loyalis' as const,
    satkerId: 'fst',
    allowedPages: ['surat_menyurat', 'reservasi_ruang'],
  };
  assert.deepEqual(
    allowedSatkerHeadPages(member)?.map((page) => page.key),
    ['surat_menyurat', 'reservasi_ruang'],
  );
  assert.equal(canOpenSatkerHeadPage(member, 'surat_menyurat'), true);
  assert.equal(canOpenSatkerHeadPage(member, 'vakasi_karyawan'), false);
  assert.equal(satkerHeadHomePath(member), '/dashboard/surat-menyurat');
  assert.equal(isSatkerHeadPathAllowed(member, '/dashboard/reservasi-ruang'), true);
  assert.equal(isSatkerHeadPathAllowed(member, '/dashboard/keuangan-satker'), false);
  assert.equal(isSatkerHeadPathAllowed(member, '/dashboard/payroll/uraian/presensi-loyalis-raw'), false);
  assert.equal(satkerHeadPageSummary(member), '2 dari 7 halaman');

  assert.equal(allowedSatkerHeadPages({ role: 'loyalis' }), null);
  assert.equal(satkerHeadPageSummary({ role: 'loyalis' }), null);
  assert.equal(canOpenSatkerHeadPage({ role: 'loyalis' }, 'surat_menyurat'), true);
});
