"use client";

import React, { useState, useEffect } from 'react';
import Link from 'next/link';
import Image from 'next/image';
import { usePathname, useSearchParams } from 'next/navigation';
import { useAuth } from '@/lib/AuthContext';
import { useConfirmLogout } from '@/components/LogoutConfirmProvider';
import {
  ACTIVITY_REVIEW_PATH,
  ANNUAL_TAX_REPORT_PATH,
  canManageSocialInteractions,
  canManageSuratMenyurat,
  canReserveVenues,
  canSimulateDriverJourneys,
  getUserRoleLabel,
  hasSatkerHeadLoyalisAccess,
  isFinanceDashboardPath,
  PAYROLL_RECAP_PATH,
  SANTUNAN_REVIEW_PATH,
} from '@/lib/payroll/roles';
import { VENUE_MANAGEMENT_PATH } from '@/lib/venueManagement';
import { VENUE_RESERVATION_PATH } from '@/lib/venueReservation';
import { DRIVER_JOURNEY_SIMULATION_PATH } from '@/lib/driverJourneySimulation';
import { SURAT_MENYURAT_PATH } from '@/lib/surat-menyurat/constants';
import { SOCIAL_INTERACTION_PATH } from '@/lib/socialInteractions';
import { ALL_BLUE_COLLAR_CATEGORY } from '@/lib/payroll/pekaryaSpj';
import { SENAM_PAGI_PATH } from '@/lib/payroll/bonusTriwulan';
import { visibleSatkerHeadPages, type SatkerHeadPageKey } from '@/lib/satkerHeadPages';
import { Button } from '@/components/ui/button';
import AccountSwitcher from '@/components/AccountSwitcher';
import { usePendingFacilityReportsCount } from '@/lib/usePendingFacilityReportsCount';
import {
  LayoutDashboard,
  UserCog,
  Users,
  FileSpreadsheet,
  Banknote,
  CalendarCheck,
  ClipboardCheck,
  Coins,
  BarChart3,
  Clock,
  Compass,
  HandHeart,
  PersonStanding,
  ReceiptText,
  Route,
  ScanLine,
  Share2,
  Wrench,
  LogOut,
  Mail,
  Menu,
  User,
  X,
  ChevronDown,
  ChevronsLeft,
  ChevronsRight,
} from 'lucide-react';

const SIDEBAR_COLLAPSED_KEY = 'yapetidu_sidebar_collapsed';

type CollapsibleNavGroupKey = 'loyalis' | 'pekarya';

const COLLAPSIBLE_NAV_GROUP_LABELS: Record<CollapsibleNavGroupKey, string> = {
  loyalis: 'Loyalis',
  pekarya: 'Pekarya',
};

type SidebarMenuItem = {
  name: string;
  path: string;
  icon: React.ElementType;
  exact?: boolean;
  activePattern?: string;
  startsGroup?: boolean;
  /** Expanded sidebar folds these items under one dropdown header. */
  collapsibleGroup?: CollapsibleNavGroupKey;
  badge?: number;
  /** Kepala SatKer menus: shown only while this page is switched on for the account. */
  pageKey?: SatkerHeadPageKey;
};

const financeUraianMenu: SidebarMenuItem[] = [
  { name: 'Kelebihan Jam Mengajar', path: `${PAYROLL_RECAP_PATH}/kjm`, icon: Banknote, startsGroup: true, collapsibleGroup: 'loyalis' },
  { name: 'Kegiatan SatKer', path: `${PAYROLL_RECAP_PATH}/kegiatan-satker`, icon: FileSpreadsheet, collapsibleGroup: 'loyalis' },
  { name: 'Vakasi Tambahan', path: `${PAYROLL_RECAP_PATH}/vakasi-karyawan`, icon: Banknote, collapsibleGroup: 'loyalis' },
  { name: 'Presensi Loyalis', path: `${PAYROLL_RECAP_PATH}/presensi-loyalis-raw`, icon: Clock, collapsibleGroup: 'loyalis' },
  { name: 'Senam Pagi', path: SENAM_PAGI_PATH, icon: PersonStanding, collapsibleGroup: 'loyalis' },
  { name: 'Verifikasi Santunan', path: SANTUNAN_REVIEW_PATH, icon: HandHeart, collapsibleGroup: 'loyalis' },
  { name: 'Review Laporan Kegiatan', path: ACTIVITY_REVIEW_PATH, icon: ClipboardCheck, startsGroup: true, collapsibleGroup: 'pekarya' },
  { name: 'Presensi Pekarya', path: `${PAYROLL_RECAP_PATH}/presensi-pekarya`, icon: Users, collapsibleGroup: 'pekarya' },
  { name: 'Rekap Uraian (Pekarya)', path: `${PAYROLL_RECAP_PATH}/rekap-pekarya`, icon: ScanLine, collapsibleGroup: 'pekarya' },
  { name: 'Kegiatan SPJ', path: `${PAYROLL_RECAP_PATH}/spj-pekarya`, icon: FileSpreadsheet, collapsibleGroup: 'pekarya' },
];

