'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { authenticatedJson } from '@/lib/payroll/client';
import { bpjsContributionUrl } from '@/lib/payroll/bpjsContributionClient';
import {
  bpjsPeriodLabel,
  EMPTY_EMPLOYMENT_AMOUNTS,
  EMPTY_HEALTH_SHARES,
  EMPLOYMENT_CONTRIBUTION_FIELDS,
  HEALTH_CONTRIBUTION_FIELDS,
  SOCIAL_CONTRIBUTION_TITLE,
  totalContributionAmounts,
  type BpjsContributionProfile,
  type BpjsContributionRequest,
  type JkpEnrollment,
} from '@/lib/payroll/bpjsContributionDetails';

function amount(input: string): number | null {
  return input === '' ? null : Number(input);
}

type AmountKey = keyof typeof EMPTY_EMPLOYMENT_AMOUNTS | keyof typeof EMPTY_HEALTH_SHARES |
  'healthTotal' | 'employerPaidJht' | 'employerPaidJp';

function valuesFrom(profile: BpjsContributionProfile): Record<AmountKey, string> {
  const { details } = profile;
  const values = {
    ...EMPTY_EMPLOYMENT_AMOUNTS, ...details.employment,
    ...EMPTY_HEALTH_SHARES, ...details.healthShares, healthTotal: details.healthTotal,
  };
  return {
    jkk: String(values.jkk ?? ''), jkm: String(values.jkm ?? ''),
    jht: String(values.jht ?? ''), jp: String(values.jp ?? ''),
    employerPaidJht: String(details.employerPaidRetirement?.jht ?? ''),
    employerPaidJp: String(details.employerPaidRetirement?.jp ?? ''),
    employer: String(values.employer ?? ''), employee: String(values.employee ?? ''),
    additionalFamily: String(values.additionalFamily ?? ''), healthTotal: String(values.healthTotal ?? ''),
  };
}

