/**
 * The pages a Kepala SatKer account may open, and which of them Super Admin has
 * switched on for one account (`users/{uid}.allowedPages`, set on the Master
 * Kepala SatKer view of /dashboard/users). The route guard, both Sidebar menus,
 * the uraian tabs, the landing page and the page APIs all read this one list,
 * so a page is either reachable everywhere or nowhere.
 *
 * An account with no `allowedPages` may open every page of its role, which is
 * how every account worked before; saving all pages ticked deletes the field
 * again, so such an account also gets pages added to its role later.
 *
 * Firebase-free: shared by the client, the server and the tests.
 */
import { isDriverJourneySimulationPath, DRIVER_JOURNEY_SIMULATION_PATH } from './driverJourneySimulation';
import { hasSatkerHeadLoyalisAccess, normalizeUserRole } from './payroll/roles';
import { isSocialInteractionPath, SOCIAL_INTERACTION_PATH } from './socialInteractions';
import { isSuratMenyuratPath, SURAT_MENYURAT_PATH } from './surat-menyurat/constants';
import { isVenueManagementPath, VENUE_MANAGEMENT_PATH } from './venueManagement';
import { isVenueReservationPath, VENUE_RESERVATION_PATH } from './venueReservation';

export type SatkerHeadRole = 'satker_head' | 'satker_head_loyalis';

export const SATKER_HEAD_ROLES: readonly SatkerHeadRole[] = ['satker_head', 'satker_head_loyalis'];

export function isSatkerHeadRole(role: unknown): role is SatkerHeadRole {
  return role === 'satker_head' || role === 'satker_head_loyalis';
}

export const SATKER_HEAD_PAGE_KEYS = [
  // Kepala SatKer Loyalis
  'vakasi_karyawan',
  'kegiatan_satker',
  'keuangan_satker',
  'surat_menyurat',
  'reservasi_ruang',
  'simulasi_perjalanan',
  'interaksi_sosmed',
  // Kepala SatKer Pekarya
  'review_kegiatan',
  'rekap_uraian',
  'presensi_pekarya',
  'kondisi_fasilitas',
  'pre_otorisasi',
  'kelola_reservasi',
] as const;

export type SatkerHeadPageKey = (typeof SATKER_HEAD_PAGE_KEYS)[number];

export interface SatkerHeadPage {
  key: SatkerHeadPageKey;
  role: SatkerHeadRole;
  label: string;
  /** Where the account lands when this is its first allowed page. */
  homePath: string;
  /** The uraian layout tabs (`activeTab` ids) that belong to this page. */
  uraianTabs: readonly string[];
  /**
   * The page also needs one of these job categories before it shows in the
   * menu or serves as the landing page. The tick alone does not grant the
   * category; it is still set on the account itself.
   */
  requiresAnyCategory?: readonly string[];
  matches: (pathname: string) => boolean;
}

const URAIAN_PATH = '/dashboard/payroll/uraian';

function underPath(base: string) {
  return (pathname: string) => pathname === base || pathname.startsWith(`${base}/`);
}

/**
 * In landing order: an account lands on the first page it may open. The first
 * page of each role is the landing page every account had before.
 */
