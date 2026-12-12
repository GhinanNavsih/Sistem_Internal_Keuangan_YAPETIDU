/**
 * Interaksi Sosmed: which Loyalis liked, commented on or shared HuMas's social
 * media posts, worked out by matching the handles on exported interaction
 * lists against the handles each Loyalis registered.
 *
 * Only what the platforms let HuMas export is matched. A post's likers come
 * from a list saved off the app, its commenters from the comment list; shares
 * have no list on any of the three platforms, so a post only ever counts for a
 * kind HuMas actually imported. Firebase-free: shared by the API routes and
 * the page, and unit-tested.
 */

export const SOCIAL_INTERACTION_PATH = '/dashboard/interaksi-sosmed';

export function isSocialInteractionPath(pathname: string): boolean {
  return pathname === SOCIAL_INTERACTION_PATH || pathname.startsWith(`${SOCIAL_INTERACTION_PATH}/`);
}

export const SOCIAL_PLATFORMS = ['instagram', 'tiktok', 'facebook'] as const;
export type SocialPlatform = (typeof SOCIAL_PLATFORMS)[number];

export const SOCIAL_PLATFORM_LABELS: Readonly<Record<SocialPlatform, string>> = {
  instagram: 'Instagram',
  tiktok: 'TikTok',
  facebook: 'Facebook',
};

export const INTERACTION_KINDS = ['like', 'comment', 'share'] as const;
export type InteractionKind = (typeof INTERACTION_KINDS)[number];

export const INTERACTION_KIND_LABELS: Readonly<Record<InteractionKind, string>> = {
  like: 'Suka',
  comment: 'Komentar',
  share: 'Bagikan',
};

export const MAX_POST_LABEL_LENGTH = 120;
export const MAX_POST_URL_LENGTH = 500;
/** An exported list longer than this is a wrong file, not a post's interactions. */
export const MAX_IMPORT_ROWS = 20000;

export function isSocialPlatform(value: unknown): value is SocialPlatform {
  return typeof value === 'string' && (SOCIAL_PLATFORMS as readonly string[]).includes(value);
}

export function isInteractionKind(value: unknown): value is InteractionKind {
  return typeof value === 'string' && (INTERACTION_KINDS as readonly string[]).includes(value);
}

/** Path segments that are pages of a platform, not accounts. */
const NON_ACCOUNT_SEGMENTS = new Set([
  'p', 'reel', 'reels', 'explore', 'stories', 'accounts', 'direct', 'video', 'videos',
  'watch', 'share', 'sharer', 'groups', 'pages', 'people', 'photo', 'posts', 'permalink.php',
  'profile.php',
]);

/**
 * The comparable form of an account name: what a Loyalis typed in the form and
 * what an exported list holds both reduce to the same text. Handles are not
 * case-sensitive and may arrive as `@name`, a profile link or `name`; a
 * Facebook profile that has no name is kept by its number (`id:123`). Returns
 * an empty string for anything that cannot be an account.
 */
export function normalizeSocialHandle(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  let text = raw.trim();
  if (!text) return '';

  if (/^(https?:\/\/|www\.|[a-z0-9-]+\.(com|id|me|link)\/)/i.test(text)) {
    let url: URL;
    try {
      url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
    } catch {
      return '';
    }
    const profileId = url.pathname.toLowerCase().endsWith('profile.php')
      ? url.searchParams.get('id')?.trim()
      : '';
    if (profileId) return /^\d+$/.test(profileId) ? `id:${profileId}` : '';
    // The account is always the first path segment. A link to a post, a reel
    // or a Facebook `/share/…` link carries a token there, which names nothing.
    let segment = '';
    try {
      segment = decodeURIComponent(url.pathname.split('/').find(Boolean) ?? '').trim();
    } catch {
      return '';
    }
    if (!segment || NON_ACCOUNT_SEGMENTS.has(segment.toLowerCase())) return '';
    text = segment;
  }

  text = text.replace(/^@+/, '').replace(/\s+/g, ' ').trim().toLowerCase();
  return text;
}

const HANDLE_HEADERS = new Set([
  'handle', 'username', 'user name', 'user', 'akun', 'nama akun', 'nama pengguna', 'account',
]);

