import assert from 'node:assert/strict';
import test from 'node:test';
import {
  defaultLedgerReceiptCategoriesFor,
  findSatkerConflict,
  isPmbSatker,
  isUsableSatkerId,
  legacySatkerId,
  newSatkerId,
  normalizeLedgerReceiptCategories,
  planSatkerRegistration,
  resolveLedgerReceiptCategories,
  satkerPeerUidsOf,
  satkerSlug,
  validateLedgerReceiptCategories,
  validateSatkerFields,
} from './satkerMaster';

test('the SatKer id is the slug Surat-Menyurat already keys letters by', () => {
  // Same rule as getActorSatker in /api/satker-surat.
  assert.equal(satkerSlug('Biro Administrasi Keuangan'), 'biro_administrasi_keuangan');
  assert.equal(satkerSlug('  FAK. Ekonomi & Bisnis '), 'fak__ekonomi___bisnis');
  assert.equal(legacySatkerId('uid1', 'BPM'), 'bpm');
  assert.equal(legacySatkerId('uid1', '  '), 'satker-uid1');
  assert.equal(legacySatkerId('uid1', undefined), 'satker-uid1');
});

test('a new SatKer takes its slug, or the next free suffix', () => {
  assert.equal(newSatkerId('BPM', []), 'bpm');
  assert.equal(newSatkerId('BPM', ['bpm']), 'bpm-2');
  assert.equal(newSatkerId('BPM', ['bpm', 'bpm-2']), 'bpm-3');
});

test('ids Firestore refuses or that hold no letter are not usable', () => {
  assert.equal(isUsableSatkerId('bpm'), true);
  assert.equal(isUsableSatkerId('____'), false);
  assert.equal(isUsableSatkerId('___'), false);
  assert.equal(isUsableSatkerId(''), false);
});

test('SatKer name and initials are unique across SatKers, ignoring case and spaces', () => {
  const satkers = [
    { id: 'bpm', name: 'Badan Penjaminan Mutu', initials: 'BPM' },
    { id: 'lppm', name: 'LPPM', initials: '' },
  ];
  assert.equal(findSatkerConflict({ name: 'badan  penjaminan mutu', initials: 'X' }, satkers)?.field, 'name');
  assert.equal(findSatkerConflict({ name: 'Baru', initials: 'bpm' }, satkers)?.field, 'initials');
  assert.equal(findSatkerConflict({ id: 'bpm', name: 'Badan Penjaminan Mutu', initials: 'BPM' }, satkers), undefined);
  // Blank initials never conflict.
  assert.equal(findSatkerConflict({ name: 'Lain', initials: '' }, satkers), undefined);
});

test('validateSatkerFields needs a name with a letter and valid initials', () => {
  assert.deepEqual(validateSatkerFields('  Biro  Umum ', ' bu '), { ok: true, name: 'Biro Umum', initials: 'BU' });
  assert.equal(validateSatkerFields('', 'BU').ok, false);
  assert.equal(validateSatkerFields('***', 'BU').ok, false);
  assert.equal(validateSatkerFields('Biro Umum', '').ok, false);
  assert.equal(validateSatkerFields('Biro Umum', 'B U').ok, false);
});

test('peers are the SatKer members only for a member; otherwise the account alone', () => {
  assert.deepEqual(satkerPeerUidsOf('a', { memberUids: ['a', 'b'] }), ['a', 'b']);
  assert.deepEqual(satkerPeerUidsOf('c', { memberUids: ['a', 'b'] }), ['c']);
  assert.deepEqual(satkerPeerUidsOf('a', null), ['a']);
});

test('registering an account makes a SatKer from its name, initials and own book', () => {
  const step = planSatkerRegistration(
    { uid: 'u1', satkerName: 'BPM', satkerInitials: 'bpm', effectiveSatkerName: 'BPM' },
    { satkers: [], units: [{ id: 'loyalis-u1', editorUids: ['u1'] }], ownUnitId: 'loyalis-u1' },
  );
  assert.deepEqual(step, { uid: 'u1', kind: 'create', satkerId: 'bpm', name: 'BPM', initials: 'BPM', financeUnitId: 'loyalis-u1' });
});

test('an account without a SatKer name keeps its letters under satker-<uid>', () => {
  const step = planSatkerRegistration(
    { uid: 'u2', displayName: 'Ani', effectiveSatkerName: 'Ani' },
    { satkers: [], units: [{ id: 'unit-x', editorUids: ['u2', 'z'] }], ownUnitId: 'loyalis-u2' },
  );
  assert.deepEqual(step, { uid: 'u2', kind: 'create', satkerId: 'satker-u2', name: 'Ani', initials: '', financeUnitId: 'unit-x' });
});

