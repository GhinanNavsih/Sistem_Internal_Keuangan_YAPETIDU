import {
  EMPLOYMENT_CONTRIBUTION_FIELDS,
  HEALTH_CONTRIBUTION_FIELDS,
  type BpjsContributionDetails,
} from './bpjsContributionDetails';
import type { MoneyField } from './domain';

const EMPLOYMENT_ALLOWANCE = 'T. BPJS TK';
const HEALTH_ALLOWANCE = 'T. BPJS KES';
const COMBINED_ALLOWANCE = 'BPJS (Tunjangan)';
const healthLabel = (label: string) => 'Jaminan Kesehatan — ' + label;
const key = (label: string) => label.trim().toLowerCase();
const normalizedSet = (labels: readonly string[]) => new Set(labels.map(key));

const employmentComponents = normalizedSet(EMPLOYMENT_CONTRIBUTION_FIELDS.map(([, label]) => label));
const healthComponents = normalizedSet(HEALTH_CONTRIBUTION_FIELDS.map(([, label]) => healthLabel(label)));
const employmentBundles = normalizedSet([
  EMPLOYMENT_ALLOWANCE, 'BPJS TK', 'Tunjangan Jaminan Sosial Ketenagakerjaan', 'Jaminan Sosial Ketenagakerjaan',
]);
const healthBundles = normalizedSet([HEALTH_ALLOWANCE, 'BPJS KES', 'Tunjangan Jaminan Kesehatan', 'Jaminan Kesehatan']);
const combinedBundles = normalizedSet([COMBINED_ALLOWANCE, 'Tunjangan Jaminan Sosial']);

export function socialEarningGroup(label: string): 'employment' | 'health' | 'combined' | null {
  const normalized = key(label);
  if (employmentBundles.has(normalized) || employmentComponents.has(normalized)) return 'employment';
  if (healthBundles.has(normalized) || healthComponents.has(normalized)) return 'health';
  if (combinedBundles.has(normalized)) return 'combined';
  return null;
}

export function isSocialComponentEarning(label: string): boolean {
  const normalized = key(label);
  return employmentComponents.has(normalized) || healthComponents.has(normalized);
}

export function collapseSocialEarnings(fields: readonly MoneyField[]): MoneyField[] {
  if (!fields.some((field) => isSocialComponentEarning(field.label))) return [...fields];
  const result: MoneyField[] = [];
  const groups = new Map<string, MoneyField>();
  for (const field of fields) {
    const group = socialEarningGroup(field.label);
    if (!group || group === 'combined') {
      result.push(field);
      continue;
    }
    const existing = groups.get(group);
    if (existing) existing.amount += field.amount;
    else {
      const bundled = { label: group === 'employment' ? EMPLOYMENT_ALLOWANCE : HEALTH_ALLOWANCE, amount: field.amount };
      result.push(bundled);
      groups.set(group, bundled);
    }
  }
  return result;
}

type Contribution = { label: string; amount: number | null };

function fitRupiah(entries: Contribution[], allowance: number, tolerance: number): MoneyField[] | null {
  if (entries.some(({ amount }) => amount === null)) return null;
  const sum = entries.reduce((total, { amount }) => total + (amount ?? 0), 0);
  if (sum === 0 && allowance > 0) return null;
  if (Math.abs(Math.round(sum) - allowance) > tolerance) return null;
  const rounded = entries.map(({ label, amount }) => ({ label, amount: Math.round(amount ?? 0) }));
  const delta = allowance - rounded.reduce((total, { amount }) => total + amount, 0);
  const largest = rounded.reduce((index, field, i) => field.amount > rounded[index].amount ? i : index, 0);
  if (rounded[largest].amount + delta < 0) return null;
  rounded[largest].amount += delta;
  return rounded;
}

/** Expand only funded, reconcilable amounts. Saved component rows are idempotent. */
export function splitSocialAllowanceEarnings(
  fields: MoneyField[],
  details: BpjsContributionDetails | null,
): MoneyField[] {
  if (!details) return fields;
  const present = new Set(fields.filter((field) => isSocialComponentEarning(field.label))
    .map((field) => socialEarningGroup(field.label)));
  const employment = EMPLOYMENT_CONTRIBUTION_FIELDS.map(([id, label]) => ({ id, label, amount: details.employment?.[id] ?? null }));
  const health = HEALTH_CONTRIBUTION_FIELDS.map(([id, label]) => ({ label: healthLabel(label), amount: details.healthShares?.[id] ?? null }));
  const splitEmployment = (amount: number, pensionOmission: boolean) =>
    fitRupiah(employment, amount, 0) ?? (pensionOmission && (details.employment?.jp ?? 0) > 0
      ? fitRupiah(employment.map((row) => row.id === 'jp' ? { ...row, amount: 0 } : row), amount, 0)
      : null);
  // The source and the paid health amounts use different whole-rupiah rounding.
  const splitHealth = (amount: number) => fitRupiah(health, amount, 1);
  const bundleCounts = new Map<string, number>();
  for (const field of fields) {
    const group = socialEarningGroup(field.label);
    if (group && !isSocialComponentEarning(field.label)) bundleCounts.set(group, (bundleCounts.get(group) ?? 0) + 1);
  }
  const expanded = fields.flatMap((field) => {
    if (field.amount <= 0) return [field];
    const label = key(field.label);
    if (employmentBundles.has(label) && !present.has('employment') && bundleCounts.get('employment') === 1 && !bundleCounts.has('combined')) {
      return splitEmployment(field.amount, true) ?? [field];
    }
    if (healthBundles.has(label) && !present.has('health') && bundleCounts.get('health') === 1 && !bundleCounts.has('combined')) {
      return splitHealth(field.amount) ?? [field];
    }
    if (combinedBundles.has(label) && present.size === 0 && bundleCounts.get('combined') === 1 && bundleCounts.size === 1) {
      const employmentTotal = details.employment?.total;
      const healthTotal = details.healthTotal;
      if (employmentTotal == null || healthTotal == null ||
        Math.round(employmentTotal) + Math.round(healthTotal) !== field.amount) return [field];
      const labor = Math.round(employmentTotal);
      const medical = field.amount - labor;
      return [
        ...(splitEmployment(labor, false) ?? [{ label: EMPLOYMENT_ALLOWANCE, amount: labor }]),
        ...(splitHealth(medical) ?? [{ label: HEALTH_ALLOWANCE, amount: medical }]),
      ];
    }
    return [field];
  });
  return expanded.length > 100 ? fields : expanded;
}
