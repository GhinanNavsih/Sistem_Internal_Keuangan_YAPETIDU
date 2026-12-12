import admin from '@/lib/firebase-admin';
import type { firestore } from 'firebase-admin';
import {
  buildHandleIndex,
  INTERACTION_KINDS,
  isInteractionKind,
  isPeriodToken,
  isSocialPlatform,
  matchInteractionList,
  normalizeSocialHandle,
  periodOfPost,
  SOCIAL_PLATFORMS,
  validateInteractionImport,
  validateSocialPostFields,
  type HandleRegistration,
  type ImportedInteraction,
  type InteractionKind,
  type ImportOutcome,
  type ReportLoyalis,
  type SocialPlatform,
  type SocialPostView,
} from '@/lib/socialInteractions';
import { HttpError, type AuthenticatedProfile } from '@/lib/server/auth';
import { jakartaToday } from '@/lib/server/payrollPeriod';

/**
 * Interaksi Sosmed. `LoyalisSocialHandles/{employeeId}` holds the handles the
 * Loyalis registered, one string per platform (`instagram`, `tiktok`,
 * `facebook`), written by the import script, never by this page.
 * `SocialPosts/{id}` is one HuMas post; per interaction kind it keeps only the
 * Loyalis found in the exported list. Accounts that matched nobody are shown
 * once when the list is imported and are not stored. Server-only; the
 * Firestore rules refuse browser access.
 */
type Firestore = firestore.Firestore;

export const SOCIAL_HANDLES_COLLECTION = 'LoyalisSocialHandles';
export const SOCIAL_POSTS_COLLECTION = 'SocialPosts';
const NOT_FOUND = 'Postingan tidak ditemukan.';
/** The longest list of unmatched accounts sent back after an import. */
const UNMATCHED_SHOWN = 300;

function isoOf(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  if (value && typeof value === 'object' && 'toDate' in value &&
    typeof (value as { toDate?: unknown }).toDate === 'function') {
    return (value as { toDate: () => Date }).toDate().toISOString();
  }
  return typeof value === 'string' ? value : '';
}

function importedOf(raw: unknown): ImportedInteraction | null {
  if (!raw || typeof raw !== 'object') return null;
  const data = raw as Record<string, unknown>;
  const ids = Array.isArray(data.employeeIds) ? data.employeeIds : [];
  return {
    employeeIds: ids.filter((id): id is string => typeof id === 'string'),
    rows: Number(data.rows) || 0,
    accounts: Number(data.accounts) || 0,
    unmatched: Number(data.unmatched) || 0,
    ambiguous: Number(data.ambiguous) || 0,
    importedAt: isoOf(data.importedAt),
  };
}

function toPostView(id: string, data: firestore.DocumentData): SocialPostView {
  const imported: SocialPostView['imported'] = {};
  const stored = (data.imported && typeof data.imported === 'object' ? data.imported : {}) as Record<string, unknown>;
  for (const kind of INTERACTION_KINDS) {
    const item = importedOf(stored[kind]);
    if (item) imported[kind] = item;
  }
  const postedOn = String(data.postedOn || '');
  return {
    id,
    platform: isSocialPlatform(data.platform) ? data.platform : 'instagram',
    label: String(data.label || ''),
    url: String(data.url || ''),
    postedOn,
    period: periodOfPost(postedOn),
    imported,
  };
}

function asBadRequest<T>(rule: () => T): T {
  try {
    return rule();
  } catch (error) {
    throw new HttpError(400, error instanceof Error ? error.message : 'Data postingan tidak valid.');
  }
}

export async function loadActiveLoyalis(db: Firestore): Promise<{ id: string; name: string }[]> {
  const snapshot = await db.collection('Employees_Loyalis')
    .select('personal_info.name', 'personal_info.status')
    .get();
  return snapshot.docs
    .filter((document) => document.data().personal_info?.status === 'AKTIF')
    .map((document) => ({ id: document.id, name: String(document.data().personal_info?.name || document.id) }));
}

/** Each active Loyalis's registered handle text per platform, as the form delivered it. */
export async function loadRegisteredHandles(
  db: Firestore,
  activeIds: ReadonlySet<string>,
): Promise<Map<string, Partial<Record<SocialPlatform, string[]>>>> {
  const snapshot = await db.collection(SOCIAL_HANDLES_COLLECTION).get();
  const handles = new Map<string, Partial<Record<SocialPlatform, string[]>>>();
  for (const document of snapshot.docs) {
    if (!activeIds.has(document.id)) continue;
    const data = document.data();
    const entry: Partial<Record<SocialPlatform, string[]>> = {};
    for (const platform of SOCIAL_PLATFORMS) {
      const primary = typeof data[platform] === 'string' && data[platform].trim() ? [data[platform]] : [];
      const additional = Array.isArray(data[`${platform}Additional`]) ? data[`${platform}Additional`].filter((value: unknown): value is string => typeof value === 'string' && !!value.trim()) : [];
      if (primary.length || additional.length) entry[platform] = [...primary, ...additional];
    }
    handles.set(document.id, entry);
  }
  return handles;
}

export function registrationsFor(
  platform: SocialPlatform,
  handles: ReadonlyMap<string, Partial<Record<SocialPlatform, string[]>>>,
): HandleRegistration[] {
  const registrations: HandleRegistration[] = [];
  for (const [employeeId, entry] of handles) {
    for (const handle of entry[platform] ?? []) registrations.push({ employeeId, handle });
  }
  return registrations;
}

