import assert from 'node:assert/strict';
import test from 'node:test';
import {
  decideUserToEmployeeEmailSync,
  employeeEmailCollectionForRole,
  employeeEmailField,
  normalizeUserEmail,
  planEmployeeEmailBackfill,
  readEmployeeEmailFields,
  type EmailBackfillAccount,
  type EmailBackfillEmployee,
} from './employeeEmailBackfill';

const employees: EmailBackfillEmployee[] = [
  {
    collection: 'Employees_BlueCollar',
    employeeId: 'BC_012',
    name: 'Khoirul Anam',
    active: true,
    email: '',
  },
  {
    collection: 'Employees_BlueCollar',
    employeeId: 'BC_013',
    name: 'Budi Santoso',
    active: true,
    email: 'budi.personal@gmail.com',
  },
  {
    collection: 'Employees_BlueCollar',
    employeeId: 'BC_014',
    name: 'Agus Salim',
    active: true,
    email: 'agus@unipdu.ac.id',
  },
  {
    collection: 'Employees_BlueCollar',
    employeeId: 'BC_015',
    name: 'Dedi Kurniawan',
    active: true,
    email: '',
  },
  {
    collection: 'Employees_Loyalis',
    employeeId: 'Loyalis_001',
    name: 'Siti Aminah',
    active: true,
    email: '',
  },
  {
    collection: 'Employees_Loyalis',
    employeeId: 'Loyalis_002',
    name: 'Rina Wati',
    active: true,
    email: '',
    secondaryEmail: 'rina.old@gmail.com',
  },
  {
    collection: 'Employees_Loyalis',
    employeeId: 'Loyalis_003',
    name: 'Hendra Gunawan',
    active: true,
    email: '',
    secondaryEmail: 'hendra@unipdu.ac.id',
  },
  {
    collection: 'Employees_Loyalis',
    employeeId: 'Loyalis_004',
    name: 'Dewi Lestari',
    active: false,
    email: '',
  },
];

const plan = (accounts: EmailBackfillAccount[]) =>
  planEmployeeEmailBackfill(accounts, employees);

test('role and field helpers match employee collection conventions', () => {
  assert.equal(employeeEmailCollectionForRole('loyalis'), 'Employees_Loyalis');
  assert.equal(employeeEmailCollectionForRole('honorer'), 'Employees_BlueCollar');
  assert.equal(employeeEmailCollectionForRole('ketua_shift_satpam'), 'Employees_BlueCollar');
  assert.equal(employeeEmailCollectionForRole('satker_head'), null);
  assert.equal(employeeEmailCollectionForRole('super_admin'), null);
  assert.equal(employeeEmailField('Employees_Loyalis'), 'personal_info.email');
  assert.equal(employeeEmailField('Employees_BlueCollar'), 'email');
  assert.equal(normalizeUserEmail('  Anam1@UNIPDU.ac.id '), 'anam1@unipdu.ac.id');
  assert.equal(normalizeUserEmail('not-an-email'), null);
  assert.deepEqual(
    readEmployeeEmailFields('Employees_Loyalis', {
      email: ' top@x.id ',
      personal_info: { email: ' nested@x.id ' },
    }),
    { email: 'nested@x.id', secondaryEmail: 'top@x.id' },
  );
  assert.deepEqual(
    readEmployeeEmailFields('Employees_BlueCollar', {
      email: ' top@x.id ',
      personal_info: { email: ' nested@x.id ' },
    }),
    { email: 'top@x.id', secondaryEmail: 'nested@x.id' },
  );
});

