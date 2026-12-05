import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildDashboardSlipData,
  DashboardPeriodInputs,
  sumSlipFields,
} from './dashboardSlipData';
import { PAYROLL_TAX_LABEL } from './payrollTax';
import { loyalisPresenceAmounts } from './loyalisPresencePay';

const inputs: DashboardPeriodInputs = {
  targetDate: new Date(2026, 7, 1),
  salaryMatrix: { A: { 0: 1_000_000 } },
  uraianMap: {},
  vakasiTambahanMap: {},
  vakasiTambahanListMap: {},
  functionalAllowanceMap: {},
  kepangkatanAllowanceMap: {},
  koperasiDeductions: { 'pekarya-1': 600_000 },
  koperasiSavings: { 'pekarya-1': 25_000 },
  loyalisPresenceData: null,
};

test('automatic Loyalis TER previews existing drafts and displays recorded tax on locked slips', () => {
  const employee = { id: 'Loyalis_001', ptkp_status: 'K/2' };
  const saved = { earnings: [{ label: 'Gaji Pokok', amount: 8_653_850 }], deductions: [] };
  const december = { ...inputs, targetDate: new Date(2026, 11, 1) };
  const updated = buildDashboardSlipData(employee, 'loyalis', { ...saved, status: 'draft', taxes: [] }, december);
  assert.deepEqual(updated.taxes, [{ label: 'Pajak Penghasilan PPh 21 (TER B 1%)', amount: 86_539 }]);
  const november = { ...inputs, targetDate: new Date(2026, 10, 1) };
  const locked = buildDashboardSlipData(employee, 'loyalis', {
    ...saved, status: 'locked', taxes: [],
    lockedSnapshot: {
      earnings: [{ label: 'Gaji Pokok', amount: 8_125_000 }],
      deductions: [{ label: 'Tabungan', amount: 100_000 }],
      taxes: [{ label: 'Pajak Penghasilan PPh 21 (TER B 1%)', amount: 81_250 }],
    },
    taxMethod: 'ter', terCategory: 'B',
  }, november);
  assert.equal(sumSlipFields(locked.earnings), 8_125_000);
  assert.equal(sumSlipFields(locked.deductions), 100_000);
  assert.equal(locked.taxes[0]?.amount, 81_250);
});

test('Loyalis fallback uses the payroll builder for every deduction source', () => {
  const data = buildDashboardSlipData(
    {
      id: 'pekarya-1',
      employment_profile: { date_of_hire: '2026-01-01' },
      academic_and_tier: { level_code: 'A' },
      deductions: { koperasiRochmad: 50_000 },
      bpjs: { deductionAmount: 10_000 },
      tht: { deductionAmount: 20_000 },
      savings: { deductionAmount: 30_000 },
      ziz: { deductionAmount: 40_000 },
      pinlu: { deductionAmount: 50_000 },
    },
    'loyalis',
    undefined,
    inputs,
  );

  assert.equal(sumSlipFields(data.deductions), 825_000);
});

test('a persisted slip remains authoritative over fallback calculations', () => {
  const saved = {
    earnings: [{ label: 'Gaji Pokok', amount: 9_000_000 }],
    deductions: [{ label: 'BPJS', amount: 99_000 }],
  };

  assert.deepEqual(
    buildDashboardSlipData(
      { id: 'pekarya-1', employment: { jobCategory: 'SOPIR' } },
      'pekarya',
      saved,
      inputs,
    ),
    // An untaxed slip returns the same rows plus an empty tax category.
    { ...saved, taxes: [] },
  );
});

test('a Loyalis draft preview removes a graduated child but a locked slip stays historical', () => {
  const employee = {
    family_allowance_metrics: {
      spouse_count: 1,
      dependents: [{ id: 'child', level: 'SD', enrolled_at: '2020-07-01' }],
    },
  };
  const saved = {
    earnings: [{ label: 'Gaji Pokok', amount: 4_000_000 }, { label: 'T. Keluarga', amount: 400_000 }],
    deductions: [],
  };
  assert.equal(buildDashboardSlipData(employee, 'loyalis', { ...saved, status: 'draft' }, inputs)
    .earnings[1].amount, 200_000);
  assert.equal(buildDashboardSlipData(employee, 'loyalis', { ...saved, status: 'locked' }, inputs)
    .earnings[1].amount, 400_000);
});

test('a Loyalis draft also refreshes T. Keluarga from legacy profile counts', () => {
  const employee = { family_allowance_metrics: { spouse_count: 0, children_sd: 1 } };
  const saved = {
    earnings: [{ label: 'Gaji Pokok', amount: 4_000_000 }, { label: 'T. Keluarga', amount: 400_000 }],
    deductions: [],
  };
  assert.equal(buildDashboardSlipData(employee, 'loyalis', { ...saved, status: 'draft' }, inputs)
    .earnings[1].amount, 200_000);
  assert.equal(buildDashboardSlipData(employee, 'loyalis', { ...saved, status: 'locked' }, inputs)
    .earnings[1].amount, 400_000);
});

