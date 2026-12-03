import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isDepartmentAllowedForPekaryaCategories,
  normalizeAttendanceWorkbookRow,
} from './attendance';
import {
  buildLoyalisImportRows,
  buildMovedLoyalisPresenceEntry,
  mergeMovedLoyalisDailyLogs,
  type AttendanceManualLinkEntry,
  type LoyalisImportIdentity,
} from './loyalisImportRows';

function makeRow(overrides: Record<string, unknown>, rowNumber = 2, period = '2026-11') {
  return normalizeAttendanceWorkbookRow(
    {
      NIPY: '13011110002',
      Nama: 'Muhammad Wahyudi',
      Departemen: 'CS',
      Tanggal: '02-11-2026',
      'Jam kerja': 'MASUK',
      'Scan masuk': '07:15:00',
      'Scan pulang': '14:10:00',
      ...overrides,
    },
    rowNumber,
    period,
  );
}

const wahyudiIdentity: LoyalisImportIdentity = {
  employeeId: 'Loyalis_046',
  employeeCollection: 'Employees_Loyalis',
  name: 'Muhammad Wahyudi',
  nipy: '13011110002',
  active: true,
  eligibleInPeriod: true,
};

test('department permission mapping matches Pekarya SatKer categories', () => {
  assert.equal(isDepartmentAllowedForPekaryaCategories('CS', ['KEBERSIHAN']), true);
  assert.equal(isDepartmentAllowedForPekaryaCategories('cs', ['KEBERSIHAN_PONTI']), true);
  assert.equal(isDepartmentAllowedForPekaryaCategories('CS', ['SATPAM']), false);
  assert.equal(isDepartmentAllowedForPekaryaCategories('TEKNISI', ['TEKNISI']), true);
  assert.equal(isDepartmentAllowedForPekaryaCategories('SECURITY', ['SATPAM']), true);
  assert.equal(isDepartmentAllowedForPekaryaCategories('DRIVER', ['SOPIR']), true);
  assert.equal(isDepartmentAllowedForPekaryaCategories('Biro Umum', ['KEBERSIHAN']), false);
});

test('a CS row moved to Loyalis appears on Loyalis and matches even when pinned to an employeeId', () => {
  const rows = [
    makeRow({ Tanggal: '02-11-2026' }, 2),
    makeRow({ Tanggal: '03-11-2026' }, 3),
  ];

  // Without a manual link, Departemen CS stays out of Loyalis rows.
  assert.equal(buildLoyalisImportRows(rows, [wahyudiIdentity]).length, 0);

  // Moving the row to Loyalis with explicit employeeId includes it.
  const linkedMap = new Map<string, AttendanceManualLinkEntry>([
    [
      'nipy:13011110002',
      {
        system: 'loyalis',
        employeeId: 'Loyalis_046',
        employeeCollection: 'Employees_Loyalis',
        nipy: '13011110002',
        sourceNipy: '13011110002',
        sourceName: 'Muhammad Wahyudi',
      },
    ],
  ]);
  const movedLinked = buildLoyalisImportRows(rows, [wahyudiIdentity], linkedMap);
  assert.equal(movedLinked.length, 1);
  assert.equal(movedLinked[0].employeeId, 'Loyalis_046');
  assert.equal(movedLinked[0].movedFromPekarya, true);
  assert.deepEqual(
    movedLinked[0].dailyLogs.map((log) => log.Tanggal),
    ['02-11-2026', '03-11-2026'],
  );

  // Moving without picking an employeeId still resolves when NIPY matches Loyalis.
  const unlinkedMap = new Map<string, AttendanceManualLinkEntry>([
    [
      'nipy:13011110002',
      {
        system: 'loyalis',
        employeeId: '',
        employeeCollection: 'Employees_Loyalis',
        nipy: '',
        sourceNipy: '13011110002',
        sourceName: 'Muhammad Wahyudi',
      },
    ],
  ]);
  const movedAuto = buildLoyalisImportRows(rows, [wahyudiIdentity], unlinkedMap);
  assert.equal(movedAuto.length, 1);
  assert.equal(movedAuto[0].employeeId, 'Loyalis_046');
});

