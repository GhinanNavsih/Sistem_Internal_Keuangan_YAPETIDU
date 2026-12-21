/**
 * Master SatKer: the SatKers that Kepala SatKer Loyalis accounts belong to
 * (`SatkerMaster/{satkerId}`). Several head accounts can belong to one SatKer
 * and then share its data: its Keuangan SatKer book, its letters, its Kegiatan
 * SatKer, Vakasi, Simulasi and Reservasi records. Each account still opens only
 * the pages Super Admin switched on for it (`src/lib/satkerHeadPages.ts`).
 *
 * The SatKer id is the slug Surat-Menyurat already keyed letters by (the
 * lower-cased name with every other character turned into "_", or
 * `satker-<uid>` for a head without a SatKer name), so the letters of a
 * registered SatKer keep matching. The id never changes when the SatKer is
 * renamed.
 *
 * Firebase-free: shared by the server, the Users page and the tests.
 */
import { ACCOUNT_CATEGORIES, type AccountCategoryDigit } from './satker-finance/core';
import { normalizeSatkerInitials, satkerInitialsProblem } from './surat-menyurat/satkerInitials';

export const SATKER_MASTER_COLLECTION = 'SatkerMaster';
export const SATKER_NAME_MAX = 150;
/** The Keuangan SatKer book allows at most 20 editors; a SatKer cannot outgrow its book. */
export const SATKER_MEMBER_MAX = 20;
export const DEFAULT_LEDGER_RECEIPT_CATEGORIES: readonly AccountCategoryDigit[] = ['2', '4', '5'];
export const PMB_LEDGER_RECEIPT_CATEGORIES: readonly AccountCategoryDigit[] = ['1', '2', '4', '5'];
const ALL_CATEGORY_DIGITS = Object.keys(ACCOUNT_CATEGORIES) as AccountCategoryDigit[];

export interface SatkerMasterRecord {
  id: string;
  name: string;
  initials: string;
  /** Kepala SatKer Loyalis accounts of this SatKer, disabled ones included. */
  memberUids: string[];
  /** The Keuangan SatKer book (`SatkerFinancialUnits/{id}`) the SatKer keeps, once it has one. */
  financeUnitId: string | null;
  /** Major account categories (1–5) whose Buku Besar PDF includes pasted transaction receipts. */
  ledgerReceiptCategoryDigits?: AccountCategoryDigit[];
  revision: number;
}

/** Whether a SatKer is Penerimaan Mahasiswa Baru (PMB), which defaults to including category 1 receipts. */
export function isPmbSatker(satker: { name?: string | null; initials?: string | null } | null | undefined): boolean {
  if (!satker) return false;
  const initials = normalizeSatkerInitials(satker.initials);
  const name = normalizeSatkerName(satker.name).toLowerCase();
  return initials === 'PMB' || name === 'penerimaan mahasiswa baru';
}

export function defaultLedgerReceiptCategoriesFor(
  satker: { name?: string | null; initials?: string | null } | null | undefined,
): AccountCategoryDigit[] {
  return [...(isPmbSatker(satker) ? PMB_LEDGER_RECEIPT_CATEGORIES : DEFAULT_LEDGER_RECEIPT_CATEGORIES)];
}

/** Deduplicates and sorts valid category digits (`1`–`5`); returns null when the value is not an array. */
export function normalizeLedgerReceiptCategories(value: unknown): AccountCategoryDigit[] | null {
  if (!Array.isArray(value)) return null;
  const set = new Set<AccountCategoryDigit>();
  for (const item of value) {
    if (typeof item === 'string' && ALL_CATEGORY_DIGITS.includes(item as AccountCategoryDigit)) {
      set.add(item as AccountCategoryDigit);
    }
  }
  return ALL_CATEGORY_DIGITS.filter((digit) => set.has(digit));
}

