import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildInitialEarnings,
  buildInitialDeductions,
  buildInitialTaxes,
  resolveGapokFromSlip,
  resolveSlipTaxDetails,
} from './slipBuilders';
import { getRekapColumns } from '@/utils/rekapConfig';
import { calculatePayrollTotals } from './domain';

const amountOf = (fields: { label: string; amount: number }[], label: string) =>
  fields.find((field) => field.label === label)?.amount;

test('a Loyalis draft keeps the Lembur placeholder only when there is no Lembur event', () => {
  const lembur = (fields: { label: string; amount: number }[]) => fields.filter(field => /^lembur$/i.test(field.label.trim()));
  assert.deepEqual(lembur(buildInitialEarnings({}, 4_000_000, 'loyalis')), [{ label: 'Lembur', amount: 0 }]);
  assert.deepEqual(lembur(buildInitialEarnings({}, 4_000_000, 'loyalis', undefined, 40_000, [
    { eventName: 'Lembur', payGiven: 40_000 },
  ])), [{ label: 'Lembur', amount: 40_000 }]);
});

test('a saved zero Gaji Pokok overrides the calculated fallback', () => {
  assert.equal(
    resolveGapokFromSlip([{ label: 'Gaji Pokok', amount: 0 }], 139_750),
    0,
  );
});

test('a Loyalis BPJS deduction on the profile lands on the slip', () => {
  const deductions = buildInitialDeductions(
    { bpjs: { deductionAmount: 472_878 } },
    'loyalis',
  );
  assert.equal(amountOf(deductions, 'BPJS'), 472_878);
  // Rows sourced elsewhere are still emitted at zero for the merge to skip.
  assert.equal(amountOf(deductions, 'Revisi Gaji'), 0);
  assert.equal(amountOf(deductions, 'Pinjaman Kop. UNIPDU'), 0);
});

test('Loyalis earnings derive from the profile and the pay rules', () => {
  const earnings = buildInitialEarnings(
    {
      family_allowance_metrics: {
        spouse_count: 1,
        children_sd: 2,
        children_pt: 1,
      },
      bpjs: { t_bpjs_tk: 120_000, t_bpjs_kes: 80_000 },
      salaryProfile: { tunjanganBeras: 250_000 },
      t_instruksional: 300_000,
    },
    4_000_000,
    'loyalis',
  );

  assert.equal(amountOf(earnings, 'Gaji Pokok'), 4_000_000);
  // spouse 5% + 2x SD 5% + PT 12.5% = 27.5%
  assert.equal(amountOf(earnings, 'T. Keluarga'), 1_100_000);
  assert.equal(amountOf(earnings, 'T. Hari Tua'), 400_000);
  assert.equal(amountOf(earnings, 'T. BPJS TK'), 120_000);
  assert.equal(amountOf(earnings, 'T. BPJS KES'), 80_000);
  assert.equal(amountOf(earnings, 'Beras'), 250_000);
  assert.equal(amountOf(earnings, 'Instruksional'), 300_000);
});

test('T. Developer adds to Loyalis earnings only when it has a positive amount', () => {
  const baseline = buildInitialEarnings({}, 4_000_000, 'loyalis');
  const earnings = buildInitialEarnings({ t_developer: 450_000 }, 4_000_000, 'loyalis');
  assert.equal(amountOf(earnings, 'T. Developer'), 450_000);
  assert.equal(
    calculatePayrollTotals(earnings, []).totalEarnings,
    calculatePayrollTotals(baseline, []).totalEarnings + 450_000,
  );
  for (const amount of [undefined, null, 0]) {
    assert.deepEqual(buildInitialEarnings({ t_developer: amount }, 4_000_000, 'loyalis'), baseline);
  }
  assert.equal(amountOf(buildInitialEarnings({ t_developer: 450_000 }, 4_000_000, 'blue'), 'T. Developer'), undefined);
});

test('a Loyalis slip leaves out Instruksional when its amount is missing or zero', () => {
  for (const amount of [undefined, null, 0]) {
    const earnings = buildInitialEarnings({ t_instruksional: amount }, 4_000_000, 'loyalis');
    assert.equal(amountOf(earnings, 'Instruksional'), undefined);
  }
});

test('dated child stops contributing to Loyalis earnings in the graduation month', () => {
  const employee = {
    family_allowance_metrics: {
      spouse_count: 1,
      dependents: [{ id: 'one', level: 'S2', enrolled_at: '2024-09-01' }],
      children_pt: 1,
    },
  };
  const buildFor = (period: string) => buildInitialEarnings(
    employee, 4_000_000, 'loyalis', undefined, undefined, undefined,
    undefined, undefined, undefined, 0, 0, period,
  );
  assert.equal(amountOf(buildFor('2026-08'), 'T. Keluarga'), 700_000);
  assert.equal(amountOf(buildFor('2026-09'), 'T. Keluarga'), 200_000);
});

test('the highest structural position is paid in full and the rest halved', () => {
  const earnings = buildInitialEarnings(
    {
      employment_profile: {
        structural_positions: [
          { name: 'Sekretaris', allowance: 500_000 },
          { name: 'Kepala Unit', allowance: 1_000_000 },
        ],
      },
    },
    0,
    'loyalis',
  );

  const structural = earnings.filter((field) => field.label.startsWith('Struktural: '));
  assert.deepEqual(structural, [
    { label: 'Struktural: Kepala Unit', amount: 1_000_000 },
    { label: 'Struktural: Sekretaris (50% dari Rp 500.000)', amount: 250_000 },
  ]);
});

