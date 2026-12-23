import { NextRequest } from 'next/server';
import { FINANCE_ROLES } from '@/lib/payroll/roles';
import { errorResponse, requireAuthenticatedProfile, requireRole } from '@/lib/server/auth';
import { loadDashboardHistory } from '@/lib/server/dashboardHistory';

export const dynamic = 'force-dynamic';

/** Settled payroll months for the finance dashboard's cards, trend and yearly view. */
export async function GET(request: NextRequest) {
  try {
    const actor = await requireAuthenticatedProfile(request);
    requireRole(actor, FINANCE_ROLES);
    return Response.json({ periods: await loadDashboardHistory() }, {
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (error) {
    return errorResponse(error);
  }
}
