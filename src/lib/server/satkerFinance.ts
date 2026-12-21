import admin, { adminDb } from '@/lib/firebase-admin';
import { canEditAllSatkerFinance, canReadAllSatkerFinance, hasSatkerHeadLoyalisAccess } from '@/lib/payroll/roles';
import type { DocumentReference, Transaction } from 'firebase-admin/firestore';
import { AuthenticatedProfile, HttpError } from '@/lib/server/auth';
import { DEFAULT_ACCOUNTS, FinancialAccount, isCashAccount, OpeningBalances, withAccountPostingDefaults, type AccountCategoryDigit } from '@/lib/satker-finance/core';
import type { CashFlowSignatures, SignatureEmployee } from '@/lib/satker-finance/signatures';
import type { FixedAsset } from '@/lib/satker-finance/depreciation';
import biroUmumAkunData from '@/lib/satker-finance/biro-umum-26-27-akun.json';
import psqAkunData from '@/lib/satker-finance/psq-26-27-akun.json';
import { normalizeSatkerInitials } from '@/lib/surat-menyurat/satkerInitials';
import { normalizeLedgerReceiptCategories, resolveLedgerReceiptCategories, SATKER_MASTER_COLLECTION } from '@/lib/satkerMaster';

export const UNIT_COLLECTION = 'SatkerFinancialUnits';
export const YEAR_COLLECTION = 'SatkerFinancialYears';
export const ACCOUNT_COLLECTION = 'SatkerFinancialAccounts';
export const UNIT_ACCOUNT_SUBCOLLECTION = 'accountCatalog';
export const BIRO_UMUM_ACCOUNT_UNIT_ID = 'loyalis-6e44fkzdvenwmudsoklvzbokblg3';
export const BIRO_UMUM_ACCOUNT_SOURCE = biroUmumAkunData.source;
export const PSQ_ACCOUNT_UNIT_ID = 'loyalis-ili3huhuirf6y7uicy7o8s81bg63';
export const PSQ_ACCOUNT_SOURCE = psqAkunData.source;
export const CATALOG_META_REF = adminDb.collection('SatkerFinancialCatalogMeta').doc('catalog');
export const BOOK_PATH = '/dashboard/satker-finance';
export const FINANCIAL_EDITOR_ROLES = ['satker_head_loyalis', 'satker_finance_admin'] as const;

export type FinancialUnit = {
  id: string;
  name: string;
  headName: string;
  adminName: string;
  editorUids: string[];
  revision: number;
  satkerId?: string;
  ledgerReceiptCategoryDigits?: AccountCategoryDigit[];
  cashFlowSignatures?: CashFlowSignatures;
};

/**
 * Resolves which account categories (1–5) attach pasted transaction receipts under their Buku Besar PDF table:
 * uses the explicit setting on the unit or its linked Master SatKer, otherwise defaults (PMB includes 1; others 2, 4, 5).
 */
export async function resolveUnitLedgerReceiptCategories(unit: FinancialUnit): Promise<AccountCategoryDigit[]> {
  const fromUnit = normalizeLedgerReceiptCategories(unit.ledgerReceiptCategoryDigits);
  if (fromUnit) return fromUnit;
  const masterSnap = unit.satkerId
    ? await adminDb.collection(SATKER_MASTER_COLLECTION).doc(unit.satkerId).get()
    : (await adminDb.collection(SATKER_MASTER_COLLECTION).where('financeUnitId', '==', unit.id).limit(1).get()).docs[0];
  if (masterSnap?.exists) {
    const master = masterSnap.data() || {};
    return resolveLedgerReceiptCategories({
      name: typeof master.name === 'string' ? master.name : unit.name,
      initials: typeof master.initials === 'string' ? master.initials : '',
      ledgerReceiptCategoryDigits: master.ledgerReceiptCategoryDigits,
    });
  }
  return resolveLedgerReceiptCategories(unit);
}

