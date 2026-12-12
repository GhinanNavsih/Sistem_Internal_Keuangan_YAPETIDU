import { strict as assert } from 'node:assert';
import test from 'node:test';
import { graphPages, instagramPostKey } from './instagramImport';

test('identifies the same Instagram post despite URL tracking or reel form', () => {
  assert.equal(instagramPostKey('https://www.instagram.com/p/ABC/?utm_source=x'), 'ABC');
  assert.equal(instagramPostKey('https://instagram.com/reel/ABC/'), 'ABC');
  assert.equal(instagramPostKey('https://evil.example/p/ABC'), '');
});

test('reads all comment pages, removes tokens in next links and uses authorization header', async () => {
  const seen: string[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    const url = String(input);
    seen.push(url);
    assert.equal((init?.headers as Record<string, string>).Authorization, 'Bearer secret');
    assert.equal(url.includes('access_token'), false);
    return Response.json(seen.length === 1
      ? { data: [{ username: 'first' }], paging: { next: 'https://graph.facebook.com/v27.0/1/comments?after=x&access_token=secret' } }
      : { data: [{ username: 'second' }] });
  };
  assert.deepEqual(await graphPages('https://graph.facebook.com/v27.0/1/comments', 'secret', fetcher), [{ username: 'first' }, { username: 'second' }]);
});

test('rejects external pagination and incomplete API responses', async () => {
  const external: typeof fetch = async () => Response.json({ data: [], paging: { next: 'https://evil.example/collect' } });
  await assert.rejects(() => graphPages('https://graph.facebook.com/v27.0/1/comments', 'secret', external));
  const broken: typeof fetch = async () => Response.json({ error: 'bad' }, { status: 400 });
  await assert.rejects(() => graphPages('https://graph.facebook.com/v27.0/1/comments', 'secret', broken));
});
