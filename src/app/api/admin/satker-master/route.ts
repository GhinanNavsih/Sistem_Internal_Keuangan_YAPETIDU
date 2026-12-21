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
  createAndAddLoyalisAccount,
  loadSatkers,
  moveHeadAccount,
  planHeadRegistrations,
  registerHeadAccounts,
  saveSatker,
  setAccountPages,
} from '@/lib/server/satkerMaster';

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
    linkedEmployeeId: typeof data.linkedEmployeeId === 'string' ? data.linkedEmployeeId : null,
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
    const [users, satkers, loyalisEmployees] = await Promise.all([
      adminDb.collection('users').get(),
      loadSatkers(),
      adminDb
        .collection('Employees_Loyalis')
        .select('personal_info.name', 'personal_info.status', 'personal_info.email', 'employment_profile.department_unit')
        .get(),
    ]);
    const headDocs = users.docs.filter((doc) => {
      const role = doc.data().role;
      return role === 'satker_head' || role === 'satker_head_loyalis' || role === 'loyalis';
    });
    const heads = headDocs.map((doc) => headView(doc.id, doc.data()));
    const activeLinkedIds = new Set(
      users.docs
        .filter((doc) => doc.data().disabled !== true && typeof doc.data().linkedEmployeeId === 'string' && doc.data().linkedEmployeeId)
        .map((doc) => String(doc.data().linkedEmployeeId)),
    );
    const unlinkedLoyalisEmployees = loyalisEmployees.docs
      .filter((doc) => doc.data().personal_info?.status === 'AKTIF' && !activeLinkedIds.has(doc.id))
      .map((doc) => {
        const data = doc.data();
        return {
          id: doc.id,
          name: typeof data.personal_info?.name === 'string' ? data.personal_info.name.trim() : doc.id,
          department: typeof data.employment_profile?.department_unit === 'string'
            ? data.employment_profile.department_unit.trim()
            : '',
          email: typeof data.personal_info?.email === 'string' ? data.personal_info.email.trim() : '',
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name, 'id'));
    const bookIds = [...new Set(satkers.map((satker) => satker.financeUnitId).filter((id): id is string => !!id))];
    const books = await Promise.all(bookIds.map((id) => adminDb.collection(UNIT_COLLECTION).doc(id).get()));
    const bookNames = new Map(books.filter((book) => book.exists).map((book) => [book.id, String(book.data()?.name || book.id)]));
    const registrations = await planHeadRegistrations(headDocs.map((doc) => ({ uid: doc.id, ...doc.data() })));
    return Response.json({
      heads,
      unlinkedLoyalisEmployees,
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
        id,
        name: raw.name,
        initials: raw.initials,
        expectedRevision: raw.expectedRevision,
        ledgerReceiptCategoryDigits: raw.ledgerReceiptCategoryDigits,
        pages,
      });
      return Response.json({ ok: true, id: result.id }, { headers: noStore });
    }

    if (action === 'MOVE_ACCOUNT') {
      const uid = uidOf(raw.uid);
      const target = typeof raw.satkerId === 'string' && raw.satkerId ? raw.satkerId : null;
      if (!target) throw new HttpError(400, 'Pilih SatKer tujuan.');
      const user = await adminDb.collection('users').doc(uid).get();
      const targetRole = user.data()?.role;
      if (!user.exists || (targetRole !== 'satker_head_loyalis' && targetRole !== 'loyalis')) {
        throw new HttpError(404, 'Akun SatKer tidak ditemukan.');
      }
      await moveHeadAccount(actor, uid, target);
      return Response.json({ ok: true }, { headers: noStore });
    }

    if (action === 'REMOVE_ACCOUNT') {
      const uid = uidOf(raw.uid);
      const user = await adminDb.collection('users').doc(uid).get();
      if (!user.exists || user.data()?.role !== 'loyalis') {
        throw new HttpError(400, 'Hanya akun Karyawan Loyalis yang dapat dikeluarkan dari SatKer.');
      }
      await moveHeadAccount(actor, uid, null, 'Pengeluaran akun Karyawan Loyalis dari SatKer oleh Super Administrator');
      return Response.json({ ok: true }, { headers: noStore });
    }

    if (action === 'CREATE_AND_ADD_LOYALIS') {
      const result = await createAndAddLoyalisAccount(actor, {
        satkerId: raw.satkerId,
        employeeId: raw.employeeId,
        email: raw.email,
        password: raw.password,
      });
      return Response.json({ ok: true, uid: result.uid }, { headers: noStore });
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
