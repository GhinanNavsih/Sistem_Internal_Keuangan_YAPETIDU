/**
 * The tax identity of an employee as DJP Coretax files expect it.
 *
 * One reader for NIK and NPWP, so the monthly Coretax export and the annual
 * BPA1 export cannot disagree about where the number lives. Employee profiles
 * store the NPWP under `personal_info.tax_id_npwp` (Data Pegawai writes it
 * there); the older Coretax export read `personal_info.npwp` and so always saw
 * it empty.
 */

type Loose = Record<string, unknown>;

const asRecord = (value: unknown): Loose =>
  value && typeof value === 'object' ? (value as Loose) : {};

/** Digits only; a number that lost precision (> 2^53) reads as empty. */
export function digitsOnly(value: unknown): string {
  if (typeof value === 'number') return Number.isSafeInteger(value) ? String(value) : '';
  if (typeof value !== 'string') return '';
  return value.replace(/\D/g, '');
}

function firstFilled(...values: unknown[]): string {
  for (const value of values) {
    const digits = digitsOnly(value);
    if (digits) return digits;
  }
  return '';
}

export function readEmployeeNik(employee: unknown): string {
  const record = asRecord(employee);
  return firstFilled(asRecord(record.personal_info).nik, record.nik);
}

export function readEmployeeNpwp(employee: unknown): string {
  const record = asRecord(employee);
  const personal = asRecord(record.personal_info);
  return firstFilled(personal.tax_id_npwp, personal.npwp, record.tax_id_npwp, record.npwp);
}

/** A 15-digit NPWP becomes a 16-digit TIN by a leading zero (DJP's own rule). */
export function npwpToTin(npwpDigits: string): string | null {
  if (npwpDigits.length === 16) return npwpDigits;
  if (npwpDigits.length === 15) return `0${npwpDigits}`;
  return null;
}

export interface EmployeeTin {
  tin: string;
  source: 'nik' | 'npwp';
}

/**
 * The 16-digit identifier Coretax takes for an individual. DJP's BPA1 converter
 * asks for the NIK ("Diisi dengan NIK pegawai"), so a valid NIK wins; an NPWP
 * is the fallback for someone whose NIK is missing or malformed.
 */
export function resolveEmployeeTin(employee: unknown): EmployeeTin | null {
  const nik = readEmployeeNik(employee);
  if (nik.length === 16) return { tin: nik, source: 'nik' };
  const tin = npwpToTin(readEmployeeNpwp(employee));
  return tin ? { tin, source: 'npwp' } : null;
}

export type TaxIdentityProblem = 'nik_missing' | 'nik_invalid' | 'npwp_invalid';

/** What is wrong with the identity numbers, for the data-readiness list. */
export function taxIdentityProblems(employee: unknown): TaxIdentityProblem[] {
  const problems: TaxIdentityProblem[] = [];
  const nik = readEmployeeNik(employee);
  if (!nik) problems.push('nik_missing');
  else if (nik.length !== 16) problems.push('nik_invalid');
  const npwp = readEmployeeNpwp(employee);
  if (npwp && npwp.length !== 15 && npwp.length !== 16) problems.push('npwp_invalid');
  return problems;
}

export const TAX_IDENTITY_PROBLEM_LABELS: Record<TaxIdentityProblem, string> = {
  nik_missing: 'NIK belum diisi',
  nik_invalid: 'NIK harus 16 digit',
  npwp_invalid: 'NPWP harus 15 atau 16 digit',
};
