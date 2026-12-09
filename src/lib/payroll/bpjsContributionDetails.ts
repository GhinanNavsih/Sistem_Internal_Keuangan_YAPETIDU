export const BPJS_CONTRIBUTION_START_PERIOD = '2026-12';
export const BPJS_PERIOD_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;
export const SOCIAL_CONTRIBUTION_TITLE = 'Rincian Iuran Jaminan Sosial';
export const SOCIAL_EARNINGS_NOTE = 'Jumlah pendapatan memakai nominal tunjangan.';

export type JkpEnrollment = 'active' | 'inactive' | 'unknown';

export const EMPLOYMENT_CONTRIBUTION_FIELDS = [
  ['jkk', 'Jaminan Kecelakaan Kerja'],
  ['jkm', 'Jaminan Kematian'],
  ['jht', 'Jaminan Hari Tua'],
  ['jp', 'Jaminan Pensiun'],
] as const;

export const HEALTH_CONTRIBUTION_FIELDS = [
  ['employer', 'Porsi Pemberi Kerja'],
  ['employee', 'Porsi Pekerja'],
  ['additionalFamily', 'Porsi Keluarga Tambahan'],
] as const;

type EmploymentAmounts = Record<(typeof EMPLOYMENT_CONTRIBUTION_FIELDS)[number][0], number | null>;
export type BpjsHealthShares = Record<(typeof HEALTH_CONTRIBUTION_FIELDS)[number][0], number | null>;

export interface BpjsContributionDetails {
  effectiveFromPeriod: string;
  employment: (EmploymentAmounts & { total: number | null }) | null;
  healthTotal: number | null;
  healthShares: BpjsHealthShares | null;
  /** Confirmed amounts that qualify as employer-paid retirement contributions for PPh 21. */
  employerPaidRetirement?: { jht: number | null; jp: number | null };
  jkp: JkpEnrollment;
}

export interface BpjsContributionSnapshot extends BpjsContributionDetails {
  period: string;
}

export interface BpjsContributionRequest {
  employeeId: string;
  period?: string;
  collar: 'loyalis' | 'pekarya';
}

export interface BpjsContributionProfile {
  period: string;
  details: BpjsContributionDetails;
  revision: string | null;
  canConfirmTaxFunding?: boolean;
}

export const EMPTY_EMPLOYMENT_AMOUNTS: EmploymentAmounts = { jkk: null, jkm: null, jht: null, jp: null };
export const EMPTY_HEALTH_SHARES: BpjsHealthShares = { employer: null, employee: null, additionalFamily: null };

export function emptyBpjsContributions(period: string): BpjsContributionDetails {
  return { effectiveFromPeriod: period, employment: null, healthTotal: null, healthShares: null, jkp: 'unknown' };
}

export function totalContributionAmounts(amounts: Record<string, number | null>): number | null {
  const values = Object.values(amounts);
  return values.some((value) => value === null) ? null
    : values.reduce<number>((total, value) => total + Math.round((value ?? 0) * 100), 0) / 100;
}

const formatContribution = new Intl.NumberFormat('id-ID', {
  minimumFractionDigits: 0,
  maximumFractionDigits: 2,
});

const formatMonth = new Intl.DateTimeFormat('id-ID', {
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
});

export function bpjsPeriodLabel(period: string): string {
  return formatMonth.format(new Date(period + '-01T00:00:00Z'));
}

const socialPayrollLabels: Record<string, string> = {
  'T. BPJS TK': 'Tunjangan Jaminan Sosial Ketenagakerjaan',
  'BPJS TK': 'Jaminan Sosial Ketenagakerjaan',
  'T. BPJS KES': 'Tunjangan Jaminan Kesehatan',
  'BPJS KES': 'Jaminan Kesehatan',
  'BPJS (TUNJANGAN)': 'Tunjangan Jaminan Sosial',
  'T. BPJS (SUBSIDI)': 'Tunjangan Jaminan Sosial',
  'BPJS': 'Potongan Jaminan Sosial',
  'POTONGAN BPJS': 'Potongan Jaminan Sosial',
  'BPJS (POTONGAN)': 'Potongan Jaminan Sosial',
};

export function socialPayrollLabel(label: string, expanded: boolean): string {
  return expanded ? socialPayrollLabels[label.trim().toUpperCase()] ?? label : label;
}

export function bpjsContributionRows(details: BpjsContributionDetails) {
  const { employment, healthTotal, healthShares, jkp } = details;
  const amount = (value: number | null | undefined) => value == null ? 'Belum tersedia' : 'Rp ' + formatContribution.format(value);
  return [
    ...EMPLOYMENT_CONTRIBUTION_FIELDS.map(([key, label]) => ({ label, value: amount(employment?.[key]) })),
    { label: 'Total Jaminan Sosial Ketenagakerjaan', value: amount(employment?.total) },
    {
      label: 'Kepesertaan Jaminan Kehilangan Pekerjaan',
      value: jkp === 'active' ? 'Terdaftar' : jkp === 'inactive' ? 'Tidak terdaftar' : 'Belum tersedia',
    },
    ...HEALTH_CONTRIBUTION_FIELDS.map(([key, label]) => ({ label: 'Jaminan Kesehatan — ' + label, value: amount(healthShares?.[key]) })),
    { label: 'Total Jaminan Kesehatan', value: amount(healthTotal) },
  ];
}
