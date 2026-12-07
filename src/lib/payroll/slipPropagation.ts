import {
  defaultPayrollPeriodToken,
  isImmutablePayrollStatus,
  previousPayrollPeriodToken,
  type MoneyField,
} from './domain';
import { isDeveloperAllowanceLabel } from './developerAllowance';
import { isSocialComponentEarning } from './bpjsEarnings';

/**
 * Rules for pushing an employee-profile edit onto an already-saved payslip.
 *
 * The slip is recomputed in full from the profile, but only the labels the
 * profile actually owns are overlaid onto the stored arrays. Rows Finance types
 * by hand (Revisi Gaji), rows sourced from other systems (koperasi loans,
 * presence, SPJ and the rekap columns) keep their stored value and position.
 *
 * This module is pure — no Firebase — so the whole rule set is unit tested.
 */

export type SlipFieldKind = 'earnings' | 'deductions';

/**
 * Where drift is recorded when a slip could not be updated in place. Keyed by
 * the slip id, so a manual save_draft can clear it.
 */
export const DRIFT_NOTICES_COLLECTION = 'PayrollProfileDriftNotices';

/** Labels whose amount is fully determined by the employee document. */
const PROFILE_OWNED_EARNINGS = new Set([
  'gaji pokok',
  't. keluarga',
  't. fungsional',
  'kepangkatan',
  'instruksional',
  't. hari tua',
  't. bpjs tk',
  't. bpjs kes',
  'beras',
  'tunjangan beras',
  'bpjs (tunjangan)',
]);

const PROFILE_OWNED_DEDUCTIONS = new Set([
  'koperasi rochmad',
  'bpjs',
  'tabungan hari tua bni simponi',
  'tabungan',
  'zakat infaq sodaqoh',
  'pinlu/tagihan',
]);

/**
 * Structural rows carry the position name — and its 50% suffix — inside the
 * label, so they are matched by prefix rather than by exact text. A renamed or
 * re-valued position therefore removes the old row and appends the new one.
 */
const STRUCTURAL_LABEL_PREFIX = 'struktural: ';

/** Shared by every owned-label predicate (profile, Uraian, Vakasi) so "the same row" always means the same string comparison. */
export function normalizeLabel(label: string): string {
  return label.trim().toLocaleLowerCase('id-ID');
}

export function isProfileOwnedLabel(kind: SlipFieldKind, label: string): boolean {
  const normalized = normalizeLabel(label);
  if (kind === 'deductions') return PROFILE_OWNED_DEDUCTIONS.has(normalized);
  return (
    PROFILE_OWNED_EARNINGS.has(normalized) ||
    isSocialComponentEarning(label) ||
    isDeveloperAllowanceLabel(label) ||
    normalized.startsWith(STRUCTURAL_LABEL_PREFIX)
  );
}

export interface SlipFieldChange {
  kind: SlipFieldKind;
  label: string;
  /** null when the row did not exist before. */
  oldValue: number | null;
  /** null when the row is being removed. */
  newValue: number | null;
}

/** Decides whether a given label belongs to the source doing the propagating. */
export type OwnedLabelPredicate = (label: string) => boolean;

/**
 * Overlay the owned subset of `fresh` onto `stored`.
 *
 * Mirrors the merge the Refresh Massal flow already applies, so automatic
 * propagation and a manual refresh can never produce different arrays:
 * An owned label gets one canonical row. Replace its first stored row, remove
 * any duplicates, and append missing labels. Keep unowned rows in place.
 *
 * The ownership predicate is supplied by the caller so every propagation
 * source (employee profile, Uraian rekap, Loyalis presence) shares one merge
 * implementation and can only ever touch the rows it is authoritative for.
 */
export function mergeOwnedFields(
  stored: readonly MoneyField[],
  fresh: readonly MoneyField[],
  isOwned: OwnedLabelPredicate,
  kind: SlipFieldKind,
): { merged: MoneyField[]; changes: SlipFieldChange[] } {
  const changes: SlipFieldChange[] = [];
  const freshOwned = new Map<string, MoneyField>();
  for (const field of fresh) {
    if (isOwned(field.label)) {
      freshOwned.set(normalizeLabel(field.label), field);
    }
  }

  const merged: MoneyField[] = [];
  const seen = new Set<string>();
  for (const field of stored) {
    if (!isOwned(field.label)) {
      merged.push(field);
      continue;
    }
    const key = normalizeLabel(field.label);
    const replacement = freshOwned.get(key);
    if (!replacement || seen.has(key)) {
      changes.push({ kind, label: field.label, oldValue: field.amount, newValue: null });
      continue;
    }
    seen.add(key);
    if (replacement.amount !== field.amount) {
      changes.push({
        kind,
        label: field.label,
        oldValue: field.amount,
        newValue: replacement.amount,
      });
    }
    merged.push({ ...field, amount: replacement.amount });
  }

  for (const [key, field] of freshOwned) {
    if (seen.has(key)) continue;
    merged.push({ label: field.label, amount: field.amount });
    changes.push({ kind, label: field.label, oldValue: null, newValue: field.amount });
  }

  return { merged, changes };
}

/**
 * Last line of defence, run inside the write transaction: if a gathering bug
 * ever moved a row the source does not own, abort rather than corrupt the slip.
 */
export function assertOnlyOwnedChanged(
  stored: readonly MoneyField[],
  merged: readonly MoneyField[],
  isOwned: OwnedLabelPredicate,
): void {
  const mergedByLabel = new Map<string, number>();
  for (const field of merged) {
    if (!isOwned(field.label)) {
      mergedByLabel.set(normalizeLabel(field.label), field.amount);
    }
  }
  for (const field of stored) {
    if (isOwned(field.label)) continue;
    const key = normalizeLabel(field.label);
    if (!mergedByLabel.has(key)) {
      throw new Error(`Propagasi menghapus baris di luar sumbernya: ${field.label}`);
    }
    if (mergedByLabel.get(key) !== field.amount) {
      throw new Error(`Propagasi mengubah nilai di luar sumbernya: ${field.label}`);
    }
  }
}

