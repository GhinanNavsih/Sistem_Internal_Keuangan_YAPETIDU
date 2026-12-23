import { randomUUID } from 'node:crypto';
import admin, { adminDb } from '@/lib/firebase-admin';
import { HttpError } from './auth';

const ACCESS_CHANGE_TIMEOUT_MS = 10 * 60 * 1000;

export const ADMIN_REACTIVATION_REQUIRED = 'Akun ini dinonaktifkan oleh Super Administrator. Hubungi Super Administrator untuk mengaktifkannya kembali.';

export function requireSelfServiceRecovery(profile: FirebaseFirestore.DocumentSnapshot) {
  if (!profile.exists) throw new HttpError(404, 'Profil pengguna tidak ditemukan.');
  if (profile.get('disabled') === true) throw new HttpError(403, ADMIN_REACTIVATION_REQUIRED);
}

// Serialize Firebase Auth changes for one UID while keeping Firestore's access
// flag authoritative. An abandoned claim expires so an interrupted request can be retried.
export function claimAccountAccess(
  transaction: FirebaseFirestore.Transaction,
  profile: FirebaseFirestore.DocumentSnapshot,
) {
  if ((profile.get('accessChange.expiresAt')?.toMillis() ?? 0) > Date.now()) {
    throw new HttpError(409, 'Perubahan akses akun sedang diproses. Coba lagi.');
  }
  const id = randomUUID();
  transaction.update(profile.ref, {
    accessChange: {
      id,
      expiresAt: admin.firestore.Timestamp.fromMillis(Date.now() + ACCESS_CHANGE_TIMEOUT_MS),
    },
  });
  return id;
}

export function requireAccountAccessClaim(profile: FirebaseFirestore.DocumentSnapshot, id: string) {
  if (!profile.exists || profile.get('accessChange.id') !== id) {
    throw new HttpError(409, 'Perubahan akses akun telah digantikan. Coba lagi.');
  }
}

export async function releaseAccountAccess(ref: FirebaseFirestore.DocumentReference, id: string) {
  try {
    await adminDb.runTransaction(async (transaction) => {
      const profile = await transaction.get(ref);
      if (profile.get('accessChange.id') === id) {
        transaction.update(ref, { accessChange: admin.firestore.FieldValue.delete() });
      }
    });
  } catch {
    console.error('Could not clear account access change. The claim will expire.');
  }
}
