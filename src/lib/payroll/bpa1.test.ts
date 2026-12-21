import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildBpa1Report,
  checkLoyalisIdentities,
  classifyBpa1Earning,
  splitBpa1Earnings,
  type Bpa1BuildInput,
} from './bpa1';
import type { PayrollSlipStateDocument } from './domain';
import type { FinalPph21Inputs } from './payrollTax';

const YEAR = 2026;

const profile = (overrides: Record<string, unknown> = {}) => ({
  personal_info: { name: 'Ahmad Fauzi', nik: '3517101001900001', tax_id_npwp: '' },
  employment_profile: { job_role: 'Staf Administrasi' },
  ...overrides,
});

const inputs = (overrides: Partial<FinalPph21Inputs> = {}): FinalPph21Inputs => ({
  ptkpStatus: 'K/1',
  monthsWorked: 12,
  priorGross: 110_000_000,
  retirementContributions: 2_400_000,
  eligibleZakat: 0,
  priorWithholding: 1_000_000,
  ...overrides,
});

const decemberEarnings = [
  { label: 'Gaji Pokok', amount: 6_000_000 },
  { label: 'T. Keluarga', amount: 600_000 },
  { label: 'Presensi', amount: 1_000_000 },
  { label: 'Bonus Presensi', amount: 500_000 },
  { label: 'T. BPJS KES', amount: 150_000 },
  { label: 'Seminar Nasional Pendidikan', amount: 400_000 },
  { label: 'Bonus Triwulan', amount: 500_000 },
];
const decemberDeductions = [{ label: 'Potongan Bonus Presensi', amount: 200_000 }];

function finalSlip(overrides: Partial<PayrollSlipStateDocument> = {}, id = 'emp-1', period = '2026_12'): PayrollSlipStateDocument {
  return {
    employeeId: id,
    period,
    status: 'locked',
    taxMethod: 'pph21_final',
    finalPph21: inputs(),
    pph21Gross: 10_000_000,
    earnings: decemberEarnings,
    deductions: decemberDeductions,
    taxes: [{ label: 'PPh 21 Masa Pajak Terakhir', amount: 1_430_000 }],
    ...overrides,
  };
}

function priorSlips(id = 'emp-1', months = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]): PayrollSlipStateDocument[] {
  return months.map((month) => ({
    employeeId: id,
    period: `2026_${String(month).padStart(2, '0')}`,
    status: 'paid',
    earnings: month === 6
      ? [{ label: 'Gaji Pokok', amount: 9_000_000 }, { label: 'THR', amount: 500_000 }]
      : [{ label: 'Gaji Pokok', amount: 9_000_000 }],
    deductions: [],
  }));
}

function build(overrides: Partial<Bpa1BuildInput> = {}) {
  return buildBpa1Report({
    year: YEAR,
    finalSlips: [finalSlip()],
    priorSlips: priorSlips(),
    profiles: new Map([['emp-1', profile()]]),
    ...overrides,
  });
}

