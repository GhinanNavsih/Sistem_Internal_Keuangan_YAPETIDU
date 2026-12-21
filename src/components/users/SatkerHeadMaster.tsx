"use client";

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowRightLeft,
  Building2,
  Eye,
  EyeOff,
  Landmark,
  LayoutList,
  Loader2,
  Pencil,
  Plus,
  ShieldCheck,
  UserMinus,
  UserPlus,
  Users,
} from 'lucide-react';
import { authenticatedJson } from '@/lib/payroll/client';
import {
  effectiveSatkerHeadRole,
  satkerHeadPageSummary,
  satkerHeadPagesFor,
  type SatkerHeadRole,
} from '@/lib/satkerHeadPages';
import { ACCOUNT_CATEGORIES, type AccountCategoryDigit } from '@/lib/satker-finance/core';
import { resolveLedgerReceiptCategories, type RegistrationStep } from '@/lib/satkerMaster';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { FloatingSnackbar } from '@/components/ui/floating-snackbar';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { OptionSelect } from '@/components/ui/option-select';
import { SearchSelect, type SearchSelectOption } from '@/components/ui/search-select';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import SatkerInitialsField from '@/components/SatkerInitialsField';
import SatpamTeamEditor, { type SatpamTeamData } from '@/components/users/SatpamTeamEditor';
import { CountSkeleton, MasterRowsSkeleton, SatpamTeamsSkeleton } from '@/components/users/UserListSkeleton';

/**
 * Master Kepala SatKer (Super Admin, /dashboard/users?view=master): which
 * Kepala SatKer Loyalis accounts belong to which SatKer, and which pages each
 * Kepala SatKer account may open. See docs/features/satker-head-master.md.
 *
 * Styled like the rest of Manajemen Akses Pengguna (the Daftar Akun card and
 * the Edit Otoritas dialog), so the two views read as one page.
 */

export interface MasterHead {
  uid: string;
  email: string;
  displayName: string;
  role: SatkerHeadRole | 'loyalis';
  linkedEmployeeId?: string | null;
  permittedCategories: string[];
  allowedPages?: string[];
  satkerId: string | null;
  satkerName: string;
  satkerInitials: string;
  disabled: boolean;
}

export interface UnlinkedLoyalisEmployee {
  id: string;
  name: string;
  department: string;
  email: string;
}

export interface MasterSatker {
  id: string;
  name: string;
  initials: string;
  memberUids: string[];
  financeUnitId: string | null;
  financeUnitName: string | null;
  ledgerReceiptCategoryDigits?: AccountCategoryDigit[];
  revision: number;
}

interface MasterData {
  heads: MasterHead[];
  unlinkedLoyalisEmployees?: UnlinkedLoyalisEmployee[];
  satkers: MasterSatker[];
  registrations: RegistrationStep[];
}

type Tab = 'loyalis' | 'pekarya' | 'satpam';

// The class vocabulary of the users page, in one place.
const SECTION_CARD = 'p-4 rounded-md bg-slate-50 border border-slate-100 space-y-4 shadow-xs';
const SECTION_LABEL = 'text-[10px] font-black text-slate-400 uppercase tracking-widest flex items-center gap-1.5';
const FIELD_LABEL = 'text-xs font-semibold text-slate-600 block mb-1.5';
const OUTLINE_BUTTON = 'rounded-sm border-slate-200 bg-white text-slate-600 font-bold hover:bg-slate-50 shadow-sm';
const PRIMARY_BUTTON = 'rounded-sm bg-indigo-600 hover:bg-indigo-700 text-white font-bold px-6 shadow-sm shadow-indigo-200 flex items-center gap-2';
const DIALOG_CONTENT = 'rounded-md border-none shadow-2xl bg-white p-5 sm:p-7';
const DIALOG_FOOTER = 'rounded-b-md pt-3 border-t border-slate-100 shrink-0 flex items-center justify-end gap-3';
const PAGE_BADGE = 'bg-indigo-50 text-indigo-700 hover:bg-indigo-100 font-bold px-2 py-0.5 rounded-sm border-none text-[10px]';

function headName(head: Pick<MasterHead, 'displayName' | 'email' | 'uid'>) {
  return head.displayName || head.email || head.uid;
}

/** Every valid page key ticked for this account: its list, or all of the role's pages. */
function tickedPages(head: MasterHead): string[] {
  const effectiveRole = effectiveSatkerHeadRole(head) ?? 'satker_head_loyalis';
  const validKeys = satkerHeadPagesFor(effectiveRole).map((page) => page.key);
  if (!head.allowedPages) return validKeys;
  const allowedSet = new Set(head.allowedPages);
  return validKeys.filter((key) => allowedSet.has(key));
}

function errorText(error: unknown) {
  return error instanceof Error ? error.message : 'Terjadi kesalahan.';
}

function ErrorBox({ children }: { children: React.ReactNode }) {
  return (
    <div role="alert" className="p-3 rounded-md bg-rose-50 border border-rose-100 text-xs font-semibold text-rose-600 flex items-start gap-2">
      <AlertCircle className="w-4 h-4 shrink-0 mt-px" />
      <span className="leading-relaxed">{children}</span>
    </div>
  );
}

function Avatar({ text, tone = 'indigo' }: { text: string; tone?: 'indigo' | 'violet' }) {
  return (
    <div className={`w-8 h-8 rounded-full flex items-center justify-center font-bold text-sm shadow-sm shrink-0 ${
      tone === 'violet' ? 'bg-violet-100 text-violet-700' : 'bg-indigo-100 text-indigo-700'
    }`}>
      {text.substring(0, 2).toUpperCase()}
    </div>
  );
}

// ── Page checklist ─────────────────────────────────────────────────────────

function PageChecklist({
  role,
  value,
  onChange,
  idPrefix,
}: {
  role: SatkerHeadRole;
  value: string[];
  onChange: (next: string[]) => void;
  idPrefix: string;
}) {
  const pages = satkerHeadPagesFor(role);
  const ticked = new Set(value);
  return (
    <div className="grid grid-cols-1 gap-x-4 gap-y-2.5 sm:grid-cols-2">
      {pages.map((page) => {
        const id = `${idPrefix}-${page.key}`;
        return (
          <div key={page.key} className="flex items-start space-x-2.5">
            <Checkbox
              id={id}
              checked={ticked.has(page.key)}
              onCheckedChange={(checked) => {
                const next = new Set(ticked);
                if (checked) next.add(page.key); else next.delete(page.key);
                onChange(pages.map((item) => item.key).filter((key) => next.has(key)));
              }}
              className="rounded border-slate-300 data-[state=checked]:bg-indigo-600 mt-px"
            />
            <Label htmlFor={id} className="text-xs font-bold text-slate-700 cursor-pointer select-none block leading-snug">
              {page.label}
              {page.requiresAnyCategory && (
                <span className="block text-[10px] font-semibold text-slate-400 mt-0.5">
                  Perlu kategori {page.requiresAnyCategory.join(' / ')}
                </span>
              )}
            </Label>
          </div>
        );
      })}
    </div>
  );
}

