"use client";

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, Download, Loader2, Plus, Share2, Trash2, Upload } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { Card } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { FloatingSnackbar, type SnackbarMessage } from '@/components/ui/floating-snackbar';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { OptionSelect } from '@/components/ui/option-select';
import { StatusDot, type StatusTone } from '@/components/ui/status-dot';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useAuth } from '@/lib/AuthContext';
import { authenticatedJson } from '@/lib/payroll/client';
import { canManageSocialInteractions } from '@/lib/payroll/roles';
import {
  buildInteractionReport,
  consistencyStatus,
  INTERACTION_KIND_LABELS,
  INTERACTION_KINDS,
  MAX_POST_LABEL_LENGTH,
  SOCIAL_PLATFORM_LABELS,
  SOCIAL_PLATFORMS,
  type ConsistencyStatus,
  type ImportOutcome,
  type InteractionKind,
  type LoyalisReportRow,
  type ReportLoyalis,
  type SocialPlatform,
  type SocialPostView,
} from '@/lib/socialInteractions';

const MONTH_NAMES = [
  'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
  'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember',
];
const MAX_IMPORT_FILE_BYTES = 2 * 1024 * 1024;
const ALL_STATUSES = '__all';
const ALL_PLATFORMS = '__all' as const;

const STATUS_VIEW: Record<ConsistencyStatus, { tone: StatusTone; label: string }> = {
  consistent: { tone: 'success', label: 'Konsisten' },
  inconsistent: { tone: 'neutral', label: 'Belum konsisten' },
  incomplete: { tone: 'warning', label: 'Handle belum lengkap' },
};

const inputClass =
  'h-10 rounded-sm border-slate-200 text-sm font-normal text-slate-900 hover:border-indigo-300 focus:border-indigo-500 placeholder:text-slate-400';

function todayInJakarta(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(new Date());
}

function formatPostDate(postedOn: string): string {
  const date = new Date(`${postedOn}T00:00:00+07:00`);
  if (Number.isNaN(date.getTime())) return postedOn;
  return date.toLocaleDateString('id-ID', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'Asia/Jakarta',
  });
}

function formatPercent(value: number): string {
  return `${value.toLocaleString('id-ID', { maximumFractionDigits: 1 })}%`;
}

function periodLabel(period: string): string {
  const [year, month] = period.split('-');
  return `${MONTH_NAMES[Number(month) - 1] ?? month} ${year}`;
}

