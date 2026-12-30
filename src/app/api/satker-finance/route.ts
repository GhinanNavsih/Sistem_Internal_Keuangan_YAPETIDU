import { createHash, randomBytes } from 'node:crypto';
import { NextRequest } from 'next/server';
import admin, { adminDb, adminStorage } from '@/lib/firebase-admin';
import { errorResponse, HttpError, requireAuthenticatedProfile, requireRole, requireSatkerHeadPage } from '@/lib/server/auth';
import {
  ACCOUNT_COLLECTION, CATALOG_META_REF, assertUnitEdit, audit, canReadAll, ensureOwnUnit, ensureUnassignedHeadUnits, fixedAssetCollection, fixedAssetFrom, getUnit,
  type FinancialUnitListItem, activeHeadInitialsByUid, inactiveHeadUids, isInactiveHeadBook, listUnits, loadAccounts, loadFixedAssets, loadSignatureEmployees, resolveUnitLedgerReceiptCategories, unitAccountCatalogSource, openingFrom, publicYear, UNIT_COLLECTION, unitAccountCatalogMetaRef,
  unitAccountCollection, YEAR_COLLECTION, yearRef,
} from '@/lib/server/satkerFinance';
import {
  accountCategoryFromCode, accountId as financialAccountId, academicYearFor, buildFinancialStatements, buildVoucher, CASH_FLOW_SECTIONS,
  calendarYearOf, DEFAULT_ACCOUNTS, defaultCashFlowSection, entryReceiptPaths, MAX_ENTRY_RECEIPTS, MAX_ENTRY_RECEIPT_BYTES, emptyCashFlows, groupNormalBalance, entryCashFlows, fiscalMonths, FinancialAccount, JournalEntry, lastDateOfMonth,
  OpeningBalances, type AccountType, type CashFlowAmounts, validateEntryDate, validateOpeningBalances,
} from '@/lib/satker-finance/core';
import { entryChangeBlocker } from '@/lib/satker-finance/entryEditing';
import { accountDeletionBlocker, journalsUsingAccount, openingHasValue, openingWithout } from '@/lib/satker-finance/accountDeletion';
import { canDeleteSatkerAccount, hasSatkerHeadLoyalisAccess } from '@/lib/payroll/roles';
import { cashFlowSignaturesFrom, defaultCashFlowSignatures, validateCashFlowSignatures } from '@/lib/satker-finance/signatures';
import { importUnitBook } from '@/lib/server/satkerBookImport';
import {
  buildDepreciationJournal, depreciationEntryId, sameJournalLines, validateFixedAsset,
} from '@/lib/satker-finance/depreciation';
import { reconciliationDocId, validateReconciliationInput, type BankReconciliation } from '@/lib/satker-finance/bankReconciliation';
import { MAX_UPLOAD_BYTES, UPLOAD_TYPES_TEXT, detectUploadFileType, parseBase64DataUrl, uploadFileTypeFor } from '@/lib/uploadFileTypes';
import { prepareForStorage } from '@/lib/server/storagePrepare';

export const dynamic = 'force-dynamic';
const noStore = { 'Cache-Control': 'no-store, max-age=0, must-revalidate' };
const monthNames = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
const monthName = (index: number) => monthNames[index - 1];

function string(value: unknown, name: string, max = 150) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) throw new HttpError(400, `${name} wajib diisi (maksimal ${max} karakter).`);
  return value.trim();
}
function inputError(error: unknown): never {
  if (error instanceof HttpError) throw error;
  throw new HttpError(400, error instanceof Error ? error.message : 'Data tidak valid.');
}
/** The receipts a request carries: `receiptDataUrls`, or the single `receiptDataUrl` older clients send. */
function receiptInputs(raw: Record<string, unknown>): unknown[] {
  const value = raw.receiptDataUrls ?? (raw.receiptDataUrl ? [raw.receiptDataUrl] : []);
  if (!Array.isArray(value)) throw new HttpError(400, 'Bukti transaksi tidak valid.');
  if (value.length > MAX_ENTRY_RECEIPTS) throw new HttpError(400, `Bukti transaksi maksimal ${MAX_ENTRY_RECEIPTS} berkas.`);
  return value;
}
async function deleteReceipts(paths: string[]) {
  await Promise.all(paths.map((path) => adminStorage.bucket().file(path).delete({ ignoreNotFound: true }).catch((cleanupError) => console.error('Receipt cleanup failed', cleanupError))));
}
/**
 * Validates receipt photos sent as data URLs and stores them, returning their
 * Storage paths in order. Nothing is stored unless every file is valid (each at
 * most maxBytes; the browser compresses journal receipts to that size). Every
 * call writes new files (random suffix), so adding a receipt never overwrites
 * an old one, which the audit trail still points at.
 */
async function storeReceipts(dataUrls: unknown[], unitId: string, academicYear: string, entryId: string, maxBytes = MAX_UPLOAD_BYTES): Promise<string[]> {
  const files = dataUrls.map((dataUrl) => {
    if (typeof dataUrl !== 'string') throw new HttpError(400, 'Bukti transaksi tidak valid.');
    const buffer = parseBase64DataUrl(dataUrl);
    if (!buffer) throw new HttpError(400, 'Bukti transaksi tidak valid.');
    if (!buffer.length || buffer.length > maxBytes) throw new HttpError(400, `Ukuran tiap bukti maksimal ${maxBytes / (1024 * 1024)} MB.`);
    // The type comes from the file's own bytes, whatever the browser declared.
    const type = detectUploadFileType(buffer);
    if (!type) throw new HttpError(400, `Bukti harus berupa ${UPLOAD_TYPES_TEXT}, dan isi berkas harus sesuai jenisnya.`);
    return { buffer, type };
  });
  const paths: string[] = [];
  try {
    for (const { buffer, type } of files) {
      const stem = `satker-finance/${unitId}/${academicYear}/${entryId}_${randomBytes(8).toString('hex')}`;
      const { bytes, contentType } = await prepareForStorage(buffer, type.mime, stem);
      const receiptPath = `${stem}.${uploadFileTypeFor(contentType)?.extension ?? type.extension}`;
      await adminStorage.bucket().file(receiptPath).save(bytes, { resumable: false, metadata: { contentType } });
      paths.push(receiptPath);
    }
  } catch (error) { await deleteReceipts(paths); throw error; }
  return paths;
}
/** What the audit trail keeps of a journal that is changed or removed. */
function entrySnapshot(entry: Partial<JournalEntry>) {
  return {
    date: entry.date ?? null, monthIndex: entry.monthIndex ?? null, kind: entry.kind ?? null, description: entry.description ?? '',
    totalAmount: entry.totalAmount ?? 0, cashFlowSection: entry.cashFlowSection ?? null, cashFlows: entry.cashFlows ?? null, receiptPaths: entryReceiptPaths(entry),
    lines: (entry.lines || []).map((line) => ({ accountCode: line.accountCode, accountNumber: line.accountNumber ?? null, accountName: line.accountName, debit: line.debit, credit: line.credit, description: line.description ?? null })),
  };
}
function validateMonth(raw: unknown) {
  const month = Number(raw);
  if (!Number.isInteger(month) || month < 1 || month > 12) throw new HttpError(400, 'Bulan tidak valid.');
  return month;
}
function reconciliationFrom(data: FirebaseFirestore.DocumentData): BankReconciliation {
  return {
    monthIndex: Number(data.monthIndex), accountId: String(data.accountId), statementBalance: Number(data.statementBalance || 0),
    items: Array.isArray(data.items) ? data.items : [], ...(data.note ? { note: String(data.note) } : {}),
    revision: Number(data.revision || 0), hasStatement: typeof data.statementPath === 'string',
  };
}
const negateFlows = (flows: CashFlowAmounts): CashFlowAmounts => ({ OPERATING: -flows.OPERATING, INVESTING: -flows.INVESTING, FINANCING: -flows.FINANCING });

