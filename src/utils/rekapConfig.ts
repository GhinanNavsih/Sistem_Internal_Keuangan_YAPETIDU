import { RekapColumn } from '@/types';
import {
  SATPAM_RATES_V1,
  satpamRatesForPeriod,
  type SatpamRateTable,
} from '@/lib/payroll/domain';
import { SATPAM_MONTHLY_ATTENDANCE_BONUS } from '@/lib/payroll/satpamDutyPlan';
import { SATPAM_QUARTERLY_BONUS_AMOUNT, SATPAM_QUARTERLY_BONUS_KEY, SATPAM_QUARTERLY_BONUS_LABEL } from '@/lib/payroll/satpamQuarterlyBonus';

// ─── Hardcoded multiplier rates ─────────────────────────────────────────────
// The non-Satpam day rates. They began equal to the Satpam ones but are set
// on their own: the October 2026 Satpam raise does not reach other Pekarya.
export const RATE_HARIAN = 12_500;
export const RATE_JUMAT  = 25_000;
export const RATE_BONUS_MUTLAK = 50_000;
export const RATE_BONUS_BULANAN = 17_500;
export const RATE_BONUS_PRESENSI_BULANAN = SATPAM_MONTHLY_ATTENDANCE_BONUS;
export const RATE_PIKET = 15_000;

// ─── Column configs per job category ────────────────────────────────────────
// Each category can have a different set of columns.
// 'count' columns are raw attendance counts that get multiplied.
// 'currency' columns are direct Rp amounts from the rekap.

/**
 * Satpam rekap columns priced for one payroll period. From October 2026
 * Harian is Rp15.000 and the Lembur Sendiri column is gone — no duty in those
 * months can carry it (satpamPayTypeIssue).
 */
function satpamRekapColumns(rates: SatpamRateTable): RekapColumn[] {
  const withLemburSendiri = rates === SATPAM_RATES_V1;
  return [
    { key: 'harian',                 label: 'Harian',                     type: 'count',    multiplier: rates.Harian,                   slipLabel: 'Vakasi Harian' },
    { key: 'jumatLibur',             label: 'Jumat & Libur',              type: 'count',    multiplier: rates['Jumat & Libur'],         slipLabel: 'Jumat & Libur' },
    ...(withLemburSendiri
      ? [{ key: 'lemburSendiri',     label: 'Lembur Sendiri',             type: 'count',    multiplier: rates['Lembur Sendiri'],        slipLabel: 'Lembur Sendiri' } satisfies RekapColumn]
      : []),
    { key: 'lemburCover',            label: 'Lembur Cover',               type: 'count',    multiplier: rates['Lembur Cover'],          slipLabel: 'Lembur Cover' },
    { key: 'bonusPresensiBulanan',   label: 'Bonus Presensi Bulanan',     type: 'count',    multiplier: RATE_BONUS_PRESENSI_BULANAN,    slipLabel: 'Bonus Presensi Bulanan' },
    { key: SATPAM_QUARTERLY_BONUS_KEY, label: SATPAM_QUARTERLY_BONUS_LABEL, type: 'count', multiplier: SATPAM_QUARTERLY_BONUS_AMOUNT, slipLabel: SATPAM_QUARTERLY_BONUS_LABEL },
    { key: 'spj',                    label: 'SPJ',                        type: 'currency',                                             slipLabel: 'SPJ' },
    { key: 'tunjanganJabatan',       label: 'Tunjangan Jabatan',          type: 'currency',                                             slipLabel: 'Tunjangan Jabatan' },
    { key: 'bonusLainnya',           label: 'Bonus Lainnya',              type: 'count',    multiplier: RATE_BONUS_BULANAN,             slipLabel: 'Bonus Lainnya' },
  ];
}

/**
 * SATPAM here is the pre-October 2026 layout; ask getRekapColumns with a
 * period for the columns that actually price a given month.
 */