export default function EmployeeBpjsEditor({ employeeId, collar }: BpjsContributionRequest) {
  const id = useId();
  const url = bpjsContributionUrl({ employeeId, collar });
  const [profile, setProfile] = useState<BpjsContributionProfile>();
  const [values, setValues] = useState<ReturnType<typeof valuesFrom>>();
  const [enrollment, setEnrollment] = useState<JkpEnrollment>('unknown');
  const [reload, setReload] = useState(0);
  const [loadFailed, setLoadFailed] = useState(false);
  const [message, setMessage] = useState('');
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);

  function loadProfile(result: BpjsContributionProfile) {
    setProfile(result);
    setValues(valuesFrom(result));
    setEnrollment(result.details.jkp);
  }

  useEffect(() => {
    const controller = new AbortController();
    authenticatedJson<BpjsContributionProfile>(url, { signal: controller.signal })
      .then((result) => { if (!controller.signal.aborted) loadProfile(result); })
      .catch(() => { if (!controller.signal.aborted) setLoadFailed(true); });
    return () => controller.abort();
  }, [url, reload]);

  async function save() {
    if (!profile || !values || savingRef.current) return;
    if (Object.values(values).some((value) => {
      const numeric = amount(value);
      return numeric !== null && (!Number.isFinite(numeric) || numeric < 0 ||
        numeric > 1_000_000_000 || Math.round(numeric * 100) / 100 !== numeric);
    })) {
      setMessage('Gunakan nominal antara 0 dan 1.000.000.000 dengan maksimal dua angka desimal.');
      return;
    }
    const details = {
      employment: { jkk: amount(values.jkk), jkm: amount(values.jkm), jht: amount(values.jht), jp: amount(values.jp) },
      healthShares: {
        employer: amount(values.employer), employee: amount(values.employee), additionalFamily: amount(values.additionalFamily),
      },
      healthTotal: amount(values.healthTotal), jkp: enrollment,
      ...(profile.canConfirmTaxFunding ? { employerPaidRetirement: {
        jht: amount(values.employerPaidJht), jp: amount(values.employerPaidJp),
      } } : {}),
    };
    savingRef.current = true;
    setSaving(true);
    setMessage('');
    try {
      const result = await authenticatedJson<BpjsContributionProfile>(url, {
        method: 'POST', body: JSON.stringify({ period: profile.period, revision: profile.revision, details }),
      });
      loadProfile(result);
      setMessage('Rincian iuran disimpan.');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Rincian iuran belum tersimpan.');
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  function renderAmount(key: AmountKey, label: string, computed?: number | null) {
    return (
      <div key={key} className="space-y-1.5">
        <Label htmlFor={id + key}>{label}</Label>
        <Input id={id + key} type="number" inputMode="decimal" min={0} step="0.01" max={1_000_000_000}
          value={computed ?? values?.[key] ?? ''} disabled={computed != null}
          onKeyDown={(event) => { if (event.key === 'Enter') event.preventDefault(); }}
          onChange={(event) => setValues((current) => current && { ...current, [key]: event.target.value })} />
      </div>
    );
  }

  const computedHealthTotal = values && totalContributionAmounts({
    employer: amount(values.employer), employee: amount(values.employee), additionalFamily: amount(values.additionalFamily),
  });
  const original = profile && valuesFrom(profile);
  const changed = values && original && (enrollment !== profile.details.jkp ||
    (Object.keys(values) as AmountKey[]).some((key) => values[key] !== original[key]));

  return (
    <section className="mt-6 space-y-3 rounded-md border border-slate-200 p-4" aria-label={SOCIAL_CONTRIBUTION_TITLE}>
      <h3 className="font-semibold text-slate-900">{SOCIAL_CONTRIBUTION_TITLE}</h3>
      {profile && values && (
        <>
          <p className="text-sm text-slate-600">
            Berlaku mulai {bpjsPeriodLabel(profile.period)}. Isi 0 jika tidak ada iuran dan kosongkan jika nominal belum tersedia.
          </p>
          <fieldset disabled={saving} className="grid gap-5 sm:grid-cols-2">
            <div className="space-y-3">
              <h4 className="text-sm font-semibold text-slate-800">Jaminan Sosial Ketenagakerjaan</h4>
              {EMPLOYMENT_CONTRIBUTION_FIELDS.map(([key, label]) => renderAmount(key, label))}
              {profile.canConfirmTaxFunding && (
                <fieldset className="space-y-3">
                  <legend className="text-sm font-medium">Iuran pemberi kerja untuk PPh 21</legend>
                  <p className="text-sm text-slate-600">Isi nominal terverifikasi jika tersedia. Kolom kosong memakai estimasi porsi standar BPJS jika rincian iuran cocok dengan slip.</p>
                  {renderAmount('employerPaidJht', 'Porsi pemberi kerja JHT terverifikasi')}
                  {renderAmount('employerPaidJp', 'Porsi pemberi kerja JP terverifikasi')}
                </fieldset>
              )}
              <fieldset className="space-y-1">
                <legend className="mb-1 text-sm font-medium">Kepesertaan Jaminan Kehilangan Pekerjaan</legend>
                {([
                  ['unknown', 'Belum tersedia'], ['active', 'Terdaftar'], ['inactive', 'Tidak terdaftar'],
                ] as const).map(([key, label]) => (
                  <label key={key} className="flex items-center gap-2 text-sm">
                    <input type="radio" name={id + 'job-loss'} checked={enrollment === key}
                      onChange={() => setEnrollment(key)} />
                    {label}
                  </label>
                ))}
              </fieldset>
            </div>
            <div className="space-y-3">
              <h4 className="text-sm font-semibold text-slate-800">Jaminan Kesehatan</h4>
              {HEALTH_CONTRIBUTION_FIELDS.map(([key, label]) => renderAmount(key, label))}
              {renderAmount('healthTotal', 'Total Jaminan Kesehatan', computedHealthTotal)}
            </div>
          </fieldset>
          <Button type="button" variant="outline" size="sm" disabled={!changed || saving} onClick={() => void save()}>
            {saving ? 'Menyimpan…' : 'Simpan rincian iuran'}
          </Button>
        </>
      )}
      {!profile && <p className="text-sm text-slate-600" role="status">
        {loadFailed ? 'Rincian iuran gagal dimuat.' : 'Memuat rincian iuran…'}
      </p>}
      {message && <p className="text-sm text-slate-700" role="status">{message}</p>}
      {(loadFailed || message) && (
        <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={() => {
          setMessage('');
          setLoadFailed(false);
          setProfile(undefined);
          setReload((value) => value + 1);
        }}>Muat ulang rincian</Button>
      )}
    </section>
  );
}
