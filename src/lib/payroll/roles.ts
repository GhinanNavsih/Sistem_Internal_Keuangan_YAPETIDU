export const USER_ROLES = [
  'super_admin',
  'finance_verifier',
  'satker_head',
  'satker_head_loyalis',
  'satker_finance_admin',
  'rector_finance',
  'loyalis_admin',
  'honorer',
  'loyalis',
  'ketua_shift_satpam',
] as const;

export type UserRole = (typeof USER_ROLES)[number];

/**
 * Role ids retired when Employee Admin and PJ Presensi Loyalis were merged into
 * `loyalis_admin`. A profile still carrying one is read as `loyalis_admin`
 * until `npm run migrate:loyalis-admin-role -- --apply` rewrites it; the
 * Firestore and Storage rules accept them for the same transition. New
 * profiles can never be saved with one, because `isUserRole` rejects them.
 */
export const LEGACY_ROLE_ALIASES: Readonly<Record<string, UserRole>> = {
  employee_admin: 'loyalis_admin',
  loyalis_presence_admin: 'loyalis_admin',
};

export const SANTUNAN_REVIEW_PATH = '/dashboard/payroll/uraian/santunan';
export const ACTIVITY_REVIEW_PATH = '/dashboard/payroll/activity-review';

/**
 * Admin Karyawan (stored as `loyalis_admin`) keeps master data of Loyalis and
 * Pekarya employees and runs Loyalis presence: the monthly import/calculator,
 * presence corrections and Loyalis leave. It verifies BanSos ajuan, records
 * Senam Pagi (which decides Bonus Triwulan) and may also read Pekarya presence
 * (review stays with Kepala SatKer and Super Admin). These are the only pages
 * the role may open; the first is its home.
 */
export const LOYALIS_ADMIN_PATHS = [
  '/dashboard/employees',
  SANTUNAN_REVIEW_PATH,
  '/dashboard/santunan', // Legacy URL redirects to the uraian route.
  '/dashboard/payroll/uraian/presensi-loyalis-raw',
  '/dashboard/payroll/uraian/senam-pagi',
  '/dashboard/payroll/uraian/presensi-pekarya',
  '/dashboard/payroll/uraian/presence-corrections',
] as const;

export const LOYALIS_ADMIN_HOME_PATH = LOYALIS_ADMIN_PATHS[0];

export function isLoyalisAdminPath(pathname: string): boolean {
  return (LOYALIS_ADMIN_PATHS as readonly string[]).includes(pathname);
}

export const PAYROLL_HOME_PATH = '/dashboard/payroll';
export const PAYROLL_MASTER_PATH = `${PAYROLL_HOME_PATH}/master`;
export const PAYROLL_RECAP_PATH = `${PAYROLL_HOME_PATH}/uraian`;
export const ANNUAL_TAX_REPORT_PATH = '/dashboard/pajak-tahunan';

const FINANCE_DASHBOARD_PATHS = new Set([
  '/dashboard',
  '/dashboard/satker-finance',
  PAYROLL_HOME_PATH,
  PAYROLL_MASTER_PATH,
  LOYALIS_ADMIN_HOME_PATH,
  `${PAYROLL_HOME_PATH}/koperasi`,
  `${PAYROLL_HOME_PATH}/simpan-pinjam`, // Legacy redirect
  PAYROLL_RECAP_PATH,
  SANTUNAN_REVIEW_PATH,
  ACTIVITY_REVIEW_PATH,
  ANNUAL_TAX_REPORT_PATH,
  `${PAYROLL_RECAP_PATH}/kjm`,
  `${PAYROLL_RECAP_PATH}/kegiatan-satker`,
  `${PAYROLL_RECAP_PATH}/vakasi-karyawan`,
  `${PAYROLL_RECAP_PATH}/presensi-loyalis`, // Legacy redirect
  `${PAYROLL_RECAP_PATH}/presensi-loyalis-raw`,
  `${PAYROLL_RECAP_PATH}/presence-corrections`, // Legacy redirect
  `${PAYROLL_RECAP_PATH}/senam-pagi`,
  `${PAYROLL_RECAP_PATH}/presensi-pekarya`,
  `${PAYROLL_RECAP_PATH}/rekap-pekarya`,
  `${PAYROLL_RECAP_PATH}/spj-pekarya`,
]);