test('backfills empty emails for honorer, ketua_shift_satpam and loyalis without touching existing mismatches', () => {
  const result = plan([
    { uid: 'u-anam', email: ' Anam1@UNIPDU.ac.id ', displayName: 'Khoirul Anam', role: 'honorer', linkedEmployeeId: 'BC_012' },
    { uid: 'u-dedi', email: 'dedi@unipdu.ac.id', displayName: 'Dedi Kurniawan', role: 'ketua_shift_satpam', linkedEmployeeId: 'BC_015' },
    { uid: 'u-siti', email: 'siti@unipdu.ac.id', displayName: 'Siti Aminah', role: 'loyalis', linkedEmployeeId: 'Loyalis_001' },
    { uid: 'u-hendra', email: 'hendra@unipdu.ac.id', displayName: 'Hendra Gunawan', role: 'loyalis', linkedEmployeeId: 'Loyalis_003' },
    { uid: 'u-dewi', email: 'dewi@unipdu.ac.id', displayName: 'Dewi Lestari', role: 'loyalis', linkedEmployeeId: 'Loyalis_004' },
    { uid: 'u-budi', email: 'budi@unipdu.ac.id', displayName: 'Budi Santoso', role: 'honorer', linkedEmployeeId: 'BC_013' },
    { uid: 'u-agus', email: 'AGUS@unipdu.ac.id', displayName: 'Agus Salim', role: 'honorer', linkedEmployeeId: 'BC_014' },
    { uid: 'u-rina', email: 'rina@unipdu.ac.id', displayName: 'Rina Wati', role: 'loyalis', linkedEmployeeId: 'Loyalis_002' },
  ]);

  assert.deepEqual(
    result.assignments.map(({ collection, employeeId, field, newEmail, employeeActive }) => ({
      collection,
      employeeId,
      field,
      newEmail,
      employeeActive,
    })),
    [
      { collection: 'Employees_BlueCollar', employeeId: 'BC_012', field: 'email', newEmail: 'anam1@unipdu.ac.id', employeeActive: true },
      { collection: 'Employees_BlueCollar', employeeId: 'BC_015', field: 'email', newEmail: 'dedi@unipdu.ac.id', employeeActive: true },
      { collection: 'Employees_Loyalis', employeeId: 'Loyalis_001', field: 'personal_info.email', newEmail: 'siti@unipdu.ac.id', employeeActive: true },
      { collection: 'Employees_Loyalis', employeeId: 'Loyalis_003', field: 'personal_info.email', newEmail: 'hendra@unipdu.ac.id', employeeActive: true },
      { collection: 'Employees_Loyalis', employeeId: 'Loyalis_004', field: 'personal_info.email', newEmail: 'dewi@unipdu.ac.id', employeeActive: false },
    ],
  );

  assert.deepEqual(
    result.needsReview.map(({ uid, reason, employeeEmail, employeeSecondaryEmail }) => ({
      uid,
      reason,
      employeeEmail,
      employeeSecondaryEmail,
    })),
    [
      { uid: 'u-budi', reason: 'email_mismatch', employeeEmail: 'budi.personal@gmail.com', employeeSecondaryEmail: undefined },
      { uid: 'u-rina', reason: 'secondary_field_mismatch', employeeEmail: '', employeeSecondaryEmail: 'rina.old@gmail.com' },
    ],
  );

  assert.deepEqual(
    result.skipped.map(({ uid, reason }) => ({ uid, reason })),
    [{ uid: 'u-agus', reason: 'already_matches' }],
  );
});

test('ignores role accounts, disabled accounts and unknown roles, and flags conflicts and missing links', () => {
  const result = plan([
    { uid: 'u-head', email: 'biroumum@unipdu.ac.id', role: 'satker_head', linkedEmployeeId: 'BC_012' },
    { uid: 'u-admin', email: 'admin@unipdu.ac.id', role: 'super_admin' },
    { uid: 'u-off', email: 'old@unipdu.ac.id', role: 'honorer', disabled: true, linkedEmployeeId: 'BC_012' },
    { uid: 'u-unknown', email: 'odd@unipdu.ac.id', role: 'legacy_role', linkedEmployeeId: 'BC_012' },
    { uid: 'u-no-link', email: 'nolink@unipdu.ac.id', role: 'honorer' },
    { uid: 'u-bad-email', email: 'not-an-email', role: 'honorer', linkedEmployeeId: 'BC_012' },
    { uid: 'u-missing', email: 'ghost@unipdu.ac.id', role: 'loyalis', linkedEmployeeId: 'Loyalis_999' },
    { uid: 'u-dup-1', email: 'one@unipdu.ac.id', role: 'honorer', linkedEmployeeId: 'BC_015' },
    { uid: 'u-dup-2', email: 'two@unipdu.ac.id', role: 'ketua_shift_satpam', linkedEmployeeId: 'BC_015' },
  ]);

  assert.deepEqual(result.assignments, []);
  assert.deepEqual(
    result.needsReview.map(({ uid, reason }) => ({ uid, reason })),
    [
      { uid: 'u-no-link', reason: 'missing_linked_employee_id' },
      { uid: 'u-bad-email', reason: 'invalid_user_email' },
      { uid: 'u-dup-1', reason: 'multiple_linked_accounts' },
      { uid: 'u-missing', reason: 'employee_missing' },
    ],
  );
  assert.deepEqual(
    result.skipped.map(({ uid, reason }) => ({ uid, reason })),
    [
      { uid: 'u-admin', reason: 'not_employee_link_role' },
      { uid: 'u-head', reason: 'not_employee_link_role' },
      { uid: 'u-unknown', reason: 'unknown_role' },
      { uid: 'u-off', reason: 'disabled' },
    ],
  );
});

