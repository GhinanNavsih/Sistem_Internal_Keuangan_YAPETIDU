/**
 * Annual PPh Pasal 21 reporting: one Bukti Pemotongan A1 (BPA1) per Loyalis,
 * built from the sealed final-period slip and the slips before it.
 *
 * The final period is December, or the month an employee leaves
 * (`taxMethod: 'pph21_final'`, see `payrollTax.ts`). Coretax computes the
 * annual tax itself from the income components entered on the BPA1, so what
 * this module produces is the components plus SAKU's own figures for the
 * cross-check. The file layout is DJP's "BPA1 Excel to XML" converter
 * (`bpa1Export.ts`).
 *
 * Pure: the server loader (`src/lib/server/bpa1Data.ts`) fetches the documents.
 */

import { EMPLOYMENT_CONTRIBUTION_FIELDS } from './bpjsContributionDetails';
import { socialEarningGroup } from './bpjsEarnings';
import {
  isImmutablePayrollStatus,
  readPayrollSlipLedger,
  type MoneyField,
  type PayrollSlipStateDocument,
} from './domain';
import {
  readEmployeeNik,
  readEmployeeNpwp,
  resolveEmployeeTin,
  taxIdentityProblems,
  TAX_IDENTITY_PROBLEM_LABELS,
} from './employeeTaxIdentity';
import {
  calculateFinalPph21,
  readFinalPph21Inputs,
  sumMoneyFields,
  type PtkpStatus,
} from './payrollTax';

/** Pegawai tetap. DJP's other codes (pensiun, daerah tertentu) do not apply to SAKU. */
export const BPA1_TAX_OBJECT_CODE = '21-100-01';

/** The fallback `Posisi` when a profile has no job role: the field cannot be empty. */
export const BPA1_FALLBACK_POSITION = 'Pegawai';

export type Bpa1Component = 'salary' | 'otherBenefit' | 'honorarium' | 'insurance' | 'bonus';

const key = (label: string) => label.trim().toLowerCase().replace(/\s+/g, ' ');

const JKK_JKM_LABELS = new Set(
  EMPLOYMENT_CONTRIBUTION_FIELDS.filter(([id]) => id === 'jkk' || id === 'jkm').map(([, label]) => key(label)),
);

/** THR and bonuses; the monthly attendance bonus is an allowance, not a bonus. */
const BONUS_LABEL = /^(thr\b|tunjangan hari raya|bonus$|bonus (?!presensi)|reward\b|gratifikasi|tantiem|jasa produksi)/;
const SALARY_LABEL =
  /^(gaji pokok|gapok|t\. ?keluarga|tunjangan keluarga|t\. ?fungsional|tunjangan fungsional|tunjangan jabatan|tunjangan khusus|kepangkatan|instruksional|t\. ?hari tua|tunjangan hari tua|presensi$|tunjangan presensi$|struktural\b)/;
const OTHER_BENEFIT_LABEL = /^(beras|tunjangan beras|piket|lembur|bonus presensi|developer|subsidi transport)/;
const HONORARIUM_LABEL = /^(vakasi|honor|kjm|kelebihan jam)/;

/**
 * Which BPA1 income column an earning row belongs to. A row the table does not
 * know is reported as `'unrecognized'`; the split files it under Honorarium,
 * because every Loyalis row outside the fixed slip rows is a per-event payment
 * (a vakasi event is named after the event).
 */
export function classifyBpa1Earning(label: string): Bpa1Component | 'unrecognized' {
  const name = key(label);
  if (BONUS_LABEL.test(name)) return 'bonus';
  const social = socialEarningGroup(label);
  if (social === 'health') return 'insurance';
  if (social === 'employment' || social === 'combined') return JKK_JKM_LABELS.has(name) ? 'insurance' : 'salary';
  if (SALARY_LABEL.test(name)) return 'salary';
  if (OTHER_BENEFIT_LABEL.test(name)) return 'otherBenefit';
  if (HONORARIUM_LABEL.test(name)) return 'honorarium';
  return 'unrecognized';
}