export function isFinanceDashboardPath(pathname: string): boolean {
  return FINANCE_DASHBOARD_PATHS.has(pathname.replace(/\/$/, ''));
}

export function canReadAllSatkerFinance(role: unknown): boolean {
  return role === 'super_admin' || role === 'rector_finance' || role === 'finance_verifier';
}

// Badan Keuangan records and corrects every SatKer's books without being on each unit's editor list.
export function canEditAllSatkerFinance(role: unknown): boolean {
  return role === 'super_admin' || role === 'finance_verifier';
}

export interface SatkerRoleProfile {
  role?: unknown;
  satkerId?: string | null;
}

/**
 * True for a dedicated Kepala SatKer Loyalis account, or a Karyawan Loyalis
 * account attached to a Master SatKer (`satkerId`).
 */
export function hasSatkerHeadLoyalisAccess(
  value: UserRole | SatkerRoleProfile | null | undefined,
): boolean {
  if (!value) return false;
  if (typeof value === 'string') return normalizeUserRole(value) === 'satker_head_loyalis';
  const role = normalizeUserRole(value.role);
  if (role === 'satker_head_loyalis') return true;
  return role === 'loyalis' && typeof value.satkerId === 'string' && value.satkerId.trim().length > 0;
}

function roleOf(value: UserRole | SatkerRoleProfile | null | undefined): UserRole | null {
  if (!value) return null;
  return normalizeUserRole(typeof value === 'string' ? value : value.role);
}

// Deleting a SatKer account: the Kepala SatKer Loyalis on that book, plus anyone who can edit every book.
export function canDeleteSatkerAccount(
  roleOrProfile: UserRole | SatkerRoleProfile | null | undefined,
  isEditorOfBook: boolean,
): boolean {
  const role = roleOf(roleOrProfile);
  return canEditAllSatkerFinance(role) || (hasSatkerHeadLoyalisAccess(roleOrProfile) && isEditorOfBook);
}

export const FINANCE_ROLES: readonly UserRole[] = [
  'super_admin',
  'finance_verifier',
];

/**
 * Who may open Pajak Tahunan and download the BPA1 files: the sealed final
 * slips carry every Loyalis's annual salary, so it stays with the payroll
 * roles. The page, the route guard, the menu and the API read this.
 */
export const ANNUAL_TAX_REPORT_ROLES: readonly UserRole[] = FINANCE_ROLES;

export function canExportAnnualTaxReport(role: unknown): boolean {
  return isUserRole(role) && ANNUAL_TAX_REPORT_ROLES.includes(role);
}

/**
 * Who may open Review Laporan Kegiatan (Pekarya activity reports and Satpam
 * duty shifts) and approve, decline or re-price them. Kepala SatKer Pekarya
 * acts only on its permitted categories. Deleting a report stays Super Admin
 * only. The page, the route guard, both menus and the review APIs read this.
 */
export const ACTIVITY_REVIEW_ROLES: readonly UserRole[] = [
  'super_admin',
  'finance_verifier',
  'satker_head',
];

/** Roles that see and review every blue-collar category and period on that page. */
export function canReviewAllActivityCategories(role: unknown): boolean {
  return role === 'super_admin' || role === 'finance_verifier';
}

/**
 * Who may edit an employee profile, and therefore trigger propagation of that
 * profile onto open-period payslips. The propagation route derives payroll
 * amounts server-side.
 */
export const EMPLOYEE_PROFILE_EDITOR_ROLES: readonly UserRole[] = [
  ...FINANCE_ROLES,
  'loyalis_admin',
];

