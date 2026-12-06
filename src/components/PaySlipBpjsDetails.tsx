'use client';

import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  bpjsContributionRows,
  bpjsPeriodLabel,
  EMPTY_BPJS_SELECTION,
  type BpjsContributionDetails,
  type BpjsContributionRequest,
  type BpjsContributionReview,
  type BpjsVerificationSelection,
  type VerifiedBpjsContributions,
} from '@/lib/payroll/bpjsContributionDetails';

export function BpjsContributionRows({ details }: { details: BpjsContributionDetails }) {
  return (
    <dl className="mt-2 divide-y divide-slate-200">
      {bpjsContributionRows(details).map(({ label, value }) => (
        <div key={label} className="flex items-baseline justify-between gap-3 py-1.5">
          <dt className="text-slate-600">{label}</dt>
          <dd className="shrink-0 text-right font-medium text-slate-800 tabular-nums">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function VerifiedBpjsSection({ details }: { details: VerifiedBpjsContributions }) {
  return (
    <section aria-label="Rincian Iuran BPJS" className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs">
      <h4 className="font-semibold text-slate-800">Rincian Iuran BPJS</h4>
      <p className="mt-1 text-slate-600">Terverifikasi untuk {bpjsPeriodLabel(details.period)}.</p>
      <BpjsContributionRows details={details} />
    </section>
  );
}

interface Props extends BpjsContributionRequest {
  loadDetails: (request: BpjsContributionRequest, signal: AbortSignal) => Promise<BpjsContributionReview>;
  verifyDetails: (
    request: BpjsContributionRequest, revision: string, selection: BpjsVerificationSelection,
  ) => Promise<BpjsContributionReview>;
}

export default function PaySlipBpjsDetails({ employeeId, period, collar, loadDetails, verifyDetails }: Props) {
  const [review, setReview] = useState<BpjsContributionReview>();
  const [selection, setSelection] = useState(EMPTY_BPJS_SELECTION);
  const [loadError, setLoadError] = useState(false);
  const [reload, setReload] = useState(0);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    loadDetails({ employeeId, period, collar }, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        setReview(result);
        setSelection(result.selection);
      })
      .catch(() => {
        if (!controller.signal.aborted) setLoadError(true);
      });
    return () => controller.abort();
  }, [employeeId, period, collar, loadDetails, reload]);

  async function verify() {
    if (!review?.revision || saving) return;
    setSaving(true);
    setMessage('');
    try {
      const result = await verifyDetails({ employeeId, period, collar }, review.revision, selection);
      setReview(result);
      setSelection(result.selection);
      setMessage('Verifikasi iuran disimpan.');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Verifikasi belum tersimpan.');
    } finally {
      setSaving(false);
    }
  }

  const source = review?.source;
  const healthTotalAvailable = source?.healthTotal != null;
  const changed = review && (
    selection.employment !== review.selection.employment ||
    selection.health !== review.selection.health ||
    selection.jkp !== review.selection.jkp
  );

  return (
    <section aria-label="Rincian Iuran BPJS" className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs">
      <h4 className="font-semibold text-slate-800">Rincian Iuran BPJS</h4>
      {source && (
        <>
          <p className="mt-1 text-slate-600">
            Data iuran dari Finance berlaku mulai {bpjsPeriodLabel(source.effectiveFromPeriod)}.
            Rincian hasil perhitungan masih berupa estimasi sampai dicocokkan dengan tagihan.
          </p>
          <BpjsContributionRows details={source} />
          {review?.sourceChanged && (
            <p className="mt-2 text-amber-800">
              Data iuran sudah berubah sejak verifikasi terakhir. Cocokkan kembali dengan tagihan sebelum memperbarui verifikasi.
            </p>
          )}
          {!source.employment && <p className="mt-2 text-slate-600">Rincian BPJS Ketenagakerjaan belum tersedia.</p>}
          {source.healthTotal === null
            ? <p className="mt-2 text-slate-600">Total BPJS Kesehatan belum tersedia.</p>
            : !source.healthShares && <p className="mt-2 text-slate-600">Pembagian iuran BPJS Kesehatan belum tersedia.</p>}
          <fieldset className="mt-3 space-y-3 border-t border-slate-200 pt-3" disabled={saving}>
            <legend className="font-semibold text-slate-800">Verifikasi {bpjsPeriodLabel(period)}</legend>
            <p className="text-slate-600">Pilih bagian yang sudah dicocokkan dengan tagihan dan data kepesertaan.</p>
            <label className="flex items-start gap-2 text-slate-800">
              <input type="checkbox" className="mt-0.5" disabled={!source.employment}
                checked={selection.employment}
                onChange={(event) => setSelection({ ...selection, employment: event.target.checked })} />
              JKK, JKM, JHT, dan JP sesuai tagihan
            </label>
            <fieldset className="space-y-1">
              <legend className="mb-1 font-medium text-slate-800">BPJS Kesehatan</legend>
              {([
                ['none', 'Belum diverifikasi', false],
                ['total', 'Total sesuai tagihan', !healthTotalAvailable],
                ['shares', 'Total dan pembagian sesuai tagihan', !source.healthShares],
              ] as const).map(([value, label, disabled]) => (
                <label key={value} className="flex items-start gap-2 text-slate-800">
                  <input type="radio" className="mt-0.5" name="bpjs-health-verification" disabled={disabled}
                    checked={selection.health === value}
                    onChange={() => setSelection({ ...selection, health: value })} />
                  {label}
                </label>
              ))}
            </fieldset>
            <fieldset className="space-y-1">
              <legend className="mb-1 font-medium text-slate-800">Kepesertaan JKP</legend>
              {([
                ['unknown', 'Belum terverifikasi'],
                ['active', 'Terdaftar'],
                ['inactive', 'Tidak terdaftar'],
              ] as const).map(([value, label]) => (
                <label key={value} className="flex items-start gap-2 text-slate-800">
                  <input type="radio" className="mt-0.5" name="bpjs-jkp-verification"
                    checked={selection.jkp === value} onChange={() => setSelection({ ...selection, jkp: value })} />
                  {label}
                </label>
              ))}
            </fieldset>
            <Button type="button" size="sm" variant="outline" disabled={!changed || saving} onClick={() => void verify()}>
              {saving ? 'Menyimpan…' : 'Simpan verifikasi iuran'}
            </Button>
          </fieldset>
        </>
      )}
      {!source && <p className="mt-1 text-slate-600" role="status">
        {loadError ? 'Rincian iuran BPJS gagal dimuat.' : review ? 'Rincian iuran BPJS belum tersedia.' : 'Memuat rincian iuran BPJS…'}
      </p>}
      {message && <p className="mt-2 text-slate-700" role="status">{message}</p>}
      {(loadError || message) && (
        <Button type="button" size="sm" variant="ghost" disabled={saving} onClick={() => {
          setLoadError(false);
          setMessage('');
          setReview(undefined);
          setReload((value) => value + 1);
        }}>
          Muat ulang rincian
        </Button>
      )}
      {review?.verified && (
        <details className="mt-3 border-t border-slate-200 pt-2">
          <summary className="cursor-pointer font-medium text-slate-800">Rincian yang sudah diverifikasi</summary>
          <BpjsContributionRows details={review.verified} />
        </details>
      )}
    </section>
  );
}