export interface Bpa1EarningSplit {
  salary: number;
  otherBenefit: number;
  honorarium: number;
  insurance: number;
  bonus: number;
  /** Labels the table did not know, already counted in `honorarium`. */
  defaulted: Map<string, number>;
}

const emptySplit = (): Bpa1EarningSplit => ({
  salary: 0, otherBenefit: 0, honorarium: 0, insurance: 0, bonus: 0, defaulted: new Map(),
});

/**
 * One slip's earnings by BPA1 column. Attendance pay that was deducted again
 * (Potongan Presensi / Potongan Bonus Presensi) is netted out first, the same
 * way the PPh 21 gross treats it.
 */
export function splitBpa1Earnings(
  earnings: readonly MoneyField[],
  deductions: readonly MoneyField[],
): Bpa1EarningSplit {
  const byLabel = new Map<string, { label: string; amount: number }>();
  for (const row of earnings) {
    const id = key(row.label);
    const entry = byLabel.get(id);
    if (entry) entry.amount += row.amount;
    else byLabel.set(id, { label: row.label.trim(), amount: row.amount });
  }
  for (const attendance of ['presensi', 'bonus presensi']) {
    const entry = byLabel.get(attendance);
    if (!entry) continue;
    const deducted = sumMoneyFields(deductions.filter((row) => key(row.label) === `potongan ${attendance}`));
    entry.amount -= Math.min(Math.max(entry.amount, 0), Math.max(deducted, 0));
  }

  const split = emptySplit();
  for (const { label, amount } of byLabel.values()) {
    const component = classifyBpa1Earning(label);
    if (component === 'unrecognized') {
      split.honorarium += amount;
      split.defaulted.set(label, (split.defaulted.get(label) ?? 0) + amount);
    } else {
      split[component] += amount;
    }
  }
  return split;
}

export type Bpa1PendingReason =
  | 'not_sealed'
  | 'inputs_missing'
  | 'gross_missing'
  | 'profile_missing'
  | 'identity_invalid';

export interface Bpa1Pending {
  employeeId: string;
  name: string;
  period: string;
  reason: Bpa1PendingReason;
  message: string;
}

export interface Bpa1Warning {
  code:
    | 'part_year'
    | 'bpjs_pending'
    | 'bpjs_estimated'
    | 'ledger_tax_differs'
    | 'prior_slips_missing'
    | 'breakdown_fallback'
    | 'position_missing'
    | 'tin_from_npwp'
    | 'npwp_invalid'
    | 'multiple_final_slips';
  message: string;
}

export interface Bpa1Row {
  employeeId: string;
  name: string;
  /** What goes in `CounterpartTin`: the 16-digit NIK, or the NPWP as 16 digits. */
  tin: string;
  tinSource: 'nik' | 'npwp';
  nik: string;
  npwp: string;
  position: string;
  /** Period token of the final slip, e.g. `2026_12`. */
  period: string;
  taxYear: number;
  monthStart: number;
  monthEnd: number;
  status: 'FullYear' | 'PartialYear';
  ptkpStatus: PtkpStatus;
  // The income columns of the BPA1. Their sum is `grossTotal`.
  salary: number;
  otherBenefit: number;
  honorarium: number;
  insurance: number;
  natura: number;
  bonus: number;
  grossTotal: number;
  pensionContribution: number;
  zakat: number;
  /** `YYYY-MM-DD`: the last day of the final tax month. */
  withholdingDate: string;
  // SAKU's own calculation, for comparison with what Coretax computes.
  occupationalExpense: number;
  taxableIncome: number;
  annualTax: number;
  /** PPh 21 withheld before the final period (the Pajak input on the slip). */
  withheldBefore: number;
  /** Annual tax less what was withheld before; negative is a refund. */
  finalBalance: number;
  /** What the sealed final slip really withheld; negative is a refund. */
  slipFinalTax: number;
  warnings: Bpa1Warning[];
}

