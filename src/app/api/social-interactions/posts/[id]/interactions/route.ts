import { NextRequest, NextResponse } from 'next/server';
import { adminDb } from '@/lib/firebase-admin';
import { SOCIAL_INTERACTION_ROLES } from '@/lib/payroll/roles';
import { errorResponse, HttpError, requireAuthenticatedProfile, requireSatkerHeadLoyalisOrRoles, requireSatkerHeadPage } from '@/lib/server/auth';
import { isInteractionKind } from '@/lib/socialInteractions';
import { clearPostInteractions, importPostInteractions } from '@/lib/server/socialInteractions';

export const dynamic = 'force-dynamic';

const SAFE_ID = /^[A-Za-z0-9]{1,64}$/;

type Context = { params: Promise<{ id: string }> };

/**
 * Imports one exported list (likers, commenters or sharers) for a post:
 * `{ kind, text }`. The list is matched against the handles registered for the
 * post's platform; importing a kind again replaces the earlier list.
 */
export async function PUT(request: NextRequest, context: Context) {
  try {
    const actor = await requireAuthenticatedProfile(request);
    requireSatkerHeadPage(actor, 'interaksi_sosmed');
    requireSatkerHeadLoyalisOrRoles(actor, SOCIAL_INTERACTION_ROLES);
    const { id } = await context.params;
    if (!SAFE_ID.test(id)) throw new HttpError(404, 'Postingan tidak ditemukan.');
    const body = await request.json().catch(() => null);
    return NextResponse.json(await importPostInteractions(adminDb, actor, id, body));
  } catch (error) {
    return errorResponse(error);
  }
}

/**
 * Clears one kind's imported list for a post: `DELETE ...?kind=like`. The post
 * and its other lists stay.
 */
export async function DELETE(request: NextRequest, context: Context) {
  try {
    const actor = await requireAuthenticatedProfile(request);
    requireSatkerHeadPage(actor, 'interaksi_sosmed');
    requireSatkerHeadLoyalisOrRoles(actor, SOCIAL_INTERACTION_ROLES);
    const { id } = await context.params;
    if (!SAFE_ID.test(id)) throw new HttpError(404, 'Postingan tidak ditemukan.');
    const kind = request.nextUrl.searchParams.get('kind');
    if (!isInteractionKind(kind)) throw new HttpError(400, 'Pilih jenis interaksi.');
    return NextResponse.json({ post: await clearPostInteractions(adminDb, id, kind) });
  } catch (error) {
    return errorResponse(error);
  }
}