export function canReadAll(actor: AuthenticatedProfile) {
  return canReadAllSatkerFinance(actor.role);
}

export function canEditUnit(actor: AuthenticatedProfile, unit: FinancialUnit) {
  return canEditAllSatkerFinance(actor.role) ||
    ((hasSatkerHeadLoyalisAccess(actor) || actor.role === 'satker_finance_admin') && unit.editorUids.includes(actor.uid));
}

export function assertUnitRead(actor: AuthenticatedProfile, unit: FinancialUnit) {
  if (!canReadAll(actor) && !canEditUnit(actor, unit)) throw new HttpError(403, 'Anda tidak memiliki akses ke buku SatKer ini.');
}

export function assertUnitEdit(actor: AuthenticatedProfile, unit: FinancialUnit) {
  if (!canEditUnit(actor, unit)) throw new HttpError(403, 'Anda tidak dapat mengubah buku SatKer ini.');
}

export async function listUnits(actor: AuthenticatedProfile): Promise<FinancialUnit[]> {
  const collection = adminDb.collection(UNIT_COLLECTION);
  const snapshot = await (canReadAll(actor) ? collection : collection.where('editorUids', 'array-contains', actor.uid)).get();
  return snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() } as FinancialUnit))
    .filter((unit) => canReadAll(actor) || canEditUnit(actor, unit))
    .sort((a, b) => a.name.localeCompare(b.name, 'id'));
}

/** A book as listed for choosing one: with the initials of the Kepala SatKer Loyalis who edits it, when they have set them. */
export type FinancialUnitListItem = FinancialUnit & { initials?: string };

/** The saved SatKer initials of each active Kepala SatKer Loyalis (including SatKer-attached Loyalis), by account uid. */
export async function activeHeadInitialsByUid(): Promise<Map<string, string>> {
  const heads = await adminDb.collection('users').where('role', 'in', ['satker_head_loyalis', 'loyalis']).get();
  const initials = new Map<string, string>();
  for (const head of heads.docs) {
    const data = head.data();
    if (!hasSatkerHeadLoyalisAccess({ role: data.role, satkerId: typeof data.satkerId === 'string' ? data.satkerId : undefined })) continue;
    const saved = normalizeSatkerInitials(data.satkerInitials);
    if (saved && data.disabled !== true) initials.set(head.id, saved);
  }
  return initials;
}

/** Kepala SatKer Loyalis accounts that are disabled. */
export async function inactiveHeadUids(): Promise<Set<string>> {
  const heads = await adminDb.collection('users').where('role', 'in', ['satker_head_loyalis', 'loyalis']).get();
  return new Set(
    heads.docs
      .filter((head) => {
        const data = head.data();
        return data.disabled === true && hasSatkerHeadLoyalisAccess({ role: data.role, satkerId: typeof data.satkerId === 'string' ? data.satkerId : undefined });
      })
      .map((head) => head.id),
  );
}

/** A book whose editors are all disabled Kepala SatKer Loyalis belongs to a non-active head. */
export function isInactiveHeadBook(unit: FinancialUnit, inactiveHeads: Set<string>) {
  return unit.editorUids.length > 0 && unit.editorUids.every((uid) => inactiveHeads.has(uid));
}

/** Deterministic, so a head's own book is found again (and never duplicated) without a lookup by name. */
export function ownUnitId(uid: string) {
  return `loyalis-${uid.toLowerCase().replace(/[^a-z0-9]/g, '')}`.slice(0, 50);
}

/**
 * Gives a Kepala SatKer Loyalis their own book the first time they open the page,
 * so Super Admin does not have to create it and list them as pengelola. Only
 * runs for a head who is on no book yet; the book is theirs alone, named with
 * the per-user SatKer name when set, or their account name as a fallback.
 *
 * Runs at most once per head: if the document already exists it is left alone,
 * so a head Super Admin deliberately removed from their own book is not put back.
 * Returns true only when it created the book.
 */
