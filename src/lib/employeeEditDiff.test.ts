import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  arraySnapshot, buildRevertPayload, getObjectDiff, mergeArraySnapshot, planRevert,
  withoutKtpChanges, withoutKtpDocument,
} from './employeeEditDiff';

const ktp = { storagePath: 'employee_documents/ktp/BAK_001/a.jpg', fileName: 'a.jpg' };
const stored = { personal_info: { name: 'A', ktp_document: ktp }, savings: { deductionAmount: 0 } };

test('a save that drops the KTP reference logs only the edited field', () => {
  const saved = {
    personal_info: withoutKtpDocument(stored.personal_info),
    savings: { deductionAmount: 50000 },
  };
  assert.deepEqual(getObjectDiff(stored, saved), [
    { field: 'savings.deductionAmount', oldValue: 0, newValue: 50000 },
  ]);
});

test('a first or replaced KTP upload is never a change to revert', () => {
  const uploaded = { personal_info: { name: 'A', ktp_document: { fileName: 'b.jpg' } } };
  assert.deepEqual(getObjectDiff({ personal_info: { name: 'A' } }, uploaded), []);
  assert.deepEqual(getObjectDiff(stored, { ...uploaded, savings: stored.savings }), []);
  assert.deepEqual(getObjectDiff({}, { personal_info: { ktp_document: ktp } }), []);
});

test('a record without personal_info is compared field by field', () => {
  assert.deepEqual(getObjectDiff({}, { personal_info: { phone: '1', ktp_document: ktp } }), [
    { field: 'personal_info.phone', oldValue: null, newValue: '1' },
  ]);
});

test('KTP rows staged by an earlier build are removed', () => {
  const phone = { field: 'personal_info.phone', oldValue: '1', newValue: '2' };
  assert.deepEqual(withoutKtpChanges([
    { field: 'personal_info.ktp_document', oldValue: ktp, newValue: null },
    { field: 'personal_info.ktp_document.fileName', oldValue: 'a.jpg', newValue: 'b.jpg' },
    { field: 'personal_info', oldValue: null, newValue: { ktp_document: ktp } },
    phone,
  ]), [phone]);
});

const sd = { id: 'a', level: 'SD', enrolled_at: '2020-01-01' };
const sltp = { id: 'b', level: 'SLTP', enrolled_at: '2024-07-01' };
const convert = { date: (date: Date) => date, removeField: () => 'REMOVE' };
const dependentRow = { field: 'family_allowance_metrics.dependents.b', oldValue: null, newValue: 'Anak 2; SLTP' };
const countRow = { field: 'family_allowance_metrics.children_sltp', oldValue: 0, newValue: 1 };
const spouseRow = { field: 'family_allowance_metrics.spouse_count', oldValue: 0, newValue: 1 };
const staged = {
  changes: [spouseRow, countRow, dependentRow],
  dependentsSnapshot: arraySnapshot([sd], [sd, sltp]),
};

test('reverting a dependents edit writes back the original array', () => {
  // Read back with another key order, as Firestore may return it.
  const stored = [sd, { enrolled_at: sltp.enrolled_at, level: sltp.level, id: sltp.id }];
  const plan = planRevert(JSON.parse(JSON.stringify(staged)), { dependentsSnapshot: stored });
  assert.deepEqual(plan.held, []);
  assert.deepEqual(buildRevertPayload(plan, convert), {
    family_allowance_metrics: { spouse_count: 0, children_sltp: 0, dependents: [sd] },
  });
});

test('a record that had no dependents array loses the field again', () => {
  const plan = planRevert({ changes: [dependentRow], dependentsSnapshot: arraySnapshot(undefined, [sltp]) }, { dependentsSnapshot: [sltp] });
  assert.deepEqual(buildRevertPayload(plan, convert), { family_allowance_metrics: { dependents: 'REMOVE' } });
});

test('history is held back without a snapshot or after someone else changed it', () => {
  for (const plan of [
    planRevert({ changes: staged.changes }, { dependentsSnapshot: [sd, sltp] }),
    planRevert(staged, { dependentsSnapshot: [sd, sltp, { ...sltp, id: 'c' }] }),
  ]) {
    assert.deepEqual(plan.held, [countRow, dependentRow]);
    assert.deepEqual(buildRevertPayload(plan, convert), { family_allowance_metrics: { spouse_count: 0 } });
  }
});

test('a later save keeps the first array, unless the chain is broken', () => {
  const next = arraySnapshot([sd, sltp], [sd]);
  assert.deepEqual(mergeArraySnapshot('dependentsSnapshot', staged, next), { before: [sd], after: [sd] });
  assert.equal(mergeArraySnapshot('dependentsSnapshot', { changes: staged.changes }, next), undefined);
  assert.equal(mergeArraySnapshot('dependentsSnapshot', staged, arraySnapshot([sd], [sd])), undefined);
  assert.deepEqual(mergeArraySnapshot('dependentsSnapshot', { changes: [spouseRow] }, next), next);
});

