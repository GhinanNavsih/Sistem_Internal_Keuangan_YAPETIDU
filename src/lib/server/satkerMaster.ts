import admin, { adminAuth, adminDb } from '@/lib/firebase-admin';
import type { DocumentSnapshot, Firestore, Transaction } from 'firebase-admin/firestore';
import { normalizeEmployeeId } from '@/lib/accountGroups';
import { hasSatkerHeadLoyalisAccess } from '@/lib/payroll/roles';
import { type AuthenticatedProfile, HttpError } from '@/lib/server/auth';
import { buildFinancialAuditRecord, newFinancialAuditRef } from '@/lib/server/audit';
import { ownUnitId, UNIT_COLLECTION } from '@/lib/server/satkerFinance';
import {
  DEFAULT_LEDGER_RECEIPT_CATEGORIES,
  defaultLedgerReceiptCategoriesFor,
  findSatkerConflict,
  newSatkerId,
  normalizeLedgerReceiptCategories,
  planSatkerRegistration,
  resolveLedgerReceiptCategories,
  SATKER_MASTER_COLLECTION,
  SATKER_MEMBER_MAX,
  satkerConflictMessage,
  satkerPeerUidsOf,
  validateLedgerReceiptCategories,
  validateSatkerFields,
  type RegistrationStep,
  type SatkerMasterRecord,
} from '@/lib/satkerMaster';
import { effectiveSatkerHeadRole, validateAllowedPages } from '@/lib/satkerHeadPages';

/**
 * Master SatKer on the server: who belongs to which SatKer, and keeping every
 * copy of that in step in one transaction: the SatKer's member list, the
 * accounts' `satkerId` / `satkerName` / `satkerInitials`, and the editor list of
 * the SatKer's Keuangan SatKer book. See docs/features/satker-head-master.md.
 */

const FINANCE_CONFIG_AUDIT = 'SatkerFinancialConfigAudit';
const MAX_FINANCE_EDITORS = 20;

export function satkerRef(id: string) {
  return adminDb.collection(SATKER_MASTER_COLLECTION).doc(id);
}

export function readSatker(snapshot: DocumentSnapshot): SatkerMasterRecord | null {
  if (!snapshot.exists) return null;
  const data = snapshot.data() || {};
  const ledgerReceiptCategoryDigits = normalizeLedgerReceiptCategories(data.ledgerReceiptCategoryDigits) ?? undefined;
  return {
    id: snapshot.id,
    name: typeof data.name === 'string' ? data.name : snapshot.id,
    initials: typeof data.initials === 'string' ? data.initials : '',
    memberUids: Array.isArray(data.memberUids) ? data.memberUids.filter((uid: unknown): uid is string => typeof uid === 'string') : [],
    financeUnitId: typeof data.financeUnitId === 'string' && data.financeUnitId ? data.financeUnitId : null,
    ...(ledgerReceiptCategoryDigits !== undefined ? { ledgerReceiptCategoryDigits } : {}),
    revision: Number(data.revision || 0),
  };
}

export async function loadSatkers(): Promise<SatkerMasterRecord[]> {
  const snapshot = await adminDb.collection(SATKER_MASTER_COLLECTION).get();
  return snapshot.docs.map((doc) => readSatker(doc)!).sort((a, b) => a.name.localeCompare(b.name, 'id'));
}

/**
 * The accounts whose records this account shares: the members of its SatKer,
 * or just itself when it belongs to none (or is not a Kepala SatKer Loyalis).
 */
export async function satkerPeerUids(
  actor: Pick<AuthenticatedProfile, 'uid' | 'role' | 'satkerId'>,
  db: Firestore = adminDb,
): Promise<string[]> {
  if (!hasSatkerHeadLoyalisAccess(actor) || !actor.satkerId) return [actor.uid];
  const snapshot = await db.collection(SATKER_MASTER_COLLECTION).doc(actor.satkerId).get();
  return satkerPeerUidsOf(actor.uid, readSatker(snapshot));
}

function stamp(actor: AuthenticatedProfile) {
  return { updatedAt: admin.firestore.FieldValue.serverTimestamp(), updatedBy: actor.uid };
}

