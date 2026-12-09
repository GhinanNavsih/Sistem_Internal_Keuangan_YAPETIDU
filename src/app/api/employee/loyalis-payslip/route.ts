import { NextRequest } from 'next/server';
import { adminDb } from '@/lib/firebase-admin';
import { isTransferEligibleStatus, readPayrollSlipLedger } from '@/lib/payroll/domain';
import {
  buildInitialDeductions,
  buildInitialEarnings,
} from '@/lib/payroll/slipBuilders';
import {
  calculateGapok,
  matchFunctionalAllowance,
  toSlipEmployeeView,
} from '@/lib/payroll/salaryMatrix';
import {
  loyalisPresenceAmounts,
  type LoyalisPresenceDocument,
} from '@/lib/payroll/loyalisPresencePay';
import {
  isPayableVakasiTambahan,
  vakasiWorkerCollection,
} from '@/lib/payroll/vakasiTambahan';
import {
  errorResponse,
  HttpError,
  requireAuthenticatedProfile,
} from '@/lib/server/auth';
import { applyApprovedLoyalisDayCreditsToPresence } from '@/lib/server/annualPaidLeave';
import { resolveSavedFamilyAllowance } from '@/lib/server/familyAllowanceSnapshot';

export const dynamic = 'force-dynamic';

const PERIOD_RE = /^(\d{4})-(\d{2})$/;

type LoyalisEmployeeData = Parameters<typeof toSlipEmployeeView>[0] & {
  academic_and_tier?: {
    level_code?: string;
    education_level?: string;
    functional_tier?: string;
  };
  kepangkatan?: { cummulativeCredit?: unknown };
  [key: string]: unknown;
};