export async function ensureOwnUnit(actor: AuthenticatedProfile): Promise<boolean> {
  if (!hasSatkerHeadLoyalisAccess(actor)) return false;
  // A head in Master SatKer shares its SatKer's one book.
  if (actor.satkerId) return ensureSatkerUnit(actor.satkerId, actor.uid, actor);
  if (actor.role !== 'satker_head_loyalis') return false;
  return createOwnUnit({ uid: actor.uid, displayName: actor.displayName, satkerName: actor.satkerName }, actor);
}

/**
 * Gives a Master SatKer its one book the first time one of its heads needs it:
 * named after the SatKer, edited by every active member, and recorded on the
 * SatKer (`financeUnitId`) in the same transaction. A SatKer that already has a
 * book is left alone, even for a member Super Admin took off that book.
 */
async function ensureSatkerUnit(satkerId: string, headUid: string, actor: AuthenticatedProfile): Promise<boolean> {
  const satkerRef = adminDb.collection(SATKER_MASTER_COLLECTION).doc(satkerId);
  const ref = adminDb.collection(UNIT_COLLECTION).doc(ownUnitId(headUid));
  return adminDb.runTransaction(async (tx) => {
    const satker = await tx.get(satkerRef);
    const data = satker.data();
    if (!satker.exists || !data || data.financeUnitId) return false;
    const memberUids: string[] = Array.isArray(data.memberUids) ? data.memberUids : [];
    const [unit, ...members] = await Promise.all([
      tx.get(ref),
      ...memberUids.map((uid) => tx.get(adminDb.collection('users').doc(uid))),
    ]);
    if (unit.exists) return false;
    const editorUids = members
      .filter((member) => {
        const memberData = member.data();
        return member.exists && memberData?.disabled !== true && (
          memberData?.role === 'satker_head_loyalis' ||
          (memberData?.role === 'loyalis' && memberData?.satkerId === satkerId)
        );
      })
      .map((member) => member.id)
      .slice(0, 20);
    if (!editorUids.includes(headUid)) return false;
    const head = members.find((member) => member.id === headUid)?.data();
    const receiptCategories = normalizeLedgerReceiptCategories(data.ledgerReceiptCategoryDigits);
    const after = {
      name: trimmedText(data.name) || 'SatKer Loyalis', headName: trimmedText(head?.displayName), adminName: '', editorUids,
      ...(receiptCategories !== null ? { ledgerReceiptCategoryDigits: receiptCategories } : {}),
      revision: 1, autoProvisioned: true, satkerId, updatedAt: admin.firestore.FieldValue.serverTimestamp(), updatedBy: actor.uid,
    };
    tx.create(ref, after);
    tx.set(satkerRef, { financeUnitId: ref.id, revision: Number(data.revision || 0) + 1 }, { merge: true });
    tx.create(adminDb.collection('SatkerFinancialConfigAudit').doc(), {
      action: 'UNIT_CREATED', target: ref.id, before: null, after, auto: true, satkerId,
      actorUid: actor.uid, actorRole: actor.role, at: admin.firestore.FieldValue.serverTimestamp(),
    });
    return true;
  });
}

/**
 * A head only gets a book when they open the page, so Super Admin's book list
 * would miss every head who has not. Gives each active head who is pengelola of
 * no book the same book now, so the list shows all of them. Heads on a book
 * already are left alone, and so is anyone Super Admin removed from their own book.
 * Returns true only when it created at least one book.
 */
