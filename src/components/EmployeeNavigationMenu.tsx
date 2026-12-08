"use client";

import { useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useAuth, type UserProfile } from '@/lib/AuthContext';
import {
  getEmployeeActivitiesPath,
  getEmployeeActivityWorkflow,
} from '@/lib/employeeActivities';
import {
  canViewFacilityNotifications,
  getFacilityReportsPath,
  isBlueCollarFacilityDashboardUser,
} from '@/lib/facilityReports';
import { LOYALIS_TASK_PATH } from '@/lib/loyalisTasks';
import { VENUE_INSPECTION_PATH } from '@/lib/venueInspection';
import { hasSatkerHeadLoyalisAccess } from '@/lib/payroll/roles';
import { visibleSatkerHeadPages, type SatkerHeadPageKey } from '@/lib/satkerHeadPages';
import { Button } from '@/components/ui/button';
import { AccountSwitchMenuItems } from '@/components/AccountSwitcher';
import { usePendingFacilityReportsCount } from '@/lib/usePendingFacilityReportsCount';
import { useLoyalisTasksSummary } from '@/lib/useLoyalisTasksSummary';
import { FloatingSnackbar, type SnackbarMessage } from '@/components/ui/floating-snackbar';
import {
  Banknote,
  BarChart3,
  CalendarCheck,
  CalendarDays,
  ClipboardCheck,
  ClipboardList,
  Compass,
  FileSpreadsheet,
  GraduationCap,
  HandHeart,
  KeyRound,
  ListTodo,
  Loader2,
  Mail,
  Menu as MenuIcon,
  PiggyBank,
  Route,
  Share2,
  ShieldCheck,
  Wrench,
} from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

const SATKER_PAGE_ICONS: Partial<Record<SatkerHeadPageKey, React.ElementType>> = {
  vakasi_karyawan: Banknote,
  kegiatan_satker: FileSpreadsheet,
  keuangan_satker: BarChart3,
  surat_menyurat: Mail,
  reservasi_ruang: CalendarCheck,
  simulasi_perjalanan: Route,
  interaksi_sosmed: Share2,
};

function supportsEmployeeNavigation(profile: UserProfile): boolean {
  if (profile.role === 'ketua_shift_satpam' || profile.role === 'loyalis') return true;
  return profile.role === 'honorer';
}

