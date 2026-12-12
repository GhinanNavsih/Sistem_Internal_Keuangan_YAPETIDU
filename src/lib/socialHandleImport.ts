/**
 * Turns the answers of the Google Form every Loyalis fills in ("Pendataan Akun
 * Media Sosial Tendik") into one registered handle per platform per Loyalis,
 * for `LoyalisSocialHandles` (see `docs/features/social-interactions.md`).
 *
 * People fill the form by hand, so the rules here are about not trusting it
 * blindly: a typed handle that disagrees with the profile link loses to the
 * link, a link in the wrong column is still a link, "tidak punya" is not an
 * account, and a Facebook `/share/…` link names nobody. Firebase-free and
 * unit-tested; the script that reads the workbook and writes Firestore is
 * `scripts/importLoyalisSocialHandles.ts`.
 */
import { normalizeName, MANUAL_OVERRIDES } from '@/lib/payroll/employeeNames';
import { matchRekapNames, type RekapMatchMethod } from '@/lib/payroll/bonusTriwulanSeed';
import {
  buildHandleIndex,
  normalizeSocialHandle,
  SOCIAL_PLATFORMS,
  type SocialPlatform,
} from '@/lib/socialInteractions';

export interface FormResponse {
  /** Row in the workbook (1-based, header is row 1), for messages. */
  line: number;
  /** Google's timestamp as a spreadsheet serial; later answers win. */
  timestamp: number;
  name: string;
  satker: string;
  instagramHandle: string;
  instagramLink: string;
  facebookName: string;
  facebookLink: string;
  tiktokName: string;
  tiktokLink: string;
}

const COLUMN_TITLES: Record<Exclude<keyof FormResponse, 'line' | 'timestamp'> | 'timestamp', string> = {
  timestamp: 'timestamp',
  name: 'nama',
  satker: 'satker',
  instagramHandle: 'akun instagram',
  instagramLink: 'link profil instagram',
  facebookName: 'nama akun facebook',
  facebookLink: 'link profil facebook',
  tiktokName: 'nama akun tiktok',
  tiktokLink: 'link profil tiktok',
};

/** Reads the response sheet by its column titles, whatever their order. */
export function parseFormResponses(
  grid: readonly (readonly unknown[])[],
): { responses: FormResponse[] } | { error: string } {
  const header = (grid[0] ?? []).map((cell) => String(cell ?? '').trim().toLowerCase().replace(/ 1$/, '').replace(/^nama lengkap$/, 'nama'));
  const column = (title: string) => header.indexOf(title);
  for (const title of Object.values(COLUMN_TITLES)) {
    if (column(title) < 0) return { error: `Kolom "${title}" tidak ditemukan pada baris judul.` };
  }
  const text = (row: readonly unknown[], title: string) => String(row[column(title)] ?? '').trim();

  const responses: FormResponse[] = [];
  grid.slice(1).forEach((row, index) => {
    const name = text(row, COLUMN_TITLES.name);
    if (!name) return;
    const timestamp = Number(row[column(COLUMN_TITLES.timestamp)]);
    responses.push({
      line: index + 2,
      timestamp: Number.isFinite(timestamp) ? timestamp : 0,
      name,
      satker: text(row, COLUMN_TITLES.satker),
      instagramHandle: text(row, COLUMN_TITLES.instagramHandle),
      instagramLink: text(row, COLUMN_TITLES.instagramLink),
      facebookName: text(row, COLUMN_TITLES.facebookName),
      facebookLink: text(row, COLUMN_TITLES.facebookLink),
      tiktokName: text(row, COLUMN_TITLES.tiktokName),
      tiktokLink: text(row, COLUMN_TITLES.tiktokLink),
    });
  });
  return { responses };
}

/** What people type when they have no account. */
const NO_ACCOUNT = /^(0|[-–—.]+|tidak\s+(punya|ada|memiliki)|belum\s+(punya|ada|memiliki)|n\/?a|none|null|kosong)$/i;

function cleanCell(value: string): string {
  const text = value.trim();
  return NO_ACCOUNT.test(text) ? '' : text;
}

const LOOKS_LIKE_EMAIL = /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i;
const INSTAGRAM_HANDLE = /^[a-z0-9._]{1,30}$/;
const TIKTOK_HANDLE = /^[a-z0-9._]{2,24}$/;

export interface ResolvedHandles {
  instagram: string;
  tiktok: string;
  /** The Facebook display name (what exported lists show), or a username link when there is no name. */
  facebook: string;
  /** Things worth a person's eye: a typed handle the link overruled, a value that was dropped. */
  notes: string[];
}

