import { NextRequest } from 'next/server';
import { errorResponse, requireAuthenticatedProfile, requireSatkerHeadLoyalisOrRoles, requireSatkerHeadPage } from '@/lib/server/auth';
import { SOCIAL_INTERACTION_ROLES } from '@/lib/payroll/roles';
import { syncInstagram } from '@/lib/server/instagramImport';

export const dynamic = 'force-dynamic';
export async function POST(request: NextRequest) {
  try {
    const actor = await requireAuthenticatedProfile(request);
    requireSatkerHeadPage(actor, 'interaksi_sosmed');
    requireSatkerHeadLoyalisOrRoles(actor, SOCIAL_INTERACTION_ROLES);
    const body = await request.json().catch(() => ({}));
    return Response.json(await syncInstagram(body.period, actor), { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) { return errorResponse(error); }
}
