import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildHandleIndex,
  buildInteractionReport,
  consistencyStatus,
  isSocialInteractionPath,
  matchInteractionList,
  meetsConsistency,
  normalizeSocialHandle,
  parseHandleList,
  periodOfPost,
  validateInteractionImport,
  validateSocialPostFields,
  type ReportLoyalis,
  type SocialPostView,
} from './socialInteractions';

const TODAY = '2026-11-25';

test('handles are compared without case, @ or link wrapping', () => {
  assert.equal(normalizeSocialHandle('  @Budi.Santoso '), 'budi.santoso');
  assert.equal(normalizeSocialHandle('https://www.instagram.com/Budi.Santoso/?hl=id'), 'budi.santoso');
  assert.equal(normalizeSocialHandle('instagram.com/budi.santoso'), 'budi.santoso');
  assert.equal(normalizeSocialHandle('https://www.tiktok.com/@Siti_A'), 'siti_a');
  assert.equal(normalizeSocialHandle('https://www.facebook.com/profile.php?id=100012345'), 'id:100012345');
  assert.equal(normalizeSocialHandle('https://www.facebook.com/siti.aminah'), 'siti.aminah');
  assert.equal(normalizeSocialHandle('Siti   Aminah'), 'siti aminah');
});

test('a link to a page rather than an account has no handle', () => {
  assert.equal(normalizeSocialHandle('https://www.instagram.com/'), '');
  assert.equal(normalizeSocialHandle('https://www.facebook.com/profile.php'), '');
  assert.equal(normalizeSocialHandle(''), '');
  assert.equal(normalizeSocialHandle('   '), '');
  assert.equal(normalizeSocialHandle(null), '');
});

test('a link to a post or a Facebook share link names no account', () => {
  assert.equal(normalizeSocialHandle('https://www.facebook.com/share/1ADBsmsJrP/?mibextid=wwXIfr'), '');
  assert.equal(normalizeSocialHandle('https://www.instagram.com/p/DABC123/'), '');
  assert.equal(normalizeSocialHandle('https://www.instagram.com/reel/DABC123/'), '');
  assert.equal(normalizeSocialHandle('https://www.facebook.com/people/Siti/100012345/'), '');
  assert.equal(normalizeSocialHandle('https://www.tiktok.com/@siti_a/video/123'), 'siti_a');
  assert.equal(normalizeSocialHandle('https://www.facebook.com/wahyuning.ucik'), 'wahyuning.ucik');
});

test('the one-column export from the browser script is read with or without its header', () => {
  assert.deepEqual(parseHandleList('handle\nbudi\nsiti\n'), ['budi', 'siti']);
  assert.deepEqual(parseHandleList('budi\r\nsiti\r\n\r\n'), ['budi', 'siti']);
  assert.deepEqual(parseHandleList('﻿handle\nbudi'), ['budi']);
});

test('a spreadsheet export is read from its handle column', () => {
  assert.deepEqual(
    parseHandleList('waktu,username,komentar\n2026-11-01,budi,"bagus, mantap"\n2026-11-02,siti,ok'),
    ['budi', 'siti'],
  );
  assert.deepEqual(parseHandleList('No;Akun\n1;budi\n2;siti'), ['budi', 'siti']);
  assert.deepEqual(parseHandleList('budi,2026-11-01\nsiti,2026-11-02'), ['budi', 'siti']);
});

test('nothing usable gives an empty list', () => {
  assert.deepEqual(parseHandleList(''), []);
  assert.deepEqual(parseHandleList('handle\n'), []);
  assert.deepEqual(parseHandleList(undefined), []);
});

test('a handle two Loyalis registered credits nobody', () => {
  const index = buildHandleIndex([
    { employeeId: 'L1', handle: '@budi' },
    { employeeId: 'L2', handle: 'https://instagram.com/Budi' },
    { employeeId: 'L3', handle: 'siti' },
    { employeeId: 'L4', handle: '' },
  ]);
  assert.equal(index.owners.get('siti'), 'L3');
  assert.equal(index.owners.has('budi'), false);
  assert.deepEqual(index.shared.get('budi'), ['L1', 'L2']);
});