function asNumber(value: unknown): number {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

async function loadActiveRows(collectionName: string) {
  const configSnapshot = await adminDb.collection(collectionName).doc('_config').get();
  const activeVersion = configSnapshot.data()?.activeVersion || '2026_v1';
  return adminDb.collection(collectionName).doc(activeVersion).collection('rows').get();
}

/**
 * Return the Loyalis slip details calculated the same way the Finance dashboard
 * shows them.  This endpoint is deliberately scoped to one employee: a real
 * Loyalis can request only its own data and only for a final slip, while UI
 * Preview may request the selected employee as Super Admin.
 */
export async function GET(request: NextRequest) {
  try {
    const actor = await requireAuthenticatedProfile(request);
    const requestedEmployeeId = request.nextUrl.searchParams.get('employeeId')?.trim() || '';

    let employeeId: string;
    if (actor.role === 'loyalis') {
      if (!actor.linkedEmployeeId) {
        throw new HttpError(409, 'Akun Loyalis belum terhubung ke data pegawai.');
      }
      employeeId = actor.linkedEmployeeId;
    } else if (actor.role === 'super_admin') {
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(requestedEmployeeId)) {
        throw new HttpError(400, 'employeeId preview wajib diisi dengan format yang valid.');
      }
      employeeId = requestedEmployeeId;
    } else {
      throw new HttpError(403, 'Anda tidak memiliki akses ke data slip Loyalis.');
    }

    const period = request.nextUrl.searchParams.get('period') || '';
    const periodMatch = PERIOD_RE.exec(period);
    if (!periodMatch || Number(periodMatch[2]) < 1 || Number(periodMatch[2]) > 12) {
      throw new HttpError(400, 'Periode wajib menggunakan format YYYY-MM.');
    }

    const [year, month] = periodMatch.slice(1).map(Number);
    const targetDate = new Date(year, month - 1, 1);
    const periodKey = `${year}_${String(month).padStart(2, '0')}`;

    const [employeeSnapshot, savedSlipSnapshot] = await Promise.all([
      adminDb.collection('Employees_Loyalis').doc(employeeId).get(),
      adminDb.collection('PayrollSlipStates').doc(`${periodKey}_${employeeId}`).get(),
    ]);
    if (!employeeSnapshot.exists) {
      throw new HttpError(404, 'Data karyawan Loyalis tidak ditemukan.');
    }
    if (actor.role === 'loyalis' && !isTransferEligibleStatus(savedSlipSnapshot.data()?.status)) {
      throw new HttpError(403, 'Slip gaji periode ini belum dikunci.');
    }

    const employee: LoyalisEmployeeData = {
      id: employeeSnapshot.id,
      ...employeeSnapshot.data(),
    };
    const familyAllowance = await resolveSavedFamilyAllowance(employeeSnapshot, savedSlipSnapshot, period).catch(error => {
      console.warn('Unable to read the historical family allowance breakdown:', error);
      return null;
    });

    const [
      matrixRows,
      functionalRows,
      kepangkatanRows,
      canonicalPresenceSnapshot,
      legacyPresenceSnapshot,
      vakasiSnapshot,
    ] = await Promise.all([
      loadActiveRows('SalaryMatrix_WhiteCollar'),
      loadActiveRows('SalaryMatrix_Functional'),
      loadActiveRows('SalaryMatrix_Kepangkatan'),
      adminDb.collection('LoyalisPresence').doc(period).get(),
      adminDb.collection('LoyalisPresence').doc(periodKey).get(),
      adminDb.collection('VakasiTambahan').get(),
    ]);

    const salaryMatrix: Record<string, Record<number, number>> = {};
    matrixRows.docs.forEach((row) => {
      const data = row.data();
      const yearValue = asNumber(data.tahun);
      if (!yearValue) return;
      Object.entries(data.salaries || {}).forEach(([grade, amount]) => {
        if (!salaryMatrix[grade]) salaryMatrix[grade] = {};
        salaryMatrix[grade][yearValue] = asNumber(amount);
      });
    });

    const functionalMatrix: Record<
      string,
      { education_level?: string; base_value: number; functional_tiers: Record<string, number> }
    > = {};
    functionalRows.docs.forEach((row) => {
      const data = row.data();
      functionalMatrix[row.id] = {
        education_level: data.education_level,
        base_value: asNumber(data.base_value),
        functional_tiers: Object.fromEntries(
          Object.entries(data.functional_tiers || {}).map(([tier, amount]) => [
            tier,
            asNumber(amount),
          ]),
        ),
      };
    });

    const kepangkatanMatrix: Record<number, number> = {};
    kepangkatanRows.docs.forEach((row) => {
      const data = row.data();
      kepangkatanMatrix[asNumber(data.credit_score)] = asNumber(data.allowance);
    });

    const presenceSnapshot = canonicalPresenceSnapshot.exists
      ? canonicalPresenceSnapshot
      : legacyPresenceSnapshot;
    const rawPresence = presenceSnapshot.exists
      ? (presenceSnapshot.data() as LoyalisPresenceDocument)
      : null;
    const presence = await applyApprovedLoyalisDayCreditsToPresence(
      period,
      rawPresence as (LoyalisPresenceDocument & Record<string, unknown>) | null,
    );
    const presenceAmounts = loyalisPresenceAmounts(presence, employeeId, period);

    const vakasiTambahanList: { eventName: string; payGiven: number }[] = [];
    let vakasiTambahanSum = 0;
    vakasiSnapshot.docs.forEach((eventSnapshot) => {
      const data = eventSnapshot.data();
      if (data.period !== period || !isPayableVakasiTambahan(data)) return;
      const worker = data.eventWorkers?.[employeeId];
      if (vakasiWorkerCollection(worker) !== 'Employees_Loyalis') return;
      const payGiven = asNumber(worker?.payGiven);
      if (!payGiven) return;
      vakasiTambahanSum += payGiven;
      vakasiTambahanList.push({
        eventName: String(data.eventName || ''),
        payGiven,
      });
    });

    const gapok = calculateGapok(
      toSlipEmployeeView(employee, 'loyalis'),
      salaryMatrix,
      targetDate,
    );
    const functionalAllowance = matchFunctionalAllowance(
      employee.academic_and_tier?.education_level,
      employee.academic_and_tier?.functional_tier,
      functionalMatrix,
    );
    const kepangkatanAllowance =
      kepangkatanMatrix[asNumber(employee.kepangkatan?.cummulativeCredit)] || 0;

    const earnings = buildInitialEarnings(
      employee,
      gapok,
      'loyalis',
      undefined,
      vakasiTambahanSum,
      vakasiTambahanList,
      functionalAllowance,
      kepangkatanAllowance,
      [],
      presenceAmounts.presenceBonus,
      presenceAmounts.presensiEarning,
      period,
    );
    const deductions = buildInitialDeductions(
      employee,
      'loyalis',
      0,
      presenceAmounts.presenceDeduction,
      presenceAmounts.presensiDeduction,
      0,
      period,
    );
    const presenceInfo = {
      workingDays: asNumber(presence?.workingDays) || 25,
      expectedHours: asNumber(presence?.expectedHours) || 6.5,
      absenceMinutes: asNumber(
        presence?.entries?.[employeeId]?.absenceMinutes,
      ),
      bonusDeduction: presenceAmounts.bonusDeduction,
      imported: presenceAmounts.imported,
    };
    const savedSlip = savedSlipSnapshot.data();
    const finalized = savedSlip && isTransferEligibleStatus(savedSlip.status)
      ? readPayrollSlipLedger(savedSlip)
      : null;

    return Response.json(
      {
        employeeId,
        period,
        earnings: finalized?.earnings ?? earnings,
        deductions: finalized?.deductions ?? deductions,
        ...(finalized ? { taxes: finalized.taxes ?? [] } : {}),
        ...(finalized?.pph21Gross != null ? { pph21Gross: finalized.pph21Gross } : {}),
        ...(finalized?.bpjsContributions ? { bpjsContributions: finalized.bpjsContributions } : {}),
        presence: presenceAmounts,
        presenceInfo,
        vakasiEvents: vakasiTambahanList,
        familyAllowance,
      },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (error) {
    return errorResponse(error);
  }
}
