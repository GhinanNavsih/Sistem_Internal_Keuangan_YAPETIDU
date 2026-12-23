import { NextRequest } from 'next/server';
import { adminAuth, adminDb } from '@/lib/firebase-admin';
import { hasSatkerHeadLoyalisAccess, normalizeUserRole, UserRole } from '@/lib/payroll/roles';
import {
  canOpenSatkerHeadPage,
  effectiveSatkerHeadRole,
  getSatkerHeadPage,
  type SatkerHeadPageKey,
} from '@/lib/satkerHeadPages';

export interface AuthenticatedProfile {
  uid: string;
  email: string | null;
  role: UserRole;
  displayName: string;
  /** Optional, per-user SatKer name assigned by Super Admin. */
  satkerName?: string;
  /** Kepala SatKer Loyalis: the Master SatKer (`SatkerMaster/{id}`) the account belongs to. */
  satkerId?: string;
  /** Kepala SatKer: the pages Super Admin switched on. Absent means every page of the role. */
  allowedPages?: string[];
  linkedEmployeeId?: string;
  permittedCategories: string[];
  /** Set when a Super Admin opened this session with "Login via Custom Token". */
  impersonatedBy?: string;
}

export class HttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

export async function requireAuthenticatedProfile(
  request: NextRequest,
  { checkRevoked = false }: { checkRevoked?: boolean } = {},
): Promise<AuthenticatedProfile> {
  const header = request.headers.get('authorization');
  if (!header?.startsWith('Bearer ')) {
    throw new HttpError(401, 'Sesi tidak ditemukan.');
  }

  const token = header.slice('Bearer '.length).trim();
  if (!token) {
    throw new HttpError(401, 'Token autentikasi tidak valid.');
  }

  let decoded;
  try {
    decoded = await adminAuth.verifyIdToken(token, checkRevoked);
  } catch (err) {
    console.error('verifyIdToken failed:', err);
    throw new HttpError(401, 'Sesi tidak valid atau sudah dicabut.');
  }

  const profileSnapshot = await adminDb.collection('users').doc(decoded.uid).get();
  const profile = profileSnapshot.data();
  const role = normalizeUserRole(profile?.role);
  if (!profileSnapshot.exists || !profile || !role) {
    throw new HttpError(403, 'Profil atau peran pengguna tidak valid.');
  }
  if (profile.disabled === true) {
    throw new HttpError(403, 'Akun ini telah dinonaktifkan.');
  }

  return {
    uid: decoded.uid,
    email: decoded.email || null,
    role,
    displayName: String(profile.displayName || decoded.name || ''),
    ...(typeof profile.satkerName === 'string' && profile.satkerName.trim()
      ? { satkerName: profile.satkerName.trim().slice(0, 150) }
      : {}),
    ...(typeof profile.satkerId === 'string' && profile.satkerId
      ? { satkerId: profile.satkerId }
      : {}),
    ...(Array.isArray(profile.allowedPages)
      ? { allowedPages: profile.allowedPages.filter((item: unknown): item is string => typeof item === 'string') }
      : {}),
    linkedEmployeeId:
      typeof profile.linkedEmployeeId === 'string' ? profile.linkedEmployeeId : undefined,
    permittedCategories: Array.isArray(profile.permittedCategories)
      ? profile.permittedCategories.filter((item): item is string => typeof item === 'string')
      : [],
    // Only present when set, so a profile copied into a document never carries
    // an undefined field.
    ...(typeof decoded.impersonatedBy === 'string'
      ? { impersonatedBy: decoded.impersonatedBy }
      : {}),
  };
}

export function requireRole(
  profile: AuthenticatedProfile,
  allowedRoles: readonly UserRole[],
): void {
  if (!allowedRoles.includes(profile.role)) {
    throw new HttpError(403, 'Anda tidak memiliki kewenangan untuk tindakan ini.');
  }
}

export function requireSatkerHeadLoyalisOrRoles(
  profile: AuthenticatedProfile,
  allowedRoles: readonly UserRole[],
): void {
  if (!allowedRoles.includes(profile.role) && !hasSatkerHeadLoyalisAccess(profile)) {
    throw new HttpError(403, 'Anda tidak memiliki kewenangan untuk tindakan ini.');
  }
}

/**
 * Refuses a Kepala SatKer whose account does not have this page switched on
 * (Master Kepala SatKer, `src/lib/satkerHeadPages.ts`). Every other role,
 * including the other kind of Kepala SatKer, passes: the route's own role check
 * still decides for them.
 */
export function requireSatkerHeadPage(
  profile: AuthenticatedProfile,
  keys: SatkerHeadPageKey | readonly SatkerHeadPageKey[],
): void {
  const headRole = effectiveSatkerHeadRole(profile);
  if (!headRole) return;
  // An endpoint several pages use passes once any one of them is switched on.
  const pages = (typeof keys === 'string' ? [keys] : keys).map(getSatkerHeadPage)
    .filter((page) => page.role === headRole);
  if (pages.length === 0) return;
  if (!pages.some((page) => canOpenSatkerHeadPage(profile, page.key))) {
    throw new HttpError(
      403,
      `Halaman ${pages.map((page) => page.label).join(' / ')} tidak diaktifkan untuk akun Anda.`,
    );
  }
}

export function errorResponse(error: unknown): Response {
  if (error instanceof HttpError) {
    return Response.json({ error: error.message, details: error.details }, { status: error.status });
  }
  const message = error instanceof Error ? error.message : 'Terjadi kesalahan internal.';
  console.error('Protected API error:', error);
  return Response.json({ error: message }, { status: 500 });
}