async function loadYear(unitId: string, academicYear: string, includeHistory = false) {
  const ref = yearRef(unitId, academicYear);
  const [yearDoc, entryDocs, reconciliationDocs, auditDocs] = await Promise.all([
    ref.get(), ref.collection('entries').orderBy('date', 'asc').get(), ref.collection('bankReconciliations').get(),
    includeHistory ? ref.collection('audit').orderBy('at', 'desc').limit(200).get() : null,
  ]);
  // Keep the date query so legacy records without createdAt remain visible. For a shared date,
  // use the original creation time (not updatedAt); imports with the same timestamp retain query order.
  const entries = entryDocs.docs.sort((a, b) => {
    const dateOrder = String(a.get('date')).localeCompare(String(b.get('date')));
    if (dateOrder) return dateOrder;
    const aTime = a.get('createdAt') instanceof admin.firestore.Timestamp ? a.get('createdAt') as FirebaseFirestore.Timestamp : a.createTime;
    const bTime = b.get('createdAt') instanceof admin.firestore.Timestamp ? b.get('createdAt') as FirebaseFirestore.Timestamp : b.createTime;
    return aTime.seconds - bTime.seconds || aTime.nanoseconds - bTime.nanoseconds;
  }).map((doc) => ({ id: doc.id, ...doc.data() } as JournalEntry));
  const events = auditDocs?.docs.map((doc) => ({ id: doc.id, ...doc.data() })) || [];
  const reconciliations = reconciliationDocs.docs.map((doc) => reconciliationFrom(doc.data()));
  return { ref, year: publicYear(yearDoc.data()), entries, events, reconciliations };
}

function monthlyTrial(accounts: FinancialAccount[], opening: OpeningBalances, entries: JournalEntry[], academicYear: string) {
  return fiscalMonths(academicYear).map((month) => ({ ...month,
    rows: buildFinancialStatements({ accounts, opening, entries, academicYear, monthIndex: month.monthIndex }).rows
      .map((row) => ({ id: financialAccountId(row.account), code: row.account.code, debit: row.endingDebit, credit: row.endingCredit })),
  }));
}

export async function GET(request: NextRequest) {
  try {
    const actor = await requireAuthenticatedProfile(request);
    requireSatkerHeadPage(actor, 'keuangan_satker');
    if (!canReadAll(actor) && !hasSatkerHeadLoyalisAccess(actor) && actor.role !== 'satker_finance_admin') {
      throw new HttpError(403, 'Akses pelaporan SatKer tidak tersedia.');
    }
    let units = await listUnits(actor);
    // A Kepala SatKer Loyalis on no book yet gets their own. Super Admin's list covers every such head, so it gives them all theirs.
    const created = actor.role === 'super_admin'
      ? await ensureUnassignedHeadUnits(actor, units)
      : !units.length && await ensureOwnUnit(actor);
    if (created) units = await listUnits(actor);
    const academicYear = request.nextUrl.searchParams.get('academicYear') || academicYearFor(new Date());
    fiscalMonths(academicYear);
    const monthParam = request.nextUrl.searchParams.get('month') || 'ANNUAL';
    const monthIndex = monthParam === 'ANNUAL' ? 'ANNUAL' : validateMonth(Number(monthParam));
    const unitId = request.nextUrl.searchParams.get('unitId');
    const globalAccounts = await loadAccounts();
    let accounts = globalAccounts;
    // Books of disabled Kepala SatKer Loyalis are left out of the lists; consolidated totals still count them.
    const inactiveHeads = canReadAll(actor) ? await inactiveHeadUids() : new Set<string>();
    // Super Admin and the other readers pick a SatKer from a list; the initials let them find it by its short name.
    const headInitials = canReadAll(actor) ? await activeHeadInitialsByUid() : new Map<string, string>();
    const listedUnits: FinancialUnitListItem[] = units
      .filter((unit) => !isInactiveHeadBook(unit, inactiveHeads))
      .map((unit) => {
        const initials = unit.editorUids.map((uid) => headInitials.get(uid)).find(Boolean);
        return initials ? { ...unit, initials } : unit;
      });
    const base: Record<string, unknown> = { units: listedUnits, accounts, academicYear, monthIndex };
    if (actor.role === 'super_admin') {
      const users = await adminDb.collection('users').get();
      base.editorUsers = users.docs.filter((doc) => {
        const d = doc.data();
        return d.disabled !== true && (d.role === 'satker_finance_admin' || hasSatkerHeadLoyalisAccess({ role: d.role, satkerId: d.satkerId }));
      })
        .map((doc) => ({ uid: doc.id, displayName: doc.data().displayName || doc.data().email || doc.id, role: doc.data().role }));
      base.globalAccounts = globalAccounts;
    }
    if (!unitId) return Response.json(actor.role === 'super_admin' ? { ...base, unit: { id: '', name: 'Pengaturan awal', headName: '', adminName: '', editorUids: [], revision: 0 } } : base, { headers: noStore });
    if (unitId === 'ALL') {
      if (!canReadAll(actor)) throw new HttpError(403, 'Konsolidasi hanya untuk BAK dan Rektorat.');
      const years = await Promise.all(units.map(async (unit) => {
        const [year, unitAccounts] = await Promise.all([loadYear(unit.id, academicYear), loadAccounts(unit.id)]);
        return { ...year, unitAccounts, unit };
      }));
      const sharedAccountIds = new Set(accounts.map(financialAccountId));
      const consolidatedAccounts = [...accounts, ...years.flatMap((year) => year.unitAccounts.filter((account) => !sharedAccountIds.has(financialAccountId(account))))];
      const opening: OpeningBalances = {};
      for (const year of years) {
        for (const [code, balance] of Object.entries(year.year.openingBalances)) {
          const prior = opening[code] || { debit: 0, credit: 0 };
          opening[code] = { debit: prior.debit + balance.debit, credit: prior.credit + balance.credit };
        }
      }
      for (const [code, balance] of Object.entries(opening)) {
        const signed = balance.debit - balance.credit;
        opening[code] = { debit: Math.max(signed, 0), credit: Math.max(-signed, 0) };
      }
      const entries = years.flatMap((year) => year.entries);
      const statements = buildFinancialStatements({ accounts: consolidatedAccounts, opening, entries, academicYear, monthIndex });
      const annualStatements = monthIndex === 'ANNUAL' ? statements : buildFinancialStatements({ accounts: consolidatedAccounts, opening, entries, academicYear, monthIndex: 'ANNUAL' });
      return Response.json({ ...base, accounts: consolidatedAccounts, unit: { id: 'ALL', name: 'Konsolidasi Seluruh SatKer' }, statements, annualStatements, monthlyTrial: monthlyTrial(consolidatedAccounts, opening, entries, academicYear), year: { openingBalances: opening }, entries: [], events: [],
        unitSummaries: years.filter((year) => !isInactiveHeadBook(year.unit, inactiveHeads)).map((year) => ({
          unit: year.unit,
          statements: buildFinancialStatements({ accounts: year.unitAccounts, opening: year.year.openingBalances, entries: year.entries, academicYear, monthIndex }),
        })) }, { headers: noStore });
    }
    const unit = await getUnit(actor, unitId);
    accounts = await loadAccounts(unitId);
    base.accounts = accounts;
    base.accountCatalogSource = unitAccountCatalogSource(unitId);
    const [unitCatalog, state, fixedAssets, signatureEmployees, ledgerReceiptCategoryDigits] = await Promise.all([
      unitAccountCatalogMetaRef(unitId).get(), loadYear(unitId, academicYear, true), loadFixedAssets(unitId), loadSignatureEmployees(), resolveUnitLedgerReceiptCategories(unit),
    ]);
    const statements = buildFinancialStatements({ accounts, opening: state.year.openingBalances, entries: state.entries, academicYear, monthIndex });
    const annualStatements = monthIndex === 'ANNUAL' ? statements : buildFinancialStatements({ accounts, opening: state.year.openingBalances, entries: state.entries, academicYear, monthIndex: 'ANNUAL' });
    return Response.json({ ...base, accountCatalogRevision: Number(unitCatalog.data()?.revision || 0), unit: { ...unit, ledgerReceiptCategoryDigits }, year: state.year, statements, annualStatements, monthlyTrial: monthlyTrial(accounts, state.year.openingBalances, state.entries, academicYear),
      entries: state.entries.map((entry) => {
        const receiptCount = entryReceiptPaths(entry).length;
        const result = { ...entry, hasReceipt: receiptCount > 0, receiptCount };
        delete result.receiptPath;
        delete result.receiptPaths;
        delete result.requestFingerprint;
        return result;
      }),
      events: state.events, fixedAssets, reconciliations: state.reconciliations, signatureEmployees,
      cashFlowSignatures: cashFlowSignaturesFrom(unit.cashFlowSignatures, defaultCashFlowSignatures(unit.headName, signatureEmployees)),
    }, { headers: noStore });
  } catch (error) { return errorResponse(error); }
}

