import { strict as assert } from 'node:assert';
import test from 'node:test';
import { NextRequest } from 'next/server';
import { POST } from './connect/route';
import { GET } from './callback/route';

test('starting Instagram authorization requires a signed-in administrator', async () => {
  const result = await POST(new NextRequest('https://saku.unipdu.ac.id/api/social-interactions/instagram/connect', { method: 'POST' }));
  assert.equal(result.status, 401);
});

test('callback rejects an OAuth code without the browser-bound state', async () => {
  const previous = process.env.NEXT_PUBLIC_APP_URL;
  process.env.NEXT_PUBLIC_APP_URL = 'https://saku.unipdu.ac.id';
  try {
    const response = await GET(new NextRequest('https://saku.unipdu.ac.id/api/social-interactions/instagram/callback?code=not-a-real-code&state=untrusted'));
    assert.equal(response.status, 303);
    assert.equal(response.headers.get('location'), 'https://saku.unipdu.ac.id/dashboard/interaksi-sosmed?instagram=failed');
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
    assert.ok(!response.headers.get('location')?.includes('not-a-real-code'));
  } finally {
    if (previous === undefined) delete process.env.NEXT_PUBLIC_APP_URL;
    else process.env.NEXT_PUBLIC_APP_URL = previous;
  }
});