/** One month's posts and every active Loyalis, ready for the page to build the report from. */
export async function loadInteractionOverview(
  db: Firestore,
  rawPeriod: unknown,
  now: Date = new Date(),
): Promise<{ period: string; posts: SocialPostView[]; loyalis: ReportLoyalis[] }> {
  const period = typeof rawPeriod === 'string' && rawPeriod ? rawPeriod : jakartaToday(now).slice(0, 7);
  if (!isPeriodToken(period)) throw new HttpError(400, 'Periode tidak valid.');

  const [postSnapshot, active] = await Promise.all([
    db.collection(SOCIAL_POSTS_COLLECTION).where('period', '==', period).get(),
    loadActiveLoyalis(db),
  ]);
  const handles = await loadRegisteredHandles(db, new Set(active.map((person) => person.id)));

  const posts = postSnapshot.docs
    .map((document) => toPostView(document.id, document.data()))
    .sort((a, b) => a.postedOn.localeCompare(b.postedOn) || a.label.localeCompare(b.label, 'id'));
  const loyalis = active
    .map<ReportLoyalis>((person) => {
      const entry = handles.get(person.id) ?? {};
      return {
        id: person.id,
        name: person.name,
        registered: {
          instagram: (entry.instagram ?? []).some((handle) => normalizeSocialHandle(handle) !== ''),
          tiktok: (entry.tiktok ?? []).some((handle) => normalizeSocialHandle(handle) !== ''),
          facebook: (entry.facebook ?? []).some((handle) => normalizeSocialHandle(handle) !== ''),
        },
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name, 'id'));
  return { period, posts, loyalis };
}

export async function createSocialPost(
  db: Firestore,
  actor: AuthenticatedProfile,
  raw: unknown,
  now: Date = new Date(),
): Promise<SocialPostView> {
  const fields = asBadRequest(() => validateSocialPostFields(raw, jakartaToday(now)));
  const ref = db.collection(SOCIAL_POSTS_COLLECTION).doc();
  const document = {
    ...fields,
    period: periodOfPost(fields.postedOn),
    imported: {},
    createdAt: now,
    createdByUid: actor.uid,
    updatedAt: now,
  };
  await ref.set(document);
  return toPostView(ref.id, document);
}

export async function deleteSocialPost(db: Firestore, id: string): Promise<void> {
  const ref = db.collection(SOCIAL_POSTS_COLLECTION).doc(id);
  await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref);
    if (!snapshot.exists) throw new HttpError(404, NOT_FOUND);
    transaction.delete(ref);
  });
}

/**
 * Matches an exported list against the handles registered for the post's
 * platform and keeps the Loyalis found. Importing a kind again replaces it, so
 * a corrected file or a later snapshot simply supersedes the earlier one.
 */
export async function importPostInteractions(
  db: Firestore,
  actor: AuthenticatedProfile,
  id: string,
  raw: unknown,
  now: Date = new Date(),
): Promise<ImportOutcome> {
  const { kind, handles } = asBadRequest(() => validateInteractionImport(raw));
  if (!isInteractionKind(kind)) throw new HttpError(400, 'Pilih jenis interaksi.');

  const ref = db.collection(SOCIAL_POSTS_COLLECTION).doc(id);
  const existing = await ref.get();
  if (!existing.exists) throw new HttpError(404, NOT_FOUND);
  const platform = toPostView(id, existing.data() ?? {}).platform;

  const active = await loadActiveLoyalis(db);
  const registered = await loadRegisteredHandles(db, new Set(active.map((person) => person.id)));
  const match = matchInteractionList(handles, buildHandleIndex(registrationsFor(platform, registered)));

  const stored = {
    employeeIds: match.employeeIds,
    rows: match.rows,
    accounts: match.accounts,
    unmatched: match.unmatched.length,
    ambiguous: match.ambiguous.length,
    importedAt: now,
    importedByUid: actor.uid,
  };
  const post = await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref);
    if (!snapshot.exists) throw new HttpError(404, NOT_FOUND);
    transaction.update(ref, { [`imported.${kind}`]: stored, updatedAt: now });
    return toPostView(id, {
      ...snapshot.data(),
      imported: { ...(snapshot.data()?.imported ?? {}), [kind]: stored },
    });
  });

  return {
    post,
    kind,
    rows: match.rows,
    accounts: match.accounts,
    matched: match.employeeIds.length,
    unmatchedCount: match.unmatched.length,
    unmatched: match.unmatched.slice(0, UNMATCHED_SHOWN),
    ambiguous: match.ambiguous,
  };
}

/**
 * Removes one kind's imported list from a post and keeps the post and its other
 * lists. Instagram comments are imported again by the next sync, so clearing
 * them only lasts until the dashboard next loads.
 */
export async function clearPostInteractions(
  db: Firestore,
  id: string,
  kind: InteractionKind,
  now: Date = new Date(),
): Promise<SocialPostView> {
  const ref = db.collection(SOCIAL_POSTS_COLLECTION).doc(id);
  return db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref);
    if (!snapshot.exists) throw new HttpError(404, NOT_FOUND);
    transaction.update(ref, { [`imported.${kind}`]: admin.firestore.FieldValue.delete(), updatedAt: now });
    const data = snapshot.data() ?? {};
    const imported = { ...((data.imported ?? {}) as Record<string, unknown>) };
    delete imported[kind];
    return toPostView(id, { ...data, imported });
  });
}
