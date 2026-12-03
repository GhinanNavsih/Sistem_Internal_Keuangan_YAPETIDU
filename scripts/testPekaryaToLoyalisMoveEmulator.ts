/**
 * End-to-end integration test for moving mis-routed Pekarya department attendance
 * rows to Presensi Loyalis against the local Auth + Firestore emulators.
 */
import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';

const PROJECT = 'demo-pekarya-loyalis-move';
const PERIOD = '2026-12';
const REVISION_ID = '2026_12__r0001';

async function main() {
  if (
    process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID !== PROJECT ||
    !/^(localhost|127\.0\.0\.1):8188$/.test(process.env.FIRESTORE_EMULATOR_HOST || '') ||
    !/^(localhost|127\.0\.0\.1):9198$/.test(process.env.FIREBASE_AUTH_EMULATOR_HOST || '')
  ) {
    throw new Error(`This test requires the ${PROJECT} Firestore and Auth emulators.`);
  }

  const { adminDb: db } = await import('../src/lib/firebase-admin');
  const { GET: getPekarya } = await import('../src/app/api/attendance/pekarya/route');
  const { POST: manualLink, DELETE: deleteManualLink } = await import('../src/app/api/attendance/pekarya/manual-link/route');
  const { GET: getImports } = await import('../src/app/api/attendance/imports/route');
  const { periodFridayDates } = await import('../src/lib/payroll/calendar');
  const { annualPaidLeaveDocumentId } = await import('../src/lib/server/annualPaidLeave');
  const { AUTO_ABSENCE_LEAVE_SOURCE } = await import('../src/lib/payroll/loyalisAutoLeave');

  async function signUp(email: string, role: string, permittedCategories: string[] = []) {
    const response = await fetch(
      `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, password: 'password123', returnSecureToken: true }),
      },
    );
    const identity = await response.json();
    assert.ok(identity.idToken, JSON.stringify(identity));
    await db.doc(`users/${identity.localId}`).set({
      role,
      displayName: email,
      permittedCategories,
    });
    return `Bearer ${identity.idToken}`;
  }

  async function callRoute(
    handler: (req: NextRequest) => Promise<Response>,
    url: string,
    method: string,
    authorization: string,
    body?: unknown,
  ) {
    const req = new NextRequest(url, {
      method,
      headers: {
        authorization,
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const res = await handler(req);
    return { status: res.status, json: await res.json() };
  }

  const superAdmin = await signUp('super@example.test', 'super_admin');
  const loyalisAdmin = await signUp('loyalis@example.test', 'loyalis_admin');
  const satpamHead = await signUp('kasatpam@example.test', 'satker_head', ['SATPAM']);
  const pekaryaHead = await signUp('kapekarya@example.test', 'satker_head', ['PEKARYA']);

  const fridays = new Set(periodFridayDates(PERIOD));
  const workDates: string[] = [];
  for (let day = 1; day <= 31; day += 1) {
    const date = `${PERIOD}-${String(day).padStart(2, '0')}`;
    if (!fridays.has(date)) workDates.push(date);
  }

  await db.doc(`PayrollPeriods/${PERIOD}`).set({
    period: PERIOD,
    attendanceStatus: 'open',
    workCalendar: { revision: 1, premiumDates: [...fridays] },
  });

  // Ex-Pekarya worker converted to Loyalis in the same period, still labelled "CS" in the fingerprint export.
  await db.doc('Employees_BlueCollar/BC_WAHYUDI').set({
    employeeId: 'BC_WAHYUDI',
    name: 'Muhammad Wahyudi',
    employment: { status: 'inactive', jobCategory: 'PEKARYA', startDate: '2019-01-01' },
    flags: { isActive: false, isPayrollEligible: false },
    conversion: { previousNipy: '13011110002', toEmployeeId: 'Loyalis_WAHYUDI', effectivePeriod: PERIOD },
  });
  await db.doc('Employees_Loyalis/Loyalis_WAHYUDI').set({
    nipy: '13011110002',
    personal_info: {
      name: 'Muhammad Wahyudi',
      status: 'AKTIF',
      employee_id_niy: '13011110002',
    },
    employment_profile: {
      department_unit: 'Layanan Kampus',
      date_of_hire: '2018-01-01',
    },
    conversion: { fromEmployeeId: 'BC_WAHYUDI', effectivePeriod: PERIOD },
  });
  // Unrelated Loyalis employee with absent logs who must not be reconciled during a single-employee move.
  await db.doc('Employees_Loyalis/Loyalis_OTHER_ABSENT').set({
    nipy: '15010320888',
    personal_info: { name: 'Pegawai Lain Absen', status: 'AKTIF', employee_id_niy: '15010320888' },
    employment_profile: { department_unit: 'REKTORAT', date_of_hire: '2018-01-01' },
  });
  // Existing active Loyalis employee whose REKTORAT row uses short PIN "77", colliding with an unrelated CS row.
  await db.doc('Employees_Loyalis/Loyalis_PIN77').set({
    nipy: '15010320077',
    personal_info: { name: 'Budi Pemilik Pin', status: 'AKTIF', employee_id_niy: '15010320077' },
    employment_profile: { department_unit: 'REKTORAT', date_of_hire: '2024-01-01' },
  });

  const rows: Array<Record<string, unknown>> = [];
  for (const date of workDates) {
    rows.push({
      rowNumber: rows.length + 1,
      nipy: '13011110002',
      identifierSource: 'NIPY',
      sourceNipy: '13011110002',
      sourcePin: '57',
      name: 'Muhammad Wahyudi',
      department: 'CS',
      date,
      workStatus: 'HADIR',
      scanIn: '07:00:00',
      scanOut: '16:00:00',
      issues: [],
    });
    rows.push({
      rowNumber: rows.length + 1,
      nipy: '77',
      identifierSource: 'PIN',
      sourceNipy: '77',
      sourcePin: '77',
      name: 'Budi Pemilik Pin',
      department: 'REKTORAT',
      date,
      workStatus: 'HADIR',
      scanIn: '07:00:00',
      scanOut: '16:00:00',
      issues: [],
    });
  }
  // Short-PIN CS row that will be moved unlinked without colliding with Budi Pemilik Pin.
  rows.push({
    rowNumber: rows.length + 1,
    nipy: '77',
    identifierSource: 'PIN',
    sourceNipy: '77',
    sourcePin: '77',
    name: 'Tamu CS Sementara',
    department: 'CS',
    date: workDates[0],
    workStatus: 'HADIR',
    scanIn: '07:15:00',
    scanOut: '16:00:00',
    issues: [],
  });

  await db.doc(`AttendanceImportRevisions/${REVISION_ID}`).set({
    period: PERIOD,
    revision: 1,
    status: 'active',
  });
  await Promise.all(
    rows.map((row, index) =>
      db.doc(`AttendanceImportRows/${REVISION_ID}_${index}`).set({ ...row, revisionId: REVISION_ID }),
    ),
  );
  await db.doc(`AttendanceImports/${PERIOD}`).set({
    period: PERIOD,
    activeRevision: 1,
    activeRevisionId: REVISION_ID,
  });

  // Pre-existing saved LoyalisPresence marks Loyalis_WAHYUDI as missing from Excel before the move.
  await db.doc('LoyalisPresence/2026_12').set({
    period: PERIOD,
    workingDays: workDates.length,
    expectedHours: 6.5,
    status: 'draft',
    entries: {
      Loyalis_WAHYUDI: {
        employeeId: 'Loyalis_WAHYUDI',
        nipy: '13011110002',
        name: 'Muhammad Wahyudi',
        excelName: '',
        excelDepartment: '',
        matchedBy: 'none',
        isNotFoundInExcel: true,
        hadir: 0,
        telat: 0,
        pulangCepat: 0,
        alphaCount: workDates.length,
        cutiCount: 0,
        sickCount: 0,
        gantiLiburCount: 0,
        stratum: 0,
        netBonus: 0,
        dailyLogs: [],
      },
      Loyalis_PIN77: {
        employeeId: 'Loyalis_PIN77',
        nipy: '77',
        name: 'Budi Pemilik Pin',
        excelName: 'Budi Pemilik Pin',
        excelDepartment: 'REKTORAT',
        matchedBy: 'nipy',
        isNotFoundInExcel: false,
        hadir: workDates.length,
        telat: 0,
        pulangCepat: 0,
        alphaCount: 0,
        cutiCount: 0,
        sickCount: 0,
        gantiLiburCount: 0,
        stratum: 1,
        netBonus: 250_000,
        dailyLogs: [],
      },
      Loyalis_OTHER_ABSENT: {
        employeeId: 'Loyalis_OTHER_ABSENT',
        nipy: '15010320888',
        name: 'Pegawai Lain Absen',
        excelName: 'Pegawai Lain Absen',
        excelDepartment: 'REKTORAT',
        matchedBy: 'nipy',
        isNotFoundInExcel: false,
        hadir: workDates.length - 1,
        stratum: 5,
        netBonus: 0,
        dailyLogs: [{ Tanggal: '01-12-2026', 'Jam kerja': 'Tidak Hadir', 'Scan masuk': '', 'Scan pulang': '' }],
      },
    },
  });
  const wahyudiAutoLeaveId = annualPaidLeaveDocumentId('Loyalis_WAHYUDI', '2026-12-01');
  await db.doc(`AnnualPaidLeaveRequests/${wahyudiAutoLeaveId}`).set({
    employeeId: 'Loyalis_WAHYUDI',
    employeeName: 'Muhammad Wahyudi',
    employeeKind: 'loyalis',
    category: 'LOYALIS',
    leaveDate: '2026-12-01',
    period: PERIOD,
    year: 2026,
    status: 'approved',
    source: AUTO_ABSENCE_LEAVE_SOURCE,
    revision: 1,
  });
  await db.doc(`AnnualPaidLeavePayrollPosts/${wahyudiAutoLeaveId}`).set({
    employeeId: 'Loyalis_WAHYUDI',
    employeeKind: 'loyalis',
    category: 'LOYALIS',
    leaveDate: '2026-12-01',
    period: PERIOD,
    payType: 'paid_leave',
    status: 'posted',
  });
  await db.doc('AnnualPaidLeaveBalances/Loyalis_WAHYUDI__2026').set({
    employeeId: 'Loyalis_WAHYUDI',
    employeeKind: 'loyalis',
    employeeCollection: 'Employees_Loyalis',
    year: 2026,
    entitlementDays: 3,
    usedDays: 1,
    reservedDays: 0,
    balanceRevision: 1,
    serviceDate: '2018-01-01',
  });
  await db.doc('PayrollSlipStates/2026_12_Loyalis_WAHYUDI').set({
    id: '2026_12_Loyalis_WAHYUDI',
    period: '2026_12',
    employeeId: 'Loyalis_WAHYUDI',
    employeeName: 'Muhammad Wahyudi',
    employeeType: 'loyalis',
    status: 'draft',
    earnings: [{ label: 'Bonus Presensi', amount: 0 }],
    deductions: [],
    taxes: [],
  });

  // 1. Before move: CS row appears in Pekarya departmentUnmatched and Loyalis_WAHYUDI is suggested.
  const initialPekarya = await callRoute(
    getPekarya,
    `http://localhost/api/attendance/pekarya?period=${PERIOD}&category=PEKARYA`,
    'GET',
    superAdmin,
  );
  assert.equal(initialPekarya.status, 200);
  const wahyudiUnmatched = initialPekarya.json.exceptions?.departmentUnmatched?.find(
    (row: { sourceNipy: string }) => row.sourceNipy === '13011110002',
  );
  const tamuUnmatched = initialPekarya.json.exceptions?.departmentUnmatched?.find(
    (row: { sourceNipy: string; sourceName: string }) =>
      row.sourceNipy === '77' && row.sourceName === 'Tamu CS Sementara',
  );
  assert.ok(wahyudiUnmatched, 'CS row for converted worker should appear in Pekarya departmentUnmatched');
  assert.ok(tamuUnmatched, 'Short-PIN CS row should appear in Pekarya departmentUnmatched');
  const wahyudiCandidate = initialPekarya.json.loyalisLinkCandidates?.find(
    (c: { employeeId: string }) => c.employeeId === 'Loyalis_WAHYUDI',
  );
  assert.ok(wahyudiCandidate, 'Converted Loyalis worker should appear in loyalisLinkCandidates');
  assert.equal(wahyudiCandidate.convertedThisPeriod, true);

  // loyalis_admin also receives loyalisLinkCandidates on Pekarya view while unrouted stays restricted.
  const loyalisAdminPekarya = await callRoute(
    getPekarya,
    `http://localhost/api/attendance/pekarya?period=${PERIOD}&category=PEKARYA`,
    'GET',
    loyalisAdmin,
  );
  assert.equal(loyalisAdminPekarya.status, 200);
  assert.ok(
    loyalisAdminPekarya.json.loyalisLinkCandidates?.some(
      (c: { employeeId: string }) => c.employeeId === 'Loyalis_WAHYUDI',
    ),
  );

  const importsBeforeMove = await callRoute(
    getImports,
    `http://localhost/api/attendance/imports?scope=loyalis&period=${PERIOD}`,
    'GET',
    loyalisAdmin,
  );
  assert.equal(importsBeforeMove.status, 200, JSON.stringify(importsBeforeMove.json));
  assert.ok(Array.isArray(importsBeforeMove.json.loyalisRows));
  assert.ok(
    !importsBeforeMove.json.loyalisRows.some(
      (row: { employeeId?: string | null; nipy?: string | null }) =>
        row.employeeId === 'Loyalis_WAHYUDI' || row.nipy === '13011110002',
    ),
    'CS row must not appear in scope=loyalis before move',
  );

  // 2. Role guards:
  // loyalis_admin cannot link onto Pekarya.
  const forbiddenPekaryaLink = await callRoute(
    manualLink,
    'http://localhost/api/attendance/pekarya/manual-link',
    'POST',
    loyalisAdmin,
    {
      period: PERIOD,
      targetSystem: 'pekarya',
      sourceKey: wahyudiUnmatched.sourceKey,
      sourceNipy: '13011110002',
      sourceName: 'Muhammad Wahyudi',
      employeeId: 'BC_WAHYUDI',
      requestId: 'loyalis-admin-pekarya-403',
    },
  );
  assert.equal(forbiddenPekaryaLink.status, 403);

  // satker_head limited to SATPAM cannot move a CS row to Loyalis.
  const forbiddenSatkerMove = await callRoute(
    manualLink,
    'http://localhost/api/attendance/pekarya/manual-link',
    'POST',
    satpamHead,
    {
      period: PERIOD,
      targetSystem: 'loyalis',
      sourceKey: wahyudiUnmatched.sourceKey,
      sourceNipy: '13011110002',
      sourceName: 'Muhammad Wahyudi',
      sourceDepartment: 'CS',
      employeeId: 'Loyalis_WAHYUDI',
      requestId: 'satpam-cs-loyalis-403',
    },
  );
  assert.equal(forbiddenSatkerMove.status, 403, JSON.stringify(forbiddenSatkerMove.json));

  // satker_head covering PEKARYA IS permitted for CS -> Loyalis.
  // (We test loyalis_admin for the actual move below; verify satker_head without PEKARYA fails and loyalis_admin succeeds.)
  assert.ok(pekaryaHead);

  // 3. Move Muhammad Wahyudi (CS) to Loyalis matched to Loyalis_WAHYUDI.
  const movePayload = {
    period: PERIOD,
    targetSystem: 'loyalis',
    sourceKey: wahyudiUnmatched.sourceKey,
    sourceNipy: '13011110002',
    sourceName: 'Muhammad Wahyudi',
    sourceDepartment: 'CS',
    employeeId: 'Loyalis_WAHYUDI',
    requestId: 'move-wahyudi-to-loyalis-1',
  };
  const moveRes = await callRoute(
    manualLink,
    'http://localhost/api/attendance/pekarya/manual-link',
    'POST',
    loyalisAdmin,
    movePayload,
  );
  assert.equal(moveRes.status, 201, JSON.stringify(moveRes.json));
  assert.equal(moveRes.json.movedToLoyalis, true);
  assert.equal(moveRes.json.employeeId, 'Loyalis_WAHYUDI');
  assert.equal(moveRes.json.loyalisPresenceUpdated, true);

  // Idempotent replay returns 200 without duplicating audit logs.
  const moveRetry = await callRoute(
    manualLink,
    'http://localhost/api/attendance/pekarya/manual-link',
    'POST',
    loyalisAdmin,
    movePayload,
  );
  assert.equal(moveRetry.status, 201, JSON.stringify(moveRetry.json));
  assert.equal(moveRetry.json.idempotent, true);

  const afterMovePekarya = await callRoute(
    getPekarya,
    `http://localhost/api/attendance/pekarya?period=${PERIOD}&category=PEKARYA`,
    'GET',
    superAdmin,
  );
  assert.equal(afterMovePekarya.status, 200);
  assert.ok(
    !afterMovePekarya.json.exceptions?.departmentUnmatched?.some(
      (row: { sourceNipy: string }) => row.sourceNipy === '13011110002',
    ),
    'Moved CS row should be removed from Pekarya departmentUnmatched',
  );

  const importsAfterMove = await callRoute(
    getImports,
    `http://localhost/api/attendance/imports?scope=loyalis&period=${PERIOD}`,
    'GET',
    loyalisAdmin,
  );
  assert.equal(importsAfterMove.status, 200);
  const movedRow = importsAfterMove.json.loyalisRows?.find(
    (row: { employeeId?: string | null }) => row.employeeId === 'Loyalis_WAHYUDI',
  );
  assert.ok(movedRow, `Expected Loyalis_WAHYUDI in scope=loyalis: ${JSON.stringify(importsAfterMove.json.loyalisRows)}`);
  assert.equal(movedRow.movedFromPekarya, true);
  assert.equal(movedRow.nipy, '13011110002');
  assert.equal(movedRow.dailyLogs.length, workDates.length);

  // Existing saved LoyalisPresence/2026_12 is updated in place and draft payslip propagates.
  const updatedPresence = (await db.doc('LoyalisPresence/2026_12').get()).data()!;
  const updatedEntry = updatedPresence.entries?.Loyalis_WAHYUDI;
  assert.ok(updatedEntry, 'Loyalis_WAHYUDI entry must exist in LoyalisPresence/2026_12');
  assert.equal(updatedEntry.isNotFoundInExcel, false);
  assert.equal(updatedEntry.activeDaysCount, workDates.length);
  assert.equal(updatedEntry.dailyLogs.length, workDates.length);
  assert.equal(updatedEntry.stratum, 1);
  assert.equal(updatedEntry.netBonus, 250_000);
  assert.ok(updatedPresence.lastPekaryaMoveAt);
  assert.deepEqual(updatedPresence.lastPekaryaMovedEmployeeIds, ['Loyalis_WAHYUDI']);

  const updatedSlip = (await db.doc('PayrollSlipStates/2026_12_Loyalis_WAHYUDI').get()).data()!;
  assert.ok(
    Array.isArray(updatedSlip.earnings) &&
      updatedSlip.earnings.some(
        (item: { label?: string; amount?: number }) =>
          item.label?.toLowerCase().includes('bonus presensi') && Number(item.amount) === 250_000,
      ),
    `Draft slip Bonus Presensi should propagate to 250000: ${JSON.stringify(updatedSlip)}`,
  );

  const auditLogsSnap = await db.collection('FinancialAuditLogs')
    .where('requestId', '==', 'move-wahyudi-to-loyalis-1')
    .get();
  assert.equal(auditLogsSnap.size, 1, 'Idempotent move must write exactly one audit log');

  // Auto-cuti reconciliation ran only for Loyalis_WAHYUDI (releasing his stale auto-leave)
  // and did not touch unrelated Loyalis_OTHER_ABSENT.
  const releasedAutoLeave = (
    await db.doc(`AnnualPaidLeaveBalances/Loyalis_WAHYUDI__2026`).get()
  ).data();
  assert.equal(releasedAutoLeave?.usedDays, 0);
  const wahyudiPostSnap = await db
    .doc(`AnnualPaidLeavePayrollPosts/${wahyudiAutoLeaveId}`)
    .get();
  assert.equal(wahyudiPostSnap.exists, false);
  const unrelatedAutoLeaves = await db
    .collection('AnnualPaidLeaveRequests')
    .where('employeeId', '==', 'Loyalis_OTHER_ABSENT')
    .get();
  assert.equal(unrelatedAutoLeaves.size, 0, 'Other Loyalis employees must not be reconciled on single move');

  // 4. Unlinked move for colliding short-PIN CS row ("77") must stay unmatched and not hijack Loyalis_PIN77.
  const unlinkedMoveRes = await callRoute(
    manualLink,
    'http://localhost/api/attendance/pekarya/manual-link',
    'POST',
    pekaryaHead,
    {
      period: PERIOD,
      targetSystem: 'loyalis',
      sourceKey: tamuUnmatched.sourceKey,
      sourceNipy: '77',
      sourceName: 'Tamu CS Sementara',
      sourceDepartment: 'CS',
      employeeId: '',
      requestId: 'move-unlinked-77-to-loyalis',
    },
  );
  assert.equal(unlinkedMoveRes.status, 201, JSON.stringify(unlinkedMoveRes.json));
  assert.equal(unlinkedMoveRes.json.movedToLoyalis, true);
  assert.equal(unlinkedMoveRes.json.employeeId, '');

  const stalePresence = (await db.doc('LoyalisPresence/2026_12').get()).data()!;
  assert.equal(stalePresence.sourceImportStale, true);

  const importsAfterUnlinked = await callRoute(
    getImports,
    `http://localhost/api/attendance/imports?scope=loyalis&period=${PERIOD}`,
    'GET',
    loyalisAdmin,
  );
  assert.equal(importsAfterUnlinked.status, 200);
  const tamuRow = importsAfterUnlinked.json.loyalisRows?.find(
    (row: { excelName?: string }) => row.excelName === 'Tamu CS Sementara',
  );
  const pin77Row = importsAfterUnlinked.json.loyalisRows?.find(
    (row: { excelName?: string }) => row.excelName === 'Budi Pemilik Pin',
  );
  assert.ok(tamuRow, 'Unlinked moved CS row should appear in scope=loyalis');
  assert.equal(tamuRow.employeeId, null);
  assert.equal(tamuRow.movedFromPekarya, true);
  assert.equal(tamuRow.dailyLogs.length, 1);
  assert.ok(
    pin77Row && !pin77Row.movedFromPekarya && pin77Row.dailyLogs.length === workDates.length,
    'Existing short-PIN REKTORAT worker logs must remain isolated and not marked movedFromPekarya',
  );

  // 5. DELETE manual link reverts the unlinked CS move back to Pekarya departmentUnmatched.
  const deleteRes = await callRoute(
    deleteManualLink,
    `http://localhost/api/attendance/pekarya/manual-link?period=${PERIOD}&sourceKey=${encodeURIComponent(tamuUnmatched.sourceKey)}&sourceNipy=77&sourceName=${encodeURIComponent('Tamu CS Sementara')}&requestId=delete-unlinked-77`,
    'DELETE',
    loyalisAdmin,
  );
  assert.equal(deleteRes.status, 200, JSON.stringify(deleteRes.json));

  const pekaryaAfterDelete = await callRoute(
    getPekarya,
    `http://localhost/api/attendance/pekarya?period=${PERIOD}&category=PEKARYA`,
    'GET',
    superAdmin,
  );
  assert.equal(pekaryaAfterDelete.status, 200);
  assert.ok(
    pekaryaAfterDelete.json.exceptions?.departmentUnmatched?.some(
      (row: { sourceNipy: string; sourceName: string }) =>
        row.sourceNipy === '77' && row.sourceName === 'Tamu CS Sementara',
    ),
    'Reverted CS row should reappear in Pekarya departmentUnmatched after DELETE',
  );

  // 6. Closed period blocks moves.
  await db.doc(`PayrollPeriods/${PERIOD}`).update({ attendanceStatus: 'closed' });
  const closedMoveRes = await callRoute(
    manualLink,
    'http://localhost/api/attendance/pekarya/manual-link',
    'POST',
    loyalisAdmin,
    {
      period: PERIOD,
      targetSystem: 'loyalis',
      sourceKey: tamuUnmatched.sourceKey,
      sourceNipy: '77',
      sourceName: 'Tamu CS Sementara',
      sourceDepartment: 'CS',
      employeeId: '',
      requestId: 'closed-period-move-blocked',
    },
  );
  assert.equal(closedMoveRes.status, 409);

  console.log('PASS: Pekarya -> Loyalis manual-link move, RBAC, idempotency, LoyalisPresence update, slip propagation, short-PIN isolation, revert, and closed-period guard passed.');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