export function validateLedgerReceiptCategories(
  value: unknown,
): { ok: true; digits: AccountCategoryDigit[] } | { ok: false; error: string } {
  if (!Array.isArray(value)) {
    return { ok: false, error: 'Pilihan kategori bukti Buku Besar tidak valid.' };
  }
  for (const item of value) {
    if (typeof item !== 'string' || !ALL_CATEGORY_DIGITS.includes(item as AccountCategoryDigit)) {
      return { ok: false, error: 'Kategori akun bukti Buku Besar harus berupa angka 1–5.' };
    }
  }
  return { ok: true, digits: normalizeLedgerReceiptCategories(value)! };
}

/** Effective Buku Besar receipt categories for a SatKer or book, falling back to PMB/standard defaults. */
export function resolveLedgerReceiptCategories(
  satker: { name?: string | null; initials?: string | null; ledgerReceiptCategoryDigits?: unknown } | null | undefined,
): AccountCategoryDigit[] {
  const configured = normalizeLedgerReceiptCategories(satker?.ledgerReceiptCategoryDigits);
  return configured ?? defaultLedgerReceiptCategoriesFor(satker);
}

/** Trimmed, with runs of whitespace made one space. */
export function normalizeSatkerName(value: unknown): string {
  return typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
}

function nameKey(value: unknown): string {
  return normalizeSatkerName(value).toLowerCase();
}

/** The slug Surat-Menyurat keys letters by (`getActorSatker`). */
export function satkerSlug(name: string): string {
  return name.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '_');
}

/**
 * The id a head account's letters are stored under today, so registering the
 * account keeps them: the slug of its stored SatKer name, or `satker-<uid>`.
 */
export function legacySatkerId(uid: string, storedSatkerName: unknown): string {
  const raw = typeof storedSatkerName === 'string' ? storedSatkerName.trim() : '';
  return raw ? satkerSlug(raw) : `satker-${uid}`;
}

/** Firestore refuses ids like `__x__`; a usable id also holds a letter or digit. */
export function isUsableSatkerId(id: string): boolean {
  return id.length > 0 && id.length <= 160 && /[a-z0-9]/.test(id) && !/^__.*__$/.test(id);
}