export async function ensureUnassignedHeadUnits(actor: AuthenticatedProfile, units: FinancialUnit[]): Promise<boolean> {
  const assigned = new Set(units.flatMap((unit) => unit.editorUids));
  const heads = await adminDb.collection('users').where('role', 'in', ['satker_head_loyalis', 'loyalis']).get();
  const unassigned = heads.docs.filter((head) => {
    const data = head.data();
    return data.disabled !== true &&
      hasSatkerHeadLoyalisAccess({ role: data.role, satkerId: data.satkerId }) &&
      !assigned.has(head.id);
  });
  // Heads in Master SatKer get one book per SatKer (once), the others their own.
  const bySatker = new Map<string, string>();
  for (const head of unassigned) {
    const satkerId = head.data().satkerId;
    if (typeof satkerId === 'string' && satkerId && !bySatker.has(satkerId)) bySatker.set(satkerId, head.id);
  }
  const created = await Promise.all([
    ...[...bySatker].map(([satkerId, headUid]) => ensureSatkerUnit(satkerId, headUid, actor)),
    ...unassigned
      .filter((head) => !head.data().satkerId)
      .map((head) => createOwnUnit({ ...head.data(), uid: head.id }, actor)),
  ]);
  return created.some(Boolean);
}

async function createOwnUnit(head: { uid: string; displayName?: unknown; satkerName?: unknown }, actor: AuthenticatedProfile): Promise<boolean> {
  const id = ownUnitId(head.uid);
  const ref = adminDb.collection(UNIT_COLLECTION).doc(id);
  const displayName = trimmedText(head.displayName);
  const satkerName = trimmedText(head.satkerName) || displayName;
  return adminDb.runTransaction(async (tx) => {
    if ((await tx.get(ref)).exists) return false;
    const after = {
      name: satkerName || 'SatKer Loyalis', headName: displayName, adminName: '', editorUids: [head.uid],
      revision: 1, autoProvisioned: true, updatedAt: admin.firestore.FieldValue.serverTimestamp(), updatedBy: actor.uid,
    };
    tx.create(ref, after);
    tx.create(adminDb.collection('SatkerFinancialConfigAudit').doc(), {
      action: 'UNIT_CREATED', target: id, before: null, after, auto: true,
      actorUid: actor.uid, actorRole: actor.role, at: admin.firestore.FieldValue.serverTimestamp(),
    });
    return true;
  });
}

function trimmedText(value: unknown) {
  return typeof value === 'string' ? value.trim().slice(0, 150) : '';
}

export async function getUnit(actor: AuthenticatedProfile, id: string): Promise<FinancialUnit> {
  if (!/^[a-z0-9][a-z0-9-]{1,49}$/.test(id)) throw new HttpError(400, 'ID SatKer tidak valid.');
  const snapshot = await adminDb.collection(UNIT_COLLECTION).doc(id).get();
  if (!snapshot.exists) throw new HttpError(404, 'SatKer tidak ditemukan.');
  const unit = { id: snapshot.id, ...snapshot.data() } as FinancialUnit;
  assertUnitRead(actor, unit);
  return unit;
}

export function yearRef(unitId: string, academicYear: string) {
  if (!/^[a-z0-9][a-z0-9-]{1,49}$/.test(unitId) || !/^\d{4}-\d{4}$/.test(academicYear)) {
    throw new HttpError(400, 'SatKer atau tahun akademik tidak valid.');
  }
  return adminDb.collection(YEAR_COLLECTION).doc(`${unitId}_${academicYear}`);
}

export function unitAccountCollection(unitId: string) {
  return adminDb.collection(UNIT_COLLECTION).doc(unitId).collection(UNIT_ACCOUNT_SUBCOLLECTION);
}

export function unitAccountCatalogMetaRef(unitId: string) {
  return unitAccountCollection(unitId).doc('_meta');
}

/** A unit's fixed-asset register; it spans academic years, like the assets themselves. */
export function fixedAssetCollection(unitId: string) {
  return adminDb.collection(UNIT_COLLECTION).doc(unitId).collection('fixedAssets');
}

