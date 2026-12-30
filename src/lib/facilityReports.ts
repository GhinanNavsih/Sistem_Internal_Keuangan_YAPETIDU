import type { PhotoEvidence } from '@/lib/payroll/domain';

export const FACILITY_REPORTS_COLLECTION = 'FacilityReports';

export const EMPLOYEE_FACILITY_REPORTS_PATH = '/employee/facility-reports';
export const FACILITY_REPORT_DASHBOARD_PATH = '/dashboard/payroll/facility-reports';

const FACILITY_REPORT_DASHBOARD_CATEGORIES = ['TEKNISI', 'KEBERSIHAN'] as const;

export interface FacilityReportNavigationProfile {
  role?: string | null;
  permittedCategories?: readonly string[] | null;
}

/**
 * Teknisi and Kebersihan honorer employees use the shared facility dashboard
 * to carry out repairs. Keep this rule based on the server-backed user profile
 * categories so the employee menu, route guard, and repair API agree.
 */
export function isBlueCollarFacilityDashboardUser(
  profile: FacilityReportNavigationProfile | null | undefined,
): boolean {
  if (profile?.role !== 'honorer') return false;
  return (profile.permittedCategories || []).some((category) => {
    const normalizedCategory = category.trim().toUpperCase();
    return (FACILITY_REPORT_DASHBOARD_CATEGORIES as readonly string[]).includes(
      normalizedCategory,
    );
  });
}

/**
 * Only Satker Pekarya heads authorized for facility repair (Teknisi/Kebersihan),
 * Teknisi & Kebersihan honorer repairers, and Super Admin see pending facility
 * report notification badges.
 */
export function canViewFacilityNotifications(
  profile: FacilityReportNavigationProfile | null | undefined,
): boolean {
  if (!profile) return false;
  if (profile.role === 'super_admin') return true;
  if (profile.role === 'satker_head') {
    return (profile.permittedCategories || []).some((category) => {
      const normalized = category.trim().toUpperCase();
      return (FACILITY_REPORT_DASHBOARD_CATEGORIES as readonly string[]).includes(normalized);
    });
  }
  return isBlueCollarFacilityDashboardUser(profile);
}

/**
 * Both authorized blue-collar repairers (Teknisi/Kebersihan) and review
 * authorities (Satker Head and Super Admin) may upload proof of a facility fix.
 */
export function canUploadFacilityRepairProof(
  profile: FacilityReportNavigationProfile | null | undefined,
): boolean {
  if (!profile) return false;
  if (profile.role === 'super_admin' || profile.role === 'satker_head') return true;
  return isBlueCollarFacilityDashboardUser(profile);
}

/**
 * Report creation is kept for employees who discover facility problems.
 * Teknisi and Kebersihan are the repairers for those reports, so they may
 * view and close an existing report but must not create another one.
 */
export function canSubmitFacilityReport(
  profile: FacilityReportNavigationProfile | null | undefined,
): boolean {
  if (!profile) return false;
  if (profile.role === 'loyalis' || profile.role === 'ketua_shift_satpam') return true;
  return profile.role === 'honorer' && !isBlueCollarFacilityDashboardUser(profile);
}

export function getFacilityReportsPath(
  profile: FacilityReportNavigationProfile | null | undefined,
): string {
  return isBlueCollarFacilityDashboardUser(profile)
    ? FACILITY_REPORT_DASHBOARD_PATH
    : EMPLOYEE_FACILITY_REPORTS_PATH;
}

/**
 * The reporting form offers this fixed list of campus areas plus "Lainnya",
 * which reveals a free-text field instead. `place` on the report itself
 * stays a plain string either way — one of these areas, or whatever the
 * reporter typed under "Lainnya".
 */
export const FACILITY_AREAS = [
  'Rektorat',
  'Gedung Utama',
  'Gedung FIK & Auditorium',
  'Graha Pascasarjana',
  "Gelora Abi As'ad",
  "Islamic Center",
  'Apartemen Mahasiswa',
  'Lainnya',
] as const;

export type FacilityArea = (typeof FACILITY_AREAS)[number];

export const DEFAULT_FACILITY_AREA: FacilityArea = 'Gedung Utama';

export const FACILITY_AREA_OTHER: FacilityArea = 'Lainnya';

export function isFacilityArea(value: unknown): value is FacilityArea {
  return typeof value === 'string' && (FACILITY_AREAS as readonly string[]).includes(value);
}

/**
 * Slim building/room shape returned by `/api/facility-reports/locations`,
 * matching SIMPEL's `simpel_gedung` hierarchy without inventory or photos.
 */