/** The cells of one answer that point at each platform, even when typed in another column. */
function linksByPlatform(response: FormResponse): Record<SocialPlatform, string[]> {
  const found: Record<SocialPlatform, string[]> = { instagram: [], tiktok: [], facebook: [] };
  const cells: Array<[SocialPlatform, string]> = [
    ['instagram', response.instagramHandle],
    ['instagram', response.instagramLink],
    ['facebook', response.facebookName],
    ['facebook', response.facebookLink],
    ['tiktok', response.tiktokName],
    ['tiktok', response.tiktokLink],
  ];
  for (const [column, raw] of cells) {
    const value = cleanCell(raw);
    if (!value) continue;
    if (/tiktok\.com/i.test(value)) found.tiktok.push(value);
    else if (/instagram\.com/i.test(value)) found.instagram.push(value);
    else if (/(facebook|fb)\.com|fb\.me/i.test(value)) found.facebook.push(value);
    else if (column === 'tiktok' && value === cleanCell(response.tiktokLink)) found.tiktok.push(value);
  }
  return found;
}

/**
 * One registered handle per platform from one answer. A profile link wins over
 * a typed name because people copy it from the profile; the typed value only
 * stands when there is no usable link, and only if it could be a handle.
 */
export function resolveHandles(response: FormResponse): ResolvedHandles {
  const notes: string[] = [];
  const links = linksByPlatform(response);
  const firstUser = (platform: SocialPlatform) =>
    links[platform].map((link) => normalizeSocialHandle(link)).find((user) => user && !user.startsWith('id:')) ?? '';

  // Instagram: "Akun Instagram" is a handle field, so a disagreement is worth showing.
  const typedInstagram = cleanCell(response.instagramHandle);
  const typedInstagramKey = /instagram\.com/i.test(typedInstagram) ? '' : normalizeSocialHandle(typedInstagram);
  const instagramUser = firstUser('instagram');
  let instagram = '';
  if (instagramUser) {
    instagram = instagramUser;
    if (INSTAGRAM_HANDLE.test(typedInstagramKey) && typedInstagramKey !== instagramUser) {
      notes.push(`Instagram: ditulis "${typedInstagram}", tautan "${instagramUser}"; memakai tautan.`);
    }
  } else if (INSTAGRAM_HANDLE.test(typedInstagramKey)) {
    instagram = typedInstagramKey;
  } else if (typedInstagram) {
    notes.push(`Instagram: "${typedInstagram}" bukan handle yang sah dan tidak ada tautan; dilewati.`);
  }

  // TikTok: "Nama Akun" is usually a display name, so only the link is trusted over it.
  const typedTiktok = cleanCell(response.tiktokName);
  const typedTiktokKey = /tiktok\.com/i.test(typedTiktok) ? '' : normalizeSocialHandle(typedTiktok);
  const tiktokUser = firstUser('tiktok');
  let tiktok = '';
  if (tiktokUser) {
    tiktok = tiktokUser;
  } else if (TIKTOK_HANDLE.test(typedTiktokKey)) {
    tiktok = typedTiktokKey;
  } else if (typedTiktok) {
    notes.push(`TikTok: "${typedTiktok}" bukan handle yang sah dan tidak ada tautan; dilewati.`);
  }

  // Facebook: exported lists show display names, so the name is what can match.
  const typedFacebook = cleanCell(response.facebookName);
  let facebook = '';
  if (/(tiktok|instagram)\.com/i.test(typedFacebook)) {
    // A link to another platform in this column was already read as that platform's.
  } else if (typedFacebook && /(facebook|fb)\.com|fb\.me/i.test(typedFacebook)) {
    facebook = normalizeSocialHandle(typedFacebook);
  } else if (typedFacebook && LOOKS_LIKE_EMAIL.test(typedFacebook)) {
    notes.push(`Facebook: "${typedFacebook}" adalah email, bukan nama akun; dilewati.`);
  } else if (typedFacebook) {
    facebook = normalizeSocialHandle(typedFacebook);
  }
  if (!facebook) facebook = firstUser('facebook');
  if (!facebook && links.facebook.length > 0) {
    notes.push('Facebook: hanya tautan /share/ tanpa nama akun, tidak bisa dicocokkan.');
  }

  return { instagram, tiktok, facebook, notes };
}

export interface RosterEntry {
  employeeId: string;
  employeeName: string;
}

