import { NextRequest, NextResponse } from 'next/server';
import admin, { adminAuth, adminDb } from '@/lib/firebase-admin';
import { normalizeUserRole } from '@/lib/payroll/roles';
import { hashOAuthState, instagramCallbackUrl, INSTAGRAM_CALLBACK_PATH, INSTAGRAM_OAUTH_COOKIE, validOAuthState } from '@/lib/server/instagramOAuth';

export const dynamic = 'force-dynamic';

function finish(status: 'connected' | 'failed') {
  const destination = new URL('/dashboard/interaksi-sosmed', instagramCallbackUrl());
  destination.searchParams.set('instagram', status);
  const response = NextResponse.redirect(destination, { status: 303, headers: { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' } });
  response.cookies.set(INSTAGRAM_OAUTH_COOKIE, '', { httpOnly: true, secure: true, sameSite: 'lax', path: INSTAGRAM_CALLBACK_PATH, maxAge: 0 });
  return response;
}

export async function GET(request: NextRequest) {
  const state = request.nextUrl.searchParams.get('state');
  const code = request.nextUrl.searchParams.get('code');
  if (!validOAuthState(state, request.cookies.get(INSTAGRAM_OAUTH_COOKIE)?.value) || !code || code.length > 4096) return finish('failed');
  try {
    const stateRef = adminDb.collection('InstagramOAuthStates').doc(hashOAuthState(state));
    const uid = await adminDb.runTransaction(async (tx) => {
      const snapshot = await tx.get(stateRef);
      const data = snapshot.data();
      if (!snapshot.exists || typeof data?.uid !== 'string' || typeof data.expiresAt !== 'number' || data.expiresAt < Date.now()) throw new Error('Invalid OAuth state');
      tx.delete(stateRef);
      return data.uid as string;
    });
    const [user, profile] = await Promise.all([adminAuth.getUser(uid), adminDb.collection('users').doc(uid).get()]);
    if (user.disabled || !profile.exists || profile.data()?.disabled === true || normalizeUserRole(profile.data()?.role) !== 'super_admin') throw new Error('Account no longer authorized');
    const { META_APP_ID: appId, META_APP_SECRET: appSecret, META_INSTAGRAM_TOKEN_SECRET: secretName, META_INSTAGRAM_ACCOUNT_ID: expectedAccount, META_INSTAGRAM_BUSINESS_ID: expectedBusiness } = process.env;
    if (!appId || !appSecret || !secretName || !expectedAccount || !expectedBusiness || !/^projects\/[a-z0-9-]+\/secrets\/[a-zA-Z0-9_-]+$/.test(secretName)) throw new Error('Instagram configuration missing');
    const exchange = new URL('https://graph.facebook.com/v27.0/oauth/access_token');
    exchange.search = new URLSearchParams({ client_id: appId, client_secret: appSecret, redirect_uri: instagramCallbackUrl(), code }).toString();
    const exchangeResult = await fetch(exchange, { cache: 'no-store' });
    if (!exchangeResult.ok) throw new Error('Meta token exchange failed');
    const payload = await exchangeResult.json() as { access_token?: unknown };
    if (typeof payload.access_token !== 'string' || !payload.access_token) throw new Error('Meta token missing');
    const token = payload.access_token;
    const graphHeaders = { Authorization: `Bearer ${token}` };
    const [businessResult, accountsResult] = await Promise.all([
      fetch('https://graph.facebook.com/v27.0/me?fields=client_business_id', { headers: graphHeaders, cache: 'no-store' }),
      fetch('https://graph.facebook.com/v27.0/me/assigned_instagram_accounts?fields=id,username', { headers: graphHeaders, cache: 'no-store' }),
    ]);
    if (!businessResult.ok || !accountsResult.ok) throw new Error('Meta asset verification failed');
    const business = await businessResult.json() as { client_business_id?: string };
    const accounts = await accountsResult.json() as { data?: { id?: string }[] };
    if (business.client_business_id !== expectedBusiness || !accounts.data?.some((account) => account.id === expectedAccount)) throw new Error('Unexpected business or account');
    const credentials = admin.app().options.credential;
    if (!credentials) throw new Error('Google credentials unavailable');
    const googleToken = await credentials.getAccessToken();
    const saved = await fetch(`https://secretmanager.googleapis.com/v1/${secretName}:addVersion`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${googleToken.access_token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ payload: { data: Buffer.from(token).toString('base64') } }),
      cache: 'no-store',
    });
    if (!saved.ok) throw new Error('Secret storage failed');
    return finish('connected');
  } catch {
    // Neither OAuth codes, credentials nor upstream error bodies belong in logs.
    return finish('failed');
  }
}
