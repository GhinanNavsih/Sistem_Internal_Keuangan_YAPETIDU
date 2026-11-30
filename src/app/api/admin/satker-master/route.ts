import { NextRequest } from 'next/server';
import { adminDb } from '@/lib/firebase-admin';
import {
  errorResponse,
  HttpError,
  requireAuthenticatedProfile,
  requireRole,
} from '@/lib/server/auth';
import { UNIT_COLLECTION } from '@/lib/server/satkerFinance';
import {
  loadSatkers,
  moveHeadAccount,
  planHeadRegistrations,
  registerHeadAccounts,
  saveSatker,
  setAccountPages,
} from '@/lib/server/satkerMaster';
import { isSatkerHeadRole } from '@/lib/satkerHeadPages';

/**
 * Master Kepala SatKer (Super Admin only, the "Master Kepala SatKer" view of
 * /dashboard/users): the SatKers of Kepala SatKer Loyalis accounts, and the
 * pages each Kepala SatKer account may open. See
 * docs/features/satker-head-master.md.
 */

export const dynamic = 'force-dynamic';

const noStore = { 'Cache-Control': 'no-store, max-age=0, must-revalidate' };

function headView(uid: string, data: Record<string, unknown>) {
  return {
    uid,
    email: typeof data.email === 'string' ? data.email : '',
    displayName: typeof data.displayName === 'string' ? data.displayName : '',
    role: data.role,
    permittedCategories: Array.isArray(data.permittedCategories) ? data.permittedCategories : [],
    ...(Array.isArray(data.allowedPages) ? { allowedPages: data.allowedPages } : {}),
    satkerId: typeof data.satkerId === 'string' ? data.satkerId : null,
    satkerName: typeof data.satkerName === 'string' ? data.satkerName : '',
    satkerInitials: typeof data.satkerInitials === 'string' ? data.satkerInitials : '',
    disabled: data.disabled === true,
  };
}

export async function GET(request: NextRequest) {
  try {
    const actor = await requireAuthenticatedProfile(request);
    requireRole(actor, ['super_admin']);
    const [users, satkers] = await Promise.all([
      adminDb.collection('users').where('role', 'in', ['satker_head', 'satker_head_loyalis']).get(),
      loadSatkers(),
    ]);
    const heads = users.docs.map((doc) => headView(doc.id, doc.data()));
    const bookIds = [...new Set(satkers.map((satker) => satker.financeUnitId).filter((id): id is string => !!id))];
    const books = await Promise.all(bookIds.map((id) => adminDb.collection(UNIT_COLLECTION).doc(id).get()));
    const bookNames = new Map(books.filter((book) => book.exists).map((book) => [book.id, String(book.data()?.name || book.id)]));
    const registrations = await planHeadRegistrations(users.docs.map((doc) => ({ uid: doc.id, ...doc.data() })));
    return Response.json({
      heads,
      satkers: satkers.map((satker) => ({
        ...satker,
        financeUnitName: satker.financeUnitId ? bookNames.get(satker.financeUnitId) ?? null : null,
      })),
      registrations,
    }, { headers: noStore });
  } catch (error) {
    return errorResponse(error);
  }
}

function uidOf(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 128) throw new HttpError(400, 'Akun tidak valid.');
  return value.trim();
}

export async function POST(request: NextRequest) {
  try {
    const actor = await requireAuthenticatedProfile(request);
    requireRole(actor, ['super_admin']);
    const raw = await request.json().catch(() => null) as Record<string, unknown> | null;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new HttpError(400, 'Permintaan tidak valid.');
    const action = raw.action;

    if (action === 'SET_PAGES') {
      await setAccountPages(actor, uidOf(raw.uid), raw.allowedPages);
      return Response.json({ ok: true }, { headers: noStore });
    }

    if (action === 'SAVE_SATKER') {
      const id = raw.id === undefined || raw.id === null ? undefined : String(raw.id);
      const pages = raw.pages && typeof raw.pages === 'object' && !Array.isArray(raw.pages)
        ? raw.pages as Record<string, unknown>
        : undefined;
      const result = await saveSatker(actor, {
        id, name: raw.name, initials: raw.initials, expectedRevision: raw.expectedRevision, pages,
      });
      return Response.json({ ok: true, id: result.id }, { headers: noStore });
    }

    if (action === 'MOVE_ACCOUNT') {
      const uid = uidOf(raw.uid);
      const target = typeof raw.satkerId === 'string' && raw.satkerId ? raw.satkerId : null;
      if (!target) throw new HttpError(400, 'Pilih SatKer tujuan.');
      const user = await adminDb.collection('users').doc(uid).get();
      if (!user.exists || !isSatkerHeadRole(user.data()?.role)) throw new HttpError(404, 'Akun Kepala SatKer tidak ditemukan.');
      await moveHeadAccount(actor, uid, target);
      return Response.json({ ok: true }, { headers: noStore });
    }

    if (action === 'REGISTER_ACCOUNTS') {
      if (!Array.isArray(raw.uids) || raw.uids.length === 0 || raw.uids.length > 200) {
        throw new HttpError(400, 'Pilih akun yang akan didaftarkan.');
      }
      const results = await registerHeadAccounts(actor, raw.uids.map(uidOf));
      return Response.json({ ok: true, results }, { headers: noStore });
    }

    throw new HttpError(400, 'Tindakan tidak dikenal.');
  } catch (error) {
    return errorResponse(error);
  }
}