test('no structural position still emits a zero placeholder row', () => {
  const earnings = buildInitialEarnings(
    { employment_profile: { department_unit: 'BAK' } },
    0,
    'loyalis',
  );
  assert.equal(amountOf(earnings, 'Struktural: BAK'), 0);
});

test('a blue-collar BPJS allowance of zero emits no allowance row at all', () => {
  const withAllowance = buildInitialEarnings(
    { employment: { jobCategory: 'SOPIR' }, bpjs: { allowanceAmount: 150_000 } },
    1_000_000,
    'blue',
  );
  assert.equal(amountOf(withAllowance, 'BPJS (Tunjangan)'), 150_000);

  const withoutAllowance = buildInitialEarnings(
    { employment: { jobCategory: 'SOPIR' }, bpjs: { allowanceAmount: 0 } },
    1_000_000,
    'blue',
  );
  // The row is absent, not zero — propagation has to remove it, not zero it.
  assert.equal(
    withoutAllowance.some((field) => field.label === 'BPJS (Tunjangan)'),
    false,
  );
});

test('VakasiTambahan never becomes Pekarya SPJ or a Pekarya earning row', () => {
  const earnings = buildInitialEarnings(
    { employment: { jobCategory: 'SOPIR' } },
    1_000_000,
    'blue',
    {
      employeeId: 'BC_001',
      name: 'Sopir',
      values: { spj: 0 },
    },
    999_999,
    [{ eventName: 'Vakasi Kegiatan Loyalis', payGiven: 750_000 }],
  );

  assert.equal(amountOf(earnings, 'SPJ'), 0);
  assert.equal(
    earnings.some((field) => field.label === 'Vakasi Kegiatan Loyalis'),
    false,
  );
});

test('published Pekarya attendance uses exact rupiah values rather than counts', () => {
  const earnings = buildInitialEarnings(
    { employment: { jobCategory: 'KEBERSIHAN' } },
    0,
    'blue',
    {
      employeeId: 'BC_052',
      name: 'Abdul Rouf',
      values: { harian: 236_540, jumatLibur: 100_004 },
      counts: { harian: 23, jumatLibur: 4 },
    },
  );

  assert.equal(amountOf(earnings, 'Presensi Harian'), 236_540);
  assert.equal(amountOf(earnings, 'Jumat & Libur'), 100_004);
  assert.equal(amountOf(earnings, 'Vakasi Harian'), undefined);
});

test('post-upload Pekarya rekap columns are direct monetary fields', () => {
  const columns = getRekapColumns('KEBERSIHAN', '2026-08');
  const harian = columns.find((column) => column.key === 'harian');
  const jumatLibur = columns.find((column) => column.key === 'jumatLibur');

  assert.deepEqual(
    {
      label: harian?.label,
      type: harian?.type,
      multiplier: harian?.multiplier,
    },
    {
      label: 'Presensi Harian',
      type: 'currency',
      multiplier: undefined,
    },
  );
  assert.equal(jumatLibur?.type, 'currency');
  assert.equal(jumatLibur?.multiplier, undefined);
});

test('buildInitialTaxes derives TER tax automatically from employee profile', () => {
  // Loyalis with spouse=1, 1 child -> PTKP K/1 -> Category B
  const employee = {
    family_allowance_metrics: {
      spouse_count: 1,
      children_sd: 1,
    },
  };
  const earnings = [{ label: 'Gaji Pokok', amount: 10_000_000 }];
  const taxes = buildInitialTaxes(employee, earnings, '2026-08');

  // Gross 10M in Category B -> 1.5% rate -> Rp 150.000 tax
  assert.deepEqual(taxes, [
    { label: 'Pajak Penghasilan PPh 21 (TER B 1,5%)', amount: 150_000 },
  ]);
});

test('buildInitialTaxes emits empty array when gross is below the 0% threshold', () => {
  // Loyalis with TK/0 -> Category A, gross 5.000.000 (<= 5.4M threshold)
  const employee = {
    family_allowance_metrics: {
      spouse_count: 0,
    },
  };
  const earnings = [{ label: 'Gaji Pokok', amount: 5_000_000 }];
  assert.deepEqual(buildInitialTaxes(employee, earnings), []);
});

test('resolveSlipTaxDetails provides full breakdown of tax derivation', () => {
  const employee = {
    family_allowance_metrics: {
      spouse_count: 1,
      children_sd: 2,
      children_sltp: 1,
    },
  }; // spouse=1, 3 children -> K/3 -> Category C
  const earnings = [{ label: 'Gaji Pokok', amount: 12_000_000 }];
  const details = resolveSlipTaxDetails(employee, earnings, '2026-08');

  assert.equal(details.ptkpStatus, 'K/3');
  assert.equal(details.terCategory, 'C');
  assert.equal(details.terRate, 0.02); // 11.2M - 12.05M -> 2%
  assert.equal(details.gross, 12_000_000);
  assert.equal(details.taxAmount, 240_000);
  assert.equal(details.taxApplied, true);
  assert.deepEqual(details.taxes, [
    { label: 'Pajak Penghasilan PPh 21 (TER C 2%)', amount: 240_000 },
  ]);
});

