"use client";

import { useQuery } from '@tanstack/react-query';
import { authenticatedJson } from '@/lib/payroll/client';
import { STORAGE_FREE_BYTES, STORAGE_WARN_BYTES } from '@/lib/storagePolicy';

const gigabytes = (bytes: number) => (bytes / 1e9).toLocaleString('id-ID', { maximumFractionDigits: 1 });

/** How much of the free Storage allowance is used, warning before it runs out. */
export function StorageUsageMeter() {
  const { data } = useQuery({
    queryKey: ['storage-usage'],
    queryFn: () => authenticatedJson<{ bytes: number; measuredAt: number }>('/api/admin/storage-usage'),
    staleTime: 60 * 60 * 1000,
  });
  if (!data) return null;
  const warning = data.bytes >= STORAGE_WARN_BYTES;

  return (
    <div className={`flex items-center gap-3 text-xs ${warning ? 'font-semibold text-amber-700' : 'text-slate-500'}`}>
      <span className="whitespace-nowrap">
        Penyimpanan berkas {gigabytes(data.bytes)} dari {gigabytes(STORAGE_FREE_BYTES)} GB gratis
      </span>
      <div className="h-1.5 w-32 overflow-hidden rounded-full bg-slate-200">
        <div
          className={`h-full ${warning ? 'bg-amber-500' : 'bg-slate-400'}`}
          style={{ width: `${Math.min(100, (data.bytes / STORAGE_FREE_BYTES) * 100)}%` }}
        />
      </div>
      {warning && <span>Arsipkan berkas lama.</span>}
    </div>
  );
}
