import { strict as assert } from 'node:assert';
import test from 'node:test';
import { createOAuthState, hashOAuthState, instagramCallbackUrl, validOAuthState } from './instagramOAuth';

test('OAuth state is random, bound to the cookie, and hashes without exposing the value', () => {
  const state = createOAuthState();
  const other = createOAuthState();
  assert.notEqual(state, other);
  assert.equal(validOAuthState(state, state), true);
  assert.equal(validOAuthState(state, other), false);
  assert.equal(validOAuthState(state, undefined), false);
  assert.equal(validOAuthState('bad', 'bad'), false);
  assert.notEqual(hashOAuthState(state), state);
});

test('callback URL comes only from a configured HTTPS origin', () => {
  const previous = process.env.NEXT_PUBLIC_APP_URL;
  try {
    process.env.NEXT_PUBLIC_APP_URL = 'https://saku.unipdu.ac.id';
    assert.equal(instagramCallbackUrl(), 'https://saku.unipdu.ac.id/api/social-interactions/instagram/callback');
    for (const value of ['http://saku.unipdu.ac.id', 'https://example.com/path', 'https://user:pass@example.com']) {
      process.env.NEXT_PUBLIC_APP_URL = value;
      assert.throws(() => instagramCallbackUrl());
    }
  } finally {
    if (previous === undefined) delete process.env.NEXT_PUBLIC_APP_URL;
    else process.env.NEXT_PUBLIC_APP_URL = previous;
  }
});