/** Splits one line of a CSV, honouring double quotes. */
function splitCsvLine(line: string, delimiter: string): string[] {
  const cells: string[] = [];
  let cell = '';
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (quoted) {
      if (char === '"' && line[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        cell += char;
      }
    } else if (char === '"') {
      quoted = true;
    } else if (char === delimiter) {
      cells.push(cell);
      cell = '';
    } else {
      cell += char;
    }
  }
  cells.push(cell);
  return cells.map((value) => value.trim());
}

function detectDelimiter(line: string): string {
  const counts = [',', ';', '\t'].map((delimiter) => ({
    delimiter,
    count: line.split(delimiter).length - 1,
  }));
  counts.sort((a, b) => b.count - a.count);
  return counts[0].count > 0 ? counts[0].delimiter : ',';
}

/**
 * The account names in an exported list. Accepts the one-column file the
 * browser export writes (`handle` header or none), a spreadsheet with a
 * `username`/`handle`/`akun` column among others, or names pasted one per line.
 * Returns them as written, in file order and with repeats; matching normalizes.
 */
export function parseHandleList(text: unknown): string[] {
  if (typeof text !== 'string') return [];
  const lines = text
    .replace(/^﻿/, '')
    .split(/\r\n|\r|\n/)
    .filter((line) => line.trim() !== '');
  if (lines.length === 0) return [];

  const delimiter = detectDelimiter(lines[0]);
  const rows = lines.map((line) => splitCsvLine(line, delimiter));
  const headerIndex = rows[0].findIndex((cell) => HANDLE_HEADERS.has(cell.trim().toLowerCase()));
  const column = headerIndex >= 0 ? headerIndex : 0;
  const dataRows = headerIndex >= 0 ? rows.slice(1) : rows;
  return dataRows.map((row) => (row[column] ?? '').trim()).filter(Boolean);
}

export interface HandleRegistration {
  employeeId: string;
  /** What the Loyalis wrote in the form, link or `@name` included. */
  handle: string;
}

export interface HandleIndex {
  /** Normalized handle to the one Loyalis who registered it. */
  owners: ReadonlyMap<string, string>;
  /** Handles two or more Loyalis registered; they credit nobody. */
  shared: ReadonlyMap<string, readonly string[]>;
}

/** Looks each registered handle up by its normalized form. */
export function buildHandleIndex(registrations: readonly HandleRegistration[]): HandleIndex {
  const claims = new Map<string, Set<string>>();
  for (const { employeeId, handle } of registrations) {
    const key = normalizeSocialHandle(handle);
    if (!key || !employeeId) continue;
    const owners = claims.get(key) ?? new Set<string>();
    owners.add(employeeId);
    claims.set(key, owners);
  }
  const owners = new Map<string, string>();
  const shared = new Map<string, readonly string[]>();
  for (const [key, ids] of claims) {
    if (ids.size === 1) owners.set(key, [...ids][0]);
    else shared.set(key, [...ids].sort());
  }
  return { owners, shared };
}

export interface InteractionMatch {
  /** Rows in the list, repeats included. */
  rows: number;
  /** Different accounts in the list. */
  accounts: number;
  /** Loyalis found in the list, each once. */
  employeeIds: string[];
  /** Accounts nobody registered. Shown once, never stored. */
  unmatched: string[];
  /** Accounts registered by more than one Loyalis, so credited to none. */
  ambiguous: string[];
}

/** Matches one exported list against the registered handles of a platform. */
export function matchInteractionList(
  rawHandles: readonly string[],
  index: HandleIndex,
): InteractionMatch {
  const seen = new Set<string>();
  const employeeIds = new Set<string>();
  const unmatched: string[] = [];
  const ambiguous: string[] = [];
  let rows = 0;
  for (const raw of rawHandles) {
    const key = normalizeSocialHandle(raw);
    if (!key) continue;
    rows += 1;
    if (seen.has(key)) continue;
    seen.add(key);
    const owner = index.owners.get(key);
    if (owner) employeeIds.add(owner);
    else if (index.shared.has(key)) ambiguous.push(key);
    else unmatched.push(key);
  }
  return {
    rows,
    accounts: seen.size,
    employeeIds: [...employeeIds].sort(),
    unmatched,
    ambiguous,
  };
}