describe('BPA1 earning classification', () => {
  const cases: Array<[string, ReturnType<typeof classifyBpa1Earning>]> = [
    ['Gaji Pokok', 'salary'],
    ['T. Keluarga', 'salary'],
    ['T. Fungsional', 'salary'],
    ['Kepangkatan', 'salary'],
    ['T. Hari Tua', 'salary'],
    ['Presensi', 'salary'],
    ['Struktural: Kepala Biro (50% dari Rp 1.000.000)', 'salary'],
    ['T. BPJS TK', 'salary'],
    ['T. BPJS KES', 'insurance'],
    ['Jaminan Kecelakaan Kerja', 'insurance'],
    ['Jaminan Kematian', 'insurance'],
    ['Jaminan Hari Tua', 'salary'],
    ['Beras', 'otherBenefit'],
    ['Lembur', 'otherBenefit'],
    ['Bonus Presensi', 'otherBenefit'],
    ['Developer', 'otherBenefit'],
    ['THR', 'bonus'],
    ['Tunjangan Hari Raya', 'bonus'],
    ['Bonus Triwulan', 'bonus'],
    ['Bonus Rekommendasi', 'bonus'],
    ['Reward Januari 2026', 'bonus'],
    ['Reward Prestasi Kinerja Dosen TA 20252 Periode April 2026', 'bonus'],
    ['Subsidi Transport', 'otherBenefit'],
    ['Subsidi transport', 'otherBenefit'],
    ['Tunjangan Khusus', 'salary'],
    ['SPJ', 'unrecognized'],
    ['Vakasi Tambahan', 'honorarium'],
    ['Seminar Nasional Pendidikan', 'unrecognized'],
  ];
  for (const [label, expected] of cases) {
    it(`${label} → ${expected}`, () => assert.equal(classifyBpa1Earning(label), expected));
  }

  it('is not fooled by case or spacing', () => {
    assert.equal(classifyBpa1Earning('  bonus   triwulan '), 'bonus');
    assert.equal(classifyBpa1Earning('GAJI POKOK'), 'salary');
  });
});

describe('BPA1 earning split', () => {
  it('files unknown rows under Honorarium and reports them', () => {
    const split = splitBpa1Earnings([{ label: 'Workshop Kurikulum', amount: 250_000 }], []);
    assert.equal(split.honorarium, 250_000);
    assert.deepEqual([...split.defaulted], [['Workshop Kurikulum', 250_000]]);
  });

  it('nets attendance pay that was deducted again', () => {
    const split = splitBpa1Earnings(
      [{ label: 'Bonus Presensi', amount: 500_000 }, { label: 'Presensi', amount: 1_000_000 }],
      [{ label: 'Potongan Bonus Presensi', amount: 200_000 }, { label: 'Potongan Presensi', amount: 1_500_000 }],
    );
    assert.equal(split.otherBenefit, 300_000);
    // The deduction cannot take more than the pay it belongs to.
    assert.equal(split.salary, 0);
  });

  it('adds rows that share a label before classifying', () => {
    const split = splitBpa1Earnings(
      [{ label: 'Bonus Triwulan', amount: 100 }, { label: 'bonus triwulan', amount: 50 }],
      [],
    );
    assert.equal(split.bonus, 150);
  });
});

describe('BPA1 report for a full year', () => {
  const report = build();
  const [row] = report.rows;

  it('builds one row from the sealed final slip', () => {
    assert.equal(report.rows.length, 1);
    assert.deepEqual(report.pending, []);
    assert.equal(row.name, 'Ahmad Fauzi');
    assert.equal(row.tin, '3517101001900001');
    assert.equal(row.tinSource, 'nik');
    assert.equal(row.position, 'Staf Administrasi');
    assert.equal(row.ptkpStatus, 'K/1');
  });

  it('reports the whole year as FullYear on the last day of December', () => {
    assert.equal(row.status, 'FullYear');
    assert.equal(row.monthStart, 1);
    assert.equal(row.monthEnd, 12);
    assert.equal(row.taxYear, 2026);
    assert.equal(row.withholdingDate, '2026-12-31');
    assert.equal(row.period, '2026_12');
  });

  it('takes the gross from the verified inputs, not from the slip rows', () => {
    // 110.000.000 before the final period + 10.000.000 PPh 21 gross of December.
    assert.equal(row.grossTotal, 120_000_000);
  });

  it('splits the income columns and gives Gaji the rest, so the columns add up', () => {
    assert.equal(row.otherBenefit, 300_000); // Bonus Presensi 500.000 less the 200.000 deducted
    assert.equal(row.honorarium, 400_000);
    assert.equal(row.insurance, 150_000);
    assert.equal(row.bonus, 1_000_000); // Bonus Triwulan 500.000 + THR 500.000 in June
    assert.equal(row.natura, 0);
    assert.equal(row.salary, 118_150_000);
    assert.equal(
      row.salary + row.otherBenefit + row.honorarium + row.insurance + row.natura + row.bonus,
      row.grossTotal,
    );
  });

  it('carries the annual deductions entered under Pajak', () => {
    assert.equal(row.pensionContribution, 2_400_000);
    assert.equal(row.zakat, 0);
  });

  it("restates SAKU's own annual tax for the cross-check with Coretax", () => {
    assert.equal(row.occupationalExpense, 6_000_000);
    assert.equal(row.taxableIncome, 48_600_000); // 120.000.000 − 6.000.000 − 2.400.000 − PTKP K/1 63.000.000
    assert.equal(row.annualTax, 2_430_000);
    assert.equal(row.withheldBefore, 1_000_000);
    assert.equal(row.finalBalance, 1_430_000);
    assert.equal(row.slipFinalTax, 1_430_000);
  });

  it('has nothing to warn about', () => assert.deepEqual(row.warnings, []));

  it('totals the rows', () => {
    assert.deepEqual(report.totals, {
      employees: 1,
      grossTotal: 120_000_000,
      annualTax: 2_430_000,
      withheldBefore: 1_000_000,
      finalBalance: 1_430_000,
    });
  });

  it('lists the labels it filed under Honorarium without knowing them', () => {
    assert.deepEqual(report.defaultedLabels, [
      { label: 'Seminar Nasional Pendidikan', amount: 400_000, employees: 1 },
    ]);
  });
});

