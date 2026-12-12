import admin, { adminDb } from '@/lib/firebase-admin';
import { isImmutablePayrollStatus, validateMoneyFields } from '@/lib/payroll/domain';
import { recalculateSlipAmounts } from '@/lib/payroll/payrollTax';
import {
  earnsSatpamQuarterlyBonus,
  isSatpamQuarterlyBonusLabel,
  matchesSatpamQuarterlyBonus,
  satpamActualShiftCount,
  SATPAM_QUARTERLY_BONUS_AMOUNT,
  SATPAM_QUARTERLY_BONUS_KEY,
  SATPAM_QUARTERLY_BONUS_LABEL,
  SATPAM_QUARTERLY_BONUS_START,
  type SatpamQuarterlyMonth,
} from '@/lib/payroll/satpamQuarterlyBonus';
import { buildFinancialAuditRecord, newFinancialAuditRef } from './audit';
import { isPeriodClosed, shiftPeriod } from './payrollPeriod';

type QuarterlyMonths = Record<string, SatpamQuarterlyMonth>;

interface QuarterlyResult {
  period: string;
  ready: boolean;
  generatedAtIso: string;
  historyPeriods: string[];
  employees: QuarterlyMonths;
}

export function satpamQuarterlyBonusRef(period: string) {
  return adminDb.doc(`SatpamQuarterlyBonuses/${period}`);
}

export function satpamQuarterlyBonusAmount(
  result: FirebaseFirestore.DocumentData | undefined,
  employeeId: string,
): number {
  return result?.ready === true && result.employees?.[employeeId]?.awarded === true
    ? SATPAM_QUARTERLY_BONUS_AMOUNT
    : 0;
}

async function readQuarterlyHistory(
  transaction: FirebaseFirestore.Transaction,
  period: string,
): Promise<QuarterlyMonths | null> {
  const periodDoc = await transaction.get(adminDb.doc(`PayrollPeriods/${period}`));
  if (!isPeriodClosed(periodDoc.data())) return null;
  if (period >= SATPAM_QUARTERLY_BONUS_START) {
    const result = (await transaction.get(satpamQuarterlyBonusRef(period))).data();
    return result?.ready === true ? result.employees : null;
  }

  // The two transition months already have sealed manual awards. Validate
  // those against the signed slips instead of awarding either month again.
  const periodKey = period.replace('-', '_');
  const [rekap, reconciliations] = await Promise.all([
    transaction.get(adminDb.doc(`UraianGaji/${periodKey}_SATPAM`)),
    transaction.get(adminDb.collection('SatpamDutyReconciliations').where('period', '==', period)),
  ]);
  const entries = rekap.data()?.entries;
  if (!entries || reconciliations.empty) return null;
  const employeeIds = Object.keys(entries);
  if (!employeeIds.length) return null;
  const slips = await transaction.getAll(...employeeIds.map((id) => adminDb.doc(`PayrollSlipStates/${periodKey}_${id}`)));
  const employees: QuarterlyMonths = {};
  for (const row of reconciliations.docs) {
    const data = row.data();
    if (employees[data.employeeId] || !entries[data.employeeId] || !data.approvedShiftCounts) return null;
    const worked = satpamActualShiftCount(data.approvedShiftCounts);
    if (!Number.isInteger(data.requiredDuties) || !Number.isInteger(worked)) return null;
    employees[data.employeeId] = { assigned: data.requiredDuties, worked, awarded: false };
  }
  for (const [index, employeeId] of employeeIds.entries()) {
    const entry = entries[employeeId];
    if (entry.satpamDutySource?.planId && !employees[employeeId]) return null;
    const amount = Number(entry.values?.[SATPAM_QUARTERLY_BONUS_KEY] ??
      Number(entry.counts?.[SATPAM_QUARTERLY_BONUS_KEY] || 0) * SATPAM_QUARTERLY_BONUS_AMOUNT);
    const slip = slips[index].data();
    if (!isImmutablePayrollStatus(slip?.status) || !matchesSatpamQuarterlyBonus(slip?.lockedSnapshot?.earnings ?? slip?.earnings, amount)) return null;
    if (amount > 0) {
      employees[employeeId] = { ...(employees[employeeId] ?? { assigned: 0, worked: 0 }), awarded: true };
    }
  }
  return employees;
}

export async function evaluateSatpamQuarterlyBonus(
  transaction: FirebaseFirestore.Transaction,
  input: Omit<QuarterlyResult, 'historyPeriods'>,
): Promise<QuarterlyResult> {
  const historyPeriods = [shiftPeriod(input.period, -2), shiftPeriod(input.period, -1)];
  if (!input.ready) return { ...input, historyPeriods };
  const [first, second] = await Promise.all(historyPeriods.map((period) => readQuarterlyHistory(transaction, period)));
  if (!first || !second) return { ...input, ready: false, historyPeriods };
  const employees = Object.fromEntries(Object.entries(input.employees).map(([id, month]) => [id, {
    ...month,
    awarded: earnsSatpamQuarterlyBonus(first[id], second[id], month),
  }]));
  return { ...input, historyPeriods, employees };
}

export function writeSatpamQuarterlyBonus(
  transaction: FirebaseFirestore.Transaction,
  result: QuarterlyResult,
  previous: FirebaseFirestore.DocumentData | undefined,
  slips: readonly FirebaseFirestore.DocumentSnapshot[],
  actorUid: string,
) {
  const now = admin.firestore.FieldValue.serverTimestamp();
  transaction.set(satpamQuarterlyBonusRef(result.period), { ...result, updatedAt: now, updatedBy: actorUid });
  const updatedSlips: string[] = [];
  for (const snapshot of slips) {
    const slip = snapshot.data();
    if (slip?.status !== 'draft') continue;
    const amount = satpamQuarterlyBonusAmount(result, slip.employeeId);
    if (matchesSatpamQuarterlyBonus(slip.earnings, amount)) continue;
    const earnings = validateMoneyFields(slip.earnings, 'earnings');
    const bonusIndex = earnings.findIndex((field) => isSatpamQuarterlyBonusLabel(field.label));
    const nextEarnings = earnings.filter((field) => !isSatpamQuarterlyBonusLabel(field.label));
    nextEarnings.splice(bonusIndex < 0 ? nextEarnings.length : bonusIndex, 0, { label: SATPAM_QUARTERLY_BONUS_LABEL, amount });
    transaction.update(snapshot.ref, {
      ...recalculateSlipAmounts(slip, nextEarnings, validateMoneyFields(slip.deductions, 'deductions')),
      revision: Number(slip.revision || 0) + 1,
      updatedAt: now,
      updatedBy: actorUid,
    });
    updatedSlips.push(snapshot.id);
  }
  const recipients = (data: FirebaseFirestore.DocumentData | undefined) => Object.keys(data?.employees || {})
    .filter((id) => satpamQuarterlyBonusAmount(data, id) > 0).sort();
  const before = recipients(previous);
  const after = recipients(result);
  if (updatedSlips.length || before.join(',') !== after.join(',')) {
    transaction.create(newFinancialAuditRef(), buildFinancialAuditRecord({ uid: actorUid, role: 'payroll_reconciliation', email: '' }, {
      action: 'SATPAM_QUARTERLY_BONUS_RECONCILED',
      entityType: 'SatpamQuarterlyBonuses',
      entityId: result.period,
      reason: 'Rekonsiliasi Bonus Presensi Triwulanan Satpam',
      before,
      after,
      metadata: { updatedSlips, historyPeriods: result.historyPeriods },
    }));
  }
}