export function mergeProfileOwnedFields(
  stored: readonly MoneyField[],
  fresh: readonly MoneyField[],
  kind: SlipFieldKind,
): { merged: MoneyField[]; changes: SlipFieldChange[] } {
  return mergeOwnedFields(stored, fresh, (label) => isProfileOwnedLabel(kind, label), kind);
}

export function assertOnlyProfileOwnedChanged(
  stored: readonly MoneyField[],
  merged: readonly MoneyField[],
  kind: SlipFieldKind,
): void {
  assertOnlyOwnedChanged(stored, merged, (label) => isProfileOwnedLabel(kind, label));
}

export type PropagationOutcome =
  | 'updated'
  | 'unchanged'
  | 'no_slip'
  | 'period_closed'
  | 'blocked_status'
  | 'immutable';

export type SlipPropagationClass =
  | Exclude<PropagationOutcome, 'updated' | 'unchanged'>
  | 'eligible';

export function classifySlipForPropagation(
  slipExists: boolean,
  status: unknown,
  periodClosed: boolean,
): SlipPropagationClass {
  if (periodClosed) return 'period_closed';
  // No slip document means the payroll page still computes from the profile on
  // read, so it is already correct and needs no write.
  if (!slipExists) return 'no_slip';
  if (isImmutablePayrollStatus(status)) return 'immutable';
  if (status === 'draft' || status === undefined || status === null) return 'eligible';
  // Unknown historical states are never rewritten automatically.
  return 'blocked_status';
}

/**
 * The periods an edit made now should reach: the month being compiled plus the
 * current month, minus anything already closed.
 *
 * Deliberately bounded to the previous and current month — sweeping every draft
 * the employee owns would rewrite a months-old period nobody ever closed.
 */
export function resolvePropagationPeriods(
  now: Date,
  isPeriodClosed: (period: string) => boolean,
): string[] {
  const current = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const previous = previousPayrollPeriodToken(now);
  const candidates =
    defaultPayrollPeriodToken(now, isPeriodClosed(previous)) === previous
      ? [previous, current]
      : [current];
  return candidates.filter((period) => !isPeriodClosed(period));
}

/**
 * Profile paths that move money. Used only to word the confirmation message —
 * propagation itself always runs, because an under-inclusive list here would
 * silently reintroduce the stale-slip bug for whichever field was forgotten.
 */
export const PAY_RELEVANT_FIELD_PATHS: readonly string[] = [
  'ptkp_status',
  'ptkpStatus',
  'tax_profile.',
  'bpjs.',
  'salaryProfile.',
  'kepangkatan.',
  'academic_and_tier.',
  'family_allowance_metrics.',
  'employment_profile.structural_positions',
  'employment_profile.date_of_hire',
  'employment_profile.date_recognized',
  'employment_profile.department_unit',
  'employment_profile.job_role',
  't_instruksional',
  't_developer',
  'savings.',
  'ziz.',
  'tht.',
  'pinlu.',
  'deductions.',
  'employment.jobCategory',
  'employment.startDate',
];

export function isPayRelevantChange(changedFields: readonly string[]): boolean {
  return changedFields.some((field) =>
    PAY_RELEVANT_FIELD_PATHS.some((path) => field === path || field.startsWith(path)),
  );
}

/**
 * Input fields whose *own* change is invisible in a generic before/after diff,
 * because the money they drive is computed under a differently-named label
 * (Gaji Pokok, Tunjangan Fungsional, ...) rather than stored on the field
 * itself. Direct-value fields (bpjs.*, salaryProfile.tunjanganBeras, ...) are
 * deliberately left out here — their own diff row already shows the exact
 * amount, so flagging them again would just be noise.
 *
 * Used only to annotate the pre-save employee-edit change log with which
 * earning a field feeds; it never gates or alters propagation itself.
 */
export interface PayImpactRule {
  /** Field path, matched the same prefix-or-exact way as PAY_RELEVANT_FIELD_PATHS. */
  path: string;
  /** Slip earning label(s) this field's value ultimately feeds. */
  labels: readonly string[];
}

const GAJI_POKOK_LABELS = ['Gaji Pokok', 'Tunjangan Hari Tua'] as const;

export const PAY_IMPACT_RULES: readonly PayImpactRule[] = [
  { path: 'academic_and_tier.education_level', labels: ['Tunjangan Fungsional'] },
  { path: 'academic_and_tier.functional_tier', labels: ['Tunjangan Fungsional'] },
  { path: 'academic_and_tier.level_code', labels: GAJI_POKOK_LABELS },
  { path: 'employment_profile.date_of_hire', labels: GAJI_POKOK_LABELS },
  { path: 'employment_profile.date_recognized', labels: GAJI_POKOK_LABELS },
  { path: 'kepangkatan.cummulativeCredit', labels: ['Kepangkatan'] },
  { path: 'family_allowance_metrics.', labels: ['Tunjangan Keluarga'] },
  { path: 'employment_profile.structural_positions', labels: ['Tunjangan Struktural'] },
];

/** Earning label(s) a changed field feeds, for surfacing in the change log. Empty when the field's own diff already shows the affected amount directly. */
export function getPayImpactLabels(field: string): readonly string[] {
  const labels = new Set<string>();
  for (const rule of PAY_IMPACT_RULES) {
    if (field === rule.path || field.startsWith(rule.path)) {
      rule.labels.forEach((label) => labels.add(label));
    }
  }
  return Array.from(labels);
}