test('moved machine-PIN rows resolve to Loyalis without hijacking another worker sharing that short PIN', () => {
  const otherLoyalis: LoyalisImportIdentity = {
    employeeId: 'Loyalis_099',
    employeeCollection: 'Employees_Loyalis',
    name: 'Siti Aminah',
    nipy: '11011000099',
    active: true,
    eligibleInPeriod: true,
  };
  const rows = [
    makeRow({ NIPY: '', PIN: '42', Nama: 'Muhammad Wahyudi', Departemen: 'CS', Tanggal: '02-11-2026' }, 2),
    makeRow({ NIPY: '', PIN: '42', Nama: 'Siti Aminah', Departemen: 'Biro Umum', Tanggal: '02-11-2026' }, 3),
  ];
  const links = new Map<string, AttendanceManualLinkEntry>([
    [
      'nipy:42',
      {
        system: 'loyalis',
        employeeId: 'Loyalis_046',
        employeeCollection: 'Employees_Loyalis',
        nipy: '13011110002',
        sourceNipy: '42',
        sourceName: 'Muhammad Wahyudi',
      },
    ],
  ]);

  const result = buildLoyalisImportRows(rows, [wahyudiIdentity, otherLoyalis], links);
  assert.equal(result.length, 2);
  const wahyudi = result.find((entry) => entry.employeeId === 'Loyalis_046');
  const sitiUnmatched = result.find((entry) => entry.excelName === 'Siti Aminah');
  assert.ok(wahyudi);
  assert.equal(wahyudi.dailyLogs.length, 1);
  assert.ok(sitiUnmatched);
  assert.equal(sitiUnmatched.employeeId, null);

  // Moving the CS machine-PIN row unlinked also keeps both workers in separate unmatched buckets.
  const unlinkedPinLinks = new Map<string, AttendanceManualLinkEntry>([
    [
      'nipy:42',
      {
        system: 'loyalis',
        employeeId: '',
        employeeCollection: 'Employees_Loyalis',
        nipy: '',
        sourceNipy: '42',
        sourceName: 'Muhammad Wahyudi',
      },
    ],
  ]);
  const unlinkedResult = buildLoyalisImportRows(rows, [wahyudiIdentity, otherLoyalis], unlinkedPinLinks);
  assert.equal(unlinkedResult.length, 2);
  const wahyudiUnmatched = unlinkedResult.find((entry) => entry.excelName === 'Muhammad Wahyudi');
  const sitiSeparate = unlinkedResult.find((entry) => entry.excelName === 'Siti Aminah');
  assert.ok(wahyudiUnmatched && wahyudiUnmatched.movedFromPekarya === true);
  assert.ok(sitiSeparate && !sitiSeparate.movedFromPekarya);
});

test('mid-month department switch combines CS and Loyalis-department logs into one employee row', () => {
  const rows = [
    makeRow({ Departemen: 'CS', Tanggal: '02-11-2026' }, 2),
    makeRow({ Departemen: 'Biro Umum', Tanggal: '16-11-2026' }, 3),
  ];
  const links = new Map<string, AttendanceManualLinkEntry>([
    [
      'nipy:13011110002',
      {
        system: 'loyalis',
        employeeId: 'Loyalis_046',
        employeeCollection: 'Employees_Loyalis',
        nipy: '13011110002',
        sourceNipy: '13011110002',
        sourceName: 'Muhammad Wahyudi',
      },
    ],
  ]);
  const result = buildLoyalisImportRows(rows, [wahyudiIdentity], links);
  assert.equal(result.length, 1);
  assert.deepEqual(
    result[0].dailyLogs.map((log) => log.Tanggal),
    ['02-11-2026', '16-11-2026'],
  );
});