describe('BPA1 report edge cases', () => {
  it('reads the sealed snapshot rather than the editable fields', () => {
    const slip = finalSlip({
      earnings: [{ label: 'Gaji Pokok', amount: 1 }],
      deductions: [],
      lockedSnapshot: {
        earnings: decemberEarnings,
        deductions: decemberDeductions,
        pph21Gross: 10_000_000,
        taxes: [{ label: 'PPh 21 Masa Pajak Terakhir', amount: 1_430_000 }],
        finalPph21: inputs(),
        taxMethod: 'pph21_final',
      },
    });
    const [row] = build({ finalSlips: [slip] }).rows;
    assert.equal(row.insurance, 150_000);
  });

  it('marks a part-year employee PartialYear with the months worked', () => {
    const slip = finalSlip({ finalPph21: inputs({ monthsWorked: 6, priorGross: 50_000_000 }), pph21Gross: 10_000_000 }, 'emp-1', '2026_06');
    const report = build({ finalSlips: [slip], priorSlips: priorSlips('emp-1', [1, 2, 3, 4, 5]) });
    const [row] = report.rows;
    assert.equal(row.status, 'PartialYear');
    assert.equal(row.monthStart, 1);
    assert.equal(row.monthEnd, 6);
    assert.equal(row.withholdingDate, '2026-06-30');
    assert.ok(row.warnings.some((warning) => warning.code === 'part_year'));
  });

  it('starts the tax period at the first month worked for someone hired mid-year', () => {
    const slip = finalSlip({ finalPph21: inputs({ monthsWorked: 10, priorGross: 90_000_000 }) });
    const [row] = build({ finalSlips: [slip], priorSlips: priorSlips('emp-1', [3, 4, 5, 6, 7, 8, 9, 10, 11]) }).rows;
    assert.equal(row.monthStart, 3);
    assert.equal(row.monthEnd, 12);
    assert.equal(row.status, 'PartialYear');
  });

  it('holds back a final slip that is not sealed yet', () => {
    const report = build({ finalSlips: [finalSlip({ status: 'draft' })] });
    assert.equal(report.rows.length, 0);
    assert.equal(report.pending[0].reason, 'not_sealed');
  });

  it('holds back a final slip without the Pajak inputs', () => {
    const report = build({ finalSlips: [finalSlip({ finalPph21: undefined })] });
    assert.equal(report.pending[0].reason, 'inputs_missing');
  });

  it('holds back a slip that stored no PPh 21 gross', () => {
    const report = build({ finalSlips: [finalSlip({ pph21Gross: undefined })] });
    assert.equal(report.pending[0].reason, 'gross_missing');
  });

  it('holds back an employee whose profile is gone', () => {
    const report = build({ profiles: new Map() });
    assert.equal(report.pending[0].reason, 'profile_missing');
  });

  it('holds back an employee without a usable NIK or NPWP and says why', () => {
    const report = build({ profiles: new Map([['emp-1', profile({ personal_info: { name: 'Ahmad Fauzi', nik: '123' } })]]) });
    assert.equal(report.rows.length, 0);
    assert.equal(report.pending[0].reason, 'identity_invalid');
    assert.match(report.pending[0].message, /NIK harus 16 digit/);
  });

  it('falls back to the NPWP when the NIK is malformed, with a warning', () => {
    const personal = { name: 'Ahmad Fauzi', nik: '123', tax_id_npwp: '12.345.678.9-012.000' };
    const [row] = build({ profiles: new Map([['emp-1', profile({ personal_info: personal })]]) }).rows;
    assert.equal(row.tin, '0123456789012000');
    assert.ok(row.warnings.some((warning) => warning.code === 'tin_from_npwp'));
  });

  it('puts everything in Gaji when the labelled rows exceed the verified gross', () => {
    const slip = finalSlip({ finalPph21: inputs({ priorGross: 1_000_000 }), pph21Gross: 500_000 });
    const [row] = build({ finalSlips: [slip] }).rows;
    assert.equal(row.salary, 1_500_000);
    assert.equal(row.bonus + row.honorarium + row.insurance + row.otherBenefit, 0);
    assert.ok(row.warnings.some((warning) => warning.code === 'breakdown_fallback'));
  });

  it('warns about earlier months that are not sealed, and still uses the verified total', () => {
    const [row] = build({ priorSlips: priorSlips('emp-1', [1, 2, 3]) }).rows;
    assert.equal(row.grossTotal, 120_000_000);
    assert.ok(row.warnings.some((warning) => warning.code === 'prior_slips_missing'));
  });

  it('ignores earlier slips that are still drafts', () => {
    const drafts = priorSlips().map((slip) => ({ ...slip, status: 'draft' as const }));
    const [row] = build({ priorSlips: drafts }).rows;
    assert.equal(row.bonus, 500_000); // only December's Bonus Triwulan
  });

  it('warns when the tax on the slip differs from the recalculation', () => {
    const slip = finalSlip({ taxes: [{ label: 'PPh 21 Masa Pajak Terakhir', amount: 999 }] });
    const [row] = build({ finalSlips: [slip] }).rows;
    assert.ok(row.warnings.some((warning) => warning.code === 'ledger_tax_differs'));
  });

  it('writes a refund with the minus sign before Rp', () => {
    // PPh 21 already withheld (Rp9.000.000) exceeds the annual tax, so the recalculation is a refund.
    const slip = finalSlip({ finalPph21: inputs({ priorWithholding: 9_000_000 }) });
    const [row] = build({ finalSlips: [slip] }).rows;
    assert.equal(row.finalBalance, -6_570_000);
    const warning = row.warnings.find((entry) => entry.code === 'ledger_tax_differs');
    assert.match(warning?.message ?? '', /\(-Rp6\.570\.000\)/);
  });

  it('passes on BPJS notes recorded when the slip was locked', () => {
    const [row] = build({ finalSlips: [finalSlip({ pph21BpjsPending: true, pph21BpjsEstimated: true })] }).rows;
    const codes = row.warnings.map((warning) => warning.code);
    assert.ok(codes.includes('bpjs_pending') && codes.includes('bpjs_estimated'));
  });

  it('uses a generic position and warns when the profile has none', () => {
    const [row] = build({ profiles: new Map([['emp-1', profile({ employment_profile: {} })]]) }).rows;
    assert.equal(row.position, 'Pegawai');
    assert.ok(row.warnings.some((warning) => warning.code === 'position_missing'));
  });

  it('falls back to the first structural position for the position', () => {
    const employment = { structural_positions: [{ name: 'Kepala Biro Akademik' }] };
    const [row] = build({ profiles: new Map([['emp-1', profile({ employment_profile: employment })]]) }).rows;
    assert.equal(row.position, 'Kepala Biro Akademik');
  });

  it('keeps the latest final slip when one employee has two in a year', () => {
    const june = finalSlip({ finalPph21: inputs({ monthsWorked: 6, priorGross: 50_000_000 }) }, 'emp-1', '2026_06');
    const [row] = build({ finalSlips: [june, finalSlip()] }).rows;
    assert.equal(row.period, '2026_12');
    assert.ok(row.warnings.some((warning) => warning.code === 'multiple_final_slips'));
  });

  it('leaves out slips of another tax year', () => {
    const report = build({ finalSlips: [finalSlip({}, 'emp-1', '2027_12')] });
    assert.equal(report.rows.length + report.pending.length, 0);
  });

  it('sorts employees by name', () => {
    const profiles = new Map([
      ['emp-1', profile()],
      ['emp-2', profile({ personal_info: { name: 'Budi Santoso', nik: '3517101001900002' } })],
      ['emp-3', profile({ personal_info: { name: 'Abdul Karim', nik: '3517101001900003' } })],
    ]);
    const report = build({
      finalSlips: [finalSlip({}, 'emp-1'), finalSlip({}, 'emp-2'), finalSlip({}, 'emp-3')],
      priorSlips: [],
      profiles,
    });
    assert.deepEqual(report.rows.map((row) => row.name), ['Abdul Karim', 'Ahmad Fauzi', 'Budi Santoso']);
  });
});