export interface Bpa1DefaultedLabel {
  label: string;
  amount: number;
  employees: number;
}

export interface Bpa1Totals {
  employees: number;
  grossTotal: number;
  annualTax: number;
  withheldBefore: number;
  finalBalance: number;
}

export interface Bpa1IdentityIssue {
  employeeId: string;
  name: string;
  /**
   * `blocked`: neither a NIK nor an NPWP Coretax accepts. `npwp_only`: the NIK
   * is unusable, so the NPWP stands in. `npwp_format`: the NIK is fine, but the
   * NPWP on file is malformed.
   */
  outcome: 'blocked' | 'npwp_only' | 'npwp_format';
  problems: string[];
}

/** NIK and NPWP of every active Loyalis, checked before the December close. */
export interface Bpa1IdentityCheck {
  active: number;
  nikReady: number;
  npwpFilled: number;
  issues: Bpa1IdentityIssue[];
}

export interface Bpa1Report {
  year: number;
  rows: Bpa1Row[];
  pending: Bpa1Pending[];
  identity: Bpa1IdentityCheck;
  defaultedLabels: Bpa1DefaultedLabel[];
  totals: Bpa1Totals;
}

export interface Bpa1BuildInput {
  year: number;
  /** Every slip of the year whose method is `pph21_final`, sealed or not. */
  finalSlips: readonly PayrollSlipStateDocument[];
  /** The earlier slips of the same employees in the same year. */
  priorSlips: readonly PayrollSlipStateDocument[];
  /** `Employees_Loyalis` documents by id. */
  profiles: ReadonlyMap<string, unknown>;
}

const PERIOD_PATTERN = /^(\d{4})[-_](0[1-9]|1[0-2])$/;

export function parseBpa1Period(period: unknown): { year: number; month: number } | null {
  if (typeof period !== 'string') return null;
  const match = PERIOD_PATTERN.exec(period);
  return match ? { year: Number(match[1]), month: Number(match[2]) } : null;
}

