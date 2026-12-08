"use client";

import { useEffect, useState } from 'react';
import { useRouter, usePathname } from 'next/navigation';
import { useAuth } from '@/lib/AuthContext';
import {
  hasSatkerHeadLoyalisAccess,
  isFinanceDashboardPath,
  isLoyalisAdminPath,
  isUserRole,
  LOYALIS_ADMIN_HOME_PATH,
  PAYROLL_HOME_PATH,
} from '@/lib/payroll/roles';
import {
  getEmployeeRouteRedirect,
} from '@/lib/employeeActivities';
import { isSatkerHeadPathAllowed, isSatkerHeadRole, satkerHeadHomePath, visibleSatkerHeadPages } from '@/lib/satkerHeadPages';
import { LOYALIS_TASK_PATH } from '@/lib/loyalisTasks';
import { Loader2 } from 'lucide-react';

/**
 * Loyalis staff see their own payslip, use the shared leave page, and report
 * broken campus facilities to the Kepala SatKer.
 */
const LOYALIS_ROUTES = [
  '/employee/payslip',
  // Keep the legacy URL reachable so its page can redirect old bookmarks.
  '/employee/presensi-correction',
  '/employee/leave',
  '/employee/family-allowance',
  '/employee/rekomendasi',
  '/employee/santunan',
  '/employee/facility-reports',
  '/employee/simpan-pinjam',
  // The page itself sends a Loyalis with no tasks back to the payslip.
  LOYALIS_TASK_PATH,
];

export default function ProtectedRoute({
  children,
  fallback,
}: {
  children: React.ReactNode;
  /** Shown instead of the generic spinner while the session is being checked. */
  fallback?: React.ReactNode;
}) {
  const { user, profile, activeProfile, loading, uiPreviewHydrated } = useAuth();
  const router = useRouter();
  const pathname = usePathname();

  const currentProfile = activeProfile || profile;
  const financeRouteDenied = currentProfile?.role === 'finance_verifier' && !isFinanceDashboardPath(pathname);
  const [progress, setProgress] = useState(0);

  useEffect(() => {
    if (loading || !uiPreviewHydrated) {
      setProgress(0);
      const timer = setInterval(() => {
        setProgress((prev) => {
          if (prev >= 90) return prev;
          const diff = Math.random() * 15 + 5;
          return Math.min(prev + diff, 90);
        });
      }, 100);
      return () => clearInterval(timer);
    } else {
      setProgress(100);
    }
  }, [loading, uiPreviewHydrated]);

  useEffect(() => {
    if (!loading && uiPreviewHydrated) {
      if (!user) {
        router.replace('/login');
      } else if (currentProfile && !isUserRole(currentProfile.role)) {
        router.replace('/login');
      } else if (currentProfile) {
        // Enforce role-based route access
        if (currentProfile.role === 'super_admin') {
          // Super Admins without active UI preview shouldn't get stuck on employee-only pages
          if (pathname.startsWith('/employee/')) {
            router.replace('/dashboard/users');
          }
        } else if (isSatkerHeadRole(currentProfile.role)) {
          // Kepala SatKer (Pekarya and Loyalis) may open only the pages Super
          // Admin switched on for the account (src/lib/satkerHeadPages.ts).
          if (!isSatkerHeadPathAllowed(currentProfile, pathname)) {
            router.replace(satkerHeadHomePath(currentProfile));
          }
        } else if (currentProfile.role === 'loyalis_admin') {
          // Admin Karyawan may open employee master data and Loyalis/Pekarya presence only
          if (!isLoyalisAdminPath(pathname)) {
            router.replace(LOYALIS_ADMIN_HOME_PATH);
          }
        } else if (
          currentProfile.role === 'honorer' ||
          currentProfile.role === 'ketua_shift_satpam'
        ) {
          const redirectPath = getEmployeeRouteRedirect(currentProfile, pathname);
          if (redirectPath) router.replace(redirectPath);
        } else if (currentProfile.role === 'finance_verifier') {
          if (financeRouteDenied) {
            router.replace(PAYROLL_HOME_PATH);
          }
        } else if (currentProfile.role === 'satker_finance_admin' || currentProfile.role === 'rector_finance') {
          if (pathname !== '/dashboard/satker-finance') router.replace('/dashboard/satker-finance');
        } else if (currentProfile.role === 'loyalis') {
          // Loyalis employees can access their employee portal; when attached to a
          // SatKer in Master Kepala SatKer, they also open their ticked SatKer pages.
          const canActAsSatkerHead = hasSatkerHeadLoyalisAccess(currentProfile);
          const allowed =
            LOYALIS_ROUTES.includes(pathname) ||
            (canActAsSatkerHead && isSatkerHeadPathAllowed(currentProfile, pathname));
          if (!allowed) {
            router.replace(
              canActAsSatkerHead && pathname.startsWith('/dashboard')
                ? (visibleSatkerHeadPages(currentProfile)?.length ? satkerHeadHomePath(currentProfile) : '/employee/payslip')
                : '/employee/payslip',
            );
          }
        }
      }
    }
  }, [user, currentProfile, loading, uiPreviewHydrated, router, pathname, financeRouteDenied]);

  if (loading || !uiPreviewHydrated) {
    if (fallback) return <>{fallback}</>;
    return (
      <div className="min-h-screen bg-[#F8FAFC] flex items-center justify-center">
        <div className="flex flex-col items-center gap-4">
          <div className="w-12 h-12 rounded-2xl bg-gradient-to-tr from-indigo-500 to-purple-400 flex items-center justify-center shadow-lg shadow-indigo-200">
            <Loader2 className="w-6 h-6 text-white animate-spin" />
          </div>
          <div className="flex flex-col items-center gap-2">
            <p className="text-sm text-slate-500 font-medium animate-pulse">Memeriksa sesi...</p>
            <div className="w-48 h-1.5 bg-slate-200/80 rounded-full overflow-hidden shadow-inner">
              <div
                className="h-full bg-gradient-to-r from-indigo-500 to-purple-500 rounded-full transition-all duration-300 ease-out"
                style={{ width: `${progress}%` }}
              />
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (!user || !profile || !isUserRole(profile.role)) return null;

  // Additional block in case they somehow render before the useEffect redirect completes
  if (isSatkerHeadRole(profile.role) && !isSatkerHeadPathAllowed(profile, pathname)) {
    return null;
  }
  if (profile.role === 'loyalis_admin' && !isLoyalisAdminPath(pathname)) {
    return null;
  }
  if (
    currentProfile &&
    (currentProfile.role === 'honorer' ||
      currentProfile.role === 'ketua_shift_satpam') &&
    getEmployeeRouteRedirect(currentProfile, pathname)
  ) {
    return null;
  }
  if (financeRouteDenied) return null;
  if (
    (profile.role === 'satker_finance_admin' || profile.role === 'rector_finance') &&
    pathname !== '/dashboard/satker-finance'
  ) return null;
  if (
    currentProfile?.role === 'loyalis' &&
    !LOYALIS_ROUTES.includes(pathname) &&
    !(hasSatkerHeadLoyalisAccess(currentProfile) && isSatkerHeadPathAllowed(currentProfile, pathname))
  ) {
    return null;
  }

  return <>{children}</>;
}