/** Adds or removes one editor on a Keuangan SatKer book inside a transaction, with its config audit. */
function changeBookEditor(
  tx: Transaction,
  actor: AuthenticatedProfile,
  unit: DocumentSnapshot,
  uid: string,
  change: 'add' | 'remove',
  reason: string,
) {
  if (!unit.exists) return;
  const data = unit.data() || {};
  const editors: string[] = Array.isArray(data.editorUids) ? data.editorUids : [];
  const has = editors.includes(uid);
  if ((change === 'add' && has) || (change === 'remove' && !has)) return;
  if (change === 'add' && editors.length >= MAX_FINANCE_EDITORS) {
    throw new HttpError(409, `Buku Keuangan SatKer ${data.name || unit.id} sudah memiliki ${MAX_FINANCE_EDITORS} pengelola.`);
  }
  const editorUids = change === 'add' ? [...editors, uid] : editors.filter((editor) => editor !== uid);
  const after = { editorUids, revision: Number(data.revision || 0) + 1, ...stamp(actor) };
  tx.set(unit.ref, after, { merge: true });
  tx.create(adminDb.collection(FINANCE_CONFIG_AUDIT).doc(), {
    action: 'UNIT_UPDATED', target: unit.id, before: data, after: { ...data, ...after }, reason,
    actorUid: actor.uid, actorRole: actor.role, at: admin.firestore.FieldValue.serverTimestamp(),
  });
}

/**
 * Puts a Kepala SatKer Loyalis account into a SatKer, taking it out of the one
 * it was in; `toSatkerId` null takes it out of every SatKer (its role changed).
 * The account's records follow it: they are found by the uid that made them.
 */
export async function moveHeadAccount(
  actor: AuthenticatedProfile,
  uid: string,
  toSatkerId: string | null,
  reason = 'Perubahan SatKer akun oleh Super Administrator',
): Promise<void> {
  const userRef = adminDb.collection('users').doc(uid);
  await adminDb.runTransaction(async (tx) => {
    const userSnapshot = await tx.get(userRef);
    if (!userSnapshot.exists) throw new HttpError(404, 'Profil pengguna tidak ditemukan.');
    const user = userSnapshot.data() || {};
    if (toSatkerId && user.role !== 'satker_head_loyalis' && user.role !== 'loyalis') {
      throw new HttpError(409, 'Hanya akun Kepala SatKer Loyalis atau Karyawan Loyalis yang dapat masuk SatKer.');
    }
    if (toSatkerId && user.disabled === true) {
      throw new HttpError(409, 'Akun yang dinonaktifkan tidak dapat ditambahkan ke SatKer.');
    }
    const fromSatkerId = typeof user.satkerId === 'string' && user.satkerId ? user.satkerId : null;
    if (fromSatkerId === toSatkerId) return;

    const [fromSnapshot, toSnapshot] = await Promise.all([
      fromSatkerId ? tx.get(satkerRef(fromSatkerId)) : Promise.resolve(null),
      toSatkerId ? tx.get(satkerRef(toSatkerId)) : Promise.resolve(null),
    ]);
    const from = fromSnapshot ? readSatker(fromSnapshot) : null;
    const to = toSnapshot ? readSatker(toSnapshot) : null;
    if (toSatkerId && !to) throw new HttpError(404, 'SatKer tujuan tidak ditemukan.');
    if (to && !to.memberUids.includes(uid) && to.memberUids.length >= SATKER_MEMBER_MAX) {
      throw new HttpError(409, `SatKer ${to.name} sudah memiliki ${SATKER_MEMBER_MAX} akun.`);
    }
    const [fromBook, toBook] = await Promise.all([
      from?.financeUnitId ? tx.get(adminDb.collection(UNIT_COLLECTION).doc(from.financeUnitId)) : Promise.resolve(null),
      to?.financeUnitId && to.financeUnitId !== from?.financeUnitId
        ? tx.get(adminDb.collection(UNIT_COLLECTION).doc(to.financeUnitId))
        : Promise.resolve(null),
    ]);

    if (from && fromSnapshot) {
      tx.set(fromSnapshot.ref, {
        memberUids: from.memberUids.filter((member) => member !== uid),
        revision: from.revision + 1, ...stamp(actor),
      }, { merge: true });
    }
    if (to && toSnapshot) {
      tx.set(toSnapshot.ref, {
        memberUids: to.memberUids.includes(uid) ? to.memberUids : [...to.memberUids, uid],
        revision: to.revision + 1, ...stamp(actor),
      }, { merge: true });
    }
    if (fromBook) changeBookEditor(tx, actor, fromBook, uid, 'remove', reason);
    if (toBook) changeBookEditor(tx, actor, toBook, uid, 'add', reason);

    tx.set(userRef, to
      ? { satkerId: to.id, satkerName: to.name, satkerInitials: to.initials, updatedAt: admin.firestore.FieldValue.serverTimestamp(), updatedByUid: actor.uid }
      : {
          satkerId: admin.firestore.FieldValue.delete(),
          satkerName: admin.firestore.FieldValue.delete(),
          satkerInitials: admin.firestore.FieldValue.delete(),
          allowedPages: admin.firestore.FieldValue.delete(),
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
          updatedByUid: actor.uid,
        },
    { merge: true });
    tx.create(newFinancialAuditRef(), buildFinancialAuditRecord(actor, {
      action: 'SATKER_MEMBER_MOVED',
      entityType: 'UserProfile',
      entityId: uid,
      reason,
      before: { satkerId: fromSatkerId },
      after: { satkerId: to?.id ?? null },
    }));
  });
}