function lastDayOfMonth(year: number, month: number): string {
  const day = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

const rupiah = (value: number) => `${value < 0 ? '-' : ''}Rp${Math.abs(Math.round(value)).toLocaleString('id-ID')}`;

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' ? (value as Record<string, unknown>) : {};

function profileName(profile: unknown, fallback: string): string {
  const record = asRecord(profile);
  const name = asRecord(record.personal_info).name ?? record.name;
  return typeof name === 'string' && name.trim() ? name.trim() : fallback;
}

/** The job title Coretax asks for under "Posisi": job role first, else the first structural position. */
export function profilePosition(profile: unknown): string {
  const employment = asRecord(asRecord(profile).employment_profile);
  const jobRole = employment.job_role;
  if (typeof jobRole === 'string' && jobRole.trim()) return jobRole.trim();
  const positions = employment.structural_positions;
  if (Array.isArray(positions)) {
    const named = positions
      .map((entry) => asRecord(entry).name)
      .find((name): name is string => typeof name === 'string' && name.trim() !== '');
    if (named) return named.trim();
  }
  return '';
}

function slipEmployeeId(slip: PayrollSlipStateDocument): string {
  return typeof slip.employeeId === 'string' ? slip.employeeId : '';
}

const IDENTITY_OUTCOME_ORDER: Record<Bpa1IdentityIssue['outcome'], number> = { blocked: 0, npwp_only: 1, npwp_format: 2 };

export const BPA1_IDENTITY_OUTCOME_LABELS: Record<Bpa1IdentityIssue['outcome'], string> = {
  blocked: 'Tidak bisa diekspor',
  npwp_only: 'Memakai NPWP',
  npwp_format: 'NPWP perlu diperiksa',
};

/** Who would be held back, or exported on a fallback, because of the NIK or NPWP on file. Active Loyalis only. */
export function checkLoyalisIdentities(profiles: ReadonlyMap<string, unknown>): Bpa1IdentityCheck {
  const issues: Bpa1IdentityIssue[] = [];
  let active = 0;
  let nikReady = 0;
  let npwpFilled = 0;
  for (const [employeeId, profile] of profiles) {
    const status = (profile as { personal_info?: { status?: unknown } } | null)?.personal_info?.status;
    if (status !== 'AKTIF') continue;
    active += 1;
    if (readEmployeeNik(profile).length === 16) nikReady += 1;
    if (readEmployeeNpwp(profile)) npwpFilled += 1;

    const tin = resolveEmployeeTin(profile);
    const problems = taxIdentityProblems(profile).map((problem) => TAX_IDENTITY_PROBLEM_LABELS[problem]);
    const outcome: Bpa1IdentityIssue['outcome'] | null = !tin ? 'blocked'
      : tin.source === 'npwp' ? 'npwp_only'
      : problems.length ? 'npwp_format'
      : null;
    if (outcome) issues.push({ employeeId, name: profileName(profile, employeeId), outcome, problems });
  }
  issues.sort((a, b) => IDENTITY_OUTCOME_ORDER[a.outcome] - IDENTITY_OUTCOME_ORDER[b.outcome] ||
    a.name.localeCompare(b.name, 'id'));
  return { active, nikReady, npwpFilled, issues };
}

/** Builds the BPA1 rows for one tax year. Employees that cannot be exported yet are listed in `pending`. */
export function buildBpa1Report({ year, finalSlips, priorSlips, profiles }: Bpa1BuildInput): Bpa1Report {
  const pending: Bpa1Pending[] = [];
  const rows: Bpa1Row[] = [];
  const defaulted = new Map<string, { amount: number; employees: number }>();

  const priorByEmployee = new Map<string, PayrollSlipStateDocument[]>();
  for (const slip of priorSlips) {
    const id = slipEmployeeId(slip);
    if (!id) continue;
    const list = priorByEmployee.get(id) ?? [];
    list.push(slip);
    priorByEmployee.set(id, list);
  }

  // One BPA1 per employee and year: the latest final slip decides.
  const latestFinal = new Map<string, { slip: PayrollSlipStateDocument; count: number }>();
  for (const slip of finalSlips) {
    const parts = parseBpa1Period(slip.period);
    const id = slipEmployeeId(slip);
    if (!parts || parts.year !== year || !id) continue;
    const current = latestFinal.get(id);
    if (!current) {
      latestFinal.set(id, { slip, count: 1 });
    } else {
      const newer = String(slip.period).replace('-', '_') > String(current.slip.period).replace('-', '_');
      latestFinal.set(id, { slip: newer ? slip : current.slip, count: current.count + 1 });
    }
  }

  for (const [employeeId, { slip: finalSlip, count }] of latestFinal) {
    const period = String(finalSlip.period);
    const parts = parseBpa1Period(period)!;
    const profile = profiles.get(employeeId);
    const name = profileName(profile, employeeId);
    const hold = (reason: Bpa1PendingReason, message: string) => {
      pending.push({ employeeId, name, period, reason, message });
    };

    if (profile === undefined) {
      hold('profile_missing', 'Data pegawai tidak ditemukan di Data Pegawai.');
      continue;
    }
    if (!isImmutablePayrollStatus(finalSlip.status)) {
      hold('not_sealed', 'Slip masa pajak terakhir belum dikunci.');
      continue;
    }

    const ledger = readPayrollSlipLedger(finalSlip);
    const inputs = readFinalPph21Inputs(ledger.finalPph21, period);
    if (!inputs) {
      hold('inputs_missing', 'Data Pajak (bruto, iuran, zakat, PPh 21 sebelumnya) belum diisi pada slip.');
      continue;
    }
    const currentGross = ledger.pph21Gross;
    if (typeof currentGross !== 'number' || !Number.isFinite(currentGross) || currentGross < 0) {
      hold('gross_missing', 'Bruto PPh 21 tidak tersimpan pada slip yang dikunci.');
      continue;
    }
    const resolved = resolveEmployeeTin(profile);
    if (!resolved) {
      const problems = taxIdentityProblems(profile).map((problem) => TAX_IDENTITY_PROBLEM_LABELS[problem]);
      hold('identity_invalid', problems.length ? `${problems.join('; ')}.` : 'NIK atau NPWP belum diisi.');
      continue;
    }

    const warnings: Bpa1Warning[] = [];
    const warn = (code: Bpa1Warning['code'], message: string) => warnings.push({ code, message });

    const calc = calculateFinalPph21(currentGross, inputs);
    const monthEnd = parts.month;
    const monthStart = monthEnd - inputs.monthsWorked + 1;
    const status: Bpa1Row['status'] = monthStart === 1 && monthEnd === 12 ? 'FullYear' : 'PartialYear';
    const grossTotal = Math.round(inputs.priorGross + currentGross);

    // Income columns: the final slip plus the sealed earlier slips of the same
    // year. The total stays the verified gross; Gaji takes what the labelled
    // rows do not explain, so the columns always add up to it.
    const split = splitBpa1Earnings(ledger.earnings ?? [], ledger.deductions ?? []);
    const missingMonths: number[] = [];
    const sealedPrior = new Map<number, PayrollSlipStateDocument>();
    for (const slip of priorByEmployee.get(employeeId) ?? []) {
      const priorParts = parseBpa1Period(slip.period);
      if (!priorParts || priorParts.year !== year || priorParts.month >= monthEnd || priorParts.month < monthStart) continue;
      if (isImmutablePayrollStatus(slip.status)) sealedPrior.set(priorParts.month, slip);
    }
    for (let month = monthStart; month < monthEnd; month += 1) {
      const slip = sealedPrior.get(month);
      if (!slip) {
        missingMonths.push(month);
        continue;
      }
      const prior = readPayrollSlipLedger(slip);
      const priorSplit = splitBpa1Earnings(prior.earnings ?? [], prior.deductions ?? []);
      split.salary += priorSplit.salary;
      split.otherBenefit += priorSplit.otherBenefit;
      split.honorarium += priorSplit.honorarium;
      split.insurance += priorSplit.insurance;
      split.bonus += priorSplit.bonus;
      for (const [label, amount] of priorSplit.defaulted) {
        split.defaulted.set(label, (split.defaulted.get(label) ?? 0) + amount);
      }
    }
    if (missingMonths.length) {
      warn('prior_slips_missing',
        `Slip bulan ${missingMonths.join(', ')} belum terkunci atau tidak ada; rincian kolom memakai bulan yang tersedia, total bruto tetap dari input Pajak.`);
    }

    let otherBenefit = Math.max(0, Math.round(split.otherBenefit));
    let honorarium = Math.max(0, Math.round(split.honorarium));
    let insurance = Math.max(0, Math.round(split.insurance));
    let bonus = Math.max(0, Math.round(split.bonus));
    let useDefaulted = true;
    if (otherBenefit + honorarium + insurance + bonus > grossTotal) {
      otherBenefit = 0; honorarium = 0; insurance = 0; bonus = 0;
      useDefaulted = false;
      warn('breakdown_fallback',
        'Rincian slip melebihi bruto PPh 21 setahun; seluruh bruto dicatat sebagai Gaji (total tetap benar).');
    }
    const salary = grossTotal - otherBenefit - honorarium - insurance - bonus;

    const slipFinalTax = Math.round(sumMoneyFields(ledger.taxes));
    if (Math.abs(slipFinalTax - calc.balance) > 1) {
      warn('ledger_tax_differs',
        `PPh 21 pada slip final (${rupiah(slipFinalTax)}) berbeda dari perhitungan ulang (${rupiah(calc.balance)}).`);
    }
    if (status === 'PartialYear') {
      warn('part_year',
        `Masa kerja ${inputs.monthsWorked} bulan (${monthStart}–${monthEnd}): bandingkan PPh 21 hasil hitung Coretax dengan lembar PEMERIKSAAN sebelum menerbitkan.`);
    }
    if (ledger.pph21BpjsPending === true) {
      warn('bpjs_pending',
        'Rincian BPJS belum lengkap saat slip dikunci; bruto PPh 21 mungkin masih memuat iuran JHT/JP yang dibayar pemberi kerja.');
    }
    if (ledger.pph21BpjsEstimated === true) {
      warn('bpjs_estimated', 'Porsi JHT/JP pemberi kerja memakai perkiraan standar, belum dikonfirmasi.');
    }
    if (resolved.source === 'npwp') {
      warn('tin_from_npwp', 'NIK tidak valid; NPWP dipakai sebagai identitas.');
    }
    const npwp = readEmployeeNpwp(profile);
    if (npwp && npwp.length !== 15 && npwp.length !== 16) {
      warn('npwp_invalid', 'NPWP harus 15 atau 16 digit; NIK yang dipakai.');
    }
    let position = profilePosition(profile);
    if (!position) {
      position = BPA1_FALLBACK_POSITION;
      warn('position_missing', `Jabatan kosong di Data Pegawai; dipakai "${BPA1_FALLBACK_POSITION}".`);
    }
    if (count > 1) {
      warn('multiple_final_slips', 'Ada lebih dari satu slip masa pajak terakhir pada tahun ini; yang terbaru dipakai.');
    }

    if (useDefaulted) {
      for (const [label, amount] of split.defaulted) {
        const entry = defaulted.get(label) ?? { amount: 0, employees: 0 };
        defaulted.set(label, { amount: entry.amount + amount, employees: entry.employees + 1 });
      }
    }

    rows.push({
      employeeId,
      name,
      tin: resolved.tin,
      tinSource: resolved.source,
      nik: readEmployeeNik(profile),
      npwp,
      position,
      period: period.replace('-', '_'),
      taxYear: year,
      monthStart,
      monthEnd,
      status,
      ptkpStatus: inputs.ptkpStatus,
      salary,
      otherBenefit,
      honorarium,
      insurance,
      natura: 0,
      bonus,
      grossTotal,
      pensionContribution: Math.round(inputs.retirementContributions),
      zakat: Math.round(inputs.eligibleZakat),
      withholdingDate: lastDayOfMonth(year, monthEnd),
      occupationalExpense: Math.round(calc.occupationalExpense),
      taxableIncome: Math.round(calc.taxableIncome),
      annualTax: Math.round(calc.annualTax),
      withheldBefore: Math.round(inputs.priorWithholding),
      finalBalance: Math.round(calc.balance),
      slipFinalTax,
      warnings,
    });
  }

  const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, 'id');
  rows.sort(byName);
  pending.sort(byName);

  return {
    year,
    rows,
    pending,
    identity: checkLoyalisIdentities(profiles),
    defaultedLabels: [...defaulted]
      .map(([label, entry]) => ({ label, amount: Math.round(entry.amount), employees: entry.employees }))
      .sort((a, b) => b.amount - a.amount),
    totals: summarizeBpa1Rows(rows),
  };
}

export function summarizeBpa1Rows(rows: readonly Bpa1Row[]): Bpa1Totals {
  return rows.reduce<Bpa1Totals>((total, row) => ({
    employees: total.employees + 1,
    grossTotal: total.grossTotal + row.grossTotal,
    annualTax: total.annualTax + row.annualTax,
    withheldBefore: total.withheldBefore + row.withheldBefore,
    finalBalance: total.finalBalance + row.finalBalance,
  }), { employees: 0, grossTotal: 0, annualTax: 0, withheldBefore: 0, finalBalance: 0 });
}

export const BPA1_PENDING_LABELS: Record<Bpa1PendingReason, string> = {
  not_sealed: 'Slip belum dikunci',
  inputs_missing: 'Data Pajak belum diisi',
  gross_missing: 'Bruto PPh 21 tidak ada',
  profile_missing: 'Data pegawai tidak ada',
  identity_invalid: 'NIK/NPWP belum valid',
};
