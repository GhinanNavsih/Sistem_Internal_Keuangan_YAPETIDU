import { NextRequest, NextResponse } from 'next/server';
import { adminDb } from '@/lib/firebase-admin';
import { errorResponse, requireAuthenticatedProfile, requireRole } from '@/lib/server/auth';
import { createOAuthState, hashOAuthState, instagramCallbackUrl, INSTAGRAM_CALLBACK_PATH, INSTAGRAM_OAUTH_COOKIE, INSTAGRAM_OAUTH_TTL_MS } from '@/lib/server/instagramOAuth';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  try {
    const actor = await requireAuthenticatedProfile(request);
    requireRole(actor, ['super_admin']);
    if (actor.impersonatedBy) return Response.json({ error: 'Tidak dapat menghubungkan akun saat impersonasi.' }, { status: 403 });
    const appId = process.env.META_APP_ID;
    const configId = process.env.META_INSTAGRAM_CONFIG_ID;
    if (!appId || !configId || !process.env.META_APP_SECRET || !process.env.META_INSTAGRAM_TOKEN_SECRET) {
      return Response.json({ error: 'Koneksi Instagram belum dikonfigurasi pada server.' }, { status: 503 });
    }
    const state = createOAuthState();
    await adminDb.collection('InstagramOAuthStates').doc(hashOAuthState(state)).create({ uid: actor.uid, expiresAt: Date.now() + INSTAGRAM_OAUTH_TTL_MS });
    const url = new URL('https://www.facebook.com/dialog/oauth');
    url.search = new URLSearchParams({ client_id: appId, config_id: configId, redirect_uri: instagramCallbackUrl(), response_type: 'code', state }).toString();
    const response = NextResponse.json({ url: url.toString() }, { headers: { 'Cache-Control': 'no-store' } });
    response.cookies.set(INSTAGRAM_OAUTH_COOKIE, state, { httpOnly: true, secure: true, sameSite: 'lax', path: INSTAGRAM_CALLBACK_PATH, maxAge: INSTAGRAM_OAUTH_TTL_MS / 1000 });
    return response;
  } catch (error) { return errorResponse(error); }
}
