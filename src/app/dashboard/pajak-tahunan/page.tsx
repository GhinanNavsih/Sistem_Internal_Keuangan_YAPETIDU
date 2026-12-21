"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { ChevronDown, ChevronUp, Download, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { Card } from '@/components/ui/card';
import { DetailList, DetailRow } from '@/components/ui/detail-list';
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
import {
  BPA1_IDENTITY_OUTCOME_LABELS,
  BPA1_PENDING_LABELS,
  summarizeBpa1Rows,
  type Bpa1IdentityIssue,
  type Bpa1Report,
  type Bpa1Row,
} from '@/lib/payroll/bpa1';
import { bpa1RowProblems, generateBpa1Xml, resolveBpa1Withholder } from '@/lib/payroll/bpa1Export';
import {
  DEFAULT_NAMA_PEMOTONG,
  DEFAULT_NITKU_PEMOTONG,
  DEFAULT_NPWP_PEMOTONG,
} from '@/lib/payroll/coretaxExport';
import { canExportAnnualTaxReport } from '@/lib/payroll/roles';
import { generateBpa1Xlsx } from '@/utils/generateBpa1Xlsx';

const FIRST_TAX_YEAR = 2026;
const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];

// The monthly Coretax export keeps the same withholder, so both read one place.
const STORAGE_KEYS = {
  npwp: 'coretax_withholder_npwp',
  name: 'coretax_withholder_name',
  nitku: 'coretax_withholder_nitku',
} as const;
const LEGACY_PLACEHOLDER = '0000000000000000';

const DEFAULT_WITHHOLDER = {
  npwp: DEFAULT_NPWP_PEMOTONG,
  nitku: DEFAULT_NITKU_PEMOTONG,
  name: DEFAULT_NAMA_PEMOTONG,
};

const IDENTITY_TONE: Record<Bpa1IdentityIssue['outcome'], StatusTone> = {
  blocked: 'danger',
  npwp_only: 'warning',
  npwp_format: 'warning',
};

type Tab = 'ready' | 'pending' | 'identity';

function todayInJakarta(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(new Date());
}

/** January to March still belong to the tax year that just closed: its BPA1 is filed then. */
function defaultTaxYear(): number {
  const [year, month] = todayInJakarta().split('-').map(Number);
  return Math.max(FIRST_TAX_YEAR, month <= 3 ? year - 1 : year);
}

// A no-break space keeps "Rp" on the same line as the figure.
const rupiah = (value: number) =>
  `${value < 0 ? '−' : ''}Rp\u00A0${Math.abs(Math.round(value)).toLocaleString('id-ID')}`;

function monthsLabel(row: Pick<Bpa1Row, 'monthStart' | 'monthEnd' | 'taxYear'>): string {
  const { monthStart, monthEnd, taxYear } = row;
  return monthStart === monthEnd
    ? `${MONTH_SHORT[monthEnd - 1]} ${taxYear}`
    : `${MONTH_SHORT[monthStart - 1]}–${MONTH_SHORT[monthEnd - 1]} ${taxYear}`;
}

function balanceLabel(balance: number): string {
  if (balance > 0) return `Kurang ${rupiah(balance)}`;
  if (balance < 0) return `Lebih ${rupiah(-balance)}`;
  return 'Sesuai';
}