// ── Page dialog (one account) ──────────────────────────────────────────────

function PagesDialog(props: {
  head: MasterHead | null;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  // A fresh form for each account opened.
  return props.head ? <PagesDialogBody key={props.head.uid} {...props} head={props.head} /> : null;
}

function PagesDialogBody({
  head,
  onClose,
  onSaved,
}: {
  head: MasterHead;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [pages, setPages] = useState<string[]>(() => tickedPages(head));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      await authenticatedJson('/api/admin/satker-master', {
        method: 'POST',
        body: JSON.stringify({ action: 'SET_PAGES', uid: head.uid, allowedPages: pages }),
      });
      onSaved(`Halaman ${headName(head)} berhasil disimpan.`);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !saving && onClose()}>
      <DialogContent className={`sm:max-w-lg max-w-full ${DIALOG_CONTENT}`}>
        <DialogHeader className="pb-3 border-b border-slate-100 shrink-0">
          <DialogTitle className="text-xl font-extrabold flex items-center gap-2.5 text-slate-800">
            <ShieldCheck className="w-6 h-6 text-indigo-500 shrink-0" />
            <span>Atur Halaman</span>
          </DialogTitle>
          <DialogDescription className="text-xs text-slate-400">
            Halaman yang dapat dibuka <strong className="text-slate-700 font-semibold">{headName(head)}</strong>.
            Halaman lain disembunyikan dari menu dan ditolak bila dibuka.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4 py-1">
          <div className={SECTION_CARD}>
            <span className={SECTION_LABEL}>
              <LayoutList className="w-3.5 h-3.5 text-indigo-500" />
              Hak Akses Halaman
            </span>
            <PageChecklist
              role={effectiveSatkerHeadRole(head) ?? 'satker_head_loyalis'}
              value={pages}
              onChange={setPages}
              idPrefix={`pages-${head.uid}`}
            />
          </div>
          {error && <ErrorBox>{error}</ErrorBox>}
        </div>
        <DialogFooter className={DIALOG_FOOTER}>
          <Button type="button" variant="outline" className={`${OUTLINE_BUTTON} px-5`} onClick={onClose} disabled={saving}>
            Batal
          </Button>
          <Button type="button" className={PRIMARY_BUTTON} onClick={save} disabled={saving || pages.length === 0}>
            {saving && <Loader2 className="w-4 h-4 animate-spin text-white" />}
            {pages.length === 0 ? 'Pilih minimal satu halaman' : 'Simpan Perubahan'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ── SatKer dialog (create, rename, members' pages, move/add accounts) ───────

interface SatkerDialogProps {
  /** The SatKer being managed, or null while creating one. */
  satker: MasterSatker | null;
  creating: boolean;
  data: MasterData;
  onClose: () => void;
  onSaved: (message: string) => void;
  /** An account moved in or out; the data reloads and the dialog stays open. */
  onMoved: (message: string) => void;
}

function SatkerDialog(props: SatkerDialogProps) {
  if (!props.creating && !props.satker) return null;
  // A fresh form per SatKer; a reload after a move keeps the same form and its unsaved edits.
  return <SatkerDialogBody key={props.satker?.id ?? 'new'} {...props} />;
}

function SatkerDialogBody({
  satker,
  data,
  onClose,
  onSaved,
  onMoved,
}: SatkerDialogProps) {
  const [name, setName] = useState(() => satker?.name ?? '');
  const [initials, setInitials] = useState(() => satker?.initials ?? '');
  const [receiptCategories, setReceiptCategories] = useState<AccountCategoryDigit[]>(() => resolveLedgerReceiptCategories(satker));
  // Only pages changed here; the rest show each member's saved pages.
  const [pages, setPages] = useState<Record<string, string[]>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [move, setMove] = useState<{ head: MasterHead; toSatkerId: string; adding: boolean } | null>(null);
  const [moving, setMoving] = useState(false);
  const [removeTarget, setRemoveTarget] = useState<MasterHead | null>(null);
  const [removing, setRemoving] = useState(false);
  const [createEmployeeTarget, setCreateEmployeeTarget] = useState<UnlinkedLoyalisEmployee | null>(null);
  const [newEmail, setNewEmail] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [creatingAccount, setCreatingAccount] = useState(false);
  const [createAccountError, setCreateAccountError] = useState<string | null>(null);
  const [pickerKey, setPickerKey] = useState(0);

  const headsByUid = useMemo(() => new Map(data.heads.map((head) => [head.uid, head])), [data.heads]);
  const employeesById = useMemo(
    () => new Map((data.unlinkedLoyalisEmployees ?? []).map((emp) => [emp.id, emp])),
    [data.unlinkedLoyalisEmployees],
  );
  const members = useMemo(
    () => (satker?.memberUids ?? []).flatMap((uid) => {
      const head = headsByUid.get(uid);
      return head ? [head] : [];
    }),
    [satker, headsByUid],
  );

  const pagesOf = (head: MasterHead) => pages[head.uid] ?? tickedPages(head);

  const satkerNameById = useMemo(() => new Map(data.satkers.map((item) => [item.id, item.name])), [data.satkers]);
  const otherSatkers = data.satkers.filter((item) => item.id !== satker?.id);
  const addableOptions = useMemo<SearchSelectOption[]>(() => {
    if (!satker) return [];
    const loyalisUsers = data.heads
      .filter((head) => head.role === 'loyalis' && !head.disabled && head.satkerId !== satker.id)
      .sort((a, b) => Number(Boolean(a.satkerId)) - Number(Boolean(b.satkerId)) || headName(a).localeCompare(headName(b), 'id'))
      .map((head) => ({
        value: `uid:${head.uid}`,
        label: `${headName(head)} — Karyawan Loyalis${
          head.satkerId
            ? ` (${satkerNameById.get(head.satkerId) ?? head.satkerId})`
            : head.email
              ? ` (${head.email})`
              : ''
        }`,
        keywords: [head.email, head.satkerName, 'loyalis', ...(head.permittedCategories ?? [])].filter(Boolean),
      }));
    const satkerHeads = data.heads
      .filter((head) => head.role === 'satker_head_loyalis' && !head.disabled && head.satkerId !== satker.id)
      .sort((a, b) => headName(a).localeCompare(headName(b), 'id'))
      .map((head) => ({
        value: `uid:${head.uid}`,
        label: `${headName(head)} — ${head.satkerId ? satkerNameById.get(head.satkerId) ?? head.satkerId : 'Kepala SatKer (belum terdaftar)'}`,
        keywords: [head.email, head.satkerName, 'kepala satker'].filter(Boolean),
      }));
    const unlinkedEmployees = (data.unlinkedLoyalisEmployees ?? []).map((emp) => ({
      value: `emp:${emp.id}`,
      label: `${emp.name}${emp.department ? ` — ${emp.department}` : ''} (Belum punya akun)`,
      keywords: [emp.department, emp.email, 'belum punya akun', 'buat akun', 'loyalis'].filter(Boolean),
    }));
    return [...loyalisUsers, ...satkerHeads, ...unlinkedEmployees];
  }, [satker, data.heads, data.unlinkedLoyalisEmployees, satkerNameById]);
  const initialsTakenBy = (() => {
    const wanted = initials.trim().toUpperCase();
    if (!wanted) return undefined;
    return data.satkers.find((item) => item.id !== satker?.id && item.initials.toUpperCase() === wanted)?.name;
  })();

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const result = await authenticatedJson<{ id: string }>('/api/admin/satker-master', {
        method: 'POST',
        body: JSON.stringify({
          action: 'SAVE_SATKER',
          ...(satker ? { id: satker.id, expectedRevision: satker.revision } : {}),
          name,
          initials,
          ledgerReceiptCategoryDigits: receiptCategories,
          pages: Object.fromEntries(members.map((head) => [head.uid, pagesOf(head)])),
        }),
      });
      onSaved(satker ? `SatKer ${name.trim()} berhasil disimpan.` : `SatKer ${name.trim()} dibuat (${result.id}). Tambahkan akun lewat Kelola.`);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSaving(false);
    }
  };

  const confirmMove = async () => {
    if (!move) return;
    setMoving(true);
    try {
      await authenticatedJson('/api/admin/satker-master', {
        method: 'POST',
        body: JSON.stringify({ action: 'MOVE_ACCOUNT', uid: move.head.uid, satkerId: move.toSatkerId }),
      });
      setMove(null);
      onMoved(`${headName(move.head)} kini anggota SatKer ${satkerNameById.get(move.toSatkerId) ?? move.toSatkerId}.`);
    } catch (err) {
      setMove(null);
      setError(errorText(err));
    } finally {
      setMoving(false);
    }
  };

  const confirmRemove = async () => {
    if (!removeTarget || !satker) return;
    setRemoving(true);
    try {
      await authenticatedJson('/api/admin/satker-master', {
        method: 'POST',
        body: JSON.stringify({ action: 'REMOVE_ACCOUNT', uid: removeTarget.uid }),
      });
      const removedName = headName(removeTarget);
      setRemoveTarget(null);
      onMoved(`${removedName} dikeluarkan dari SatKer ${satker.name}; akun Portal Karyawan miliknya tetap aktif.`);
    } catch (err) {
      setRemoveTarget(null);
      setError(errorText(err));
    } finally {
      setRemoving(false);
    }
  };

  const confirmCreateAndAdd = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!createEmployeeTarget || !satker) return;
    const trimmedEmail = newEmail.trim().toLowerCase();
    if (!trimmedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      setCreateAccountError('Masukkan alamat email yang valid.');
      return;
    }
    if (newPassword.length < 6) {
      setCreateAccountError('Kata sandi minimal enam karakter.');
      return;
    }
    setCreatingAccount(true);
    setCreateAccountError(null);
    try {
      await authenticatedJson<{ uid: string }>('/api/admin/satker-master', {
        method: 'POST',
        body: JSON.stringify({
          action: 'CREATE_AND_ADD_LOYALIS',
          satkerId: satker.id,
          employeeId: createEmployeeTarget.id,
          email: trimmedEmail,
          password: newPassword,
        }),
      });
      const employeeName = createEmployeeTarget.name;
      setCreateEmployeeTarget(null);
      setNewEmail('');
      setNewPassword('');
      setShowPassword(false);
      onMoved(`Akun Karyawan Loyalis untuk ${employeeName} dibuat dan ditambahkan ke SatKer ${satker.name}.`);
    } catch (err) {
      setCreateAccountError(errorText(err));
    } finally {
      setCreatingAccount(false);
    }
  };

  const busy = saving || moving || removing || creatingAccount;
  const pagesMissing = members.find((head) => pagesOf(head).length === 0);

  return (
    <>
      <Dialog open onOpenChange={(next) => !next && !busy && onClose()}>
        <DialogContent className={`w-[96vw] max-w-[96vw] sm:max-w-3xl max-h-[92vh] flex flex-col overflow-hidden ${DIALOG_CONTENT}`}>
          <DialogHeader className="pb-3 border-b border-slate-100 shrink-0">
            <DialogTitle className="text-xl font-extrabold flex items-center gap-2.5 text-slate-800">
              <Building2 className="w-6 h-6 text-indigo-500 shrink-0" />
              <span>{satker ? 'Kelola SatKer' : 'Tambah SatKer'}</span>
            </DialogTitle>
            <DialogDescription className="text-xs text-slate-400">
              Akun dalam satu SatKer berbagi data SatKer itu; tiap akun hanya membuka halaman yang dicentang.
            </DialogDescription>
          </DialogHeader>

          <div className="flex-1 min-h-0 overflow-y-auto space-y-5 py-1 pr-1">
            {/* Data SatKer */}
            <div className={SECTION_CARD}>
              <span className={SECTION_LABEL}>
                <Building2 className="w-3.5 h-3.5 text-indigo-500" />
                Data SatKer
              </span>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-[2fr_1fr]">
                <div>
                  <Label htmlFor="satker-name" className={FIELD_LABEL}>Nama SatKer</Label>
                  <Input
                    id="satker-name"
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    placeholder="Contoh: Badan Penjaminan Mutu"
                    maxLength={150}
                    className="rounded-sm border-slate-200 focus:border-indigo-500 focus:ring-indigo-500/20 h-[42px] bg-white text-sm font-semibold"
                  />
                </div>
                <SatkerInitialsField id="satker-initials" value={initials} onChange={setInitials} takenBy={initialsTakenBy} />
              </div>
            </div>

            {/* Bukti transaksi pada PDF Buku Besar */}
            <div className={SECTION_CARD}>
              <span className={SECTION_LABEL}>
                <Landmark className="w-3.5 h-3.5 text-indigo-500" />
                Bukti Transaksi Buku Besar PDF
              </span>
              <p className="text-[11px] text-slate-500 leading-relaxed -mt-2">
                Pilih kategori akun (digit pertama nomor akun) yang menampilkan tempelan bukti transaksi di bawah tabelnya saat mengunduh PDF Buku Besar.
              </p>
              <div className="grid grid-cols-1 gap-x-4 gap-y-2.5 sm:grid-cols-2 lg:grid-cols-3">
                {(Object.keys(ACCOUNT_CATEGORIES) as AccountCategoryDigit[]).map((digit) => {
                  const category = ACCOUNT_CATEGORIES[digit];
                  const id = `satker-ledger-receipt-cat-${digit}`;
                  const checked = receiptCategories.includes(digit);
                  return (
                    <div key={digit} className="flex items-start space-x-2.5">
                      <Checkbox
                        id={id}
                        checked={checked}
                        onCheckedChange={(nextChecked) => {
                          setReceiptCategories((current) => {
                            const next = new Set(current);
                            if (nextChecked) next.add(digit);
                            else next.delete(digit);
                            return (Object.keys(ACCOUNT_CATEGORIES) as AccountCategoryDigit[]).filter((item) => next.has(item));
                          });
                        }}
                        className="rounded border-slate-300 data-[state=checked]:bg-indigo-600 mt-px"
                      />
                      <Label htmlFor={id} className="text-xs font-bold text-slate-700 cursor-pointer select-none block leading-snug">
                        {category.digit} · {category.label}
                      </Label>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Akun Kepala & Admin */}
            {satker && (
              <div className={SECTION_CARD}>
                <span className={SECTION_LABEL}>
                  <Users className="w-3.5 h-3.5 text-indigo-500" />
                  Anggota &amp; Admin SatKer ({members.length})
                </span>
                {members.length === 0 && (
                  <p className="text-xs text-slate-400 italic">Belum ada akun. Tambahkan akun di bawah.</p>
                )}
                {members.map((head) => (
                  <div key={head.uid} className="p-4 rounded-md bg-white border border-slate-200/80 space-y-3.5 shadow-xs">
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                      <div className="flex items-center gap-3 min-w-0">
                        <Avatar text={headName(head)} tone={head.role === 'loyalis' ? 'indigo' : 'violet'} />
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-slate-800 text-sm font-bold leading-tight truncate">{headName(head)}</span>
                            {head.role === 'loyalis' && (
                              <Badge variant="secondary" className="bg-sky-50 text-sky-700 hover:bg-sky-100 font-bold px-1.5 py-px rounded-sm border-none text-[10px]">
                                Karyawan Loyalis
                              </Badge>
                            )}
                          </div>
                          <span className="text-[11px] text-slate-500 font-medium block mt-0.5 truncate">{head.email}</span>
                          {head.disabled && (
                            <span className="text-[10px] font-bold text-rose-600 block mt-0.5">Dinonaktifkan — riwayat disimpan</span>
                          )}
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        {otherSatkers.length > 0 && (
                          <OptionSelect
                            value=""
                            aria-label={`Pindahkan ${headName(head)} ke SatKer lain`}
                            placeholder="Pindahkan ke SatKer lain…"
                            options={otherSatkers.map((item) => ({ value: item.id, label: item.name }))}
                            onValueChange={(toSatkerId) => setMove({ head, toSatkerId, adding: false })}
                            size="sm"
                            className="sm:w-56 text-xs font-bold"
                          />
                        )}
                        {head.role === 'loyalis' && (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="rounded-sm border-rose-200 bg-white text-rose-600 font-bold hover:bg-rose-50 hover:text-rose-700 shadow-xs text-xs h-8 px-2.5"
                            onClick={() => setRemoveTarget(head)}
                          >
                            <UserMinus className="w-3.5 h-3.5" />
                            Keluarkan
                          </Button>
                        )}
                      </div>
                    </div>
                    <PageChecklist
                      role={effectiveSatkerHeadRole(head) ?? 'satker_head_loyalis'}
                      value={pagesOf(head)}
                      onChange={(next) => setPages((current) => ({ ...current, [head.uid]: next }))}
                      idPrefix={`member-${head.uid}`}
                    />
                  </div>
                ))}

                {addableOptions.length > 0 && (
                  <div>
                    <Label htmlFor="satker-add-account" className={`${FIELD_LABEL} flex items-center gap-1.5`}>
                      <UserPlus className="w-3.5 h-3.5 text-indigo-500" />
                      Tambah Akun
                    </Label>
                    <SearchSelect
                      key={pickerKey}
                      id="satker-add-account"
                      value=""
                      placeholder="Cari nama Karyawan Loyalis atau Kepala SatKer…"
                      emptyText="Tidak ada akun atau pegawai Loyalis yang cocok."
                      options={addableOptions}
                      onValueChange={(selected) => {
                        setPickerKey((n) => n + 1);
                        if (!selected || !satker) return;
                        if (selected.startsWith('uid:')) {
                          const head = headsByUid.get(selected.slice(4));
                          if (head) setMove({ head, toSatkerId: satker.id, adding: true });
                        } else if (selected.startsWith('emp:')) {
                          const emp = employeesById.get(selected.slice(4));
                          if (emp) {
                            setCreateEmployeeTarget(emp);
                            setNewEmail(emp.email || '');
                            setNewPassword('');
                            setShowPassword(false);
                            setCreateAccountError(null);
                          }
                        }
                      }}
                      className="text-sm font-semibold"
                    />
                    <p className="mt-1 text-[11px] text-slate-400 leading-relaxed">
                      Ketik untuk mencari akun Karyawan Loyalis, pegawai Loyalis aktif (bisa langsung buatkan akun), atau Kepala SatKer lain.
                    </p>
                  </div>
                )}
              </div>
            )}

            {error && <ErrorBox>{error}</ErrorBox>}
          </div>

          <DialogFooter className={DIALOG_FOOTER}>
            <Button type="button" variant="outline" className={`${OUTLINE_BUTTON} px-5`} onClick={onClose} disabled={busy}>
              Batal
            </Button>
            <Button
              type="button"
              className={PRIMARY_BUTTON}
              onClick={save}
              disabled={busy || !name.trim() || !initials.trim() || Boolean(initialsTakenBy) || Boolean(pagesMissing)}
            >
              {saving && <Loader2 className="w-4 h-4 animate-spin text-white" />}
              {pagesMissing ? `Pilih halaman untuk ${headName(pagesMissing)}` : satker ? 'Simpan Perubahan' : 'Buat SatKer'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={move !== null} onOpenChange={(next) => !next && !moving && setMove(null)}>
        <DialogContent className={`sm:max-w-md max-w-full ${DIALOG_CONTENT} p-6 sm:p-6`}>
          <DialogHeader>
            <DialogTitle className="text-xl font-bold flex items-center gap-2 text-slate-800">
              <ArrowRightLeft className="w-6 h-6 shrink-0 text-indigo-500" />
              {move?.adding ? 'Tambahkan ke SatKer Ini?' : 'Pindahkan ke SatKer Lain?'}
            </DialogTitle>
            <DialogDescription render={<div />} className="text-slate-500 text-sm mt-1 leading-relaxed">
              {move && (
                <>
                  <strong className="text-slate-800">{headName(move.head)}</strong> akan menjadi anggota SatKer{' '}
                  <strong className="text-slate-800">{satkerNameById.get(move.toSatkerId) ?? move.toSatkerId}</strong>
                  {move.head.satkerId ? <> dan keluar dari {satkerNameById.get(move.head.satkerId) ?? move.head.satkerId}</> : null}.
                  {move.head.role === 'loyalis' && !move.head.satkerId ? (
                    <> Akses Portal Karyawan miliknya tetap aktif, dan akun ini dapat mengakses halaman SatKer yang dicentang serta menjadi pengelola buku Keuangan SatKer tujuan.</>
                  ) : (
                    <> Kegiatan SatKer, Vakasi, Simulasi dan Reservasi yang dibuat akun ini ikut pindah, dan akun ini menjadi pengelola buku Keuangan SatKer tujuan.</>
                  )}
                </>
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="rounded-b-md gap-2 mt-4 shrink-0">
            <Button type="button" variant="ghost" onClick={() => setMove(null)} disabled={moving} className="rounded-sm font-bold text-slate-500 hover:bg-slate-50">
              Batal
            </Button>
            <Button type="button" onClick={confirmMove} disabled={moving} className={PRIMARY_BUTTON}>
              {moving ? <Loader2 className="w-4 h-4 animate-spin" /> : <ArrowRightLeft className="w-4 h-4" />}
              {move?.adding ? 'Ya, Tambahkan' : 'Ya, Pindahkan'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={removeTarget !== null} onOpenChange={(next) => !next && !removing && setRemoveTarget(null)}>
        <DialogContent className={`sm:max-w-md max-w-full ${DIALOG_CONTENT} p-6 sm:p-6`}>
          <DialogHeader>
            <DialogTitle className="text-xl font-bold flex items-center gap-2 text-slate-800">
              <UserMinus className="w-6 h-6 shrink-0 text-rose-500" />
              Keluarkan dari SatKer Ini?
            </DialogTitle>
            <DialogDescription render={<div />} className="text-slate-500 text-sm mt-1 leading-relaxed">
              {removeTarget && satker && (
                <>
                  <strong className="text-slate-800">{headName(removeTarget)}</strong> akan dikeluarkan dari SatKer{' '}
                  <strong className="text-slate-800">{satker.name}</strong>. Akun Karyawan Loyalis dan Portal Karyawan miliknya tetap aktif, tetapi akses ke halaman admin SatKer ini akan dicabut.
                </>
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="rounded-b-md gap-2 mt-4 shrink-0">
            <Button type="button" variant="ghost" onClick={() => setRemoveTarget(null)} disabled={removing} className="rounded-sm font-bold text-slate-500 hover:bg-slate-50">
              Batal
            </Button>
            <Button type="button" onClick={confirmRemove} disabled={removing} className="rounded-sm bg-rose-600 hover:bg-rose-700 text-white font-bold px-5 flex items-center gap-2">
              {removing ? <Loader2 className="w-4 h-4 animate-spin" /> : <UserMinus className="w-4 h-4" />}
              Ya, Keluarkan
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={createEmployeeTarget !== null}
        onOpenChange={(next) => {
          if (!next && !creatingAccount) {
            setCreateEmployeeTarget(null);
            setCreateAccountError(null);
          }
        }}
      >
        <DialogContent className={`sm:max-w-md max-w-full ${DIALOG_CONTENT} p-6 sm:p-6`}>
          <form onSubmit={confirmCreateAndAdd} className="space-y-4">
            <DialogHeader>
              <DialogTitle className="text-xl font-bold flex items-center gap-2 text-slate-800">
                <UserPlus className="w-6 h-6 shrink-0 text-indigo-500" />
                Buat Akun &amp; Tambahkan ke SatKer
              </DialogTitle>
              <DialogDescription render={<div />} className="text-slate-500 text-sm mt-1 leading-relaxed">
                {createEmployeeTarget && satker && (
                  <>
                    Pegawai <strong className="text-slate-800">{createEmployeeTarget.name}</strong> belum memiliki akun login. Buat akun{' '}
                    <strong className="text-slate-800">Karyawan Loyalis</strong> dan langsung tambahkan ke{' '}
                    <strong className="text-slate-800">{satker.name}</strong>.
                  </>
                )}
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-3">
              <div>
                <Label htmlFor="satker-create-loyalis-email" className={FIELD_LABEL}>Email Login</Label>
                <Input
                  id="satker-create-loyalis-email"
                  type="email"
                  required
                  autoComplete="off"
                  value={newEmail}
                  onChange={(event) => setNewEmail(event.target.value)}
                  placeholder="nama@unipdu.ac.id"
                  className="rounded-sm border-slate-200 focus:border-indigo-500 focus:ring-indigo-500/20 h-[42px] bg-white text-sm font-semibold"
                />
              </div>
              <div>
                <Label htmlFor="satker-create-loyalis-password" className={FIELD_LABEL}>Kata Sandi Sementara</Label>
                <div className="relative">
                  <Input
                    id="satker-create-loyalis-password"
                    type={showPassword ? 'text' : 'password'}
                    required
                    minLength={6}
                    autoComplete="new-password"
                    value={newPassword}
                    onChange={(event) => setNewPassword(event.target.value)}
                    placeholder="Minimal 6 karakter"
                    className="rounded-sm border-slate-200 focus:border-indigo-500 focus:ring-indigo-500/20 h-[42px] bg-white pr-10 text-sm font-semibold"
                  />
                  <button
                    type="button"
                    aria-label={showPassword ? 'Sembunyikan kata sandi' : 'Tampilkan kata sandi'}
                    onClick={() => setShowPassword((value) => !value)}
                    className="absolute inset-y-0 right-0 flex items-center px-3 text-slate-400 hover:text-slate-600"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>
              {createAccountError && <ErrorBox>{createAccountError}</ErrorBox>}
            </div>

            <DialogFooter className="rounded-b-md gap-2 pt-2 shrink-0">
              <Button
                type="button"
                variant="ghost"
                onClick={() => setCreateEmployeeTarget(null)}
                disabled={creatingAccount}
                className="rounded-sm font-bold text-slate-500 hover:bg-slate-50"
              >
                Batal
              </Button>
              <Button type="submit" disabled={creatingAccount} className={PRIMARY_BUTTON}>
                {creatingAccount ? <Loader2 className="w-4 h-4 animate-spin" /> : <UserPlus className="w-4 h-4" />}
                Buat &amp; Tambahkan
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}

// ── Master view ────────────────────────────────────────────────────────────

export default function SatkerHeadMaster({ onChanged }: { onChanged?: () => void }) {
  const [data, setData] = useState<MasterData | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('loyalis');
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [pagesFor, setPagesFor] = useState<MasterHead | null>(null);
  const [managedId, setManagedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [registering, setRegistering] = useState<string | 'all' | null>(null);
  // Shift teams load on their own, so saving a SatKer never resets unsaved team moves.
  const [satpam, setSatpam] = useState<{ data: SatpamTeamData; version: number } | null>(null);
  const [satpamError, setSatpamError] = useState<string | null>(null);

  const loadSatpam = useCallback(
    () => authenticatedJson<SatpamTeamData>(`/api/admin/satpam-teams?t=${Date.now()}`, { cache: 'no-store' })
      .then((next) => {
        setSatpam((current) => ({ data: next, version: (current?.version ?? 0) + 1 }));
        setSatpamError(null);
      })
      .catch((err) => setSatpamError(errorText(err))),
    [],
  );

  useEffect(() => {
    void loadSatpam();
  }, [loadSatpam]);

  const fetchMaster = () =>
    authenticatedJson<MasterData>(`/api/admin/satker-master?t=${Date.now()}`, { cache: 'no-store' });

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      setData(await fetchMaster());
    } catch (err) {
      setLoadError(errorText(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetchMaster()
      .then((next) => {
        if (!cancelled) setData(next);
      })
      .catch((err) => {
        if (!cancelled) setLoadError(errorText(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const changed = useCallback(async (text: string) => {
    setMessage({ type: 'success', text });
    await load();
    onChanged?.();
  }, [load, onChanged]);

  const headsByUid = useMemo(() => new Map((data?.heads ?? []).map((head) => [head.uid, head])), [data]);
  const loyalisSatkers = data?.satkers ?? [];
  const pekaryaHeads = (data?.heads ?? [])
    .filter((head) => head.role === 'satker_head')
    .sort((a, b) => Number(a.disabled) - Number(b.disabled) || headName(a).localeCompare(headName(b), 'id'));
  const pendingRegistrations = (data?.registrations ?? []).filter((step) => {
    const head = headsByUid.get(step.uid);
    return head && !head.disabled;
  });
  const disabledUnregistered = (data?.registrations ?? []).filter((step) => headsByUid.get(step.uid)?.disabled);
  const managed = managedId ? loyalisSatkers.find((satker) => satker.id === managedId) ?? null : null;

  const register = async (uids: string[], key: string | 'all') => {
    setRegistering(key);
    try {
      const result = await authenticatedJson<{ results: RegistrationStep[] }>('/api/admin/satker-master', {
        method: 'POST',
        body: JSON.stringify({ action: 'REGISTER_ACCOUNTS', uids }),
      });
      const problems = result.results.filter((step) => step.kind === 'problem');
      const done = result.results.length - problems.length;
      if (problems.length) {
        setMessage({
          type: 'error',
          text: `${done} akun didaftarkan; ${problems.length} belum: ${problems
            .map((step) => `${headName(headsByUid.get(step.uid) ?? { uid: step.uid, displayName: '', email: '' })} (${step.kind === 'problem' ? step.problem : ''})`)
            .join('; ')}`,
        });
        await load();
        onChanged?.();
      } else {
        await changed(`${done} akun didaftarkan ke Master SatKer.`);
      }
    } catch (err) {
      setMessage({ type: 'error', text: errorText(err) });
    } finally {
      setRegistering(null);
    }
  };

  const registrationLine = (step: RegistrationStep) => {
    if (step.kind === 'problem') return <span className="text-rose-600 font-semibold">{step.problem}</span>;
    if (step.kind === 'join') return <>Bergabung ke SatKer {step.name}</>;
    return (
      <>
        SatKer baru {step.name}{step.initials ? ` (${step.initials})` : ' (tanpa inisial)'}
        {step.warning ? <span className="block text-amber-700 font-semibold">{step.warning}</span> : null}
      </>
    );
  };

  /** `count` is null while its list is still loading. */
  const tabButton = (key: Tab, label: string, count: number | null) => (
    <button
      type="button"
      role="tab"
      aria-selected={tab === key}
      onClick={() => setTab(key)}
      className={`px-4 py-2 rounded-sm text-xs font-bold whitespace-nowrap transition-all flex items-center gap-1.5 cursor-pointer ${
        tab === key ? 'bg-indigo-600 text-white shadow-sm' : 'text-slate-500 hover:text-slate-800 hover:bg-slate-50'
      }`}
    >
      {label}
      <span className={`tabular-nums ${tab === key ? 'text-indigo-100' : 'text-slate-400'}`}>
        {count ?? <CountSkeleton />}
      </span>
    </button>
  );

  const emptyState = (icon: React.ReactNode, title: string, text: string) => (
    <div className="p-24 flex flex-col items-center justify-center text-slate-400 text-center">
      {icon}
      <h4 className="text-slate-700 font-bold text-base">{title}</h4>
      <p className="text-xs text-slate-400 max-w-xs mt-1">{text}</p>
    </div>
  );

  const tableHead = (labels: string[]) => (
    <TableHeader className="bg-slate-50/60">
      <TableRow className="border-slate-100">
        {labels.map((label, index) => (
          <TableHead key={label} className={`font-bold text-slate-500 ${index === 0 ? 'pl-8' : ''}`}>{label}</TableHead>
        ))}
        <TableHead className="font-bold text-slate-500 text-right pr-8">Aksi</TableHead>
      </TableRow>
    </TableHeader>
  );

  const loyalisHeaders = ['SatKer', 'Akun Kepala', 'Buku Keuangan'];
  const pekaryaHeaders = ['Nama Lengkap', 'Kategori', 'Halaman'];

  return (
    <>
      {/* Longer than usual: a team save says which schedules changed, and from when. */}
      <FloatingSnackbar message={message} onDismiss={() => setMessage(null)} duration={9000} />

      {loadError && (
        <div role="alert" className="p-4 rounded-md bg-rose-50 border border-rose-100 text-sm font-semibold text-rose-600 flex items-center justify-between gap-3">
          <span className="flex items-center gap-2"><AlertCircle className="w-4 h-4 shrink-0" />{loadError}</span>
          <Button variant="outline" size="sm" className={OUTLINE_BUTTON} onClick={load}>Coba lagi</Button>
        </div>
      )}

      <Card className="bg-white rounded-md shadow-[0_8px_30px_rgb(0,0,0,0.02)] border-none overflow-hidden">
        <CardHeader className="p-6 border-b border-slate-50 flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <CardTitle className="text-lg font-bold flex items-center gap-2">
              <Building2 className="w-5 h-5 text-indigo-500" />
              Master Kepala SatKer
            </CardTitle>
            <CardDescription>
              {tab === 'satpam'
                ? 'Atur anggota tiap regu Satpam yang dipimpin Ketua Shift.'
                : 'Kelompokkan akun Kepala SatKer per SatKer dan atur halaman yang dapat dibuka tiap akun.'}
            </CardDescription>
          </div>
          <div className="flex flex-col-reverse gap-3 sm:flex-row sm:items-center">
            <div role="tablist" className="flex flex-wrap bg-white p-1 rounded-md w-fit max-w-full shadow-sm border border-slate-200/60">
              {tabButton('loyalis', 'SatKer Loyalis', data ? loyalisSatkers.length : null)}
              {tabButton('pekarya', 'Kepala SatKer Pekarya', data ? pekaryaHeads.length : null)}
              {tabButton('satpam', 'Ketua Shift Satpam', satpam ? satpam.data.teams.length : null)}
            </div>
            {tab === 'loyalis' && (
              <Button
                type="button"
                onClick={() => setCreating(true)}
                disabled={!data}
                className="rounded-sm px-5 bg-gradient-to-r from-indigo-600 to-violet-600 text-white font-bold hover:shadow-lg hover:shadow-indigo-200 transition-all transform active:scale-95 flex items-center gap-2 w-fit"
              >
                <Plus className="w-4 h-4" />
                Tambah SatKer
              </Button>
            )}
          </div>
        </CardHeader>

        <CardContent className="p-0">
          {/* Accounts made before Master SatKer, waiting to be registered */}
          {data && tab === 'loyalis' && pendingRegistrations.length > 0 && (
            <div className="m-6 mb-2 rounded-md bg-amber-50/70 border border-amber-100 overflow-hidden">
              <div className="flex flex-col gap-3 px-4 py-3.5 border-b border-amber-100 sm:flex-row sm:items-center sm:justify-between">
                <p className="text-xs text-amber-800 leading-relaxed flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 text-amber-600" />
                  <span>
                    <strong className="font-bold">{pendingRegistrations.length} akun Kepala SatKer Loyalis belum terdaftar.</strong>{' '}
                    Sampai didaftarkan, akun tetap bekerja sendiri seperti sebelumnya.
                  </span>
                </p>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className={`${OUTLINE_BUTTON} shrink-0`}
                  disabled={registering !== null || pendingRegistrations.every((step) => step.kind === 'problem')}
                  onClick={() => register(pendingRegistrations.filter((step) => step.kind !== 'problem').map((step) => step.uid), 'all')}
                >
                  {registering === 'all' && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  Daftarkan Semua
                </Button>
              </div>
              <ul className="divide-y divide-amber-100/80">
                {pendingRegistrations.map((step) => {
                  const head = headsByUid.get(step.uid)!;
                  return (
                    <li key={step.uid} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                      <div className="flex items-center gap-3 min-w-0">
                        <Avatar text={headName(head)} tone="violet" />
                        <div className="min-w-0">
                          <span className="text-slate-800 text-sm font-bold block leading-tight">{headName(head)}</span>
                          <span className="text-[11px] text-slate-500 block mt-0.5">{registrationLine(step)}</span>
                        </div>
                      </div>
                      <div className="flex shrink-0 gap-2">
                        <Button type="button" variant="ghost" size="sm" className="rounded-sm font-bold text-slate-500 hover:bg-white" onClick={() => setPagesFor(head)}>
                          Atur Halaman
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className={OUTLINE_BUTTON}
                          disabled={registering !== null || step.kind === 'problem'}
                          onClick={() => register([step.uid], step.uid)}
                        >
                          {registering === step.uid && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                          Daftarkan
                        </Button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          {tab === 'satpam' && satpamError && (
            <div role="alert" className="m-6 p-4 rounded-md bg-rose-50 border border-rose-100 text-sm font-semibold text-rose-600 flex items-center justify-between gap-3">
              <span className="flex items-center gap-2"><AlertCircle className="w-4 h-4 shrink-0" />{satpamError}</span>
              <Button variant="outline" size="sm" className={OUTLINE_BUTTON} onClick={loadSatpam}>Coba lagi</Button>
            </div>
          )}
          {tab === 'satpam' && !satpam && !satpamError && <SatpamTeamsSkeleton />}
          {/* Kept mounted so unsaved moves survive a look at another tab. */}
          {satpam && (
            <div className={tab === 'satpam' ? undefined : 'hidden'}>
              <SatpamTeamEditor
                key={satpam.version}
                data={satpam.data}
                onSaved={(text) => {
                  setMessage({ type: 'success', text });
                  void loadSatpam();
                  // The account forms keep their own copy of the teams.
                  onChanged?.();
                }}
              />
            </div>
          )}

          {tab === 'satpam' ? null : !data && loading ? (
            // First load: the table of the open tab, with placeholder rows.
            <div className="overflow-x-auto">
              <Table>
                {tableHead(tab === 'loyalis' ? loyalisHeaders : pekaryaHeaders)}
                <TableBody>
                  <MasterRowsSkeleton />
                </TableBody>
              </Table>
            </div>
          ) : !data ? null : tab === 'loyalis' ? (
            loyalisSatkers.length === 0 ? (
              emptyState(
                <Building2 className="w-12 h-12 mb-4 opacity-20 text-slate-500" />,
                'Belum ada SatKer',
                pendingRegistrations.length
                  ? 'Daftarkan akun di atas, atau gunakan tombol Tambah SatKer.'
                  : "Gunakan tombol 'Tambah SatKer' di atas untuk membuat SatKer pertama.",
              )
            ) : (
              <div className="overflow-x-auto">
                <Table>
                  {tableHead(loyalisHeaders)}
                  <TableBody>
                    {loyalisSatkers.map((satker) => {
                      const members = satker.memberUids.flatMap((uid) => {
                        const head = headsByUid.get(uid);
                        return head ? [head] : [];
                      });
                      const active = members.filter((head) => !head.disabled);
                      return (
                        <TableRow key={satker.id} className="border-slate-50 hover:bg-slate-50/40 transition-colors">
                          <TableCell className="pl-8 py-4.5 align-top">
                            <div className="flex items-center gap-3">
                              <div className="w-8 h-8 rounded-sm bg-violet-50 text-violet-700 flex items-center justify-center shadow-sm shrink-0">
                                <Building2 className="w-4 h-4" />
                              </div>
                              <div className="min-w-0">
                                <button
                                  type="button"
                                  className="text-left text-slate-800 text-sm font-bold leading-tight hover:text-indigo-600 transition-colors"
                                  onClick={() => setManagedId(satker.id)}
                                >
                                  {satker.name}
                                </button>
                                {satker.initials ? (
                                  <Badge variant="secondary" className="mt-1 block w-fit bg-violet-50 text-violet-700 hover:bg-violet-100 font-bold font-mono px-1.5 py-px rounded-sm border-none text-[10px]">
                                    {satker.initials}
                                  </Badge>
                                ) : (
                                  <span className="text-[10px] font-bold text-rose-500 italic block mt-1">Tanpa inisial</span>
                                )}
                              </div>
                            </div>
                          </TableCell>
                          <TableCell className="py-4.5 align-top">
                            {active.length === 0 ? (
                              <span className="text-xs text-rose-500 font-bold italic">Tidak ada akun aktif</span>
                            ) : (
                              <ul className="space-y-1.5">
                                {active.map((head) => (
                                  <li key={head.uid} className="flex flex-wrap items-center gap-1.5">
                                    <span className="text-sm font-semibold text-slate-700">{headName(head)}</span>
                                    {head.role === 'loyalis' && (
                                      <Badge variant="secondary" className="bg-sky-50 text-sky-700 hover:bg-sky-100 font-bold px-1.5 py-px rounded-sm border-none text-[10px]">
                                        Loyalis
                                      </Badge>
                                    )}
                                    <Badge variant="secondary" className={PAGE_BADGE}>{satkerHeadPageSummary(head)}</Badge>
                                  </li>
                                ))}
                              </ul>
                            )}
                            {members.length > active.length && (
                              <span className="text-[10px] font-bold text-slate-400 block mt-1">
                                {members.length - active.length} akun nonaktif
                              </span>
                            )}
                          </TableCell>
                          <TableCell className="py-4.5 align-top">
                            {satker.financeUnitName ? (
                              <span className="text-xs text-emerald-600 font-bold flex items-center gap-1.5">
                                <Landmark className="w-3.5 h-3.5 shrink-0" />
                                {satker.financeUnitName}
                              </span>
                            ) : (
                              <span className="text-xs text-slate-400 font-bold italic">Belum ada</span>
                            )}
                          </TableCell>
                          <TableCell className="text-right pr-8 py-4.5 align-top">
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className={OUTLINE_BUTTON}
                              onClick={() => setManagedId(satker.id)}
                            >
                              <Pencil className="w-3.5 h-3.5" />
                              Kelola
                            </Button>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
                {disabledUnregistered.length > 0 && (
                  <p className="px-8 py-3 text-[11px] text-slate-400 border-t border-slate-50">
                    {disabledUnregistered.length} akun nonaktif belum terdaftar dan tidak perlu didaftarkan.
                  </p>
                )}
              </div>
            )
          ) : pekaryaHeads.length === 0 ? (
            emptyState(
              <Users className="w-12 h-12 mb-4 opacity-20 text-slate-500" />,
              'Tidak ada Kepala SatKer Pekarya',
              "Buat akun dengan peran Kepala SatKer Pekarya dari tab 'Daftar Akun'.",
            )
          ) : (
            <div className="overflow-x-auto">
              <Table>
                {tableHead(pekaryaHeaders)}
                <TableBody>
                  {pekaryaHeads.map((head) => (
                    <TableRow key={head.uid} className="border-slate-50 hover:bg-slate-50/40 transition-colors">
                      <TableCell className="pl-8 py-4.5">
                        <div className="flex items-center gap-3">
                          <Avatar text={headName(head)} />
                          <div className="min-w-0">
                            <span className="text-slate-800 text-sm font-bold block leading-tight">{headName(head)}</span>
                            <span className="text-[11px] text-slate-500 font-medium block mt-0.5">{head.email}</span>
                            {head.disabled && (
                              <span className="text-[10px] font-bold text-rose-600 block mt-0.5">Dinonaktifkan — riwayat disimpan</span>
                            )}
                          </div>
                        </div>
                      </TableCell>
                      <TableCell className="py-4.5">
                        <div className="flex flex-wrap gap-1 max-w-[320px]">
                          {head.permittedCategories.length ? head.permittedCategories.map((category) => (
                            <Badge key={category} variant="outline" className="bg-slate-50 text-slate-700 border-slate-200 text-[10px] font-bold uppercase rounded-sm px-1.5 py-px">
                              {category}
                            </Badge>
                          )) : (
                            <span className="text-xs text-rose-500 font-bold">Tanpa Akses (Blokir)</span>
                          )}
                        </div>
                      </TableCell>
                      <TableCell className="py-4.5">
                        <Badge variant="secondary" className={PAGE_BADGE}>{satkerHeadPageSummary(head)}</Badge>
                      </TableCell>
                      <TableCell className="text-right pr-8 py-4.5">
                        <Button type="button" variant="outline" size="sm" className={OUTLINE_BUTTON} onClick={() => setPagesFor(head)}>
                          <ShieldCheck className="w-3.5 h-3.5" />
                          Atur Halaman
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      <PagesDialog
        head={pagesFor}
        onClose={() => setPagesFor(null)}
        onSaved={(text) => {
          setPagesFor(null);
          changed(text);
        }}
      />

      {data && (
        <SatkerDialog
          satker={managed}
          creating={creating}
          data={data}
          onClose={() => {
            setManagedId(null);
            setCreating(false);
          }}
          onSaved={(text) => {
            setManagedId(null);
            setCreating(false);
            changed(text);
          }}
          onMoved={(text) => {
            changed(text);
          }}
        />
      )}
    </>
  );
}
