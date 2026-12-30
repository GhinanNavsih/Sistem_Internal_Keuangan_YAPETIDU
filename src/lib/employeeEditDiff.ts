// Field-by-field diff of an employee record, used for the change log and "Batal Simpan".

export interface EmployeeFieldChange {
  field: string;
  oldValue: any;
  newValue: any;
}

const KTP_FIELD = 'personal_info.ktp_document';

// The KTP reference belongs to the upload route. Profile saves, the change log
// and reverts must leave it alone.
export const withoutKtpDocument = (info: object | null | undefined): Record<string, unknown> => {
  const copy: Record<string, unknown> = { ...(info || {}) };
  delete copy.ktp_document;
  return copy;
};

function diffFields(oldObj: any, newObj: any, prefix: string): EmployeeFieldChange[] {
  const diffs: EmployeeFieldChange[] = [];

  const getValueString = (val: any): any => {
    if (val && typeof val.toDate === 'function') {
      return val.toDate().toISOString().split('T')[0];
    }
    if (val && typeof val === 'object' && val.seconds !== undefined) {
      return new Date(val.seconds * 1000).toISOString().split('T')[0];
    }
    return val;
  };

  const keys = new Set([...Object.keys(oldObj || {}), ...Object.keys(newObj || {})]);

  keys.forEach(key => {
    if (key === 'audit' || key === 'id' || key === 'updatedAt' || key === 'createdAt') return;

    const oldVal = oldObj ? oldObj[key] : undefined;
    const newVal = newObj ? newObj[key] : undefined;

    const resolvedOld = getValueString(oldVal);
    const resolvedNew = getValueString(newVal);

    if (resolvedOld === resolvedNew) return;

    // If both are objects (and not null/timestamps), recurse
    if (
      resolvedOld && resolvedNew &&
      typeof resolvedOld === 'object' && typeof resolvedNew === 'object' &&
      !(oldVal && typeof oldVal.toDate === 'function') &&
      !(newVal && typeof newVal.toDate === 'function') &&
      !(oldVal && oldVal.seconds !== undefined) &&
      !(newVal && newVal.seconds !== undefined)
    ) {
      diffs.push(...diffFields(oldVal, newVal, prefix ? `${prefix}.${key}` : key));
    } else {
      diffs.push({
        field: prefix ? `${prefix}.${key}` : key,
        oldValue: resolvedOld === undefined ? null : resolvedOld,
        newValue: resolvedNew === undefined ? null : resolvedNew,
      });
    }
  });

  return diffs;
}

export function getObjectDiff(oldObj: any, newObj: any): EmployeeFieldChange[] {
  if (!oldObj?.personal_info && !newObj?.personal_info) return diffFields(oldObj, newObj, '');
  // Both sides get a map, so a side without personal_info is still compared field
  // by field. A whole `personal_info: null` row would revert by erasing the KTP.
  return diffFields(
    { ...oldObj, personal_info: withoutKtpDocument(oldObj?.personal_info) },
    { ...newObj, personal_info: withoutKtpDocument(newObj?.personal_info) },
    '',
  );
}

/** Removes KTP rows from changes staged by an earlier build of the page. */
export function withoutKtpChanges<T extends EmployeeFieldChange>(changes: T[]): EmployeeFieldChange[] {
  return changes.flatMap((change): EmployeeFieldChange[] => {
    if (change.field === KTP_FIELD || change.field.startsWith(`${KTP_FIELD}.`)) return [];
    if (change.field === 'personal_info') {
      return getObjectDiff({ personal_info: change.oldValue }, { personal_info: change.newValue });
    }
    return [change];
  });
}

// Rows for an array (dependent history, structural positions) are descriptions or
// single elements, not stored values: writing them back would turn the array into
// a map or a string. A revert needs the whole array from before the edit.

export interface ArraySnapshot {
  /** Stored array before the first unconfirmed edit; null when there was none. */
  before: unknown[] | null;
  /** Array written by the latest edit; a revert is only safe while it is still stored. */
  after: unknown[] | null;
}

interface RevertibleEdit<T extends EmployeeFieldChange> {
  changes: T[];
  dependentsSnapshot?: ArraySnapshot;
  positionsSnapshot?: ArraySnapshot;
}

const ARRAY_FIELDS = [
  {
    key: 'dependentsSnapshot',
    parent: 'family_allowance_metrics',
    field: 'family_allowance_metrics.dependents',
    // The child counts summarize the history, so they stay with it.
    follows: 'family_allowance_metrics.children_',
  },
  {
    key: 'positionsSnapshot',
    parent: 'employment_profile',
    field: 'employment_profile.structural_positions',
    // The job title is taken from the positions.
    follows: 'employment_profile.job_role',
  },
] as const;

export type ArraySnapshotKey = (typeof ARRAY_FIELDS)[number]['key'];

const arrayField = (key: ArraySnapshotKey) => ARRAY_FIELDS.find((entry) => entry.key === key)!;

const isRowOf = (field: string, change: EmployeeFieldChange) =>
  change.field === field || change.field.startsWith(`${field}.`);

/** Equality of stored values: key order and undefined keys do not count. */
function sameStored(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  if (Array.isArray(left) !== Array.isArray(right)) return false;
  return [...new Set([...Object.keys(left), ...Object.keys(right)])]
    .every((key) => sameStored(left[key], right[key]));
}

