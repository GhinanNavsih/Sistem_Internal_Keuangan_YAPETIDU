import { NextRequest } from 'next/server';
import admin, { adminAuth, adminDb } from '@/lib/firebase-admin';
import { employeeCollectionForId, normalizeEmployeeId } from '@/lib/accountGroups';
import {
  decideUserToEmployeeEmailSync,
  employeeEmailCollectionForRole,
  readEmployeeEmailFields,
} from '@/lib/employeeEmailBackfill';
import { EMPLOYEE_LINK_ROLES, isEmployeeLinkRole, isUserRole, UserRole } from '@/lib/payroll/roles';
import {
  errorResponse,
  HttpError,
  requireAuthenticatedProfile,
  requireRole,
} from '@/lib/server/auth';
import { buildFinancialAuditRecord, newFinancialAuditRef } from '@/lib/server/audit';
import { claimAccountAccess, releaseAccountAccess, requireAccountAccessClaim } from '@/lib/server/accountAccess';
import { linkedAccountUidsByUid } from '@/lib/server/linkedAccounts';
import { ownUnitId, UNIT_COLLECTION } from '@/lib/server/satkerFinance';
import {
  effectiveHeadSatkerName,
  loadSatkers,
  moveHeadAccount,
  saveSatker,
  satkerRef,
} from '@/lib/server/satkerMaster';
import { findSatkerConflict, satkerConflictMessage, validateSatkerFields } from '@/lib/satkerMaster';

export const dynamic = 'force-dynamic';

interface UserInput {
  email?: string;
  password?: string;
  displayName?: string;
  /**
   * Kepala SatKer Loyalis only: the Master SatKer to put the account in. Its
   * name and initials are copied onto the account; they are no longer set per
   * account (see docs/features/satker-head-master.md).
   */
  satkerId?: string;
  /** Kepala SatKer Loyalis only: a Master SatKer to make, then put the account in. */
  newSatker?: { name: string; initials: string };
  role: UserRole;
  permittedCategories: string[];
  linkedEmployeeId?: string;
  /**
   * The employee this account belongs to, which links it to the person's other
   * accounts for role switching (see `@/lib/accountGroups`). Undefined when the
   * request did not send it (an edit keeps the stored value), null to clear it.
   * Ignored for employee-linked roles, which always use `linkedEmployeeId`.
   */
  personEmployeeId?: string | null;
}

function errorCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object' || !('code' in error)) return undefined;
  return typeof error.code === 'string' ? error.code : undefined;
}