export default function EmployeeNavigationMenu() {
  const { profile, activeProfile } = useAuth();
  const currentProfile = activeProfile || profile;
  const pathname = usePathname();
  const [passwordResetLoading, setPasswordResetLoading] = useState(false);
  const [passwordResetMessage, setPasswordResetMessage] =
    useState<SnackbarMessage | null>(null);
  // Before the early return below so the hook order never depends on the profile.
  const loyalisTasks = useLoyalisTasksSummary();
  const pendingFacilityCount = usePendingFacilityReportsCount();

  const handlePasswordReset = async () => {
    if (!currentProfile?.email) return;
    setPasswordResetLoading(true);
    setPasswordResetMessage(null);
    try {
      const res = await fetch('/api/auth/request-password-reset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: currentProfile.email }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || 'Gagal mengirim email reset password. Silakan hubungi administrator.');
      }
      setPasswordResetMessage({
        type: 'success',
        text: `Tautan reset password telah dikirim ke email ${currentProfile.email}. Silakan periksa inbox atau folder spam Anda.`,
      });
    } catch (error) {
      setPasswordResetMessage({
        type: 'error',
        text:
          error instanceof Error
            ? error.message
            : 'Gagal mengirim email reset password. Silakan hubungi administrator.',
      });
    } finally {
      setPasswordResetLoading(false);
    }
  };

  if (!currentProfile || !supportsEmployeeNavigation(currentProfile)) {
    return null;
  }

  const isLoyalis = currentProfile.role === 'loyalis';
  const satkerAdminPages = hasSatkerHeadLoyalisAccess(currentProfile)
    ? (visibleSatkerHeadPages(currentProfile) || [])
    : [];
  const isBlueCollarHonorer =
    currentProfile.role === 'honorer' || currentProfile.role === 'ketua_shift_satpam';
  const showFacilityBadge = canViewFacilityNotifications(currentProfile);

  // Resolve through the shared workflow rule so the menu only ever offers links
  // the route guard will actually honour (Satpam wins over Sopir). Meaningless
  // for a Loyalis profile (no permittedCategories), so those items are gated
  // off separately below rather than trusted here.
  const workflow = getEmployeeActivityWorkflow(currentProfile);
  const isSatpam = workflow === 'satpam';
  const isSopir = workflow === 'sopir';
  const leaveHref = '/employee/leave';
  const activitiesHref = getEmployeeActivitiesPath(currentProfile);
  const facilityReportsHref = getFacilityReportsPath(currentProfile);

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              variant="outline"
              size="icon"
              className="relative text-slate-600 hover:text-indigo-650 hover:bg-slate-50 border border-slate-200 bg-white rounded-sm h-9 w-9 flex items-center justify-center shadow-sm cursor-pointer shrink-0"
              title="Menu"
              aria-label="Buka menu navigasi"
            />
          }
        >
          <MenuIcon className="w-4.5 h-4.5 text-indigo-500" />
          {isLoyalis && loyalisTasks.openCount > 0 && (
            <span
              className="absolute -top-1.5 -right-1.5 flex h-4.5 min-w-4.5 items-center justify-center rounded-full bg-rose-500 px-1 text-[10px] font-bold text-white shadow-sm leading-none tabular-nums"
              aria-label={`${loyalisTasks.openCount} tugas belum selesai`}
            >
              {loyalisTasks.openCount > 99 ? '99+' : loyalisTasks.openCount}
            </span>
          )}
          {showFacilityBadge && pendingFacilityCount > 0 && (
            <span
              className="absolute -top-1.5 -right-1.5 flex h-4.5 min-w-4.5 items-center justify-center rounded-full bg-rose-500 px-1 text-[10px] font-bold text-white shadow-sm leading-none tabular-nums"
              aria-label={`${pendingFacilityCount} laporan fasilitas menunggu`}
            >
              {pendingFacilityCount > 99 ? '99+' : pendingFacilityCount}
            </span>
          )}
        </DropdownMenuTrigger>
        <DropdownMenuContent className="rounded-md min-w-[220px] p-2.5">
          {!isLoyalis && pathname !== activitiesHref && (
            <DropdownMenuItem
              className="min-h-11 rounded-sm px-3.5 py-2.5 text-sm"
              render={<Link href={activitiesHref} />}
            >
              <ClipboardList className="text-indigo-500" />
              Laporan Kegiatan
            </DropdownMenuItem>
          )}
          {pathname !== '/employee/payslip' && (
            <DropdownMenuItem
              className="min-h-11 rounded-sm px-3.5 py-2.5 text-sm"
              render={<Link href="/employee/payslip" />}
            >
              <Banknote className="text-emerald-500" />
              Slip Gaji
            </DropdownMenuItem>
          )}
          {isLoyalis && pathname !== '/employee/rekomendasi' && <DropdownMenuItem className="min-h-11 rounded-sm px-3.5 py-2.5 text-sm" render={<Link href="/employee/rekomendasi" />}><GraduationCap className="text-emerald-500" />Rekomendasi Mahasiswa</DropdownMenuItem>}
          {isLoyalis && pathname !== '/employee/family-allowance' && (
            <DropdownMenuItem
              className="min-h-11 rounded-sm px-3.5 py-2.5 text-sm"
              render={<Link href="/employee/family-allowance" />}
            >
              <GraduationCap className="text-indigo-500" />
              Pengajuan T. Keluarga
            </DropdownMenuItem>
          )}
          {isLoyalis && loyalisTasks.hasTasks && pathname !== LOYALIS_TASK_PATH && (
            <DropdownMenuItem
              className="min-h-11 rounded-sm px-3.5 py-2.5 text-sm"
              render={<Link href={LOYALIS_TASK_PATH} />}
            >
              <ListTodo className="text-indigo-500" />
              Daftar Tugas
              {loyalisTasks.openCount > 0 && (
                <span className="ml-auto inline-flex items-center justify-center min-w-5 h-5 px-1.5 rounded-full bg-rose-500 text-white text-[11px] font-bold shadow-sm leading-none tabular-nums shrink-0">
                  {loyalisTasks.openCount > 99 ? '99+' : loyalisTasks.openCount}
                </span>
              )}
            </DropdownMenuItem>
          )}
          {(isLoyalis || isBlueCollarHonorer) && pathname !== '/employee/santunan' && (
            <DropdownMenuItem
              className="min-h-11 rounded-sm px-3.5 py-2.5 text-sm"
              render={<Link href="/employee/santunan" />}
            >
              <HandHeart className="text-rose-500" />
              Ajuan Santunan
            </DropdownMenuItem>
          )}
          {isSopir && pathname !== '/employee/driver-history' && (
            <DropdownMenuItem
              className="min-h-11 rounded-sm px-3.5 py-2.5 text-sm"
              render={<Link href="/employee/driver-history" />}
            >
              <Compass className="text-indigo-500" />
              Riwayat Perjalanan
            </DropdownMenuItem>
          )}
          {currentProfile.role === 'ketua_shift_satpam' && pathname !== '/employee/satpam-duty-plan' && (
            <DropdownMenuItem
              className="min-h-11 rounded-sm px-3.5 py-2.5 text-sm"
              render={<Link href="/employee/satpam-duty-plan" />}
            >
              <CalendarDays className="text-indigo-500" />
              Jadwal Regu
            </DropdownMenuItem>
          )}
          {(isLoyalis || isBlueCollarHonorer) && pathname !== facilityReportsHref && (
            <DropdownMenuItem
              className="min-h-11 rounded-sm px-3.5 py-2.5 text-sm flex items-center justify-between"
              render={<Link href={facilityReportsHref} />}
            >
              <div className="flex items-center gap-2 min-w-0">
                <Wrench className="text-amber-500 shrink-0" />
                <span className="truncate">
                  {isBlueCollarFacilityDashboardUser(currentProfile)
                    ? 'Kondisi Fasilitas'
                    : 'Lapor Fasilitas'}
                </span>
              </div>
              {showFacilityBadge && pendingFacilityCount > 0 && (
                <span
                  className="ml-auto inline-flex items-center justify-center min-w-5 h-5 px-1.5 rounded-full bg-rose-500 text-white text-[11px] font-bold shadow-sm leading-none tabular-nums shrink-0"
                  title={`${pendingFacilityCount} laporan menunggu`}
                >
                  {pendingFacilityCount > 99 ? '99+' : pendingFacilityCount}
                </span>
              )}
            </DropdownMenuItem>
          )}
          {isBlueCollarFacilityDashboardUser(currentProfile) && pathname !== VENUE_INSPECTION_PATH && (
            <DropdownMenuItem
              className="min-h-11 rounded-sm px-3.5 py-2.5 text-sm"
              render={<Link href={VENUE_INSPECTION_PATH} />}
            >
              <ClipboardCheck className="text-sky-500" />
              Pemeriksaan Ruang
            </DropdownMenuItem>
          )}
          {(isLoyalis || isBlueCollarHonorer) && pathname !== '/employee/simpan-pinjam' && (
            <DropdownMenuItem
              className="min-h-11 rounded-sm px-3.5 py-2.5 text-sm"
              render={<Link href="/employee/simpan-pinjam" />}
            >
              <PiggyBank className="text-emerald-500" />
              Simpan Pinjam
            </DropdownMenuItem>
          )}
          {pathname !== leaveHref && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                className="min-h-11 rounded-sm px-3.5 py-2.5 text-sm"
                render={<Link href={leaveHref} />}
              >
                {isSatpam ? (
                  <ShieldCheck className="text-amber-500" />
                ) : (
                  <CalendarCheck className="text-indigo-500" />
                )}
                Izin &amp; Cuti
              </DropdownMenuItem>
            </>
          )}
          <AccountSwitchMenuItems separatorBefore />
          {satkerAdminPages.length > 0 && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuGroup>
                <DropdownMenuLabel>
                  Admin SatKer{currentProfile.satkerInitials ? ` (${currentProfile.satkerInitials})` : ''}
                </DropdownMenuLabel>
                {satkerAdminPages.map((page) => {
                  const PageIcon = SATKER_PAGE_ICONS[page.key] || FileSpreadsheet;
                  return (
                    <DropdownMenuItem
                      key={page.key}
                      className="min-h-11 rounded-sm px-3.5 py-2.5 text-sm"
                      render={<Link href={page.homePath} />}
                    >
                      <PageIcon className="text-indigo-500" />
                      {page.label}
                    </DropdownMenuItem>
                  );
                })}
              </DropdownMenuGroup>
            </>
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem
            className="min-h-11 rounded-sm px-3.5 py-2.5 text-sm"
            onClick={() => void handlePasswordReset()}
            disabled={passwordResetLoading}
          >
            {passwordResetLoading ? (
              <Loader2 className="animate-spin text-indigo-500" />
            ) : (
              <KeyRound className="text-indigo-500" />
            )}
            Ubah Password
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <FloatingSnackbar
        message={passwordResetMessage}
        onDismiss={() => setPasswordResetMessage(null)}
        title={
          passwordResetMessage?.type === 'error'
            ? 'Gagal Mengirim Email'
            : passwordResetMessage
              ? 'Email Terkirim'
              : undefined
        }
      />
    </>
  );
}