test('decideUserToEmployeeEmailSync handles create and update rules safely', () => {
  // Create: fills blank employee email, skips conflicting non-empty email.
  assert.deepEqual(
    decideUserToEmployeeEmailSync({
      mode: 'create',
      role: 'honorer',
      userEmail: 'Anam1@unipdu.ac.id',
      employeeEmail: '',
    }),
    {
      shouldSync: true,
      collection: 'Employees_BlueCollar',
      field: 'email',
      previousEmail: '',
      nextEmail: 'anam1@unipdu.ac.id',
    },
  );
  assert.deepEqual(
    decideUserToEmployeeEmailSync({
      mode: 'create',
      role: 'loyalis',
      userEmail: 'new@unipdu.ac.id',
      employeeEmail: 'existing@gmail.com',
    }),
    { shouldSync: false, reason: 'employee_email_already_set' },
  );
  assert.deepEqual(
    decideUserToEmployeeEmailSync({
      mode: 'create',
      role: 'loyalis',
      userEmail: 'new@unipdu.ac.id',
      employeeEmail: '',
      secondaryEmployeeEmail: 'legacy@gmail.com',
    }),
    { shouldSync: false, reason: 'employee_email_already_set' },
  );

  // Update: fills empty email even when account email is unchanged.
  assert.deepEqual(
    decideUserToEmployeeEmailSync({
      mode: 'update',
      role: 'honorer',
      userEmail: 'anam1@unipdu.ac.id',
      previousUserEmail: 'anam1@unipdu.ac.id',
      employeeEmail: '',
    }),
    {
      shouldSync: true,
      collection: 'Employees_BlueCollar',
      field: 'email',
      previousEmail: '',
      nextEmail: 'anam1@unipdu.ac.id',
    },
  );

  // Update: overwrites employee email when account email itself changed.
  assert.deepEqual(
    decideUserToEmployeeEmailSync({
      mode: 'update',
      role: 'loyalis',
      userEmail: 'anam2@unipdu.ac.id',
      previousUserEmail: 'anam1@unipdu.ac.id',
      employeeEmail: 'anam1@unipdu.ac.id',
    }),
    {
      shouldSync: true,
      collection: 'Employees_Loyalis',
      field: 'personal_info.email',
      previousEmail: 'anam1@unipdu.ac.id',
      nextEmail: 'anam2@unipdu.ac.id',
    },
  );

  // Update: leaves differing employee email alone on unrelated edits.
  assert.deepEqual(
    decideUserToEmployeeEmailSync({
      mode: 'update',
      role: 'loyalis',
      userEmail: 'anam1@unipdu.ac.id',
      previousUserEmail: 'anam1@unipdu.ac.id',
      employeeEmail: 'personal@gmail.com',
    }),
    { shouldSync: false, reason: 'employee_email_already_set' },
  );

  // Disabled accounts and non-employee-link roles never sync.
  assert.deepEqual(
    decideUserToEmployeeEmailSync({
      mode: 'update',
      role: 'honorer',
      userDisabled: true,
      userEmail: 'anam2@unipdu.ac.id',
      previousUserEmail: 'anam1@unipdu.ac.id',
      employeeEmail: '',
    }),
    { shouldSync: false, reason: 'account_disabled' },
  );
  assert.deepEqual(
    decideUserToEmployeeEmailSync({
      mode: 'update',
      role: 'satker_head',
      userEmail: 'biroumum@unipdu.ac.id',
      previousUserEmail: 'old@unipdu.ac.id',
      employeeEmail: '',
    }),
    { shouldSync: false, reason: 'not_employee_link_role' },
  );
  assert.deepEqual(
    decideUserToEmployeeEmailSync({
      mode: 'update',
      role: 'honorer',
      userEmail: 'same@unipdu.ac.id',
      previousUserEmail: 'old@unipdu.ac.id',
      employeeEmail: 'SAME@unipdu.ac.id',
    }),
    { shouldSync: false, reason: 'already_matches' },
  );
});
