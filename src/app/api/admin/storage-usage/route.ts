import { NextRequest, NextResponse } from 'next/server';
import { adminDb, adminStorage } from '@/lib/firebase-admin';
import { errorResponse, requireAuthenticatedProfile, requireRole } from '@/lib/server/auth';

export const dynamic = 'force-dynamic';

/** Listing the bucket is a paid-for operation above a free quota, so the total is kept this long. */
const CACHE_MS = 3 * 24 * 60 * 60 * 1000;

export async function GET(request: NextRequest) {
  try {
    const actor = await requireAuthenticatedProfile(request);
    requireRole(actor, ['super_admin']);
    const ref = adminDb.collection('SystemStatus').doc('storageUsage');
    const cached = (await ref.get()).data();
    if (cached && Date.now() - Number(cached.measuredAt) < CACHE_MS) {
      return NextResponse.json({ bytes: Number(cached.bytes), measuredAt: Number(cached.measuredAt) });
    }
    const [files] = await adminStorage.bucket().getFiles();
    const usage = { bytes: files.reduce((sum, file) => sum + Number(file.metadata.size || 0), 0), measuredAt: Date.now() };
    await ref.set(usage);
    return NextResponse.json(usage);
  } catch (error) {
    return errorResponse(error);
  }
}