test('a list is matched once per account and reports what it could not match', () => {
  const index = buildHandleIndex([
    { employeeId: 'L1', handle: 'budi' },
    { employeeId: 'L2', handle: 'siti' },
    { employeeId: 'L3', handle: 'dua' },
    { employeeId: 'L4', handle: 'dua' },
  ]);
  const match = matchInteractionList(['Budi', 'budi', 'orang.lain', 'dua', '@Siti', ''], index);
  assert.deepEqual(match.employeeIds, ['L1', 'L2']);
  assert.equal(match.rows, 5);
  assert.equal(match.accounts, 4);
  assert.deepEqual(match.unmatched, ['orang.lain']);
  assert.deepEqual(match.ambiguous, ['dua']);
});

test('a post needs a platform, a title, a real past date and, if given, an http link', () => {
  assert.throws(() => validateSocialPostFields({}, TODAY), /platform/);
  assert.throws(
    () => validateSocialPostFields({ platform: 'instagram', label: ' ', postedOn: '2026-11-01' }, TODAY),
    /Judul/,
  );
  assert.throws(
    () => validateSocialPostFields({ platform: 'instagram', label: 'a', postedOn: '2026-02-30' }, TODAY),
    /Tanggal tayang tidak valid/,
  );
  assert.throws(
    () => validateSocialPostFields({ platform: 'instagram', label: 'a', postedOn: '2026-11-26' }, TODAY),
    /setelah hari ini/,
  );
  assert.throws(
    () => validateSocialPostFields({ platform: 'tiktok', label: 'a', postedOn: '2026-11-01', url: 'tiktok.com/x' }, TODAY),
    /http/,
  );
  assert.deepEqual(
    validateSocialPostFields(
      { platform: 'tiktok', label: ' Wisuda ', postedOn: '2026-11-25', url: ' https://tiktok.com/x ' },
      TODAY,
    ),
    { platform: 'tiktok', label: 'Wisuda', url: 'https://tiktok.com/x', postedOn: '2026-11-25' },
  );
  assert.equal(periodOfPost('2026-11-25'), '2026-11');
});

test('an import needs a kind and at least one account', () => {
  assert.throws(() => validateInteractionImport({ kind: 'repost', text: 'a' }), /jenis/);
  assert.throws(() => validateInteractionImport({ kind: 'like', text: '' }), /kosong/);
  assert.deepEqual(validateInteractionImport({ kind: 'comment', text: 'handle\nbudi' }), {
    kind: 'comment',
    handles: ['budi'],
  });
});

function post(
  id: string,
  platform: SocialPostView['platform'],
  imported: SocialPostView['imported'],
  postedOn = '2026-11-02',
): SocialPostView {
  return { id, platform, label: id, url: '', postedOn, period: periodOfPost(postedOn), imported };
}

function list(employeeIds: string[]) {
  return { employeeIds, rows: employeeIds.length, accounts: employeeIds.length, unmatched: 0, ambiguous: 0, importedAt: '2026-11-10T00:00:00.000Z' };
}

const everyone: ReportLoyalis[] = [
  { id: 'L1', name: 'Budi', registered: { instagram: true, tiktok: true, facebook: true } },
  { id: 'L2', name: 'Siti', registered: { instagram: true, tiktok: false, facebook: true } },
  { id: 'L3', name: 'Andi', registered: { instagram: true, tiktok: true, facebook: true } },
];

test('a Loyalis counts for a post only when they are in every required list', () => {
  const posts = [
    post('p1', 'tiktok', { like: list(['L1', 'L2']), comment: list(['L1']) }),
    post('p2', 'tiktok', { like: list(['L1', 'L2']), comment: list(['L1', 'L2']) }),
  ];
  const likesOnly = buildInteractionReport({ posts, loyalis: everyone, requiredKinds: ['like'] });
  assert.deepEqual(likesOnly.rows.map((row) => [row.name, row.engaged, row.total]), [
    ['Budi', 2, 2],
    ['Siti', 2, 2],
    ['Andi', 0, 2],
  ]);

  const both = buildInteractionReport({ posts, loyalis: everyone, requiredKinds: ['like', 'comment'] });
  assert.deepEqual(both.rows.map((row) => [row.name, row.engaged]), [
    ['Budi', 2],
    ['Siti', 1],
    ['Andi', 0],
  ]);
  assert.equal(both.rows[0].percent, 100);
  assert.equal(both.rows[1].percent, 50);
});

