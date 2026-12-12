import assert from 'node:assert/strict';
import { matchesSatpamQuarterlyBonus, SATPAM_QUARTERLY_BONUS_LABEL } from '../src/lib/payroll/satpamQuarterlyBonus';

async function main() {
  if (process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID !== 'demo-satpam-quarterly-bonus' ||
      !/^(localhost|127\.0\.0\.1):8188$/.test(process.env.FIRESTORE_EMULATOR_HOST || '')) {
    throw new Error('The Satpam quarterly bonus test requires its demo Firestore emulator.');
  }
  const { adminDb: db } = await import('../src/lib/firebase-admin');
  const { evaluateSatpamQuarterlyBonus, satpamQuarterlyBonusRef } = await import('../src/lib/server/satpamQuarterlyBonus');
  const { syncSatpamDutyReconciliation } = await import('../src/lib/server/satpamDutyPlan');
  const employees = ['eligible', 'octoberAward', 'novemberAward', 'shortInOctober', 'unassigned'];
  const bonusLine = (amount: number) => ({ label: SATPAM_QUARTERLY_BONUS_LABEL, amount });
  for (const period of ['2026-10', '2026-11']) {
    const key = period.replace('-', '_');
    const batch = db.batch();
    batch.set(db.doc(`PayrollPeriods/${period}`), { attendanceStatus: 'closed' });
    const entries = Object.fromEntries(employees.map((id) => {
      const received = (id === 'octoberAward' && period === '2026-10') || (id === 'novemberAward' && period === '2026-11');
      const amount = received ? 300_000 : 0;
      batch.set(db.doc(`PayrollSlipStates/${key}_${id}`), { status: 'locked', lockedSnapshot: { earnings: [bonusLine(amount)] } });
      if (id !== 'unassigned') {
        batch.set(db.doc(`SatpamDutyReconciliations/${key}_${id}`), {
          employeeId: id, period, requiredDuties: 25,
          approvedShiftCounts: { harian: id === 'shortInOctober' && period === '2026-10' ? 24 : 25, jumatLibur: 0, lemburSendiri: 0, lemburCover: 0 },
        });
      }
      return [id, { values: { bonusPresensiTriwulanan: amount } }];
    }));
    batch.set(db.doc(`UraianGaji/${key}_SATPAM`), { entries });
    await batch.commit();
  }

  const period = '2026-12';
  const resultRef = satpamQuarterlyBonusRef(period);
  const slip = db.doc('PayrollSlipStates/2026_12_eligible');
  const lockedSlip = db.doc('PayrollSlipStates/2026_12_octoberAward');
  const seed = { earnings: [{ label: 'Gaji Pokok', amount: 1_000_000 }], deductions: [], revision: 3 };
  const dutyDate = '2026-12-01';
  const teamId = 'ReguA';
  const rekap = db.doc('UraianGaji/2026_12_SATPAM');
  const occurrence = db.doc('ShiftOccurrences/december');
  const decemberBatch = db.batch();
  decemberBatch.set(slip, { ...seed, employeeId: 'eligible', status: 'draft' });
  decemberBatch.set(lockedSlip, { ...seed, employeeId: 'octoberAward', status: 'locked', earnings: [...seed.earnings, bonusLine(300_000)] });
  decemberBatch.set(rekap, { entries: {} });
  decemberBatch.set(db.doc(`SatpamShiftTeams/${teamId}`), {});
  decemberBatch.set(db.doc('SatpamDutyPlans/december'), {
    period, teamId, status: 'published', revision: 1, ketuaShiftId: 'eligible', fixedPost9EmployeeId: 'octoberAward', rosterEmployeeIds: employees,
    generatedDays: [{ dutyDate, shiftName: 'Pagi', assignments: employees.map((employeeId) => ({ employeeId })) }],
  });
  for (const employeeId of employees) {
    const activity = { employeeId, period, dutyDate, shiftName: 'Pagi', shiftType: 'Harian', status: 'approved', assignmentKind: 'primary', sourceOccurrenceId: 'december' };
    decemberBatch.set(db.doc(`ActivityReports/${employeeId}`), activity);
    if (employeeId === 'eligible') decemberBatch.set(db.doc('ActivityReports/duplicate'), activity);
  }
  await decemberBatch.commit();
  async function reconcile() {
    await syncSatpamDutyReconciliation(period, 'tester');
    return (await resultRef.get()).data()!;
  }

  assert.equal((await reconcile()).ready, false);
  assert.equal((await slip.get()).data()?.revision, 3);
  await occurrence.set({ teamId, dutyDate, payrollPeriod: period, status: 'approved' });
  const december = await reconcile();
  assert.equal(december.ready, true);
  assert.equal(december.employees.eligible.worked, 1);
  assert.deepEqual(Object.keys(december.employees).filter((id) => december.employees[id].awarded), ['eligible']);
  assert.equal((await rekap.get()).data()?.entries.eligible.values.bonusPresensiTriwulanan, 300_000);
  assert.equal((await slip.get()).data()?.totalEarnings, 1_300_000);
  assert.equal((await slip.get()).data()?.revision, 4);
  assert.equal((await lockedSlip.get()).data()?.revision, 3);
  await reconcile();
  assert.equal((await slip.get()).data()?.revision, 4);
  assert.equal((await db.collection('FinancialAuditLogs').get()).size, 1);

  const decemberAward = db.doc('PayrollSlipStates/2026_11_novemberAward');
  await decemberAward.update({ 'lockedSnapshot.earnings': [bonusLine(0)] });
  assert.equal((await reconcile()).ready, false);
  assert.equal((await slip.get()).data()?.totalEarnings, 1_000_000);
  assert.equal((await slip.get()).data()?.revision, 5);
  await decemberAward.update({ 'lockedSnapshot.earnings': [bonusLine(300_000)] });
  assert.equal((await reconcile()).ready, true);
  await db.doc('PayrollPeriods/2026-12').set({ attendanceStatus: 'closed' });
  const months = Object.fromEntries(employees.map((id) => [id, { assigned: 25, worked: 26, awarded: false }]));
  const january = await db.runTransaction((transaction) => evaluateSatpamQuarterlyBonus(transaction, {
    period: '2027-01', ready: true, employees: months, generatedAtIso: new Date().toISOString(),
  }));
  assert.equal(january.ready, true);
  assert.equal(january.employees.eligible.awarded, false);
  assert.equal(january.employees.octoberAward.awarded, true);
  assert.equal(january.employees.novemberAward.awarded, false);
  assert.equal(matchesSatpamQuarterlyBonus([bonusLine(300_000), bonusLine(300_000)], 300_000), false);

  await assert.rejects(reconcile(), /sudah ditutup/);
  assert.equal((await lockedSlip.get()).data()?.revision, 3);
  await db.terminate();
  console.log('Satpam quarterly bonus history, payouts, reset, idempotency and locked slip checks passed.');
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