export interface FacilityLocationRoom {
  nama: string;
  lantai: number | null;
  kapasitas: number | null;
  status: string;
}

export interface FacilityLocationBuilding {
  id: string;
  nama: string;
  singkatan: string;
  lokasi: string;
  ruanganList: FacilityLocationRoom[];
}

/** Sentinel option values for the cascading building/room dropdowns so they never collide with SIMPEL IDs or room indices. */
export const FACILITY_LOCATION_OTHER = '__other_building__';
export const FACILITY_ROOM_OTHER = '__other_room__';

function normalizeRoomKey(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, ' ');
}

export function facilityBuildingDescription(building: FacilityLocationBuilding): string {
  return [
    building.lokasi,
    building.ruanganList.length === 0 ? 'belum ada ruangan' : `${building.ruanganList.length} ruangan`,
  ]
    .filter(Boolean)
    .join(' · ');
}

export function facilityRoomDescription(room: FacilityLocationRoom): string {
  return [
    room.lantai !== null ? `Lantai ${room.lantai}` : '',
    room.kapasitas ? `${room.kapasitas} orang` : '',
    room.status.toLowerCase() === 'maintenance' ? 'Dalam perawatan' : '',
  ]
    .filter(Boolean)
    .join(' · ');
}

export interface ResolveFacilityLocationInput {
  buildings: readonly FacilityLocationBuilding[];
  buildingId: string;
  roomIndex: string;
  customPlace: string;
  customRoom: string;
}

export interface ResolvedFacilityLocation {
  place: string;
  field: 'building' | 'room' | 'customPlace' | null;
  error: string | null;
}

/**
 * Builds the plain `place` string stored on `FacilityReports` from the
 * cascading building/room picker. When a building has duplicate room names on
 * different floors (e.g. `Gudang Kebersihan & Pantry` on floors 1 and 2), the
 * floor number is appended so reporters and repairers tell them apart.
 */
export function resolveFacilityReportLocation(
  input: ResolveFacilityLocationInput,
): ResolvedFacilityLocation {
  const { buildings, buildingId, roomIndex, customPlace, customRoom } = input;

  if (!buildingId) {
    return {
      place: '',
      field: 'building',
      error: 'Pilih gedung atau lokasi fasilitas terlebih dahulu.',
    };
  }

  if (buildingId === FACILITY_LOCATION_OTHER) {
    const trimmed = customPlace.trim().slice(0, MAX_FACILITY_PLACE_LENGTH);
    if (!trimmed) {
      return {
        place: '',
        field: 'customPlace',
        error: 'Lokasi fasilitas wajib diisi.',
      };
    }
    return { place: trimmed, field: null, error: null };
  }

  const building = buildings.find((candidate) => candidate.id === buildingId);
  if (!building) {
    return {
      place: '',
      field: 'building',
      error: 'Gedung yang dipilih tidak ditemukan.',
    };
  }

  if (building.ruanganList.length === 0 || roomIndex === FACILITY_ROOM_OTHER) {
    const trimmedRoom = customRoom.trim();
    const combined = trimmedRoom ? `${building.nama} · ${trimmedRoom}` : building.nama;
    return {
      place: combined.slice(0, MAX_FACILITY_PLACE_LENGTH),
      field: null,
      error: null,
    };
  }

  if (!roomIndex) {
    return {
      place: '',
      field: 'room',
      error: 'Pilih ruangan atau area umum.',
    };
  }

  if (!/^\d+$/.test(roomIndex)) {
    return {
      place: '',
      field: 'room',
      error: 'Ruangan yang dipilih tidak ditemukan.',
    };
  }

  const index = Number(roomIndex);
  const room = building.ruanganList[index];
  if (!room) {
    return {
      place: '',
      field: 'room',
      error: 'Ruangan yang dipilih tidak ditemukan.',
    };
  }

  const normalizedName = normalizeRoomKey(room.nama);
  const hasDuplicateName =
    building.ruanganList.filter((candidate) => normalizeRoomKey(candidate.nama) === normalizedName).length > 1;
  const roomLabel =
    hasDuplicateName && room.lantai !== null ? `${room.nama} (Lantai ${room.lantai})` : room.nama;

  return {
    place: `${building.nama} · ${roomLabel}`.slice(0, MAX_FACILITY_PLACE_LENGTH),
    field: null,
    error: null,
  };
}

/**
 * A report starts `pending`. An authorized Teknisi/Kebersihan repairer can
 * close it as `resolved` after the work, while the Kepala SatKer can resolve
 * or decline it during review. `declined` always carries a reason.
 */
export const FACILITY_REPORT_STATUSES = [
  'pending',
  'resolved',
  'declined',
] as const;