function csvCell(value: string | number): string {
  const text = String(value);
  return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function missingPlatforms(row: LoyalisReportRow): SocialPlatform[] {
  return SOCIAL_PLATFORMS.filter((platform) => row.byPlatform[platform].total > 0 && !row.registered[platform]);
}

type Tab = 'rekap' | 'postingan';

type PostEditor = {
  platform: SocialPlatform;
  label: string;
  url: string;
  postedOn: string;
};

type ImportDialog = {
  post: SocialPostView;
  kind: InteractionKind;
  text: string;
  fileName: string;
  result: ImportOutcome | null;
};

/** Who was found in each kind's list for one post, split by interaction type. */
function PostInteractionDetail({
  post,
  names,
  onClear,
}: {
  post: SocialPostView;
  names: ReadonlyMap<string, string>;
  onClear: (kind: InteractionKind) => void;
}) {
  return (
    <div className="grid gap-6 sm:grid-cols-3">
      {INTERACTION_KINDS.map((kind) => {
        const imported = post.imported[kind];
        const people = (imported?.employeeIds ?? [])
          .map((id) => ({ id, name: names.get(id) ?? `${id} (tidak aktif)` }))
          .sort((a, b) => a.name.localeCompare(b.name, 'id'));
        return (
          <section key={kind}>
            <h3 className="mb-2 text-xs font-semibold text-slate-500">
              {INTERACTION_KIND_LABELS[kind]}
              {imported && <span className="ml-1 font-normal tabular-nums">({people.length})</span>}
            </h3>
            {imported && (
              <button
                type="button"
                onClick={() => onClear(kind)}
                className="mb-2 cursor-pointer text-xs font-semibold text-red-600 hover:underline"
              >
                Hapus daftar
              </button>
            )}
            {!imported ? (
              <p className="text-xs text-slate-400">Belum diimpor</p>
            ) : people.length === 0 ? (
              <p className="text-xs text-slate-400">Tidak ada Loyalis yang cocok</p>
            ) : (
              <ul className="space-y-1 text-sm text-slate-800">
                {people.map(({ id, name }) => (
                  <li key={id}>{name}</li>
                ))}
              </ul>
            )}
          </section>
        );
      })}
    </div>
  );
}

export default function SocialInteractionsPage() {
  const { profile: rawProfile, activeProfile } = useAuth();
  const profile = activeProfile || rawProfile;
  const allowed = canManageSocialInteractions(profile);
  const today = todayInJakarta();

  const [period, setPeriod] = useState(today.slice(0, 7));
  const [posts, setPosts] = useState<SocialPostView[]>([]);
  const [loyalis, setLoyalis] = useState<ReportLoyalis[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [instagramSyncError, setInstagramSyncError] = useState('');
  const [message, setMessage] = useState<SnackbarMessage | null>(null);
  const [connectingInstagram, setConnectingInstagram] = useState(false);

  useEffect(() => {
    const url = new URL(window.location.href);
    const status = url.searchParams.get('instagram');
    if (status !== 'connected' && status !== 'failed') return;
    const timer = window.setTimeout(() => {
      url.searchParams.delete('instagram');
      window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
      setMessage(status === 'connected'
        ? { type: 'success', text: 'Akun Instagram berhasil dihubungkan.' }
        : { type: 'error', text: 'Koneksi Instagram gagal. Silakan coba lagi.' });
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  const connectInstagram = async () => {
    setConnectingInstagram(true);
    try {
      const result = await authenticatedJson<{ url: string }>('/api/social-interactions/instagram/connect', { method: 'POST' });
      window.location.assign(result.url);
    } catch (error) {
      setMessage({ type: 'error', text: error instanceof Error ? error.message : 'Koneksi Instagram gagal dimulai.' });
      setConnectingInstagram(false);
    }
  };

  const [tab, setTab] = useState<Tab>('rekap');
  const [requiredKinds, setRequiredKinds] = useState<InteractionKind[]>(['like', 'comment']);
  const [threshold, setThreshold] = useState('100');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState(ALL_STATUSES);
  const [platformFilter, setPlatformFilter] = useState<SocialPlatform | typeof ALL_PLATFORMS>(ALL_PLATFORMS);

  const [expandedPosts, setExpandedPosts] = useState<Set<string>>(() => new Set());
  const [postEditor, setPostEditor] = useState<PostEditor | null>(null);
  const [postError, setPostError] = useState('');
  const [savingPost, setSavingPost] = useState(false);

  const [importDialog, setImportDialog] = useState<ImportDialog | null>(null);
  const [importError, setImportError] = useState('');
  const [importing, setImporting] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const [deleteTarget, setDeleteTarget] = useState<SocialPostView | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [clearTarget, setClearTarget] = useState<{ post: SocialPostView; kind: InteractionKind } | null>(null);
  const [clearing, setClearing] = useState(false);

  const loadRequest = useRef(0);
  const load = useCallback(async () => {
    if (!allowed) return;
    const request = ++loadRequest.current;
    setLoading(true);
    try {
      try {
        const sync = await authenticatedJson<{ skipped: number }>('/api/social-interactions/instagram/sync', { method: 'POST', body: JSON.stringify({ period }) });
        if (request === loadRequest.current) setInstagramSyncError(sync.skipped ? `${sync.skipped} postingan Instagram tidak diimpor karena daftar komentar tidak lengkap atau perlu ditinjau.` : '');
      } catch {
        if (request === loadRequest.current) setInstagramSyncError('Sinkronisasi Instagram gagal. Data yang ditampilkan mungkin belum terbaru.');
      }
      const result = await authenticatedJson<{ posts: SocialPostView[]; loyalis: ReportLoyalis[] }>(
        `/api/social-interactions?period=${encodeURIComponent(period)}`,
      );
      if (request !== loadRequest.current) return;
      setPosts(result.posts);
      setLoyalis(result.loyalis);
      setLoadError('');
    } catch (error) {
      if (request !== loadRequest.current) return;
      setLoadError(error instanceof Error ? error.message : 'Data interaksi gagal dimuat.');
    } finally {
      if (request === loadRequest.current) setLoading(false);
    }
  }, [allowed, period]);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  const report = useMemo(
    () => buildInteractionReport({ posts, loyalis, requiredKinds }),
    [posts, loyalis, requiredKinds],
  );

  const loyalisNames = useMemo(
    () => new Map(loyalis.map((person) => [person.id, person.name] as const)),
    [loyalis],
  );

  const thresholdPercent = useMemo(() => {
    const value = Number(threshold.replace(',', '.'));
    return Number.isFinite(value) && value > 0 && value <= 100 ? value : 100;
  }, [threshold]);

  const rows = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return report.rows
      .map((row) => ({ row, status: consistencyStatus(row, thresholdPercent) }))
      .filter(({ row, status }) =>
        (!needle || row.name.toLowerCase().includes(needle)) &&
        (statusFilter === ALL_STATUSES || status === statusFilter));
  }, [report.rows, search, statusFilter, thresholdPercent]);

  const visiblePosts = useMemo(
    () => (platformFilter === ALL_PLATFORMS ? posts : posts.filter((post) => post.platform === platformFilter)),
    [posts, platformFilter],
  );
  const platformName = platformFilter === ALL_PLATFORMS ? 'semua platform' : SOCIAL_PLATFORM_LABELS[platformFilter];
  // Instagram posts count on comments alone, so only the Komentar column applies there.
  const postKinds: readonly InteractionKind[] = platformFilter === 'instagram' ? ['comment'] : INTERACTION_KINDS;

  const consistentCount = useMemo(
    () => report.rows.filter((row) => consistencyStatus(row, thresholdPercent) === 'consistent').length,
    [report.rows, thresholdPercent],
  );

  const toggleKind = (kind: InteractionKind, checked: boolean) => {
    setRequiredKinds((current) => {
      const next = checked ? [...current, kind] : current.filter((item) => item !== kind);
      // At least one kind stays required: a report with none counts nothing.
      return next.length === 0 ? current : INTERACTION_KINDS.filter((item) => next.includes(item));
    });
  };

  const togglePostDetail = (id: string) =>
    setExpandedPosts((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const replacePost = (post: SocialPostView) =>
    setPosts((current) => current.map((item) => (item.id === post.id ? post : item)));

  // ── New post ──────────────────────────────────────────────────────────
  const openNewPost = () => {
    setPostError('');
    setPostEditor({ platform: 'instagram', label: '', url: '', postedOn: today });
  };

  const savePost = async () => {
    if (!postEditor || savingPost) return;
    if (!postEditor.label.trim()) {
      setPostError('Judul postingan wajib diisi.');
      return;
    }
    if (!postEditor.postedOn) {
      setPostError('Tanggal tayang wajib diisi.');
      return;
    }
    setSavingPost(true);
    try {
      const result = await authenticatedJson<{ post: SocialPostView }>('/api/social-interactions/posts', {
        method: 'POST',
        body: JSON.stringify(postEditor),
      });
      const post = result.post;
      if (post.period === period) {
        setPosts((current) => [...current, post].sort((a, b) =>
          a.postedOn.localeCompare(b.postedOn) || a.label.localeCompare(b.label, 'id')));
      } else {
        setPeriod(post.period);
      }
      setPostEditor(null);
      setImportError('');
      setImportDialog({ post, kind: 'like', text: '', fileName: '', result: null });
    } catch (error) {
      setPostError(error instanceof Error ? error.message : 'Postingan gagal disimpan.');
    } finally {
      setSavingPost(false);
    }
  };

  // ── Import ────────────────────────────────────────────────────────────
  const openImport = (post: SocialPostView) => {
    setImportError('');
    const firstMissing = INTERACTION_KINDS.find((kind) => !post.imported[kind]) ?? 'like';
    setImportDialog({ post, kind: firstMissing, text: '', fileName: '', result: null });
  };

  const closeImport = () => {
    if (!importing) setImportDialog(null);
  };

  const readFile = async (file: File | undefined) => {
    if (!file || !importDialog) return;
    if (file.size > MAX_IMPORT_FILE_BYTES) {
      setImportError('Berkas terlalu besar. Pastikan itu daftar akun, bukan berkas lain.');
      return;
    }
    try {
      const text = await file.text();
      setImportError('');
      setImportDialog((current) => (current ? { ...current, text, fileName: file.name, result: null } : current));
    } catch {
      setImportError('Berkas tidak dapat dibaca.');
    }
  };

  const runImport = async () => {
    if (!importDialog || importing) return;
    if (!importDialog.text.trim()) {
      setImportError('Pilih berkas atau tempel daftar akun terlebih dahulu.');
      return;
    }
    setImporting(true);
    try {
      const result = await authenticatedJson<ImportOutcome>(
        `/api/social-interactions/posts/${importDialog.post.id}/interactions`,
        { method: 'PUT', body: JSON.stringify({ kind: importDialog.kind, text: importDialog.text }) },
      );
      replacePost(result.post);
      setImportError('');
      setImportDialog({ post: result.post, kind: result.kind, text: '', fileName: '', result });
    } catch (error) {
      setImportError(error instanceof Error ? error.message : 'Daftar gagal diimpor.');
    } finally {
      setImporting(false);
    }
  };

  // ── Delete ────────────────────────────────────────────────────────────
  const deletePost = async () => {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    try {
      await authenticatedJson(`/api/social-interactions/posts/${deleteTarget.id}`, { method: 'DELETE' });
      const id = deleteTarget.id;
      setPosts((current) => current.filter((item) => item.id !== id));
      setDeleteTarget(null);
      setMessage({ type: 'success', text: 'Postingan dihapus.' });
    } catch (error) {
      setMessage({ type: 'error', text: error instanceof Error ? error.message : 'Postingan gagal dihapus.' });
    } finally {
      setDeleting(false);
    }
  };

  // ── Clear one kind ────────────────────────────────────────────────────
  const clearKind = async () => {
    if (!clearTarget || clearing) return;
    setClearing(true);
    try {
      const result = await authenticatedJson<{ post: SocialPostView }>(
        `/api/social-interactions/posts/${clearTarget.post.id}/interactions?kind=${clearTarget.kind}`,
        { method: 'DELETE' },
      );
      replacePost(result.post);
      setClearTarget(null);
      setMessage({ type: 'success', text: `Daftar ${INTERACTION_KIND_LABELS[clearTarget.kind]} dihapus.` });
    } catch (error) {
      setMessage({ type: 'error', text: error instanceof Error ? error.message : 'Daftar gagal dihapus.' });
    } finally {
      setClearing(false);
    }
  };

  // ── Export ────────────────────────────────────────────────────────────
  const downloadRecap = () => {
    const header = [
      'Nama', 'ID Pegawai', 'Postingan Dihitung', 'Berinteraksi', 'Persen', 'Status',
      ...SOCIAL_PLATFORMS.map((platform) => SOCIAL_PLATFORM_LABELS[platform]),
    ];
    const lines = report.rows.map((row) => [
      row.name,
      row.employeeId,
      row.total,
      row.engaged,
      row.percent,
      STATUS_VIEW[consistencyStatus(row, thresholdPercent)].label,
      ...SOCIAL_PLATFORMS.map((platform) => `${row.byPlatform[platform].engaged}/${row.byPlatform[platform].total}`),
    ]);
    const csv = [header, ...lines].map((line) => line.map(csvCell).join(',')).join('\r\n');
    const blob = new Blob([`﻿${csv}`], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `interaksi-sosmed-${period}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(link.href);
  };

  if (!allowed) {
    return (
      <div className="mx-auto mt-16 max-w-md px-4 text-center text-sm text-slate-500">
        Interaksi Sosmed hanya tersedia untuk Kepala SatKer Loyalis dan Super Admin.
      </div>
    );
  }

  const [periodYear, periodMonth] = period.split('-');
  const years = Array.from(
    { length: Math.max(1, Number(today.slice(0, 4)) - 2026 + 2) },
    (_, index) => String(2026 + index),
  );
  if (!years.includes(periodYear)) years.push(periodYear);
  years.sort();

  const tabs: { key: Tab; label: string; count: number }[] = [
    { key: 'rekap', label: 'Rekap Loyalis', count: report.rows.length },
    { key: 'postingan', label: 'Postingan', count: posts.length },
  ];
  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-50 via-indigo-50/80 to-slate-100 p-4 font-sans selection:bg-indigo-100 relative overflow-hidden text-slate-800 sm:p-8">
      <div className="absolute top-0 right-0 w-[600px] h-[600px] rounded-full bg-indigo-100/40 blur-[120px] pointer-events-none" />
      <div className="absolute bottom-0 left-0 w-[500px] h-[500px] rounded-full bg-purple-100/30 blur-[100px] pointer-events-none" />
      <FloatingSnackbar message={message} onDismiss={() => setMessage(null)} />

      <div className="relative z-10">
        <Card className="bg-white rounded-md shadow-[0_8px_30px_rgb(0,0,0,0.04)] border-none overflow-hidden">
          <div className="p-5 pb-0 sm:p-8 sm:pb-0">
            {instagramSyncError && <p role="alert" className="mb-4 text-sm text-amber-700">{instagramSyncError}</p>}
            <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
              <h1 className="text-3xl font-bold tracking-tight">Interaksi Sosmed</h1>
              <div className="flex flex-wrap items-center gap-2">
                {profile?.role === 'super_admin' && (
                  <Button type="button" variant="outline" disabled={connectingInstagram} onClick={connectInstagram}>
                    {connectingInstagram ? 'Menghubungkan…' : 'Hubungkan Instagram'}
                  </Button>
                )}
                <div className="w-36">
                  <OptionSelect
                    aria-label="Bulan"
                    size="sm"
                    value={periodMonth}
                    onValueChange={(month) => setPeriod(`${periodYear}-${month}`)}
                    options={MONTH_NAMES.map((name, index) => ({
                      value: String(index + 1).padStart(2, '0'),
                      label: name,
                    }))}
                  />
                </div>
                <div className="w-24">
                  <OptionSelect
                    aria-label="Tahun"
                    size="sm"
                    value={periodYear}
                    onValueChange={(year) => setPeriod(`${year}-${periodMonth}`)}
                    options={years.map((year) => ({ value: year, label: year }))}
                  />
                </div>
                <Button
                  type="button"
                  onClick={openNewPost}
                  className="h-auto shrink-0 rounded-sm bg-indigo-600 px-5 py-2.5 text-xs font-semibold text-white shadow-sm shadow-indigo-200 hover:bg-indigo-700"
                >
                  <Plus className="size-4" />
                  Tambah postingan
                </Button>
              </div>
            </div>

            <div className="mb-5 flex flex-wrap items-center gap-x-8 gap-y-3">
              <div role="tablist" aria-label="Tampilan" className="flex bg-slate-100 p-1 rounded-md">
                {tabs.map(({ key, label, count }) => (
                  <button
                    key={key}
                    type="button"
                    role="tab"
                    aria-selected={tab === key}
                    onClick={() => setTab(key)}
                    className={`cursor-pointer px-4 py-1.5 rounded-sm text-xs font-semibold transition-all ${tab === key
                      ? 'bg-white text-indigo-600 shadow-sm font-bold'
                      : 'text-slate-500 hover:text-slate-700'
                      }`}
                  >
                    {label} <span className="tabular-nums opacity-60">{count}</span>
                  </button>
                ))}
              </div>

              {tab === 'rekap' && (
                <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
                  <fieldset className="flex flex-wrap items-center gap-x-4 gap-y-2">
                    <legend className="sr-only">Interaksi yang diwajibkan</legend>
                    <span className="text-xs font-semibold text-slate-500">Wajib (Instagram: Komentar)</span>
                    {INTERACTION_KINDS.map((kind) => (
                      <div key={kind} className="flex items-center gap-2">
                        <Checkbox
                          id={`kind-${kind}`}
                          checked={requiredKinds.includes(kind)}
                          onCheckedChange={(checked) => toggleKind(kind, checked === true)}
                        />
                        <Label htmlFor={`kind-${kind}`} className="cursor-pointer text-xs font-semibold text-slate-700">
                          {INTERACTION_KIND_LABELS[kind]}
                        </Label>
                      </div>
                    ))}
                  </fieldset>
                  <div className="flex items-center gap-2">
                    <Label htmlFor="threshold" className="text-xs font-semibold text-slate-500">
                      Ambang konsisten
                    </Label>
                    <Input
                      id="threshold"
                      inputMode="decimal"
                      value={threshold}
                      onChange={(event) => setThreshold(event.target.value)}
                      className={`${inputClass} h-9 w-20 text-right tabular-nums`}
                    />
                    <span className="text-xs text-slate-500">%</span>
                  </div>
                </div>
              )}
            </div>

            {tab === 'rekap' && (
              <div className="mb-5 flex flex-wrap items-center gap-3">
                <Input
                  aria-label="Cari nama Loyalis"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder="Cari nama Loyalis"
                  className={`${inputClass} w-full sm:w-64`}
                />
                <div className="w-full sm:w-52">
                  <OptionSelect
                    aria-label="Filter status"
                    size="sm"
                    value={statusFilter}
                    onValueChange={setStatusFilter}
                    options={[
                      { value: ALL_STATUSES, label: 'Semua status' },
                      ...(Object.keys(STATUS_VIEW) as ConsistencyStatus[]).map((status) => ({
                        value: status,
                        label: STATUS_VIEW[status].label,
                      })),
                    ]}
                  />
                </div>
                <span className="text-xs text-slate-500 tabular-nums">
                  {consistentCount} dari {report.rows.length} Loyalis konsisten
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="ml-auto"
                  onClick={downloadRecap}
                  disabled={report.rows.length === 0 || report.counted.length === 0}
                >
                  <Download className="size-4" />
                  Unduh rekap
                </Button>
              </div>
            )}

            {tab === 'postingan' && posts.length > 0 && (
              <div className="mb-5 flex flex-wrap items-center gap-3">
                <div className="w-full sm:w-52">
                  <OptionSelect
                    aria-label="Filter platform"
                    size="sm"
                    value={platformFilter}
                    onValueChange={(value) => setPlatformFilter(value as SocialPlatform | typeof ALL_PLATFORMS)}
                    options={[
                      { value: ALL_PLATFORMS, label: 'Semua platform' },
                      ...SOCIAL_PLATFORMS.map((platform) => ({
                        value: platform,
                        label: SOCIAL_PLATFORM_LABELS[platform],
                      })),
                    ]}
                  />
                </div>
                <span className="text-xs text-slate-500 tabular-nums">
                  {visiblePosts.length} dari {posts.length} postingan
                </span>
              </div>
            )}

            {report.incomplete.length > 0 && tab === 'rekap' && (
              <div className="mb-5">
                <Callout
                  tone="warning"
                  action={(
                    <Button type="button" variant="outline" size="sm" onClick={() => setTab('postingan')}>
                      Lihat postingan
                    </Button>
                  )}
                >
                  {report.incomplete.length} postingan belum punya daftar yang diwajibkan dan belum dihitung untuk siapa pun.
                </Callout>
              </div>
            )}
          </div>

          <div className="p-0">
            {loadError ? (
              <div className="px-5 pb-8 sm:px-8">
                <Callout tone="error" action={(
                  <Button type="button" variant="outline" size="sm" onClick={() => void load()}>
                    Coba lagi
                  </Button>
                )}>
                  {loadError}
                </Callout>
              </div>
            ) : loading ? (
              <div className="flex items-center justify-center gap-2 p-20 text-sm text-slate-400">
                <Loader2 className="size-4 animate-spin" /> Memuat data…
              </div>
            ) : tab === 'rekap' ? (
              posts.length === 0 ? (
                <div className="p-20 flex flex-col items-center justify-center text-center text-slate-400">
                  <Share2 className="w-12 h-12 mb-4 opacity-20" />
                  <p>Belum ada postingan di {periodLabel(period)}. Tambahkan postingan lalu impor daftar interaksinya.</p>
                </div>
              ) : report.counted.length === 0 ? (
                <div className="p-20 flex flex-col items-center justify-center text-center text-slate-400">
                  <Share2 className="w-12 h-12 mb-4 opacity-20" />
                  <p>Belum ada postingan yang lengkap. Impor daftar yang diwajibkan pada tab Postingan.</p>
                </div>
              ) : rows.length === 0 ? (
                <div className="p-20 flex flex-col items-center justify-center text-center text-slate-400">
                  <p>Tidak ada Loyalis yang cocok dengan filter.</p>
                </div>
              ) : (
                <Table>
                  <TableHeader className="bg-slate-50/50">
                    <TableRow className="border-slate-100">
                      <TableHead className="font-medium text-slate-500 pl-5 sm:pl-8">Loyalis</TableHead>
                      <TableHead className="font-medium text-slate-500">Interaksi</TableHead>
                      <TableHead className="font-medium text-slate-500">Per platform</TableHead>
                      <TableHead className="font-medium text-slate-500 pr-5 sm:pr-8">Status</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {rows.map(({ row, status }) => {
                      const lacking = missingPlatforms(row);
                      return (
                        <TableRow key={row.employeeId} className="border-slate-100 transition-colors hover:bg-slate-50/50">
                          <TableCell className="py-4 pl-5 sm:pl-8 whitespace-normal">
                            <span className="block font-medium">{row.name}</span>
                            {lacking.length > 0 && (
                              <span className="mt-0.5 block text-xs text-amber-700">
                                Belum mengisi: {lacking.map((platform) => SOCIAL_PLATFORM_LABELS[platform]).join(', ')}
                              </span>
                            )}
                          </TableCell>
                          <TableCell className="py-4 tabular-nums">
                            <span className="font-medium">{row.engaged} dari {row.total}</span>
                            <span className="ml-2 text-xs text-slate-500">{formatPercent(row.percent)}</span>
                          </TableCell>
                          <TableCell className="py-4 text-xs text-slate-600 tabular-nums whitespace-normal">
                            {SOCIAL_PLATFORMS.filter((platform) => row.byPlatform[platform].total > 0)
                              .map((platform) =>
                                `${SOCIAL_PLATFORM_LABELS[platform]} ${row.byPlatform[platform].engaged}/${row.byPlatform[platform].total}`)
                              .join(' · ')}
                          </TableCell>
                          <TableCell className="py-4 pr-5 sm:pr-8">
                            <StatusDot tone={STATUS_VIEW[status].tone}>{STATUS_VIEW[status].label}</StatusDot>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              )
            ) : posts.length === 0 ? (
              <div className="p-20 flex flex-col items-center justify-center text-center text-slate-400">
                <Share2 className="w-12 h-12 mb-4 opacity-20" />
                <p>Belum ada postingan di {periodLabel(period)}.</p>
              </div>
            ) : visiblePosts.length === 0 ? (
              <div className="p-20 flex flex-col items-center justify-center text-center text-slate-400">
                <p>Tidak ada postingan {platformName} di {periodLabel(period)}.</p>
              </div>
            ) : (
              <Table>
                <TableHeader className="bg-slate-50/50">
                  <TableRow className="border-slate-100">
                    <TableHead className="font-medium text-slate-500 pl-5 sm:pl-8">Postingan</TableHead>
                    {postKinds.map((kind) => (
                      <TableHead key={kind} className="font-medium text-slate-500">
                        {INTERACTION_KIND_LABELS[kind]}
                      </TableHead>
                    ))}
                    <TableHead className="font-medium text-slate-500 text-right pr-5 sm:pr-8">Aksi</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {visiblePosts.map((post) => (
                    <Fragment key={post.id}>
                    <TableRow className="border-slate-100 transition-colors hover:bg-slate-50/50">
                      <TableCell className="py-4 pl-5 sm:pl-8 whitespace-normal min-w-[220px] max-w-[360px]">
                        {post.url ? (
                          <a
                            href={post.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="block font-medium break-words text-indigo-700 hover:underline"
                          >
                            {post.label}
                          </a>
                        ) : (
                          <span className="block font-medium break-words">{post.label}</span>
                        )}
                        <span className="mt-0.5 block text-xs text-slate-500">
                          {SOCIAL_PLATFORM_LABELS[post.platform]} · {formatPostDate(post.postedOn)}
                        </span>
                      </TableCell>
                      {postKinds.map((kind) => {
                        const imported = post.imported[kind];
                        return (
                          <TableCell key={kind} className="py-4 text-xs tabular-nums whitespace-normal">
                            {imported ? (
                              <>
                                <span className="block font-medium text-slate-800">
                                  {imported.employeeIds.length} Loyalis
                                </span>
                                <span className="block text-slate-500">
                                  dari {imported.accounts} akun
                                </span>
                              </>
                            ) : (
                              <span className="text-slate-400">Belum diimpor</span>
                            )}
                          </TableCell>
                        );
                      })}
                      <TableCell className="py-4 pr-5 text-right sm:pr-8">
                        <div className="flex items-center justify-end gap-2">
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            aria-expanded={expandedPosts.has(post.id)}
                            onClick={() => togglePostDetail(post.id)}
                          >
                            {expandedPosts.has(post.id) ? <ChevronUp className="size-4" /> : <ChevronDown className="size-4" />}
                            Lihat detail
                          </Button>
                          <Button type="button" variant="outline" size="sm" onClick={() => openImport(post)}>
                            <Upload className="size-4" />
                            Impor daftar
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            aria-label={`Hapus ${post.label}`}
                            title="Hapus postingan"
                            className="text-red-600 hover:bg-red-50 hover:text-red-700"
                            onClick={() => setDeleteTarget(post)}
                          >
                            <Trash2 className="size-4" />
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                    {expandedPosts.has(post.id) && (
                      <TableRow className="border-slate-100 bg-slate-50/40 hover:bg-slate-50/40">
                        <TableCell colSpan={postKinds.length + 2} className="whitespace-normal py-4 pl-5 pr-5 sm:pl-8 sm:pr-8">
                          <PostInteractionDetail post={post} names={loyalisNames} onClear={(kind) => setClearTarget({ post, kind })} />
                        </TableCell>
                      </TableRow>
                    )}
                    </Fragment>
                  ))}
                </TableBody>
              </Table>
            )}
          </div>
        </Card>
      </div>

      <Dialog open={!!postEditor} onOpenChange={(open) => { if (!open && !savingPost) setPostEditor(null); }}>
        <DialogContent className="max-h-[90vh] overflow-y-auto rounded-md border-none bg-white shadow-2xl sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="text-xl font-bold tracking-tight text-slate-900">Tambah Postingan</DialogTitle>
          </DialogHeader>
          {postEditor && (
            <form
              className="space-y-4"
              noValidate
              onSubmit={(event) => {
                event.preventDefault();
                void savePost();
              }}
            >
              <Field label="Platform" htmlFor="post-platform" required>
                <OptionSelect
                  id="post-platform"
                  value={postEditor.platform}
                  onValueChange={(value) => setPostEditor({ ...postEditor, platform: value as SocialPlatform })}
                  options={SOCIAL_PLATFORMS.map((platform) => ({
                    value: platform,
                    label: SOCIAL_PLATFORM_LABELS[platform],
                  }))}
                />
              </Field>
              <Field label="Judul" htmlFor="post-label" required>
                <Input
                  id="post-label"
                  value={postEditor.label}
                  maxLength={MAX_POST_LABEL_LENGTH}
                  placeholder="Contoh: Wisuda Periode November"
                  onChange={(event) => setPostEditor({ ...postEditor, label: event.target.value })}
                  className={inputClass}
                />
              </Field>
              <Field label="Tanggal Tayang" htmlFor="post-date" required>
                <Input
                  id="post-date"
                  type="date"
                  value={postEditor.postedOn}
                  max={today}
                  onChange={(event) => setPostEditor({ ...postEditor, postedOn: event.target.value })}
                  className={inputClass}
                />
              </Field>
              <Field label="Tautan" htmlFor="post-url" hint="Boleh dikosongkan.">
                <Input
                  id="post-url"
                  type="url"
                  value={postEditor.url}
                  placeholder="https://"
                  onChange={(event) => setPostEditor({ ...postEditor, url: event.target.value })}
                  className={inputClass}
                />
              </Field>
              {postError && <p role="alert" className="text-sm text-red-600">{postError}</p>}
              <DialogFooter className="rounded-b-md">
                <Button
                  type="button"
                  variant="outline"
                  className="rounded-sm"
                  onClick={() => setPostEditor(null)}
                  disabled={savingPost}
                >
                  Batal
                </Button>
                <Button
                  type="submit"
                  className="rounded-sm bg-indigo-600 px-6 font-bold text-white shadow-sm shadow-indigo-200 hover:bg-indigo-700"
                  disabled={savingPost}
                >
                  {savingPost && <Loader2 className="animate-spin" />}
                  Simpan
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={!!importDialog} onOpenChange={(open) => { if (!open) closeImport(); }}>
        <DialogContent className="max-h-[90vh] overflow-y-auto rounded-md border-none bg-white shadow-2xl sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="text-xl font-bold tracking-tight text-slate-900">Impor Daftar Interaksi</DialogTitle>
          </DialogHeader>
          {importDialog && (
            <form
              className="space-y-4"
              noValidate
              onSubmit={(event) => {
                event.preventDefault();
                void runImport();
              }}
            >
              <div className="text-sm">
                <span className="block font-medium break-words">{importDialog.post.label}</span>
                <span className="block text-xs text-slate-500">
                  {SOCIAL_PLATFORM_LABELS[importDialog.post.platform]} · {formatPostDate(importDialog.post.postedOn)}
                </span>
              </div>

              <Field
                label="Jenis Interaksi"
                htmlFor="import-kind"
                hint="Mengimpor jenis yang sama lagi akan menggantikan daftar sebelumnya."
              >
                <OptionSelect
                  id="import-kind"
                  value={importDialog.kind}
                  onValueChange={(value) =>
                    setImportDialog({ ...importDialog, kind: value as InteractionKind, result: null })}
                  options={INTERACTION_KINDS.map((kind) => ({
                    value: kind,
                    label: importDialog.post.imported[kind]
                      ? `${INTERACTION_KIND_LABELS[kind]} (sudah diimpor)`
                      : INTERACTION_KIND_LABELS[kind],
                  }))}
                />
              </Field>

              <Field
                label="Daftar Akun"
                htmlFor="import-text"
                hint="Berkas CSV dengan kolom handle atau username, atau tempel satu akun per baris."
                action={(
                  <button
                    type="button"
                    onClick={() => fileInput.current?.click()}
                    className="cursor-pointer text-xs font-semibold text-indigo-600 hover:underline"
                  >
                    Pilih berkas
                  </button>
                )}
              >
                <input
                  ref={fileInput}
                  type="file"
                  accept=".csv,.txt,text/csv,text/plain"
                  className="sr-only"
                  tabIndex={-1}
                  onChange={(event) => {
                    void readFile(event.target.files?.[0]);
                    event.target.value = '';
                  }}
                />
                <textarea
                  id="import-text"
                  rows={6}
                  value={importDialog.text}
                  onChange={(event) =>
                    setImportDialog({ ...importDialog, text: event.target.value, fileName: '', result: null })}
                  className="w-full rounded-sm border border-slate-200 p-3 font-mono text-xs text-slate-900 transition-all hover:border-indigo-300 focus:border-indigo-500 focus:outline-none focus:ring-4 focus:ring-indigo-100"
                />
                {importDialog.fileName && (
                  <p className="text-xs text-slate-500">Berkas: {importDialog.fileName}</p>
                )}
              </Field>

              {importError && <p role="alert" className="text-sm text-red-600">{importError}</p>}

              {importDialog.result && (
                <div className="space-y-2 rounded-sm border border-slate-200 bg-slate-50 p-3 text-sm">
                  <p className="font-medium text-slate-900">
                    {INTERACTION_KIND_LABELS[importDialog.result.kind]}: {importDialog.result.matched} Loyalis cocok
                    dari {importDialog.result.accounts} akun
                  </p>
                  {importDialog.result.unmatchedCount > 0 && (
                    <details className="text-xs text-slate-600">
                      <summary className="cursor-pointer">
                        {importDialog.result.unmatchedCount} akun tidak cocok dengan handle terdaftar
                      </summary>
                      <p className="mt-1 break-words font-mono">
                        {importDialog.result.unmatched.join(', ')}
                        {importDialog.result.unmatchedCount > importDialog.result.unmatched.length ? ', …' : ''}
                      </p>
                    </details>
                  )}
                  {importDialog.result.ambiguous.length > 0 && (
                    <Callout tone="warning">
                      Handle ini didaftarkan oleh lebih dari satu Loyalis, jadi tidak dihitung untuk siapa pun:{' '}
                      <span className="font-mono">{importDialog.result.ambiguous.join(', ')}</span>
                    </Callout>
                  )}
                </div>
              )}

              <DialogFooter className="rounded-b-md">
                <Button type="button" variant="outline" className="rounded-sm" onClick={closeImport} disabled={importing}>
                  {importDialog.result ? 'Selesai' : 'Batal'}
                </Button>
                <Button
                  type="submit"
                  className="rounded-sm bg-indigo-600 px-6 font-bold text-white shadow-sm shadow-indigo-200 hover:bg-indigo-700"
                  disabled={importing || !importDialog.text.trim()}
                >
                  {importing && <Loader2 className="animate-spin" />}
                  Impor
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={!!clearTarget}
        onOpenChange={(open) => { if (!open && !clearing) setClearTarget(null); }}
        title="Hapus daftar ini?"
        description={clearTarget
          ? `Daftar ${INTERACTION_KIND_LABELS[clearTarget.kind]} untuk “${clearTarget.post.label}” akan dihapus. Rekap ikut berubah. Daftar bisa diimpor ulang.`
          : ''}
        confirmLabel="Hapus daftar"
        destructive
        loading={clearing}
        onConfirm={() => void clearKind()}
      />
      <ConfirmDialog
        open={!!deleteTarget}
        onOpenChange={(open) => { if (!open && !deleting) setDeleteTarget(null); }}
        title="Hapus postingan?"
        description={deleteTarget
          ? `“${deleteTarget.label}” dan semua daftar interaksi yang sudah diimpor akan dihapus. Rekap bulan ini ikut berubah.`
          : ''}
        confirmLabel="Hapus"
        destructive
        loading={deleting}
        onConfirm={() => void deletePost()}
      />
    </div>
  );
}
