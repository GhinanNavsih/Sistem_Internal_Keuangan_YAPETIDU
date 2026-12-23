"use client";

import React, { useMemo, useCallback } from 'react';
import { useRouter, usePathname, useSearchParams } from 'next/navigation';
import { useAuth } from '@/lib/AuthContext';
import { usePendingFacilityReportsCount } from '@/lib/usePendingFacilityReportsCount';
import { ALL_BLUE_COLLAR_CATEGORY } from '@/lib/payroll/pekaryaSpj';
import { VENUE_RESERVATION_PATH } from '@/lib/venueReservation';
import { VENUE_INSPECTION_PATH } from '@/lib/venueInspection';
import { VENUE_MANAGEMENT_PATH } from '@/lib/venueManagement';
import {
  ScanLine,
  Banknote,
  ClipboardCheck,
  CalendarCheck,
  Clock,
  Car,
  FileText,
  HandHeart,
  ListTodo,
  PersonStanding,
  UsersRound,
  Wrench,
} from 'lucide-react';

/**
 * Shared navigation toggles for Loyalis & Pekarya uraian-related payroll pages.
 * Renders two rows:
 *   1. Loyalis row – visible to super_admin and satker_head_loyalis
 *   2. Pekarya row – visible to super_admin
 * Badan Keuangan, SatKer Pekarya heads and Admin Karyawan use the sidebar.
 *
 * This component is self-contained: it reads the current pathname and
 * search params to determine the active tab and builds clean navigation URLs.
 */
