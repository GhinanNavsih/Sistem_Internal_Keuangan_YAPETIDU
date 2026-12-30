"use client";

import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import GlobalHeader from '@/components/GlobalHeader';
import { StorageUsageMeter } from '@/components/StorageUsageMeter';
import Link from 'next/link';
import { useAuth } from '@/lib/AuthContext';
import { useDashboardData } from '@/lib/DashboardDataContext';
import { useQueryClient } from '@tanstack/react-query';

// Session-level in-memory cache for Pekarya previews across page transitions.
// Entries expire: approving an activity/SPJ elsewhere in the app changes what
// the preview endpoint returns, and client-side navigation back here does not
// remount with a clean slate, so an immortal entry would keep showing
// pre-approval totals until someone hit the manual refresh button.
const PEKARYA_PREVIEW_CACHE_TTL_MS = 2 * 60 * 1000;
const PEKARYA_PREVIEW_CACHE_MAX_ENTRIES = 12;

type PekaryaPreviewCacheEntry = {
  previews: Record<string, PekaryaSlipPreview>;
  storedAt: number;
};

const pekaryaSessionCache = new Map<string, PekaryaPreviewCacheEntry>();

function readPekaryaSessionCache(): Record<
  string,
  Record<string, PekaryaSlipPreview>
> {
  const now = Date.now();
  const fresh: Record<string, Record<string, PekaryaSlipPreview>> = {};
  pekaryaSessionCache.forEach((entry, period) => {
    if (now - entry.storedAt > PEKARYA_PREVIEW_CACHE_TTL_MS) {
      pekaryaSessionCache.delete(period);
      return;
    }
    fresh[period] = entry.previews;
  });
  return fresh;
}

function writePekaryaSessionCache(
  period: string,
  previews: Record<string, PekaryaSlipPreview>,
) {
  // Re-insert so Map iteration order stays newest-last for the eviction below.
  pekaryaSessionCache.delete(period);
  pekaryaSessionCache.set(period, { previews, storedAt: Date.now() });
  while (pekaryaSessionCache.size > PEKARYA_PREVIEW_CACHE_MAX_ENTRIES) {
    const oldest = pekaryaSessionCache.keys().next();
    if (oldest.done) break;
    pekaryaSessionCache.delete(oldest.value);
  }
}
import { buildDashboardSlipData } from '@/lib/payroll/dashboardSlipData';
import {
  combineDashboardSummaries,
  dashboardComparisonPeriods,
  dashboardGroupShares,
  summarizeDashboardPeriod,
  type DashboardPeriodSummary,
} from '@/lib/payroll/dashboardSummary';
import { authenticatedJson } from '@/lib/payroll/client';
import { canVerifyPayroll } from '@/lib/payroll/roles';
import { PekaryaSlipPreview } from '@/lib/payroll/pekaryaSlipPreview';
import {
  isSettledPayrollPeriod,
  nextPayrollPeriod,
  payrollPeriodsThrough,
  resolveDashboardPeriodRoster,
} from '@/lib/payroll/dashboardRoster';
import { dashboardPayrollKeys } from '@/lib/queries/keys';
import {
  useDashboardHistory,
  useDashboardLiveInputs,
  useDashboardPayrollPeriods,
} from '@/lib/queries/hooks';

import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Loader2,
  TrendingUp,
  TrendingDown,
  Users,
  Banknote,
  Activity,
  ArrowRight,
  PiggyBank,
  CheckCircle,
  FileCheck,
  Calendar,
  AlertCircle,
  ArrowLeft,
  DollarSign,
  FileSpreadsheet,
  FileText,
  Percent,
  SlidersHorizontal,
  PieChart as PieIcon,
  Scissors,
  RefreshCw,
} from 'lucide-react';
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  PieChart,
  Pie,
  Cell,
  Legend,
  BarChart,
  Bar,
  Treemap,
  LabelList,
} from 'recharts';

// Indonesian Month Labels
const MONTHS_ID = [
  'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
  'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember',
];