const dekan = { name: 'Dekan', satker: 'FAI', allowance: 500000 };
const kaprodi = { name: 'Kaprodi', satker: 'FT', allowance: 250000 };
const positionsSnapshot = arraySnapshot([kaprodi], [kaprodi, dekan]);
const jobRow = { field: 'employment_profile.job_role', oldValue: 'Kaprodi', newValue: 'Dekan' };

test('a positions revert writes back the array, never element or name rows', () => {
  const before = { employment_profile: { job_role: 'Kaprodi', structural_positions: [kaprodi] } };
  const after = { employment_profile: { job_role: 'Dekan', structural_positions: [kaprodi, dekan] } };
  const namesOnly = [
    jobRow,
    { field: 'employment_profile.structural_positions', oldValue: 'Kaprodi (FT)', newValue: 'Kaprodi (FT), Dekan (FAI)' },
  ];
  for (const changes of [getObjectDiff(before, after), namesOnly]) {
    const plan = planRevert({ changes, positionsSnapshot }, { positionsSnapshot: [kaprodi, dekan] });
    assert.deepEqual(plan.held, []);
    assert.deepEqual(buildRevertPayload(plan, convert), before);
  }
});

test('positions and the job title are held back when the array cannot be restored', () => {
  const positionRow = { field: 'employment_profile.structural_positions.1', oldValue: null, newValue: dekan };
  const plan = planRevert(
    { ...staged, changes: [...staged.changes, jobRow, positionRow] },
    { dependentsSnapshot: [sd, sltp], positionsSnapshot: [dekan] },
  );
  assert.deepEqual(plan.held, [jobRow, positionRow]);
  assert.deepEqual(buildRevertPayload(plan, convert), {
    family_allowance_metrics: { spouse_count: 0, children_sltp: 0, dependents: [sd] },
  });
});

// Edits staged by the deployed page have no positionsSnapshot, only the rows of
// the diff, and reach the revert through localStorage.
const rektor = { name: 'Rektor', satker: 'UNIPDU', allowance: 900000 };
const profile = (positions?: unknown[]) => ({
  employment_profile: positions ? { structural_positions: positions } : {},
});
/** The page's staging: one diff per save, folded by field like setPendingEdits. */
function stagedByDeployedPage(...states: (unknown[] | undefined)[]) {
  const changes = getObjectDiff(profile(states[0]), profile(states[1]));
  for (let i = 2; i < states.length; i++) {
    for (const next of getObjectDiff(profile(states[i - 1]), profile(states[i]))) {
      const index = changes.findIndex((change) => change.field === next.field);
      if (index === -1) changes.push(next);
      else {
        changes[index].newValue = next.newValue;
        if (changes[index].oldValue === next.newValue) changes.splice(index, 1);
      }
    }
  }
  return JSON.parse(JSON.stringify({ changes })) as { changes: typeof changes };
}
const restored = (positions: unknown) => ({ employment_profile: { structural_positions: positions } });

test('an edit staged without a snapshot restores the exact positions array', () => {
  const histories: (unknown[] | undefined)[][] = [
    [[kaprodi, dekan], [dekan]],
    [[kaprodi, dekan, rektor], []],
    [[kaprodi], [kaprodi, dekan, rektor]],
    [[], [kaprodi]],
    [[kaprodi, dekan], [dekan], [dekan, rektor]],
    [[kaprodi, dekan], [kaprodi], [kaprodi, rektor]],
    [[kaprodi], [kaprodi, dekan], [dekan]],
    [[kaprodi, dekan], [dekan], []],
    [undefined, [kaprodi], [kaprodi, dekan]],
  ];
  for (const history of histories) {
    const stored = history[history.length - 1];
    const plan = planRevert(stagedByDeployedPage(...history), { positionsSnapshot: stored });
    assert.deepEqual(plan.held, [], JSON.stringify(history));
    assert.deepEqual(
      buildRevertPayload(plan, convert),
      restored(history[0] ?? 'REMOVE'),
      JSON.stringify(history),
    );
  }
});

test('an edit staged without a snapshot is held when its rows cannot prove the array', () => {
  const namesOnly = { changes: [{ field: 'employment_profile.structural_positions', oldValue: 'Kaprodi (FT)', newValue: 'Dekan (FAI)' }] };
  const { satker: _satker, ...noSatker } = kaprodi;
  const cases: [{ changes: ReturnType<typeof getObjectDiff> }, unknown][] = [
    // Admin Karyawan rows carry no allowance.
    [namesOnly, [dekan]],
    // Changed by someone else since.
    [stagedByDeployedPage([kaprodi], [kaprodi, dekan]), [kaprodi, rektor]],
    // A null old value may mean the key was absent.
    [stagedByDeployedPage([noSatker], [kaprodi]), [kaprodi]],
  ];
  for (const [edit, stored] of cases) {
    const plan = planRevert(edit, { positionsSnapshot: stored });
    assert.deepEqual(plan.held, edit.changes);
    assert.deepEqual(buildRevertPayload(plan, convert), {});
  }
});
