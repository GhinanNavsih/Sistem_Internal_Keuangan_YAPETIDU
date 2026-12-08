import { NextRequest, NextResponse } from 'next/server';
import { adminDb } from '@/lib/firebase-admin';
import { SOCIAL_INTERACTION_ROLES } from '@/lib/payroll/roles';
import { errorResponse, HttpError, requireAuthenticatedProfile, requireSatkerHeadLoyalisOrRoles, requireSatkerHeadPage } from '@/lib/server/auth';
import { deleteSocialPost } from '@/lib/server/socialInteractions';

export const dynamic = 'force-dynamic';

const SAFE_ID = /^[A-Za-z0-9]{1,64}$/;

type Context = { params: Promise<{ id: string }> };

/** Removes a post and every list imported for it. */
export async function DELETE(request: NextRequest, context: Context) {
  try {
    const actor = await requireAuthenticatedProfile(request);
    requireSatkerHeadPage(actor, 'interaksi_sosmed');
    requireSatkerHeadLoyalisOrRoles(actor, SOCIAL_INTERACTION_ROLES);
    const { id } = await context.params;
    if (!SAFE_ID.test(id)) throw new HttpError(404, 'Postingan tidak ditemukan.');
    await deleteSocialPost(adminDb, id);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return errorResponse(error);
  }
}