describe('NIK and NPWP readiness of active Loyalis', () => {
  const active = (name: string, personal: Record<string, unknown> = {}) => ({
    personal_info: { name, status: 'AKTIF', ...personal },
  });

  const check = checkLoyalisIdentities(new Map<string, unknown>([
    ['ok', active('Aisyah', { nik: '3517101001900001', tax_id_npwp: '12.345.678.9-012.000' })],
    ['ok-no-npwp', active('Bahrul', { nik: '3517101001900002' })],
    ['no-nik-npwp-ok', active('Citra', { tax_id_npwp: '123456789012345' })],
    ['nothing', active('Dewi')],
    ['short-nik', active('Eko', { nik: '12345' })],
    ['bad-npwp', active('Farid', { nik: '3517101001900003', tax_id_npwp: '12345' })],
    ['gone', { personal_info: { name: 'Gilang', status: 'NONAKTIF' } }],
  ]));

  it('counts only active Loyalis', () => {
    assert.equal(check.active, 6);
    assert.equal(check.nikReady, 3);
    assert.equal(check.npwpFilled, 3);
  });

  it('lists who cannot be exported first, then who relies on the NPWP, then who has a bad NPWP', () => {
    assert.deepEqual(check.issues.map((issue) => [issue.name, issue.outcome]), [
      ['Dewi', 'blocked'],
      ['Eko', 'blocked'],
      ['Citra', 'npwp_only'],
      ['Farid', 'npwp_format'],
    ]);
  });

  it('says what is wrong in words', () => {
    const byName = Object.fromEntries(check.issues.map((issue) => [issue.name, issue.problems]));
    assert.deepEqual(byName.Dewi, ['NIK belum diisi']);
    assert.deepEqual(byName.Eko, ['NIK harus 16 digit']);
    assert.deepEqual(byName.Citra, ['NIK belum diisi']);
    assert.deepEqual(byName.Farid, ['NPWP harus 15 atau 16 digit']);
  });

  it('does not flag an active Loyalis who only lacks an NPWP', () => {
    assert.ok(!check.issues.some((issue) => issue.employeeId === 'ok-no-npwp'));
  });

  it('comes with every report', () => {
    const report = build({ profiles: new Map([['emp-1', { ...profile(), personal_info: { name: 'Ahmad Fauzi', status: 'AKTIF', nik: '3517101001900001' } }]]) });
    assert.equal(report.identity.active, 1);
    assert.deepEqual(report.identity.issues, []);
  });
});
