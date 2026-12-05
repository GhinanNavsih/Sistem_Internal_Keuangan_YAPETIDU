/**
 * November 2026 only. From the repository root:
 *   npx tsx scripts/restoreNovember2026LoyalisAttendancePay.ts
 *   npx tsx scripts/restoreNovember2026LoyalisAttendancePay.ts --apply <planHash>
 *   npx tsx scripts/restoreNovember2026LoyalisAttendancePay.ts --rollback <planHash>
 */
import './initEnv';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import admin, { adminDb } from '../src/lib/firebase-admin';
import { calculatePayrollTotals, validateMoneyFields } from '../src/lib/payroll/domain';
import { loyalisPresenceAmounts, type LoyalisPresenceDocument } from '../src/lib/payroll/loyalisPresencePay';
import { applyApprovedLoyalisDayCreditsToPresence } from '../src/lib/server/annualPaidLeave';
import { buildFinancialAuditRecord } from '../src/lib/server/audit';

const PERIOD = '2026-11';
const PERIOD_KEY = '2026_11';
const LEGACY_RULE_PERIOD = '2026-10';
const REPAIR = 'november-2026-loyalis-attendance';
const APPLY = 'RESTORE_LOYALIS_ATTENDANCE_DEDUCTIONS';
const ROLLBACK = 'ROLLBACK_LOYALIS_ATTENDANCE_DEDUCTIONS';
const ACTOR = { uid: `system:${REPAIR}`, role: 'system', email: null };
const PRESENSI = 'Presensi';
const BONUS = 'Bonus Presensi';
const PRESENSI_CUT = 'Potongan Presensi';
const BONUS_CUT = 'Potongan Bonus Presensi';

type Slip = FirebaseFirestore.QueryDocumentSnapshot;
type Presence = LoyalisPresenceDocument & Record<string, unknown>;