export interface SocialPostFields {
  platform: SocialPlatform;
  label: string;
  url: string;
  /** `YYYY-MM-DD`, the day the post went up. */
  postedOn: string;
}

function isRealDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** The `YYYY-MM` month a post belongs to. */
export function periodOfPost(postedOn: string): string {
  return postedOn.slice(0, 7);
}

export function isPeriodToken(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(value);
}

/** Throws a plain `Error` with a user-facing message when the fields are not usable. */
export function validateSocialPostFields(raw: unknown, today: string): SocialPostFields {
  const input = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  if (!isSocialPlatform(input.platform)) throw new Error('Pilih platform postingan.');

  const label = typeof input.label === 'string' ? input.label.trim() : '';
  if (!label) throw new Error('Judul postingan wajib diisi.');
  if (label.length > MAX_POST_LABEL_LENGTH) {
    throw new Error(`Judul postingan maksimal ${MAX_POST_LABEL_LENGTH} karakter.`);
  }

  const url = typeof input.url === 'string' ? input.url.trim() : '';
  if (url) {
    if (url.length > MAX_POST_URL_LENGTH) throw new Error('Tautan postingan terlalu panjang.');
    if (!/^https?:\/\/\S+$/i.test(url)) throw new Error('Tautan postingan harus diawali http:// atau https://.');
  }

  const postedOn = typeof input.postedOn === 'string' ? input.postedOn.trim() : '';
  if (!isRealDate(postedOn)) throw new Error('Tanggal tayang tidak valid.');
  if (postedOn > today) throw new Error('Tanggal tayang tidak boleh setelah hari ini.');

  return { platform: input.platform, label, url, postedOn };
}

/** Throws a plain `Error` when an import request is not usable. */
export function validateInteractionImport(raw: unknown): { kind: InteractionKind; handles: string[] } {
  const input = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  if (!isInteractionKind(input.kind)) throw new Error('Pilih jenis interaksi.');
  const handles = parseHandleList(input.text);
  if (handles.length === 0) throw new Error('Daftar akun kosong. Pilih berkas atau tempel nama akun.');
  if (handles.length > MAX_IMPORT_ROWS) {
    throw new Error(`Daftar terlalu panjang (maksimal ${MAX_IMPORT_ROWS} baris). Pastikan berkasnya benar.`);
  }
  return { kind: input.kind, handles };
}

/** What a post holds for one kind once HuMas has imported it. */
export interface ImportedInteraction {
  /** Loyalis found in the list. */
  employeeIds: string[];
  rows: number;
  accounts: number;
  unmatched: number;
  ambiguous: number;
  importedAt: string;
}

export interface SocialPostView extends SocialPostFields {
  id: string;
  period: string;
  imported: Partial<Record<InteractionKind, ImportedInteraction>>;
}

/** What `/api/social-interactions/posts/{id}/interactions` answers after an import. */
export interface ImportOutcome {
  post: SocialPostView;
  kind: InteractionKind;
  rows: number;
  accounts: number;
  /** Loyalis found in the list. */
  matched: number;
  unmatchedCount: number;
  /** Some accounts nobody registered, for HuMas to eyeball typos. Never stored. */
  unmatched: string[];
  ambiguous: string[];
}

export interface ReportLoyalis {
  id: string;
  name: string;
  /** Platforms this Loyalis has registered a handle for. */
  registered: Record<SocialPlatform, boolean>;
}

export interface PlatformTally {
  engaged: number;
  total: number;
}

export interface LoyalisReportRow {
  employeeId: string;
  name: string;
  registered: Record<SocialPlatform, boolean>;
  /** Posts this Loyalis took part in. */
  engaged: number;
  /** Posts that count this month. */
  total: number;
  percent: number;
  byPlatform: Record<SocialPlatform, PlatformTally>;
}

export interface IncompletePost {
  post: SocialPostView;
  /** Required kinds the post has no list for yet. */
  missing: InteractionKind[];
}

export interface InteractionReport {
  /** Posts that have every required kind imported, so they count. */
  counted: SocialPostView[];
  /** Posts still missing a required list: not counted for anyone. */
  incomplete: IncompletePost[];
  rows: LoyalisReportRow[];
}