test('Instagram posts count on comments alone, whatever the checkboxes say', () => {
  const posts = [
    post('p1', 'instagram', { comment: list(['L1']) }),
    post('p2', 'instagram', { like: list(['L1', 'L2']), comment: list(['L1']) }),
    post('p3', 'instagram', { like: list(['L1', 'L2']) }),
  ];
  const report = buildInteractionReport({ posts, loyalis: everyone, requiredKinds: ['like', 'comment'] });
  assert.deepEqual(report.counted.map((item) => item.id), ['p1', 'p2']);
  assert.deepEqual(report.incomplete.map((item) => [item.post.id, item.missing]), [['p3', ['comment']]]);
  assert.equal(report.rows.find((row) => row.employeeId === 'L1')?.engaged, 2);
  // Siti liked p2 but did not comment, so she takes part in neither counted post.
  assert.equal(report.rows.find((row) => row.employeeId === 'L2')?.engaged, 0);
});

test('a post missing a required list is left out for everyone, not counted against them', () => {
  const posts = [
    post('p1', 'instagram', { like: list(['L1']), comment: list(['L1']) }),
    post('p2', 'tiktok', { like: list(['L1']) }),
  ];
  const report = buildInteractionReport({ posts, loyalis: everyone, requiredKinds: ['like', 'comment'] });
  assert.deepEqual(report.counted.map((item) => item.id), ['p1']);
  assert.deepEqual(report.incomplete.map((item) => [item.post.id, item.missing]), [['p2', ['comment']]]);
  assert.equal(report.rows[0].total, 1);
});

test('totals are split by platform', () => {
  const posts = [
    post('p1', 'instagram', { comment: list(['L1']) }),
    post('p2', 'tiktok', { like: list(['L2']) }),
    post('p3', 'tiktok', { like: list(['L1']) }),
  ];
  const report = buildInteractionReport({ posts, loyalis: everyone, requiredKinds: ['like'] });
  const budi = report.rows.find((row) => row.employeeId === 'L1');
  assert.deepEqual(budi?.byPlatform, {
    instagram: { engaged: 1, total: 1 },
    tiktok: { engaged: 1, total: 2 },
    facebook: { engaged: 0, total: 0 },
  });
});

test('a report needs at least one required kind', () => {
  assert.throws(
    () => buildInteractionReport({ posts: [], loyalis: everyone, requiredKinds: [] }),
    /minimal satu/,
  );
});

test('consistency is an exact fraction of the counted posts, never rounded up', () => {
  assert.equal(meetsConsistency(4, 5, 80), true);
  assert.equal(meetsConsistency(3, 5, 80), false);
  assert.equal(meetsConsistency(2399, 3000, 80), false);
  assert.equal(meetsConsistency(5, 5, 100), true);
  assert.equal(meetsConsistency(0, 0, 0), false);
});

test('a missing handle is told apart from not taking part', () => {
  const posts = [
    post('p1', 'tiktok', { like: list(['L1']) }),
    post('p2', 'tiktok', { like: list(['L1', 'L3']) }),
  ];
  const report = buildInteractionReport({ posts, loyalis: everyone, requiredKinds: ['like'] });
  const status = (id: string) => {
    const row = report.rows.find((item) => item.employeeId === id);
    assert.ok(row);
    return consistencyStatus(row, 100);
  };
  assert.equal(status('L1'), 'consistent');
  assert.equal(status('L2'), 'incomplete'); // no TikTok handle registered
  assert.equal(status('L3'), 'inconsistent');
});

test('the page path covers its sub-routes only', () => {
  assert.equal(isSocialInteractionPath('/dashboard/interaksi-sosmed'), true);
  assert.equal(isSocialInteractionPath('/dashboard/interaksi-sosmed/x'), true);
  assert.equal(isSocialInteractionPath('/dashboard/interaksi-sosmed-lain'), false);
});
