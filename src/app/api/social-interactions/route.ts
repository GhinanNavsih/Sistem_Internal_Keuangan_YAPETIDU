import { NextRequest, NextResponse } from 'next/server';
import { adminDb } from '@/lib/firebase-admin';
import { SOCIAL_INTERACTION_ROLES } from '@/lib/payroll/roles';
import { errorResponse, requireAuthenticatedProfile, requireSatkerHeadLoyalisOrRoles, requireSatkerHeadPage } from '@/lib/server/auth';
import { loadInteractionOverview } from '@/lib/server/socialInteractions';

export const dynamic = 'force-dynamic';

/** One month's HuMas posts and every active Loyalis (`?period=YYYY-MM`, default this month). */
export async function GET(request: NextRequest) {
  try {
    const actor = await requireAuthenticatedProfile(request);
    requireSatkerHeadPage(actor, 'interaksi_sosmed');
    requireSatkerHeadLoyalisOrRoles(actor, SOCIAL_INTERACTION_ROLES);
    const period = request.nextUrl.searchParams.get('period')?.trim() || undefined;
    return NextResponse.json(await loadInteractionOverview(adminDb, period));
  } catch (error) {
    return errorResponse(error);
  }
}
