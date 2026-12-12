import assert from 'node:assert/strict';
import type { AuthenticatedProfile } from '../src/lib/server/auth';

async function main() {
  if (process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID !== 'demo-instagram-import' || !/^(127\.0\.0\.1|localhost):8188$/.test(process.env.FIRESTORE_EMULATOR_HOST || '')) throw new Error('Emulator required');
  process.env.META_INSTAGRAM_ACCOUNT_ID = '123';
  const { adminDb } = await import('../src/lib/firebase-admin');
  const { syncInstagram } = await import('../src/lib/server/instagramImport');
  await adminDb.doc('Employees_Loyalis/L1').set({ personal_info: { name: 'Budi', status: 'AKTIF' } });
  await adminDb.doc('LoyalisSocialHandles/L1').set({ instagram: '@budi' });
  const actor = { uid: 'tester' } as AuthenticatedProfile;
  let failure = false;
  const fetcher: typeof fetch = async (input) => {
    const path = new URL(String(input)).pathname;
    if (path.endsWith('/media')) return Response.json({ data: [{ id: '100', timestamp: '2026-12-01T01:00:00+0000', permalink: 'https://www.instagram.com/p/AbC/' }] });
    if (failure) return Response.json({}, { status: 500 });
    return Response.json({ data: [{ id: '1', username: 'budi' }] });
  };
  const options = { token: 'test', fetcher };
  await Promise.all([syncInstagram('2026-12', actor, options), syncInstagram('2026-12', actor, options)]);
  let posts = await adminDb.collection('SocialPosts').get();
  assert.equal(posts.size, 1, 'concurrent syncs do not duplicate posts');
  const ref = posts.docs[0].ref;
  assert.deepEqual(posts.docs[0].data().imported.comment.employeeIds, ['L1']);
  await ref.update({ 'imported.like': { employeeIds: ['L1'] }, 'imported.comment': { employeeIds: ['manual'] } });
  await syncInstagram('2026-12', actor, options);
  assert.deepEqual((await ref.get()).data()?.imported.comment.employeeIds, ['manual'], 'manual comments survive');
  await ref.update({ 'imported.comment': { employeeIds: ['L1'], source: 'instagram_api' } });
  failure = true;
  assert.equal((await syncInstagram('2026-12', actor, options)).skipped, 1);
  const after = (await ref.get()).data();
  assert.equal(after?.imported.comment, undefined, 'incomplete automated comments cannot count');
  assert.deepEqual(after?.imported.like.employeeIds, ['L1']);
  posts = await adminDb.collection('SocialPosts').get();
  assert.equal(posts.size, 1);
  console.log('Instagram import emulator checks passed');
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