test('an account whose SatKer is registered already joins it', () => {
  const step = planSatkerRegistration(
    { uid: 'u3', satkerName: 'BPM', effectiveSatkerName: 'BPM' },
    { satkers: [{ id: 'bpm', name: 'BPM', initials: 'BPM' }], units: [], ownUnitId: 'loyalis-u3' },
  );
  assert.deepEqual(step, { uid: 'u3', kind: 'join', satkerId: 'bpm', name: 'BPM' });
});

test('an own book that no longer lists the account is not taken', () => {
  const step = planSatkerRegistration(
    { uid: 'u7', satkerName: 'Tujuh', satkerInitials: 'TJ', effectiveSatkerName: 'Tujuh' },
    { satkers: [], units: [{ id: 'loyalis-u7', editorUids: ['someone-else'] }], ownUnitId: 'loyalis-u7' },
  );
  assert.equal(step.kind === 'create' && step.financeUnitId, null);
});

test('a clash or several books is reported instead of guessed', () => {
  const clash = planSatkerRegistration(
    { uid: 'u4', satkerName: 'Baru', satkerInitials: 'BPM', effectiveSatkerName: 'Baru' },
    { satkers: [{ id: 'bpm', name: 'BPM', initials: 'BPM' }], units: [], ownUnitId: 'loyalis-u4' },
  );
  assert.equal(clash.kind, 'problem');
  const twoBooks = planSatkerRegistration(
    { uid: 'u5', satkerName: 'Lima', satkerInitials: 'L', effectiveSatkerName: 'Lima' },
    { satkers: [], units: [{ id: 'a', editorUids: ['u5'] }, { id: 'b', editorUids: ['u5'] }], ownUnitId: 'loyalis-u5' },
  );
  assert.equal(twoBooks.kind, 'create');
  assert.equal(twoBooks.kind === 'create' && twoBooks.financeUnitId, null);
  assert.ok(twoBooks.kind === 'create' && twoBooks.warning);
  const badName = planSatkerRegistration(
    { uid: 'u6', satkerName: '****', effectiveSatkerName: '****' },
    { satkers: [], units: [], ownUnitId: 'loyalis-u6' },
  );
  assert.equal(badName.kind, 'problem');
});

test('PMB defaults to category 1, 2, 4, and 5 receipts while other SatKers default to 2, 4, and 5', () => {
  assert.equal(isPmbSatker({ name: 'Penerimaan Mahasiswa Baru', initials: 'BPM' }), true);
  assert.equal(isPmbSatker({ name: 'Unit Lain', initials: 'pmb' }), true);
  assert.equal(isPmbSatker({ name: 'Biro Umum', initials: 'BU' }), false);
  assert.deepEqual(defaultLedgerReceiptCategoriesFor({ name: 'Penerimaan Mahasiswa Baru', initials: 'PMB' }), ['1', '2', '4', '5']);
  assert.deepEqual(defaultLedgerReceiptCategoriesFor({ name: 'Biro Umum', initials: 'BU' }), ['2', '4', '5']);

  assert.deepEqual(resolveLedgerReceiptCategories({ name: 'Penerimaan Mahasiswa Baru', initials: 'PMB' }), ['1', '2', '4', '5']);
  assert.deepEqual(resolveLedgerReceiptCategories({ name: 'Penerimaan Mahasiswa Baru', initials: 'PMB', ledgerReceiptCategoryDigits: ['2', '5'] }), ['2', '5']);
  assert.deepEqual(resolveLedgerReceiptCategories({ name: 'Biro Umum', initials: 'BU' }), ['2', '4', '5']);
  assert.deepEqual(resolveLedgerReceiptCategories({ name: 'Biro Umum', initials: 'BU', ledgerReceiptCategoryDigits: ['5', '1', '5', '2'] }), ['1', '2', '5']);
  assert.deepEqual(resolveLedgerReceiptCategories({ name: 'Biro Umum', initials: 'BU', ledgerReceiptCategoryDigits: [] }), []);

  assert.deepEqual(normalizeLedgerReceiptCategories(['5', '2', '2', '9', '1']), ['1', '2', '5']);
  assert.equal(normalizeLedgerReceiptCategories('123'), null);
  assert.deepEqual(validateLedgerReceiptCategories(['4', '1', '4']), { ok: true, digits: ['1', '4'] });
  assert.equal(validateLedgerReceiptCategories(['1', '9']).ok, false);
  assert.equal(validateLedgerReceiptCategories('1,2').ok, false);
});