function parseUserInput(raw: unknown, requirePassword: boolean): UserInput {
  if (!raw || typeof raw !== 'object') {
    throw new HttpError(400, 'Payload pengguna tidak valid.');
  }
  const value = raw as Record<string, unknown>;
  if (!isUserRole(value.role)) {
    throw new HttpError(400, 'Peran pengguna tidak valid.');
  }
  if (
    !Array.isArray(value.permittedCategories) ||
    value.permittedCategories.some((item) => typeof item !== 'string')
  ) {
    throw new HttpError(400, 'Daftar kategori akses tidak valid.');
  }
  if (requirePassword && (typeof value.password !== 'string' || value.password.length < 6)) {
    throw new HttpError(400, 'Kata sandi minimal enam karakter.');
  }
  if (value.email !== undefined && typeof value.email !== 'string') {
    throw new HttpError(400, 'Alamat email tidak valid.');
  }
  let satkerId: string | undefined;
  let newSatker: { name: string; initials: string } | undefined;
  if (value.role === 'satker_head_loyalis') {
    if (typeof value.satkerId === 'string' && value.satkerId.trim()) {
      satkerId = value.satkerId.trim();
    } else if (value.newSatker && typeof value.newSatker === 'object') {
      const raw = value.newSatker as Record<string, unknown>;
      const fields = validateSatkerFields(raw.name, raw.initials);
      if (!fields.ok) throw new HttpError(400, fields.error);
      newSatker = { name: fields.name, initials: fields.initials };
    }
    if (requirePassword && !satkerId && !newSatker) {
      throw new HttpError(400, 'Pilih SatKer untuk akun Kepala SatKer Loyalis.');
    }
  }
  let personEmployeeId: string | null | undefined;
  if (value.personEmployeeId === undefined) {
    personEmployeeId = undefined;
  } else if (
    value.personEmployeeId === null ||
    (typeof value.personEmployeeId === 'string' && !value.personEmployeeId.trim())
  ) {
    personEmployeeId = null;
  } else {
    personEmployeeId = normalizeEmployeeId(value.personEmployeeId);
    if (!personEmployeeId) {
      throw new HttpError(400, 'ID pegawai untuk ganti peran tidak valid.');
    }
  }
  if (
    EMPLOYEE_LINK_ROLES.includes(value.role) &&
    (typeof value.linkedEmployeeId !== 'string' || !value.linkedEmployeeId.trim())
  ) {
    throw new HttpError(400, 'Peran ini wajib dihubungkan ke pegawai.');
  }

  return {
    email: typeof value.email === 'string' ? value.email.trim().toLowerCase() : undefined,
    password: typeof value.password === 'string' ? value.password : undefined,
    displayName: typeof value.displayName === 'string' ? value.displayName.trim() : '',
    satkerId,
    newSatker,
    role: value.role,
    permittedCategories: Array.from(
      new Set(value.permittedCategories.map((item) => item.trim()).filter(Boolean)),
    ),
    linkedEmployeeId:
      typeof value.linkedEmployeeId === 'string' ? value.linkedEmployeeId.trim() : undefined,
    personEmployeeId,
  };
}

/**
 * The `personEmployeeId` to store: none for Super Admin (never linked), the
 * linked employee for employee-linked roles, otherwise what was sent, or the
 * stored value when nothing was sent.
 */
function personEmployeeIdToSave(input: UserInput, stored: unknown): string | null {
  if (input.role === 'super_admin') return null;
  if (isEmployeeLinkRole(input.role)) return normalizeEmployeeId(input.linkedEmployeeId);
  if (input.personEmployeeId === undefined) return normalizeEmployeeId(stored);
  return input.personEmployeeId;
}

/**
 * A newly chosen employee must exist. Several accounts may name the same one.
 * Employee-linked roles are already checked by `assertEmployeeLink`.
 */
async function assertPersonEmployee(
  input: UserInput,
  id: string | null,
  stored: unknown,
): Promise<void> {
  if (!id || isEmployeeLinkRole(input.role) || id === normalizeEmployeeId(stored)) return;
  const collection = employeeCollectionForId(id);
  const snapshot = collection ? await adminDb.collection(collection).doc(id).get() : null;
  if (!snapshot?.exists) {
    throw new HttpError(409, 'Data pegawai untuk ganti peran tidak ditemukan.');
  }
}

async function assertEmployeeLink(
  input: UserInput,
  excludedUid?: string,
): Promise<void> {
  if (!EMPLOYEE_LINK_ROLES.includes(input.role) || !input.linkedEmployeeId) return;

  const collectionName = input.role === 'loyalis' ? 'Employees_Loyalis' : 'Employees_BlueCollar';
  const employeeSnapshot = await adminDb
    .collection(collectionName)
    .doc(input.linkedEmployeeId)
    .get();
  if (!employeeSnapshot.exists) {
    throw new HttpError(409, 'Data pegawai yang dihubungkan tidak ditemukan.');
  }
  if (
    input.role === 'ketua_shift_satpam' &&
    employeeSnapshot.data()?.employment?.jobCategory !== 'SATPAM'
  ) {
    throw new HttpError(409, 'Ketua Shift wajib terhubung ke pegawai SATPAM.');
  }

  const linkedProfiles = await adminDb
    .collection('users')
    .where('linkedEmployeeId', '==', input.linkedEmployeeId)
    .limit(2)
    .get();
  const conflict = linkedProfiles.docs.find(
    (snapshot) => snapshot.id !== excludedUid && snapshot.data().disabled !== true,
  );
  if (conflict) {
    throw new HttpError(409, 'Pegawai tersebut sudah terhubung ke akun aktif lain.');
  }
}

