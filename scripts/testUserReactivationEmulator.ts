import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mock } from 'node:test';
import { NextRequest } from 'next/server';
import nodemailer from 'nodemailer';

const PROJECT = 'demo-user-reactivation';
const PASSWORD = 'example-password-1';

async function signIn(email: string, password = PASSWORD) {
  const response = await fetch(
    `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password, returnSecureToken: true }),
    },
  );
  return { status: response.status, authorization: `Bearer ${(await response.json()).idToken}` };
}

async function main() {
  if (
    process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID !== PROJECT ||
    !/^(127\.0\.0\.1|localhost):8188$/.test(process.env.FIRESTORE_EMULATOR_HOST || '') ||
    !/^(127\.0\.0\.1|localhost):9198$/.test(process.env.FIREBASE_AUTH_EMULATOR_HOST || '')
  ) {
    throw new Error('Run this test only in the isolated user reactivation emulators.');
  }

  const { adminAuth, adminDb } = await import('../src/lib/firebase-admin');
  const adminUsers = await import('../src/app/api/admin/users/route');
  const emailStatus = await import('../src/app/api/auth/check-email/route');
  const requestRecovery = await import('../src/app/api/auth/request-reactivation/route');
  const redeemRecovery = await import('../src/app/api/auth/reactivate/route');

  async function seed(name: string, role: string, authDisabled = false) {
    const uid = randomUUID();
    const email = `${name}@example.test`;
    await adminAuth.createUser({ uid, email, password: PASSWORD, disabled: authDisabled });
    const ref = adminDb.doc(`users/${uid}`);
    await ref.set({ email, role, permittedCategories: [], customProfileData: { keep: true } });
    return { uid, email, ref };
  }

  function changeAccess(uid: string, method: 'PATCH' | 'DELETE', authorization?: string) {
    const url = `http://localhost/api/admin/users?uid=${uid}`;
    return adminUsers[method](new NextRequest(url, {
      method,
      headers: authorization ? { authorization } : {},
    }));
  }

  function recoveryRequest(email: string) {
    return new Request('http://localhost/api/auth/request-reactivation', {
      method: 'POST',
      body: JSON.stringify({ email }),
    });
  }

  function recover(token: string) {
    return redeemRecovery.POST(new Request('http://localhost/api/auth/reactivate', {
      method: 'POST',
      body: JSON.stringify({ token, password: 'recovered-password-2' }),
    }));
  }

  async function seedEmailToken(uid: string, email: string, trusted = true) {
    const token = randomUUID();
    await adminDb.doc(`reactivation_tokens/${token}`).set({
      uid,
      email,
      ...(trusted ? { delivery: 'email' } : {}),
      used: false,
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    return token;
  }

  const originalAdmin = await seed('original-admin', 'finance_verifier');
  const currentAdmin = await seed('current-admin', 'super_admin');
  const target = await seed('disabled-account', 'loyalis', true);
  const adminSession = await signIn(currentAdmin.email);
  const verifierSession = await signIn(originalAdmin.email);
  assert.equal(adminSession.status, 200);
  assert.equal(verifierSession.status, 200);

  const disabledAt = new Date('2026-10-22T10:00:00Z');
  await target.ref.update({ disabled: true, disabledAt, disabledByUid: originalAdmin.uid, personEmployeeId: 'Loyalis_example' });
  const history = target.ref.collection('activityHistory').doc('historical');
  const payroll = adminDb.doc('PayrollSlipStates/2026-10_Loyalis_example');
  await history.set({ createdBy: target.uid, result: 'submitted' });
  await payroll.set({ employeeId: 'Loyalis_example', status: 'locked' });
  const beforeHistory = (await history.get()).data();
  const beforePayroll = (await payroll.get()).data();

  const existingToken = await seedEmailToken(target.uid, target.email);
  const adminStatus = await emailStatus.GET(new NextRequest(
    `http://localhost/api/auth/check-email?email=${target.email}`,
  ));
  assert.equal((await adminStatus.json()).reactivation, 'admin');
  assert.equal((await changeAccess(target.uid, 'PATCH')).status, 401);
  assert.equal((await changeAccess(target.uid, 'PATCH', verifierSession.authorization)).status, 403);
  assert.equal((await requestRecovery.POST(recoveryRequest(target.email))).status, 403);
  assert.equal((await redeemRecovery.GET(new Request(
    `http://localhost/api/auth/reactivate?token=${existingToken}`,
  ))).status, 403);
  assert.equal((await recover(existingToken)).status, 403);
  assert.equal((await adminAuth.getUser(target.uid)).disabled, true);

  const firstActivation = await changeAccess(target.uid, 'PATCH', adminSession.authorization);
  assert.equal(firstActivation.status, 200, await firstActivation.clone().text());
  const restored = await target.ref.get();
  assert.equal(restored.get('disabled'), false);
  assert.equal(restored.get('disabledByUid'), originalAdmin.uid);
  assert.equal(restored.get('disabledAt').toMillis(), disabledAt.getTime());
  assert.equal(restored.get('reactivatedByUid'), currentAdmin.uid);
  assert.equal(restored.get('personEmployeeId'), 'Loyalis_example');
  assert.deepEqual(restored.get('customProfileData'), { keep: true });
  assert.deepEqual((await history.get()).data(), beforeHistory);
  assert.deepEqual((await payroll.get()).data(), beforePayroll);
  assert.equal((await signIn(target.email)).status, 200);

  const repeated = await changeAccess(target.uid, 'PATCH', adminSession.authorization);
  assert.equal((await repeated.json()).idempotent, true);
  const audit = await adminDb.collection('FinancialAuditLogs').where('entityId', '==', target.uid).get();
  assert.equal(audit.size, 1);
  assert.equal(audit.docs[0].get('action'), 'USER_REACTIVATED');
  assert.equal(audit.docs[0].get('actorUid'), currentAdmin.uid);
  assert.equal(audit.docs[0].get('before.disabledByUid'), originalAdmin.uid);

  const freeze = await changeAccess(target.uid, 'DELETE', adminSession.authorization);
  assert.equal(freeze.status, 200, await freeze.clone().text());
  assert.equal((await target.ref.get()).get('disabled'), true);
  assert.equal((await adminAuth.getUser(target.uid)).disabled, true);
  assert.equal((await recover(existingToken)).status, 403);

  const updateAuth = adminAuth.updateUser.bind(adminAuth);
  let updateApplied!: () => void;
  let finishRequest!: () => void;
  const authUpdated = new Promise<void>(resolve => { updateApplied = resolve; });
  const releaseRequest = new Promise<void>(resolve => { finishRequest = resolve; });
  const simulateAuthTimeout: typeof adminAuth.updateUser = async (uid, update) => {
    await updateAuth(uid, update);
    updateApplied();
    await releaseRequest;
    throw new Error('Simulated timeout after Auth accepted reactivation');
  };
  const authMock = mock.method(adminAuth, 'updateUser', simulateAuthTimeout);
  const interrupted = changeAccess(target.uid, 'PATCH', adminSession.authorization);
  try {
    await Promise.race([authUpdated, interrupted.then(response => {
      assert.fail(`Expected Auth update before the request returned ${response.status}`);
    })]);
    assert.equal((await changeAccess(target.uid, 'PATCH', adminSession.authorization)).status, 409);
    assert.equal((await target.ref.get()).get('disabled'), true);
    assert.equal((await requestRecovery.POST(recoveryRequest(target.email))).status, 403);
  } finally {
    finishRequest();
    await interrupted;
    authMock.mock.restore();
  }
  assert.equal((await interrupted).status, 500);
  assert.equal((await changeAccess(target.uid, 'PATCH', adminSession.authorization)).status, 200);
  assert.equal((await target.ref.get()).get('disabled'), false);
  assert.deepEqual((await history.get()).data(), beforeHistory);
  assert.deepEqual((await payroll.get()).data(), beforePayroll);

  const legacy = await seed('legacy-reset', 'loyalis', true);
  const unverifiedLink = await seedEmailToken(legacy.uid, legacy.email, false);
  assert.equal((await recover(unverifiedLink)).status, 400);
  const legacyStatus = await emailStatus.GET(new NextRequest(
    `http://localhost/api/auth/check-email?email=${legacy.email}`,
  ));
  assert.equal((await legacyStatus.json()).reactivation, 'email');
  process.env.SMTP_USER = 'sender@example.test';
  process.env.SMTP_PASS = 'test-only';
  process.env.NEXT_PUBLIC_APP_URL = 'https://app.example.test';
  let sentText = '';
  const mailMock = mock.method(nodemailer, 'createTransport', () => ({
    async sendMail(message: { to: string; text: string }) {
      assert.equal(message.to, legacy.email);
      sentText = message.text;
    },
  }) as unknown as ReturnType<typeof nodemailer.createTransport>);
  let emailResponse: Response;
  try {
    emailResponse = await requestRecovery.POST(recoveryRequest(legacy.email));
  } finally {
    mailMock.mock.restore();
  }
  assert.equal(emailResponse.status, 200, await emailResponse.clone().text());
  const emailLink = sentText.split('\n').find(line => line.startsWith('https://app.example.test/reactivate?'));
  assert.ok(emailLink, 'The recovery link should only be delivered by email.');
  const emailToken = new URL(emailLink).searchParams.get('token');
  assert.ok(emailToken);
  assert.ok(!(await emailResponse.text()).includes(emailToken));
  assert.equal((await recover(emailToken)).status, 200);
  assert.equal((await signIn(legacy.email, 'recovered-password-2')).status, 200);
  assert.equal((await recover(emailToken)).status, 400);
  console.log('Reactivation authorization, history retention, and legacy recovery passed.');
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