function emptyTallies(): Record<SocialPlatform, PlatformTally> {
  return {
    instagram: { engaged: 0, total: 0 },
    tiktok: { engaged: 0, total: 0 },
    facebook: { engaged: 0, total: 0 },
  };
}

/**
 * The lists a post must have before it counts. Instagram likes cannot be
 * imported automatically and the browser list is partial, so Instagram posts
 * count on comments alone; other platforms use the kinds HuMas ticked.
 */
export function requiredKindsFor(
  platform: SocialPlatform,
  selected: readonly InteractionKind[],
): InteractionKind[] {
  if (platform === 'instagram') return ['comment'];
  return INTERACTION_KINDS.filter((kind) => selected.includes(kind));
}

/**
 * A Loyalis took part in a post when they appear in every list that post
 * requires. A post missing one of those lists is left out of everyone's total
 * rather than counted against them.
 */
export function buildInteractionReport(input: {
  posts: readonly SocialPostView[];
  loyalis: readonly ReportLoyalis[];
  requiredKinds: readonly InteractionKind[];
}): InteractionReport {
  if (!INTERACTION_KINDS.some((kind) => input.requiredKinds.includes(kind))) {
    throw new Error('Pilih minimal satu jenis interaksi.');
  }

  const counted: SocialPostView[] = [];
  const incomplete: IncompletePost[] = [];
  const participants = new Map<string, Set<string>>();
  for (const post of input.posts) {
    const required = requiredKindsFor(post.platform, input.requiredKinds);
    const missing = required.filter((kind) => !post.imported[kind]);
    if (missing.length > 0) {
      incomplete.push({ post, missing });
      continue;
    }
    counted.push(post);
    // In every required list: start from the first and keep who is in the rest.
    const [first, ...rest] = required;
    let engagedInPost = new Set<string>(post.imported[first]?.employeeIds ?? []);
    for (const kind of rest) {
      const ids = new Set<string>(post.imported[kind]?.employeeIds ?? []);
      engagedInPost = new Set([...engagedInPost].filter((id) => ids.has(id)));
    }
    participants.set(post.id, engagedInPost);
  }

  const rows = input.loyalis.map<LoyalisReportRow>((person) => {
    const byPlatform = emptyTallies();
    let engaged = 0;
    for (const post of counted) {
      byPlatform[post.platform].total += 1;
      if (participants.get(post.id)?.has(person.id)) {
        engaged += 1;
        byPlatform[post.platform].engaged += 1;
      }
    }
    const total = counted.length;
    return {
      employeeId: person.id,
      name: person.name,
      registered: person.registered,
      engaged,
      total,
      percent: total > 0 ? Math.round((engaged / total) * 1000) / 10 : 0,
      byPlatform,
    };
  });

  rows.sort((a, b) =>
    b.engaged - a.engaged || a.name.localeCompare(b.name, 'id'));
  incomplete.sort((a, b) => a.post.postedOn.localeCompare(b.post.postedOn));
  counted.sort((a, b) => a.postedOn.localeCompare(b.postedOn));
  return { counted, incomplete, rows };
}

/**
 * Whether someone took part in enough of the month's posts. Compared as exact
 * fractions, so 79.96% never rounds up to a threshold of 80%. Nobody is
 * consistent in a month with no counted post.
 */
export function meetsConsistency(engaged: number, total: number, thresholdPercent: number): boolean {
  if (total <= 0) return false;
  return engaged * 100 >= thresholdPercent * total;
}

export type ConsistencyStatus = 'consistent' | 'inconsistent' | 'incomplete';

/**
 * `incomplete` flags a Loyalis who has not registered a handle on a platform
 * that has counted posts, so a missing form is never mistaken for not
 * taking part.
 */
export function consistencyStatus(row: LoyalisReportRow, thresholdPercent: number): ConsistencyStatus {
  if (meetsConsistency(row.engaged, row.total, thresholdPercent)) return 'consistent';
  const lacksHandle = SOCIAL_PLATFORMS.some(
    (platform) => row.byPlatform[platform].total > 0 && !row.registered[platform],
  );
  return lacksHandle ? 'incomplete' : 'inconsistent';
}
