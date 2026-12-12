import type { UraianEntry } from '@/types';
import type { SatpamApprovedShiftCounts } from './satpamOfficialLeave';

export const SATPAM_QUARTERLY_BONUS_START = '2026-12';
export const SATPAM_QUARTERLY_BONUS_KEY = 'bonusPresensiTriwulanan';
export const SATPAM_QUARTERLY_BONUS_LABEL = 'Bonus Presensi Triwulanan';
export const SATPAM_QUARTERLY_BONUS_AMOUNT = 300_000;

export interface SatpamQuarterlyMonth {
  assigned: number;
  worked: number;
  awarded: boolean;
}

export function satpamActualShiftCount(counts: SatpamApprovedShiftCounts): number {
  return counts.harian + counts.jumatLibur + counts.lemburSendiri + counts.lemburCover;
}

function qualifies(month: SatpamQuarterlyMonth | undefined): boolean {
  return Boolean(month && month.assigned > 0 && month.worked >= month.assigned);
}

export function earnsSatpamQuarterlyBonus(
  first: SatpamQuarterlyMonth | undefined,
  second: SatpamQuarterlyMonth | undefined,
  third: SatpamQuarterlyMonth,
): boolean {
  return !first?.awarded && !second?.awarded &&
    qualifies(first) && qualifies(second) && qualifies(third);
}

export function isSatpamQuarterlyBonusLabel(label: unknown): boolean {
  return typeof label === 'string' && label.trim().replace(/\s+/g, ' ').toLowerCase() ===
    SATPAM_QUARTERLY_BONUS_LABEL.toLowerCase();
}

export function matchesSatpamQuarterlyBonus(earnings: unknown, expected: number): boolean {
  if (!Array.isArray(earnings)) return false;
  const matching = earnings.filter((field) => isSatpamQuarterlyBonusLabel(field?.label));
  return (expected === 0 && matching.length === 0) ||
    (matching.length === 1 && matching[0].amount === expected);
}

export function withSatpamQuarterlyBonus(entry: UraianEntry, amount: number): UraianEntry {
  return {
    ...entry,
    counts: { ...entry.counts, [SATPAM_QUARTERLY_BONUS_KEY]: amount > 0 ? 1 : 0 },
    values: { ...entry.values, [SATPAM_QUARTERLY_BONUS_KEY]: amount },
  };
}
