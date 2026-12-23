import admin, { adminAuth, adminDb } from '@/lib/firebase-admin';
import {
  claimAccountAccess,
  releaseAccountAccess,
  requireAccountAccessClaim,
  requireSelfServiceRecovery,
} from '@/lib/server/accountAccess';
import { buildFinancialAuditRecord, newFinancialAuditRef } from '@/lib/server/audit';
import { HttpError } from '@/lib/server/auth';

export const dynamic = 'force-dynamic';

const NO_STORE = { 'Cache-Control': 'no-store' };
const INVALID_LINK = 'Tautan reaktivasi tidak valid, sudah digunakan, atau kedaluwarsa.';

function tokenRefFor(value: unknown) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{32,256}$/.test(value)) {
    throw new HttpError(400, INVALID_LINK);
  }
  return adminDb.collection('reactivation_tokens').doc(value);
}

function timeOf(value: unknown) {
  return value instanceof admin.firestore.Timestamp ? value.toMillis() : Date.parse(String(value || ''));
}

function readEmailToken(snapshot: FirebaseFirestore.DocumentSnapshot) {
  const data = snapshot.data();
  if (
    data?.delivery !== 'email' ||
    data.used === true ||
    data.processing === true ||
    !(timeOf(data.expiresAt) > Date.now()) ||
    typeof data.uid !== 'string' ||
    typeof data.email !== 'string'
  ) {
    throw new HttpError(400, INVALID_LINK);
  }
  return { uid: data.uid, email: data.email, displayName: data.displayName || '', createdAt: timeOf(data.createdAt) };
}

function requireEligibleProfile(
  profile: FirebaseFirestore.DocumentSnapshot,
  token: ReturnType<typeof readEmailToken>,
) {
  requireSelfServiceRecovery(profile);
  if (!Number.isFinite(token.createdAt) || token.createdAt <= timeOf(profile.get('reactivatedAt'))) {
    throw new HttpError(400, INVALID_LINK);
  }
}

async function requireDisabledAuth(uid: string, email: string) {
  const user = await adminAuth.getUser(uid);
  if (!user.disabled || user.email?.toLowerCase() !== email.toLowerCase()) {
    throw new HttpError(400, INVALID_LINK);
  }
}

function recoveryError(error: unknown) {
  if (error instanceof HttpError) {
    return Response.json({ error: error.message }, { status: error.status, headers: NO_STORE });
  }
  if ((error as { code?: string } | undefined)?.code === 'auth/user-not-found') {
    return Response.json({ error: INVALID_LINK }, { status: 400, headers: NO_STORE });
  }
  console.error('Could not complete account recovery.');
  return Response.json({ error: 'Reaktivasi gagal diproses.' }, { status: 500, headers: NO_STORE });
}

export async function GET(request: Request) {
  try {
    const token = readEmailToken(await tokenRefFor(new URL(request.url).searchParams.get('token')).get());
    const profile = await adminDb.collection('users').doc(token.uid).get();
    requireEligibleProfile(profile, token);
    await requireDisabledAuth(token.uid, token.email);
    return Response.json({
      valid: true,
      email: token.email,
      displayName: token.displayName,
    }, { headers: NO_STORE });
  } catch (error) {
    return recoveryError(error);
  }
}

export async function POST(request: Request) {
  let claim: { profileRef: FirebaseFirestore.DocumentReference; id: string } | undefined;
  try {
    const body = await request.json();
    const tokenRef = tokenRefFor(body?.token);
    const password = typeof body?.password === 'string' ? body.password : '';
    if (password.length < 10 || password.length > 128) {
      throw new HttpError(400, 'Kata sandi baru wajib berisi 10–128 karakter.');
    }

    const { token, profileRef, id } = await adminDb.runTransaction(async (transaction) => {
      const token = readEmailToken(await transaction.get(tokenRef));
      const profileRef = adminDb.collection('users').doc(token.uid);
      const profile = await transaction.get(profileRef);
      requireEligibleProfile(profile, token);
      const id = claimAccountAccess(transaction, profile);
      return { token, profileRef, id };
    });
    claim = { profileRef, id };

    await requireDisabledAuth(token.uid, token.email);
    await adminAuth.revokeRefreshTokens(token.uid);
    await adminAuth.updateUser(token.uid, { disabled: false, password });

    await adminDb.runTransaction(async (transaction) => {
      const profile = await transaction.get(profileRef);
      requireAccountAccessClaim(profile, id);
      requireEligibleProfile(profile, token);

      const now = admin.firestore.FieldValue.serverTimestamp();
      transaction.update(profileRef, {
        status: 'active',
        reactivatedAt: now,
        updatedAt: now,
        accessChange: admin.firestore.FieldValue.delete(),
      });
      transaction.update(tokenRef, { used: true, usedAt: now });
      transaction.create(newFinancialAuditRef(), buildFinancialAuditRecord(
        { uid: token.uid, email: token.email, role: 'self_service_reactivation' },
        {
          action: 'USER_REACTIVATED',
          entityType: 'UserProfile',
          entityId: token.uid,
          reason: 'Reaktivasi mandiri melalui tautan email',
          before: { disabled: true },
          after: { disabled: false },
        },
      ));
    });
    claim = undefined;

    return Response.json({
      success: true,
      message: 'Kata sandi diperbarui dan akun aktif kembali. Silakan masuk.',
    }, { headers: NO_STORE });
  } catch (error) {
    return recoveryError(error);
  } finally {
    if (claim) await releaseAccountAccess(claim.profileRef, claim.id);
  }
}