export function canEditEmployeeProfiles(role: unknown): boolean {
  return isUserRole(role) && EMPLOYEE_PROFILE_EDITOR_ROLES.includes(role);
}

/**
 * Who may save an Uraian rekap or the Loyalis presence calculator, and can
 * therefore trigger propagation of those numbers onto draft slips. Mirrors the
 * Firestore rules for `UraianGaji` (finance roles plus the Satker heads).
 * Satker heads are additionally confined to their own permittedCategories by
 * the propagation route.
 */
export const URAIAN_EDITOR_ROLES: readonly UserRole[] = [
  'super_admin',
  'finance_verifier',
  'satker_head',
  'satker_head_loyalis',
];

export function canEditUraian(roleOrProfile: UserRole | SatkerRoleProfile | null | undefined): boolean {
  const role = roleOf(roleOrProfile);
  return (!!role && URAIAN_EDITOR_ROLES.includes(role)) || hasSatkerHeadLoyalisAccess(roleOrProfile);
}

/**
 * Who may reserve campus venues in SIMPEL UNIPDU from SAKU. Kepala SatKer
 * Loyalis books rooms and equipment for their events; Super Admin can test the
 * whole flow and act on every reservation made through SAKU. The route guard,
 * both navigation menus and the API all read this list, so they cannot drift.
 */
export const VENUE_RESERVATION_ROLES: readonly UserRole[] = [
  'super_admin',
  'satker_head_loyalis',
];

export function canReserveVenues(roleOrProfile: UserRole | SatkerRoleProfile | null | undefined): boolean {
  const role = roleOf(roleOrProfile);
  return (!!role && VENUE_RESERVATION_ROLES.includes(role)) || hasSatkerHeadLoyalisAccess(roleOrProfile);
}

/**
 * Who runs the venue bookings in SIMPEL UNIPDU from SAKU (Kelola Reservasi):
 * approve, reject, cancel and hand over, the work Biro Umum does in SIMPEL.
 * The page can still be switched off per Kepala SatKer account.
 */
export const VENUE_MANAGEMENT_ROLES: readonly UserRole[] = ['super_admin', 'satker_head'];

export function canManageVenues(roleOrProfile: UserRole | SatkerRoleProfile | null | undefined): boolean {
  const role = roleOf(roleOrProfile);
  return !!role && VENUE_MANAGEMENT_ROLES.includes(role);
}

/**
 * Who may access and manage SatKer surat-menyurat (incoming and outgoing correspondence,
 * letter drafting, and official letter agenda).
 */
export const SURAT_MENYURAT_ROLES: readonly UserRole[] = [
  'super_admin',
  'satker_head_loyalis',
];

export function canManageSuratMenyurat(roleOrProfile: UserRole | SatkerRoleProfile | null | undefined): boolean {
  const role = roleOf(roleOrProfile);
  return (!!role && SURAT_MENYURAT_ROLES.includes(role)) || hasSatkerHeadLoyalisAccess(roleOrProfile);
}

/**
 * Who may make a Simulasi Biaya Perjalanan, and so trigger the paid Google
 * route and toll lookups behind it. Kepala SatKer Pekarya authorizes the real
 * journeys and does not get it. The route guard, both menus and the API all
 * read this list.
 */
export const DRIVER_JOURNEY_SIMULATION_ROLES: readonly UserRole[] = [
  'super_admin',
  'satker_head_loyalis',
];

export function canSimulateDriverJourneys(roleOrProfile: UserRole | SatkerRoleProfile | null | undefined): boolean {
  const role = roleOf(roleOrProfile);
  return (!!role && DRIVER_JOURNEY_SIMULATION_ROLES.includes(role)) || hasSatkerHeadLoyalisAccess(roleOrProfile);
}

/**
 * Who may record Senam Pagi attendance, and so move Bonus Triwulan. The page,
 * Admin Karyawan's sidebar, the finance Rekap & Vakasi tabs and
 * `/api/payroll/senam-pagi` read this list.
 */
