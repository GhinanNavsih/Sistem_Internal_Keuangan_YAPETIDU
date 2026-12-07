import { isSocialComponentEarning, socialEarningGroup } from './bpjsEarnings';
import type { MoneyField } from './domain';
import { normalizeLabel } from './slipPropagation';

export interface SlipRefreshFields {
  earnings: MoneyField[];
  deductions: MoneyField[];
}

export interface SlipRefreshDiff {
  type: keyof SlipRefreshFields;
  label: string;
  oldValue: number | null;
  newValue: number | null;
  socialEarnings?: MoneyField[];
}

export interface SlipRefreshPreview extends SlipRefreshFields {
  /** null means the comparison was prepared before a saved slip existed. */
  expectedRevision?: number | null;
}

export const refreshFieldKey = (diff: Pick<SlipRefreshDiff, 'type' | 'label' | 'socialEarnings'>): string =>
  diff.socialEarnings ? 'earnings::social-contributions' : `${diff.type}::${normalizeLabel(diff.label)}`;

function socialTotals(fields: MoneyField[]) {
  const totals = { employment: 0, health: 0, combined: 0 };
  for (const field of fields) {
    const group = socialEarningGroup(field.label);
    if (group) totals[group] += field.amount;
  }
  return totals;
}

function grouped(fields: readonly MoneyField[]): Map<string, MoneyField> {
  const result = new Map<string, MoneyField>();
  for (const field of fields) {
    const key = normalizeLabel(field.label);
    const previous = result.get(key);
    result.set(key, { label: previous?.label || field.label, amount: (previous?.amount || 0) + field.amount });
  }
  return result;
}

/** A base row and multiple events can share a label; compare their total once. */
export function diffSlipRefresh(current: SlipRefreshFields, fresh: SlipRefreshFields): SlipRefreshDiff[] {
  const result: SlipRefreshDiff[] = [];
  for (const type of ['earnings', 'deductions'] as const) {
    const normalField = (field: MoneyField) => type === 'deductions' || !socialEarningGroup(field.label);
    const previous = grouped(current[type].filter(normalField));
    const next = grouped(fresh[type].filter(normalField));
    for (const key of new Set([...previous.keys(), ...next.keys()])) {
      const before = previous.get(key);
      const after = next.get(key);
      const oldValue = before?.amount ?? null;
      const newValue = after?.amount ?? null;
      if (oldValue !== newValue) result.push({ type, label: after?.label || before!.label, oldValue, newValue });
    }
  }
  const previousSocial = current.earnings.filter((field) => socialEarningGroup(field.label));
  const nextSocial = fresh.earnings.filter((field) => socialEarningGroup(field.label));
  const before = socialTotals(previousSocial);
  const after = socialTotals(nextSocial);
  const previousTotal = before.employment + before.health + before.combined;
  const nextTotal = after.employment + after.health + after.combined;
  const previousComponents = grouped(previousSocial.filter((field) => isSocialComponentEarning(field.label)));
  const nextComponents = grouped(nextSocial.filter((field) => isSocialComponentEarning(field.label)));
  const changedComponents = [...nextComponents].some(([label, field]) => previousComponents.get(label)?.amount !== field.amount);
  if (changedComponents || previousTotal !== nextTotal || (!before.combined && !after.combined && before.employment !== after.employment)) {
    result.push({
      type: 'earnings',
      label: 'Tunjangan Jaminan Sosial',
      oldValue: previousSocial.length ? previousTotal : null,
      newValue: nextSocial.length ? nextTotal : null,
      socialEarnings: nextSocial,
    });
  }
  return result;
}

/** Replace every occurrence of a selected label; retain all unchecked rows. */
export function applySlipRefresh(current: SlipRefreshFields, diffs: readonly SlipRefreshDiff[], selected?: ReadonlySet<string>): SlipRefreshFields {
  const result: SlipRefreshFields = { earnings: [], deductions: [] };
  for (const type of ['earnings', 'deductions'] as const) {
    const selectedChanges = diffs.filter(diff => diff.type === type && (!selected || selected.has(refreshFieldKey(diff))));
    let socialReplacement = selectedChanges.find((diff) => diff.socialEarnings)?.socialEarnings;
    const replaceSocial = Boolean(socialReplacement);
    const changes = new Map(selectedChanges.filter((diff) => !diff.socialEarnings)
      .map(diff => [normalizeLabel(diff.label), diff]));
    for (const field of current[type]) {
      if (replaceSocial && socialEarningGroup(field.label)) {
        if (socialReplacement) result[type].push(...socialReplacement);
        socialReplacement = undefined;
        continue;
      }
      const key = normalizeLabel(field.label);
      if (!changes.has(key)) { result[type].push({ ...field }); continue; }
      const diff = changes.get(key)!;
      if (diff.newValue !== null) result[type].push({ label: diff.label, amount: diff.newValue });
      // Further occurrences of the same changed label are removed.
      changes.set(key, { ...diff, newValue: null });
    }
    if (socialReplacement) result[type].push(...socialReplacement);
    for (const diff of changes.values()) {
      if (diff.newValue !== null) result[type].push({ label: diff.label, amount: diff.newValue });
    }
  }
  return result;
}