test('a persisted tax selection is exposed separately and recalculated from its rows', () => {
  const data = buildDashboardSlipData(
    { id: 'pekarya-1', employment: { jobCategory: 'SOPIR' } },
    'pekarya',
    {
      earnings: [{ label: 'Gaji Pokok', amount: 10_000_000 }],
      deductions: [{ label: 'BPJS', amount: 1_000_000 }],
      taxApplied: true,
      // A stale stored amount must not leak into the dashboard aggregate.
      taxes: [{ label: PAYROLL_TAX_LABEL, amount: 1 }],
    },
    inputs,
  );

  assert.deepEqual(data.deductions, [{ label: 'BPJS', amount: 1_000_000 }]);
  assert.deepEqual(data.taxes, [
    { label: PAYROLL_TAX_LABEL, amount: 450_000 },
  ]);
});

// ─── Persisted-state precedence for Pekarya ──────────────────────────────

const PEKARYA_EMPLOYEE = {
  id: 'pekarya-1',
  employment: { startDate: '2026-01-01', jobCategory: 'SOPIR' },
  salaryProfile: { salaryGradeCode: 'A', baseSalaryAmount: 777_000 },
};

const LIVE_PREVIEW = {
  earnings: [
    { label: 'Gaji Pokok', amount: 269_000 },
    { label: 'SPJ', amount: 553_068 },
  ],
  gapok: 269_000,
  meta: {
    employeeId: 'pekarya-1',
    jobCategory: 'SOPIR',
    period: '2026-08',
    matrixVersion: '2026_v1',
    gradeLevel: 'A',
    serviceYears: 28,
    effectiveMatrixYear: 28,
    gapokStatus: 'ok' as const,
    spjSource: 'activity_and_events' as const,
    attendanceSource: 'piket_estimate' as const,
    isProvisional: true,
    canCreateSlip: true,
    warnings: [],
  },
};

const inputsWithPreview: DashboardPeriodInputs = {
  ...inputs,
  pekaryaPreviews: { 'pekarya-1': LIVE_PREVIEW },
};

test('no persisted state falls through to the shared live preview', () => {
  const data = buildDashboardSlipData(
    PEKARYA_EMPLOYEE,
    'pekarya',
    undefined,
    inputsWithPreview,
  );

  assert.deepEqual(data.earnings, LIVE_PREVIEW.earnings);
  assert.equal(sumSlipFields(data.earnings), 822_068);
});

test('an editable draft keeps its saved values over the live preview', () => {
  const saved = {
    earnings: [{ label: 'Gaji Pokok', amount: 264_750 }],
    deductions: [{ label: 'BPJS', amount: 1_000 }],
  };

  assert.deepEqual(
    buildDashboardSlipData(PEKARYA_EMPLOYEE, 'pekarya', saved, inputsWithPreview),
    { ...saved, taxes: [] },
  );
});

test('a Pekarya without a preview fails closed instead of using local values', () => {
  const data = buildDashboardSlipData(
    PEKARYA_EMPLOYEE,
    'pekarya',
    undefined,
    { ...inputs, pekaryaPreviews: {} },
  );

  assert.deepEqual(data, { earnings: [], deductions: [], taxes: [] });
});

test('an explicitly empty saved Pekarya draft remains authoritative', () => {
  const data = buildDashboardSlipData(
    PEKARYA_EMPLOYEE,
    'pekarya',
    { earnings: [], deductions: [] },
    inputsWithPreview,
  );

  assert.deepEqual(data, { earnings: [], deductions: [], taxes: [] });
});

test('Loyalis is unaffected by the Pekarya preview map', () => {
  const loyalis = buildDashboardSlipData(
    {
      id: 'pekarya-1',
      employment_profile: { date_of_hire: '2026-01-01', department_unit: 'Staf' },
      academic_and_tier: { level_code: 'A' },
    },
    'loyalis',
    undefined,
    inputsWithPreview,
  );

  const gapok = loyalis.earnings.find((field) => field.label === 'Gaji Pokok');
  assert.equal(gapok?.amount, 1_000_000);
});

test('the dashboard reads Loyalis presence through the shared propagation maths', () => {
  // Guards the consolidation: the dashboard used to reimplement these four
  // amounts with its own hardcoded 250000/1650/25/6.5 literals, so a slip built
  // here could disagree with one propagated onto a saved draft. Both sides now
  // go through loyalisPresenceAmounts, so this asserts the dashboard's rendered
  // rows match that function's output exactly.
  const presence = {
    workingDays: 20,
    expectedHours: 7,
    entries: { 'pekarya-1': { deduction: 15_000, absenceMinutes: 120 } },
  };
  const expected = loyalisPresenceAmounts(presence, 'pekarya-1', '2026-08');

  const data = buildDashboardSlipData(
    {
      id: 'pekarya-1',
      employment_profile: { date_of_hire: '2026-01-01', department_unit: 'Staf' },
      academic_and_tier: { level_code: 'A' },
    },
    'loyalis',
    undefined,
    { ...inputs, loyalisPresenceData: presence },
  );

  const amountOf = (fields: { label: string; amount: number }[], label: string) =>
    fields.find((field) => field.label === label)?.amount;

  assert.equal(amountOf(data.earnings, 'Presensi'), expected.presensiEarning);
  assert.equal(amountOf(data.earnings, 'Bonus Presensi'), expected.presenceBonus);
  assert.equal(amountOf(data.deductions, 'Potongan Presensi'), expected.presensiDeduction);
  assert.equal(
    amountOf(data.deductions, 'Potongan Bonus Presensi'),
    expected.presenceDeduction,
  );

  // And the shared function is actually doing the arithmetic, not a constant.
  assert.equal(expected.presensiEarning, Math.round(20 * 7 * 1_650));
  assert.equal(expected.presensiDeduction, Math.round((120 / 60) * 1_650));
});