test('unrouted rows linked to a Pekarya worker are excluded from Loyalis rows', () => {
  const rows = [
    makeRow({ NIPY: '', PIN: '55', Nama: 'Tukang Kebun', Departemen: '', Tanggal: '02-11-2026' }, 2),
  ];
  const links = new Map<string, AttendanceManualLinkEntry>([
    [
      'nipy:55',
      {
        system: 'pekarya',
        employeeId: 'BC_010',
        employeeCollection: 'Employees_BlueCollar',
        nipy: '13010101010',
        sourceNipy: '55',
        sourceName: 'Tukang Kebun',
      },
    ],
  ]);
  assert.equal(buildLoyalisImportRows(rows, [wahyudiIdentity], links).length, 0);
});

test('mergeMovedLoyalisDailyLogs preserves existing edited scans while filling missing days', () => {
  const existing = [
    { Tanggal: '02-11-2026', 'Jam kerja': 'TIDAK HADIR', 'Scan masuk': '', 'Scan pulang': '' },
    { Tanggal: '16-11-2026', 'Jam kerja': 'MASUK', 'Scan masuk': '07:20:00', 'Scan pulang': '14:05:00' },
  ];
  const fresh = [
    { Tanggal: '02-11-2026', 'Jam kerja': 'MASUK', 'Scan masuk': '07:10:00', 'Scan pulang': '14:00:00' },
    { Tanggal: '16-11-2026', 'Jam kerja': 'MASUK', 'Scan masuk': '07:30:00', 'Scan pulang': '14:00:00' },
  ];
  const merged = mergeMovedLoyalisDailyLogs(existing, fresh);
  assert.deepEqual(merged, [
    { Tanggal: '02-11-2026', 'Jam kerja': 'MASUK', 'Scan masuk': '07:10:00', 'Scan pulang': '14:00:00' },
    { Tanggal: '16-11-2026', 'Jam kerja': 'MASUK', 'Scan masuk': '07:20:00', 'Scan pulang': '14:05:00' },
  ]);
});

test('buildMovedLoyalisPresenceEntry replaces not-found placeholder and applies leave overlays', () => {
  const entry = buildMovedLoyalisPresenceEntry({
    employee: {
      employeeId: 'Loyalis_046',
      name: 'Muhammad Wahyudi',
      nipy: '13011110002',
    },
    freshImportRow: {
      excelName: 'Muhammad Wahyudi',
      nipy: '13011110002',
      employeeId: 'Loyalis_046',
      employeeName: 'Muhammad Wahyudi',
      dailyLogs: [
        { Tanggal: '02-11-2026', 'Jam kerja': 'MASUK', 'Scan masuk': '07:20:00', 'Scan pulang': '14:05:00' },
        { Tanggal: '03-11-2026', 'Jam kerja': 'TIDAK HADIR', 'Scan masuk': '', 'Scan pulang': '' },
      ],
    },
    existingEntry: {
      employeeId: 'Loyalis_046',
      employeeName: 'Muhammad Wahyudi',
      excelName: '-',
      isNotFoundInExcel: true,
      minutes: 0,
      absenceMinutes: 780,
      stratum: 5,
      deduction: 250_000,
      netBonus: 0,
      dailyLogs: [],
    },
    workingDays: 2,
    expectedHours: 6.5,
    mode: 'worked',
    offDays: new Set(),
    approvedPaidLeaves: [{ leaveDate: '2026-11-03', kind: 'annual_leave' }],
  });

  assert.equal(entry.isNotFoundInExcel, false);
  assert.equal(entry.excelName, 'Muhammad Wahyudi');
  assert.equal(entry.minutes, 780);
  assert.equal(entry.absenceMinutes, 0);
  assert.equal(entry.stratum, 1);
  assert.equal(entry.deduction, 0);
  assert.equal(entry.netBonus, 250_000);
});