/** Undefined when the stored value is not something a revert should write back. */
export function arraySnapshot(before: unknown, after: unknown): ArraySnapshot | undefined {
  const asStored = (value: unknown) => (Array.isArray(value) ? value : value == null ? null : undefined);
  const [from, to] = [asStored(before), asStored(after)];
  return from === undefined || to === undefined ? undefined : { before: from, after: to };
}

/** Snapshot to keep when a later save is folded into an already staged edit. */
export function mergeArraySnapshot(
  key: ArraySnapshotKey,
  staged: RevertibleEdit<EmployeeFieldChange>,
  next: ArraySnapshot | undefined,
): ArraySnapshot | undefined {
  if (!staged.changes.some((change) => isRowOf(arrayField(key).field, change))) return next;
  const kept = staged[key];
  // No snapshot (staged by an earlier build), or someone else changed the array in between.
  if (!kept || !next || !sameStored(kept.after, next.before)) return undefined;
  return { before: kept.before, after: next.after };
}

/**
 * The array as it was before an edit staged without a snapshot, rebuilt by
 * undoing its rows on the stored array, newest first. Undefined when a row no
 * longer matches what is stored, or does not say what was there: the names-only
 * row of Admin Karyawan, or a null that may stand for a missing key.
 */
function beforeFromRows(
  field: string,
  changes: EmployeeFieldChange[],
  stored: unknown,
): unknown[] | null | undefined {
  if (stored != null && !Array.isArray(stored)) return undefined;
  let value: any = structuredClone(stored ?? null);
  for (const change of changes.filter((row) => isRowOf(field, row)).reverse()) {
    const path = change.field.slice(field.length + 1).split('.').filter(Boolean);
    if (path.length === 0) {
      if (!sameStored(value, change.newValue)) return undefined;
      value = structuredClone(change.oldValue);
      continue;
    }
    const key = path.pop()!;
    const target = path.reduce((current, part) => current?.[part], value);
    if (!target || typeof target !== 'object') return undefined;
    if (!sameStored(target[key] ?? null, change.newValue)) return undefined;
    if (change.oldValue !== null) target[key] = structuredClone(change.oldValue);
    // A whole entry that was not there before; a field of an entry is ambiguous.
    else if (path.length === 0) delete target[key];
    else return undefined;
  }
  if (value === null) return null;
  if (!Array.isArray(value)) return undefined;
  // Entries added by the edit are gone from the end; a gap means the rows do not add up.
  while (value.length > 0 && !(value.length - 1 in value)) value.length -= 1;
  return Object.keys(value).length === value.length ? value : undefined;
}

/**
 * Splits a staged edit into the rows a revert writes back and the rows it must
 * leave alone. Each array is restored as a whole, or not at all.
 */
export function planRevert<T extends EmployeeFieldChange>(
  edit: RevertibleEdit<T>,
  stored: Partial<Record<ArraySnapshotKey, unknown>>,
): {
  apply: T[];
  held: T[];
  restore: { field: string; value: unknown[] | null }[];
} {
  let apply = edit.changes;
  const held = new Set<T>();
  const restore: { field: string; value: unknown[] | null }[] = [];
  for (const { key, parent, field, follows } of ARRAY_FIELDS) {
    if (!edit.changes.some((change) => isRowOf(field, change))) continue;
    const snapshot = edit[key];
    let before: unknown[] | null | undefined;
    if (snapshot) {
      if (sameStored(stored[key] ?? null, snapshot.after)) before = snapshot.before;
    } else if (key === 'positionsSnapshot') {
      // Dependent rows are descriptions, so only positions can be rebuilt.
      before = beforeFromRows(field, edit.changes, stored[key]);
    }
    if (before !== undefined) {
      apply = apply.filter((change) => !isRowOf(field, change));
      // A whole-object row already removes the array along with everything else.
      if (!apply.some((change) => change.field === parent)) restore.push({ field, value: before });
    } else {
      const isHeld = (change: T) => isRowOf(field, change)
        || change.field === parent || change.field.startsWith(follows);
      apply.filter(isHeld).forEach((change) => held.add(change));
      apply = apply.filter((change) => !isHeld(change));
    }
  }
  return { apply, held: edit.changes.filter((change) => held.has(change)), restore };
}

/** Nested merge payload for the rows of a revert plan. */
export function buildRevertPayload(
  plan: { apply: EmployeeFieldChange[]; restore: { field: string; value: unknown[] | null }[] },
  convert: { date: (date: Date) => unknown; removeField: () => unknown },
): Record<string, any> {
  const result: Record<string, any> = {};
  const assign = (field: string, value: unknown) => {
    const parts = field.split('.');
    const last = parts.pop()!;
    let current = result;
    for (const part of parts) {
      if (!current[part] || typeof current[part] !== 'object') current[part] = {};
      current = current[part];
    }
    current[last] = value;
  };
  for (const change of plan.apply) {
    let value = change.oldValue;
    // Convert ISO date strings back to Firestore Timestamps
    if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
      const date = new Date(value);
      if (!isNaN(date.getTime())) value = convert.date(date);
    }
    assign(change.field, value);
  }
  for (const { field, value } of plan.restore) assign(field, value ?? convert.removeField());
  return result;
}