function hash(payload: unknown): string {
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

async function loadScope(transaction?: FirebaseFirestore.Transaction) {
  const periodRef = adminDb.doc(`PayrollPeriods/${PERIOD}`);
  const presenceRefs = [adminDb.doc(`LoyalisPresence/${PERIOD}`), adminDb.doc(`LoyalisPresence/${PERIOD_KEY}`)];
  const slipQuery = adminDb.collection('PayrollSlipStates').where('period', '==', PERIOD_KEY);
  const [documents, slipSnapshot] = await Promise.all([
    transaction ? transaction.getAll(periodRef, ...presenceRefs) : adminDb.getAll(periodRef, ...presenceRefs),
    transaction ? transaction.get(slipQuery) : slipQuery.get(),
  ]);
  const [period, canonicalPresence, legacyPresence] = documents;
  const roster = period.get('payrollRosterSeal');
  if (period.get('attendanceStatus') !== 'closed' || !Array.isArray(roster?.employeeIds)) {
    throw new Error('November attendance must be closed and the payroll roster sealed.');
  }
  const isLoyalis = (id: unknown): id is string => typeof id === 'string' && /^Loyalis_[\w-]+$/.test(id);
  const expected = roster.employeeIds.filter(isLoyalis).map((id: string) => `${PERIOD_KEY}_${id}`).sort();
  const slips = slipSnapshot.docs
    .filter((doc) => doc.id.startsWith(`${PERIOD_KEY}_Loyalis_`) || isLoyalis(doc.get('employeeId')))
    .sort((a, b) => a.id.localeCompare(b.id));
  if (!expected.length || expected.length !== roster.loyalisCount ||
    !isDeepStrictEqual(expected, slips.map((doc) => doc.id).sort())) {
    throw new Error('November Loyalis slips do not match the sealed roster.');
  }
  const paymentRefs = slips.map((slip) => adminDb.doc(`PayrollPayments/${slip.id}`));
  const payments = await (transaction ? transaction.getAll(...paymentRefs) : adminDb.getAll(...paymentRefs));
  for (const slip of slips) {
    const employeeId: unknown = slip.get('employeeId');
    if (!isLoyalis(employeeId) || slip.id !== `${PERIOD_KEY}_${employeeId}` ||
      slip.get('status') !== 'locked' || slip.get('emailSent') || slip.get('emailSentAt') ||
      slip.get('paymentCreatedAt') || slip.get('paymentBatchId') || slip.get('paidAt') || slip.get('bankReference')) {
      throw new Error(`${slip.id}: expected a locked, unissued slip without payment activity.`);
    }
  }
  const payment = payments.find((doc) => doc.exists);
  if (payment) throw new Error(`${payment.id}: a payroll payment already exists.`);
  return { slips, presenceDoc: canonicalPresence.exists ? canonicalPresence : legacyPresence };
}

function readLedger(slip: Slip) {
  const saved = slip.data();
  const { lockedSnapshot, lockedSnapshotHash, revision } = saved;
  const earnings = validateMoneyFields(saved.earnings, 'earnings');
  const deductions = validateMoneyFields(saved.deductions, 'deductions');
  const taxes = validateMoneyFields(saved.taxes, 'taxes');
  const totals = calculatePayrollTotals(earnings, deductions, taxes);
  const ledger = { earnings, deductions, taxes, ...totals };
  if (lockedSnapshot?.schemaVersion !== 5 || lockedSnapshot.employeeId !== saved.employeeId ||
    lockedSnapshot.period !== PERIOD_KEY || hash(lockedSnapshot) !== lockedSnapshotHash ||
    !Number.isSafeInteger(revision) || revision < 1 ||
    Object.entries(ledger).some(([key, value]) =>
      !isDeepStrictEqual(saved[key], value) || !isDeepStrictEqual(lockedSnapshot[key], value))) {
    throw new Error(`${slip.id}: stored rows, totals, revision, or lock hash failed verification.`);
  }
  return { ...ledger, lockedSnapshot, lockedSnapshotHash, revision };
}

type Ledger = ReturnType<typeof readLedger>;

function planRepair(slips: Slip[], presence: Presence) {
  const changes = slips.flatMap((slip) => {
    const before = readLedger(slip);
    const employeeId = slip.get('employeeId') as string;
    const entry = presence.entries?.[employeeId];
    if (!entry || typeof entry.absenceMinutes !== 'number' || !Number.isFinite(entry.absenceMinutes) || entry.absenceMinutes < 0 ||
      ![0, 100_000, 150_000, 200_000, 250_000].includes(entry.deduction ?? -1)) {
      throw new Error(`${slip.id}: expected approved November attendance amounts.`);
    }
    const octoberRule = loyalisPresenceAmounts(presence, employeeId, LEGACY_RULE_PERIOD);
    const novemberRule = loyalisPresenceAmounts(presence, employeeId, PERIOD);
    const presensi = before.earnings.filter((row) => row.label === PRESENSI);
    const bonus = before.earnings.filter((row) => row.label === BONUS);
    const presensiCuts = before.deductions.filter((row) => row.label === PRESENSI_CUT);
    const bonusCuts = before.deductions.filter((row) => row.label === BONUS_CUT);
    if (presensi.length !== 1 || bonus.length !== 1) {
      throw new Error(`${slip.id}: attendance earnings are missing or duplicated.`);
    }
    if (presensiCuts.length || bonusCuts.length) {
      if (presensiCuts.length === 1 && bonusCuts.length === 1 &&
        presensi[0].amount === octoberRule.presensiEarning && bonus[0].amount === octoberRule.presenceBonus &&
        presensiCuts[0].amount === octoberRule.presensiDeduction && bonusCuts[0].amount === octoberRule.presenceDeduction) {
        return [];
      }
      throw new Error(`${slip.id}: existing attendance deductions differ from the October rule.`);
    }
    if (presensi[0].amount !== novemberRule.presensiEarning || bonus[0].amount !== novemberRule.presenceBonus ||
      octoberRule.presensiEarning - octoberRule.presensiDeduction !== presensi[0].amount ||
      octoberRule.presenceBonus - octoberRule.presenceDeduction !== bonus[0].amount) {
      throw new Error(`${slip.id}: replayed attendance would change the approved attendance pay.`);
    }

    const earnings = before.earnings.map((row) => {
      if (row.label === PRESENSI) return { ...row, amount: octoberRule.presensiEarning };
      if (row.label === BONUS) return { ...row, amount: octoberRule.presenceBonus };
      return row;
    });
    const deductions = [...before.deductions];
    const savingsIndex = deductions.findIndex((row) => row.label === 'Iuran Wajib Kop. UNIPDU');
    deductions.splice(savingsIndex < 0 ? deductions.length : savingsIndex, 0,
      { label: PRESENSI_CUT, amount: octoberRule.presensiDeduction },
      { label: BONUS_CUT, amount: octoberRule.presenceDeduction });
    const totals = calculatePayrollTotals(earnings, deductions, before.taxes);
    if (totals.netSalary !== before.netSalary) throw new Error(`${slip.id}: Gaji Bersih would change.`);
    const lockedSnapshot = { ...before.lockedSnapshot, earnings, deductions, ...totals };
    const after: Ledger = {
      earnings, deductions, taxes: before.taxes, ...totals,
      lockedSnapshot, lockedSnapshotHash: hash(lockedSnapshot), revision: before.revision + 1,
    };
    return [{ slip, before, after, octoberRule }];
  });
  const planHash = hash(changes.map(({ slip, after }) => [
    slip.id, slip.updateTime.seconds, slip.updateTime.nanoseconds, after.lockedSnapshotHash,
  ]));
  return { changes, planHash };
}

function writeChange(
  transaction: FirebaseFirestore.Transaction, slip: Slip, before: Ledger, after: Ledger,
  planHash: string, action: typeof APPLY | typeof ROLLBACK, count: number,
) {
  const requestId = `${REPAIR}-${planHash}`;
  transaction.update(slip.ref, {
    ...after,
    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    updatedBy: ACTOR.uid,
  });
  transaction.create(
    adminDb.doc(`FinancialAuditLogs/${requestId}-${action}-${slip.id}`),
    buildFinancialAuditRecord(ACTOR, {
      action, entityType: 'PayrollSlipState', entityId: slip.id, requestId,
      before: auditLedger(before), after: auditLedger(after),
      reason: action === APPLY
        ? 'Use October attendance earnings and deduction rows with approved November attendance and sealed tax.'
        : 'Restore the pre-correction attendance rows and lock snapshot from the November payroll audit.',
      metadata: { period: PERIOD, count },
    }),
  );
}

function auditLedger(ledger: Ledger) {
  return {
    attendanceEarnings: ledger.earnings.filter(({ label }) => label === PRESENSI || label === BONUS),
    attendanceDeductions: ledger.deductions.filter(({ label }) => label === PRESENSI_CUT || label === BONUS_CUT),
    totalEarnings: ledger.totalEarnings,
    totalDeductions: ledger.totalDeductions,
    totalTax: ledger.totalTax,
    netSalary: ledger.netSalary,
    lockedSnapshotHash: ledger.lockedSnapshotHash,
    revision: ledger.revision,
  };
}

async function rollback(planHash: string) {
  return adminDb.runTransaction(async (transaction) => {
    const requestId = `${REPAIR}-${planHash}`;
    const audit = await transaction.get(adminDb.collection('FinancialAuditLogs').where('requestId', '==', requestId));
    const applied = audit.docs.filter((doc) => doc.get('action') === APPLY);
    const restored = new Set(audit.docs.filter((doc) => doc.get('action') === ROLLBACK).map((doc) => doc.get('entityId')));
    if (!applied.length || applied.some((doc) => doc.get('metadata.count') !== applied.length)) {
      throw new Error('An applied correction with a complete rollback audit was not found for this plan hash.');
    }
    if (applied.every((doc) => restored.has(doc.get('entityId')))) return 0;
    if (restored.size) throw new Error('The rollback audit is inconsistent.');
    const { slips } = await loadScope(transaction);
    const byId = new Map(slips.map((slip) => [slip.id, slip]));
    for (const record of applied) {
      const slip = byId.get(record.get('entityId'));
      if (!slip) throw new Error(`${record.get('entityId')}: slip missing from the sealed roster.`);
      const before = readLedger(slip);
      const original = record.get('before') as ReturnType<typeof auditLedger>;
      if (!original || !isDeepStrictEqual(auditLedger(before), record.get('after'))) {
        throw new Error(`${slip.id}: slip changed after correction or the rollback audit failed verification.`);
      }
      const earnings = before.earnings.map((row) =>
        original.attendanceEarnings.find(({ label }) => row.label === label) ?? row);
      const deductions = before.deductions.filter(({ label }) => label !== PRESENSI_CUT && label !== BONUS_CUT);
      const totals = calculatePayrollTotals(earnings, deductions, before.taxes);
      const lockedSnapshot = { ...before.lockedSnapshot, earnings, deductions, ...totals };
      const restoredLedger: Ledger = {
        ...before, earnings, deductions, ...totals, lockedSnapshot,
        lockedSnapshotHash: hash(lockedSnapshot), revision: original.revision,
      };
      if (!isDeepStrictEqual(auditLedger(restoredLedger), original)) {
        throw new Error(`${slip.id}: reconstructed slip does not match the original audit.`);
      }
      writeChange(transaction, slip, before, { ...restoredLedger, revision: before.revision + 1 }, planHash, ROLLBACK, applied.length);
    }
    return applied.length;
  });
}

async function main() {
  const args = process.argv.slice(2);
  const [mode, reviewedHash] = args;
  if (args.length && (args.length !== 2 || (mode !== '--apply' && mode !== '--rollback') ||
    !/^[a-f0-9]{64}$/.test(reviewedHash ?? ''))) {
    throw new Error('Run without arguments for a dry run, or use --apply <planHash> or --rollback <planHash>.');
  }
  const emulator = Boolean(process.env.FIRESTORE_EMULATOR_HOST);
  const projectId = admin.app().options.projectId;
  if (emulator ? !projectId?.startsWith('demo-') : projectId !== 'internal-bak') {
    throw new Error('Expected internal-bak production or an explicit demo project on the Firestore emulator.');
  }
  if (mode === '--rollback') {
    const rolledBack = await rollback(reviewedHash);
    console.log(JSON.stringify({ mode: 'rollback', period: PERIOD, projectId, planHash: reviewedHash, rolledBack }));
    return;
  }

  const { slips, presenceDoc } = await loadScope();
  const raw = presenceDoc.data() as Presence | undefined;
  if (!raw || !(Number(raw.workingDays) > 0) || !(Number(raw.expectedHours) > 0) ||
    !Object.keys(raw.entries ?? {}).length) {
    throw new Error('The November attendance import or work schedule is missing.');
  }
  const presence = await applyApprovedLoyalisDayCreditsToPresence(PERIOD, raw);
  if (!presence) throw new Error('Could not load approved November attendance.');
  const { changes, planHash } = planRepair(slips, presence);

  if (!mode) {
    console.log(JSON.stringify({
      mode: 'dry-run', period: PERIOD, projectId, planHash,
      lockedSlips: slips.length, changes: changes.length,
      addedToEarningsAndDeductions: changes.reduce((sum, { octoberRule }) =>
        sum + octoberRule.presensiDeduction + octoberRule.presenceDeduction, 0),
      netSalaryChange: 0,
      slips: changes.map(({ slip, before, octoberRule }) => ({
        slipId: slip.id,
        presensi: octoberRule.presensiEarning,
        bonusPresensi: octoberRule.presenceBonus,
        potonganPresensi: octoberRule.presensiDeduction,
        potonganBonusPresensi: octoberRule.presenceDeduction,
        netSalary: before.netSalary,
      })),
    }, null, 2));
    return;
  }

  if (changes.length && reviewedHash !== planHash) {
    throw new Error('The correction differs from the reviewed dry run. Generate a new dry run.');
  }
  const updated = changes.length ? await adminDb.runTransaction(async (transaction) => {
    const current = await loadScope(transaction);
    if (current.presenceDoc.ref.path !== presenceDoc.ref.path ||
      !current.presenceDoc.updateTime?.isEqual(presenceDoc.updateTime!)) {
      throw new Error('November attendance changed during the correction. Generate a new dry run.');
    }
    const fresh = planRepair(current.slips, presence);
    if (!fresh.changes.length) return 0;
    if (fresh.planHash !== reviewedHash) throw new Error('The reviewed slips changed. Generate a new dry run.');
    for (const { slip, before, after } of fresh.changes) {
      writeChange(transaction, slip, before, after, reviewedHash, APPLY, fresh.changes.length);
    }
    return fresh.changes.length;
  }) : 0;
  console.log(JSON.stringify({ mode: 'apply', period: PERIOD, projectId, planHash: reviewedHash, updated }));
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