/** The SatKer chosen on the form exists, or the new one's name and initials are free. */
async function assertSatkerTarget(input: UserInput): Promise<void> {
  if (input.role !== 'satker_head_loyalis') return;
  if (input.satkerId) {
    if (!(await satkerRef(input.satkerId).get()).exists) throw new HttpError(404, 'SatKer yang dipilih tidak ditemukan.');
  } else if (input.newSatker) {
    const conflict = findSatkerConflict(input.newSatker, await loadSatkers());
    if (conflict) throw new HttpError(409, satkerConflictMessage(conflict));
  }
}

/** Puts a Kepala SatKer Loyalis account into the SatKer chosen on the form, making it first when new. */
async function placeInSatker(
  actor: Awaited<ReturnType<typeof requireAuthenticatedProfile>>,
  uid: string,
  input: UserInput,
): Promise<void> {
  if (input.role !== 'satker_head_loyalis') return;
  if (input.newSatker) {
    const { id } = await saveSatker(actor, input.newSatker);
    await moveHeadAccount(actor, uid, id, 'Pembuatan atau perubahan akun oleh Super Administrator');
  } else if (input.satkerId) {
    await moveHeadAccount(actor, uid, input.satkerId, 'Pembuatan atau perubahan akun oleh Super Administrator');
  }
}