function saveFile(content: BlobPart, type: string, filename: string): void {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

function EmptyState({ children }: { children: React.ReactNode }) {
  return <div className="p-16 text-center text-sm text-slate-500">{children}</div>;
}

export default function AnnualTaxReportPage() {
  const { profile: rawProfile, activeProfile } = useAuth();
  const profile = activeProfile || rawProfile;
  const allowed = canExportAnnualTaxReport(profile?.role);

  const [year, setYear] = useState(defaultTaxYear);
  const [report, setReport] = useState<Bpa1Report | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [tab, setTab] = useState<Tab | null>(null);
  const [detail, setDetail] = useState<Bpa1Row | null>(null);
  const [message, setMessage] = useState<SnackbarMessage | null>(null);
  const [withholder, setWithholder] = useState(DEFAULT_WITHHOLDER);
  const [editingWithholder, setEditingWithholder] = useState(false);
  // Focus the dialog itself, not its footer button, so it opens at the top with the warnings in view.
  const detailDialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      const saved = (key: string, fallback: string) => {
        const value = localStorage.getItem(key);
        return value && value !== LEGACY_PLACEHOLDER ? value : fallback;
      };
      setWithholder({
        npwp: saved(STORAGE_KEYS.npwp, DEFAULT_WITHHOLDER.npwp),
        nitku: saved(STORAGE_KEYS.nitku, DEFAULT_WITHHOLDER.nitku),
        name: saved(STORAGE_KEYS.name, DEFAULT_WITHHOLDER.name),
      });
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  const changeWithholder = (field: keyof typeof STORAGE_KEYS, value: string) => {
    setWithholder((current) => ({ ...current, [field]: value }));
    localStorage.setItem(STORAGE_KEYS[field], value);
  };

  const loadRequest = useRef(0);
  const load = useCallback(async () => {
    if (!allowed) return;
    const request = ++loadRequest.current;
    setLoading(true);
    try {
      const result = await authenticatedJson<{ report: Bpa1Report }>(`/api/payroll/bpa1?year=${year}`);
      if (request !== loadRequest.current) return;
      setReport(result.report);
      setLoadError('');
    } catch (error) {
      if (request !== loadRequest.current) return;
      setReport(null);
      setLoadError(error instanceof Error ? error.message : 'Data pajak tahunan gagal dimuat.');
    } finally {
      if (request === loadRequest.current) setLoading(false);
    }
  }, [allowed, year]);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  const { exportable, rejected } = useMemo(() => {
    const checked = (report?.rows ?? []).map((row) => ({ row, problems: bpa1RowProblems(row) }));
    return {
      exportable: checked.filter(({ problems }) => problems.length === 0).map(({ row }) => row),
      rejected: checked.filter(({ problems }) => problems.length > 0),
    };
  }, [report]);
  const totals = useMemo(() => summarizeBpa1Rows(exportable), [exportable]);
  const withholderResult = useMemo(() => resolveBpa1Withholder(withholder), [withholder]);
  const readyWithholder = withholderResult.withholder;
  const canDownload = exportable.length > 0 && !!readyWithholder;

  if (!allowed) {
    return (
      <div className="mx-auto mt-16 max-w-md px-4 text-center text-sm text-slate-500">
        Pajak Tahunan hanya tersedia untuk Super Admin dan Badan Keuangan.
      </div>
    );
  }

  const downloadXml = () => {
    if (!canDownload || !readyWithholder) return;
    saveFile(generateBpa1Xml(readyWithholder, exportable), 'application/xml;charset=utf-8', `BPA1_Tahun_Pajak_${year}.xml`);
    setMessage({ type: 'success', text: `XML BPA1 untuk ${exportable.length} pegawai diunduh.` });
  };

  const downloadExcel = () => {
    if (!canDownload || !readyWithholder || !report) return;
    generateBpa1Xlsx({
      report: { ...report, rows: exportable, totals },
      withholder: readyWithholder,
    });
    setMessage({ type: 'success', text: `Excel BPA1 untuk ${exportable.length} pegawai diunduh.` });
  };

  const currentYear = Math.max(Number(todayInJakarta().slice(0, 4)), defaultTaxYear());
  const years = Array.from({ length: currentYear - FIRST_TAX_YEAR + 1 }, (_, index) => String(FIRST_TAX_YEAR + index));
  if (!years.includes(String(year))) years.push(String(year));

  const identityIssues = report?.identity.issues ?? [];
  const activeTab: Tab = tab ?? (exportable.length ? 'ready' : report?.pending.length ? 'pending' : 'identity');
  const tabs: { key: Tab; label: string; count: number }[] = [
    { key: 'ready', label: 'Siap diekspor', count: exportable.length },
    { key: 'pending', label: 'Belum siap', count: report?.pending.length ?? 0 },
    { key: 'identity', label: 'NIK dan NPWP', count: identityIssues.length },
  ];

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-50 via-indigo-50/80 to-slate-100 p-4 font-sans selection:bg-indigo-100 relative overflow-hidden text-slate-800 sm:p-8">
      <FloatingSnackbar message={message} onDismiss={() => setMessage(null)} />

      <div className="relative z-10">
        <Card className="bg-white rounded-md shadow-[0_8px_30px_rgb(0,0,0,0.04)] border-none overflow-hidden">
          <div className="space-y-5 p-5 pb-0 sm:p-8 sm:pb-0">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <h1 className="text-3xl font-bold tracking-tight">Pajak Tahunan</h1>
              <div className="flex flex-wrap items-center gap-2">
                <div className="w-28">
                  <OptionSelect
                    aria-label="Tahun Pajak"
                    size="sm"
                    value={String(year)}
                    onValueChange={(value) => { setYear(Number(value)); setTab(null); }}
                    options={years.map((value) => ({ value, label: value }))}
                  />
                </div>
                <Button type="button" variant="outline" disabled={!canDownload} onClick={downloadExcel}>
                  <Download className="size-4" />
                  Unduh Excel
                </Button>
                <Button type="button" variant="accent" disabled={!canDownload} onClick={downloadXml}>
                  <Download className="size-4" />
                  Unduh XML
                </Button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-slate-500">
              <span>
                Pemotong: <span className="text-slate-900">{withholder.name || '—'}</span> · NPWP {withholder.npwp || '—'}
              </span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-expanded={editingWithholder}
                onClick={() => setEditingWithholder((open) => !open)}
              >
                {editingWithholder ? 'Tutup' : 'Ubah'}
                {editingWithholder ? <ChevronUp className="size-3.5" /> : <ChevronDown className="size-3.5" />}
              </Button>
            </div>

            {editingWithholder && (
              <div className="grid gap-4 sm:grid-cols-3">
                <Field label="Nama Pemotong" htmlFor="withholder-name">
                  <Input id="withholder-name" value={withholder.name} onChange={(event) => changeWithholder('name', event.target.value)} />
                </Field>
                <Field label="NPWP Pemotong" htmlFor="withholder-npwp" hint="15 atau 16 digit; harus sama dengan NPWP yang masuk ke Coretax.">
                  <Input id="withholder-npwp" inputMode="numeric" value={withholder.npwp} onChange={(event) => changeWithholder('npwp', event.target.value)} />
                </Field>
                <Field label="NITKU Pemotong" htmlFor="withholder-nitku" hint="22 digit. Kosongkan untuk memakai NPWP + 000000.">
                  <Input id="withholder-nitku" inputMode="numeric" value={withholder.nitku} onChange={(event) => changeWithholder('nitku', event.target.value)} />
                </Field>
              </div>
            )}

            {!readyWithholder && (
              <Callout tone="error">{withholderResult.problems.join(' ')}</Callout>
            )}
            {loadError && (
              <Callout tone="error" action={<Button type="button" variant="outline" size="sm" onClick={() => void load()}>Coba lagi</Button>}>
                {loadError}
              </Callout>
            )}
            {rejected.length > 0 && (
              <Callout tone="error">
                {rejected.length} pegawai tidak lolos pemeriksaan format Coretax dan tidak ikut diunduh:{' '}
                {rejected.slice(0, 3).map(({ row, problems }) => `${row.name} (${problems.join(' ')})`).join('; ')}
                {rejected.length > 3 && `; dan ${rejected.length - 3} lainnya`}
              </Callout>
            )}
            {exportable.length > 0 && (
              <Callout tone="info">
                Coretax mengambil PPh 21 yang sudah dipotong dari BPMP bulanan yang terbit. Pastikan BPMP semua masa pajak sebelum masa terakhir sudah diunggah sebelum BPA1 diimpor.
              </Callout>
            )}

            {exportable.length > 0 && (
              <dl className="grid grid-cols-2 gap-x-8 gap-y-3 sm:grid-cols-4">
                {[
                  ['Bruto Setahun', rupiah(totals.grossTotal)],
                  ['PPh 21 Setahun', rupiah(totals.annualTax)],
                  ['Sudah Dipotong', rupiah(totals.withheldBefore)],
                  [totals.finalBalance < 0 ? 'Lebih Potong' : 'Kurang Potong', rupiah(Math.abs(totals.finalBalance))],
                ].map(([label, value]) => (
                  <div key={label}>
                    <dt className="text-xs text-slate-500">{label}</dt>
                    <dd className="text-lg font-semibold tabular-nums text-slate-900">{value}</dd>
                  </div>
                ))}
              </dl>
            )}

            <div role="tablist" aria-label="Tampilan" className="flex w-fit bg-slate-100 p-1 rounded-md">
              {tabs.map(({ key, label, count }) => (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={activeTab === key}
                  onClick={() => setTab(key)}
                  className={`cursor-pointer px-4 py-1.5 rounded-sm text-xs font-semibold transition-all ${activeTab === key
                    ? 'bg-white text-indigo-600 shadow-sm font-bold'
                    : 'text-slate-500 hover:text-slate-700'
                    }`}
                >
                  {label} <span className="tabular-nums opacity-60">{count}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="mt-4 overflow-x-auto">
            {loading && !report ? (
              <EmptyState>
                <Loader2 className="mx-auto mb-2 size-5 animate-spin" />
                Memuat…
              </EmptyState>
            ) : activeTab === 'ready' ? (
              exportable.length === 0 ? (
                <EmptyState>
                  Belum ada slip masa pajak terakhir yang terkunci untuk tahun pajak {year}. Slip Desember, atau bulan keluar pegawai, tampil di sini setelah dikunci.
                </EmptyState>
              ) : (
                <Table>
                  <TableHeader className="bg-slate-50/50">
                    <TableRow className="border-slate-100">
                      <TableHead className="font-medium text-slate-500 pl-5 sm:pl-8 min-w-[200px]">Pegawai</TableHead>
                      <TableHead className="font-medium text-slate-500">Masa pajak</TableHead>
                      <TableHead className="font-medium text-slate-500 text-right">Bruto setahun</TableHead>
                      <TableHead className="font-medium text-slate-500 text-right">PPh 21 setahun</TableHead>
                      <TableHead className="font-medium text-slate-500 pr-5 sm:pr-8">Status</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {exportable.map((row) => (
                      <TableRow key={row.employeeId} className="border-slate-100 transition-colors hover:bg-slate-50/50">
                        <TableCell className="py-4 pl-5 sm:pl-8 whitespace-normal">
                          <button
                            type="button"
                            onClick={() => setDetail(row)}
                            className="cursor-pointer text-left font-medium text-slate-900 hover:text-indigo-600 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-500"
                          >
                            {row.name}
                          </button>
                          <span className="mt-0.5 block text-xs text-slate-500">{row.position}</span>
                        </TableCell>
                        <TableCell className="py-4 tabular-nums">
                          {monthsLabel(row)}
                          <span className="mt-0.5 block text-xs text-slate-500">
                            {row.status === 'FullYear' ? 'Setahun penuh' : 'Sebagian tahun'}
                          </span>
                        </TableCell>
                        <TableCell className="py-4 text-right tabular-nums">{rupiah(row.grossTotal)}</TableCell>
                        <TableCell className="py-4 text-right tabular-nums">
                          {rupiah(row.annualTax)}
                          <span className="mt-0.5 block text-xs text-slate-500">{balanceLabel(row.finalBalance)}</span>
                        </TableCell>
                        <TableCell className="py-4 pr-5 sm:pr-8 whitespace-normal">
                          <StatusDot tone={row.warnings.length ? 'warning' : 'success'}>
                            {row.warnings.length ? 'Periksa' : 'Siap'}
                          </StatusDot>
                          {row.warnings.length > 0 && (
                            <span className="mt-0.5 block text-xs text-amber-700">
                              {row.warnings.length} catatan
                            </span>
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )
            ) : activeTab === 'pending' ? (
              !report || report.pending.length === 0 ? (
                <EmptyState>Semua pegawai dengan slip masa pajak terakhir sudah siap diekspor.</EmptyState>
              ) : (
                <Table>
                  <TableHeader className="bg-slate-50/50">
                    <TableRow className="border-slate-100">
                      <TableHead className="font-medium text-slate-500 pl-5 sm:pl-8">Pegawai</TableHead>
                      <TableHead className="font-medium text-slate-500">Slip</TableHead>
                      <TableHead className="font-medium text-slate-500 pr-5 sm:pr-8">Yang perlu dilengkapi</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {report.pending.map((entry) => (
                      <TableRow key={entry.employeeId} className="border-slate-100">
                        <TableCell className="py-4 pl-5 sm:pl-8 font-medium text-slate-900 whitespace-normal">{entry.name}</TableCell>
                        <TableCell className="py-4 tabular-nums">
                          {MONTH_SHORT[Number(entry.period.slice(5, 7)) - 1]} {entry.period.slice(0, 4)}
                        </TableCell>
                        <TableCell className="py-4 pr-5 sm:pr-8 whitespace-normal">
                          <StatusDot tone="warning">{BPA1_PENDING_LABELS[entry.reason]}</StatusDot>
                          <span className="mt-0.5 block max-w-md text-xs text-slate-500">{entry.message}</span>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )
            ) : (
              <div>
                <div className="flex flex-wrap items-center justify-between gap-2 px-5 pb-3 text-sm text-slate-600 sm:px-8">
                  <span className="tabular-nums">
                    NIK 16 digit: {report?.identity.nikReady ?? 0} dari {report?.identity.active ?? 0} Loyalis aktif · NPWP terisi: {report?.identity.npwpFilled ?? 0}
                  </span>
                  <Link href="/dashboard/employees" className="text-indigo-600 hover:underline">Buka Data Pegawai</Link>
                </div>
                {identityIssues.length === 0 ? (
                  <EmptyState>Semua Loyalis aktif punya NIK 16 digit dan NPWP yang sesuai format.</EmptyState>
                ) : (
                  <Table>
                    <TableHeader className="bg-slate-50/50">
                      <TableRow className="border-slate-100">
                        <TableHead className="font-medium text-slate-500 pl-5 sm:pl-8">Pegawai</TableHead>
                        <TableHead className="font-medium text-slate-500">Hasil</TableHead>
                        <TableHead className="font-medium text-slate-500 pr-5 sm:pr-8">Yang perlu diperbaiki</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {identityIssues.map((issue) => (
                        <TableRow key={issue.employeeId} className="border-slate-100">
                          <TableCell className="py-4 pl-5 sm:pl-8 font-medium text-slate-900 whitespace-normal">{issue.name}</TableCell>
                          <TableCell className="py-4">
                            <StatusDot tone={IDENTITY_TONE[issue.outcome]}>{BPA1_IDENTITY_OUTCOME_LABELS[issue.outcome]}</StatusDot>
                          </TableCell>
                          <TableCell className="py-4 pr-5 sm:pr-8 text-sm text-slate-600 whitespace-normal">
                            {issue.problems.join('; ')}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}
              </div>
            )}
          </div>
          <div className="h-4" />
        </Card>
      </div>

      <Dialog open={!!detail} onOpenChange={(open) => { if (!open) setDetail(null); }}>
        <DialogContent
          ref={detailDialogRef}
          initialFocus={detailDialogRef}
          className="max-h-[90vh] overflow-y-auto rounded-md border-none bg-white shadow-2xl sm:max-w-lg"
        >
          {detail && (
            <>
              <DialogHeader>
                <DialogTitle className="text-xl font-bold tracking-tight text-slate-900">{detail.name}</DialogTitle>
              </DialogHeader>
              <div className="space-y-5">
                {detail.warnings.map((warning) => (
                  <Callout key={warning.code} tone="warning">{warning.message}</Callout>
                ))}
                <section className="space-y-1">
                  <h2 className="text-sm font-semibold text-slate-900">Penghasilan Setahun</h2>
                  <DetailList>
                    <DetailRow label="Gaji">{rupiah(detail.salary)}</DetailRow>
                    <DetailRow label="Tunjangan lainnya / lembur">{rupiah(detail.otherBenefit)}</DetailRow>
                    <DetailRow label="Honorarium">{rupiah(detail.honorarium)}</DetailRow>
                    <DetailRow label="Asuransi">{rupiah(detail.insurance)}</DetailRow>
                    <DetailRow label="Tantiem, bonus, THR">{rupiah(detail.bonus)}</DetailRow>
                    <DetailRow label="Bruto setahun" emphasis>{rupiah(detail.grossTotal)}</DetailRow>
                  </DetailList>
                </section>
                <section className="space-y-1">
                  <h2 className="text-sm font-semibold text-slate-900">Perhitungan SAKU</h2>
                  <DetailList>
                    <DetailRow label="Biaya jabatan">{rupiah(detail.occupationalExpense)}</DetailRow>
                    <DetailRow label="Iuran pensiun / JHT">{rupiah(detail.pensionContribution)}</DetailRow>
                    <DetailRow label="Zakat">{rupiah(detail.zakat)}</DetailRow>
                    <DetailRow label="Penghasilan kena pajak">{rupiah(detail.taxableIncome)}</DetailRow>
                    <DetailRow label="PPh 21 setahun">{rupiah(detail.annualTax)}</DetailRow>
                    <DetailRow label="Sudah dipotong sebelumnya">{rupiah(detail.withheldBefore)}</DetailRow>
                    <DetailRow label={detail.finalBalance < 0 ? 'Lebih potong' : 'Kurang potong'}>
                      {rupiah(Math.abs(detail.finalBalance))}
                    </DetailRow>
                    <DetailRow label="Dipotong di slip final">{rupiah(detail.slipFinalTax)}</DetailRow>
                  </DetailList>
                </section>
                <section className="space-y-1">
                  <h2 className="text-sm font-semibold text-slate-900">Data BPA1</h2>
                  <DetailList>
                    <DetailRow label={detail.tinSource === 'nik' ? 'NIK' : 'NPWP (pengganti NIK)'}>{detail.tin}</DetailRow>
                    <DetailRow label="Status PTKP">{detail.ptkpStatus}</DetailRow>
                    <DetailRow label="Masa pajak">{monthsLabel(detail)}</DetailRow>
                    <DetailRow label="Status bukti potong">{detail.status === 'FullYear' ? 'Setahun penuh' : 'Sebagian tahun'}</DetailRow>
                    <DetailRow label="Posisi">{detail.position}</DetailRow>
                  </DetailList>
                </section>
              </div>
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setDetail(null)}>Tutup</Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