export interface SaveSatkerInput {
  id?: string;
  name: unknown;
  initials: unknown;
  expectedRevision?: unknown;
  /** Major account categories (1–5) whose Buku Besar PDF includes pasted transaction receipts. */
  ledgerReceiptCategoryDigits?: unknown;
  /** Page lists for member accounts, by uid; see `validateAllowedPages`. */
  pages?: Record<string, unknown>;
}

/**
 * Creates a SatKer, or renames it and sets its members' pages. A new name or
 * new initials are copied onto every member account and the name onto the
 * SatKer's book, so letters, reports and lists show the same SatKer.
 */
export async function saveSatker(actor: AuthenticatedProfile, input: SaveSatkerInput): Promise<{ id: string }> {
  const fields = validateSatkerFields(input.name, input.initials);
  if (!fields.ok) throw new HttpError(400, fields.error);
  const pages = input.pages && typeof input.pages === 'object' && !Array.isArray(input.pages) ? input.pages : {};
  const hasReceiptCategories = input.ledgerReceiptCategoryDigits !== undefined;
  const validatedCategories = hasReceiptCategories ? validateLedgerReceiptCategories(input.ledgerReceiptCategoryDigits) : null;
  if (validatedCategories && !validatedCategories.ok) throw new HttpError(400, validatedCategories.error);

  return adminDb.runTransaction(async (tx) => {
    const all = await tx.get(adminDb.collection(SATKER_MASTER_COLLECTION));
    const satkers = all.docs.map((doc) => readSatker(doc)!);
    const existing = input.id ? satkers.find((satker) => satker.id === input.id) ?? null : null;
    if (input.id && !existing) throw new HttpError(404, 'SatKer tidak ditemukan.');
    if (existing && input.expectedRevision !== existing.revision) {
      throw new HttpError(409, 'Data SatKer berubah. Muat ulang sebelum menyimpan.');
    }
    const id = existing ? existing.id : newSatkerId(fields.name, satkers.map((satker) => satker.id));
    const conflict = findSatkerConflict({ id, name: fields.name, initials: fields.initials }, satkers);
    if (conflict) throw new HttpError(409, satkerConflictMessage(conflict));

    const members = existing?.memberUids ?? [];
    const unknownPageUid = Object.keys(pages).find((uid) => !members.includes(uid));
    if (unknownPageUid) throw new HttpError(400, 'Halaman hanya dapat diatur untuk akun anggota SatKer ini.');
    const memberSnapshots = await Promise.all(members.map((uid) => tx.get(adminDb.collection('users').doc(uid))));
    const book = existing?.financeUnitId
      ? await tx.get(adminDb.collection(UNIT_COLLECTION).doc(existing.financeUnitId))
      : null;

    const identityChanged = !existing || existing.name !== fields.name || existing.initials !== fields.initials;
    const beforeReceiptCategories = existing ? resolveLedgerReceiptCategories(existing) : null;
    const nextReceiptCategories = validatedCategories?.ok
      ? validatedCategories.digits
      : existing
        ? existing.ledgerReceiptCategoryDigits
        : defaultLedgerReceiptCategoriesFor(fields);
    const effectiveReceiptCategories = nextReceiptCategories ?? defaultLedgerReceiptCategoriesFor(fields);
    const receiptCategoriesChanged = Boolean(
      existing &&
      beforeReceiptCategories &&
      JSON.stringify(beforeReceiptCategories) !== JSON.stringify(effectiveReceiptCategories),
    );
    const ref = satkerRef(id);
    if (existing) {
      tx.set(ref, {
        name: fields.name,
        initials: fields.initials,
        ...(nextReceiptCategories !== undefined ? { ledgerReceiptCategoryDigits: nextReceiptCategories } : {}),
        revision: existing.revision + 1,
        ...stamp(actor),
      }, { merge: true });
    } else {
      tx.create(ref, {
        name: fields.name,
        initials: fields.initials,
        memberUids: [],
        financeUnitId: null,
        ledgerReceiptCategoryDigits: nextReceiptCategories ?? [...DEFAULT_LEDGER_RECEIPT_CATEGORIES],
        revision: 1,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        createdBy: actor.uid,
        ...stamp(actor),
      });
    }

    for (const snapshot of memberSnapshots) {
      if (!snapshot.exists) continue;
      const data = snapshot.data() || {};
      const patch: Record<string, unknown> = {};
      if (identityChanged) Object.assign(patch, { satkerName: fields.name, satkerInitials: fields.initials });
      if (snapshot.id in pages) {
        const pageRole = effectiveSatkerHeadRole({
          role: typeof data.role === 'string' ? data.role : null,
          satkerId: typeof data.satkerId === 'string' ? data.satkerId : null,
        });
        const result = validateAllowedPages(pageRole, pages[snapshot.id]);
        if (!result.ok) throw new HttpError(400, `${data.displayName || data.email || snapshot.id}: ${result.error}`);
        const before = Array.isArray(data.allowedPages) ? data.allowedPages : null;
        const after = result.allowedPages ?? null;
        if (JSON.stringify(before) !== JSON.stringify(after)) {
          patch.allowedPages = after ?? admin.firestore.FieldValue.delete();
          tx.create(newFinancialAuditRef(), buildFinancialAuditRecord(actor, {
            action: 'USER_PAGES_UPDATED', entityType: 'UserProfile', entityId: snapshot.id,
            reason: 'Perubahan halaman Kepala SatKer oleh Super Administrator',
            before: { allowedPages: before }, after: { allowedPages: after },
          }));
        }
      }
      if (Object.keys(patch).length) {
        tx.set(snapshot.ref, { ...patch, updatedAt: admin.firestore.FieldValue.serverTimestamp(), updatedByUid: actor.uid }, { merge: true });
      }
    }

    if (book?.exists && existing) {
      const data = book.data() || {};
      const bookPatch: Record<string, unknown> = {};
      if (existing.name !== fields.name && data.name !== fields.name) bookPatch.name = fields.name;
      const storedBookCategories = normalizeLedgerReceiptCategories(data.ledgerReceiptCategoryDigits);
      if (
        nextReceiptCategories !== undefined &&
        JSON.stringify(storedBookCategories) !== JSON.stringify(nextReceiptCategories)
      ) {
        bookPatch.ledgerReceiptCategoryDigits = nextReceiptCategories;
      }
      if (Object.keys(bookPatch).length) {
        const after = { ...bookPatch, revision: Number(data.revision || 0) + 1, ...stamp(actor) };
        tx.set(book.ref, after, { merge: true });
        tx.create(adminDb.collection(FINANCE_CONFIG_AUDIT).doc(), {
          action: 'UNIT_UPDATED', target: book.id, before: data, after: { ...data, ...after },
          reason: 'Perubahan konfigurasi SatKer di Master SatKer', actorUid: actor.uid, actorRole: actor.role,
          at: admin.firestore.FieldValue.serverTimestamp(),
        });
      }
    }
    if (identityChanged || receiptCategoriesChanged) {
      tx.create(newFinancialAuditRef(), buildFinancialAuditRecord(actor, {
        action: existing ? 'SATKER_UPDATED' : 'SATKER_CREATED', entityType: 'SatkerMaster', entityId: id,
        reason: existing ? 'Perubahan SatKer oleh Super Administrator' : 'Pembuatan SatKer oleh Super Administrator',
        before: existing ? { name: existing.name, initials: existing.initials, ledgerReceiptCategoryDigits: beforeReceiptCategories } : null,
        after: { name: fields.name, initials: fields.initials, ledgerReceiptCategoryDigits: effectiveReceiptCategories },
      }));
    }
    return { id };
  });
}

