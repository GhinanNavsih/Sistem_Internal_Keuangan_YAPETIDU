'use client';

import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  bpjsContributionRows,
  SOCIAL_CONTRIBUTION_TITLE,
  SOCIAL_EARNINGS_NOTE,
  type BpjsContributionDetails,
  type BpjsContributionRequest,
} from '@/lib/payroll/bpjsContributionDetails';

export function BpjsDetailsSection({ details }: { details: BpjsContributionDetails }) {
  return (
    <section aria-label={SOCIAL_CONTRIBUTION_TITLE} className="mt-3 border-t border-slate-200 pt-2 text-xs">
      <h4 className="font-semibold text-slate-800">{SOCIAL_CONTRIBUTION_TITLE}</h4>
      <p className="mt-1 text-slate-600">{SOCIAL_EARNINGS_NOTE}</p>
      <dl className="mt-1 divide-y divide-slate-100">
        {bpjsContributionRows(details).map(({ label, value }) => (
          <div key={label} className="flex items-baseline justify-between gap-3 py-1.5">
            <dt className="text-slate-600">{label}</dt>
            <dd className="shrink-0 text-right font-medium text-slate-800 tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

interface Props extends BpjsContributionRequest {
  loadDetails: (request: BpjsContributionRequest, signal: AbortSignal) => Promise<BpjsContributionDetails | null>;
}

export default function PaySlipBpjsDetails({ employeeId, period, collar, loadDetails }: Props) {
  const [details, setDetails] = useState<BpjsContributionDetails | null>();
  const [failed, setFailed] = useState(false);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    loadDetails({ employeeId, period, collar }, controller.signal)
      .then((result) => { if (!controller.signal.aborted) setDetails(result); })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [employeeId, period, collar, loadDetails, reload]);

  if (details === null) return null;
  if (details) return <BpjsDetailsSection details={details} />;
  return (
    <section aria-label={SOCIAL_CONTRIBUTION_TITLE} className="mt-3 border-t border-slate-200 pt-2 text-xs">
      <h4 className="font-semibold text-slate-800">{SOCIAL_CONTRIBUTION_TITLE}</h4>
      <p className="mt-1 text-slate-600" role="status">
        {failed ? 'Rincian iuran gagal dimuat.' : 'Memuat rincian iuran…'}
      </p>
      {failed && (
        <Button type="button" variant="ghost" size="sm" onClick={() => {
          setFailed(false);
          setReload((value) => value + 1);
        }}>
          Coba lagi
        </Button>
      )}
    </section>
  );
}