export default function UraianNavToggles() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { profile, activeProfile } = useAuth();
  const pendingFacilityCount = usePendingFacilityReportsCount();

  // Derive the active tab from the current pathname
  const activeTab = useMemo(() => {
    if (pathname.includes('/presensi-pekarya')) return 'presensi_pekarya';
    if (pathname.includes('/rekap-pekarya')) return 'presensi';
    if (pathname.includes('/vakasi-karyawan')) return 'vakasi_karyawan';
    if (pathname.includes('/kjm')) return 'kjm';
    if (pathname.includes('/kegiatan-satker')) return 'kegiatan_satker';
    if (pathname.includes('/presensi-loyalis-raw')) return 'presensi_loyalis_raw';
    if (pathname.includes('/senam-pagi')) return 'senam_pagi';
    if (pathname.includes('/tugas')) return 'tugas';
    if (pathname.includes('/santunan')) return 'santunan';
    if (pathname.includes('/spj-pekarya')) return 'kegiatan_spj';
    if (pathname.includes('/activity-review')) return 'activity_review';
    if (pathname.includes('/driver-journeys')) return 'driver_journeys';
    if (pathname.includes('/facility-reports')) return 'facility_reports';
    if (pathname === VENUE_MANAGEMENT_PATH) return 'kelola_reservasi';
    return '';
  }, [pathname]);

  // Read month/year from search params for constructing links
  const month = parseInt(searchParams.get('month') || String(new Date().getMonth() + 1), 10);
  const year = parseInt(searchParams.get('year') || String(new Date().getFullYear()), 10);

  // Build a clean query string, stripping category for tabs that don't use it
  const getCleanParamsString = useCallback((tab: string) => {
    const params = new URLSearchParams(searchParams.toString());
    if (
      tab === 'vakasi_karyawan' || tab === 'kjm' ||
      tab === 'kegiatan_satker' ||
      tab === 'presensi_loyalis_raw' ||
      tab === 'senam_pagi' ||
      tab === 'tugas' ||
      tab === 'santunan' ||
      tab === 'driver-journeys' ||
      tab === 'activity-review'
    ) {
      params.delete('category');
    }
    if (
      tab !== 'presensi_pekarya' &&
      params.get('category')?.trim().toUpperCase() === ALL_BLUE_COLLAR_CATEGORY
    ) {
      params.delete('category');
    }
    if (tab === 'presensi_pekarya') {
      params.set('category', ALL_BLUE_COLLAR_CATEGORY);
    }
    const str = params.toString();
    return str ? `?${str}` : '';
  }, [searchParams]);

  // Only render for roles that should see the navigation
  const role = (activeProfile || profile)?.role;
  const canManagePayroll = role === 'super_admin';
  if (!canManagePayroll) return null;

  const btnCls = (isActive: boolean) =>
    `px-4 py-2 rounded-sm text-xs font-bold transition-all flex items-center gap-2 cursor-pointer ${
      isActive
        ? 'bg-indigo-600 text-white shadow-sm'
        : 'text-slate-500 hover:text-slate-800 hover:bg-slate-50'
    }`;

  return (
    <div className="flex flex-col gap-2.5 w-full">
      {/* Row 1: Loyalis Pay Navigation */}
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[10px] font-extrabold uppercase tracking-wider text-indigo-500 px-1 shrink-0 bg-indigo-50/80 border border-indigo-100 py-1 rounded-sm">
          Loyalis
        </span>
        <div className="flex bg-white p-1 rounded-md w-fit shadow-sm border border-slate-200/60 overflow-x-auto max-w-full">
          {canManagePayroll && (
            <>
              <button onClick={() => router.push(`/dashboard/payroll/uraian/kjm${getCleanParamsString('kjm')}`)} className={btnCls(activeTab === 'kjm')}>
                <Banknote className="w-4 h-4" /> Kelebihan Jam Mengajar
              </button>
              <button
                onClick={() => router.push(`/dashboard/payroll/uraian/kegiatan-satker${getCleanParamsString('kegiatan_satker')}`)}
                className={btnCls(activeTab === 'kegiatan_satker')}
              >
                <FileText className="w-4 h-4" />
                Kegiatan SatKer
              </button>
              <button
                onClick={() => router.push(`/dashboard/payroll/uraian/vakasi-karyawan${getCleanParamsString('vakasi_karyawan')}`)}
                className={btnCls(activeTab === 'vakasi_karyawan')}
              >
                <Banknote className="w-4 h-4" />
                Vakasi Tambahan (Karyawan)
              </button>
            </>
          )}

          {canManagePayroll && (
            <button
              onClick={() => router.push(`/dashboard/payroll/uraian/presensi-loyalis-raw${getCleanParamsString('presensi_loyalis_raw')}`)}
              className={btnCls(activeTab === 'presensi_loyalis_raw')}
            >
              <Clock className="w-4 h-4" />
              Presensi Loyalis
            </button>
          )}

          {canManagePayroll && (
            <button
              onClick={() => router.push(`/dashboard/payroll/uraian/senam-pagi${getCleanParamsString('senam_pagi')}`)}
              className={btnCls(activeTab === 'senam_pagi')}
            >
              <PersonStanding className="w-4 h-4" />
              Senam Pagi
            </button>
          )}
          {role === 'super_admin' && (
            <button
              onClick={() => router.push(`/dashboard/payroll/uraian/tugas${getCleanParamsString('tugas')}`)}
              className={btnCls(activeTab === 'tugas')}
            >
              <ListTodo className="w-4 h-4" />
              Tugas Loyalis
            </button>
          )}
          {canManagePayroll && (
            <button
              onClick={() => router.push(`/dashboard/payroll/uraian/santunan${getCleanParamsString('santunan')}`)}
              className={btnCls(activeTab === 'santunan')}
            >
              <HandHeart className="w-4 h-4" />
              Verifikasi Santunan
            </button>
          )}
        </div>
      </div>

      {/* Row 2: Pekarya Pay Navigation */}
      {canManagePayroll && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[10px] font-extrabold uppercase tracking-wider text-emerald-600 px-1 shrink-0 bg-emerald-50/80 border border-emerald-100 py-1 rounded-sm">
            Pekarya
          </span>
          <div className="flex bg-white p-1 rounded-md w-fit shadow-sm border border-slate-200/60 overflow-x-auto max-w-full">
            {role === 'super_admin' && (
              <button
                onClick={() => router.push(`/dashboard/payroll/activity-review?month=${month}&year=${year}`)}
                className={btnCls(activeTab === 'activity_review')}
              >
                <ClipboardCheck className="w-4 h-4" />
                Review Kegiatan
              </button>
            )}
            <button
              onClick={() => router.push(`/dashboard/payroll/uraian/presensi-pekarya${getCleanParamsString('presensi_pekarya')}`)}
              className={btnCls(activeTab === 'presensi_pekarya')}
            >
              <UsersRound className="w-4 h-4" />
              Presensi Pekarya
            </button>
            <button
              onClick={() => router.push(`/dashboard/payroll/uraian/rekap-pekarya${getCleanParamsString('presensi')}`)}
              className={btnCls(activeTab === 'presensi')}
            >
              <ScanLine className="w-4 h-4" />
              Rekap Uraian (Pekarya)
            </button>
            <button
              onClick={() => router.push(`/dashboard/payroll/uraian/spj-pekarya${getCleanParamsString('kegiatan_spj')}`)}
              className={btnCls(activeTab === 'kegiatan_spj')}
            >
              <FileText className="w-4 h-4" /> Kegiatan SPJ
            </button>
            {role === 'super_admin' && (
              <button
                onClick={() => router.push(`/dashboard/payroll/driver-journeys${getCleanParamsString('driver-journeys')}`)}
                className={btnCls(activeTab === 'driver_journeys')}
              >
                <Car className="w-4 h-4" />
                Perjalanan Driver
              </button>
            )}
            {role === 'super_admin' && (
              <button
                onClick={() => router.push('/dashboard/payroll/facility-reports')}
                className={btnCls(activeTab === 'facility_reports')}
              >
                <Wrench className="w-4 h-4" />
                <span>Kondisi Fasilitas</span>
                {pendingFacilityCount > 0 && (
                  <span
                    className="ml-1 inline-flex items-center justify-center min-w-4 h-4 px-1 rounded-full bg-rose-500 text-white text-[10px] font-bold shadow-sm leading-none tabular-nums"
                    title={`${pendingFacilityCount} laporan menunggu`}
                  >
                    {pendingFacilityCount > 99 ? '99+' : pendingFacilityCount}
                  </span>
                )}
              </button>
            )}
            {role === 'super_admin' && (
              <button
                onClick={() => router.push(VENUE_RESERVATION_PATH)}
                className={btnCls(false)}
              >
                <CalendarCheck className="w-4 h-4" />
                Reservasi Ruang
              </button>
            )}
            {role === 'super_admin' && (
              <button
                onClick={() => router.push(VENUE_MANAGEMENT_PATH)}
                className={btnCls(activeTab === 'kelola_reservasi')}
              >
                <CalendarCheck className="w-4 h-4" />
                Kelola Reservasi
              </button>
            )}
            {role === 'super_admin' && (
              <button
                onClick={() => router.push(VENUE_INSPECTION_PATH)}
                className={btnCls(false)}
              >
                <ClipboardCheck className="w-4 h-4" />
                Pemeriksaan Ruang
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
