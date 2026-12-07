'use client';

import {
  bpjsContributionRows,
  SOCIAL_CONTRIBUTION_TITLE,
  SOCIAL_EARNINGS_NOTE,
  type BpjsContributionDetails,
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