export async function GET(request: NextRequest) {
  try {
    const actor = await requireAuthenticatedProfile(request);
    requireRole(actor, ['super_admin']);
    const snapshot = await adminDb.collection('users').get();
    const users = snapshot.docs.map((document): { uid: string } & Record<string, unknown> => ({
      uid: document.id,
      ...document.data(),
    }));
    // Which accounts each one can switch to, decided as a switch would, so the
    // page never re-implements the rules.
    const linkedUids = await linkedAccountUidsByUid(users);
    // Master SatKers for the SatKer picker on the account forms, read here so the
    // page needs no Firestore rule for them.
    const satkers = (await loadSatkers()).map(({ id, name, initials }) => ({ id, name, initials }));
    const satkerNames = new Map<string, string>();
    await Promise.all(users.filter((user) => user.role === 'satker_head_loyalis').map(async (user) => {
      const unit = await adminDb.collection(UNIT_COLLECTION).doc(ownUnitId(user.uid)).get();
      satkerNames.set(user.uid, effectiveHeadSatkerName(user.uid, user, unit.data()));
    }));
    return Response.json(
      {
        users: users.map((user) => ({
          ...user,
          canReactivate: !actor.impersonatedBy && user.disabled === true,
          ...(user.role === 'satker_head_loyalis'
            ? { satkerName: satkerNames.get(user.uid) || '' }
            : typeof user.satkerName === 'string'
              ? { satkerName: user.satkerName }
              : {}),
          linkedAccountUids: linkedUids.get(user.uid) || [],
        })),
        satkers,
      },
      { headers: { 'Cache-Control': 'no-store, max-age=0, must-revalidate' } },
    );
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: NextRequest) {
  let createdUid: string | undefined;
  try {
    const actor = await requireAuthenticatedProfile(request);
    requireRole(actor, ['super_admin']);
    const input = parseUserInput(await request.json(), true);
    if (!input.email) {
      throw new HttpError(400, 'Alamat email wajib diisi.');
    }
    await assertSatkerTarget(input);
    await assertEmployeeLink(input);
    const personEmployeeId = personEmployeeIdToSave(input, null);
    await assertPersonEmployee(input, personEmployeeId, null);

    const userRecord = await adminAuth.createUser({
      email: input.email,
      password: input.password,
      displayName: input.displayName || undefined,
      disabled: false,
    });
    createdUid = userRecord.uid;

    const now = admin.firestore.FieldValue.serverTimestamp();
    const profile = {
      email: input.email,
      displayName: input.displayName || '',
      role: input.role,
      permittedCategories: input.permittedCategories,
      linkedEmployeeId: input.linkedEmployeeId || null,
      personEmployeeId,
      disabled: false,
      createdAt: now,
      createdByUid: actor.uid,
      schemaVersion: 2,
    };
    const employeeCollection = employeeEmailCollectionForRole(input.role);
    const employeeRef =
      employeeCollection && input.linkedEmployeeId
        ? adminDb.collection(employeeCollection).doc(input.linkedEmployeeId)
        : null;
    await adminDb.runTransaction(async (transaction) => {
      const employeeSnapshot = employeeRef ? await transaction.get(employeeRef) : null;
      if (employeeRef && !employeeSnapshot?.exists) {
        throw new HttpError(409, 'Data pegawai yang dihubungkan tidak ditemukan.');
      }
      const employeeEmails =
        employeeCollection && employeeSnapshot
          ? readEmployeeEmailFields(employeeCollection, employeeSnapshot.data())
          : null;
      const emailSync =
        employeeCollection && employeeEmails
          ? decideUserToEmployeeEmailSync({
              mode: 'create',
              role: input.role,
              userDisabled: false,
              userEmail: input.email,
              employeeEmail: employeeEmails.email,
              secondaryEmployeeEmail: employeeEmails.secondaryEmail,
            })
          : null;

      transaction.create(adminDb.collection('users').doc(userRecord.uid), profile);
      transaction.create(
        newFinancialAuditRef(),
        buildFinancialAuditRecord(actor, {
          action: 'USER_CREATED',
          entityType: 'UserProfile',
          entityId: userRecord.uid,
          reason: 'Pembuatan akun oleh Super Administrator',
          after: {
            email: input.email,
            role: input.role,
            linkedEmployeeId: input.linkedEmployeeId || null,
            personEmployeeId,
            ...(input.role === 'satker_head_loyalis'
              ? { satkerId: input.satkerId ?? null, newSatker: input.newSatker ?? null }
              : {}),
          },
        }),
      );
      if (employeeRef && emailSync?.shouldSync) {
        transaction.update(employeeRef, {
          [emailSync.field]: emailSync.nextEmail,
          'audit.updatedAt': now,
          'audit.updatedBy': actor.uid,
        });
        transaction.create(
          newFinancialAuditRef(),
          buildFinancialAuditRecord(actor, {
            action: 'EMPLOYEE_EMAIL_SYNCED',
            entityType: emailSync.collection,
            entityId: input.linkedEmployeeId!,
            reason: 'Sinkronisasi email dari pembuatan akun pegawai',
            before: { email: emailSync.previousEmail || null },
            after: { email: emailSync.nextEmail },
            metadata: {
              sourceUid: userRecord.uid,
              sourceRole: input.role,
              field: emailSync.field,
              trigger: 'user_create',
            },
          }),
        );
      }
    });
    // The account exists from here on; a failure below must not delete it.
    createdUid = undefined;

    let warning: string | undefined;
    try {
      await placeInSatker(actor, userRecord.uid, input);
    } catch (error) {
      warning = `Akun dibuat, tetapi belum masuk SatKer: ${error instanceof Error ? error.message : 'kesalahan tidak dikenal'}. Atur dari Master Kepala SatKer.`;
    }

    return Response.json(
      { message: 'User created successfully', user: { uid: userRecord.uid, ...profile }, ...(warning ? { warning } : {}) },
      { status: 201 },
    );
  } catch (error: unknown) {
    // Compensate only for the just-created Auth account if its profile could not
    // be committed. This never targets an existing or historical user.
    if (createdUid) {
      try {
        await adminAuth.deleteUser(createdUid);
      } catch (rollbackError) {
        console.error('Failed to roll back newly created Auth account:', rollbackError);
      }
    }
    if (errorCode(error) === 'auth/email-already-exists') {
      return Response.json(
        { error: 'Email tersebut sudah terdaftar di sistem.' },
        { status: 400 },
      );
    }
    return errorResponse(error);
  }
}

export async function PUT(request: NextRequest) {
  try {
    const actor = await requireAuthenticatedProfile(request);
    requireRole(actor, ['super_admin']);
    const raw = await request.json();
    const uid = raw && typeof raw === 'object' ? (raw as Record<string, unknown>).uid : null;
    if (typeof uid !== 'string' || !uid) {
      throw new HttpError(400, 'UID pengguna wajib diisi.');
    }
    const input = parseUserInput(raw, false);
    await assertEmployeeLink(input, uid);

    const userRef = adminDb.collection('users').doc(uid);
    const beforeSnapshot = await userRef.get();
    if (!beforeSnapshot.exists) {
      throw new HttpError(404, 'Profil pengguna tidak ditemukan.');
    }
    const before = beforeSnapshot.data()!;
    if (uid === actor.uid && input.role !== 'super_admin') {
      throw new HttpError(409, 'Super Administrator tidak dapat menurunkan perannya sendiri.');
    }
    const personEmployeeId = personEmployeeIdToSave(input, before.personEmployeeId);
    await assertPersonEmployee(input, personEmployeeId, before.personEmployeeId);
    const roleChanged = before.role !== input.role;
    if (
      input.role === 'satker_head_loyalis' &&
      before.role !== 'satker_head_loyalis' &&
      !input.satkerId &&
      !input.newSatker
    ) {
      throw new HttpError(400, 'Pilih SatKer untuk akun Kepala SatKer Loyalis.');
    }
    await assertSatkerTarget(input);

    try {
      await adminAuth.updateUser(uid, {
        ...(input.email ? { email: input.email } : {}),
        displayName: input.displayName || undefined,
      });
    } catch (error: unknown) {
      if (errorCode(error) === 'auth/email-already-exists') {
        throw new HttpError(400, 'Email tersebut sudah terdaftar di sistem.');
      }
      if (errorCode(error) === 'auth/invalid-email') {
        throw new HttpError(400, 'Format email tidak valid.');
      }
      throw error;
    }

    const employeeCollection = employeeEmailCollectionForRole(input.role);
    const employeeRef =
      employeeCollection && input.linkedEmployeeId
        ? adminDb.collection(employeeCollection).doc(input.linkedEmployeeId)
        : null;
    const { after, disabled } = await adminDb.runTransaction(async (transaction) => {
      const currentSnapshot = await transaction.get(userRef);
      const employeeSnapshot = employeeRef ? await transaction.get(employeeRef) : null;
      if (!currentSnapshot.exists) {
        throw new HttpError(404, 'Profil pengguna tidak ditemukan.');
      }
      if (employeeRef && !employeeSnapshot?.exists) {
        throw new HttpError(409, 'Data pegawai yang dihubungkan tidak ditemukan.');
      }
      const isDisabled = currentSnapshot.get('disabled') === true;
      const now = admin.firestore.FieldValue.serverTimestamp();
      const nextEmail = input.email || currentSnapshot.data()?.email || '';
      const nextProfile = {
        email: nextEmail,
        displayName: input.displayName || '',
        role: input.role,
        permittedCategories: input.permittedCategories,
        linkedEmployeeId: input.linkedEmployeeId || null,
        personEmployeeId,
        updatedAt: now,
        updatedByUid: actor.uid,
        schemaVersion: 2,
      };
      const employeeEmails =
        employeeCollection && employeeSnapshot
          ? readEmployeeEmailFields(employeeCollection, employeeSnapshot.data())
          : null;
      const emailSync =
        employeeCollection && employeeEmails
          ? decideUserToEmployeeEmailSync({
              mode: 'update',
              role: input.role,
              userDisabled: isDisabled,
              userEmail: nextEmail,
              previousUserEmail: currentSnapshot.data()?.email,
              employeeEmail: employeeEmails.email,
              secondaryEmployeeEmail: employeeEmails.secondaryEmail,
            })
          : null;

      // Page lists belong to a role; a new role starts with all of its pages.
      transaction.set(
        userRef,
        roleChanged
          ? { ...nextProfile, allowedPages: admin.firestore.FieldValue.delete() }
          : nextProfile,
        { merge: true },
      );
      transaction.create(
        newFinancialAuditRef(),
        buildFinancialAuditRecord(actor, {
          action: 'USER_PROFILE_UPDATED',
          entityType: 'UserProfile',
          entityId: uid,
          reason: 'Perubahan akun oleh Super Administrator',
          before: {
            email: currentSnapshot.data()?.email || null,
            role: currentSnapshot.data()?.role || null,
            linkedEmployeeId: currentSnapshot.data()?.linkedEmployeeId || null,
            personEmployeeId: currentSnapshot.data()?.personEmployeeId || null,
            satkerName: currentSnapshot.data()?.satkerName || null,
            satkerInitials: currentSnapshot.data()?.satkerInitials || null,
          },
          after: {
            email: nextProfile.email,
            role: nextProfile.role,
            linkedEmployeeId: nextProfile.linkedEmployeeId,
            personEmployeeId: nextProfile.personEmployeeId,
          },
        }),
      );
      if (employeeRef && emailSync?.shouldSync) {
        transaction.update(employeeRef, {
          [emailSync.field]: emailSync.nextEmail,
          'audit.updatedAt': now,
          'audit.updatedBy': actor.uid,
        });
        transaction.create(
          newFinancialAuditRef(),
          buildFinancialAuditRecord(actor, {
            action: 'EMPLOYEE_EMAIL_SYNCED',
            entityType: emailSync.collection,
            entityId: input.linkedEmployeeId!,
            reason: 'Sinkronisasi email dari perubahan akun pegawai',
            before: { email: emailSync.previousEmail || null },
            after: { email: emailSync.nextEmail },
            metadata: {
              sourceUid: uid,
              sourceRole: input.role,
              field: emailSync.field,
              trigger: 'user_update',
            },
          }),
        );
      }
      return { after: nextProfile, disabled: isDisabled };
    });

    // Master SatKer membership: the SatKer picked on the form, or out of every
    // SatKer once the account is neither Kepala SatKer Loyalis nor Karyawan Loyalis.
    if (input.role === 'satker_head_loyalis') {
      if (input.newSatker || (input.satkerId && input.satkerId !== before.satkerId)) {
        await placeInSatker(actor, uid, input);
      }
    } else if (input.role !== 'loyalis' && typeof before.satkerId === 'string' && before.satkerId) {
      await moveHeadAccount(actor, uid, null, 'Peran akun bukan lagi Kepala SatKer Loyalis atau Karyawan Loyalis');
    }

    return Response.json({
      message: 'User updated successfully',
      user: { uid, ...after, disabled },
    });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function PATCH(request: NextRequest) {
  let claim: { ref: FirebaseFirestore.DocumentReference; id: string } | undefined;
  try {
    const actor = await requireAuthenticatedProfile(request, { checkRevoked: true });
    requireRole(actor, ['super_admin']);
    if (actor.impersonatedBy) {
      throw new HttpError(403, 'Kembali ke sesi Super Administrator Anda untuk mengaktifkan akun.');
    }
    const uid = request.nextUrl.searchParams.get('uid');
    if (!uid || uid.includes('/')) throw new HttpError(400, 'UID pengguna wajib diisi.');

    const userRef = adminDb.collection('users').doc(uid);
    const id = await adminDb.runTransaction(async (transaction) => {
      const profile = await transaction.get(userRef);
      if (!profile.exists) throw new HttpError(404, 'Profil pengguna tidak ditemukan.');
      if (profile.get('disabled') !== true) return null;
      return claimAccountAccess(transaction, profile);
    });
    if (id === null) {
      if ((await adminAuth.getUser(uid)).disabled) {
        throw new HttpError(409, 'Akun ini menggunakan reaktivasi melalui email.');
      }
      return Response.json({ uid, disabled: false, idempotent: true });
    }
    claim = { ref: userRef, id };

    // Keep the profile disabled until Auth succeeds. A retry can safely finish
    // the Firestore update if it failed after Auth was enabled.
    await adminAuth.revokeRefreshTokens(uid);
    await adminAuth.updateUser(uid, { disabled: false });
    await adminDb.runTransaction(async (transaction) => {
      const profile = await transaction.get(userRef);
      requireAccountAccessClaim(profile, id);
      const now = admin.firestore.FieldValue.serverTimestamp();
      transaction.update(userRef, {
        disabled: false,
        reactivatedAt: now,
        reactivatedByUid: actor.uid,
        updatedAt: now,
        accessChange: admin.firestore.FieldValue.delete(),
      });
      transaction.create(newFinancialAuditRef(), buildFinancialAuditRecord(actor, {
        action: 'USER_REACTIVATED',
        entityType: 'UserProfile',
        entityId: uid,
        reason: 'Reaktivasi akun oleh Super Administrator',
        before: { disabled: true, disabledByUid: profile.get('disabledByUid') ?? null },
        after: { disabled: false },
      }));
    });
    claim = undefined;
    return Response.json({ uid, disabled: false, idempotent: false });
  } catch (error) {
    return errorResponse(error);
  } finally {
    if (claim) await releaseAccountAccess(claim.ref, claim.id);
  }
}

// Historical profiles are never deleted. DELETE retains the existing endpoint
// contract for the UI but performs a revocable, audited deactivation.
export async function DELETE(request: NextRequest) {
  let claim: { ref: FirebaseFirestore.DocumentReference; id: string } | undefined;
  try {
    const actor = await requireAuthenticatedProfile(request, { checkRevoked: true });
    requireRole(actor, ['super_admin']);
    const uid = new URL(request.url).searchParams.get('uid');
    if (!uid || uid.includes('/')) {
      throw new HttpError(400, 'UID pengguna wajib diisi.');
    }
    if (uid === actor.uid) {
      throw new HttpError(409, 'Super Administrator tidak dapat menonaktifkan akunnya sendiri.');
    }

    const userRef = adminDb.collection('users').doc(uid);
    const { id, wasDisabled } = await adminDb.runTransaction(async (transaction) => {
      const currentSnapshot = await transaction.get(userRef);
      if (!currentSnapshot.exists) {
        throw new HttpError(404, 'Profil pengguna tidak ditemukan.');
      }
      const id = claimAccountAccess(transaction, currentSnapshot);
      if (currentSnapshot.get('disabled') === true) return { id, wasDisabled: true };

      // Protect data access before changing Firebase Auth. A retry can finish
      // the Auth update if it failed after committing this profile change.
      transaction.update(userRef, {
        disabled: true,
        disabledAt: admin.firestore.FieldValue.serverTimestamp(),
        disabledByUid: actor.uid,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        schemaVersion: 2,
      });
      transaction.create(
        newFinancialAuditRef(),
        buildFinancialAuditRecord(actor, {
          action: 'USER_DISABLED',
          entityType: 'UserProfile',
          entityId: uid,
          reason: 'Penonaktifan akun tanpa menghapus riwayat',
          before: { disabled: false },
          after: { disabled: true },
        }),
      );
      return { id, wasDisabled: false };
    });
    claim = { ref: userRef, id };
    await adminAuth.updateUser(uid, { disabled: true });
    await adminAuth.revokeRefreshTokens(uid);

    return Response.json({
      message: 'User disabled successfully; history retained',
      uid,
      idempotent: wasDisabled,
    });
  } catch (error) {
    return errorResponse(error);
  } finally {
    if (claim) await releaseAccountAccess(claim.ref, claim.id);
  }
}