type NavSection =
  | { kind: 'item'; item: SidebarMenuItem }
  | { kind: 'group'; key: CollapsibleNavGroupKey; items: SidebarMenuItem[] };

// Consecutive items with the same collapsibleGroup form one dropdown section.
function buildNavSections(items: SidebarMenuItem[]): NavSection[] {
  return items.reduce<NavSection[]>((sections, item) => {
    const last = sections[sections.length - 1];
    if (!item.collapsibleGroup) {
      sections.push({ kind: 'item', item });
    } else if (last?.kind === 'group' && last.key === item.collapsibleGroup) {
      last.items.push(item);
    } else {
      sections.push({ kind: 'group', key: item.collapsibleGroup, items: [item] });
    }
    return sections;
  }, []);
}

export default function Sidebar() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { profile, activeProfile } = useAuth();
  const requestLogout = useConfirmLogout();
  const [isMobileOpen, setIsMobileOpen] = useState(false);
  const [isCollapsed, setIsCollapsed] = useState(false);
  // At most one collapsible group is open; none by default.
  const [openNavGroup, setOpenNavGroup] = useState<CollapsibleNavGroupKey | null>(null);
  const now = new Date();
  const monthParam = searchParams.get('month');
  const yearParam = searchParams.get('year');
  const selectedCategory = searchParams.get('category')?.trim().toUpperCase();
  const currentMonth = monthParam || String(now.getMonth() + 1);
  const currentYear = yearParam || String(now.getFullYear());

  const currentProfile = activeProfile || profile;
  const pendingFacilityCount = usePendingFacilityReportsCount();

  // Restore collapsed state from localStorage
  useEffect(() => {
    try {
      const stored = localStorage.getItem(SIDEBAR_COLLAPSED_KEY);
      if (stored === 'true') setIsCollapsed(true);
    } catch {}
  }, []);

  // Close mobile drawer on route change
  useEffect(() => {
    setIsMobileOpen(false);
  }, [pathname]);

  if (!currentProfile || (![
    'super_admin',
    'finance_verifier',
    'satker_head',
    'satker_head_loyalis',
    'loyalis_admin',
  ].includes(currentProfile.role) && !hasSatkerHeadLoyalisAccess(currentProfile))) {
    return null;
  }

  const toggleCollapsed = () => {
    setIsCollapsed(prev => {
      const next = !prev;
      try { localStorage.setItem(SIDEBAR_COLLAPSED_KEY, String(next)); } catch {}
      return next;
    });
  };

  const permittedCategories = (currentProfile.permittedCategories || []).map((item) =>
    item.trim().toUpperCase(),
  );
  const withPeriod = (query: string) => {
    const mergedQuery = [
      monthParam ? `month=${encodeURIComponent(monthParam)}` : '',
      yearParam ? `year=${encodeURIComponent(yearParam)}` : '',
      query,
    ].filter(Boolean).join('&');
    return mergedQuery ? `?${mergedQuery}` : '';
  };
  const canSeeFacility =
    permittedCategories.includes('KEBERSIHAN') || permittedCategories.includes('TEKNISI');
  const canSeeJourneys = permittedCategories.includes('SOPIR');

  const adminMenuItems: SidebarMenuItem[] = [
    {
      name: 'Payroll Bulanan',
      path: '/dashboard/payroll',
      icon: Coins,
      exact: true
    },
    {
      name: 'Data Pegawai',
      path: '/dashboard/employees',
      icon: Users
    },
    {
      name: 'Manajemen Akses',
      path: '/dashboard/users',
      icon: UserCog
    },
    {
      // No month/year here: the uraian layout resolves its own default period
      // (previous month before the 6th, unless closed) when the URL carries
      // none. Forcing "now" here would pre-empt that on every fresh visit.
      name: 'Rekap & Vakasi',
      path: '/dashboard/payroll/uraian',
      icon: FileSpreadsheet,
      activePattern: '/dashboard/payroll/uraian'
    },
    {
      name: 'Koperasi',
      path: '/dashboard/payroll/koperasi',
      icon: Banknote
    },
    {
      name: 'Pajak Tahunan',
      path: ANNUAL_TAX_REPORT_PATH,
      icon: ReceiptText,
      activePattern: ANNUAL_TAX_REPORT_PATH,
    },
    {
      name: 'Keuangan SatKer',
      path: '/dashboard/satker-finance',
      icon: FileSpreadsheet
    },
    {
      name: 'Surat-Menyurat',
      path: SURAT_MENYURAT_PATH,
      icon: Mail,
      activePattern: SURAT_MENYURAT_PATH,
    },
    {
      name: 'Interaksi Sosmed',
      path: SOCIAL_INTERACTION_PATH,
      icon: Share2,
      activePattern: SOCIAL_INTERACTION_PATH,
    },
    {
      // Starts the "monitoring" group — rendered below a separator so the
      // two dashboards read apart from the operational menus above.
      name: 'Dashboard',
      path: '/dashboard',
      icon: LayoutDashboard,
      exact: true,
      startsGroup: true
    },
    {
      name: 'Dashboard Pekarya',
      path: `/dashboard/payroll/pekarya-dashboard?month=${currentMonth}&year=${currentYear}`,
      icon: BarChart3,
      activePattern: '/dashboard/payroll/pekarya-dashboard'
    }
  ];

  const loyalisMenuItems: SidebarMenuItem[] = [
    {
      name: 'Kegiatan SatKer',
      pageKey: 'kegiatan_satker',
      path: `/dashboard/payroll/uraian/kegiatan-satker${withPeriod('')}`,
      icon: FileSpreadsheet,
      activePattern: '/dashboard/payroll/uraian/kegiatan-satker',
    },
    {
      name: 'Vakasi Tambahan (Karyawan)',
      pageKey: 'vakasi_karyawan',
      path: `/dashboard/payroll/uraian/vakasi-karyawan${withPeriod('')}`,
      icon: Banknote,
      activePattern: '/dashboard/payroll/uraian/vakasi-karyawan',
    },
    {
      name: 'Keuangan SatKer',
      pageKey: 'keuangan_satker',
      path: '/dashboard/satker-finance',
      icon: BarChart3,
      activePattern: '/dashboard/satker-finance',
    },
    ...(canManageSuratMenyurat(currentProfile)
      ? [{
          name: 'Surat-Menyurat',
          pageKey: 'surat_menyurat' as const,
          path: SURAT_MENYURAT_PATH,
          icon: Mail,
          activePattern: SURAT_MENYURAT_PATH,
        }]
      : []),
    ...(canReserveVenues(currentProfile)
      ? [{
          name: 'Reservasi Ruang',
          pageKey: 'reservasi_ruang' as const,
          path: VENUE_RESERVATION_PATH,
          icon: CalendarCheck,
          activePattern: VENUE_RESERVATION_PATH,
        }]
      : []),
    ...(canSimulateDriverJourneys(currentProfile)
      ? [{
          name: 'Simulasi Perjalanan',
          pageKey: 'simulasi_perjalanan' as const,
          path: DRIVER_JOURNEY_SIMULATION_PATH,
          icon: Route,
          activePattern: DRIVER_JOURNEY_SIMULATION_PATH,
        }]
      : []),
    ...(canManageSocialInteractions(currentProfile)
      ? [{
          name: 'Interaksi Sosmed',
          pageKey: 'interaksi_sosmed' as const,
          path: SOCIAL_INTERACTION_PATH,
          icon: Share2,
          activePattern: SOCIAL_INTERACTION_PATH,
        }]
      : []),
  ];

  const pekaryaMenuItems: SidebarMenuItem[] = [
    {
      name: 'Review Kegiatan',
      pageKey: 'review_kegiatan',
      path: `/dashboard/payroll/activity-review?month=${currentMonth}&year=${currentYear}`,
      icon: ClipboardCheck,
      activePattern: '/dashboard/payroll/activity-review',
    },
    ...(canSeeFacility
      ? [{
          name: 'Kondisi Fasilitas',
          pageKey: 'kondisi_fasilitas' as const,
          path: '/dashboard/payroll/facility-reports',
          icon: Wrench,
          activePattern: '/dashboard/payroll/facility-reports',
          badge: pendingFacilityCount,
        }]
      : []),
    ...(canSeeJourneys
      ? [{
          name: 'Pre-Otorisasi',
          pageKey: 'pre_otorisasi' as const,
          path: `/dashboard/payroll/driver-journeys?month=${currentMonth}&year=${currentYear}`,
          icon: Compass,
          activePattern: '/dashboard/payroll/driver-journeys',
        }]
      : []),
    {
      name: 'Presensi Pekarya',
      pageKey: 'presensi_pekarya',
      path: `/dashboard/payroll/uraian/presensi-pekarya${withPeriod(`category=${encodeURIComponent(ALL_BLUE_COLLAR_CATEGORY)}`)}`,
      icon: Users,
      activePattern: '/dashboard/payroll/uraian/presensi-pekarya',
    },
    {
      name: 'Rekap Uraian',
      pageKey: 'rekap_uraian',
      path: `/dashboard/payroll/uraian/rekap-pekarya${withPeriod('')}`,
      icon: ScanLine,
      activePattern: '/dashboard/payroll/uraian/rekap-pekarya',
    },
    {
      name: 'Kelola Reservasi',
      pageKey: 'kelola_reservasi',
      path: VENUE_MANAGEMENT_PATH,
      icon: CalendarCheck,
      activePattern: VENUE_MANAGEMENT_PATH,
    },
  ];

  // Admin Karyawan: employee master data, plus the two presence pages. The
  // Loyalis one is the calculator and corrections page; Pekarya is read-only.
  // Senam Pagi sits with Loyalis presence: together they decide Bonus Triwulan.
  const employeeAdminMenuItems: SidebarMenuItem[] = [
    {
      name: 'Data Pegawai',
      path: '/dashboard/employees',
      icon: Users,
      activePattern: '/dashboard/employees',
    },
    {
      name: 'Verifikasi Santunan',
      path: SANTUNAN_REVIEW_PATH,
      icon: HandHeart,
      activePattern: SANTUNAN_REVIEW_PATH,
    },
    {
      name: 'Presensi Loyalis',
      path: `/dashboard/payroll/uraian/presensi-loyalis-raw${withPeriod('')}`,
      icon: Clock,
      activePattern: '/dashboard/payroll/uraian/presensi-loyalis-raw',
    },
    {
      name: 'Senam Pagi',
      path: `${SENAM_PAGI_PATH}${withPeriod('')}`,
      icon: PersonStanding,
      activePattern: SENAM_PAGI_PATH,
    },
    {
      name: 'Presensi Pekarya',
      path: `/dashboard/payroll/uraian/presensi-pekarya${withPeriod(`category=${encodeURIComponent(ALL_BLUE_COLLAR_CATEGORY)}`)}`,
      icon: ScanLine,
      activePattern: '/dashboard/payroll/uraian/presensi-pekarya',
      startsGroup: true,
    },
  ];

  // Kepala SatKer menus keep only the pages Super Admin switched on for the account.
  const visibleHeadPages = new Set(visibleSatkerHeadPages(currentProfile)?.map((page) => page.key) ?? []);
  const onlyVisibleHeadPages = (items: SidebarMenuItem[]) =>
    items.filter((item) => !item.pageKey || visibleHeadPages.has(item.pageKey));

  const menuItems: SidebarMenuItem[] = hasSatkerHeadLoyalisAccess(currentProfile)
    ? [
        ...onlyVisibleHeadPages(loyalisMenuItems),
        ...(currentProfile.role === 'loyalis'
          ? [{
              name: 'Portal Karyawan',
              path: '/employee/payslip',
              icon: User,
              startsGroup: true,
            }]
          : []),
      ]
    : currentProfile.role === 'satker_head'
      ? onlyVisibleHeadPages(pekaryaMenuItems)
      : currentProfile.role === 'loyalis_admin'
        ? employeeAdminMenuItems
        : currentProfile.role === 'finance_verifier'
          ? [
              ...adminMenuItems.filter(({ path }) =>
                path !== PAYROLL_RECAP_PATH && isFinanceDashboardPath(path),
              ),
              ...financeUraianMenu.map(item => {
                const category = item.path.endsWith('/presensi-pekarya')
                  ? ALL_BLUE_COLLAR_CATEGORY
                  : (item.path.endsWith('/rekap-pekarya') || item.path.endsWith('/spj-pekarya')) &&
                      selectedCategory !== ALL_BLUE_COLLAR_CATEGORY
                    ? selectedCategory
                    : undefined;
                const query = category ? `category=${encodeURIComponent(category)}` : '';
                return { ...item, path: item.path + withPeriod(query), activePattern: item.path };
              }),
            ]
          : adminMenuItems;

  const getIsActive = (item: SidebarMenuItem) => {
    if (item.exact) {
      return pathname === item.path;
    }
    if (item.activePattern) {
      if (item.activePattern === '/dashboard/payroll/uraian') {
        return (
          pathname.startsWith('/dashboard/payroll/uraian') ||
          pathname.startsWith('/dashboard/payroll/activity-review')
        );
      }
      return pathname.startsWith(item.activePattern);
    }
    return pathname.startsWith(item.path);
  };

  const getLinkStyle = (isActive: boolean) => {
    if (isActive) {
      return "flex items-center gap-2.5 px-3 py-2.5 text-sm rounded-xl bg-indigo-50 border-l-4 border-indigo-500 text-indigo-600 font-bold transition-all shadow-[0_2px_10px_rgba(99,102,241,0.05)] cursor-pointer";
    }
    return "flex items-center gap-2.5 px-3 py-2.5 text-sm rounded-xl text-slate-600 hover:text-indigo-600 hover:bg-slate-50/80 hover:translate-x-1 transition-all duration-200 cursor-pointer font-semibold";
  };

  const getCollapsedLinkStyle = (isActive: boolean) => {
    if (isActive) {
      return "relative group flex items-center justify-center w-11 h-11 rounded-xl bg-indigo-50 border border-indigo-200 text-indigo-600 transition-all cursor-pointer";
    }
    return "relative group flex items-center justify-center w-11 h-11 rounded-xl text-slate-500 hover:text-indigo-600 hover:bg-slate-50/80 transition-all duration-200 cursor-pointer";
  };

  const renderNavLink = (item: SidebarMenuItem, onLinkClick?: () => void) => {
    const isActive = getIsActive(item);
    const Icon = item.icon;
    return (
      <Link
        key={item.name}
        href={item.path}
        onClick={onLinkClick}
        className={getLinkStyle(isActive)}
      >
        <Icon className={`w-[18px] h-[18px] shrink-0 transition-transform duration-200 group-hover:scale-110 ${isActive ? 'text-indigo-500' : 'text-slate-400 group-hover:text-indigo-500'}`} />
        <span className="flex-1 text-left">{item.name}</span>
        {typeof item.badge === 'number' && item.badge > 0 && (
          <span
            className="ml-auto inline-flex items-center justify-center min-w-4.5 h-4.5 px-1.5 rounded-full bg-rose-500 text-white text-[10px] font-bold shadow-sm leading-none tabular-nums shrink-0"
            title={`${item.badge} laporan menunggu`}
          >
            {item.badge > 99 ? '99+' : item.badge}
          </span>
        )}
      </Link>
    );
  };

  // Reusable Navigation Link List (expanded)
  const NavigationLinks = ({ onLinkClick }: { onLinkClick?: () => void }) => (
    <nav className="flex flex-col gap-1 py-3">
      {buildNavSections(menuItems).map((section, index) => {
        if (section.kind === 'group') {
          const groupKey = section.key;
          const groupId = `sidebar-nav-group-${groupKey}`;
          const isOpen = openNavGroup === groupKey;
          const hasActiveItem = section.items.some((item) => getIsActive(item));
          return (
            <React.Fragment key={groupId}>
              {index > 0 && <div className="my-2 border-t border-slate-200/80" />}
              <button
                type="button"
                aria-expanded={isOpen}
                aria-controls={groupId}
                onClick={() => setOpenNavGroup((prev) => (prev === groupKey ? null : groupKey))}
                className={`flex w-full items-center justify-between rounded-lg px-3 py-1.5 text-[10px] font-bold uppercase tracking-wide transition-colors hover:bg-slate-50 cursor-pointer ${hasActiveItem ? 'text-indigo-600' : 'text-slate-500'}`}
              >
                {COLLAPSIBLE_NAV_GROUP_LABELS[groupKey]}
                <ChevronDown className={`w-3.5 h-3.5 transition-transform duration-200 ${isOpen ? 'rotate-180' : ''}`} />
              </button>
              {isOpen && (
                <div id={groupId} className="flex flex-col gap-1">
                  {section.items.map((item) => renderNavLink(item, onLinkClick))}
                </div>
              )}
            </React.Fragment>
          );
        }
        const { item } = section;
        return (
          <React.Fragment key={item.name}>
            {item.startsGroup && index > 0 && (
              <div className="my-2 border-t border-slate-200/80" />
            )}
            {renderNavLink(item, onLinkClick)}
          </React.Fragment>
        );
      })}
    </nav>
  );

  // Navigation Links for collapsed mode (icons only + tooltip)
  const CollapsedNavigationLinks = () => (
    <nav className="flex flex-col items-center gap-2 py-4">
      {menuItems.map((item, index) => {
        const isActive = getIsActive(item);
        const Icon = item.icon;
        return (
          <React.Fragment key={item.name}>
            {item.startsGroup && index > 0 && (
              <div className="my-1.5 w-8 border-t border-slate-200/80" />
            )}
            <Link
              href={item.path}
              className={getCollapsedLinkStyle(isActive)}
              title={item.name}
            >
              <Icon className={`w-5 h-5 shrink-0 ${isActive ? 'text-indigo-500' : ''}`} />
              {typeof item.badge === 'number' && item.badge > 0 && (
                <span className="absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-rose-500 px-1 text-[10px] font-bold text-white shadow-sm leading-none tabular-nums">
                  {item.badge > 99 ? '99+' : item.badge}
                </span>
              )}
              {/* Tooltip */}
              <span className="absolute left-full ml-3 px-2.5 py-1.5 rounded-lg bg-slate-800 text-white text-xs font-semibold whitespace-nowrap opacity-0 pointer-events-none group-hover:opacity-100 transition-opacity duration-200 shadow-lg z-50">
                {item.name} {typeof item.badge === 'number' && item.badge > 0 ? `(${item.badge})` : ''}
              </span>
            </Link>
          </React.Fragment>
        );
      })}
    </nav>
  );

  const roleLabel =
    currentProfile.role === 'super_admin'
      ? 'Super Admin'
      : currentProfile.role === 'finance_verifier'
        ? 'Badan Keuangan'
        : hasSatkerHeadLoyalisAccess(currentProfile)
          ? currentProfile.satkerName?.trim() || 'SatKer Loyalis'
          : currentProfile.role === 'satker_head'
            ? 'Kepala SatKer Pekarya'
            : currentProfile.role === 'loyalis_admin'
              ? getUserRoleLabel(currentProfile.role)
              : currentProfile.role || 'Pengguna';

  return (
    <>
      {/* ======================================================== */}
      {/* DESKTOP SIDEBAR — EXPANDED                               */}
      {/* ======================================================== */}
      <aside
        className={`hidden md:flex flex-col justify-between shrink-0 border-r border-slate-200/80 bg-white/80 backdrop-blur-md sticky top-0 h-dvh overflow-y-auto overscroll-y-contain z-40 transition-all duration-300 ease-in-out ${
          isCollapsed ? 'w-[76px] p-3' : 'w-60 p-4'
        }`}
      >
        <div className="flex shrink-0 flex-col gap-6">
          {/* Brand Header */}
          {isCollapsed ? (
            <div className="flex items-center justify-center pt-1">
              <Image
                src="/Logo YAPETIDU (Transparent bg).png"
                alt="Logo YAPETIDU"
                width={512}
                height={474}
                priority
                className="w-9 h-9 object-contain"
              />
            </div>
          ) : (
            <div className="flex items-center gap-2.5 px-1.5">
              <Image
                src="/Logo YAPETIDU (Transparent bg).png"
                alt="Logo YAPETIDU"
                width={512}
                height={474}
                priority
                className="w-12 h-12 object-contain"
              />
              <div>
                <h2 className="bg-gradient-to-r from-indigo-600 to-purple-600 bg-clip-text text-transparent font-extrabold text-2xl tracking-tight leading-none">
                  YAPETIDU
                </h2>
                <span className="text-[11px] text-slate-400 font-bold uppercase tracking-wider mt-1 block">
                  Sistem Keuangan
                </span>
              </div>
            </div>
          )}

          {/* Navigation Links */}
          {isCollapsed ? <CollapsedNavigationLinks /> : <NavigationLinks />}
        </div>

        {/* Bottom Area: Collapse toggle + User Profile */}
        <div className="mt-auto shrink-0">
          {/* Collapse / Expand Toggle */}
          <div className={`flex ${isCollapsed ? 'justify-center' : 'justify-end'} mb-3`}>
            <button
              onClick={toggleCollapsed}
              className={`flex items-center justify-center gap-1.5 h-8 rounded-lg text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 transition-all duration-200 cursor-pointer ${isCollapsed ? 'w-8' : 'w-full px-2.5 text-xs font-semibold'}`}
              title={isCollapsed ? 'Perluas sidebar' : 'Ciutkan sidebar'}
            >
              {isCollapsed ? <ChevronsRight className="w-4 h-4" /> : <><ChevronsLeft className="w-4 h-4" />Tutup</>}
            </button>
          </div>

          {/* User Profile Footer */}
          <div className="border-t border-slate-200/80 pt-3">
            {isCollapsed ? (
              /* Collapsed: avatar + logout icon */
              <div className="flex flex-col items-center gap-3">
                <div
                  className="relative group w-10 h-10 rounded-xl bg-gradient-to-tr from-indigo-500 to-purple-500 flex items-center justify-center text-white font-bold shadow-md shadow-indigo-100 uppercase text-sm cursor-default"
                  title={`${currentProfile?.displayName || 'Administrator'} — ${roleLabel}`}
                >
                  {currentProfile?.displayName ? currentProfile.displayName.substring(0, 2) : 'AD'}
                  <span className="absolute left-full ml-3 px-2.5 py-1.5 rounded-lg bg-slate-800 text-white text-[11px] font-semibold whitespace-nowrap opacity-0 pointer-events-none group-hover:opacity-100 transition-opacity duration-200 shadow-lg z-50">
                    {currentProfile?.displayName || 'Administrator'}
                    <br />
                    <span className="text-indigo-300 text-[10px]">{roleLabel}</span>
                  </span>
                </div>
                <AccountSwitcher
                  label="none"
                  side="right"
                  align="end"
                  className="w-10 h-10 rounded-xl border-slate-200"
                />
                <button
                  onClick={requestLogout}
                  className="flex items-center justify-center w-10 h-10 rounded-xl border border-slate-200 text-rose-500 hover:bg-rose-50 hover:text-rose-600 hover:border-rose-200 transition-all cursor-pointer"
                  title="Keluar"
                >
                  <LogOut className="w-4 h-4" />
                </button>
              </div>
            ) : (
              /* Expanded: full user info + logout button */
              <>
                <div className="flex items-center gap-2.5 mb-3 px-1.5">
                  <div className="w-9 h-9 rounded-xl bg-gradient-to-tr from-indigo-500 to-purple-500 flex items-center justify-center text-white font-bold shadow-md shadow-indigo-100 uppercase text-xs">
                    {currentProfile?.displayName ? currentProfile.displayName.substring(0, 2) : 'AD'}
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-[13px] font-bold text-slate-800 truncate leading-tight">
                      {currentProfile?.displayName || 'Administrator'}
                    </p>
                    <p className="text-[9px] font-semibold text-indigo-600 bg-indigo-50 px-1.5 py-0.5 rounded-md w-fit mt-1">
                      {roleLabel}
                    </p>
                  </div>
                </div>
                <AccountSwitcher
                  label="always"
                  side="top"
                  align="start"
                  className="w-full h-9 mb-2 rounded-xl border-slate-200 bg-white text-slate-700 shadow-sm text-[13px] font-bold"
                />
                <Button
                  variant="outline"
                  onClick={requestLogout}
                  className="w-full rounded-xl shadow-sm bg-white border-slate-200 text-rose-600 hover:bg-rose-50 hover:text-rose-700 hover:border-rose-100 transition-all cursor-pointer flex items-center justify-center gap-2 h-9 text-[13px] font-bold"
                >
                  <LogOut className="w-4 h-4" />
                  Keluar
                </Button>
              </>
            )}
          </div>
        </div>
      </aside>

      {/* ======================================================== */}
      {/* MOBILE TOP BAR NAVIGATION                                */}
      {/* ======================================================== */}
      <div className="md:hidden sticky top-0 z-30 flex items-center justify-between px-6 py-4 bg-white/80 backdrop-blur-md border-b border-slate-200/80 w-full">
        <div className="flex items-center gap-2">
          <Image
            src="/Logo YAPETIDU (Transparent bg).png"
            alt="Logo YAPETIDU"
            width={512}
            height={474}
            priority
            className="w-8 h-8 object-contain"
          />
          <div>
            <span className="font-extrabold text-sm text-slate-800 leading-none block">YAPETIDU</span>
            <span className="text-[9px] block text-indigo-600 font-bold mt-0.5">Sistem Keuangan</span>
          </div>
        </div>
        <Button
          variant="outline"
          size="icon"
          onClick={() => setIsMobileOpen(true)}
          className="relative rounded-xl border-slate-200 text-slate-600 hover:bg-slate-50 cursor-pointer"
          aria-label={
            pendingFacilityCount > 0
              ? `Buka menu navigasi (${pendingFacilityCount} laporan fasilitas menunggu)`
              : 'Buka menu navigasi'
          }
        >
          <Menu className="w-5 h-5" />
          {pendingFacilityCount > 0 && (
            <span
              className="absolute -top-1.5 -right-1.5 flex h-4.5 min-w-4.5 items-center justify-center rounded-full bg-rose-500 px-1 text-[10px] font-bold text-white shadow-sm leading-none tabular-nums"
              aria-hidden="true"
            >
              {pendingFacilityCount > 99 ? '99+' : pendingFacilityCount}
            </span>
          )}
        </Button>
      </div>

      {/* ======================================================== */}
      {/* MOBILE DRAWER SIDEBAR                                    */}
      {/* ======================================================== */}
      {isMobileOpen && (
        <div className="md:hidden fixed inset-0 z-50 flex">
          {/* Backdrop */}
          <div
            className="fixed inset-0 bg-slate-900/40 backdrop-blur-sm transition-opacity duration-300 animate-in fade-in"
            onClick={() => setIsMobileOpen(false)}
          />

          {/* Drawer Panel */}
          <div className="relative flex flex-col justify-between w-72 max-w-[80vw] h-dvh overflow-y-auto overscroll-y-contain bg-white p-6 shadow-2xl animate-in slide-in-from-left duration-300 z-50">
            <div className="flex shrink-0 flex-col gap-6">
              {/* Drawer Brand Header & Close Button */}
              <div className="flex items-center justify-between border-b border-slate-100 pb-4">
                <div className="flex items-center gap-2">
                  <Image
                    src="/Logo YAPETIDU (Transparent bg).png"
                    alt="Logo YAPETIDU"
                    width={512}
                    height={474}
                    className="w-8 h-8 object-contain"
                  />
                  <div>
                    <span className="font-extrabold text-sm text-slate-800 leading-none block">YAPETIDU</span>
                    <span className="text-[9px] block text-indigo-600 font-bold mt-0.5">Sistem Keuangan</span>
                  </div>
                </div>
                <Button
                  variant="outline"
                  size="icon"
                  onClick={() => setIsMobileOpen(false)}
                  className="rounded-xl border-slate-200 text-slate-500 hover:bg-slate-50 cursor-pointer size-7"
                  aria-label="Tutup menu navigasi"
                >
                  <X className="w-4 h-4" />
                </Button>
              </div>

              {/* Navigation Links */}
              <NavigationLinks onLinkClick={() => setIsMobileOpen(false)} />
            </div>

            {/* User Profile Footer */}
            <div className="border-t border-slate-200/80 pt-4 mt-auto shrink-0">
              <div className="flex items-center gap-3 mb-4 px-2">
                <div className="w-9 h-9 rounded-xl bg-gradient-to-tr from-indigo-500 to-purple-500 flex items-center justify-center text-white font-bold shadow-md shadow-indigo-100 uppercase text-xs">
                  {currentProfile?.displayName ? currentProfile.displayName.substring(0, 2) : 'AD'}
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-xs font-bold text-slate-800 truncate leading-tight">
                    {currentProfile?.displayName || 'Administrator'}
                  </p>
                  <p className="text-[9px] font-semibold text-indigo-600 bg-indigo-50 px-1.5 py-0.5 rounded-md w-fit mt-0.5">
                    {roleLabel}
                  </p>
                </div>
              </div>
              <AccountSwitcher
                label="always"
                side="top"
                align="start"
                className="w-full h-9 mb-2 rounded-xl border-slate-200 bg-white text-slate-700 shadow-sm text-xs font-bold"
              />
              <Button
                variant="outline"
                onClick={() => {
                  setIsMobileOpen(false);
                  requestLogout();
                }}
                className="w-full rounded-xl shadow-sm bg-white border-slate-200 text-rose-600 hover:bg-rose-50 hover:text-rose-700 hover:border-rose-100 transition-all cursor-pointer flex items-center justify-center gap-2 h-9 text-xs font-bold"
              >
                <LogOut className="w-3.5 h-3.5" />
                Keluar
              </Button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
