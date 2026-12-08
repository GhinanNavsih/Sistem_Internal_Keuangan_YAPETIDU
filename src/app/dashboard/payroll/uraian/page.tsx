"use client"

import { useEffect, Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useAuth } from '@/lib/AuthContext';
import { effectiveSatkerHeadRole, firstAllowedUraianPage, satkerHeadHomePath, visibleSatkerHeadPages } from '@/lib/satkerHeadPages';
import { Loader2 } from 'lucide-react';

function RedirectContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { profile } = useAuth();
  // Every page switched on needs a job category the account lacks; sending it
  // anywhere would only bounce it back here.
  const noPages = Boolean(
    profile &&
    effectiveSatkerHeadRole(profile) !== null &&
    !firstAllowedUraianPage(profile) &&
    !visibleSatkerHeadPages(profile)?.length,
  );

  useEffect(() => {
    if (!profile) return;

    const queryString = searchParams.toString();
    const suffix = queryString ? `?${queryString}` : '';

    if (effectiveSatkerHeadRole(profile) !== null) {
      // Kepala SatKer: the first uraian page switched on for the account, else its home.
      const page = firstAllowedUraianPage(profile);
      if (page) {
        router.replace(`${page.homePath}${suffix}`);
      } else if (visibleSatkerHeadPages(profile)?.length) {
        router.replace(satkerHeadHomePath(profile));
      }
    } else {
      // Default for super_admin and Badan Keuangan
      router.replace(`/dashboard/payroll/uraian/rekap-pekarya${suffix}`);
    }
  }, [profile, router, searchParams]);

  if (noPages) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center bg-slate-50 px-6 text-center">
        <span className="text-slate-600 font-semibold text-sm">Belum ada halaman yang dapat dibuka akun ini.</span>
        <span className="text-slate-400 text-xs mt-1">Hubungi Super Admin untuk mengatur halaman atau kategori pekerjaan akun Anda.</span>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex flex-col items-center justify-center bg-slate-50">
      <Loader2 className="w-8 h-8 animate-spin text-indigo-500 mb-3" />
      <span className="text-slate-500 font-semibold animate-pulse text-sm">Mengarahkan Halaman...</span>
    </div>
  );
}

export default function UraianIndexPage() {
  return (
    <Suspense fallback={
      <div className="min-h-screen flex flex-col items-center justify-center bg-slate-50">
        <Loader2 className="w-8 h-8 animate-spin text-indigo-500 mb-3" />
        <span className="text-slate-500 font-semibold animate-pulse text-sm">Mengarahkan Halaman...</span>
      </div>
    }>
      <RedirectContent />
    </Suspense>
  );
}
