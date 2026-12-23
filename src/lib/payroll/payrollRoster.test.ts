import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildPayrollRoster,
  hasStartedByPayrollPeriod,
  isPayrollEmployeeEligible,
  missingPayrollRosterEntries,
} from './payrollRoster';

test('payroll eligibility uses the same strict rules for Pekarya and Loyalis', () => {
  assert.equal(
    isPayrollEmployeeEligible('Employees_BlueCollar', {
      employment: { status: 'active' },
      flags: { isActive: true, isPayrollEligible: true },
    }),
    true,
  );
  assert.equal(
    isPayrollEmployeeEligible('Employees_BlueCollar', {
      employment: { status: 'inactive' },
      flags: { isActive: true, isPayrollEligible: true },
    }),
    false,
  );
  assert.equal(
    isPayrollEmployeeEligible('Employees_BlueCollar', {
      employment: { status: 'active' },
      flags: { isPayrollEligible: false },
    }),
    false,
  );
  assert.equal(
    isPayrollEmployeeEligible('Employees_Loyalis', {
      personal_info: { status: 'AKTIF' },
    }),
    true,
  );
  assert.equal(
    isPayrollEmployeeEligible('Employees_Loyalis', {
      personal_info: { status: 'NONAKTIF' },
    }),
    false,
  );
});

test('roster coverage exposes missing slips and duplicate employee ids', () => {
  const roster = buildPayrollRoster(
    [
      {
        id: 'shared-id',
        data: {
          name: 'Pekarya Satu',
          employment: { status: 'active' },
          flags: { isActive: true, isPayrollEligible: true },
        },
      },
      {
        id: 'inactive',
        data: {
          name: 'Tidak Aktif',
          employment: { status: 'inactive' },
          flags: { isActive: true, isPayrollEligible: true },
        },
      },
    ],
    [
      {
        id: 'shared-id',
        data: { personal_info: { name: 'Loyalis Satu', status: 'AKTIF' } },
      },
      {
        id: 'loyalis-2',
        data: { personal_info: { name: 'Loyalis Dua', status: 'AKTIF' } },
      },
    ],
  );

  assert.deepEqual(roster.duplicateEmployeeIds, ['shared-id']);
  assert.deepEqual(
    missingPayrollRosterEntries(
      roster.entries,
      new Set(['shared-id']),
    ).map((entry) => entry.employeeId),
    ['loyalis-2'],
  );
});

test('a converted Pekarya\'s Loyalis record joins the roster only from the switch month', () => {
  const blue = [
    {
      id: 'BC_012',
      data: {
        name: 'Ahmad Fauzi',
        employment: { status: 'inactive' },
        flags: { isActive: false, isPayrollEligible: false },
        conversion: { toEmployeeId: 'Loyalis_046', effectivePeriod: '2026-10' },
      },
    },
  ];
  const loyalis = [
    {
      id: 'Loyalis_046',
      data: {
        personal_info: { name: 'Ahmad Fauzi', status: 'AKTIF' },
        conversion: { fromEmployeeId: 'BC_012', effectivePeriod: '2026-10' },
      },
    },
  ];
  assert.deepEqual(
    buildPayrollRoster(blue, loyalis, '2026-09').entries.map((entry) => entry.employeeId),
    [],
  );
  assert.deepEqual(
    buildPayrollRoster(blue, loyalis, '2026-10').entries.map((entry) => entry.employeeId),
    ['Loyalis_046'],
  );
  assert.deepEqual(
    buildPayrollRoster(blue, loyalis).entries.map((entry) => entry.employeeId),
    ['Loyalis_046'],
  );
  assert.equal(
    isPayrollEmployeeEligible('Employees_Loyalis', loyalis[0].data, '2026-09'),
    false,
  );
});

test('an employee joins the roster from the month of Mulai Kerja', () => {
  const loyalis = (date_of_hire: unknown) => ({
    personal_info: { name: 'Pegawai Baru', status: 'AKTIF' },
    employment_profile: { date_of_hire },
  });
  const pekarya = {
    name: 'Pekarya Baru',
    employment: { status: 'active', startDate: '2026-02-21' },
    flags: { isActive: true, isPayrollEligible: true },
  };
  assert.deepEqual(
    buildPayrollRoster([{ id: 'BC_1', data: pekarya }], [], '2026-01').entries,
    [],
  );
  assert.equal(isPayrollEmployeeEligible('Employees_BlueCollar', pekarya, '2026-02'), true);
  assert.equal(isPayrollEmployeeEligible('Employees_BlueCollar', pekarya, '2026_01'), false);
  assert.equal(isPayrollEmployeeEligible('Employees_BlueCollar', pekarya), true);

  // 1 May in Jakarta, saved as midnight there or as midnight UTC.
  for (const saved of ['2026-04-30T17:00:00Z', '2026-05-01T00:00:00Z']) {
    const employee = loyalis({ toDate: () => new Date(saved) });
    assert.equal(isPayrollEmployeeEligible('Employees_Loyalis', employee, '2026-04'), false);
    assert.equal(isPayrollEmployeeEligible('Employees_Loyalis', employee, '2026-05'), true);
  }
});

test('a blank or unreadable Mulai Kerja never removes an employee', () => {
  for (const date_of_hire of [undefined, null, '', 'belum diisi', new Date(NaN)]) {
    assert.equal(
      hasStartedByPayrollPeriod('Employees_Loyalis', { employment_profile: { date_of_hire } }, '2026-01'),
      true,
    );
  }
});