export function fixedAssetFrom(id: string, data: FirebaseFirestore.DocumentData): FixedAsset {
  return {
    id, name: String(data.name || ''), assetAccountId: String(data.assetAccountId || ''), accumulatedAccountId: String(data.accumulatedAccountId || ''),
    expenseAccountId: String(data.expenseAccountId || ''), acquisitionDate: String(data.acquisitionDate || ''), cost: Number(data.cost || 0),
    residualValue: Number(data.residualValue || 0), usefulLifeMonths: Number(data.usefulLifeMonths || 0), revision: Number(data.revision || 0),
  };
}

export async function loadFixedAssets(unitId: string) {
  const snapshot = await fixedAssetCollection(unitId).get();
  return snapshot.docs.map((doc) => fixedAssetFrom(doc.id, doc.data()));
}

export function unitAccountCatalogSource(unitId: string) {
  if (unitId === BIRO_UMUM_ACCOUNT_UNIT_ID) return BIRO_UMUM_ACCOUNT_SOURCE;
  if (unitId === PSQ_ACCOUNT_UNIT_ID) return PSQ_ACCOUNT_SOURCE;
  return null;
}

type ImportedAkun = {
  code: string;
  name: string;
  type: FinancialAccount['type'];
  normalBalance: FinancialAccount['normalBalance'];
  reportTarget: FinancialAccount['reportTarget'];
};

function accountsForUnit(unitId: string, globalAccounts: FinancialAccount[]): FinancialAccount[] {
  let importedAccounts: ImportedAkun[] | null = null;
  if (unitId === BIRO_UMUM_ACCOUNT_UNIT_ID) {
    importedAccounts = biroUmumAkunData.accounts as ImportedAkun[];
  } else if (unitId === PSQ_ACCOUNT_UNIT_ID) {
    importedAccounts = psqAkunData.accounts as ImportedAkun[];
  }
  if (!importedAccounts) return globalAccounts;
  const globalByCode = new Map(globalAccounts.map((account) => [account.code, account]));
  return importedAccounts.map((source) => {
    const existing = globalByCode.get(source.code);
    const normalBalance = source.normalBalance !== undefined ? source.normalBalance : (existing?.normalBalance ?? null);
    const reportTarget = source.reportTarget !== undefined ? source.reportTarget : (existing?.reportTarget ?? null);
    return withAccountPostingDefaults({
      ...existing,
      // Biro Umum journals predate unit-scoped catalogs and already store this ID.
      id: existing ? source.code : `${unitId === BIRO_UMUM_ACCOUNT_UNIT_ID ? 'biro_umum' : unitId}_${source.code}`,
      code: source.code,
      name: source.name,
      type: source.type,
      normalBalance,
      reportTarget,
      cashEquivalent: isCashAccount(source) || existing?.cashEquivalent === true,
      cashFlowSection: existing?.cashFlowSection ?? null,
    });
  });
}