// Format Currency to IDR
const formatIDR = (amount: number) => {
  return new Intl.NumberFormat('id-ID', {
    style: 'currency',
    currency: 'IDR',
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(amount);
};

const PIE_COLORS = ['#6366f1', '#f43f5e', '#10b981', '#f59e0b', '#0ea5e9', '#a855f7'];

const PAYROLL_TREND_METRICS = {
  gross: 'Total Pendapatan Kotor',
  deductions: 'Total Potongan Gaji',
  net: 'Total Gaji Bersih',
  staff: 'Pegawai Terhitung',
};

type PayrollTrendMetric = keyof typeof PAYROLL_TREND_METRICS;

const formatCompactIDR = (amount: number) => `Rp ${new Intl.NumberFormat('id-ID', {
  notation: 'compact',
  maximumFractionDigits: 1,
}).format(amount)}`;

const employeeCountDomain = ([minimum, maximum]: readonly [number, number]): [number, number] => [
  Math.max(0, Math.floor(minimum) - 1),
  Math.ceil(maximum) + 1,
];

const payrollAmountDomain = ([minimum, maximum]: readonly [number, number]): [number, number] => {
  const padding = Math.max((maximum - minimum) * 0.1, Math.max(Math.abs(minimum), Math.abs(maximum)) * 0.01, 1);
  return [minimum >= 0 ? Math.max(0, minimum - padding) : minimum - padding, maximum + padding];
};

const CustomizedCompositionTreemapContent = (props: any) => {
  const { x, y, width, height, index, name, value, depth } = props;
  
  if (depth === 0 || !name) return null;

  const color = PIE_COLORS[index % PIE_COLORS.length] || '#4f46e5';
  const valueText = value !== undefined ? formatIDR(value) : '';

  const maxNameChars = Math.max(8, Math.floor((width - 16) / 7));
  const truncatedName = name.length > maxNameChars ? `${name.substring(0, maxNameChars)}…` : name;

  const showName = width > 40 && height > 20;
  const showValue = width > 60 && height > 38 && valueText;

  return (
    <g>
      <rect
        x={x}
        y={y}
        width={width}
        height={height}
        fill={color}
        stroke="#ffffff"
        strokeWidth={1.5}
        opacity={0.85}
        rx={4}
        ry={4}
      />
      {showName && (
        <text
          x={x + 6}
          y={y + 15}
          className="treemap-label"
          fill="#000000"
          fontSize={9.5}
          fontWeight={600}
          textAnchor="start"
        >
          {truncatedName}
        </text>
      )}
      {showValue && (
        <text
          x={x + 6}
          y={y + 27}
          className="treemap-label-sub"
          fill="#000000"
          fontSize={8.5}
          fontWeight={500}
          textAnchor="start"
        >
          {valueText}
        </text>
      )}
    </g>
  );
};

const GROUP_COLOR_MAP: Record<string, { hex: string; bg: string }> = {
  // Loyalis Departments
  'REKTORAT': { hex: '#10b981', bg: 'bg-emerald-500' }, // Green
  'FAK. ILMU KESEHATAN': { hex: '#6366f1', bg: 'bg-indigo-500' }, // Indigo
  'UPT & LEMBAGA': { hex: '#f43f5e', bg: 'bg-rose-500' }, // Rose/Pink
  'FAK. BISNIS, BAHASA DAN PENDIDIKAN': { hex: '#f59e0b', bg: 'bg-amber-500' }, // Amber/Orange
  'FAK. AGAMA ISLAM': { hex: '#0ea5e9', bg: 'bg-sky-500' }, // Sky Blue
  'FAK. SAINS DAN TEKNOLOGI': { hex: '#a855f7', bg: 'bg-purple-500' }, // Purple
  'PASCASARJANA': { hex: '#ec4899', bg: 'bg-pink-500' }, // Pink

  // Pekarya Job Categories
  'SATPAM': { hex: '#ef4444', bg: 'bg-red-500' },
  'SOPIR': { hex: '#10b981', bg: 'bg-emerald-500' },
  'PEKARYA': { hex: '#f43f5e', bg: 'bg-rose-500' },
  'TEKNISI': { hex: '#f59e0b', bg: 'bg-amber-500' },
  'KEBERSIHAN': { hex: '#3b82f6', bg: 'bg-blue-500' },
  'KEBERSIHAN_PONTI': { hex: '#a855f7', bg: 'bg-purple-500' },
  'PONTI': { hex: '#ec4899', bg: 'bg-pink-500' },
};

const getGroupColorInfo = (name: string, idx: number) => {
  const normalizedName = name.trim().toUpperCase();
  if (GROUP_COLOR_MAP[normalizedName]) {
    return GROUP_COLOR_MAP[normalizedName];
  }
  const hexColors = ['#6366f1', '#f43f5e', '#10b981', '#f59e0b', '#0ea5e9', '#a855f7', '#ec4899'];
  const bgColors = ['bg-indigo-500', 'bg-rose-500', 'bg-emerald-500', 'bg-amber-500', 'bg-sky-500', 'bg-purple-500', 'bg-pink-500'];
  return {
    hex: hexColors[idx % hexColors.length],
    bg: bgColors[idx % bgColors.length],
  };
};

// Convert Period ID (e.g., '2026_05') to readable Indonesian label (e.g., 'Mei 2026')
const formatPeriodLabel = (periodId: string): string => {
  const parts = periodId.split('_');
  if (parts.length !== 2) return periodId;
  const [yearStr, monthStr] = parts;
  const monthIdx = parseInt(monthStr, 10) - 1;
  const monthName = MONTHS_ID[monthIdx] || monthStr;
  return `${monthName} ${yearStr}`;
};

const sortBreakdown = (rows: Record<string, number>) => Object.entries(rows)
  .map(([name, value]) => ({ name, value }))
  .filter(item => item.value > 0)
  .sort((a, b) => b.value - a.value);

const MAX_BREAKDOWN_ITEMS = 24;

/** Imported months name every event, so a year has some 200 rows: chart the largest. */
const largestItems = (items: { name: string; value: number }[]) => {
  if (items.length <= MAX_BREAKDOWN_ITEMS) return items;
  const rest = items.slice(MAX_BREAKDOWN_ITEMS - 1);
  return [
    ...items.slice(0, MAX_BREAKDOWN_ITEMS - 1),
    { name: `Lainnya (${rest.length} komponen)`, value: rest.reduce((sum, item) => sum + item.value, 0) },
  ];
};

/** A `YYYY` selection is a whole year; `YYYY_MM` is one month. */
const isYearSelection = (selection: string) => /^\d{4}$/.test(selection);

const formatSelectionLabel = (selection: string): string =>
  isYearSelection(selection) ? `Tahun ${selection}` : formatPeriodLabel(selection);

const getCurrentPeriod = (): string => {
  const now = new Date();
  return `${now.getFullYear()}_${String(now.getMonth() + 1).padStart(2, '0')}`;
};

/** Percentage change, or null when there is nothing meaningful to compare with. */
const percentChange = (current: number, previous: number): number | null => {
  if (previous === 0) return current > 0 ? null : 0;
  return ((current - previous) / previous) * 100;
};

const DELTA_TONES = {
  good: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  bad: 'bg-rose-50 text-rose-700 border-rose-200',
};

interface DeltaBadgeProps {
  /** Undefined while the comparison month is still loading. */
  change: number | null | undefined;
  hasComparison: boolean;
  isYear: boolean;
  /** Money paid out and staff read as good when they rise; potongan and tax do not. */
  riseIsGood: boolean;
}

const DeltaBadge: React.FC<DeltaBadgeProps> = ({ change, hasComparison, isYear, riseIsGood }) => {
  if (change === undefined) {
    return <span className="h-5 w-20 animate-pulse rounded-sm bg-slate-200/70" aria-label="Memuat perbandingan" />;
  }
  if (!hasComparison) {
    return (
      <span className="text-slate-400 text-xs font-medium">
        {isYear ? 'Tahun pertama data' : 'Bulan pertama data'}
      </span>
    );
  }
  if (change === null) {
    return (
      <Badge variant="outline" className="bg-amber-50 text-amber-700 border-amber-200 rounded-sm py-0.5 px-2 text-xs font-semibold">
        Baru periode ini
      </Badge>
    );
  }
  const unit = isYear ? 'YoY' : 'MoM';
  if (change === 0) {
    return (
      <Badge variant="outline" className="bg-slate-50 text-slate-600 border-slate-200 rounded-sm py-0.5 px-2 text-xs font-semibold">
        0% {unit}
      </Badge>
    );
  }
  const Icon = change > 0 ? TrendingUp : TrendingDown;
  return (
    <Badge
      variant="outline"
      className={`${DELTA_TONES[(change > 0) === riseIsGood ? 'good' : 'bad']} rounded-sm py-0.5 px-2 flex items-center gap-0.5 text-xs font-semibold`}
    >
      <Icon className="w-3.5 h-3.5" />
      {Math.abs(change).toFixed(1)}% {unit}
    </Badge>
  );
};

interface EarningShareSectionProps {
  title: string;
  subtitle: string;
  data: { name: string; value: number; percentage: number; type?: 'loyalis' | 'pekarya' }[];
  totalGross: number;
  animateList: boolean;
  type: 'loyalis' | 'pekarya' | 'semua';
  shareOfEarningView: 'treemap' | 'bar' | 'pie';
  selectedShareGroup: { type: 'loyalis' | 'pekarya'; name: string } | null;
  setSelectedShareGroup: React.Dispatch<React.SetStateAction<{ type: 'loyalis' | 'pekarya'; name: string } | null>>;
}

const EarningShareSection: React.FC<EarningShareSectionProps> = ({
  title,
  subtitle,
  data,
  totalGross,
  animateList,
  type,
  shareOfEarningView,
  selectedShareGroup,
  setSelectedShareGroup,
}) => {
  const chartData = useMemo(() => {
    return data.map((item) => {
      const itemType = item.type || (type === 'semua' ? 'loyalis' : type);
      const isSelected = selectedShareGroup && selectedShareGroup.type === itemType && selectedShareGroup.name === item.name;
      const isAnySelected = type === 'semua' ? !!selectedShareGroup : (selectedShareGroup && selectedShareGroup.type === type);
      return {
        ...item,
        itemType,
        isSelected,
        isAnySelected,
      };
    });
  }, [data, selectedShareGroup, type]);

  if (data.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center h-[300px] border border-dashed border-slate-200 rounded-md p-6 bg-slate-50/20 w-full">
        <p className="text-sm text-slate-400 font-medium animate-pulse">Tidak ada data untuk ditampilkan</p>
      </div>
    );
  }

  const handleChartClick = (name: string | undefined, itemType?: 'loyalis' | 'pekarya') => {
    if (!name) return;
    const resolvedType = itemType || (type === 'semua' ? 'loyalis' : type);
    setSelectedShareGroup((prev) => {
      if (prev && prev.type === resolvedType && prev.name === name) {
        return null; // Toggle off
      }
      return { type: resolvedType, name };
    });
  };

  const CustomizedTreemapContent = (props: any) => {
    const { x, y, width, height, index, name, value, percentage, isSelected, isAnySelected, itemType, depth } = props;
    
    // Ignore root node and nodes without name
    if (depth === 0 || !name) return null;

    const colorInfo = getGroupColorInfo(name, index);
    const cellOpacity = isAnySelected ? (isSelected ? 1.0 : 0.18) : 0.85;

    const maxNameChars = Math.max(8, Math.floor((width - 24) / 7));
    const truncatedName = name.length > maxNameChars ? `${name.substring(0, maxNameChars)}…` : name;
    const valueText = value !== undefined && percentage !== undefined
      ? `${formatIDR(value)} (${percentage.toFixed(1)}%)`
      : '';

    const showName = width > 50 && height > 24;
    const showValue = width > 70 && height > 44 && valueText;

    return (
      <g className="cursor-pointer" onClick={() => handleChartClick(name, itemType)}>
        <rect
          x={x}
          y={y}
          width={width}
          height={height}
          fill={colorInfo.hex}
          stroke={isSelected ? '#4f46e5' : '#ffffff'}
          strokeWidth={isSelected ? 3 : 1.5}
          opacity={cellOpacity}
          rx={4}
          ry={4}
        />
        {showName && (
          <text
            x={x + 8}
            y={y + 16}
            className="treemap-label"
            fill="#000000"
            fontSize={10}
            fontWeight={600}
            textAnchor="start"
          >
            {truncatedName}
          </text>
        )}
        {showValue && (
          <text
            x={x + 8}
            y={y + 29}
            className="treemap-label-sub"
            fill="#000000"
            fontSize={9}
            fontWeight={500}
            textAnchor="start"
          >
            {valueText}
          </text>
        )}
      </g>
    );
  };


  return (
    <div className="flex flex-col justify-between flex-1 w-full">
      <div>
        <div className="mb-4">
          <h4 className="text-sm font-bold text-slate-700">{title}</h4>
          <p className="text-[11px] text-slate-400 mt-0.5">{subtitle}</p>
        </div>

        {shareOfEarningView === 'treemap' ? (
          <div className="w-full" style={{ height: type === 'semua' ? 450 : 300, minWidth: 0 }}>
            <ResponsiveContainer width="100%" height="100%" minWidth={0} minHeight={0} initialDimension={{ width: 100, height: 100 }}>
              <Treemap
                width={100}
                height={100}
                data={chartData}
                dataKey="value"
                aspectRatio={4 / 3}
                stroke="#fff"
                content={<CustomizedTreemapContent />}
              />
            </ResponsiveContainer>
          </div>
        ) : shareOfEarningView === 'bar' ? (
          <div className="w-full" style={{ height: type === 'semua' ? 450 : 300, minWidth: 0 }}>
            <ResponsiveContainer width="100%" height="100%" minWidth={0} minHeight={0} initialDimension={{ width: 100, height: 100 }}>
              <BarChart layout="vertical" width={100} height={100} data={chartData} margin={{ top: 10, right: 30, left: 10, bottom: 10 }}>
                <CartesianGrid strokeDasharray="3 3" horizontal={false} stroke="#f1f5f9" />
                <XAxis
                  type="number"
                  tickFormatter={(val) => `Rp ${val / 1000000}jt`}
                  tick={{ fill: '#64748b', fontSize: 10, fontWeight: 500 }}
                  tickLine={false}
                  axisLine={false}
                />
                <YAxis
                  dataKey="name"
                  type="category"
                  tickFormatter={(val) => val.length > 20 ? `${val.substring(0, 20)}...` : val}
                  tick={{ fill: '#64748b', fontSize: 9, fontWeight: 500 }}
                  tickLine={false}
                  axisLine={false}
                  width={120}
                />
                <Tooltip formatter={(value: any) => formatIDR(value)} />
                <Bar dataKey="value" radius={[0, 4, 4, 0]} onClick={(entry: any) => handleChartClick(entry.name, entry.itemType || entry.payload?.itemType)}>
                  {chartData.map((entry, idx) => {
                    const isSelected = entry.isSelected;
                    const isAnySelected = entry.isAnySelected;
                    const cellOpacity = isAnySelected ? (isSelected ? 1.0 : 0.18) : 0.85;
                    const colorInfo = getGroupColorInfo(entry.name, idx);
                    return (
                      <Cell 
                        key={`cell-${idx}`} 
                        fill={colorInfo.hex} 
                        opacity={cellOpacity}
                        stroke={isSelected ? '#4f46e5' : 'none'}
                        strokeWidth={isSelected ? 2.5 : 0}
                        className="cursor-pointer transition-all duration-200 outline-none"
                      />
                    );
                  })}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        ) : (
          <div className="w-full h-[300px]" style={{ minWidth: 0 }}>
            <ResponsiveContainer width="100%" height="100%" minWidth={0} minHeight={0} initialDimension={{ width: 100, height: 100 }}>
              <PieChart width={100} height={100}>
                <Legend
                  verticalAlign="top"
                  align="left"
                  layout="vertical"
                  content={(props: any) => {
                    const { payload } = props;
                    if (!payload) return null;
                    const sortedPayload = [...payload].sort((a, b) => {
                      const valA = a.payload?.value ?? 0;
                      const valB = b.payload?.value ?? 0;
                      return valB - valA;
                    });
                    return (
                      <div className="flex flex-col gap-1.5 pb-3">
                        {sortedPayload.map((entry, idx) => {
                          const name = entry.payload?.name;
                          return (
                            <div 
                              key={entry.value || idx} 
                              onClick={() => handleChartClick(name, entry.payload?.itemType || entry.payload?.payload?.itemType)}
                              className="flex items-center gap-2 text-[11px] font-bold text-slate-600 cursor-pointer"
                            >
                              <span className="w-2 h-2 rounded-full" style={{ backgroundColor: entry.color }} />
                              <span>{formatIDR(entry.payload?.value ?? 0)}</span>
                            </div>
                          );
                        })}
                      </div>
                    );
                  }}
                />
                <Pie
                  data={chartData}
                  cx="50%"
                  cy="50%"
                  labelLine={true}
                  label={({ name, percent }) => `${name}: ${(percent !== undefined ? percent * 100 : 0).toFixed(1)}%`}
                  outerRadius={80}
                  dataKey="value"
                  nameKey="name"
                  startAngle={90}
                  endAngle={-270}
                  onClick={(entry: any) => handleChartClick(entry.name, entry.itemType || entry.payload?.itemType)}
                >
                  {chartData.map((entry, idx) => {
                    const isSelected = entry.isSelected;
                    const isAnySelected = entry.isAnySelected;
                    const cellOpacity = isAnySelected ? (isSelected ? 1.0 : 0.18) : 0.85;
                    const colorInfo = getGroupColorInfo(entry.name, idx);
                    return (
                      <Cell 
                        key={`cell-${idx}`} 
                        fill={colorInfo.hex} 
                        opacity={cellOpacity}
                        stroke={isSelected ? '#4f46e5' : '#fff'}
                        strokeWidth={isSelected ? 2.5 : 1}
                        className="cursor-pointer transition-all duration-200 outline-none"
                      />
                    );
                  })}
                </Pie>
                <Tooltip formatter={(value: any) => formatIDR(value)} />
              </PieChart>
            </ResponsiveContainer>
          </div>
        )}
      </div>
    </div>
  );
};

export default function TreasuryDashboard() {
  const { user, profile, loading: authLoading } = useAuth();

  const {
    employeesLoyalis,
    employeesBlueCollar,
    salaryMatrixBlue,
    salaryMatrixWhite,
    functionalAllowanceMap,
    kepangkatanAllowanceMap,
    koperasiDeductions,
    koperasiSavings,
    loading: contextLoading
  } = useDashboardData();

  // Component states
  const [mounted, setMounted] = useState(false);
  const [progress, setProgress] = useState(0);
  const [selectedPeriod, setSelectedPeriod] = useState<string>(getCurrentPeriod);
  const [filterCollar, setFilterCollar] = useState<'semua' | 'pekarya' | 'loyalis'>('semua');
  const [selectedTrendMetric, setSelectedTrendMetric] = useState<PayrollTrendMetric>('gross');
  const [deductionsView, setDeductionsView] = useState<'treemap' | 'pie' | 'bar'>('treemap');
  const [earningsView, setEarningsView] = useState<'treemap' | 'pie' | 'bar'>('treemap');
  const [animateBars, setAnimateBars] = useState(false);
  const [animateListBars, setAnimateListBars] = useState(false);
  const [animateEarningsListBars, setAnimateEarningsListBars] = useState(false);
  const [shareOfEarningView, setShareOfEarningView] = useState<'treemap' | 'bar' | 'pie'>('treemap');
  const [animateShareOfEarningListBars, setAnimateShareOfEarningListBars] = useState(false);
  const [selectedShareGroup, setSelectedShareGroup] = useState<{ type: 'loyalis' | 'pekarya'; name: string } | null>(null);

  // Hydration prevention & starting animation trigger on mount
  useEffect(() => {
    setMounted(true);
    const timer = setTimeout(() => {
      setAnimateBars(true);
    }, 100);

    setProgress(0);
    const progressTimer = setInterval(() => {
      setProgress((prev) => {
        if (prev >= 90) return prev;
        const diff = Math.random() * 15 + 5;
        return Math.min(prev + diff, 90);
      });
    }, 100);

    return () => {
      clearTimeout(timer);
      clearInterval(progressTimer);
    };
  }, []);

  // Trigger starting animation on the deduction bars when toggling to 'Treemap' view
  useEffect(() => {
    if (deductionsView === 'treemap') {
      setAnimateListBars(false);
      const timer = setTimeout(() => {
        setAnimateListBars(true);
      }, 50);
      return () => clearTimeout(timer);
    }
  }, [deductionsView]);

  // Trigger starting animation on the earning bars when toggling to 'Treemap' view
  useEffect(() => {
    if (earningsView === 'treemap') {
      setAnimateEarningsListBars(false);
      const timer = setTimeout(() => {
        setAnimateEarningsListBars(true);
      }, 50);
      return () => clearTimeout(timer);
    }
  }, [earningsView]);

  // Trigger starting animation on the share of earning bars when toggling to 'Treemap' view
  useEffect(() => {
    if (shareOfEarningView === 'treemap') {
      setAnimateShareOfEarningListBars(false);
      const timer = setTimeout(() => {
        setAnimateShareOfEarningListBars(true);
      }, 50);
      return () => clearTimeout(timer);
    }
  }, [shareOfEarningView]);

  // Reset selected Share of Earning group when page filters change
  useEffect(() => {
    setSelectedShareGroup(null);
  }, [filterCollar, selectedPeriod]);

  // Settled months (imported or closed) arrive already added up from the server.
  // Only open months are calculated here, so only their slips and inputs load.
  const queryClient = useQueryClient();
  const canView = Boolean(profile && canVerifyPayroll(profile.role));
  const currentPeriod = getCurrentPeriod();

  const periodsQuery = useDashboardPayrollPeriods(canView);
  const payrollPeriods = periodsQuery.data;
  const settledKey = useMemo(() => Object.keys(payrollPeriods ?? {})
    .filter(period => isSettledPayrollPeriod(period, payrollPeriods?.[period]))
    .sort()
    .join(','), [payrollPeriods]);
  const historyQuery = useDashboardHistory(settledKey, canView && !!payrollPeriods);
  const history = historyQuery.data;

  const firstOpenPeriod = useMemo(() => payrollPeriodsThrough(currentPeriod)
    .find(period => !isSettledPayrollPeriod(period, payrollPeriods?.[period])) ?? nextPayrollPeriod(currentPeriod),
  [currentPeriod, payrollPeriods]);
  const liveQuery = useDashboardLiveInputs(firstOpenPeriod, canView && !!payrollPeriods);
  const liveInputs = liveQuery.data;

  // January 2026 through this month, plus any later month that already has slips.
  const sortedPeriods = useMemo(() => [...new Set([
    ...payrollPeriodsThrough(currentPeriod),
    ...Object.keys(liveInputs?.slips ?? {}).filter(period => period > currentPeriod),
  ])].sort(), [currentPeriod, liveInputs]);
  const isOpenPeriod = useCallback(
    (period: string) => !isSettledPayrollPeriod(period, payrollPeriods?.[period]),
    [payrollPeriods],
  );

  const liveRosters = useMemo(() => {
    if (contextLoading || !liveInputs) return {};
    return Object.fromEntries(sortedPeriods.filter(isOpenPeriod).map(period => [period, resolveDashboardPeriodRoster({
      period,
      periodData: payrollPeriods?.[period],
      loyalisEmployees: employeesLoyalis,
      blueEmployees: employeesBlueCollar,
      slips: liveInputs.slips[period] || {},
    })]));
  }, [contextLoading, liveInputs, sortedPeriods, isOpenPeriod, payrollPeriods, employeesLoyalis, employeesBlueCollar]);

  // Open months where a Pekarya has no saved slip yet need the server-side
  // Pekarya calculation; everyone else is read from their saved slip.
  const periodsNeedingPreview = useMemo(() => Object.entries(liveRosters)
    .filter(([, roster]) => roster.members.some(
      member => member.collar === 'pekarya' && !Array.isArray(member.slip?.earnings),
    ))
    .map(([period]) => period), [liveRosters]);

  // The shared Pekarya earnings preview (matrix-sourced Gaji Pokok, approved
  // activity/event SPJ, published-or-estimated attendance) — loaded only
  // when needed and cached in memory across session views.
  const [pekaryaPreviewsByPeriod, setPekaryaPreviewsByPeriod] = useState<
    Record<string, Record<string, PekaryaSlipPreview>>
  >(() => readPekaryaSessionCache());
  const [pekaryaPreviewErrorsByPeriod, setPekaryaPreviewErrorsByPeriod] =
    useState<Record<string, string>>({});
  const [pekaryaPreviewsLoading, setPekaryaPreviewsLoading] = useState(false);

  // In-flight tracker to strictly prevent duplicate parallel fetches
  const inFlightFetches = useRef<Set<string>>(new Set());
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  // Which periods still need previews loaded?
  const pendingPeriods = useMemo(() => {
    return periodsNeedingPreview.filter(
      (period) =>
        !(period in pekaryaPreviewsByPeriod) &&
        !(period in pekaryaPreviewErrorsByPeriod),
    );
  }, [periodsNeedingPreview, pekaryaPreviewsByPeriod, pekaryaPreviewErrorsByPeriod]);

  const pekaryaPreviewsBusy =
    pekaryaPreviewsLoading || pendingPeriods.length > 0;

  const pekaryaPreviewCoverageErrors = periodsNeedingPreview.reduce<
    Record<string, string>
  >((errors, period) => {
    const previews = pekaryaPreviewsByPeriod[period];
    if (!previews) return errors;
    const missingCount = liveRosters[period].members.filter(
      member => member.collar === 'pekarya' &&
        !Array.isArray(member.slip?.earnings) && !previews[member.employee.id],
    ).length;
    if (missingCount > 0) {
      errors[period] =
        `${missingCount} pegawai Pekarya aktif tidak memiliki pratinjau resmi.`;
    }
    return errors;
  }, {});
  const pekaryaPreviewFailures = Object.entries(
    {
      ...pekaryaPreviewCoverageErrors,
      ...pekaryaPreviewErrorsByPeriod,
    },
  ).sort(([left], [right]) => left.localeCompare(right));

  useEffect(() => {
    if (!profile || !canVerifyPayroll(profile.role)) return;

    const periodsToFetch = pendingPeriods.filter(
      (period) => !inFlightFetches.current.has(period),
    );

    if (periodsToFetch.length === 0) {
      if (inFlightFetches.current.size === 0 && pekaryaPreviewsLoading) {
        setPekaryaPreviewsLoading(false);
      }
      return;
    }

    periodsToFetch.forEach((p) => inFlightFetches.current.add(p));
    setPekaryaPreviewsLoading(true);

    periodsToFetch.forEach(async (period) => {
      const periodToken = period.replace('_', '-');
      let previews: Record<string, PekaryaSlipPreview> | null = null;
      let error: string | null = null;

      try {
        const result = await authenticatedJson<{
          previews: Record<string, PekaryaSlipPreview>;
        }>(`/api/payroll/slip-preview?period=${periodToken}`);
        previews = result.previews || {};
      } catch (err) {
        console.error(`Gagal memuat pratinjau slip Pekarya untuk ${period}:`, err);
        error =
          err instanceof Error
            ? err.message
            : 'Gagal memuat pratinjau perhitungan Pekarya.';
      } finally {
        inFlightFetches.current.delete(period);

        if (previews) {
          writePekaryaSessionCache(period, previews);
        }

        if (isMountedRef.current) {
          if (previews) {
            setPekaryaPreviewsByPeriod((prev) => ({
              ...prev,
              [period]: previews!,
            }));
          }

          if (error) {
            setPekaryaPreviewErrorsByPeriod((prev) => ({
              ...prev,
              [period]: error!,
            }));
          } else {
            setPekaryaPreviewErrorsByPeriod((prev) => {
              if (!(period in prev)) return prev;
              const next = { ...prev };
              delete next[period];
              return next;
            });
          }

          if (inFlightFetches.current.size === 0) {
            setPekaryaPreviewsLoading(false);
          }
        }
      }
    });
  }, [pendingPeriods, profile, pekaryaPreviewsLoading]);

  // An explicit refresh drops every cached figure, not just the selected
  // period's: the trend and the yearly view read the whole range.
  const handleRefresh = useCallback(() => {
    pekaryaSessionCache.clear();
    inFlightFetches.current.clear();
    setPekaryaPreviewsByPeriod({});
    setPekaryaPreviewErrorsByPeriod({});
    void queryClient.invalidateQueries({ queryKey: dashboardPayrollKeys.all });
  }, [queryClient]);

  // Master Active Counts
  const activeStaffCounts = useMemo(() => {
    const activeLoyalis = employeesLoyalis.filter(
      e => e.personal_info?.status === 'AKTIF'
    ).length;

    const activeBlueCollar = employeesBlueCollar.filter(
      e => e.flags?.isActive !== false
    ).length;

    return {
      loyalis: activeLoyalis,
      pekarya: activeBlueCollar,
      total: activeLoyalis + activeBlueCollar,
    };
  }, [employeesLoyalis, employeesBlueCollar]);

  // Open months use the same employee-level values as the payroll page.
  const liveSummaries = useMemo(() => {
    const summaries: Record<string, DashboardPeriodSummary> = {};
    if (!liveInputs || pekaryaPreviewsBusy) return summaries;
    Object.entries(liveRosters).forEach(([period, roster]) => {
      const [year, month] = period.split('_').map(Number);
      const vakasi = liveInputs.vakasi[period];
      summaries[period] = summarizeDashboardPeriod({
        period,
        roster,
        vakasiEvents: vakasi?.vakasiEvents ?? [],
        slipDataFor: member => buildDashboardSlipData(member.employee, member.collar, member.slip, {
          targetDate: new Date(year, month - 1, 1),
          isClosed: false,
          salaryMatrix: member.collar === 'loyalis' ? salaryMatrixWhite : salaryMatrixBlue,
          uraianMap: liveInputs.uraian,
          vakasiTambahanMap: vakasi?.vakasiTambahanMap ?? {},
          vakasiTambahanListMap: vakasi?.vakasiTambahanListMap ?? {},
          functionalAllowanceMap,
          kepangkatanAllowanceMap,
          koperasiDeductions,
          koperasiSavings,
          loyalisPresenceData: liveInputs.presence[period] ?? null,
          pekaryaPreviews: pekaryaPreviewsByPeriod[period],
        }),
      });
    });
    return summaries;
  }, [
    liveInputs,
    liveRosters,
    pekaryaPreviewsBusy,
    pekaryaPreviewsByPeriod,
    salaryMatrixBlue,
    salaryMatrixWhite,
    functionalAllowanceMap,
    kepangkatanAllowanceMap,
    koperasiDeductions,
    koperasiSavings,
  ]);

  const summaries = useMemo<Record<string, DashboardPeriodSummary>>(
    () => ({ ...history, ...liveSummaries }),
    [history, liveSummaries],
  );
  const periodRosterFailures = Object.values(summaries)
    .filter(summary => summary.issues.length > 0)
    .sort((left, right) => left.period.localeCompare(right.period));
  const isRefreshing = periodsQuery.isFetching || historyQuery.isFetching || liveQuery.isFetching || pekaryaPreviewsBusy;
  // A settled month the server knows nothing about must not pass as Rp 0.
  const missingSettledPeriods = history && !isRefreshing
    ? sortedPeriods.filter(period => !isOpenPeriod(period) && !history[period])
    : [];
  const dashboardDataError = periodsQuery.isError || historyQuery.isError || liveQuery.isError
    ? 'Data slip atau rincian perhitungan periode belum dapat dimuat. Tekan tombol segarkan untuk mencoba kembali.'
    : missingSettledPeriods.length > 0
      ? `Slip tersimpan tidak ditemukan untuk ${missingSettledPeriods.map(formatPeriodLabel).join(', ')}.`
      : null;

  const collarFilter = filterCollar === 'semua' ? undefined : filterCollar;

  // The trend and the yearly view cover the same months, so the points on the
  // chart add up to the yearly card.
  const trendPeriods = useMemo(
    () => sortedPeriods.filter(period => period <= currentPeriod),
    [sortedPeriods, currentPeriod],
  );
  const availableYears = useMemo(
    () => [...new Set(trendPeriods.map(period => period.slice(0, 4)))].sort().reverse(),
    [trendPeriods],
  );
  const isYear = isYearSelection(selectedPeriod);
  const selectedMonths = useMemo(
    () => isYear ? trendPeriods.filter(period => period.startsWith(`${selectedPeriod}_`)) : [selectedPeriod],
    [isYear, selectedPeriod, trendPeriods],
  );

  // A month is shown as soon as its own figures are in; the year and the trend
  // wait for every month they add up.
  const isPeriodReady = (period: string) => period in summaries;
  const selectionReady = !!payrollPeriods && selectedMonths.every(isPeriodReady);
  const trendReady = !!payrollPeriods && trendPeriods.every(isPeriodReady);

  const payrollTrendData = useMemo(() => trendPeriods.filter(period => summaries[period]).map(period => {
    const totals = combineDashboardSummaries([summaries[period]], { collar: collarFilter });
    return {
      label: formatPeriodLabel(period),
      gross: totals.gross,
      deductions: totals.deductions,
      net: totals.net,
      staff: totals.employeeCount,
    };
  }), [trendPeriods, summaries, collarFilter]);

  const trendCardClassName = (metric: PayrollTrendMetric) =>
    `group w-full cursor-pointer bg-white/60 backdrop-blur-md p-5 rounded-md border shadow-sm text-left hover:border-indigo-300 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 ${
      selectedTrendMetric === metric
        ? 'border-indigo-500 ring-2 ring-indigo-500'
        : 'border-slate-200/50'
    }`;

  const selectedSummaries = useMemo(
    () => selectedMonths.map(period => summaries[period]).filter(Boolean),
    [selectedMonths, summaries],
  );
  const totals = useMemo(
    () => combineDashboardSummaries(selectedSummaries, { collar: collarFilter }),
    [selectedSummaries, collarFilter],
  );
  const filteredActiveCount = activeStaffCounts[filterCollar === 'semua' ? 'total' : filterCollar];

  // Change against the previous month, or against the same months a year earlier.
  const comparisonPeriods = useMemo(
    () => dashboardComparisonPeriods(selectedMonths, isYear, sortedPeriods),
    [selectedMonths, isYear, sortedPeriods],
  );
  const deltas = useMemo(() => {
    if (!comparisonPeriods?.every(period => summaries[period])) return null;
    const previous = combineDashboardSummaries(
      comparisonPeriods.map(period => summaries[period]),
      { collar: collarFilter },
    );
    return {
      gross: percentChange(totals.gross, previous.gross),
      deductions: percentChange(totals.deductions, previous.deductions),
      tax: percentChange(totals.tax, previous.tax),
      net: percentChange(totals.net, previous.net),
      staff: percentChange(totals.employeeCount, previous.employeeCount),
    };
  }, [comparisonPeriods, summaries, collarFilter, totals]);
  const deltaProps = (metric: 'gross' | 'deductions' | 'tax' | 'net' | 'staff') => ({
    change: comparisonPeriods ? deltas?.[metric] : null,
    hasComparison: !!comparisonPeriods,
    isYear,
  });

  const shareOfEarning = useMemo(
    () => dashboardGroupShares(selectedSummaries, collarFilter),
    [selectedSummaries, collarFilter],
  );

  // Drilldown: the breakdown cards follow the selected SatKer / category.
  const breakdownTotals = useMemo(() => selectedShareGroup
    ? combineDashboardSummaries(selectedSummaries, { collar: selectedShareGroup.type, group: selectedShareGroup.name })
    : totals, [selectedSummaries, selectedShareGroup, totals]);

  const sortedDeductions = useMemo(() => sortBreakdown(breakdownTotals.deductionRows), [breakdownTotals]);
  const sortedEarnings = useMemo(() => sortBreakdown(breakdownTotals.earnings), [breakdownTotals]);
  const chartedDeductions = useMemo(() => largestItems(sortedDeductions), [sortedDeductions]);
  const chartedEarnings = useMemo(() => largestItems(sortedEarnings), [sortedEarnings]);
  const currentFilteredGross = breakdownTotals.gross;
  const currentFilteredDeductions = breakdownTotals.deductions;

  // Selected Period Earnings for Pie Chart (Group < 5% into 'Lainnya')
  const pieEarningsData = useMemo(() => {
    if (currentFilteredGross === 0) return [];
    const mainItems: { name: string; value: number }[] = [];
    let otherSum = 0;

    sortedEarnings.forEach(item => {
      const pct = (item.value / currentFilteredGross) * 100;
      if (pct < 5) {
        otherSum += item.value;
      } else {
        mainItems.push(item);
      }
    });

    if (otherSum > 0) {
      mainItems.push({ name: 'Lainnya', value: otherSum });
    }
    return mainItems;
  }, [sortedEarnings, currentFilteredGross]);

  // Selected Period Deductions for Pie Chart (Group < 5% into 'Lainnya')
  const pieDeductionsData = useMemo(() => {
    if (currentFilteredDeductions === 0) return [];
    const mainItems: { name: string; value: number }[] = [];
    let otherSum = 0;

    sortedDeductions.forEach(item => {
      const pct = (item.value / currentFilteredDeductions) * 100;
      if (pct < 5) {
        otherSum += item.value;
      } else {
        mainItems.push(item);
      }
    });

    if (otherSum > 0) {
      mainItems.push({ name: 'Lainnya', value: otherSum });
    }
    return mainItems;
  }, [sortedDeductions, currentFilteredDeductions]);

  // Custom Chart Tooltip
  const CustomTooltip = ({ active, payload, label }: any) => {
    if (active && payload && payload.length) {
      return (
        <div className="bg-white/95 backdrop-blur-sm p-4 border border-slate-200/80 rounded-md shadow-xl">
          <p className="font-bold text-slate-800 mb-2">{label}</p>
          {payload.map((entry: any, index: number) => (
            <p key={index} className="text-sm font-semibold flex items-center gap-1" style={{ color: entry.stroke || entry.fill }}>
              <span className="w-2.5 h-2.5 rounded-full inline-block" style={{ backgroundColor: entry.stroke || entry.fill }}></span>
              {entry.name}: {formatIDR(entry.value)}
            </p>
          ))}
        </div>
      );
    }
    return null;
  };



  if (authLoading || !mounted) {
    return (
      <div className="min-h-screen bg-gradient-to-br from-slate-50 via-indigo-50/80 to-slate-100 flex items-center justify-center relative overflow-hidden">
        {/* Subtle decorative blobs */}
        <div className="absolute top-0 right-0 w-[600px] h-[600px] rounded-full bg-indigo-100/40 blur-[120px] pointer-events-none" />
        <div className="absolute bottom-0 left-0 w-[500px] h-[500px] rounded-full bg-purple-100/30 blur-[100px] pointer-events-none" />
        <div className="flex flex-col items-center gap-4 relative z-10">
          <div className="w-12 h-12 rounded-md bg-gradient-to-tr from-indigo-500 to-purple-400 flex items-center justify-center shadow-lg shadow-indigo-200">
            <Loader2 className="w-6 h-6 text-white animate-spin" />
          </div>
          <div className="flex flex-col items-center gap-2">
            <p className="text-sm text-slate-500 font-medium animate-pulse font-sans">Memuat Dashboard...</p>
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

  // Double-check authorization
  if (!user || !profile || !canVerifyPayroll(profile.role)) {
    return null; // Route layout will handle redirect
  }

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-50 via-indigo-50/80 to-slate-100 p-6 md:p-8 font-sans selection:bg-indigo-100 relative overflow-hidden text-slate-800">
      {/* Subtle decorative blobs */}
      <div className="absolute top-0 right-0 w-[600px] h-[600px] rounded-full bg-indigo-100/40 blur-[120px] pointer-events-none" />
      <div className="absolute bottom-0 left-0 w-[500px] h-[500px] rounded-full bg-purple-100/30 blur-[100px] pointer-events-none" />
      <div className="max-w-[1400px] mx-auto space-y-4 relative z-10">
        <GlobalHeader />

        {profile.role === 'super_admin' && <StorageUsageMeter />}

        {/* Section 1: Header & Period Selector */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-6 bg-white/40 backdrop-blur-md p-4 sm:p-6 rounded-md border border-slate-200/50 shadow-sm">
          <div>
            <span className="text-indigo-600 text-xs font-bold uppercase tracking-wider">Treasury & Financial Dashboard</span>
            <h1 className="text-3xl font-extrabold tracking-tight text-slate-900 mt-1">
              Yayasan Pesantren Tinggi Darul 'Ulum (YAPETIDU)
            </h1>
          </div>

          {/* Middle: Period Selector & Employee type toggle */}
          <div className="flex min-w-0 flex-col items-start md:items-center gap-2">
            {/* Period Selector */}
            <div className="flex flex-wrap items-center gap-2 bg-white/80 border border-slate-200 px-4 py-2 rounded-md shadow-sm">
              <Calendar className="w-4 h-4 text-indigo-500 shrink-0" />
              <span className="text-sm font-semibold text-slate-700 whitespace-nowrap">Periode Laporan:</span>
              {sortedPeriods.length > 0 ? (
                <div className="flex items-center gap-1.5">
                  <Select value={selectedPeriod} onValueChange={(val) => { if (val) setSelectedPeriod(val); }}>
                    <SelectTrigger className="border-0 bg-transparent p-0 text-sm font-bold text-indigo-600 hover:text-indigo-700 focus:ring-0 focus:ring-offset-0 h-auto cursor-pointer gap-1">
                      <SelectValue placeholder="Pilih Periode">
                        {formatSelectionLabel(selectedPeriod)}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent className="min-w-48 rounded-sm border-slate-200 shadow-md">
                      <SelectGroup>
                        <SelectLabel>Tahunan</SelectLabel>
                        {availableYears.map(year => (
                          <SelectItem key={year} value={year} className="cursor-pointer font-medium hover:bg-slate-50">
                            {formatSelectionLabel(year)}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                      <SelectGroup>
                        <SelectLabel>Bulanan</SelectLabel>
                        {sortedPeriods.map(p => (
                          <SelectItem key={p} value={p} className="cursor-pointer font-medium hover:bg-slate-50">
                            {formatPeriodLabel(p)}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                  <button
                    type="button"
                    onClick={handleRefresh}
                    disabled={isRefreshing}
                    title="Segarkan data semua periode"
                    className="p-1 text-slate-400 hover:text-indigo-600 rounded-sm hover:bg-indigo-50 transition-colors disabled:opacity-40 cursor-pointer"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin text-indigo-600' : ''}`} />
                  </button>
                </div>
              ) : (
                <span className="text-sm font-bold text-slate-400">Belum ada data</span>
              )}
            </div>

            {/* Employee Type Toggle */}
            <div className="flex flex-wrap bg-slate-100 p-1 rounded-md border border-slate-200/60 shadow-sm gap-0.5 max-w-full">
              <button
                type="button"
                onClick={() => setFilterCollar('semua')}
                className={`px-4 py-1.5 text-xs font-bold rounded-sm transition-all cursor-pointer ${filterCollar === 'semua'
                  ? 'bg-white text-indigo-600 shadow-sm'
                  : 'text-slate-500 hover:text-slate-700'
                  }`}
              >
                Semua
              </button>
              <button
                type="button"
                onClick={() => setFilterCollar('pekarya')}
                className={`px-4 py-1.5 text-xs font-bold rounded-sm transition-all cursor-pointer ${filterCollar === 'pekarya'
                  ? 'bg-white text-indigo-600 shadow-sm'
                  : 'text-slate-500 hover:text-slate-700'
                  }`}
              >
                Pekarya
              </button>
              <button
                type="button"
                onClick={() => setFilterCollar('loyalis')}
                className={`px-4 py-1.5 text-xs font-bold rounded-sm transition-all cursor-pointer ${filterCollar === 'loyalis'
                  ? 'bg-white text-indigo-600 shadow-sm'
                  : 'text-slate-500 hover:text-slate-700'
                  }`}
              >
                Loyalis
              </button>
            </div>
          </div>

          {/* Right: Active Staff Badge Container */}
          <div className="w-auto md:w-[240px] flex justify-start md:justify-end shrink-0 self-start md:self-center">
            <div className="flex items-center gap-2 bg-indigo-50/50 border border-indigo-100/50 px-4 py-2 rounded-md shrink-0">
              <Users className="w-4 h-4 text-indigo-600" />
              <span className="text-xs font-medium text-indigo-800">
                {filterCollar === 'pekarya'
                  ? 'Staf Pekarya Aktif Saat Ini:'
                  : filterCollar === 'loyalis'
                    ? 'Staf Loyalis Aktif Saat Ini:'
                    : 'Staf Aktif Saat Ini:'}{' '}
                <span className="font-bold">{filteredActiveCount} orang</span>
              </span>
            </div>
          </div>
        </div>

        {/* Section 1.5: Period Processing Progress Info */}
        {selectionReady && (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-x-6 gap-y-4 bg-slate-50/50 border border-slate-200/50 p-6 rounded-md">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-sm bg-indigo-50 flex items-center justify-center">
                <FileCheck className="w-5 h-5 text-indigo-600" />
              </div>
              <div>
                <p className="text-xs text-slate-500 font-medium">Status Konfirmasi Slip</p>
                <p className="text-sm font-bold text-slate-800">
                  {totals.confirmedCount} / {totals.slipCount} Slip Dikonfirmasi
                </p>
              </div>
            </div>

            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-sm bg-indigo-50 flex items-center justify-center">
                <Activity className="w-5 h-5 text-indigo-600" />
              </div>
              <div className="flex-1">
                <div className="flex items-center justify-between">
                  <p className="text-xs text-slate-500 font-medium">Progress Penyelesaian Gaji</p>
                  <p className="text-xs font-bold text-indigo-600">
                    {totals.slipCount > 0
                      ? Math.min(100, (totals.confirmedCount / totals.slipCount) * 100).toFixed(2)
                      : "0.00"}%
                  </p>
                </div>
                <div className="w-full bg-slate-200 h-1.5 rounded-full mt-1 overflow-hidden">
                  <div
                    className="bg-indigo-600 h-1.5 rounded-full transition-all duration-500"
                    style={{
                      width: `${totals.slipCount > 0 ? Math.min(100, (totals.confirmedCount / totals.slipCount) * 100) : 0}%`
                    }}
                  />
                </div>
              </div>
            </div>

            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-sm bg-amber-50 flex items-center justify-center">
                <AlertCircle className="w-5 h-5 text-amber-600" />
              </div>
              <div>
                <p className="text-xs text-slate-500 font-medium">Menunggu Konfirmasi</p>
                <p className="text-sm font-bold text-slate-800">
                  {Math.max(0, totals.slipCount - totals.confirmedCount)} Slip Gaji
                </p>
              </div>
            </div>
          </div>
        )}

        {dashboardDataError || periodRosterFailures.length > 0 ? (
          <div className="rounded-md border border-rose-200 bg-rose-50 p-6 text-sm text-rose-800">
            <h3 className="font-semibold">Ringkasan Periode Belum Tersedia</h3>
            {dashboardDataError && <p className="mt-2">{dashboardDataError}</p>}
            {periodRosterFailures.map(({ period, issues }) => (
              <p key={period} className="mt-2">{formatPeriodLabel(period)}: {issues.join(' ')}</p>
            ))}
          </div>
        ) : pekaryaPreviewFailures.length > 0 ? (
          <div className="flex min-h-[320px] flex-col items-center justify-center rounded-md border border-rose-200 bg-rose-50/80 p-10 text-center shadow-sm">
            <AlertCircle className="mb-4 h-12 w-12 text-rose-500" />
            <h3 className="text-lg font-bold text-slate-800">
              Pratinjau Payroll Pekarya Tidak Tersedia
            </h3>
            <p className="mt-2 max-w-xl text-sm text-slate-600">
              Ringkasan keuangan disembunyikan agar perhitungan lokal lama tidak
              menggantikan nilai resmi dari server.
            </p>
            <div className="mt-4 max-w-xl space-y-1 text-xs text-rose-700">
              {pekaryaPreviewFailures.slice(0, 4).map(([period, message]) => (
                <p key={period}>
                  {formatPeriodLabel(period)}: {message}
                </p>
              ))}
              {pekaryaPreviewFailures.length > 4 && (
                <p>…dan {pekaryaPreviewFailures.length - 4} periode lainnya.</p>
              )}
            </div>
            <Button
              type="button"
              className="mt-6 rounded-sm bg-rose-600 text-white hover:bg-rose-700"
              onClick={handleRefresh}
            >
              <RefreshCw className="mr-2 h-4 w-4" />
              Coba Lagi
            </Button>
          </div>
        ) : !selectionReady ? (
          <div className="h-[400px] flex flex-col items-center justify-center bg-white/40 border border-slate-200/50 rounded-md">
            <Loader2 className="w-8 h-8 text-indigo-600 animate-spin" />
            <p className="text-slate-500 text-sm mt-3 font-medium">Sedang memproses data keuangan...</p>
          </div>
        ) : totals.slipCount === 0 ? (
          <div className="p-12 text-center bg-white/60 backdrop-blur-md border border-slate-200/50 rounded-md shadow-sm">
            <AlertCircle className="w-12 h-12 text-amber-500 mx-auto mb-4" />
            <h3 className="text-lg font-bold text-slate-800 mb-1">Belum Ada Data Slip Gaji</h3>
            <p className="text-slate-500 text-sm max-w-md mx-auto">
              Tidak ditemukan data slip gaji di sistem. Silakan masuk ke modul Validasi Gaji untuk men-generate slip baru.
            </p>
            <Link href="/dashboard/payroll" className="inline-block mt-4">
              <Button className="rounded-sm bg-indigo-600 hover:bg-indigo-700 text-white cursor-pointer">
                Generasikan Payroll
              </Button>
            </Link>
          </div>
        ) : (
          <>
            {/* Section 2: Summary Metric Cards */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-4">

              {/* Card 1: Gross Revenue / Expenses */}
              <button
                type="button"
                className={trendCardClassName('gross')}
                aria-label={PAYROLL_TREND_METRICS.gross}
                aria-pressed={selectedTrendMetric === 'gross'}
                aria-controls="payroll-trend-chart"
                onClick={() => setSelectedTrendMetric('gross')}
              >
                <div className="flex items-center justify-between mb-4">
                  <div className="space-y-0.5">
                    <p className="text-xs font-bold text-slate-500 uppercase tracking-wider">Total Pendapatan Kotor</p>
                    <p className="text-slate-400 text-[11px]">Sebelum potongan dan pajak</p>
                  </div>
                  <div className="w-10 h-10 rounded-sm bg-emerald-50 flex items-center justify-center text-emerald-600 group-hover:bg-emerald-100 transition-colors">
                    <Banknote className="w-5 h-5" />
                  </div>
                </div>
                <div className="@container space-y-3">
                  <div className="text-lg @min-[13.5rem]:text-2xl font-black text-slate-900 tracking-tight whitespace-nowrap">
                    {formatIDR(totals.gross)}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <DeltaBadge {...deltaProps('gross')} riseIsGood />
                  </div>
                </div>
              </button>

              {/* Card 2: Total Deductions */}
              <button
                type="button"
                className={trendCardClassName('deductions')}
                aria-label={PAYROLL_TREND_METRICS.deductions}
                aria-pressed={selectedTrendMetric === 'deductions'}
                aria-controls="payroll-trend-chart"
                onClick={() => setSelectedTrendMetric('deductions')}
              >
                <div className="flex items-center justify-between mb-4">
                  <div className="space-y-0.5">
                    <p className="text-xs font-bold text-slate-500 uppercase tracking-wider">Total Potongan Gaji</p>
                    <p className="text-slate-400 text-[11px]">BPJS, Koperasi, Zakat (tanpa pajak)</p>
                  </div>
                  <div className="w-10 h-10 rounded-sm bg-rose-50 flex items-center justify-center text-rose-600 group-hover:bg-rose-100 transition-colors">
                    <Scissors className="w-5 h-5" />
                  </div>
                </div>
                <div className="@container space-y-3">
                  <div className="text-lg @min-[13.5rem]:text-2xl font-black text-slate-900 tracking-tight whitespace-nowrap">
                    {formatIDR(totals.deductions)}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <DeltaBadge {...deltaProps('deductions')} riseIsGood={false} />
                  </div>
                </div>
              </button>

              {/* Card 3: Income Tax */}
              <div className="group bg-white/60 backdrop-blur-md p-5 rounded-md border border-slate-200/50 shadow-sm hover:shadow-lg hover:border-amber-200/60 hover:-translate-y-0.5 transition-all duration-300">
                <div className="flex items-center justify-between mb-4">
                  <div className="space-y-0.5">
                    <p className="text-xs font-bold text-slate-500 uppercase tracking-wider">Total Pajak Penghasilan</p>
                    <p className="text-slate-400 text-[11px]">Tarif 5% • {totals.taxedCount} pegawai</p>
                  </div>
                  <div className="w-10 h-10 rounded-sm bg-amber-50 flex items-center justify-center text-amber-600 group-hover:bg-amber-100 transition-colors">
                    <Percent className="w-5 h-5" />
                  </div>
                </div>
                <div className="@container space-y-3">
                  <div className="text-lg @min-[13.5rem]:text-2xl font-black text-amber-600 tracking-tight whitespace-nowrap">
                    {formatIDR(totals.tax)}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <DeltaBadge {...deltaProps('tax')} riseIsGood={false} />
                  </div>
                </div>
              </div>

              {/* Card 4: Net Salary (Payout Expense) */}
              <button
                type="button"
                className={trendCardClassName('net')}
                aria-label={PAYROLL_TREND_METRICS.net}
                aria-pressed={selectedTrendMetric === 'net'}
                aria-controls="payroll-trend-chart"
                onClick={() => setSelectedTrendMetric('net')}
              >
                <div className="flex items-center justify-between mb-4">
                  <div className="space-y-0.5">
                    <p className="text-xs font-bold text-slate-500 uppercase tracking-wider">Total Gaji Bersih</p>
                    <p className="text-slate-400 text-[11px]">Kas setelah potongan dan pajak</p>
                  </div>
                  <div className="w-10 h-10 rounded-sm bg-indigo-50 flex items-center justify-center text-indigo-600 group-hover:bg-indigo-100 transition-colors">
                    <DollarSign className="w-5 h-5" />
                  </div>
                </div>
                <div className="@container space-y-3">
                  <div className="text-lg @min-[13.5rem]:text-2xl font-black text-indigo-600 tracking-tight whitespace-nowrap">
                    {formatIDR(totals.net)}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <DeltaBadge {...deltaProps('net')} riseIsGood />
                  </div>
                </div>
              </button>

              {/* Card 5: Confirmed Staff Count */}
              <button
                type="button"
                className={trendCardClassName('staff')}
                aria-label={PAYROLL_TREND_METRICS.staff}
                aria-pressed={selectedTrendMetric === 'staff'}
                aria-controls="payroll-trend-chart"
                onClick={() => setSelectedTrendMetric('staff')}
              >
                <div className="flex items-center justify-between mb-4">
                  <div className="space-y-0.5">
                    <p className="text-xs font-bold text-slate-500 uppercase tracking-wider">Pegawai Terhitung</p>
                    <p className="text-slate-400 text-[11px]">
                      {isYear
                        ? `Orang berbeda sepanjang ${selectedPeriod}`
                        : summaries[selectedPeriod]?.source === 'sealed_roster'
                          ? 'Daftar pegawai saat penutupan'
                          : summaries[selectedPeriod]?.source === 'saved_slips'
                            ? 'Berdasarkan slip tersimpan'
                            : 'Termasuk draft & pratinjau periode ini'}
                    </p>
                  </div>
                  <div className="w-10 h-10 rounded-sm bg-slate-100 flex items-center justify-center text-slate-600 group-hover:bg-slate-200 transition-colors">
                    <CheckCircle className="w-5 h-5" />
                  </div>
                </div>
                <div className="space-y-3">
                  <div className="text-2xl font-black text-slate-900 tracking-tight">
                    {totals.employeeCount} <span className="text-sm font-bold text-slate-400">Pegawai</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <DeltaBadge {...deltaProps('staff')} riseIsGood />
                  </div>
                </div>
              </button>

            </div>

            <section
              id="payroll-trend-chart"
              aria-labelledby="payroll-trend-title"
              className="min-w-0 rounded-md border border-slate-200/50 bg-white/60 p-4 sm:p-6"
            >
              <div className="mb-6 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 id="payroll-trend-title" aria-live="polite" className="text-base font-semibold text-slate-800">
                    Tren {PAYROLL_TREND_METRICS[selectedTrendMetric]}
                  </h3>
                  <p className="mt-1 text-xs text-slate-500">Skala menyesuaikan rentang data.</p>
                </div>
                <p className="text-xs text-slate-500">
                  {formatPeriodLabel(trendPeriods[0])} – {formatPeriodLabel(currentPeriod)}
                </p>
              </div>
              <div className="h-[260px] min-w-0 sm:h-[320px]">
                {!trendReady ? (
                  <div className="flex h-full flex-col items-center justify-center" role="status">
                    <Loader2 className="h-6 w-6 animate-spin text-indigo-600" />
                    <p className="mt-2 text-xs font-medium text-slate-500">Memuat tren sejak {formatPeriodLabel(trendPeriods[0])}...</p>
                  </div>
                ) : (
                  <ResponsiveContainer width="100%" height="100%" minWidth={0}>
                    <LineChart
                      key={`payroll-trend-chart-${selectedTrendMetric}`}
                      data={payrollTrendData}
                      accessibilityLayer
                      margin={{ top: 12, right: 16, left: 0, bottom: 8 }}
                    >
                      <CartesianGrid vertical={false} stroke="#e2e8f0" strokeDasharray="3 3" />
                      <XAxis
                        dataKey="label"
                        tickFormatter={(label: string) => label.replace(/^(\S+) /, (month) => `${month.trim().slice(0, 3)} `)}
                        tick={{ fill: '#64748b', fontSize: 12 }}
                        tickLine={false}
                        axisLine={false}
                        tickMargin={12}
                        minTickGap={8}
                      />
                      <YAxis
                        tickFormatter={selectedTrendMetric === 'staff'
                          ? (value: number) => value.toLocaleString('id-ID')
                          : formatCompactIDR}
                        allowDecimals={false}
                        domain={selectedTrendMetric === 'staff' ? employeeCountDomain : payrollAmountDomain}
                        tick={{ fill: '#64748b', fontSize: 12 }}
                        tickLine={false}
                        axisLine={false}
                        width={76}
                      />
                      <Tooltip
                        formatter={(value) => [
                          selectedTrendMetric === 'staff'
                            ? `${Number(value).toLocaleString('id-ID')} pegawai`
                            : formatIDR(Number(value)),
                          PAYROLL_TREND_METRICS[selectedTrendMetric],
                        ]}
                        contentStyle={{ borderRadius: 12, borderColor: '#e2e8f0', fontSize: 12 }}
                      />
                      <Line
                        type="linear"
                        dataKey={selectedTrendMetric}
                        name={PAYROLL_TREND_METRICS[selectedTrendMetric]}
                        stroke="#4f46e5"
                        strokeWidth={3}
                        dot={{ r: 4, fill: '#4f46e5', stroke: '#fff', strokeWidth: 2 }}
                        activeDot={{ r: 6, strokeWidth: 2 }}
                        isAnimationActive={false}
                      >
                        {selectedTrendMetric === 'staff' && (
                          <LabelList
                            dataKey="staff"
                            position="top"
                            offset={10}
                            fill="#4f46e5"
                            fontSize={12}
                            fontWeight={600}
                            formatter={(value) => Number(value).toLocaleString('id-ID')}
                          />
                        )}
                      </Line>
                    </LineChart>
                  </ResponsiveContainer>
                )}
              </div>
            </section>

            {/* Section 3: Share of Earning Breakdown */}
            <div className="bg-white/60 backdrop-blur-md rounded-md border border-slate-200/50 shadow-sm overflow-hidden">
              <div className="bg-slate-50/30 border-b border-slate-100/80 p-6 flex flex-row items-center justify-between flex-wrap gap-4">
                <div className="flex flex-col md:flex-row md:items-center gap-4">
                  <div>
                    <h3 className="text-lg font-bold text-slate-800 flex items-center gap-2">
                      <PieIcon className="w-5 h-5 text-indigo-500" /> Proporsi Pengeluaran Gaji (Share of Earning)
                    </h3>
                    <div className="flex items-center gap-2 flex-wrap mt-0.5">
                      <p className="text-xs text-slate-500">
                        Distribusi total pendapatan kotor berdasarkan Satuan Kerja (Loyalis) dan Kategori Kerja (Pekarya) pada periode {formatSelectionLabel(selectedPeriod)}
                      </p>
                      {selectedShareGroup && (
                        <Badge 
                          variant="outline" 
                          className="bg-indigo-50 text-indigo-700 border-indigo-200/80 rounded-sm py-0.5 px-2 flex items-center gap-1.5 text-[10px] font-bold cursor-pointer hover:bg-rose-50 hover:text-rose-700 hover:border-rose-200 transition-colors"
                          onClick={() => setSelectedShareGroup(null)}
                          title="Klik untuk menghapus filter"
                        >
                          Filter: {selectedShareGroup.name}
                          <span className="font-bold text-[11px] hover:text-rose-900 shrink-0">×</span>
                        </Badge>
                      )}
                    </div>
                  </div>
                </div>

                <div className="flex bg-slate-100/80 p-0.5 rounded-sm border border-slate-200/60 shadow-sm gap-0.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => setShareOfEarningView('treemap')}
                    className={`px-3 py-1 text-[11px] font-bold rounded-sm transition-all cursor-pointer ${shareOfEarningView === 'treemap'
                      ? 'bg-white text-indigo-600 shadow-sm'
                      : 'text-slate-500 hover:text-slate-700'
                      }`}
                  >
                    Treemap
                  </button>
                  <button
                    type="button"
                    onClick={() => setShareOfEarningView('bar')}
                    className={`px-3 py-1 text-[11px] font-bold rounded-sm transition-all cursor-pointer ${shareOfEarningView === 'bar'
                      ? 'bg-white text-indigo-600 shadow-sm'
                      : 'text-slate-500 hover:text-slate-700'
                      }`}
                  >
                    Bar Graph
                  </button>
                  <button
                    type="button"
                    onClick={() => setShareOfEarningView('pie')}
                    className={`px-3 py-1 text-[11px] font-bold rounded-sm transition-all cursor-pointer ${shareOfEarningView === 'pie'
                      ? 'bg-white text-indigo-600 shadow-sm'
                      : 'text-slate-500 hover:text-slate-700'
                      }`}
                  >
                    Pie Chart
                  </button>
                </div>
              </div>

              <div className="p-6">
                {filterCollar === 'semua' ? (
                  <div className="w-full">
                    <EarningShareSection
                      title="Semua Staf (Loyalis & Pekarya)"
                      subtitle="Distribusi total pendapatan kotor berdasarkan Satuan Kerja (Loyalis) dan Kategori Kerja (Pekarya)"
                      data={shareOfEarning}
                      totalGross={totals.gross}
                      animateList={animateShareOfEarningListBars}
                      type="semua"
                      shareOfEarningView={shareOfEarningView}
                      selectedShareGroup={selectedShareGroup}
                      setSelectedShareGroup={setSelectedShareGroup}
                    />
                  </div>
                ) : filterCollar === 'loyalis' ? (
                  <div className="w-full">
                    <EarningShareSection
                      title="Staf Loyalis (Per SatKer)"
                      subtitle="Distribusi total pendapatan kotor Loyalis per Satuan Kerja"
                      data={shareOfEarning}
                      totalGross={totals.gross}
                      animateList={animateShareOfEarningListBars}
                      type="loyalis"
                      shareOfEarningView={shareOfEarningView}
                      selectedShareGroup={selectedShareGroup}
                      setSelectedShareGroup={setSelectedShareGroup}
                    />
                  </div>
                ) : (
                  <div className="w-full">
                    <EarningShareSection
                      title="Staf Pekarya (Per Kategori Kerja)"
                      subtitle="Distribusi total pendapatan kotor Pekarya per Kategori Kerja"
                      data={shareOfEarning}
                      totalGross={totals.gross}
                      animateList={animateShareOfEarningListBars}
                      type="pekarya"
                      shareOfEarningView={shareOfEarningView}
                      selectedShareGroup={selectedShareGroup}
                      setSelectedShareGroup={setSelectedShareGroup}
                    />
                  </div>
                )}
              </div>
            </div>

            {/* Section 4 & 5: Category Breakdown & Deduction Composition */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-x-4 gap-y-4">

              {/* Section 4: Earnings Composition */}
              <div className="bg-white/60 backdrop-blur-md rounded-md border border-slate-200/50 shadow-sm flex flex-col justify-between overflow-hidden">
                <div>
                  <div className="bg-slate-50/30 border-b border-slate-100/80 p-6 flex flex-row justify-between items-center flex-wrap gap-4">
                    <div>
                      <h3 className="text-lg font-bold text-slate-800 flex items-center gap-2">
                        <Banknote className="w-5 h-5 text-indigo-500" /> Komposisi Penerimaan Gaji
                      </h3>
                      <p className="text-xs text-slate-500 mt-0.5">
                        {selectedShareGroup 
                          ? `Rincian alokasi penerimaan kotor untuk kelompok: ${selectedShareGroup.name}`
                          : "Rincian alokasi penerimaan kotor pegawai untuk gaji pokok, tunjangan, vakasi, dll"
                        }
                      </p>
                    </div>

                    <div className="flex bg-slate-100/80 p-0.5 rounded-sm border border-slate-200/60 shadow-sm gap-0.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => setEarningsView('treemap')}
                        className={`px-3 py-1 text-[11px] font-bold rounded-sm transition-all cursor-pointer ${earningsView === 'treemap'
                          ? 'bg-white text-indigo-600 shadow-sm'
                          : 'text-slate-500 hover:text-slate-700'
                          }`}
                      >
                        Treemap
                      </button>
                      <button
                        type="button"
                        onClick={() => setEarningsView('bar')}
                        className={`px-3 py-1 text-[11px] font-bold rounded-sm transition-all cursor-pointer ${earningsView === 'bar'
                          ? 'bg-white text-indigo-600 shadow-sm'
                          : 'text-slate-500 hover:text-slate-700'
                          }`}
                      >
                        Bar Graph
                      </button>
                      <button
                        type="button"
                        onClick={() => setEarningsView('pie')}
                        className={`px-3 py-1 text-[11px] font-bold rounded-sm transition-all cursor-pointer ${earningsView === 'pie'
                          ? 'bg-white text-indigo-600 shadow-sm'
                          : 'text-slate-500 hover:text-slate-700'
                          }`}
                      >
                        Pie Chart
                      </button>
                    </div>
                  </div>

                  <div className="p-6">
                    {sortedEarnings.length === 0 ? (
                      <p className="text-center text-slate-400 text-sm py-12">Tidak ada penerimaan pada periode ini</p>
                    ) : earningsView === 'treemap' ? (
                      <div className="w-full h-[300px]" style={{ minWidth: 0, minHeight: 0 }}>
                        <ResponsiveContainer width="100%" height="100%" minWidth={0} minHeight={0} initialDimension={{ width: 100, height: 100 }}>
                          <Treemap
                            width={100}
                            height={100}
                            data={chartedEarnings}
                            dataKey="value"
                            aspectRatio={4 / 3}
                            stroke="#fff"
                            content={<CustomizedCompositionTreemapContent />}
                          />
                        </ResponsiveContainer>
                      </div>
                    ) : earningsView === 'bar' ? (
                      <div className="w-full h-[300px]" style={{ minWidth: 0, minHeight: 0 }}>
                        <ResponsiveContainer width="100%" height="100%" minWidth={0} minHeight={0} initialDimension={{ width: 100, height: 100 }}>
                          <BarChart data={chartedEarnings} margin={{ top: 10, right: 10, left: 10, bottom: 65 }}>
                            <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#f1f5f9" />
                            <XAxis dataKey="name" tickFormatter={(val) => val.length > 12 ? `${val.substring(0, 12)}...` : val} tick={{ fill: '#64748b', fontSize: 10 }} angle={-45} textAnchor="end" height={60} tickLine={false} axisLine={false} />
                            <YAxis tickFormatter={(val) => `Rp ${val / 1000000}jt`} tick={{ fill: '#64748b', fontSize: 10 }} tickLine={false} axisLine={false} />
                            <Tooltip formatter={(value: any) => formatIDR(value)} />
                            <Bar dataKey="value" radius={[4, 4, 0, 0]}>
                              {chartedEarnings.map((entry, idx) => (
                                <Cell key={`cell-${idx}`} fill={PIE_COLORS[idx % PIE_COLORS.length]} />
                              ))}
                            </Bar>
                          </BarChart>
                        </ResponsiveContainer>
                      </div>
                    ) : (
                      <div className="w-full h-[300px]" style={{ minWidth: 0, minHeight: 0 }}>
                        <ResponsiveContainer width="100%" height="100%" minWidth={0} minHeight={0} initialDimension={{ width: 100, height: 100 }}>
                          <PieChart>
                            <Legend
                              verticalAlign="top"
                              align="left"
                              layout="vertical"
                              content={(props: any) => {
                                const { payload } = props;
                                if (!payload) return null;
                                const sortedPayload = [...payload].sort((a, b) => {
                                  const valA = a.payload?.value ?? 0;
                                  const valB = b.payload?.value ?? 0;
                                  return valB - valA;
                                });
                                return (
                                  <div className="flex flex-col gap-1.5 pb-3">
                                    {sortedPayload.map((entry, idx) => (
                                      <div key={entry.value || idx} className="flex items-center gap-2 text-[11px] font-bold text-slate-600">
                                        <span className="w-2 h-2 rounded-full" style={{ backgroundColor: entry.color }} />
                                        <span>{formatIDR(entry.payload?.value ?? 0)}</span>
                                      </div>
                                    ))}
                                  </div>
                                );
                              }}
                            />
                            <Pie
                              data={pieEarningsData}
                              cx="50%"
                              cy="50%"
                              labelLine={true}
                              label={({ name, percent }) => `${name}: ${(percent !== undefined ? percent * 100 : 0).toFixed(1)}%`}
                              outerRadius={80}
                              dataKey="value"
                              nameKey="name"
                              startAngle={90}
                              endAngle={-270}
                            >
                              {pieEarningsData.map((entry, idx) => (
                                <Cell key={`cell-${idx}`} fill={PIE_COLORS[idx % PIE_COLORS.length]} />
                              ))}
                            </Pie>
                            <Tooltip formatter={(value: any) => formatIDR(value)} />
                          </PieChart>
                        </ResponsiveContainer>
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* Section 5: Deduction Composition */}
              <div className="bg-white/60 backdrop-blur-md rounded-md border border-slate-200/50 shadow-sm flex flex-col justify-between overflow-hidden">
                <div>
                  <div className="bg-slate-50/30 border-b border-slate-100/80 p-6 flex flex-row justify-between items-center flex-wrap gap-4">
                    <div>
                      <h3 className="text-lg font-bold text-slate-800 flex items-center gap-2">
                        <PiggyBank className="w-5 h-5 text-indigo-500" /> Komposisi Potongan Gaji
                      </h3>
                      <p className="text-xs text-slate-500 mt-0.5">
                        {selectedShareGroup 
                          ? `Rincian alokasi potongan untuk kelompok: ${selectedShareGroup.name}`
                          : "Rincian alokasi potongan untuk disalurkan ke BPJS, Koperasi, Yayasan, Zakat dll"
                        }
                      </p>
                    </div>

                    <div className="flex bg-slate-100/80 p-0.5 rounded-sm border border-slate-200/60 shadow-sm gap-0.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => setDeductionsView('treemap')}
                        className={`px-3 py-1 text-[11px] font-bold rounded-sm transition-all cursor-pointer ${deductionsView === 'treemap'
                          ? 'bg-white text-indigo-600 shadow-sm'
                          : 'text-slate-500 hover:text-slate-700'
                          }`}
                      >
                        Treemap
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeductionsView('bar')}
                        className={`px-3 py-1 text-[11px] font-bold rounded-sm transition-all cursor-pointer ${deductionsView === 'bar'
                          ? 'bg-white text-indigo-600 shadow-sm'
                          : 'text-slate-500 hover:text-slate-700'
                          }`}
                      >
                        Bar Graph
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeductionsView('pie')}
                        className={`px-3 py-1 text-[11px] font-bold rounded-sm transition-all cursor-pointer ${deductionsView === 'pie'
                          ? 'bg-white text-indigo-600 shadow-sm'
                          : 'text-slate-500 hover:text-slate-700'
                          }`}
                      >
                        Pie Chart
                      </button>
                    </div>
                  </div>

                  <div className="p-6">
                    {sortedDeductions.length === 0 ? (
                      <p className="text-center text-slate-400 text-sm py-12">Tidak ada potongan terpotong pada periode ini</p>
                    ) : deductionsView === 'treemap' ? (
                      <div className="w-full h-[300px]" style={{ minWidth: 0, minHeight: 0 }}>
                        <ResponsiveContainer width="100%" height="100%" minWidth={0} minHeight={0} initialDimension={{ width: 100, height: 100 }}>
                          <Treemap
                            width={100}
                            height={100}
                            data={chartedDeductions}
                            dataKey="value"
                            aspectRatio={4 / 3}
                            stroke="#fff"
                            content={<CustomizedCompositionTreemapContent />}
                          />
                        </ResponsiveContainer>
                      </div>
                    ) : deductionsView === 'bar' ? (
                      <div className="w-full h-[300px]" style={{ minWidth: 0, minHeight: 0 }}>
                        <ResponsiveContainer width="100%" height="100%" minWidth={0} minHeight={0} initialDimension={{ width: 100, height: 100 }}>
                          <BarChart data={chartedDeductions} margin={{ top: 10, right: 10, left: 10, bottom: 65 }}>
                            <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#f1f5f9" />
                            <XAxis dataKey="name" tickFormatter={(val) => val.length > 12 ? `${val.substring(0, 12)}...` : val} tick={{ fill: '#64748b', fontSize: 10 }} angle={-45} textAnchor="end" height={60} tickLine={false} axisLine={false} />
                            <YAxis tickFormatter={(val) => `Rp ${val / 1000000}jt`} tick={{ fill: '#64748b', fontSize: 10 }} tickLine={false} axisLine={false} />
                            <Tooltip formatter={(value: any) => formatIDR(value)} />
                            <Bar dataKey="value" radius={[4, 4, 0, 0]}>
                              {chartedDeductions.map((entry, idx) => (
                                <Cell key={`cell-${idx}`} fill={PIE_COLORS[idx % PIE_COLORS.length]} />
                              ))}
                            </Bar>
                          </BarChart>
                        </ResponsiveContainer>
                      </div>
                    ) : (
                      <div className="w-full h-[300px]" style={{ minWidth: 0, minHeight: 0 }}>
                        <ResponsiveContainer width="100%" height="100%" minWidth={0} minHeight={0} initialDimension={{ width: 100, height: 100 }}>
                          <PieChart>
                            <Legend
                              verticalAlign="top"
                              align="left"
                              layout="vertical"
                              content={(props: any) => {
                                const { payload } = props;
                                if (!payload) return null;
                                const sortedPayload = [...payload].sort((a, b) => {
                                  const valA = a.payload?.value ?? 0;
                                  const valB = b.payload?.value ?? 0;
                                  return valB - valA;
                                });
                                return (
                                  <div className="flex flex-col gap-1.5 pb-3">
                                    {sortedPayload.map((entry, idx) => (
                                      <div key={entry.value || idx} className="flex items-center gap-2 text-[11px] font-bold text-slate-600">
                                        <span className="w-2 h-2 rounded-full" style={{ backgroundColor: entry.color }} />
                                        <span>{formatIDR(entry.payload?.value ?? 0)}</span>
                                      </div>
                                    ))}
                                  </div>
                                );
                              }}
                            />
                            <Pie
                              data={pieDeductionsData}
                              cx="50%"
                              cy="50%"
                              labelLine={true}
                              label={({ name, percent }) => `${name}: ${(percent !== undefined ? percent * 100 : 0).toFixed(1)}%`}
                              outerRadius={80}
                              dataKey="value"
                              nameKey="name"
                              startAngle={90}
                              endAngle={-270}
                            >
                              {pieDeductionsData.map((entry, idx) => (
                                <Cell key={`cell-${idx}`} fill={PIE_COLORS[idx % PIE_COLORS.length]} />
                              ))}
                            </Pie>
                            <Tooltip formatter={(value: any) => formatIDR(value)} />
                          </PieChart>
                        </ResponsiveContainer>
                      </div>
                    )}
                  </div>
                </div>
              </div>

            </div>

          </>
        )}

      </div>
    </div>
  );
}