/** Switches pages on or off for one Kepala SatKer (or SatKer-attached Loyalis) account. */
export async function setAccountPages(actor: AuthenticatedProfile, uid: string, value: unknown): Promise<void> {
  const ref = adminDb.collection('users').doc(uid);
  await adminDb.runTransaction(async (tx) => {
    const snapshot = await tx.get(ref);
    if (!snapshot.exists) throw new HttpError(404, 'Profil pengguna tidak ditemukan.');
    const data = snapshot.data() || {};
    const headRole = effectiveSatkerHeadRole({
      role: typeof data.role === 'string' ? data.role : null,
      satkerId: typeof data.satkerId === 'string' ? data.satkerId : null,
    });
    if (!headRole) throw new HttpError(409, 'Hak akses halaman hanya untuk akun Kepala SatKer.');
    const result = validateAllowedPages(headRole, value);
    if (!result.ok) throw new HttpError(400, result.error);
    const before = Array.isArray(data.allowedPages) ? data.allowedPages : null;
    const after = result.allowedPages ?? null;
    if (JSON.stringify(before) === JSON.stringify(after)) return;
    tx.set(ref, {
      allowedPages: after ?? admin.firestore.FieldValue.delete(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(), updatedByUid: actor.uid,
    }, { merge: true });
    tx.create(newFinancialAuditRef(), buildFinancialAuditRecord(actor, {
      action: 'USER_PAGES_UPDATED', entityType: 'UserProfile', entityId: uid,
      reason: 'Perubahan halaman Kepala SatKer oleh Super Administrator',
      before: { allowedPages: before }, after: { allowedPages: after },
    }));
  });
}

/** The SatKer name a head account showed before Master SatKer: its own, its book's, or its account name. */
export function effectiveHeadSatkerName(uid: string, profile: Record<string, unknown>, unit: Record<string, unknown> | undefined): string {
  const savedName = typeof profile.satkerName === 'string' ? profile.satkerName.trim() : '';
  if (savedName) return savedName;
  const editors = Array.isArray(unit?.editorUids) ? unit.editorUids : [];
  const belongsToHead = unit?.autoProvisioned === true || editors.includes(uid);
  const unitName = belongsToHead && typeof unit?.name === 'string' ? unit.name.trim() : '';
  if (unitName) return unitName;
  return typeof profile.displayName === 'string' ? profile.displayName.trim() : '';
}

async function loadRegistrationContext() {
  const [satkers, units] = await Promise.all([
    loadSatkers(),
    adminDb.collection(UNIT_COLLECTION).get(),
  ]);
  return {
    satkers,
    units: units.docs.map((doc) => ({
      id: doc.id,
      editorUids: Array.isArray(doc.data().editorUids) ? doc.data().editorUids as string[] : [],
      data: doc.data(),
    })),
  };
}

/** What registering each unregistered Kepala SatKer Loyalis would do, for the Master view. */
export async function planHeadRegistrations(heads: Array<{ uid: string } & Record<string, unknown>>): Promise<RegistrationStep[]> {
  const pending = heads.filter((head) => head.role === 'satker_head_loyalis' && !head.satkerId);
  if (!pending.length) return [];
  const context = await loadRegistrationContext();
  return pending.map((head) => {
    const own = context.units.find((unit) => unit.id === ownUnitId(head.uid));
    return planSatkerRegistration(
      { ...head, effectiveSatkerName: effectiveHeadSatkerName(head.uid, head, own?.data) },
      { satkers: context.satkers, units: context.units, ownUnitId: ownUnitId(head.uid) },
    );
  });
}

/**
 * Registers Kepala SatKer Loyalis accounts made before Master SatKer, one at a
 * time so each sees the SatKers the previous ones made. An account whose SatKer
 * exists joins it; the others get a SatKer from their own name, initials and
 * book. Problems are returned, not guessed.
 */
export async function registerHeadAccounts(actor: AuthenticatedProfile, uids: string[]): Promise<RegistrationStep[]> {
  const results: RegistrationStep[] = [];
  for (const uid of uids) {
    const userSnapshot = await adminDb.collection('users').doc(uid).get();
    const user = { uid, ...(userSnapshot.data() || {}) } as { uid: string } & Record<string, unknown>;
    if (!userSnapshot.exists || user.role !== 'satker_head_loyalis') {
      results.push({ uid, kind: 'problem', problem: 'Bukan akun Kepala SatKer Loyalis.' });
      continue;
    }
    if (user.satkerId) continue;
    const [step] = await planHeadRegistrations([user]);
    if (!step || step.kind === 'problem') {
      if (step) results.push(step);
      continue;
    }
    if (step.kind === 'join') {
      await moveHeadAccount(actor, uid, step.satkerId, 'Pendaftaran akun ke Master SatKer');
      results.push(step);
      continue;
    }
    const userRef = adminDb.collection('users').doc(uid);
    await adminDb.runTransaction(async (tx) => {
      const [current, satker] = await Promise.all([tx.get(userRef), tx.get(satkerRef(step.satkerId))]);
      if (current.data()?.satkerId) return;
      if (satker.exists) throw new HttpError(409, 'SatKer ini baru saja didaftarkan. Muat ulang lalu coba lagi.');
      tx.create(satker.ref, {
        name: step.name, initials: step.initials, memberUids: [uid], financeUnitId: step.financeUnitId,
        revision: 1, registeredFromUid: uid,
        createdAt: admin.firestore.FieldValue.serverTimestamp(), createdBy: actor.uid, ...stamp(actor),
      });
      tx.set(userRef, {
        satkerId: step.satkerId, satkerName: step.name, satkerInitials: step.initials,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(), updatedByUid: actor.uid,
      }, { merge: true });
      tx.create(newFinancialAuditRef(), buildFinancialAuditRecord(actor, {
        action: 'SATKER_REGISTERED', entityType: 'SatkerMaster', entityId: step.satkerId,
        reason: 'Pendaftaran akun ke Master SatKer',
        after: { uid, name: step.name, initials: step.initials, financeUnitId: step.financeUnitId },
      }));
    });
    results.push(step);
  }
  return results;
}

function authErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object' || !('code' in error)) return undefined;
  return typeof error.code === 'string' ? error.code : undefined;
}