export const REKAP_COLUMNS: Record<string, RekapColumn[]> = {
  SATPAM: satpamRekapColumns(SATPAM_RATES_V1),
  KEBERSIHAN: [
    { key: 'harian',             label: 'Presensi Harian',        type: 'count',    multiplier: RATE_HARIAN,         slipLabel: 'Presensi Harian' },
    { key: 'jumatLibur',         label: 'Jumat & Libur',          type: 'count',    multiplier: RATE_JUMAT,          slipLabel: 'Jumat & Libur' },
    { key: 'bonusPresensi',      label: 'Bonus Presensi',         type: 'currency',                                  slipLabel: 'Bonus Presensi' },
    // Retain the legacy attendance earning while historical records are
    // merged into KEBERSIHAN. New attendance publications replace this field
    // with harian/jumatLibur through the existing propagation rule.
    { key: 'presensi',           label: 'Presensi',               type: 'currency',                                  slipLabel: 'Presensi' },
    { key: 'spj',                label: 'SPJ',                    type: 'currency',                                  slipLabel: 'SPJ' },
    { key: 'tunjanganKhusus',    label: 'Tunjangan Khusus',       type: 'currency',                                  slipLabel: 'Tunjangan Khusus' },
  ],
  KEBERSIHAN_PONTI: [
    { key: 'presensi',           label: 'Presensi',               type: 'currency',                                  slipLabel: 'Presensi' },
    { key: 'spj',                label: 'SPJ',                    type: 'currency',                                  slipLabel: 'SPJ' },
  ],
  PONTI: [
    { key: 'presensi',           label: 'Presensi',               type: 'currency',                                  slipLabel: 'Presensi' },
    { key: 'spj',                label: 'SPJ',                    type: 'currency',                                  slipLabel: 'SPJ' },
  ],
  PEKARYA: [
    { key: 'harian',             label: 'Presensi Harian',        type: 'count',    multiplier: RATE_HARIAN,         slipLabel: 'Presensi Harian' },
    { key: 'jumatLibur',         label: 'Jumat & Libur',          type: 'count',    multiplier: RATE_JUMAT,          slipLabel: 'Jumat & Libur' },
    { key: 'bonusPresensi',      label: 'Bonus Presensi',         type: 'currency',                                  slipLabel: 'Bonus Presensi' },
    { key: 'spj',                label: 'SPJ',                    type: 'currency',                                  slipLabel: 'SPJ' },
    { key: 'tunjanganKhusus',    label: 'Tunjangan Khusus',       type: 'currency',                                  slipLabel: 'Tunjangan Khusus' },
  ],
  TEKNISI: [
    { key: 'harian',             label: 'Presensi Harian',        type: 'count',    multiplier: RATE_HARIAN,         slipLabel: 'Presensi Harian' },
    { key: 'jumatLibur',         label: 'Jumat & Libur',          type: 'count',    multiplier: RATE_JUMAT,          slipLabel: 'Jumat & Libur' },
    { key: 'bonusMutlak',        label: 'Bonus Presensi Bulanan', type: 'currency',                                  slipLabel: 'Bonus Presensi Bulanan' },
    { key: 'lembur',             label: 'Lembur',                 type: 'currency',                                  slipLabel: 'Lembur' },
    { key: 'spj',                label: 'SPJ',                    type: 'currency',                                  slipLabel: 'SPJ' },
  ],
  SOPIR: [
    { key: 'harian',             label: 'Presensi Harian',        type: 'count',    multiplier: RATE_HARIAN,         slipLabel: 'Presensi Harian' },
    { key: 'jumatLibur',         label: 'Jumat & Libur',          type: 'count',    multiplier: RATE_JUMAT,          slipLabel: 'Jumat & Libur' },
    { key: 'bonusMutlak',        label: 'Bonus Presensi Bulanan', type: 'currency',                                  slipLabel: 'Bonus Presensi Bulanan' },
    { key: 'piket',              label: 'Piket',                  type: 'count',    multiplier: RATE_PIKET,          slipLabel: 'Piket' },
    { key: 'praktek',            label: 'Praktek',                type: 'currency',                                  slipLabel: 'Praktek' },
    { key: 'spj',                label: 'SPJ',                    type: 'currency',                                  slipLabel: 'SPJ' },
    { key: 'tunjangan',          label: 'Tunjangan',              type: 'currency',                                  slipLabel: 'Tunjangan' },
  ],
};

// ─── Helper: compute slip amount from a raw value ───────────────────────────
export function computeSlipAmount(column: RekapColumn, rawValue: number): number {
  if (column.type === 'count' && column.multiplier) {
    return rawValue * column.multiplier;
  }
  return rawValue; // currency columns are used as-is
}