export const SATKER_HEAD_PAGES: readonly SatkerHeadPage[] = [
  {
    key: 'vakasi_karyawan',
    role: 'satker_head_loyalis',
    label: 'Vakasi Tambahan (Karyawan)',
    homePath: `${URAIAN_PATH}/vakasi-karyawan`,
    uraianTabs: ['vakasi_karyawan'],
    matches: underPath(`${URAIAN_PATH}/vakasi-karyawan`),
  },
  {
    key: 'kegiatan_satker',
    role: 'satker_head_loyalis',
    label: 'Kegiatan SatKer',
    homePath: `${URAIAN_PATH}/kegiatan-satker`,
    uraianTabs: ['kegiatan_satker'],
    matches: underPath(`${URAIAN_PATH}/kegiatan-satker`),
  },
  {
    key: 'keuangan_satker',
    role: 'satker_head_loyalis',
    label: 'Keuangan SatKer',
    homePath: '/dashboard/satker-finance',
    uraianTabs: [],
    matches: (pathname) => pathname === '/dashboard/satker-finance',
  },
  {
    key: 'surat_menyurat',
    role: 'satker_head_loyalis',
    label: 'Surat-Menyurat',
    homePath: SURAT_MENYURAT_PATH,
    uraianTabs: [],
    matches: isSuratMenyuratPath,
  },
  {
    key: 'reservasi_ruang',
    role: 'satker_head_loyalis',
    label: 'Reservasi Ruang',
    homePath: VENUE_RESERVATION_PATH,
    uraianTabs: [],
    matches: isVenueReservationPath,
  },
  {
    key: 'simulasi_perjalanan',
    role: 'satker_head_loyalis',
    label: 'Simulasi Perjalanan',
    homePath: DRIVER_JOURNEY_SIMULATION_PATH,
    uraianTabs: ['simulasi_perjalanan'],
    matches: isDriverJourneySimulationPath,
  },
  {
    key: 'interaksi_sosmed',
    role: 'satker_head_loyalis',
    label: 'Interaksi Sosmed',
    homePath: SOCIAL_INTERACTION_PATH,
    uraianTabs: [],
    matches: isSocialInteractionPath,
  },
  {
    key: 'review_kegiatan',
    role: 'satker_head',
    label: 'Review Kegiatan',
    homePath: '/dashboard/payroll/activity-review',
    uraianTabs: [],
    // The review page sends a head without one of these to the uraian pages.
    requiresAnyCategory: ['KEBERSIHAN', 'TEKNISI', 'SOPIR', 'KEBERSIHAN_PONTI', 'SATPAM'],
    // The Pekarya dashboard has no menu link of its own; it belongs with the review.
    matches: (pathname) =>
      pathname === '/dashboard/payroll/activity-review' ||
      underPath('/dashboard/payroll/pekarya-dashboard')(pathname),
  },
  {
    key: 'rekap_uraian',
    role: 'satker_head',
    label: 'Rekap Uraian',
    homePath: `${URAIAN_PATH}/rekap-pekarya`,
    // Kegiatan SPJ has no menu link for Kepala SatKer Pekarya; it belongs with the rekap.
    uraianTabs: ['presensi', 'kegiatan_spj'],
    matches: (pathname) =>
      underPath(`${URAIAN_PATH}/rekap-pekarya`)(pathname) ||
      underPath(`${URAIAN_PATH}/spj-pekarya`)(pathname),
  },
  {
    key: 'presensi_pekarya',
    role: 'satker_head',
    label: 'Presensi Pekarya',
    homePath: `${URAIAN_PATH}/presensi-pekarya`,
    uraianTabs: ['presensi_pekarya'],
    matches: underPath(`${URAIAN_PATH}/presensi-pekarya`),
  },
  {
    key: 'kondisi_fasilitas',
    role: 'satker_head',
    label: 'Kondisi Fasilitas',
    homePath: '/dashboard/payroll/facility-reports',
    uraianTabs: [],
    requiresAnyCategory: ['KEBERSIHAN', 'TEKNISI'],
    matches: underPath('/dashboard/payroll/facility-reports'),
  },
  {
    key: 'pre_otorisasi',
    role: 'satker_head',
    label: 'Pre-Otorisasi',
    homePath: '/dashboard/payroll/driver-journeys',
    uraianTabs: [],
    requiresAnyCategory: ['SOPIR'],
    matches: underPath('/dashboard/payroll/driver-journeys'),
  },
  {
    key: 'kelola_reservasi',
    role: 'satker_head',
    label: 'Kelola Reservasi',
    homePath: VENUE_MANAGEMENT_PATH,
    uraianTabs: [],
    matches: isVenueManagementPath,
  },
];

const PAGE_BY_KEY = new Map(SATKER_HEAD_PAGES.map((page) => [page.key, page]));

export function getSatkerHeadPage(key: SatkerHeadPageKey): SatkerHeadPage {
  const page = PAGE_BY_KEY.get(key);
  if (!page) throw new Error(`Unknown Kepala SatKer page: ${key}`);
  return page;
}

export function satkerHeadPagesFor(role: unknown): SatkerHeadPage[] {
  return isSatkerHeadRole(role) ? SATKER_HEAD_PAGES.filter((page) => page.role === role) : [];
}

export interface SatkerHeadAccessProfile {
  role?: string | null;
  permittedCategories?: readonly string[] | null;
  allowedPages?: readonly string[] | null;
  satkerId?: string | null;
}

/**
 * The Kepala SatKer role whose page catalog governs this account, or null
 * when the account is neither a Kepala SatKer nor a SatKer-attached Loyalis.
 */
export function effectiveSatkerHeadRole(
  profile: Pick<SatkerHeadAccessProfile, 'role' | 'satkerId'> | null | undefined,
): SatkerHeadRole | null {
  if (!profile) return null;
  const role = normalizeUserRole(profile.role);
  if (role === 'satker_head') return 'satker_head';
  if (hasSatkerHeadLoyalisAccess(profile)) return 'satker_head_loyalis';
  return null;
}

/**
 * The pages this account may open, in landing order, or null when the role is
 * not a Kepala SatKer (nothing to narrow). No `allowedPages` means every page.
 */
export function allowedSatkerHeadPages(profile: SatkerHeadAccessProfile | null | undefined): SatkerHeadPage[] | null {
  const headRole = effectiveSatkerHeadRole(profile);
  if (!headRole) return null;
  const pages = satkerHeadPagesFor(headRole);
  if (!Array.isArray(profile?.allowedPages)) return pages;
  const ticked = new Set(profile.allowedPages);
  return pages.filter((page) => ticked.has(page.key));
}

