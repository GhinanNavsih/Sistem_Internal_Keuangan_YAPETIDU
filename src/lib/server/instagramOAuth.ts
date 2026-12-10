import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export const INSTAGRAM_OAUTH_COOKIE = 'instagram_oauth_state';
export const INSTAGRAM_OAUTH_TTL_MS = 10 * 60 * 1000;
export const INSTAGRAM_CALLBACK_PATH = '/api/social-interactions/instagram/callback';

export function createOAuthState(): string {
  return randomBytes(32).toString('base64url');
}

export function hashOAuthState(state: string): string {
  return createHash('sha256').update(state).digest('hex');
}

export function validOAuthState(state: string | null, cookie: string | undefined): state is string {
  if (!state || !cookie || !/^[A-Za-z0-9_-]{43}$/.test(state) || !/^[A-Za-z0-9_-]{43}$/.test(cookie)) return false;
  return timingSafeEqual(Buffer.from(state), Buffer.from(cookie));
}

/** Allow only the configured application origin, never a request-supplied redirect. */
export function instagramCallbackUrl(): string {
  const origin = process.env.NEXT_PUBLIC_APP_URL;
  if (!origin) throw new Error('NEXT_PUBLIC_APP_URL is not configured');
  const url = new URL(origin);
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('NEXT_PUBLIC_APP_URL must be an HTTPS origin');
  }
  return new URL(INSTAGRAM_CALLBACK_PATH, url.origin).toString();
}
