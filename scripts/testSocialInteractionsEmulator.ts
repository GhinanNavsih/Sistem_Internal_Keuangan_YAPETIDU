/** Interaksi Sosmed against the Auth and Firestore emulators only. */
import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';

const PROJECT = 'demo-social-interactions';

async function signUp(email: string) {
  const response = await fetch(
    `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo`,
    { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password: 'password123', returnSecureToken: true }) },
  );
  const identity = await response.json();
  assert.ok(identity.idToken, JSON.stringify(identity));
  return { uid: identity.localId as string, authorization: `Bearer ${identity.idToken}` };
}

async function main() {
  if (process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID !== PROJECT ||
    !/^(127\.0\.0\.1|localhost):8188$/.test(process.env.FIRESTORE_EMULATOR_HOST || '') ||
    !/^(127\.0\.0\.1|localhost):9198$/.test(process.env.FIREBASE_AUTH_EMULATOR_HOST || '')) {
    throw new Error(`Refusing to run outside the ${PROJECT} emulators.`);
  }
  const { adminDb } = await import('../src/lib/firebase-admin');
  const overviewApi = await import('../src/app/api/social-interactions/route');
  const postsApi = await import('../src/app/api/social-interactions/posts/route');
  const postApi = await import('../src/app/api/social-interactions/posts/[id]/route');
  const importApi = await import('../src/app/api/social-interactions/posts/[id]/interactions/route');
  const today = new Date(Date.now() + 7 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const period = today.slice(0, 7);
  const tomorrow = new Date(Date.parse(`${today}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

  const superAdmin = await signUp('super@example.test');
  const head = await signUp('head@example.test');
  const employeeAdmin = await signUp('admin@example.test');
  const loyalis = await signUp('loyalis@example.test');
  await adminDb.doc(`users/${superAdmin.uid}`).set({ role: 'super_admin', displayName: 'Super Admin' });
  await adminDb.doc(`users/${head.uid}`).set({ role: 'satker_head_loyalis', displayName: 'Kepala SatKer' });
  await adminDb.doc(`users/${employeeAdmin.uid}`).set({ role: 'loyalis_admin', displayName: 'Admin Karyawan' });
  await adminDb.doc(`users/${loyalis.uid}`).set({ role: 'loyalis', displayName: 'Loyalis', linkedEmployeeId: 'L1' });
  for (const [id, name, status] of [
    ['L1', 'Budi', 'AKTIF'], ['L2', 'Siti', 'AKTIF'], ['L3', 'Dua Satu', 'AKTIF'],
    ['L4', 'Dua Dua', 'AKTIF'], ['L5', 'Sudah Keluar', 'NONAKTIF'],
  ]) {
    await adminDb.doc(`Employees_Loyalis/${id}`).set({ personal_info: { name, status } });
  }
  await adminDb.doc('LoyalisSocialHandles/L1').set({ instagram: '@Budi', instagramAdditional: ['budi_alt'], tiktok: 'https://www.tiktok.com/@budi_tt' });
  await adminDb.doc('LoyalisSocialHandles/L2').set({ instagram: 'https://www.instagram.com/siti/?hl=id' });
  await adminDb.doc('LoyalisSocialHandles/L3').set({ instagram: 'dua' });
  await adminDb.doc('LoyalisSocialHandles/L4').set({ instagram: 'Dua' });
  await adminDb.doc('LoyalisSocialHandles/L5').set({ instagram: 'inactive.person' });

  const call = (handler: (request: NextRequest, context?: never) => Promise<Response>, url: string, init: {
    method: string; authorization: string; body?: unknown;
  }) => handler(new NextRequest(`http://localhost${url}`, {
    method: init.method,
    headers: { authorization: init.authorization, 'content-type': 'application/json' },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  }));
  const item = (id: string) => ({ params: Promise.resolve({ id }) });
  const overview = async (authorization: string, query = '') => {
    const response = await call(overviewApi.GET, `/api/social-interactions${query}`, { method: 'GET', authorization });
    return { status: response.status, body: await response.json() };
  };
  const createPost = (authorization: string, body: unknown) =>
    call(postsApi.POST, '/api/social-interactions/posts', { method: 'POST', authorization, body });
  const importList = (authorization: string, id: string, body: unknown) =>
    importApi.PUT(new NextRequest(`http://localhost/api/social-interactions/posts/${id}/interactions`, {
      method: 'PUT', headers: { authorization, 'content-type': 'application/json' }, body: JSON.stringify(body),
    }), item(id));

  // ── Only Super Admin and Kepala SatKer Loyalis ──
  for (const who of [employeeAdmin, loyalis]) {
    assert.equal((await overview(who.authorization)).status, 403, 'others cannot read the report');
    assert.equal((await createPost(who.authorization, { platform: 'instagram', label: 'x', postedOn: today })).status, 403);
  }
  assert.equal((await overview(head.authorization, '?period=2026-13')).status, 400, 'bad period');

  // ── A post needs real fields ──
  const draft = { platform: 'instagram', label: 'Wisuda', postedOn: today, url: '' };
  assert.equal((await createPost(head.authorization, { ...draft, platform: 'youtube' })).status, 400);
  assert.equal((await createPost(head.authorization, { ...draft, label: '  ' })).status, 400);
  assert.equal((await createPost(head.authorization, { ...draft, postedOn: tomorrow })).status, 400, 'not in the future');
  assert.equal((await createPost(head.authorization, { ...draft, url: 'instagram.com/p/x' })).status, 400, 'link needs http');
  let response = await createPost(head.authorization, draft);
  assert.equal(response.status, 201, JSON.stringify(await response.clone().json()));
  const { post } = await response.json();
  assert.equal(post.period, period);
  assert.deepEqual(post.imported, {});

  // ── Importing a list matches handles, once per Loyalis ──
  assert.equal((await importList(head.authorization, post.id, { kind: 'repost', text: 'a' })).status, 400, 'bad kind');
  assert.equal((await importList(head.authorization, post.id, { kind: 'like', text: '' })).status, 400, 'empty list');
  assert.equal((await importList(head.authorization, 'missing', { kind: 'like', text: 'a' })).status, 404, 'unknown post');
  assert.equal((await importList(employeeAdmin.authorization, post.id, { kind: 'like', text: 'a' })).status, 403);

  response = await importList(head.authorization, post.id, {
    kind: 'like',
    text: 'handle\nbudi\nBUDI\nSITI\ndua\nstranger\ninactive.person\n',
  });
  assert.equal(response.status, 200, JSON.stringify(await response.clone().json()));
  let outcome = await response.json();
  assert.equal(outcome.kind, 'like');
  assert.equal(outcome.matched, 2, 'Budi and Siti');
  assert.deepEqual(outcome.post.imported.like.employeeIds, ['L1', 'L2']);
  assert.deepEqual(outcome.ambiguous, ['dua'], 'two Loyalis registered "dua", so it credits nobody');
  assert.deepEqual([...outcome.unmatched].sort(), ['inactive.person', 'stranger'], 'a retired Loyalis does not match');
  assert.equal(outcome.unmatchedCount, 2);

  // ── Importing the same kind again replaces it; other kinds stay ──
  assert.equal((await importList(head.authorization, post.id, { kind: 'comment', text: 'budi' })).status, 200);
  response = await importList(superAdmin.authorization, post.id, { kind: 'like', text: 'siti' });
  outcome = await response.json();
  assert.deepEqual(outcome.post.imported.like.employeeIds, ['L2'], 'replaced, not merged');
  assert.deepEqual(outcome.post.imported.comment.employeeIds, ['L1']);
  outcome = await (await importList(head.authorization, post.id, { kind: 'comment', text: 'budi_alt' })).json();
  assert.deepEqual(outcome.post.imported.comment.employeeIds, ['L1'], 'additional accounts match their owner');

  // ── A TikTok post is matched against TikTok handles ──
  response = await createPost(head.authorization, { platform: 'tiktok', label: 'Reel', postedOn: today });
  const tiktok = (await response.json()).post;
  outcome = await (await importList(head.authorization, tiktok.id, { kind: 'like', text: 'budi_tt\nsiti' })).json();
  assert.deepEqual(outcome.post.imported.like.employeeIds, ['L1'], 'Siti has no TikTok handle');

  // ── The overview lists posts and every active Loyalis with their handle flags ──
  const read = await overview(head.authorization, `?period=${period}`);
  assert.equal(read.status, 200);
  assert.equal(read.body.posts.length, 2);
  assert.deepEqual(read.body.loyalis.map((person: { id: string }) => person.id), ['L1', 'L4', 'L3', 'L2'].sort((a, b) => {
    const names: Record<string, string> = { L1: 'Budi', L2: 'Siti', L3: 'Dua Satu', L4: 'Dua Dua' };
    return names[a].localeCompare(names[b], 'id');
  }), 'active Loyalis only, by name');
  const budi = read.body.loyalis.find((person: { id: string }) => person.id === 'L1');
  assert.deepEqual(budi.registered, { instagram: true, tiktok: true, facebook: false });
  assert.equal((await overview(head.authorization, '?period=2020-01')).body.posts.length, 0, 'other months are empty');

  // ── The collections are server-only ──
  const documents = `http://${process.env.FIRESTORE_EMULATOR_HOST}/v1/projects/${PROJECT}/databases/(default)/documents`;
  for (const who of [superAdmin, head]) {
    for (const collection of ['SocialPosts', 'LoyalisSocialHandles']) {
      const browser = await fetch(`${documents}/${collection}`, { headers: { authorization: who.authorization } });
      assert.equal(browser.status, 403, `${collection} is server-only`);
    }
  }

  // ── Deleting a post removes it ──
  const del = (authorization: string, id: string) =>
    postApi.DELETE(new NextRequest(`http://localhost/api/social-interactions/posts/${id}`, {
      method: 'DELETE', headers: { authorization },
    }), item(id));
  assert.equal((await del(employeeAdmin.authorization, tiktok.id)).status, 403);
  assert.equal((await del(head.authorization, tiktok.id)).status, 200);
  assert.equal((await del(head.authorization, tiktok.id)).status, 404, 'already gone');
  assert.equal((await overview(head.authorization, `?period=${period}`)).body.posts.length, 1);

  console.log('Interaksi Sosmed integration passed: role gate, post validation, handle matching (case, links, shared handle, retired Loyalis), replace-on-reimport, per-platform handles, overview, server-only rules, delete.');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