export type FacilityReportStatus = (typeof FACILITY_REPORT_STATUSES)[number];

export const FACILITY_REPORT_STATUS_LABELS: Record<FacilityReportStatus, string> = {
  pending: 'Menunggu',
  resolved: 'Selesai',
  declined: 'Ditolak',
};

/**
 * Priority order for sorting reports: active issues (`pending` / Menunggu)
 * appear first so they get prompt attention, followed by completed
 * (`resolved` / Selesai), and finally declined (`declined` / Ditolak).
 */
export const FACILITY_REPORT_STATUS_ORDER: Record<FacilityReportStatus, number> = {
  pending: 0,
  resolved: 1,
  declined: 2,
};

export interface SortableFacilityReport {
  status?: unknown;
  reportedAtMillis?: unknown;
  reportedDate?: unknown;
}

/**
 * Sorts facility reports primarily by status (Menunggu first, then Selesai,
 * then Ditolak) and secondarily by submission timestamp/date (newest to oldest).
 */
export function compareFacilityReports(
  a: SortableFacilityReport,
  b: SortableFacilityReport,
): number {
  const orderA =
    typeof a.status === 'string' && a.status in FACILITY_REPORT_STATUS_ORDER
      ? FACILITY_REPORT_STATUS_ORDER[a.status as FacilityReportStatus]
      : 99;
  const orderB =
    typeof b.status === 'string' && b.status in FACILITY_REPORT_STATUS_ORDER
      ? FACILITY_REPORT_STATUS_ORDER[b.status as FacilityReportStatus]
      : 99;

  if (orderA !== orderB) {
    return orderA - orderB;
  }

  const timestampA = Number(a.reportedAtMillis || 0);
  const timestampB = Number(b.reportedAtMillis || 0);
  if (timestampA !== timestampB) {
    return timestampB - timestampA;
  }

  return String(b.reportedDate || '').localeCompare(String(a.reportedDate || ''));
}

/** Terminal states can no longer be edited or withdrawn by the reporter. */
export const FACILITY_REPORT_OPEN_STATUSES: readonly FacilityReportStatus[] = [
  'pending',
];

export const MAX_FACILITY_PLACE_LENGTH = 160;
export const MAX_FACILITY_DESCRIPTION_LENGTH = 2000;
export const MAX_FACILITY_REVIEW_NOTE_LENGTH = 500;
export const MIN_FACILITY_DECLINE_REASON_LENGTH = 8;

/** Each photo is compressed client-side to this cap before upload, so a
 * report with several photos still stays cheap to store and quick to load. */
export const MAX_FACILITY_PHOTO_BYTES = 1 * 1024 * 1024;
export const MAX_FACILITY_PHOTOS = 5;

export interface FacilityReport {
  id: string;
  employeeId: string;
  employeeName: string;
  reportedByUid: string;
  place: string;
  description: string;
  photos?: PhotoEvidence[];
  /** Photos captured by a Teknisi/Kebersihan repairer after fixing the issue. */
  resolutionPhotos?: PhotoEvidence[];
  status: FacilityReportStatus;
  reportedAt?: unknown;
  /** ISO date (YYYY-MM-DD) of submission, kept for grouping and filtering. */
  reportedDate: string;
  reviewNote?: string | null;
  reviewedByUid?: string | null;
  reviewedByName?: string | null;
  reviewedAt?: unknown;
  resolvedByUid?: string | null;
  resolvedByName?: string | null;
  resolvedAt?: unknown;
  updatedAt?: unknown;
}

export function isFacilityReportStatus(value: unknown): value is FacilityReportStatus {
  return (
    typeof value === 'string' &&
    (FACILITY_REPORT_STATUSES as readonly string[]).includes(value)
  );
}

export function isFacilityReportOpen(status: unknown): boolean {
  return (
    isFacilityReportStatus(status) &&
    FACILITY_REPORT_OPEN_STATUSES.includes(status)
  );
}

/**
 * The workflow has one open state: a pending report is closed directly as
 * either resolved or declined. Both the reviewer and authorized repairer use
 * the same transition guard for the resolved outcome.
 */
export function canTransitionFacilityReport(
  from: FacilityReportStatus,
  to: FacilityReportStatus,
): boolean {
  return from === 'pending' && (to === 'resolved' || to === 'declined');
}

export function facilityReportStatusTone(status: FacilityReportStatus): string {
  switch (status) {
    case 'resolved':
      return 'bg-emerald-100 text-emerald-800';
    case 'declined':
      return 'bg-rose-100 text-rose-800';
    default:
      return 'bg-amber-100 text-amber-900';
  }
}