/** A free id for a new SatKer: its slug, or the slug with -2, -3 … when taken. */
export function newSatkerId(name: string, takenIds: Iterable<string>): string {
  const taken = new Set(takenIds);
  const base = satkerSlug(name);
  if (!taken.has(base)) return base;
  for (let suffix = 2; ; suffix++) {
    const candidate = `${base}-${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
}

export function satkerNameProblem(value: unknown): string | null {
  const name = normalizeSatkerName(value);
  if (!name) return 'Nama SatKer wajib diisi.';
  if (name.length > SATKER_NAME_MAX) return `Nama SatKer maksimal ${SATKER_NAME_MAX} karakter.`;
  if (!/[a-z0-9]/i.test(name)) return 'Nama SatKer harus memuat huruf atau angka.';
  return null;
}

export interface SatkerIdentity {
  id: string;
  name: string;
  initials: string;
}

/**
 * Another SatKer that already uses this name or these initials. Names compare
 * without case or extra spaces. Blank initials (accounts registered before
 * they had any) never conflict.
 */
export function findSatkerConflict(
  candidate: { id?: string; name: string; initials: string },
  satkers: readonly SatkerIdentity[],
): { field: 'name' | 'initials'; satker: SatkerIdentity } | undefined {
  const others = satkers.filter((satker) => satker.id !== candidate.id);
  const byName = others.find((satker) => nameKey(satker.name) === nameKey(candidate.name));
  if (byName) return { field: 'name', satker: byName };
  const initials = normalizeSatkerInitials(candidate.initials);
  if (!initials) return undefined;
  const byInitials = others.find((satker) => normalizeSatkerInitials(satker.initials) === initials);
  return byInitials ? { field: 'initials', satker: byInitials } : undefined;
}

export function satkerConflictMessage(conflict: { field: 'name' | 'initials'; satker: SatkerIdentity }): string {
  return conflict.field === 'name'
    ? `Nama SatKer sudah dipakai SatKer lain (${conflict.satker.name}).`
    : `Inisial ${normalizeSatkerInitials(conflict.satker.initials)} sudah dipakai SatKer ${conflict.satker.name}.`;
}

export type SatkerFieldsResult =
  | { ok: true; name: string; initials: string }
  | { ok: false; error: string };

/** Name and initials for a SatKer being created or edited. Initials are required. */
export function validateSatkerFields(name: unknown, initials: unknown): SatkerFieldsResult {
  const nameProblem = satkerNameProblem(name);
  if (nameProblem) return { ok: false, error: nameProblem };
  const initialsProblem = satkerInitialsProblem(initials);
  if (initialsProblem) return { ok: false, error: initialsProblem };
  return { ok: true, name: normalizeSatkerName(name), initials: normalizeSatkerInitials(initials) };
}

/**
 * The accounts that count as "my SatKer": the SatKer's members when the
 * account is one of them, otherwise just the account itself (an account not
 * registered in Master SatKer works alone, as before).
 */
export function satkerPeerUidsOf(uid: string, satker: Pick<SatkerMasterRecord, 'memberUids'> | null | undefined): string[] {
  const members = satker?.memberUids ?? [];
  return members.includes(uid) ? [...members] : [uid];
}

// ── Registering the head accounts that existed before Master SatKer ──

export interface RegistrationAccount {
  uid: string;
  displayName?: unknown;
  email?: unknown;
  /** The SatKer name stored on the profile, which decides the letters' id. */
  satkerName?: unknown;
  satkerInitials?: unknown;
  /** Shown name: the stored SatKer name, else its book's name, else the account name. */
  effectiveSatkerName: string;
}

export interface RegistrationUnit {
  id: string;
  editorUids: readonly string[];
}

export type RegistrationStep =
  | {
      uid: string;
      kind: 'create';
      satkerId: string;
      name: string;
      initials: string;
      financeUnitId: string | null;
      /** Set when the account is on several books and none could be chosen for the SatKer. */
      warning?: string;
    }
  | { uid: string; kind: 'join'; satkerId: string; name: string }
  | { uid: string; kind: 'problem'; problem: string };

/**
 * What registering one account does:
 *   - a SatKer with the account's letter id exists already (an earlier head of
 *     the same SatKer, since names were unique) → the account joins it;
 *   - otherwise a new SatKer is made from the account's name and initials, with
 *     the account's own book (`ownUnitId`) or the one book it edits;
 *   - a name or initials another SatKer uses, or a name that cannot be an id,
 *     is reported instead of guessed.
 */
export function planSatkerRegistration(
  account: RegistrationAccount,
  context: {
    satkers: readonly SatkerIdentity[];
    units: readonly RegistrationUnit[];
    ownUnitId: string;
  },
): RegistrationStep {
  const satkerId = legacySatkerId(account.uid, account.satkerName);
  if (!isUsableSatkerId(satkerId)) {
    return { uid: account.uid, kind: 'problem', problem: 'Nama SatKer akun ini tidak dapat dipakai. Ubah namanya dulu.' };
  }
  const existing = context.satkers.find((satker) => satker.id === satkerId);
  if (existing) return { uid: account.uid, kind: 'join', satkerId, name: existing.name };

  const name = normalizeSatkerName(account.effectiveSatkerName)
    || normalizeSatkerName(account.displayName)
    || normalizeSatkerName(account.email)
    || 'SatKer Loyalis';
  const initials = normalizeSatkerInitials(account.satkerInitials);
  const conflict = findSatkerConflict({ id: satkerId, name, initials }, context.satkers);
  if (conflict) return { uid: account.uid, kind: 'problem', problem: satkerConflictMessage(conflict) };

  // Only books that still list the account: a head Super Admin removed from
  // their own book is not put back through the SatKer.
  const books = context.units.filter((unit) => unit.editorUids.includes(account.uid));
  const own = books.find((unit) => unit.id === context.ownUnitId);
  let financeUnitId: string | null = null;
  let warning: string | undefined;
  if (own) financeUnitId = own.id;
  else if (books.length === 1) financeUnitId = books[0].id;
  else if (books.length > 1) {
    warning = `Akun ini mengelola ${books.length} buku Keuangan SatKer; buku SatKer belum ditautkan.`;
  }
  return {
    uid: account.uid,
    kind: 'create',
    satkerId,
    name,
    initials,
    financeUnitId,
    ...(warning ? { warning } : {}),
  };
}
