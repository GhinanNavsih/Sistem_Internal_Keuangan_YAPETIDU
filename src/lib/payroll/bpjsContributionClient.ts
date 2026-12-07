import { authenticatedJson } from '@/lib/payroll/client';
import type { BpjsContributionDetails, BpjsContributionRequest } from './bpjsContributionDetails';

export function bpjsContributionUrl({ employeeId, collar, period }: BpjsContributionRequest) {
  const params = new URLSearchParams({ employeeId, collar });
  if (period) params.set('period', period);
  else params.set('view', 'employee-profile');
  return '/api/payroll/bpjs-contributions?' + params;
}

export async function fetchPayslipBpjs(request: BpjsContributionRequest, signal?: AbortSignal) {
  const result = await authenticatedJson<{ details: BpjsContributionDetails | null }>(
    bpjsContributionUrl(request), { signal },
  );
  return result.details;
}