export interface CreateAndAddLoyalisInput {
  satkerId: unknown;
  employeeId: unknown;
  email: unknown;
  password: unknown;
}

/**
 * Creates a Karyawan Loyalis login account for an active `Employees_Loyalis`
 * record that has none yet, and attaches it to the target SatKer in one flow.
 */
export async function createAndAddLoyalisAccount(
  actor: AuthenticatedProfile,
  input: CreateAndAddLoyalisInput,
): Promise<{ uid: string }> {
  const satkerId = typeof input.satkerId === 'string' ? input.satkerId.trim() : '';
  if (!satkerId) throw new HttpError(400, 'Pilih SatKer tujuan.');
  const employeeId = normalizeEmployeeId(input.employeeId);
  if (!employeeId || !employeeId.startsWith('Loyalis_')) {
    throw new HttpError(400, 'Pegawai Loyalis tidak valid.');
  }
  const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : '';
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new HttpError(400, 'Alamat email tidak valid.');
  }
  if (typeof input.password !== 'string' || input.password.length < 6) {
    throw new HttpError(400, 'Kata sandi minimal enam karakter.');
  }

  const [empSnap, satkerSnap, existingLinked] = await Promise.all([
    adminDb.collection('Employees_Loyalis').doc(employeeId).get(),
    satkerRef(satkerId).get(),
    adminDb.collection('users').where('linkedEmployeeId', '==', employeeId).limit(5).get(),
  ]);
  if (!empSnap.exists) throw new HttpError(404, 'Data pegawai Loyalis tidak ditemukan.');
  const empData = empSnap.data() || {};
  if (empData.personal_info?.status !== 'AKTIF') {
    throw new HttpError(409, 'Pegawai Loyalis tersebut tidak aktif.');
  }
  if (existingLinked.docs.some((doc) => doc.data().disabled !== true)) {
    throw new HttpError(409, 'Pegawai tersebut sudah memiliki akun aktif.');
  }
  const initialSatker = readSatker(satkerSnap);
  if (!initialSatker) throw new HttpError(404, 'SatKer tujuan tidak ditemukan.');
  if (initialSatker.memberUids.length >= SATKER_MEMBER_MAX) {
    throw new HttpError(409, `SatKer ${initialSatker.name} sudah memiliki ${SATKER_MEMBER_MAX} akun.`);
  }

  const displayName = typeof empData.personal_info?.name === 'string' ? empData.personal_info.name.trim() : '';
  const department = typeof empData.employment_profile?.department_unit === 'string'
    ? empData.employment_profile.department_unit.trim()
    : '';

  let createdUid: string | undefined;
  try {
    const userRecord = await adminAuth.createUser({
      email,
      password: input.password,
      displayName: displayName || undefined,
      disabled: false,
    });
    createdUid = userRecord.uid;
    const uid = createdUid;

    await adminDb.runTransaction(async (tx) => {
      const [currentSatkerSnap, currentLinkedSnap] = await Promise.all([
        tx.get(satkerRef(satkerId)),
        tx.get(adminDb.collection('users').where('linkedEmployeeId', '==', employeeId).limit(5)),
      ]);
      const satker = readSatker(currentSatkerSnap);
      if (!satker) throw new HttpError(404, 'SatKer tujuan tidak ditemukan.');
      if (satker.memberUids.length >= SATKER_MEMBER_MAX) {
        throw new HttpError(409, `SatKer ${satker.name} sudah memiliki ${SATKER_MEMBER_MAX} akun.`);
      }
      if (currentLinkedSnap.docs.some((doc) => doc.data().disabled !== true)) {
        throw new HttpError(409, 'Pegawai tersebut sudah memiliki akun aktif.');
      }
      const bookSnap = satker.financeUnitId
        ? await tx.get(adminDb.collection(UNIT_COLLECTION).doc(satker.financeUnitId))
        : null;

      const userRef = adminDb.collection('users').doc(uid);
      tx.create(userRef, {
        email,
        displayName,
        role: 'loyalis',
        permittedCategories: department ? [department] : [],
        linkedEmployeeId: employeeId,
        personEmployeeId: employeeId,
        satkerId: satker.id,
        satkerName: satker.name,
        satkerInitials: satker.initials,
        disabled: false,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        createdByUid: actor.uid,
        schemaVersion: 2,
      });
      tx.set(currentSatkerSnap.ref, {
        memberUids: satker.memberUids.includes(uid) ? satker.memberUids : [...satker.memberUids, uid],
        revision: satker.revision + 1,
        ...stamp(actor),
      }, { merge: true });
      if (bookSnap) {
        changeBookEditor(tx, actor, bookSnap, uid, 'add', 'Pembuatan akun Loyalis untuk SatKer oleh Super Administrator');
      }
      tx.create(newFinancialAuditRef(), buildFinancialAuditRecord(actor, {
        action: 'USER_CREATED',
        entityType: 'UserProfile',
        entityId: uid,
        reason: 'Pembuatan akun Karyawan Loyalis dari Master Kepala SatKer',
        after: {
          email,
          role: 'loyalis',
          linkedEmployeeId: employeeId,
          personEmployeeId: employeeId,
          satkerId: satker.id,
        },
      }));
      tx.create(newFinancialAuditRef(), buildFinancialAuditRecord(actor, {
        action: 'SATKER_MEMBER_MOVED',
        entityType: 'UserProfile',
        entityId: uid,
        reason: 'Penambahan akun Karyawan Loyalis ke Master SatKer',
        before: { satkerId: null },
        after: { satkerId: satker.id },
      }));
    });
    return { uid };
  } catch (error: unknown) {
    if (createdUid) {
      try {
        await adminAuth.deleteUser(createdUid);
      } catch (rollbackError) {
        console.error('Failed to roll back newly created Auth account:', rollbackError);
      }
    }
    const code = authErrorCode(error);
    if (code === 'auth/email-already-exists') {
      throw new HttpError(400, 'Email tersebut sudah terdaftar di sistem.');
    }
    if (code === 'auth/invalid-email') {
      throw new HttpError(400, 'Format email tidak valid.');
    }
    throw error;
  }
}