// ─── Helper: build computed values map for an entry ─────────────────────────
export function computeAllSlipAmounts(
  values: Record<string, number>,
  columns: RekapColumn[]
): Record<string, number> {
  const computed: Record<string, number> = {};
  for (const col of columns) {
    if (col.slipLabel) {
      computed[col.key] = computeSlipAmount(col, values[col.key] ?? 0);
    }
  }
  return computed;
}

// ─── Supported job categories ───────────────────────────────────────────────
export const SUPPORTED_CATEGORIES = Object.keys(REKAP_COLUMNS);

const ATTENDANCE_HARIAN_COLUMN: RekapColumn = {
  key: 'harian',
  label: 'Presensi Harian',
  type: 'currency',
  slipLabel: 'Presensi Harian',
};
const ATTENDANCE_PREMIUM_COLUMN: RekapColumn = {
  key: 'jumatLibur',
  label: 'Jumat & Libur',
  type: 'currency',
  slipLabel: 'Jumat & Libur',
};

/**
 * Whether the scanner import is the source of truth for a category's
 * Harian/Jumat & Libur money.
 *
 * Two kinds of category answer no, for opposite reasons:
 *
 * - SATPAM has both columns, but they are paid from the Ketua Shift duty
 *   reports and the duty plan. Its scan data exists only so Presensi Pekarya
 *   can flag shifts whose attendance does not match the work reported — a
 *   verification signal that must never reach the rekap or the slip.
 * - KEBERSIHAN_PONTI and PONTI never had those columns at all; they are paid
 *   a manually-entered lump-sum "Presensi" figure and have no per-day scans.
 *
 * Every other Pekarya category was built around real day-by-day scans.
 */
export function categoryUsesAttendanceImport(category: string): boolean {
  if (category === 'SATPAM') return false;
  const columns = REKAP_COLUMNS[category] || REKAP_COLUMNS.KEBERSIHAN;
  return columns.some(
    (column) => column.key === 'harian' || column.key === 'jumatLibur',
  );
}

/**
 * From the unified scanner import onward, non-Satpam attendance is calculated
 * from worked seconds. Its rekap cells therefore store/display direct rupiah;
 * day counts remain separate publication metadata and are never multiplied
 * back into the slip amount.
 */
export function getRekapColumns(
  category: string,
  period?: string,
): RekapColumn[] {
  const normalizedPeriod = normalizeRekapPeriod(period);
  if (category === 'SATPAM') {
    return normalizedPeriod
      ? satpamRekapColumns(satpamRatesForPeriod(normalizedPeriod))
      : REKAP_COLUMNS.SATPAM;
  }
  const base = REKAP_COLUMNS[category] || REKAP_COLUMNS.KEBERSIHAN;
  if (
    !normalizedPeriod ||
    normalizedPeriod < '2026-08' ||
    category === 'SATPAM' ||
    !categoryUsesAttendanceImport(category)
  ) {
    return base;
  }
  const withoutLegacyPresence = base.filter(
    (column) =>
      column.key !== 'presensi' &&
      column.key !== 'harian' &&
      column.key !== 'jumatLibur',
  );
  return [
    ATTENDANCE_HARIAN_COLUMN,
    ATTENDANCE_PREMIUM_COLUMN,
    ...withoutLegacyPresence,
  ];
}

function normalizeRekapPeriod(period?: string): string {
  if (!period) return '';
  const tokenMatch = /(\d{4})[-_](\d{2})/.exec(period);
  if (tokenMatch) return `${tokenMatch[1]}-${tokenMatch[2]}`;
  const yearMatch = /\b(20\d{2})\b/.exec(period);
  const monthIndex = MONTHS_ID.findIndex((month) =>
    period.toLocaleLowerCase('id-ID').includes(
      month.toLocaleLowerCase('id-ID'),
    ),
  );
  return yearMatch && monthIndex >= 0
    ? `${yearMatch[1]}-${String(monthIndex + 1).padStart(2, '0')}`
    : '';
}

export function isAttendanceDerivedRekapColumn(
  category: string,
  period: string,
  key: string,
): boolean {
  return (
    normalizeRekapPeriod(period) >= '2026-08' &&
    category !== 'SATPAM' &&
    categoryUsesAttendanceImport(category) &&
    (key === 'harian' || key === 'jumatLibur')
  );
}

// ─── Month labels ───────────────────────────────────────────────────────────
export const MONTHS_ID = [
  'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
  'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember',
];