/** True for every role that is not a Kepala SatKer, and for a head with the page ticked. */
export function canOpenSatkerHeadPage(
  profile: SatkerHeadAccessProfile | null | undefined,
  key: SatkerHeadPageKey,
): boolean {
  const pages = allowedSatkerHeadPages(profile);
  return pages === null || pages.some((page) => page.key === key);
}

function hasAnyCategory(profile: SatkerHeadAccessProfile, categories: readonly string[] | undefined): boolean {
  if (!categories) return true;
  const own = new Set((profile.permittedCategories || []).map((item) => item.trim().toUpperCase()));
  return categories.some((category) => own.has(category));
}

/** Ticked and, where the page needs one, holding a matching job category: what the menu shows. */
export function visibleSatkerHeadPages(profile: SatkerHeadAccessProfile | null | undefined): SatkerHeadPage[] | null {
  const pages = allowedSatkerHeadPages(profile);
  if (!pages || !profile) return pages;
  return pages.filter((page) => hasAnyCategory(profile, page.requiresAnyCategory));
}

/**
 * Whether a Kepala SatKer may be on this path. The bare uraian index is let
 * through because it only forwards to the first allowed uraian page.
 */
export function isSatkerHeadPathAllowed(
  profile: SatkerHeadAccessProfile | null | undefined,
  pathname: string,
): boolean {
  const pages = allowedSatkerHeadPages(profile);
  if (pages === null) return true;
  if (pathname === URAIAN_PATH) return true;
  return pages.some((page) => page.matches(pathname));
}

/** The uraian tabs this account may open, or null when the role is not a Kepala SatKer. */
export function allowedUraianTabs(profile: SatkerHeadAccessProfile | null | undefined): string[] | null {
  const pages = allowedSatkerHeadPages(profile);
  return pages === null ? null : pages.flatMap((page) => page.uraianTabs);
}

/** The first uraian page this account may open, or null when it may open none. */
export function firstAllowedUraianPage(profile: SatkerHeadAccessProfile | null | undefined): SatkerHeadPage | null {
  const pages = visibleSatkerHeadPages(profile) || [];
  return pages.find((page) => page.uraianTabs.length > 0) ?? null;
}

/**
 * Where a Kepala SatKer lands: the first page it may open that the menu also
 * shows, else the first page it may open at all. Every account has at least
 * one page, so this only falls back to the role's first page for a profile
 * that was written by hand.
 */
export function satkerHeadHomePath(profile: SatkerHeadAccessProfile): string {
  const visible = visibleSatkerHeadPages(profile);
  const allowed = allowedSatkerHeadPages(profile);
  const headRole = effectiveSatkerHeadRole(profile) ?? profile.role;
  const page = visible?.[0] || allowed?.[0] || satkerHeadPagesFor(headRole)[0];
  return page ? page.homePath : URAIAN_PATH;
}

export type AllowedPagesResult =
  | { ok: true; allowedPages: SatkerHeadPageKey[] | undefined }
  | { ok: false; error: string };

/**
 * Checks a page list sent for an account of this role. All pages ticked comes
 * back as `undefined`: the field is deleted, so the account also gets pages
 * added to its role later.
 */
export function validateAllowedPages(role: unknown, value: unknown): AllowedPagesResult {
  if (!isSatkerHeadRole(role)) {
    return { ok: false, error: 'Hak akses halaman hanya untuk akun Kepala SatKer.' };
  }
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    return { ok: false, error: 'Daftar halaman tidak valid.' };
  }
  const rolePages = satkerHeadPagesFor(role);
  const roleKeys = new Set<string>(rolePages.map((page) => page.key));
  const unknown = value.find((item) => !roleKeys.has(item));
  if (unknown) return { ok: false, error: `Halaman "${unknown}" bukan halaman peran ini.` };
  const picked = new Set(value as string[]);
  if (picked.size === 0) return { ok: false, error: 'Pilih minimal satu halaman.' };
  if (picked.size === rolePages.length) return { ok: true, allowedPages: undefined };
  return { ok: true, allowedPages: rolePages.filter((page) => picked.has(page.key)).map((page) => page.key) };
}

/** "5 dari 8 halaman" for the account list; null for roles without pages. */
export function satkerHeadPageSummary(profile: SatkerHeadAccessProfile): string | null {
  const pages = allowedSatkerHeadPages(profile);
  if (pages === null) return null;
  const total = satkerHeadPagesFor(effectiveSatkerHeadRole(profile)).length;
  return pages.length === total ? 'Semua halaman' : `${pages.length} dari ${total} halaman`;
}
