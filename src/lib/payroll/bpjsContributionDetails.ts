export const BPJS_CONTRIBUTION_START_PERIOD = '2026-12';
export const BPJS_PERIOD_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;

export interface BpjsEmploymentContributions {
  jkk: number;
  jkm: number;
  jht: number;
  jp: number;
  total: number;
}

export interface BpjsHealthShares {
  employer: number;
  employee: number;
  additionalFamily: number;
}

export type JkpEnrollment = 'active' | 'inactive' | 'unknown';
export type BpjsVerificationSelection = {
  employment: boolean;
  health: 'none' | 'total' | 'shares';
  jkp: JkpEnrollment;
};

export interface BpjsContributionDetails {
  effectiveFromPeriod: string;
  employment: BpjsEmploymentContributions | null;
  healthTotal: number | null;
  healthShares: BpjsHealthShares | null;
  jkp: JkpEnrollment;
}

export interface VerifiedBpjsContributions extends BpjsContributionDetails {
  period: string;
}

export interface BpjsContributionRequest {
  employeeId: string;
  period: string;
  collar: 'loyalis' | 'pekarya';
}

export interface BpjsContributionReview {
  source: BpjsContributionDetails | null;
  verified: VerifiedBpjsContributions | null;
  revision: string | null;
  selection: BpjsVerificationSelection;
  sourceChanged?: boolean;
}

export const EMPTY_BPJS_SELECTION: BpjsVerificationSelection = {
  employment: false,
  health: 'none',
  jkp: 'unknown',
};

export function reviewVerifiedBpjs(
  source: BpjsContributionDetails,
  period: string,
  selection: BpjsVerificationSelection,
): VerifiedBpjsContributions | null {
  if (!selection.employment && selection.health === 'none' && selection.jkp === 'unknown') return null;
  return {
    period,
    effectiveFromPeriod: source.effectiveFromPeriod,
    employment: selection.employment ? source.employment : null,
    healthTotal: selection.health === 'none' ? null : source.healthTotal,
    healthShares: selection.health === 'shares' ? source.healthShares : null,
    jkp: selection.jkp,
  };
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

export function bpjsContributionRows(details: BpjsContributionDetails) {
  const { employment, healthTotal, healthShares, jkp } = details;
  const amount = (value: number) => 'Rp ' + formatContribution.format(value);
  return [
    ...(employment ? [
      { label: 'Jaminan Kecelakaan Kerja (JKK)', value: amount(employment.jkk) },
      { label: 'Jaminan Kematian (JKM)', value: amount(employment.jkm) },
      { label: 'Jaminan Hari Tua (JHT)', value: amount(employment.jht) },
      { label: 'Jaminan Pensiun (JP)', value: amount(employment.jp) },
      { label: 'Total BPJS Ketenagakerjaan', value: amount(employment.total) },
    ] : []),
    {
      label: 'Jaminan Kehilangan Pekerjaan (JKP)',
      value: jkp === 'active' ? 'Terdaftar' : jkp === 'inactive' ? 'Tidak terdaftar' : 'Belum terverifikasi',
    },
    ...(healthShares ? [
      { label: 'BPJS Kesehatan pemberi kerja', value: amount(healthShares.employer) },
      { label: 'BPJS Kesehatan pekerja', value: amount(healthShares.employee) },
      { label: 'BPJS Kesehatan keluarga tambahan', value: amount(healthShares.additionalFamily) },
    ] : []),
    ...(healthTotal === null ? [] : [
      { label: 'Total BPJS Kesehatan', value: amount(healthTotal) },
    ]),
  ];
}
