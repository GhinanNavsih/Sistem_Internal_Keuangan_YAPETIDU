import assert from 'node:assert/strict';
import test from 'node:test';
import { EMPLOYEE_ACTIVITY_PATHS } from './employeeActivities';
import {
  canExportAnnualTaxReport,
  getUserRoleLabel,
  isFinanceDashboardPath,
  isLoyalisAdminPath,
  LOYALIS_ADMIN_HOME_PATH,
} from './payroll/roles';
import { getRoleHomePath } from './roleHome';

test('each role lands on its own home page', () => {
  assert.equal(getRoleHomePath({ role: 'loyalis' }), '/employee/payslip');
  assert.equal(getRoleHomePath({ role: 'satker_head', permittedCategories: ['SATPAM'] }), '/dashboard/payroll/activity-review');
  // Without a reviewable category the review page would send it on to the rekap anyway.
  assert.equal(getRoleHomePath({ role: 'satker_head' }), '/dashboard/payroll/uraian/rekap-pekarya');
  assert.equal(getRoleHomePath({ role: 'satker_head_loyalis' }), '/dashboard/payroll/uraian/vakasi-karyawan');
  assert.equal(getRoleHomePath({ role: 'satker_finance_admin' }), '/dashboard/satker-finance');
  assert.equal(getRoleHomePath({ role: 'rector_finance' }), '/dashboard/satker-finance');
  assert.equal(getRoleHomePath({ role: 'loyalis_admin' }), LOYALIS_ADMIN_HOME_PATH);
  assert.equal(getRoleHomePath({ role: 'super_admin' }), '/dashboard/payroll');
  assert.equal(getRoleHomePath({ role: 'finance_verifier' }), '/dashboard/payroll');
});

test('a Kepala SatKer lands on the first page Super Admin switched on', () => {
  assert.equal(
    getRoleHomePath({ role: 'satker_head_loyalis', allowedPages: ['surat_menyurat'] }),
    '/dashboard/surat-menyurat',
  );
  assert.equal(
    getRoleHomePath({ role: 'satker_head', permittedCategories: ['KEBERSIHAN'], allowedPages: ['rekap_uraian'] }),
    '/dashboard/payroll/uraian/rekap-pekarya',
  );
});

test('Badan Keuangan can open payroll pages and Keuangan SatKer', () => {
  assert.equal(isFinanceDashboardPath(getRoleHomePath({ role: 'finance_verifier' })), true);
  for (const path of [
    '/dashboard',
    '/dashboard/payroll/master',
    '/dashboard/employees',
    '/dashboard/satker-finance',
    '/dashboard/payroll/koperasi',
    '/dashboard/payroll/simpan-pinjam',
    '/dashboard/payroll/activity-review',
    '/dashboard/pajak-tahunan',
    '/dashboard/payroll/uraian/rekap-pekarya',
    '/dashboard/payroll/uraian/presensi-loyalis-raw',
    '/dashboard/payroll/uraian/kjm',
  ]) assert.equal(isFinanceDashboardPath(path), true, path);

  for (const path of [
    '/dashboard/users',
    '/dashboard/surat-menyurat',
    '/dashboard/reservasi-ruang',
    '/dashboard/pemeriksaan-ruang',
    '/dashboard/payroll/facility-reports',
    '/dashboard/payroll/driver-journeys',
    '/dashboard/payroll/uraian/tugas',
    '/dashboard/payroll/uraian/simulasi-perjalanan',
    '/employee/payslip',
  ]) assert.equal(isFinanceDashboardPath(path), false, path);
});

test('honorer and ketua shift land on their own activity workflow', () => {
  assert.equal(
    getRoleHomePath({ role: 'honorer', permittedCategories: ['SOPIR'] }),
    EMPLOYEE_ACTIVITY_PATHS.sopir,
  );
  assert.equal(
    getRoleHomePath({ role: 'honorer', permittedCategories: ['KEBERSIHAN'] }),
    EMPLOYEE_ACTIVITY_PATHS.pekarya,
  );
  assert.equal(
    getRoleHomePath({ role: 'ketua_shift_satpam', permittedCategories: [] }),
    EMPLOYEE_ACTIVITY_PATHS.satpam,
  );
});

test('a retired role id lands where its successor does', () => {
  assert.equal(getRoleHomePath({ role: 'employee_admin' }), LOYALIS_ADMIN_HOME_PATH);
  assert.equal(getRoleHomePath({ role: 'loyalis_presence_admin' }), LOYALIS_ADMIN_HOME_PATH);
});

test('Admin Karyawan (loyalis_admin) is named so and may open Presensi Pekarya', () => {
  assert.equal(getUserRoleLabel('loyalis_admin'), 'Admin Karyawan');
  assert.equal(getUserRoleLabel('employee_admin'), 'Admin Karyawan');
  assert.equal(isLoyalisAdminPath('/dashboard/payroll/uraian/presensi-pekarya'), true);
  assert.equal(isLoyalisAdminPath('/dashboard/payroll/uraian/rekap-pekarya'), false);
  assert.equal(isLoyalisAdminPath('/dashboard/payroll/uraian/senam-pagi'), true);
});

test('a Karyawan Loyalis attached to a SatKer keeps the employee portal as landing home', () => {
  assert.equal(
    getRoleHomePath({ role: 'loyalis', satkerId: 'fst', allowedPages: ['surat_menyurat'] }),
    '/employee/payslip',
  );
});

test('only Super Admin and Badan Keuangan may export the annual tax report', () => {
  for (const role of ['super_admin', 'finance_verifier']) assert.equal(canExportAnnualTaxReport(role), true, role);
  for (const role of [
    'satker_head', 'satker_head_loyalis', 'loyalis_admin', 'honorer', 'loyalis', 'ketua_shift_satpam',
    'rector_finance', 'satker_finance_admin', 'employee', '', undefined, null,
  ]) assert.equal(canExportAnnualTaxReport(role), false, String(role));
});
