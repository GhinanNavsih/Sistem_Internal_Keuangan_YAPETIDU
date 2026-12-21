import { NextRequest } from 'next/server';
import { ANNUAL_TAX_REPORT_ROLES } from '@/lib/payroll/roles';
import { errorResponse, HttpError, requireAuthenticatedProfile, requireRole } from '@/lib/server/auth';
import { loadBpa1Report } from '@/lib/server/bpa1Data';

export const dynamic = 'force-dynamic';

const FIRST_TAX_YEAR = 2026;

/**
 * BPA1 rows for one tax year, built from the sealed final-period slips of the
 * Loyalis. Read-only: the browser makes the XML and Excel files from this.
 */
export async function GET(request: NextRequest) {
  try {
    const actor = await requireAuthenticatedProfile(request);
    requireRole(actor, ANNUAL_TAX_REPORT_ROLES);

    const raw = request.nextUrl.searchParams.get('year') ?? '';
    const year = Number(raw);
    if (!/^\d{4}$/.test(raw) || year < FIRST_TAX_YEAR || year > FIRST_TAX_YEAR + 50) {
      throw new HttpError(400, `Tahun pajak harus antara ${FIRST_TAX_YEAR} dan ${FIRST_TAX_YEAR + 50}.`);
    }

    const report = await loadBpa1Report(year);
    return Response.json({ report }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return errorResponse(error);
  }
}