test('in November 2026 the dashboard draft pays Loyalis presence net with no Potongan rows', () => {
  const employee = {
    id: 'loyalis-1',
    employment_profile: { date_of_hire: '2026-01-01', department_unit: 'Staf' },
    academic_and_tier: { level_code: 'A' },
  };
  const amountOf = (fields: { label: string; amount: number }[], label: string) =>
    fields.find((field) => field.label === label)?.amount;
  const november = { ...inputs, targetDate: new Date(2026, 10, 1) };

  // Not imported yet: nothing to pay.
  const pending = buildDashboardSlipData(employee, 'loyalis', undefined, {
    ...november,
    loyalisPresenceData: null,
  });
  assert.equal(amountOf(pending.earnings, 'Presensi'), 0);
  assert.equal(amountOf(pending.earnings, 'Bonus Presensi'), 0);
  assert.equal(amountOf(pending.deductions, 'Potongan Presensi'), undefined);
  assert.equal(amountOf(pending.deductions, 'Potongan Bonus Presensi'), undefined);

  // Imported: 120 minutes short, Stratum 2.
  const imported = buildDashboardSlipData(employee, 'loyalis', undefined, {
    ...november,
    loyalisPresenceData: {
      workingDays: 25,
      expectedHours: 6.5,
      entries: { 'loyalis-1': { absenceMinutes: 120, deduction: 100_000 } },
    },
  });
  assert.equal(amountOf(imported.earnings, 'Presensi'), Math.round(25 * 6.5 * 1_650) - 3_300);
  assert.equal(amountOf(imported.earnings, 'Bonus Presensi'), 150_000);
  assert.equal(amountOf(imported.deductions, 'Potongan Presensi'), undefined);
});

test('December and subsequent Loyalis dashboard drafts calculate attendance like October', () => {
  const employee = {
    id: 'loyalis-1',
    employment_profile: { date_of_hire: '2026-01-01', department_unit: 'Staf' },
    academic_and_tier: { level_code: 'A' },
  };
  const amounts = (targetDate: Date, loyalisPresenceData: DashboardPeriodInputs['loyalisPresenceData']) => {
    const { earnings, deductions } = buildDashboardSlipData(
      employee, 'loyalis', undefined, { ...inputs, targetDate, loyalisPresenceData },
    );
    return [
      earnings.find((field) => field.label === 'Presensi')?.amount,
      earnings.find((field) => field.label === 'Bonus Presensi')?.amount,
      deductions.find((field) => field.label === 'Potongan Presensi')?.amount,
      deductions.find((field) => field.label === 'Potongan Bonus Presensi')?.amount,
    ];
  };
  const imported = {
    workingDays: 26,
    expectedHours: 6.5,
    entries: { 'loyalis-1': { absenceMinutes: 120, deduction: 100_000 } },
  };
  for (const date of [new Date(2026, 9, 1), new Date(2026, 11, 1), new Date(2027, 0, 1)]) {
    assert.deepEqual(amounts(date, null), [268_125, 250_000, 0, 0]);
    assert.deepEqual(amounts(date, imported), [278_850, 250_000, 3_300, 100_000]);
    const missingEmployee = { ...imported, entries: { other: imported.entries['loyalis-1'] } };
    assert.deepEqual(amounts(date, missingEmployee), [0, 0, 0, 0]);
  }
});

test('historical period with saved slips resolves immediately without pekaryaPreviews', () => {
  const savedSlip = {
    earnings: [
      { label: 'Gaji Pokok', amount: 3_500_000 },
      { label: 'SPJ', amount: 450_000 },
    ],
    deductions: [{ label: 'BPJS', amount: 50_000 }],
  };

  const data = buildDashboardSlipData(
    PEKARYA_EMPLOYEE,
    'pekarya',
    savedSlip,
    // pekaryaPreviews is explicitly undefined (e.g. historical closed month)
    { ...inputs, pekaryaPreviews: undefined },
  );

  assert.deepEqual(data, { ...savedSlip, taxes: [] });
  assert.equal(sumSlipFields(data.earnings), 3_950_000);
  assert.equal(sumSlipFields(data.deductions), 50_000);
});