export async function loadAccounts(unitId?: string): Promise<FinancialAccount[]> {
  const snapshot = await adminDb.collection(ACCOUNT_COLLECTION).get();
  const overrides = new Map(snapshot.docs.map((doc) => [doc.id, doc.data()]));
  const globalAccounts = DEFAULT_ACCOUNTS.map((defaultAccount) => {
    const override = overrides.get(defaultAccount.code);
    if (!override) return { ...defaultAccount, id: defaultAccount.code };
    return withAccountPostingDefaults({ ...defaultAccount,
      id: defaultAccount.code,
      name: String(override.name || ''),
      normalBalance: override.normalBalance ?? defaultAccount.normalBalance,
      reportTarget: override.reportTarget ?? defaultAccount.reportTarget,
      cashEquivalent: isCashAccount({ ...defaultAccount, cashEquivalent: override.cashEquivalent === true }),
      cashFlowSection: override.cashFlowSection ?? defaultAccount.cashFlowSection,
      revision: typeof override.revision === 'number' ? override.revision : 0,
    });
  });
  if (!unitId) return globalAccounts;

  const unitDefaults = accountsForUnit(unitId, globalAccounts);
  const localSnapshot = await unitAccountCollection(unitId).get();
  const localById = new Map(localSnapshot.docs.map((doc) => [doc.id, doc.data()]));
  // A standard account deleted for this SatKer stays hidden here; DELETE_UNIT_ACCOUNT leaves that marker.
  const unitAccounts = unitDefaults.filter((account) => localById.get(`base_${account.code}`)?.deleted !== true).map((account) => {
    const localAccountId = `base_${account.code}`;
    const local = localById.get(localAccountId);
    if (!local) return { ...account, localAccountId, revision: 0 };
    const code = typeof local.code === 'string' ? local.code : account.code;
    const name = typeof local.name === 'string' ? local.name : account.name;
    const cashEquivalent = isCashAccount({ ...account, code }) || local.cashEquivalent === true;
    const normalBalance: FinancialAccount['normalBalance'] = (local.normalBalance === 'DEBIT' || local.normalBalance === 'CREDIT' ? local.normalBalance : null)
      ?? account.normalBalance;
    const reportTarget: FinancialAccount['reportTarget'] = (local.reportTarget === 'BALANCE_SHEET' || local.reportTarget === 'INCOME_STATEMENT' ? local.reportTarget : null)
      ?? account.reportTarget;
    return withAccountPostingDefaults({
      ...account,
      id: account.id || account.code,
      code,
      name,
      localAccountId,
      normalBalance,
      reportTarget,
      cashEquivalent,
      cashFlowSection: local.cashFlowSection ?? account.cashFlowSection,
      revision: Number(local.revision || 0),
    });
  });
  for (const doc of localSnapshot.docs) {
    if (doc.id === '_meta' || doc.id.startsWith('base_')) continue;
    const local = doc.data();
    if (typeof local.code !== 'string' || typeof local.name !== 'string') continue;
    const type = local.type as FinancialAccount['type'];
    unitAccounts.push(withAccountPostingDefaults({
      id: doc.id, localAccountId: doc.id, code: local.code, name: local.name,
      type,
      normalBalance: local.normalBalance,
      reportTarget: local.reportTarget,
      cashEquivalent: isCashAccount({ type, code: local.code, cashEquivalent: local.cashEquivalent === true }),
      cashFlowSection: local.cashFlowSection,
      revision: Number(local.revision || 0),
    }));
  }
  return unitAccounts.sort((a, b) => a.code.localeCompare(b.code, undefined, { numeric: true }));
}

export function openingFrom(value: unknown): OpeningBalances {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return value as OpeningBalances;
}

export function publicYear(data: Record<string, unknown> | undefined) {
  return {
    revision: typeof data?.revision === 'number' ? data.revision : 0,
    entryCount: typeof data?.entryCount === 'number' ? data.entryCount : 0,
    openingBalances: openingFrom(data?.openingBalances),
  };
}

export function audit(tx: Transaction, year: DocumentReference, actor: AuthenticatedProfile, action: string, details: Record<string, unknown>) {
  tx.create(year.collection('audit').doc(), {
    action, actorUid: actor.uid, actorRole: actor.role, actorName: actor.displayName || actor.email || actor.uid, details,
    at: admin.firestore.FieldValue.serverTimestamp(),
  });
}

/** Only the public signer fields, never payroll or personal contact data. */
export async function loadSignatureEmployees(): Promise<SignatureEmployee[]> {
  const snapshot = await adminDb.collection('Employees_Loyalis').where('personal_info.status', '==', 'AKTIF')
    .select('personal_info.name', 'employment_profile.job_role').get();
  return snapshot.docs.map((doc) => ({ id: doc.id, name: String(doc.data().personal_info?.name || ''), role: String(doc.data().employment_profile?.job_role || '') }))
    .filter((employee) => employee.name.trim()).sort((a, b) => a.name.localeCompare(b.name, 'id'));
}