export interface PlanEntry extends ResolvedHandles {
  employeeId: string;
  employeeName: string;
  method: RekapMatchMethod;
  /** Workbook rows this person answered on (later ones override earlier ones). */
  lines: number[];
  formName: string;
  satker: string;
}

export interface UnmatchedAnswer {
  lines: number[];
  formName: string;
  satker: string;
  note: string;
  /** Nearest roster names, to settle with a `--map` entry. */
  suggestions: Array<{ employeeId: string; employeeName: string }>;
}

export interface SharedHandle {
  platform: SocialPlatform;
  handle: string;
  employeeNames: string[];
}

export interface HandleImportPlan {
  entries: PlanEntry[];
  unmatched: UnmatchedAnswer[];
  /** A handle two matched Loyalis both registered; it would credit neither. */
  shared: SharedHandle[];
}

/** The workbook name settled to the one used on the roster, where the repo knows it. */
function rosterSpelling(name: string): string {
  return MANUAL_OVERRIDES[name] ?? MANUAL_OVERRIDES[name.trim()] ?? name;
}

/**
 * Matches each person who answered to the roster and merges their answers
 * (a Loyalis may submit twice; the latest answer wins per platform, an earlier
 * one fills what the later left empty). Only exact, shortened and
 * hand-settled (`overrides`) name matches are used: a typo-sized "fuzzy" match
 * decides who gets credited, so it is left for a person to confirm.
 */
export function planHandleImport(
  responses: readonly FormResponse[],
  roster: readonly RosterEntry[],
  overrides: Readonly<Record<string, string | null>> = {},
): HandleImportPlan {
  const groups = new Map<string, FormResponse[]>();
  for (const response of responses) {
    const overrideId = overrides[response.name];
    const confirmedName = overrideId ? roster.find((person) => person.employeeId === overrideId)?.employeeName : undefined;
    const key = normalizeName(confirmedName ?? rosterSpelling(response.name));
    groups.set(key, [...(groups.get(key) ?? []), response]);
  }
  const people = [...groups.values()].map((group) =>
    [...group].sort((a, b) => a.timestamp - b.timestamp || a.line - b.line));

  const matches = matchRekapNames(
    people.map((group) => ({
      line: group[group.length - 1].line,
      name: Object.prototype.hasOwnProperty.call(overrides, group[group.length - 1].name)
        ? group[group.length - 1].name
        : rosterSpelling(group[group.length - 1].name),
      attended: 0,
    })),
    roster,
    overrides,
  );

  const entries: PlanEntry[] = [];
  const unmatched: UnmatchedAnswer[] = [];
  matches.forEach((match, index) => {
    const group = people[index];
    const latest = group[group.length - 1];
    const lines = group.map((response) => response.line);
    const confirmed = match.employeeId && match.method && match.method !== 'fuzzy';
    if (!confirmed) {
      unmatched.push({
        lines,
        formName: latest.name,
        satker: latest.satker,
        note: match.method === 'fuzzy'
          ? `Mirip ${match.employeeName}, perlu dikonfirmasi lewat --map.`
          : match.note,
        suggestions: match.method === 'fuzzy' && match.employeeId
          ? [{ employeeId: match.employeeId, employeeName: match.employeeName ?? '' }]
          : match.suggestions.map(({ employeeId, employeeName }) => ({ employeeId, employeeName })),
      });
      return;
    }

    const merged: ResolvedHandles = { instagram: '', tiktok: '', facebook: '', notes: [] };
    for (const response of group) {
      const resolved = resolveHandles(response);
      for (const platform of SOCIAL_PLATFORMS) {
        if (resolved[platform]) merged[platform] = resolved[platform];
      }
      merged.notes = resolved.notes;
    }
    if (group.length > 1) merged.notes.push(`${group.length} jawaban (baris ${lines.join(', ')}); jawaban terakhir dipakai.`);
    entries.push({
      ...merged,
      employeeId: match.employeeId as string,
      employeeName: match.employeeName ?? '',
      method: match.method as RekapMatchMethod,
      lines,
      formName: latest.name,
      satker: latest.satker,
    });
  });

  const shared: SharedHandle[] = [];
  for (const platform of SOCIAL_PLATFORMS) {
    const index = buildHandleIndex(
      entries.map((entry) => ({ employeeId: entry.employeeId, handle: entry[platform] })),
    );
    for (const [handle, ids] of index.shared) {
      shared.push({
        platform,
        handle,
        employeeNames: ids.map((id) => entries.find((entry) => entry.employeeId === id)?.employeeName ?? id),
      });
    }
  }
  return { entries, unmatched, shared };
}
