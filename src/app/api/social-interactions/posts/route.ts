import { NextRequest, NextResponse } from 'next/server';
import { adminDb } from '@/lib/firebase-admin';
import { SOCIAL_INTERACTION_ROLES } from '@/lib/payroll/roles';
import { errorResponse, requireAuthenticatedProfile, requireRole, requireSatkerHeadPage } from '@/lib/server/auth';
import { createSocialPost } from '@/lib/server/socialInteractions';

export const dynamic = 'force-dynamic';

/** Adds a HuMas post to report on. */
export async function POST(request: NextRequest) {
  try {
    const actor = await requireAuthenticatedProfile(request);
    requireSatkerHeadPage(actor, 'interaksi_sosmed');
    requireRole(actor, SOCIAL_INTERACTION_ROLES);
    const body = await request.json().catch(() => null);
    const post = await createSocialPost(adminDb, actor, body);
    return NextResponse.json({ post }, { status: 201 });
  } catch (error) {
    return errorResponse(error);
  }
}