export const SENAM_PAGI_EDITOR_ROLES: readonly UserRole[] = [
  ...FINANCE_ROLES,
  'loyalis_admin',
];

export function canRecordSenamPagi(role: UserRole | null | undefined): boolean {
  return !!role && SENAM_PAGI_EDITOR_ROLES.includes(role);
}

/**
 * Who may give Loyalis tasks (Tugas Loyalis) and edit, reopen or delete them.
 * The Loyalis themselves only see and complete their own, through
 * `/api/employee/tasks`. The Sidebar link and `/api/loyalis-tasks` read this list.
 */
export const LOYALIS_TASK_ASSIGNER_ROLES: readonly UserRole[] = ['super_admin'];

export function canAssignLoyalisTasks(role: UserRole | null | undefined): boolean {
  return !!role && LOYALIS_TASK_ASSIGNER_ROLES.includes(role);
}

/**
 * Who may record which Loyalis liked, commented on or shared HuMas's social
 * media posts, and read the monthly report built from it (Interaksi Sosmed).
 * Kepala SatKer Loyalis owns the HuMas accounts; Super Admin can test the
 * whole flow. The route guard, both navigation menus and
 * `/api/social-interactions` all read this list.
 */
export const SOCIAL_INTERACTION_ROLES: readonly UserRole[] = [
  'super_admin',
  'satker_head_loyalis',
];

export function canManageSocialInteractions(roleOrProfile: UserRole | SatkerRoleProfile | null | undefined): boolean {
  const role = roleOf(roleOrProfile);
  return (!!role && SOCIAL_INTERACTION_ROLES.includes(role)) || hasSatkerHeadLoyalisAccess(roleOrProfile);
}

export function isUserRole(value: unknown): value is UserRole {
  return typeof value === 'string' && (USER_ROLES as readonly string[]).includes(value);
}

/** A stored role as the app should treat it, mapping retired ids to their successor. */
export function normalizeUserRole(value: unknown): UserRole | null {
  if (isUserRole(value)) return value;
  if (typeof value === 'string' && Object.hasOwn(LEGACY_ROLE_ALIASES, value)) {
    return LEGACY_ROLE_ALIASES[value];
  }
  return null;
}

/**
 * Accounts of these roles belong to one employee record (`linkedEmployeeId`),
 * whose own data they act on: payslip, leave, activity reports.
 */
export const EMPLOYEE_LINK_ROLES: readonly UserRole[] = [
  'honorer',
  'loyalis',
  'ketua_shift_satpam',
];

export function isEmployeeLinkRole(role: UserRole | null | undefined): boolean {
  return !!role && EMPLOYEE_LINK_ROLES.includes(role);
}

/** How each role is named to people: the Users table, the sidebar and the role switcher. */
export const USER_ROLE_LABELS: Readonly<Record<UserRole, string>> = {
  super_admin: 'Super Admin',
  finance_verifier: 'Badan Keuangan',
  satker_head: 'Kepala SatKer Pekarya',
  satker_head_loyalis: 'Kepala SatKer Loyalis',
  satker_finance_admin: 'Sekretariat Keuangan SatKer',
  rector_finance: 'Pengesah Keuangan Rektorat',
  loyalis_admin: 'Admin Karyawan',
  honorer: 'Honorer',
  loyalis: 'Karyawan Loyalis',
  ketua_shift_satpam: 'Ketua Shift SATPAM',
};

export function getUserRoleLabel(role: unknown): string {
  const normalized = normalizeUserRole(role);
  return normalized ? USER_ROLE_LABELS[normalized] : 'Pengguna';
}

export function canVerifyPayroll(role: unknown): boolean {
  return isUserRole(role) && FINANCE_ROLES.includes(role);
}

export function canOperatePayments(role: UserRole | null | undefined): boolean {
  return canVerifyPayroll(role);
}
