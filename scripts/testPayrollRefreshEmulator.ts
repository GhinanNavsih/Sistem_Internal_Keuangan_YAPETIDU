/** Real payroll save API against Auth + Firestore emulators. Koperasi HTTP is a fixture. */
import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';

const PROJECT = 'demo-payroll-refresh';
async function main() {
  if (process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID !== PROJECT ||
    !/^(127\.0\.0\.1|localhost):8188$/.test(process.env.FIRESTORE_EMULATOR_HOST || '') ||
    !/^(127\.0\.0\.1|localhost):9198$/.test(process.env.FIREBASE_AUTH_EMULATOR_HOST || '')) {
    throw new Error('Refusing to run outside demo-payroll-refresh emulators.');
  }
  const { adminDb } = await import('../src/lib/firebase-admin');
  const { hashKoperasiInstallmentPlan } = await import('../src/lib/server/koperasiPayrollBridge');
  process.env.KOPERASI_PAYROLL_BRIDGE_URL = 'https://koperasi-refresh-fixture.test';
  process.env.KOPERASI_PAYROLL_HMAC_SECRET = 'emulator-fixture-secret-for-refresh-only';
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, options) => {
    if (String(input) === process.env.KOPERASI_PAYROLL_BRIDGE_URL) {
      const command = JSON.parse(String(options?.body));
      if (command.action === 'apply') {
        assert.ok(['2027_01_Loyalis_Ter', '2027_01_BC_Bpjs', '2026_12_Loyalis_Final'].includes(command.slipId));
        return Response.json({
          schemaVersion: 1, operationId: command.operationId, payrollPeriod: command.payrollPeriod,
          planHash: command.plan.planHash, status: 'not_applicable', loans: [],
        });
      }
      assert.equal(command.action, 'preview', 'refresh never advances Koperasi installments');
      const plan = { schemaVersion: 1 as const, payrollPeriod: command.payrollPeriod,
        matchType: 'none' as const, resolvedUserId: null, expectedDeduction: 0, loans: [] };
      return Response.json({ ...plan, planHash: hashKoperasiInstallmentPlan(plan) });
    }
    assert.match(String(input), /^http:\/\/(127\.0\.0\.1|localhost):/, 'no production HTTP requests');
    return originalFetch(input, options);
  };
  try {
    const { POST } = await import('../src/app/api/payroll/slips/route');
    const signup = await fetch(`http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ returnSecureToken: true }),
    });
    const identity = await signup.json();
    await adminDb.doc(`users/${identity.localId}`).set({ role: 'super_admin', displayName: 'Refresh reviewer' });
    const headers = { authorization: `Bearer ${identity.idToken}`, 'content-type': 'application/json' };
    const period = '2026_10';
    await adminDb.doc('PayrollPeriods/2026-10').set({ attendanceStatus: 'open' });
    await adminDb.doc('Employees_Loyalis/Loyalis_Refresh').set({ personal_info: { name: 'Refresh test', status: 'AKTIF' } });
    const ref = adminDb.doc(`PayrollSlipStates/${period}_Loyalis_Refresh`);
    const seed = async (status = 'draft', revision = 1) => ref.set({ employeeId: 'Loyalis_Refresh', period, status,
      earnings: [{ label: 'Gaji Pokok', amount: 7000000 }], deductions: [], taxApplied: true, revision });
    await seed();
    const body = { action: 'save_draft', employeeId: 'Loyalis_Refresh', period,
      earnings: [{ label: 'Gaji Pokok', amount: 8000000 }], deductions: [], expectedRevision: 1 };
    const call = async (requestId: string, extra: Record<string, unknown> = {}, authorization = headers.authorization) => {
      const response = await POST(new NextRequest('http://localhost/api/payroll/slips', {
        method: 'POST', headers: { ...headers, authorization }, body: JSON.stringify({ ...body, requestId, ...extra }),
      }));
      return { status: response.status, data: await response.json() };
    };
    const saved = await call('refresh-save-0001');
    assert.equal(saved.status, 201, JSON.stringify(saved.data));
    assert.equal(saved.data.revision, 2);
    assert.equal(saved.data.taxApplied, true);
    assert.equal(saved.data.totalTax, 400000);
    assert.deepEqual(saved.data.earnings, (await ref.get()).data()?.earnings, 'UI receives canonical persisted rows');
    const replay = await call('refresh-save-0001');
    assert.equal(replay.status, 200);
    assert.equal(replay.data.idempotent, true);
    assert.equal(replay.data.revision, 2);
    assert.equal(replay.data.taxApplied, true);
    assert.equal((await ref.get()).data()?.revision, 2, 'retry does not save twice');
    assert.equal((await call('refresh-stale-0002')).status, 409);
    assert.equal((await call('refresh-null-0003', { expectedRevision: null })).status, 409);
    assert.equal((await call('refresh-negative-0004', { expectedRevision: -1 })).status, 400);
    assert.equal((await call('refresh-fraction-0005', { expectedRevision: 1.5 })).status, 400);
    assert.equal((await call('refresh-unauth-0006', {}, '')).status, 401);
    await adminDb.doc(`users/${identity.localId}`).update({ role: 'loyalis' });
    assert.equal((await call('refresh-forbidden-0006')).status, 403);
    await adminDb.doc(`users/${identity.localId}`).update({ role: 'super_admin' });
    await seed();
    const concurrent = await Promise.all([call('refresh-concurrent-a'), call('refresh-concurrent-b')]);
    assert.deepEqual(concurrent.map(r => r.status).sort(), [201, 409], 'stale comparison cannot overwrite a concurrent save');
    for (const status of ['locked', 'payment_created', 'paid', 'confirmed']) {
      await seed(status);
      assert.equal((await call(`refresh-immutable-${status}`)).status, 409);
    }
    await seed();
    await adminDb.doc('PayrollPeriods/2026-10').update({ attendanceStatus: 'closed' });
    assert.equal((await call('refresh-closed-0007')).status, 409);
    await adminDb.doc('PayrollPeriods/2026-10').update({ attendanceStatus: 'open' });
    await ref.delete();
    const created = await call('refresh-new-slip-0008', { expectedRevision: null });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    assert.equal((await ref.get()).data()?.revision, 1);
    assert.equal((await adminDb.collection('FinancialAuditLogs').where('action', '==', 'SAVE_DRAFT').get()).size, 3,
      'only the three successful writes create financial audit records');
    console.log('PASS refresh API: persistence, canonical response, tax selection, idempotent retry, stale/new-draft conflicts, concurrent saves, authorization, immutable slips and closed periods');

    const { POST: closePeriod } = await import('../src/app/api/payroll/periods/route');
    const close = (stream = false) => closePeriod(new NextRequest('http://localhost/api/payroll/periods', {
      method: 'POST', headers: { ...headers, ...(stream ? { 'x-progress-stream': '1' } : {}) },
      body: JSON.stringify({ period: '2026-06', attendanceStatus: 'closed' }),
    }));
    const closePeriodRef = adminDb.doc('PayrollPeriods/2026-06');
    const savedRef = adminDb.doc('PayrollSlipStates/2026_06_Loyalis_Refresh');
    await adminDb.doc('Employees_Loyalis/Loyalis_Missing').set({ personal_info: { name: 'Missing employee', status: 'AKTIF' } });
    await savedRef.set({ ...(await ref.get()).data(), period: '2026_06', revision: 7, koperasiInstallmentPlan: null });

    const missing = (await (await close(true)).text()).trim().split('\n').map(line => JSON.parse(line)).at(-1);
    assert.equal(missing.status, 409);
    assert.deepEqual(missing.details.map(({ name }: { name: string }) => name), ['Missing employee']);
    assert.equal((await closePeriodRef.get()).exists, false, 'missing drafts prevent closure');

    const prepare = { period: '2026_06', employeeId: 'Loyalis_Missing', expectedRevision: null };
    assert.equal((await call('close-create-draft-001', prepare)).status, 201);
    const invalid = await close();
    assert.equal(invalid.status, 409);
    assert.deepEqual((await invalid.json()).details.map(({ name }: { name: string }) => name), ['Refresh test']);
    assert.equal((await closePeriodRef.get()).exists, false, 'an invalid saved plan prevents closure');
    assert.equal((await call('close-resave-draft-002', { period: '2026_06', expectedRevision: 7 })).status, 201);
    const existingDraft = (await savedRef.get()).data();

    assert.equal((await close()).status, 201);
    const closed = await closePeriodRef.get();
    assert.equal(closed.get('attendanceStatus'), 'closed');
    assert.deepEqual(closed.get('payrollRosterSeal.employeeIds'), ['Loyalis_Missing', 'Loyalis_Refresh']);
    assert.deepEqual((await savedRef.get()).data(), existingDraft, 'closure preserves the existing draft and its revision');
    const createdDraft = await adminDb.doc('PayrollSlipStates/2026_06_Loyalis_Missing').get();
    assert.equal(createdDraft.get('status'), 'draft');
    assert.equal(createdDraft.get('lockedSnapshot'), undefined);
    assert.equal((await close()).status, 200, 'repeated closure succeeds without rewriting the seal');
    console.log('PASS period closure API: named missing and invalid drafts, roster seal, preserved drafts, and idempotency');

    const terEmployee = 'Loyalis_Ter';
    const terPeriod = '2027_01';
    const terTarget = { employeeId: terEmployee, period: terPeriod };
    const terRef = adminDb.doc(`PayrollSlipStates/${terPeriod}_${terEmployee}`);
    const terPeriodRef = adminDb.doc('PayrollPeriods/2027-01');
    await adminDb.doc(`Employees_Loyalis/${terEmployee}`).set({
      personal_info: { name: 'TER test', status: 'AKTIF' },
      ptkp_status: 'K/2',
    });
    const source = adminDb.doc('Employees_Loyalis/' + terEmployee + '/BpjsContributions/2026-12');
    const contribution = {
      schemaVersion: 1, employeeId: terEmployee, employeeCollection: 'Employees_Loyalis',
      effectiveFromPeriod: '2026-12',
      employmentContributions: { jkk: 7970, jkm: 9962, jht: { total: 189283.90 }, jp: { total: 99623.10 }, sourceTotal: 306839 },
      healthContributions: { sourceTotal: 166039 },
    };
    const laborRows = [
      { label: 'Jaminan Kecelakaan Kerja', amount: 7970 },
      { label: 'Jaminan Kematian', amount: 9962 },
      { label: 'Jaminan Hari Tua', amount: 189284 },
      { label: 'Jaminan Pensiun', amount: 0 },
    ];
    const bundledEarnings = [
      { label: 'Tunjangan', amount: 8_142_784 }, { label: 'Bonus Presensi', amount: 250_000 },
      { label: 'T. BPJS TK', amount: 207216 },
    ];
    await source.set(contribution);
    const draft = (amount: number, expectedRevision: number | null) => ({
      ...terTarget, earnings: [{ label: 'Tunjangan', amount }], expectedRevision,
    });
    const auto = await call('ter-bulk-create-0001', draft(8_600_000, null));
    assert.equal(auto.status, 201, JSON.stringify(auto.data));
    assert.equal(auto.data.totalTax, 86_000, 'bulk draft creation must apply TER without a tax command');
    assert.equal(auto.data.taxMethod, 'ter');
    assert.equal(auto.data.ptkpStatus, 'K/2');
    assert.equal(auto.data.terCategory, 'B');
    assert.equal(auto.data.pph21Gross, 8_600_000);
    assert.equal(auto.data.netSalary, 8_514_000);
    const below = await call('ter-below-limit-0002', draft(6_000_000, 1));
    assert.equal(below.status, 201);
    assert.equal(below.data.totalTax, 0);
    assert.equal(below.data.taxApplied, false);
    assert.equal(below.data.taxMethod, 'ter', 'zero withholding retains the method');
    const adjusted = await call('ter-bulk-refresh-0003', {
      ...draft(8_600_000, 2), taxApplied: false, taxMethod: 'legacy_5pct', ptkpStatus: 'TK/0',
      earnings: bundledEarnings,
      deductions: [
        { label: 'Koperasi Rochmad', amount: 100_000 },
        { label: 'Potongan Bonus Presensi', amount: 100_000 },
      ],
    });
    assert.equal(adjusted.status, 201);
    assert.equal(adjusted.data.totalTax, 83_771, 'the server taxes earned attendance and assumes the employer JHT share');
    assert.equal(adjusted.data.pph21Gross, 8_377_132);
    assert.equal(adjusted.data.pph21BpjsEstimated, true);
    assert.equal(adjusted.data.pph21BpjsPending, false);
    assert.equal(adjusted.data.ptkpStatus, 'K/2');
    assert.equal(adjusted.data.netSalary, 8_316_229, 'Koperasi lowers take-home pay without changing gross');
    assert.deepEqual(adjusted.data.earnings.slice(2), laborRows);

    const profileEmployee = 'Loyalis_Profile_Ter';
    const profilePeriod = new Date();
    const profilePeriodKey = `${profilePeriod.getFullYear()}_${String(profilePeriod.getMonth() + 1).padStart(2, '0')}`;
    const profile = adminDb.doc(`Employees_Loyalis/${profileEmployee}`);
    const profileSlip = adminDb.doc(`PayrollSlipStates/${profilePeriodKey}_${profileEmployee}`);
    const initialProfile = { ptkp_status: 'K/2', personal_info: { name: 'Test PTKP', status: 'AKTIF' } };
    await profile.set(initialProfile);
    const { buildInitialEarnings, buildInitialDeductions } = await import('../src/lib/payroll/slipBuilders');
    const profileDraft = {
      ...draft(8_600_000, null), employeeId: profileEmployee, period: profilePeriodKey,
      earnings: [...buildInitialEarnings(initialProfile, 0, 'loyalis'), { label: 'Tunjangan', amount: 8_600_000 }],
      deductions: buildInitialDeductions(initialProfile, 'loyalis'),
    };
    assert.equal((await call('ter-prepare-profile-001', profileDraft)).status, 201);
    const previousProfileDraft = (await profileSlip.get()).data()!;
    await profile.update({ ptkp_status: 'TK/0' });
    const { POST: propagateProfile } = await import('../src/app/api/payroll/employee-profile-propagation/route');
    const syncProfile = (requestId: string) => propagateProfile(new NextRequest('http://localhost/api/payroll/employee-profile-propagation', {
      method: 'POST', headers,
      body: JSON.stringify({ employeeId: profileEmployee, requestId, changedFields: ['ptkp_status'] }),
    }));
    const profileResponse = await syncProfile('ter-profile-change-002');
    assert.equal(profileResponse.status, 200);
    assert.deepEqual((await profileResponse.json()).results.find((item: { period: string }) => item.period === profilePeriodKey.replace('_', '-'))?.changes, []);
    const updatedProfileSlip = (await profileSlip.get()).data()!;
    assert.deepEqual(updatedProfileSlip.earnings, previousProfileDraft.earnings);
    assert.deepEqual(updatedProfileSlip.deductions, previousProfileDraft.deductions);
    if (profilePeriod.getMonth() === 11) {
      assert.equal(updatedProfileSlip.taxMethod, 'pph21_final');
      assert.equal(updatedProfileSlip.totalTax, 0);
      assert.equal(updatedProfileSlip.ptkpStatus, 'TK/0');
    } else {
      assert.deepEqual([updatedProfileSlip.ptkpStatus, updatedProfileSlip.terCategory, updatedProfileSlip.terRate, updatedProfileSlip.totalTax, updatedProfileSlip.netSalary],
        ['TK/0', 'A', 0.0175, 150_500, 8_449_500], 'a PTKP-only update recalculates the stored figures');
    }
    assert.equal((await syncProfile('ter-profile-no-change-003')).status, 200);
    assert.deepEqual((await profileSlip.get()).data(), updatedProfileSlip, 'unchanged PTKP does not create another revision');

    const { GET: getBpjs, POST: editBpjs } = await import('../src/app/api/payroll/bpjs-contributions/route');
    const bpjsRequest = (employeeId: string, collar: string, body?: object, profile = false, period = '2027-01') => new NextRequest(
      'http://localhost/api/payroll/bpjs-contributions?' + new URLSearchParams({
        ...(profile ? { view: 'employee-profile' } : { period }), employeeId, collar,
      }),
      body ? { headers, method: 'POST', body: JSON.stringify(body) } : { headers },
    );
    const withJht = await call('ter-profile-draft-jht', {
      ...profileDraft, expectedRevision: updatedProfileSlip.revision,
      earnings: [...profileDraft.earnings, { label: 'Jaminan Hari Tua', amount: 200_000 }],
    });
    assert.equal(withJht.status, 201, JSON.stringify(withJht.data));
    assert.equal(withJht.data.pph21Gross, 8_800_000);
    const fundingEditor = await (await getBpjs(bpjsRequest(profileEmployee, 'loyalis', undefined, true))).json();
    assert.equal(fundingEditor.canConfirmTaxFunding, true);
    const fundingEdit = {
      period: fundingEditor.period, revision: fundingEditor.revision,
      details: {
        jkp: 'unknown', employment: { jkk: 0, jkm: 0, jht: 200_000, jp: 0 },
        healthTotal: 0, healthShares: { employer: 0, employee: 0, additionalFamily: 0 },
        employerPaidRetirement: { jht: 120_000, jp: 0 },
      },
    };
    const fund = () => editBpjs(bpjsRequest(profileEmployee, 'loyalis', fundingEdit, true));
    const fundingActor = adminDb.doc('users/' + identity.localId);
    await fundingActor.update({ role: 'loyalis_admin' });
    assert.equal((await fund()).status, 403, 'a profile editor cannot confirm tax funding');
    await fundingActor.update({ role: 'super_admin' });
    const fundingResult = await fund();
    assert.equal(fundingResult.status, 200, JSON.stringify(await fundingResult.clone().json()));
    const fundedDraft = (await profileSlip.get()).data()!;
    assert.equal(fundedDraft.pph21Gross, 8_680_000);
    assert.equal(fundedDraft.pph21BpjsPending, false);
    assert.equal(fundedDraft.pph21BpjsEstimated, false);
    assert.equal(fundedDraft.totalEarnings, 8_800_000);
    assert.equal(fundedDraft.revision, withJht.data.revision + 1);
    assert.equal((await fund()).status, 200);
    assert.deepEqual((await profileSlip.get()).data(), fundedDraft, 'a retry cannot apply the exclusion twice');

    const beforeLock = (await terRef.get()).data()!;
    const { taxMethod, ptkpStatus, terCategory, terRate, ...legacyDraft } = beforeLock;
    assert.deepEqual([taxMethod, ptkpStatus, terCategory, terRate], ['ter', 'K/2', 'B', 0.01]);
    await terRef.set({ ...legacyDraft, taxes: [], totalTax: 0, taxApplied: false, netSalary: 8_500_000 });
    await terPeriodRef.set({
      attendanceStatus: 'closed',
      payrollRosterSeal: { schemaVersion: 1, employeeIds: [terEmployee, 'BC_Bpjs'] },
    });
    const preview = await getBpjs(bpjsRequest(terEmployee, 'loyalis'));
    assert.equal(preview.status, 200);
    const currentBpjs = await preview.json();
    assert.equal(currentBpjs.details.employment.total, 306839);
    const capturedBpjs = { ...currentBpjs.details, period: '2027-01' };
    assert.equal(capturedBpjs.healthShares, null);
    assert.deepEqual((await terRef.get()).data()?.earnings, beforeLock.earnings);
    await terRef.update({ earnings: bundledEarnings });
    const lock = { ...terTarget, action: 'verify_and_lock', reason: 'Verifikasi payroll TER' };
    const locked = await call('ter-lock-0004', lock);
    assert.equal(locked.status, 201, JSON.stringify(locked.data));
    const finalized = (await terRef.get()).data()!;
    assert.equal(finalized.totalTax, 83_771, 'an older draft cannot lock with missing TER');
    assert.equal(finalized.lockedSnapshot.totalTax, 83_771);
    assert.equal(finalized.lockedSnapshot.pph21Gross, 8_377_132);
    assert.equal(finalized.lockedSnapshot.pph21BpjsEstimated, true);
    assert.equal(locked.data.slip.pph21BpjsEstimated, true);
    assert.equal(locked.data.slip.pph21Gross, finalized.lockedSnapshot.pph21Gross);
    assert.equal(finalized.lockedSnapshot.netSalary, 8_316_229);
    assert.deepEqual(finalized.lockedSnapshot.bpjsContributions, capturedBpjs);
    assert.deepEqual(finalized.lockedSnapshot.earnings.slice(2), laborRows);
    assert.deepEqual(locked.data.slip.bpjsContributions, capturedBpjs);
    assert.equal(finalized.ptkpStatus, 'K/2');
    assert.deepEqual(locked.data.slip.taxes, finalized.lockedSnapshot.taxes, 'dashboard gets the sealed tax rows');
    const lockRetry = await call('ter-lock-0004', lock);
    assert.equal(lockRetry.status, 200);
    assert.deepEqual(lockRetry.data.slip, locked.data.slip);
    assert.deepEqual((await terRef.get()).data(), finalized, 'retry preserves the locked ledger');

    const { GET: readEmployeeSlip } = await import('../src/app/api/employee/loyalis-payslip/route');
    const editorRequest = () => bpjsRequest(terEmployee, 'loyalis', undefined, true);
    await adminDb.doc('users/' + identity.localId).update({ role: 'loyalis_admin' });
    const editor = await (await getBpjs(editorRequest())).json();
    const edit = { period: editor.period, revision: editor.revision, details: {
      ...editor.details, employment: { ...editor.details.employment, jht: 189000 },
      healthShares: { employer: 132831.2, employee: null, additionalFamily: 0 },
    }};
    const editRequest = (body: object) => bpjsRequest(terEmployee, 'loyalis', body, true);
    assert.equal((await editBpjs(editRequest({ ...edit, details: { ...edit.details, employment: { ...edit.details.employment, jht: 1.005 } } }))).status, 400);
    await adminDb.doc('users/' + identity.localId).update({ role: 'loyalis' });
    assert.equal((await editBpjs(editRequest(edit))).status, 403);
    await adminDb.doc('users/' + identity.localId).update({ role: 'loyalis_admin' });
    const savedBpjs = await editBpjs(editRequest(edit));
    assert.equal(savedBpjs.status, 200, JSON.stringify(await savedBpjs.clone().json()));
    const changedBpjs = (await savedBpjs.json()).details;
    assert.equal(changedBpjs.employment.total, 306555.1);
    assert.equal(changedBpjs.healthShares.employee, null);
    assert.equal(changedBpjs.healthShares.additionalFamily, 0);
    assert.equal(changedBpjs.healthTotal, 166039);
    assert.equal((await editBpjs(editRequest(edit))).status, 200, 'same write is safe to retry');
    assert.equal((await editBpjs(editRequest({
      ...edit, details: { ...edit.details, healthTotal: 200000 },
    }))).status, 409);
    assert.deepEqual((await terRef.get()).data(), finalized, 'editing employee data leaves a locked slip untouched');
    await adminDb.doc('users/' + identity.localId).update({ role: 'super_admin' });
    const nextDate = new Date(editor.period + '-01T00:00:00Z');
    nextDate.setUTCMonth(nextDate.getUTCMonth() + 2);
    const future = await (await getBpjs(bpjsRequest(terEmployee, 'loyalis', undefined, false, nextDate.toISOString().slice(0, 7)))).json();
    assert.deepEqual(future.details, changedBpjs);
    await terRef.update({ earnings: [{ label: 'Tunjangan', amount: 9_900_000 }], taxes: [] });
    const employeeSlip = await readEmployeeSlip(new NextRequest(
      `http://localhost/api/employee/loyalis-payslip?period=2027-01&employeeId=${terEmployee}`, { headers },
    ));
    assert.equal(employeeSlip.status, 200, JSON.stringify(await employeeSlip.clone().json()));
    const sealed = await employeeSlip.json();
    assert.deepEqual(sealed.earnings, finalized.lockedSnapshot.earnings);
    assert.deepEqual(sealed.deductions, finalized.lockedSnapshot.deductions);
    assert.deepEqual(sealed.taxes, finalized.lockedSnapshot.taxes);
    assert.equal(sealed.pph21Gross, finalized.lockedSnapshot.pph21Gross);
    assert.deepEqual(sealed.bpjsContributions, capturedBpjs, 'a later source edit never alters the locked breakdown');
    console.log('PASS Loyalis TER: automatic draft creation, zero-rate drafts, profile-based refresh, final lock and retry');

    const finalEmployee = 'Loyalis_Final';
    const finalTarget = { employeeId: finalEmployee, period: '2026_12' };
    const finalRef = adminDb.doc('PayrollSlipStates/2026_12_Loyalis_Final');
    const finalPeriodRef = adminDb.doc('PayrollPeriods/2026-12');
    await adminDb.doc('Employees_Loyalis/' + finalEmployee).set({ personal_info: { name: 'Uji PPh 21 Akhir', status: 'AKTIF' } });
    const finalDraft = { ...finalTarget, earnings: [{ label: 'Tunjangan', amount: 8_000_000 }], deductions: [] };
    const pendingFinal = await call('final-pph21-draft', { ...finalDraft, expectedRevision: null });
    assert.equal(pendingFinal.status, 201);
    assert.equal(pendingFinal.data.taxMethod, 'pph21_final');
    assert.equal(pendingFinal.data.pph21Gross, 8_000_000);
    assert.deepEqual(pendingFinal.data.taxes, []);
    const finalSeal = { attendanceStatus: 'closed', payrollRosterSeal: { schemaVersion: 1, employeeIds: [finalEmployee] } };
    await finalPeriodRef.set(finalSeal);
    const lockFinal = { ...finalTarget, action: 'verify_and_lock', reason: 'Verifikasi payroll masa pajak terakhir' };
    assert.equal((await call('final-pph21-lock-missing', lockFinal)).status, 409);
    assert.equal((await adminDb.doc('PayrollKoperasiProgressions/2026_12_Loyalis_Final').get()).exists, false);
    await finalPeriodRef.set({ attendanceStatus: 'open' });
    const annualInputs = { ptkpStatus: 'TK/0', monthsWorked: 12, priorGross: 88_000_000,
      retirementContributions: 1_200_000, eligibleZakat: 0, priorWithholding: 2_000_000 };
    assert.equal((await call('final-pph21-invalid-input', {
      ...finalDraft, finalPph21: { ...annualInputs, monthsWorked: 13 },
    })).status, 400);
    const readyFinal = await call('final-pph21-verified-input', { ...finalDraft, expectedRevision: pendingFinal.data.revision, finalPph21: annualInputs });
    assert.equal(readyFinal.status, 201, JSON.stringify(readyFinal.data));
    assert.equal(readyFinal.data.totalTax, -200_000);
    assert.equal(readyFinal.data.netSalary, 8_200_000);
    await finalPeriodRef.set(finalSeal);
    const lockedFinal = await call('final-pph21-lock-ready', lockFinal);
    assert.equal(lockedFinal.status, 201, JSON.stringify(lockedFinal.data));
    assert.deepEqual(lockedFinal.data.slip.finalPph21, annualInputs);
    assert.equal((await finalRef.get()).get('lockedSnapshot.totalTax'), -200_000);
    const retryFinal = await call('final-pph21-lock-ready', lockFinal);
    assert.equal(retryFinal.status, 200);
    assert.deepEqual(retryFinal.data.slip, lockedFinal.data.slip);
    console.log('PASS December PPh 21: pending draft, protected lock, verified reconciliation, refund and retry');

    const pekaryaId = 'BC_Bpjs';
    const pekarya = adminDb.doc('Employees_BlueCollar/' + pekaryaId);
    await pekarya.set({ name: 'Pekarya Uji', employment: { jobCategory: 'PEKARYA' }, flags: { isActive: true } });
    await pekarya.collection('BpjsContributions').doc('2026-12').set({
      ...contribution, employeeId: pekaryaId, employeeCollection: 'Employees_BlueCollar',
      employmentContributions: { ...contribution.employmentContributions, jht: { total: 189284 }, jp: { total: 0 }, sourceTotal: 207216 },
      healthContributions: { sourceTotal: 166039, estimatedPpuBreakdown: {
        statutoryEmployerShare: 132831.2, statutoryEmployeeShare: 33207.8, additionalFamilyShare: 0,
      } },
    });
    const { prepareKoperasiPlanForDraft } = await import('../src/lib/server/payrollKoperasiSaga');
    const blueTarget = { period: terPeriod, employeeId: pekaryaId, deductions: [], requestId: 'bpjs-blue-preview' };
    const bluePlan = await prepareKoperasiPlanForDraft(blueTarget, {
      role: 'super_admin', uid: identity.localId, email: null, displayName: 'Finance Uji', permittedCategories: [],
    });
    const blueSlip = adminDb.doc('PayrollSlipStates/' + terPeriod + '_' + pekaryaId);
    await blueSlip.set({
      employeeId: pekaryaId, period: terPeriod, status: 'draft', revision: 1,
      earnings: [{ label: 'BPJS (Tunjangan)', amount: 373255 }], deductions: [], koperasiInstallmentPlan: bluePlan,
    });
    const blueReview = await (await getBpjs(bpjsRequest(pekaryaId, 'pekarya'))).json();
    assert.equal(blueReview.details.employment.jp, 0);
    assert.equal(blueReview.details.healthShares.additionalFamily, 0);
    const actorRef = adminDb.doc('users/' + identity.localId);
    await actorRef.update({ role: 'honorer', linkedEmployeeId: 'BC_other' });
    assert.equal((await getBpjs(bpjsRequest(pekaryaId, 'pekarya'))).status, 403);
    await actorRef.update({ linkedEmployeeId: pekaryaId });
    assert.equal((await getBpjs(bpjsRequest(pekaryaId, 'pekarya'))).status, 200);
    await actorRef.update({ role: 'super_admin' });
    const blueLock = await call('bpjs-blue-lock-0001', { ...lock, employeeId: pekaryaId });
    assert.equal(blueLock.status, 201, JSON.stringify(blueLock.data));
    const blueFinal = (await blueSlip.get()).data()!;
    assert.equal(blueFinal.lockedSnapshot.netSalary, 373255);
    assert.deepEqual(blueFinal.lockedSnapshot.earnings, [
      ...laborRows,
      { label: 'Jaminan Kesehatan — Porsi Pemberi Kerja', amount: 132831 },
      { label: 'Jaminan Kesehatan — Porsi Pekerja', amount: 33208 },
      { label: 'Jaminan Kesehatan — Porsi Keluarga Tambahan', amount: 0 },
    ]);
    assert.equal(blueFinal.lockedSnapshot.bpjsContributions.jkp, 'unknown');
    const { generatePaySlipPdf } = await import('../src/utils/generatePaySlipPdf');
    for (const [isLoyalis, saved] of [[true, finalized], [false, blueFinal]] as const) {
      const pdf = generatePaySlipPdf({
        employeeName: 'Pegawai Uji', employeeNo: 1, period: 'Desember 2026', jobCategory: isLoyalis ? 'Loyalis' : 'PEKARYA',
        earnings: saved.lockedSnapshot.earnings, deductions: saved.lockedSnapshot.deductions,
        taxes: saved.lockedSnapshot.taxes, pph21Gross: saved.lockedSnapshot.pph21Gross,
        bpjsContributions: saved.lockedSnapshot.bpjsContributions, isLoyalis,
      }, false).output();
      assert.doesNotMatch(pdf, /Rincian Iuran Jaminan Sosial/);
      assert.match(pdf, /Jaminan Hari Tua/i);
      assert.match(pdf, /Jaminan Pensiun/i);
      if (isLoyalis) assert.match(pdf, /Dasar Pengenaan[\s\S]*8\.377\.132/);
      assert.ok(pdf.toUpperCase().indexOf('JAMINAN KECELAKAAN KERJA') < pdf.indexOf('JUMLAH PENERIMAAN'));
      if (!isLoyalis) assert.ok(/Jaminan Kesehatan/i.test(pdf) && /Pemberi Kerja/i.test(pdf), 'the health allowance label can wrap across lines');
      assert.doesNotMatch(pdf, /menanggung 100% iuran BPJS|Subsidi iuran 100%|\(JHT\)|\(JKM\)/);
    }
    console.log('PASS contribution details: imported drafts, profile edits, authorization, partial amounts, retry, historic lock snapshots and both PDFs');

    const eventPeriod = '2027-02';
    const eventPeriodKey = eventPeriod.replace('-', '_');
    const eventEmployee = 'Loyalis_Vakasi_Ter';
    const eventRef = adminDb.doc('VakasiTambahan/ter-vakasi-fixture');
    const eventSlipRef = adminDb.doc(`PayrollSlipStates/${eventPeriodKey}_${eventEmployee}`);
    await Promise.all([
      adminDb.doc(`Employees_Loyalis/${eventEmployee}`).set({ ptkp_status: 'K/2' }),
      eventSlipRef.set({
        status: 'draft', period: eventPeriodKey, employeeId: eventEmployee, revision: 1,
        earnings: [{ label: 'Gaji Pokok', amount: 6_000_000 }],
        deductions: [{ label: 'Koperasi Rochmad', amount: 200_000 }],
        taxes: [], taxApplied: false,
      }),
      eventRef.set({
        eventName: 'Vakasi Uji TER', period: eventPeriod, status: 'approved',
        eventWorkers: { [eventEmployee]: { payGiven: 2_600_000, employeeCollection: 'Employees_Loyalis' } },
      }),
    ]);
    const { POST: propagateVakasi } = await import('../src/app/api/payroll/vakasi-propagation/route');
    const propagateEvent = (requestId: string) => propagateVakasi(new NextRequest('http://localhost/api/payroll/vakasi-propagation', {
      method: 'POST', headers,
      body: JSON.stringify({ period: eventPeriod, employeeIds: [eventEmployee], requestId }),
    }));
    assert.equal((await propagateEvent('ter-vakasi-add-001')).status, 200);
    const withEvent = (await eventSlipRef.get()).data()!;
    assert.deepEqual(
      [withEvent.totalEarnings, withEvent.totalTax, withEvent.netSalary, withEvent.taxApplied, withEvent.terRate],
      [8_600_000, 86_000, 8_314_000, true, 0.01],
      'Vakasi propagation applies TER and writes a coherent ledger even on an old draft',
    );
    assert.equal((await propagateEvent('ter-vakasi-add-001')).status, 200);
    assert.deepEqual((await eventSlipRef.get()).data(), withEvent, 'retry preserves the updated ledger');
    await eventRef.update({ status: 'pending_review' });
    assert.equal((await propagateEvent('ter-vakasi-remove-002')).status, 200);
    const withoutEvent = (await eventSlipRef.get()).data()!;
    assert.deepEqual(
      [withoutEvent.totalEarnings, withoutEvent.totalTax, withoutEvent.netSalary, withoutEvent.taxApplied, withoutEvent.terRate],
      [6_000_000, 0, 5_800_000, false, 0],
      'removing the Vakasi restores a zero-rate draft and clears any old TER rate',
    );
    console.log('PASS Vakasi propagation updates and removes TER atomically on the saved draft');
  } finally {
    globalThis.fetch = originalFetch;
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