export async function POST(request: NextRequest) {
  try {
    const actor = await requireAuthenticatedProfile(request);
    requireSatkerHeadPage(actor, 'keuangan_satker');
    const raw = await request.json() as Record<string, unknown>;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new HttpError(400, 'Payload pelaporan tidak valid.');
    const action = string(raw.action, 'Tindakan', 50);
    if (action === 'SAVE_UNIT') {
      requireRole(actor, ['super_admin']);
      const id = string(raw.id, 'ID SatKer', 50).toLowerCase();
      if (!/^[a-z0-9][a-z0-9-]{1,49}$/.test(id)) throw new HttpError(400, 'ID SatKer hanya boleh berisi huruf kecil, angka, dan tanda hubung.');
      const name = string(raw.name, 'Nama SatKer');
      const headName = typeof raw.headName === 'string' ? raw.headName.trim().slice(0, 150) : '';
      const adminName = typeof raw.adminName === 'string' ? raw.adminName.trim().slice(0, 150) : '';
      if (!Array.isArray(raw.editorUids) || raw.editorUids.some((value) => typeof value !== 'string')) throw new HttpError(400, 'Daftar pengelola SatKer tidak valid.');
      const editorUids = [...new Set(raw.editorUids as string[])];
      if (editorUids.length > 20) throw new HttpError(400, 'Maksimal 20 pengelola per SatKer.');
      const editors = await Promise.all(editorUids.map((uid) => adminDb.collection('users').doc(uid).get()));
      if (editors.some((doc) => {
        const d = doc.data();
        return !doc.exists || d?.disabled === true || !(d?.role === 'satker_finance_admin' || hasSatkerHeadLoyalisAccess({ role: d?.role, satkerId: d?.satkerId }));
      })) {
        throw new HttpError(400, 'Pengelola harus akun aktif Kepala SatKer Loyalis atau sekretariat keuangan.');
      }
      const ref = adminDb.collection(UNIT_COLLECTION).doc(id);
      await adminDb.runTransaction(async (tx) => {
        const current = await tx.get(ref);
        const revision = Number(current.data()?.revision || 0);
        if (current.exists && raw.expectedRevision !== revision) throw new HttpError(409, 'Data SatKer berubah. Muat ulang sebelum menyimpan.');
        const after = { name, headName, adminName, editorUids, revision: revision + 1, updatedAt: admin.firestore.FieldValue.serverTimestamp(), updatedBy: actor.uid };
        tx.set(ref, after, { merge: true });
        tx.create(adminDb.collection('SatkerFinancialConfigAudit').doc(), { action: current.exists ? 'UNIT_UPDATED' : 'UNIT_CREATED', target: id, before: current.data() || null, after, actorUid: actor.uid, actorRole: actor.role, at: admin.firestore.FieldValue.serverTimestamp() });
      });
      return Response.json({ ok: true }, { headers: noStore });
    }
    if (action === 'SAVE_CASH_FLOW_SIGNATURES') {
      const unitId = string(raw.unitId, 'SatKer', 50);
      const unit = await getUnit(actor, unitId);
      assertUnitEdit(actor, unit);
      let signatures: ReturnType<typeof validateCashFlowSignatures>;
      try { signatures = validateCashFlowSignatures(raw.signatures); } catch (error) { inputError(error); }
      const ref = adminDb.collection(UNIT_COLLECTION).doc(unitId);
      await adminDb.runTransaction(async (tx) => {
        const current = await tx.get(ref);
        if (!current.exists) throw new HttpError(404, 'SatKer tidak ditemukan.');
        assertUnitEdit(actor, { ...unit, ...current.data() });
        const revision = Number(current.data()?.revision || 0);
        if (raw.expectedRevision !== revision) throw new HttpError(409, 'Konfigurasi SatKer berubah. Muat ulang sebelum menyimpan.');
        const ids = [...new Set(Object.values(signatures).flatMap((slot) => slot.employeeId ? [slot.employeeId] : []))];
        const employees = await Promise.all(ids.map((id) => tx.get(adminDb.collection('Employees_Loyalis').doc(id))));
        if (employees.some((employee) => !employee.exists || employee.data()?.personal_info?.status !== 'AKTIF')) {
          throw new HttpError(400, 'Pilih penandatangan dari Loyalis aktif atau isi namanya secara manual.');
        }
        const now = admin.firestore.FieldValue.serverTimestamp();
        tx.update(ref, { cashFlowSignatures: signatures, revision: revision + 1, updatedAt: now, updatedBy: actor.uid });
        tx.create(adminDb.collection('SatkerFinancialConfigAudit').doc(), {
          action: 'CASH_FLOW_SIGNATURES_UPDATED', target: unitId, before: current.data()?.cashFlowSignatures || null, after: signatures,
          actorUid: actor.uid, actorRole: actor.role, at: now,
        });
      });
      return Response.json({ ok: true }, { headers: noStore });
    }
    if (action === 'SAVE_UNIT_ACCOUNT') {
      const unitId = string(raw.unitId, 'SatKer', 50);
      const unit = await getUnit(actor, unitId);
      assertUnitEdit(actor, unit);
      const code = string(raw.code, 'Nomor akun', 20);
      if (!/^\d+(\.\d+)?$/.test(code)) throw new HttpError(400, 'Nomor akun harus berupa angka atau desimal.');
      const name = string(raw.name, 'Nama akun');
      const accounts = await loadAccounts(unitId);
      const requestedId = typeof raw.accountId === 'string' ? raw.accountId : '';
      const current = requestedId ? accounts.find((account) => account.localAccountId === requestedId) : undefined;
      if (requestedId && !current) throw new HttpError(404, 'Akun SatKer tidak ditemukan. Muat ulang daftar akun.');
      const localAccountId = requestedId || `custom_${unitId}_${randomBytes(12).toString('hex')}`;
      if (!/^[a-zA-Z0-9_-]{6,120}$/.test(localAccountId)) throw new HttpError(400, 'ID akun tidak valid.');
      if (accounts.some((account) => account.code === code && account.localAccountId !== localAccountId)) {
        throw new HttpError(409, 'Nomor akun sudah digunakan di SatKer ini.');
      }

      const existingRevision = Number(current?.revision || 0);
      const expectedRevision = requestedId ? raw.expectedRevision : 0;
      if (expectedRevision !== existingRevision) throw new HttpError(409, 'Akun berubah. Muat ulang sebelum menyimpan.');
      const catalogMeta = unitAccountCatalogMetaRef(unitId);
      const expectedCatalogRevision = raw.expectedCatalogRevision;
      if (typeof expectedCatalogRevision !== 'number' || !Number.isInteger(expectedCatalogRevision)) throw new HttpError(400, 'Versi katalog akun tidak valid. Muat ulang sebelum menyimpan.');

      const sourceCode = localAccountId.startsWith('base_') ? localAccountId.slice('base_'.length) : '';
      const sourceAccount = sourceCode ? accounts.find((account) => account.localAccountId === localAccountId) : undefined;
      if (sourceCode && !sourceAccount) throw new HttpError(400, 'Akun dasar tidak ditemukan.');
      const chosenCashFlowSection = CASH_FLOW_SECTIONS.includes(raw.cashFlowSection as typeof CASH_FLOW_SECTIONS[number]) ? raw.cashFlowSection as typeof CASH_FLOW_SECTIONS[number] : null;
      let accountData: Record<string, unknown>;
      if (sourceAccount) {
        const type = sourceAccount.type;
        const inferredCategory = accountCategoryFromCode(code);
        if (code !== sourceAccount.code && inferredCategory && inferredCategory.type !== type) {
          throw new HttpError(400, `Nomor akun berawalan ${inferredCategory.digit} harus masuk kategori ${inferredCategory.digit} · ${inferredCategory.label}.`);
        }
        const isCashBank = (type === 'AKTIVA' && (code.startsWith('10') || code.startsWith('11')))
          || raw.cashEquivalent === true
          || sourceAccount.cashEquivalent;
        const cashEquivalent = isCashBank;
        const contra = raw.contra === true && !cashEquivalent;
        const normalBalance = groupNormalBalance(type, contra);
        const reportTarget = ['TERIMA', 'KELUAR'].includes(type) ? 'INCOME_STATEMENT' : 'BALANCE_SHEET';
        const cashFlowSection = cashEquivalent ? null : (chosenCashFlowSection ?? sourceAccount.cashFlowSection ?? defaultCashFlowSection(type, code));
        accountData = { baseCode: sourceCode, code, name, normalBalance, reportTarget, cashEquivalent, cashFlowSection, postable: true };
      } else if (current) {
        const inferredCategory = accountCategoryFromCode(code);
        if (code !== current.code && inferredCategory && inferredCategory.type !== current.type) {
          throw new HttpError(400, `Nomor akun berawalan ${inferredCategory.digit} harus masuk kategori ${inferredCategory.digit} · ${inferredCategory.label}.`);
        }
        // The unit's own accounts may also change their contra flag and cash-flow classification; journals keep the split they were posted with.
        accountData = { ...current, code, name,
          ...(typeof raw.contra === 'boolean' && !current.cashEquivalent ? { normalBalance: groupNormalBalance(current.type, raw.contra) } : {}),
          ...(chosenCashFlowSection && !current.cashEquivalent ? { cashFlowSection: chosenCashFlowSection } : {}) };
        delete accountData.id;
        delete accountData.localAccountId;
      } else {
        const type = raw.type as AccountType;
        if (!['AKTIVA', 'HUTANG', 'MODAL', 'TERIMA', 'KELUAR'].includes(type)) throw new HttpError(400, 'Kelompok akun tidak valid.');
        const inferredCategory = accountCategoryFromCode(code);
        if (inferredCategory && inferredCategory.type !== type) {
          throw new HttpError(400, `Nomor akun berawalan ${inferredCategory.digit} harus masuk kategori ${inferredCategory.digit} · ${inferredCategory.label}.`);
        }
        const isCashBank = (type === 'AKTIVA' && (code.startsWith('10') || code.startsWith('11'))) || raw.cashEquivalent === true;
        const cashEquivalent = isCashBank;
        if (cashEquivalent && (type !== 'AKTIVA' || (!code.startsWith('10') && !code.startsWith('11')))) {
          throw new HttpError(400, 'Akun kas atau bank harus bertipe Aktiva dan memakai nomor 10xxx atau 11xxx.');
        }
        const contra = raw.contra === true && !cashEquivalent;
        const normalBalance = groupNormalBalance(type, contra);
        const reportTarget = type === 'TERIMA' || type === 'KELUAR' ? 'INCOME_STATEMENT' : 'BALANCE_SHEET';
        const cashFlowSection = cashEquivalent ? null : chosenCashFlowSection ?? defaultCashFlowSection(type, code);
        accountData = { code, name, type, normalBalance, reportTarget, postable: true, cashEquivalent, cashFlowSection };
      }
      const accountRef = unitAccountCollection(unitId).doc(localAccountId);
      await adminDb.runTransaction(async (tx) => {
        const [meta, before] = await Promise.all([tx.get(catalogMeta), tx.get(accountRef)]);
        const currentCatalogRevision = Number(meta.data()?.revision || 0);
        if (currentCatalogRevision !== expectedCatalogRevision) throw new HttpError(409, 'Katalog akun berubah. Muat ulang sebelum menyimpan.');
        const revision = Number(before.data()?.revision || 0);
        if (revision !== existingRevision || (!requestedId && before.exists)) throw new HttpError(409, 'Akun berubah. Muat ulang sebelum menyimpan.');
        const after = { ...accountData, revision: revision + 1, updatedAt: admin.firestore.FieldValue.serverTimestamp(), updatedBy: actor.uid };
        tx.set(accountRef, after);
        tx.set(catalogMeta, { revision: currentCatalogRevision + 1, updatedAt: admin.firestore.FieldValue.serverTimestamp() }, { merge: true });
        tx.create(adminDb.collection('SatkerFinancialConfigAudit').doc(), {
          action: requestedId ? 'UNIT_ACCOUNT_UPDATED' : 'UNIT_ACCOUNT_CREATED', target: `${unitId}:${localAccountId}`,
          before: before.data() || null, after, unitId, actorUid: actor.uid, actorRole: actor.role,
          at: admin.firestore.FieldValue.serverTimestamp(),
        });
      });
      return Response.json({ ok: true }, { headers: noStore });
    }
    if (action === 'DELETE_UNIT_ACCOUNT') {
      const unitId = string(raw.unitId, 'SatKer', 50);
      const unit = await getUnit(actor, unitId);
      if (!canDeleteSatkerAccount(actor.role, unit.editorUids.includes(actor.uid))) throw new HttpError(403, 'Anda tidak dapat menghapus akun SatKer ini.');
      const localAccountId = string(raw.accountId, 'Akun SatKer', 120);
      const expectedRevision = raw.expectedRevision;
      const expectedCatalogRevision = raw.expectedCatalogRevision;
      if (!Number.isInteger(expectedRevision) || !Number.isInteger(expectedCatalogRevision)) throw new HttpError(400, 'Versi akun tidak valid. Muat ulang sebelum menghapus.');
      const account = (await loadAccounts(unitId)).find((item) => item.localAccountId === localAccountId);
      if (!account) throw new HttpError(404, 'Akun SatKer tidak ditemukan. Muat ulang daftar akun.');
      // Journals, opening balances, fixed assets and reconciliations refer to the ledger identity (financialAccountId).
      const key = financialAccountId(account);
      // Standard accounts (base_) come from the shared catalog, so deleting one leaves a marker that hides it for this SatKer only.
      const standard = localAccountId.startsWith('base_');
      const label = `Akun ${account.code} ${account.name}`.trim();
      const accountRef = unitAccountCollection(unitId).doc(localAccountId);
      const catalogMeta = unitAccountCatalogMetaRef(unitId);
      const assetsRef = fixedAssetCollection(unitId);
      const prefix = `${unitId}_`;
      const yearsRef = adminDb.collection(YEAR_COLLECTION).where(admin.firestore.FieldPath.documentId(), '>=', prefix)
        .where(admin.firestore.FieldPath.documentId(), '<', `${prefix}`);
      await adminDb.runTransaction(async (tx) => {
        const [accountDoc, meta, yearDocs, assetDocs] = await Promise.all([tx.get(accountRef), tx.get(catalogMeta), tx.get(yearsRef), tx.get(assetsRef)]);
        // POST_ENTRY writes CATALOG_META_REF with every journal, so reading it makes a journal posted meanwhile (even the first of a new year) retry this check.
        await tx.get(CATALOG_META_REF);
        if (Number(meta.data()?.revision || 0) !== expectedCatalogRevision) throw new HttpError(409, 'Daftar akun SatKer berubah. Muat ulang sebelum menghapus.');
        const revision = Number(accountDoc.data()?.revision || 0);
        if (revision !== expectedRevision) throw new HttpError(409, 'Akun berubah. Muat ulang sebelum menghapus.');
        // Read every journal of the SatKer in this transaction: a journal posted meanwhile changes its year, so this check retries.
        const books = await Promise.all(yearDocs.docs.map(async (yearDoc) => ({
          yearDoc,
          entries: await tx.get(yearDoc.ref.collection('entries')),
          reconciliations: await tx.get(yearDoc.ref.collection('bankReconciliations')),
        })));
        const journals = books.flatMap(({ entries }) => entries.docs.map((doc) => ({ ...doc.data(), id: doc.id }) as Pick<JournalEntry, 'id' | 'date' | 'description' | 'lines'>));
        const openingYears = books.filter(({ yearDoc }) => openingHasValue(openingFrom(yearDoc.data()?.openingBalances), key))
          .map(({ yearDoc }) => String(yearDoc.data()?.academicYear || yearDoc.id));
        const assetUses = assetDocs.docs.map((doc) => fixedAssetFrom(doc.id, doc.data()))
          .filter((asset) => [asset.assetAccountId, asset.accumulatedAccountId, asset.expenseAccountId].includes(key)).length;
        const reconciliations = books.flatMap(({ reconciliations: found }) => found.docs).filter((doc) => doc.data().accountId === key).length;
        const blocker = accountDeletionBlocker({ journals: journalsUsingAccount(journals, key), openingYears, fixedAssets: assetUses, reconciliations }, label);
        if (blocker) throw new HttpError(409, blocker);

        const now = admin.firestore.FieldValue.serverTimestamp();
        // Only zero rows can remain for the account here. The map is replaced whole, so no saved balance keeps the deleted account.
        for (const { yearDoc } of books) {
          const opening = openingFrom(yearDoc.data()?.openingBalances);
          if (!(key in opening)) continue;
          tx.update(yearDoc.ref, { openingBalances: openingWithout(opening, key), revision: admin.firestore.FieldValue.increment(1), updatedAt: now });
        }
        if (standard) tx.set(accountRef, { code: account.code, deleted: true, revision: revision + 1, updatedAt: now, updatedBy: actor.uid });
        else tx.delete(accountRef);
        tx.set(catalogMeta, { revision: Number(meta.data()?.revision || 0) + 1, updatedAt: now }, { merge: true });
        tx.create(adminDb.collection('SatkerFinancialConfigAudit').doc(), {
          action: 'UNIT_ACCOUNT_DELETED', target: `${unitId}:${localAccountId}`,
          before: { code: account.code, name: account.name, type: account.type, standard, revision }, after: null,
          unitId, actorUid: actor.uid, actorRole: actor.role, at: now,
        });
      });
      return Response.json({ ok: true }, { headers: noStore });
    }
    if (action === 'SAVE_ACCOUNT') {
      requireRole(actor, ['super_admin']);
      const code = string(raw.code, 'Kode akun', 5);
      const original = DEFAULT_ACCOUNTS.find((account) => account.code === code);
      if (!original) throw new HttpError(400, 'Kode akun tidak ditemukan dalam katalog.');
      const name = string(raw.name, 'Nama akun');
      const normalBalance = raw.normalBalance;
      const reportTarget = raw.reportTarget;
      if (normalBalance !== 'DEBIT' && normalBalance !== 'CREDIT') throw new HttpError(400, 'Pos saldo tidak valid.');
      if (reportTarget !== 'BALANCE_SHEET' && reportTarget !== 'INCOME_STATEMENT') throw new HttpError(400, 'Pos laporan tidak valid.');
      if (original.type === 'AKTIVA' && reportTarget !== 'BALANCE_SHEET' || original.type === 'HUTANG' && reportTarget !== 'BALANCE_SHEET' || original.type === 'MODAL' && reportTarget !== 'BALANCE_SHEET' || ['TERIMA', 'KELUAR'].includes(original.type) && reportTarget !== 'INCOME_STATEMENT') throw new HttpError(400, 'Pos laporan tidak sesuai kelompok akun.');
      const isCashBank = (original.type === 'AKTIVA' && (code.startsWith('10') || code.startsWith('11'))) || raw.cashEquivalent === true;
      const cashEquivalent = isCashBank;
      if (cashEquivalent && code !== '10000' && !code.startsWith('11')) throw new HttpError(400, 'Hanya kode kas 10000 atau kelompok bank 11xxx dapat menjadi kas/bank.');
      const cashFlowSection = cashEquivalent ? null : raw.cashFlowSection;
      if (!cashEquivalent && !CASH_FLOW_SECTIONS.includes(cashFlowSection as typeof CASH_FLOW_SECTIONS[number])) throw new HttpError(400, 'Klasifikasi arus kas wajib diisi.');
      const ref = adminDb.collection(ACCOUNT_COLLECTION).doc(code);
      await adminDb.runTransaction(async (tx) => {
        const [meta, before] = await Promise.all([tx.get(CATALOG_META_REF), tx.get(ref)]);
        // A used code keeps what its posted figures mean; the normal side (presentation and warnings) and the cash-flow
        // classification (applied to journals posted from now on) may still change.
        const stored = (before.data() || original) as Partial<FinancialAccount>;
        if ((meta.data()?.usedCodes || []).includes(code) && (String(stored.name || '') !== name || stored.reportTarget !== reportTarget || (stored.cashEquivalent === true) !== cashEquivalent)) {
          throw new HttpError(409, 'Kode akun sudah dipakai di saldo awal atau jurnal: nama, pos laporan, dan status kas/banknya tidak dapat diubah. Pos saldo dan klasifikasi arus kas tetap dapat diubah.');
        }
        const revision = Number(before.data()?.revision || 0);
        if (raw.expectedRevision !== revision) throw new HttpError(409, 'Akun berubah. Muat ulang sebelum menyimpan.');
        const after = { name, normalBalance, reportTarget, cashEquivalent, cashFlowSection, revision: revision + 1, updatedAt: admin.firestore.FieldValue.serverTimestamp(), updatedBy: actor.uid };
        tx.set(ref, after);
        tx.set(CATALOG_META_REF, { revision: admin.firestore.FieldValue.increment(1), updatedAt: admin.firestore.FieldValue.serverTimestamp() }, { merge: true });
        tx.create(adminDb.collection('SatkerFinancialConfigAudit').doc(), { action: 'ACCOUNT_UPDATED', target: code, before: before.data() || original, after, actorUid: actor.uid, actorRole: actor.role, at: admin.firestore.FieldValue.serverTimestamp() });
      });
      return Response.json({ ok: true }, { headers: noStore });
    }
    if (action === 'SAVE_FIXED_ASSET' || action === 'DELETE_FIXED_ASSET') {
      const unitId = string(raw.unitId, 'SatKer', 50);
      const unit = await getUnit(actor, unitId);
      assertUnitEdit(actor, unit);
      const deleting = action === 'DELETE_FIXED_ASSET';
      const requestedId = typeof raw.assetId === 'string' ? raw.assetId : '';
      if (deleting && !requestedId) throw new HttpError(400, 'ID aset wajib diisi.');
      const assetId = requestedId || `asset_${randomBytes(12).toString('hex')}`;
      if (!/^[a-zA-Z0-9_-]{8,100}$/.test(assetId)) throw new HttpError(400, 'ID aset tidak valid.');
      let asset: ReturnType<typeof validateFixedAsset> | undefined;
      if (!deleting) {
        const accounts = await loadAccounts(unitId);
        try { asset = validateFixedAsset(raw, accounts); } catch (error) { inputError(error); }
      }
      const ref = fixedAssetCollection(unitId).doc(assetId);
      await adminDb.runTransaction(async (tx) => {
        const before = await tx.get(ref);
        if (requestedId && !before.exists) throw new HttpError(404, 'Aset tidak ditemukan. Muat ulang daftar aset.');
        if (!requestedId && before.exists) throw new HttpError(409, 'ID aset sudah dipakai.');
        const revision = Number(before.data()?.revision || 0);
        if (raw.expectedRevision !== revision) throw new HttpError(409, 'Aset berubah. Muat ulang sebelum menyimpan.');
        const now = admin.firestore.FieldValue.serverTimestamp();
        const after = deleting ? null : { ...asset!, revision: revision + 1, updatedAt: now, updatedBy: actor.uid };
        if (deleting) tx.delete(ref);
        else tx.set(ref, after!);
        tx.create(adminDb.collection('SatkerFinancialConfigAudit').doc(), {
          action: deleting ? 'FIXED_ASSET_DELETED' : before.exists ? 'FIXED_ASSET_UPDATED' : 'FIXED_ASSET_CREATED', target: `${unitId}:${assetId}`,
          before: before.data() || null, after, unitId, actorUid: actor.uid, actorRole: actor.role, at: now,
        });
      });
      return Response.json({ ok: true, assetId }, { headers: noStore });
    }
    const unitId = string(raw.unitId, 'SatKer', 50);
    const academicYear = string(raw.academicYear, 'Tahun akademik', 9);
    fiscalMonths(academicYear);
    const unit = await getUnit(actor, unitId);
    const year = yearRef(unitId, academicYear);
    if (action === 'SAVE_OPENING') {
      assertUnitEdit(actor, unit);
      const [accounts, catalogMeta, unitCatalogMeta] = await Promise.all([loadAccounts(unitId), CATALOG_META_REF.get(), unitAccountCatalogMetaRef(unitId).get()]);
      const opening = openingFrom(raw.openingBalances);
      try { validateOpeningBalances(opening, accounts); } catch (error) { inputError(error); }
      await adminDb.runTransaction(async (tx) => {
        const [current, meta, unitMeta] = await Promise.all([
          tx.get(year), tx.get(CATALOG_META_REF), tx.get(unitAccountCatalogMetaRef(unitId)),
        ]);
        if (Number(meta.data()?.revision || 0) !== Number(catalogMeta.data()?.revision || 0)) throw new HttpError(409, 'Katalog akun berubah. Muat ulang sebelum menyimpan saldo awal.');
        if (Number(unitMeta.data()?.revision || 0) !== Number(unitCatalogMeta.data()?.revision || 0)) throw new HttpError(409, 'Daftar akun SatKer berubah. Muat ulang sebelum menyimpan saldo awal.');
        const data = current.data();
        if (Number(data?.revision || 0) !== raw.expectedRevision) throw new HttpError(409, 'Tahun buku berubah. Muat ulang sebelum menyimpan.');
        const after = { satkerId: unitId, academicYear, startDate: `${academicYear.slice(0, 4)}-09-01`, endDate: `${academicYear.slice(5)}-08-31`, openingBalances: opening, revision: Number(data?.revision || 0) + 1, entryCount: Number(data?.entryCount || 0), updatedAt: admin.firestore.FieldValue.serverTimestamp() };
        // Replace the entire map so clearing an account removes its previous opening balance.
        if (current.exists) tx.update(year, after);
        else tx.create(year, after);
        const openingCodes = Object.entries(opening).filter(([, balance]) => balance.debit || balance.credit).map(([code]) => code);
        if (openingCodes.length) tx.set(CATALOG_META_REF, { usedCodes: admin.firestore.FieldValue.arrayUnion(...openingCodes) }, { merge: true });
        audit(tx, year, actor, 'OPENING_BALANCE_UPDATED', { before: data?.openingBalances || {}, after: opening });
      });
      return Response.json({ ok: true }, { headers: noStore });
    }
    if (action === 'IMPORT_BOOK') {
      // A whole book from the workbook lands in one transaction, or none of it does.
      assertUnitEdit(actor, unit);
      return Response.json(await importUnitBook({ actor, unitId, academicYear, raw }), { headers: noStore });
    }
    if (action === 'POST_ENTRY' || action === 'REVERSE_ENTRY') {
      assertUnitEdit(actor, unit);
      const [accounts, catalogMeta, unitCatalogMeta] = await Promise.all([loadAccounts(unitId), CATALOG_META_REF.get(), unitAccountCatalogMetaRef(unitId).get()]);
      const monthIndex = validateMonth(raw.monthIndex);
      const date = string(raw.date, 'Tanggal', 10);
      try { validateEntryDate(date, academicYear, monthIndex); } catch (error) { inputError(error); }
      const entryId = action === 'REVERSE_ENTRY' ? `reverse_${string(raw.sourceEntryId, 'Jurnal asal', 80)}` : string(raw.entryId, 'ID voucher', 100);
      if (!/^[a-zA-Z0-9_-]{8,100}$/.test(entryId)) throw new HttpError(400, 'ID voucher tidak valid.');
      // These prefixes name the journals the server makes itself (reversals, monthly depreciation).
      if (action === 'POST_ENTRY' && /^(reverse_|depreciation-)/.test(entryId)) throw new HttpError(400, 'ID voucher tidak valid.');
      const entryRef = year.collection('entries').doc(entryId);
      let voucher: ReturnType<typeof buildVoucher>;
      let reversesEntryId: string | undefined;
      if (action === 'REVERSE_ENTRY') {
        const original = await year.collection('entries').doc(String(raw.sourceEntryId)).get();
        if (!original.exists) throw new HttpError(404, 'Jurnal asal tidak ditemukan.');
        const old = original.data() as JournalEntry;
        if (old.kind === 'REVERSAL') throw new HttpError(409, 'Jurnal pembalik tidak dapat dibalik lagi.');
        if (date < old.date) throw new HttpError(400, 'Tanggal pembalikan tidak boleh mendahului jurnal asal.');
        const reason = string(raw.description, 'Alasan pembalikan', 500);
        // The reversal undoes the original's cash flows exactly, whatever the catalog says today.
        voucher = { kind: 'REVERSAL', date, description: `Pembalikan ${original.id}: ${reason}`, totalAmount: old.totalAmount,
          lines: old.lines.map((line) => ({ ...line, debit: line.credit, credit: line.debit })), cashFlowSection: old.cashFlowSection,
          cashFlows: negateFlows(entryCashFlows(old, new Map(accounts.map((account) => [financialAccountId(account), account])))) };
        reversesEntryId = original.id;
      } else {
        try { voucher = buildVoucher(raw, accounts); } catch (error) { inputError(error); }
      }
      const receiptDataUrls = action === 'POST_ENTRY' ? receiptInputs(raw) : [];
      const requestFingerprint = createHash('sha256').update(JSON.stringify({ voucher, reversesEntryId: reversesEntryId || null, receiptDataUrls: receiptDataUrls.length ? receiptDataUrls : null })).digest('hex');
      const existing = await entryRef.get();
      if (existing.exists) {
        if (existing.data()?.createdBy === actor.uid && existing.data()?.requestFingerprint === requestFingerprint) {
          return Response.json({ ok: true, entryId, duplicate: true }, { headers: noStore });
        }
        throw new HttpError(409, 'ID voucher sudah dipakai untuk transaksi lain.');
      }
      const receiptPaths = await storeReceipts(receiptDataUrls, unitId, academicYear, entryId, MAX_ENTRY_RECEIPT_BYTES);
      const entry: JournalEntry = { ...voucher, id: entryId, satkerId: unitId, academicYear, monthIndex, isBalanced: true,
        createdBy: actor.uid, requestFingerprint, ...(receiptPaths.length ? { receiptPaths } : {}), ...(reversesEntryId ? { reversesEntryId } : {}) };
      try {
        await adminDb.runTransaction(async (tx) => {
          const [entryDoc, meta, unitMeta] = await Promise.all([
            tx.get(entryRef), tx.get(CATALOG_META_REF), tx.get(unitAccountCatalogMetaRef(unitId)),
          ]);
          if (Number(meta.data()?.revision || 0) !== Number(catalogMeta.data()?.revision || 0)) throw new HttpError(409, 'Katalog akun berubah. Muat ulang dan posting kembali.');
          if (Number(unitMeta.data()?.revision || 0) !== Number(unitCatalogMeta.data()?.revision || 0)) throw new HttpError(409, 'Daftar akun SatKer berubah. Muat ulang dan posting kembali.');
          if (entryDoc.exists) throw new HttpError(409, 'Voucher ini sudah diposting.');
          tx.create(entryRef, { ...entry, createdAt: admin.firestore.FieldValue.serverTimestamp() });
          tx.set(year, { satkerId: unitId, academicYear, startDate: `${academicYear.slice(0, 4)}-09-01`, endDate: `${academicYear.slice(5)}-08-31`, revision: admin.firestore.FieldValue.increment(1), entryCount: admin.firestore.FieldValue.increment(1), updatedAt: admin.firestore.FieldValue.serverTimestamp() }, { merge: true });
          tx.set(CATALOG_META_REF, { usedCodes: admin.firestore.FieldValue.arrayUnion(...entry.lines.map((line) => line.accountCode)) }, { merge: true });
          audit(tx, year, actor, action === 'REVERSE_ENTRY' ? 'ENTRY_REVERSED' : 'ENTRY_POSTED', { entryId, date, lines: entry.lines, description: entry.description, reversesEntryId: reversesEntryId || null });
        });
      } catch (error) {
        await deleteReceipts(receiptPaths);
        throw error;
      }
      return Response.json({ ok: true, entryId }, { headers: noStore });
    }
    if (action === 'UPDATE_ENTRY' || action === 'DELETE_ENTRY') {
      // Allowed only while the journal's month and every later month are still open (see entryEditing.ts);
      // a sealed month is corrected by a reversing journal instead. Every change is kept in the audit trail
      // with the journal as it was, and receipt photos are never deleted from Storage.
      assertUnitEdit(actor, unit);
      const deleting = action === 'DELETE_ENTRY';
      const entryId = string(raw.entryId, 'ID jurnal', 100);
      if (!/^[a-zA-Z0-9_-]{8,100}$/.test(entryId)) throw new HttpError(400, 'ID jurnal tidak valid.');
      const expectedRevision = raw.expectedRevision;
      if (typeof expectedRevision !== 'number' || !Number.isInteger(expectedRevision) || expectedRevision < 0) {
        throw new HttpError(400, 'Versi jurnal tidak valid. Muat ulang sebelum menyimpan.');
      }
      const reason = deleting ? string(raw.reason, 'Alasan penghapusan', 500) : '';
      const removedReceiptIndexes = deleting || raw.removedReceiptIndexes === undefined ? [] : raw.removedReceiptIndexes;
      if (!Array.isArray(removedReceiptIndexes) || removedReceiptIndexes.length > MAX_ENTRY_RECEIPTS ||
          removedReceiptIndexes.some((index) => !Number.isInteger(index) || index < 0) ||
          new Set(removedReceiptIndexes).size !== removedReceiptIndexes.length) {
        throw new HttpError(400, 'Daftar bukti yang dihapus tidak valid.');
      }
      const removedReceipts = new Set<number>(removedReceiptIndexes);
      const [accounts, catalogMeta, unitCatalogMeta] = await Promise.all([loadAccounts(unitId), CATALOG_META_REF.get(), unitAccountCatalogMetaRef(unitId).get()]);
      let monthIndex = 0;
      let voucher: ReturnType<typeof buildVoucher> | undefined;
      if (!deleting) {
        monthIndex = validateMonth(raw.monthIndex);
        const date = string(raw.date, 'Tanggal', 10);
        try { validateEntryDate(date, academicYear, monthIndex); } catch (error) { inputError(error); }
        // An edited journal is saved in the advanced form whatever form it was first posted in.
        try { voucher = buildVoucher({ ...raw, kind: 'ADVANCED', date }, accounts); } catch (error) { inputError(error); }
      }
      // New receipts join the retained ones. Removed files stay in Storage for the audit trail.
      const newReceiptPaths = deleting ? [] : await storeReceipts(receiptInputs(raw), unitId, academicYear, entryId, MAX_ENTRY_RECEIPT_BYTES);
      const entryRef = year.collection('entries').doc(entryId);
      try {
        await adminDb.runTransaction(async (tx) => {
          const [yearDoc, entryDoc, reversal, meta, unitMeta] = await Promise.all([
            tx.get(year), tx.get(entryRef), tx.get(year.collection('entries').where('reversesEntryId', '==', entryId).limit(1)),
            tx.get(CATALOG_META_REF), tx.get(unitAccountCatalogMetaRef(unitId)),
          ]);
          if (!entryDoc.exists) throw new HttpError(404, 'Jurnal tidak ditemukan. Muat ulang daftar jurnal.');
          const current = entryDoc.data() as JournalEntry & { revision?: number };
          if (Number(current.revision || 0) !== expectedRevision) throw new HttpError(409, 'Jurnal berubah. Muat ulang sebelum menyimpan.');
          if (!deleting) {
            if (Number(meta.data()?.revision || 0) !== Number(catalogMeta.data()?.revision || 0)) throw new HttpError(409, 'Katalog akun berubah. Muat ulang dan simpan kembali.');
            if (Number(unitMeta.data()?.revision || 0) !== Number(unitCatalogMeta.data()?.revision || 0)) throw new HttpError(409, 'Daftar akun SatKer berubah. Muat ulang dan simpan kembali.');
          }
          const blocker = entryChangeBlocker({
            change: deleting ? 'delete' : 'edit', entry: current, reversed: !reversal.empty, academicYear,
            ...(deleting ? {} : { newMonthIndex: monthIndex }),
          });
          if (blocker) throw new HttpError(409, blocker);
          const savedReceiptPaths = entryReceiptPaths(current);
          if ([...removedReceipts].some((index) => index >= savedReceiptPaths.length)) {
            throw new HttpError(400, 'Bukti yang akan dihapus tidak ditemukan. Muat ulang jurnal.');
          }
          const receiptPaths = [...savedReceiptPaths.filter((_, index) => !removedReceipts.has(index)), ...newReceiptPaths];
          if (receiptPaths.length > MAX_ENTRY_RECEIPTS) throw new HttpError(409, `Satu jurnal maksimal memiliki ${MAX_ENTRY_RECEIPTS} bukti.`);
          const now = admin.firestore.FieldValue.serverTimestamp();
          if (deleting) {
            tx.delete(entryRef);
            tx.set(year, { revision: admin.firestore.FieldValue.increment(1), entryCount: Math.max(0, Number(yearDoc.data()?.entryCount || 0) - 1), updatedAt: now }, { merge: true });
            audit(tx, year, actor, 'ENTRY_DELETED', { entryId, reason, entry: entrySnapshot(current) });
            return;
          }
          const next = voucher!;
          tx.update(entryRef, {
            kind: next.kind, date: next.date, monthIndex, description: next.description, lines: next.lines, totalAmount: next.totalAmount,
            cashFlowSection: next.cashFlowSection, cashFlows: next.cashFlows, isBalanced: true, receiptPaths, receiptPath: admin.firestore.FieldValue.delete(),
            revision: Number(current.revision || 0) + 1, updatedBy: actor.uid, updatedAt: now,
          });
          tx.set(year, { revision: admin.firestore.FieldValue.increment(1), updatedAt: now }, { merge: true });
          tx.set(CATALOG_META_REF, { usedCodes: admin.firestore.FieldValue.arrayUnion(...next.lines.map((line) => line.accountCode)) }, { merge: true });
          audit(tx, year, actor, 'ENTRY_UPDATED', {
            entryId, before: entrySnapshot(current),
            after: entrySnapshot({ ...next, monthIndex, receiptPaths }),
          });
        });
      } catch (error) {
        await deleteReceipts(newReceiptPaths);
        throw error;
      }
      return Response.json({ ok: true, entryId }, { headers: noStore });
    }
    if (action === 'POST_DEPRECIATION') {
      // Writes (or rewrites, or removes) the month's one depreciation journal so it matches the fixed-asset register.
      assertUnitEdit(actor, unit);
      const monthIndex = validateMonth(raw.monthIndex);
      const [accounts, catalogMeta, unitCatalogMeta] = await Promise.all([loadAccounts(unitId), CATALOG_META_REF.get(), unitAccountCatalogMetaRef(unitId).get()]);
      const entryId = depreciationEntryId(monthIndex);
      const entryRef = year.collection('entries').doc(entryId);
      const assetKey = (assets: { assetId: string; name: string; amount: number }[] | undefined) => (assets || []).map((item) => `${item.assetId}|${item.name}|${item.amount}`).join(';');
      const outcome = await adminDb.runTransaction(async (tx) => {
        const [yearDoc, entryDoc, reversal, meta, unitMeta, assetDocs] = await Promise.all([
          tx.get(year), tx.get(entryRef), tx.get(year.collection('entries').where('reversesEntryId', '==', entryId).limit(1)),
          tx.get(CATALOG_META_REF), tx.get(unitAccountCatalogMetaRef(unitId)), tx.get(fixedAssetCollection(unitId)),
        ]);
        if (Number(meta.data()?.revision || 0) !== Number(catalogMeta.data()?.revision || 0)) throw new HttpError(409, 'Katalog akun berubah. Muat ulang dan posting kembali.');
        if (Number(unitMeta.data()?.revision || 0) !== Number(unitCatalogMeta.data()?.revision || 0)) throw new HttpError(409, 'Daftar akun SatKer berubah. Muat ulang dan posting kembali.');
        const current = entryDoc.exists ? entryDoc.data() as JournalEntry & { revision?: number } : undefined;
        if (current && current.kind !== 'DEPRECIATION') throw new HttpError(409, 'Nomor jurnal penyusutan bulan ini sudah dipakai jurnal lain.');
        if (current && !reversal.empty) throw new HttpError(409, 'Jurnal penyusutan bulan ini sudah dibalik. Hapus jurnal pembaliknya lebih dahulu.');
        let journal: ReturnType<typeof buildDepreciationJournal>;
        try {
          journal = buildDepreciationJournal(assetDocs.docs.map((doc) => fixedAssetFrom(doc.id, doc.data())), accounts, academicYear, monthIndex);
        } catch (error) { inputError(error); }
        const now = admin.firestore.FieldValue.serverTimestamp();
        if (!journal) {
          if (!current) throw new HttpError(400, 'Tidak ada aset tetap yang disusutkan bulan ini.');
          tx.delete(entryRef);
          tx.set(year, { revision: admin.firestore.FieldValue.increment(1), entryCount: Math.max(0, Number(yearDoc.data()?.entryCount || 0) - 1), updatedAt: now }, { merge: true });
          audit(tx, year, actor, 'DEPRECIATION_REMOVED', { monthIndex, entry: entrySnapshot(current) });
          return 'removed';
        }
        if (current && sameJournalLines(current.lines, journal.lines) && assetKey(current.depreciation?.assets) === assetKey(journal.assets)) return 'unchanged';
        const fields = {
          kind: 'DEPRECIATION', date: lastDateOfMonth(academicYear, monthIndex), monthIndex,
          description: `Penyusutan aset tetap ${monthName(monthIndex)} ${calendarYearOf(academicYear, monthIndex)}`,
          lines: journal.lines, totalAmount: journal.total, isBalanced: true, cashFlowSection: null, cashFlows: emptyCashFlows(),
          depreciation: { assets: journal.assets },
        };
        if (current) tx.update(entryRef, { ...fields, revision: Number(current.revision || 0) + 1, updatedBy: actor.uid, updatedAt: now });
        else tx.create(entryRef, { ...fields, id: entryId, satkerId: unitId, academicYear, createdBy: actor.uid, createdAt: now });
        tx.set(year, { satkerId: unitId, academicYear, startDate: `${academicYear.slice(0, 4)}-09-01`, endDate: `${academicYear.slice(5)}-08-31`,
          revision: admin.firestore.FieldValue.increment(1), ...(current ? {} : { entryCount: admin.firestore.FieldValue.increment(1) }), updatedAt: now }, { merge: true });
        tx.set(CATALOG_META_REF, { usedCodes: admin.firestore.FieldValue.arrayUnion(...journal.lines.map((line) => line.accountCode)) }, { merge: true });
        audit(tx, year, actor, 'DEPRECIATION_POSTED', { monthIndex, total: journal.total, assets: journal.assets, lines: journal.lines, before: current ? entrySnapshot(current) : null });
        return current ? 'updated' : 'created';
      });
      return Response.json({ ok: true, outcome }, { headers: noStore });
    }
    if (action === 'SAVE_BANK_RECONCILIATION') {
      assertUnitEdit(actor, unit);
      const monthIndex = validateMonth(raw.monthIndex);
      const accounts = await loadAccounts(unitId);
      const accountKey = string(raw.accountId, 'Akun kas/bank', 120);
      const account = accounts.find((item) => financialAccountId(item) === accountKey && item.postable && item.cashEquivalent);
      if (!account) throw new HttpError(400, 'Akun kas/bank tidak ditemukan.');
      let input: ReturnType<typeof validateReconciliationInput>;
      try { input = validateReconciliationInput(raw); } catch (error) { inputError(error); }
      const docId = reconciliationDocId(monthIndex, accountKey);
      if (!/^[a-zA-Z0-9_-]{4,150}$/.test(docId)) throw new HttpError(400, 'Akun kas/bank tidak valid.');
      const statementPath = raw.statementDataUrl ? (await storeReceipts([raw.statementDataUrl], unitId, academicYear, `rekonsiliasi-${docId}`))[0] : undefined;
      const ref = year.collection('bankReconciliations').doc(docId);
      try {
        await adminDb.runTransaction(async (tx) => {
          const before = await tx.get(ref);
          const revision = Number(before.data()?.revision || 0);
          if (raw.expectedRevision !== revision) throw new HttpError(409, 'Rekonsiliasi berubah. Muat ulang sebelum menyimpan.');
          const now = admin.firestore.FieldValue.serverTimestamp();
          tx.set(ref, {
            monthIndex, accountId: accountKey, accountCode: account.code, accountName: account.name, statementBalance: input.statementBalance, items: input.items,
            note: input.note ?? null, statementPath: statementPath ?? before.data()?.statementPath ?? null, revision: revision + 1, updatedBy: actor.uid, updatedAt: now,
          });
          // Keep balance editors aware that the book changed.
          tx.set(year, { satkerId: unitId, academicYear, revision: admin.firestore.FieldValue.increment(1), updatedAt: now }, { merge: true });
          audit(tx, year, actor, 'BANK_RECONCILIATION_SAVED', {
            monthIndex, accountId: accountKey, accountCode: account.code, statementBalance: input.statementBalance, items: input.items,
            before: before.exists ? { statementBalance: before.data()!.statementBalance, items: before.data()!.items } : null,
          });
        });
      } catch (error) {
        if (statementPath) await adminStorage.bucket().file(statementPath).delete({ ignoreNotFound: true }).catch((cleanupError) => console.error('Statement cleanup failed', cleanupError));
        throw error;
      }
      return Response.json({ ok: true }, { headers: noStore });
    }
    throw new HttpError(400, 'Tindakan tidak dikenal.');
  } catch (error) { return errorResponse(error); }
}
