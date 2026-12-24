"use client";

import { useEffect, useMemo, useState } from 'react';
import { collection, doc, getDocFromServer, getDocsFromServer, query, where } from 'firebase/firestore';
import { AlertCircle, CalendarDays, Download, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { conversionSourceForPeriod, readConversionFromLink } from '@/lib/employeeConversion';
import { db } from '@/lib/firebase';
import { jobCategoryForPayrollPeriod } from '@/lib/payroll/blueCollarCategory';
import { isTransferEligibleStatus, readPayrollSlipLedger, type PayrollSlipStateDocument } from '@/lib/payroll/domain';
import { buildYearlyReport } from '@/lib/payroll/yearlyReport';
import type { YearlySlipInput } from '@/lib/payroll/yearlySlipGroups';
import { generateYearlyReportPdf } from '@/utils/generateYearlyReportPdf';

interface EmployeeRecord {
  personal_info?: { name?: string; employee_id_niy?: string; tax_id_npwp?: string };
  employment?: { jobCategory?: string };
}

interface LoadedSlips {
  employeeId: string;
  employee: EmployeeRecord;
  slips: YearlySlipInput[];
}

const formatIDR = (amount: number) =>
  new Intl.NumberFormat('id-ID', { style: 'currency', currency: 'IDR', maximumFractionDigits: 0 }).format(amount);

async function loadFinalSlips(employeeId: string, isLoyalis: boolean): Promise<LoadedSlips> {
  const collections = ['Employees_Loyalis', 'Employees_BlueCollar'];
  if (!isLoyalis) collections.reverse();
  let snapshot = await getDocFromServer(doc(db, collections[0], employeeId));
  if (!snapshot.exists()) snapshot = await getDocFromServer(doc(db, collections[1], employeeId));
  if (!snapshot.exists()) throw new Error('Data karyawan tidak ditemukan.');
  const employee = snapshot.data() as EmployeeRecord;

  // Before a Pekarya → Loyalis switch the months were paid on the old record.
  const previousId = isLoyalis ? readConversionFromLink(employee)?.fromEmployeeId : undefined;
  const previous = previousId
    ? (await getDocFromServer(doc(db, 'Employees_BlueCollar', previousId))).data() as EmployeeRecord | undefined
    : undefined;

  const readSlips = async (ownerId: string, owner: EmployeeRecord | undefined) => {
    const result = await getDocsFromServer(query(
      collection(db, 'PayrollSlipStates'),
      where('employeeId', '==', ownerId),
      where('status', 'in', ['confirmed', 'locked', 'payment_created', 'paid']),
    ));
    return result.docs.flatMap((snapshot): YearlySlipInput[] => {
      const slip = snapshot.data() as PayrollSlipStateDocument;
      if (!slip.period || !isTransferEligibleStatus(slip.status)) return [];
      const period = slip.period.replace('_', '-');
      const source = isLoyalis ? conversionSourceForPeriod(employee, period) : null;
      if ((source?.employeeId ?? employeeId) !== ownerId) return [];
      const { earnings, deductions, taxes } = readPayrollSlipLedger(slip);
      return [{ period, jobCategory: jobCategoryForPayrollPeriod(owner ?? {}, period), earnings, deductions, taxes }];
    });
  };
  const slips = await Promise.all([
    readSlips(employeeId, employee),
    ...(previousId ? [readSlips(previousId, previous)] : []),
  ]);
  return { employeeId, employee, slips: slips.flat() };
}

function BreakdownTable({ title, rows, total, tone }: {
  title: string;
  rows: { group: string; amount: number }[];
  total: number;
  tone: string;
}) {
  return (
    <section>
      <h3 className="text-sm font-bold text-slate-800 pb-2 border-b border-slate-200">{title}</h3>
      <dl className="divide-y divide-slate-100 text-sm">
        {rows.map((row) => (
          <div key={row.group} className="flex justify-between gap-4 py-2.5">
            <dt className="text-slate-600">{row.group}</dt>
            <dd className="tabular-nums text-slate-800">{formatIDR(row.amount)}</dd>
          </div>
        ))}
        <div className="flex justify-between gap-4 py-2.5 font-semibold">
          <dt className="text-slate-800">Jumlah</dt>
          <dd className={`tabular-nums ${tone}`}>{formatIDR(total)}</dd>
        </div>
      </dl>
    </section>
  );
}

/** Rekap Penghasilan Tahunan: every final slip of one year, added up. */
export default function YearlyPayslipReport({ employeeId, isLoyalis, fallbackName, year, onOpenMonth }: {
  employeeId: string;
  isLoyalis: boolean;
  fallbackName: string;
  year: number;
  onOpenMonth: (month: number) => void;
}) {
  const [loaded, setLoaded] = useState<LoadedSlips | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    loadFinalSlips(employeeId, isLoyalis).then(
      (result) => { if (!cancelled) setLoaded(result); },
      (error) => {
        console.error('Unable to load the yearly payslip report:', error);
        if (!cancelled) setFailed(true);
      },
    );
    return () => { cancelled = true; };
  }, [employeeId, isLoyalis, attempt]);

  const current = loaded?.employeeId === employeeId ? loaded : null;
  const report = useMemo(() => (current ? buildYearlyReport(year, current.slips) : null), [current, year]);

  if (failed) {
    return (
      <div className="py-16 px-6 text-center bg-slate-50/50 rounded-md border border-slate-100">
        <AlertCircle className="w-10 h-10 text-rose-500 mx-auto mb-4" />
        <p className="text-sm font-semibold text-slate-800">Rekap tahunan gagal dimuat.</p>
        <Button
          type="button"
          variant="outline"
          className="mt-4 rounded-sm"
          onClick={() => { setFailed(false); setAttempt((value) => value + 1); }}
        >
          <RefreshCw className="w-4 h-4 mr-2" />
          Coba lagi
        </Button>
      </div>
    );
  }

  if (!current) {
    return (
      <div className="space-y-6 animate-pulse" role="status" aria-label="Memuat rekap tahunan">
        <div className="h-24 rounded-md bg-slate-100" />
        <div className="h-80 rounded-md bg-slate-100" />
      </div>
    );
  }

  if (!report) {
    return (
      <div className="py-16 px-6 text-center bg-slate-50/50 rounded-md border border-slate-100">
        <CalendarDays className="w-10 h-10 text-slate-400 mx-auto mb-4" />
        <p className="text-sm font-semibold text-slate-800">Belum ada slip gaji final untuk tahun {year}</p>
      </div>
    );
  }

  const info = current.employee.personal_info;
  const employeeName = info?.name || fallbackName;
  const sideEarnings = report.earnings.find((row) => row.group === 'Vakasi, SPJ & Kegiatan')?.amount ?? 0;

  return (
    <div className="space-y-8 animate-in fade-in duration-300">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h2 className="text-lg font-bold text-slate-800">Rekap Penghasilan Tahunan</h2>
          <p className="text-sm text-slate-500 mt-1">{employeeName} · {report.coverage}</p>
        </div>
        <Button
          type="button"
          className="rounded-sm h-10 px-4 bg-indigo-600 text-white hover:bg-indigo-700"
          onClick={() => generateYearlyReportPdf({
            report, employeeName, niy: info?.employee_id_niy, npwp: info?.tax_id_npwp,
          })}
        >
          <Download className="w-4 h-4 mr-2" />
          Unduh PDF
        </Button>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-x-6 gap-y-5 rounded-md border border-indigo-100 bg-indigo-50/50 p-5 text-sm">
        <div>
          <span className="text-slate-500 block mb-1">Gaji bersih diterima</span>
          <span className="text-xl font-bold text-indigo-600 tabular-nums">{formatIDR(report.netReceived)}</span>
          {report.cashPaid > 0 && (
            <span className="block text-xs text-slate-500 mt-1">Termasuk {formatIDR(report.cashPaid)} tunai</span>
          )}
        </div>
        <div>
          <span className="text-slate-500 block mb-1">Rata-rata per bulan</span>
          <span className="text-xl font-semibold text-slate-800 tabular-nums">{formatIDR(report.averageNet)}</span>
          <span className="block text-xs text-slate-500 mt-1">Dari {report.months.length} slip final</span>
        </div>
        {report.highest && (
          <div>
            <span className="text-slate-500 block mb-1">Bulan tertinggi</span>
            <span className="text-xl font-semibold text-slate-800">{report.highest.name}</span>
            <span className="block text-xs text-slate-500 mt-1">
              {formatIDR(report.highest.net)}
              {report.highest.reason && `, terutama dari ${report.highest.reason}`}
            </span>
          </div>
        )}
        {sideEarnings > 0 && (
          <div>
            <span className="text-slate-500 block mb-1">Vakasi, SPJ & Kegiatan</span>
            <span className="text-xl font-semibold text-slate-800 tabular-nums">{formatIDR(sideEarnings)}</span>
          </div>
        )}
      </div>

      <section>
        <h3 className="text-sm font-bold text-slate-800 mb-3">Per Bulan</h3>
        <div className="overflow-x-auto rounded-md border border-slate-200">
          <table className="w-full text-sm tabular-nums">
            <thead className="bg-slate-50 text-xs text-slate-500">
              <tr>
                <th scope="col" className="px-4 py-3 text-left font-medium">Bulan</th>
                <th scope="col" className="hidden sm:table-cell px-4 py-3 text-right font-medium">Penerimaan</th>
                <th scope="col" className="hidden sm:table-cell px-4 py-3 text-right font-medium">Potongan</th>
                <th scope="col" className="hidden sm:table-cell px-4 py-3 text-right font-medium">Pajak</th>
                <th scope="col" className="px-4 py-3 text-right font-medium">Gaji bersih</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-slate-700">
              {report.months.map((month) => (
                <tr key={month.month}>
                  <td className="px-4 py-3">
                    <button
                      type="button"
                      className="font-medium text-indigo-600 hover:underline"
                      onClick={() => onOpenMonth(month.month)}
                    >
                      {month.name}
                    </button>
                    <span className="sm:hidden block text-xs text-slate-500 mt-1">
                      {formatIDR(month.totalEarnings)} − {formatIDR(month.totalDeductions + month.tax)}
                    </span>
                  </td>
                  <td className="hidden sm:table-cell px-4 py-3 text-right">{formatIDR(month.totalEarnings)}</td>
                  <td className="hidden sm:table-cell px-4 py-3 text-right">{formatIDR(month.totalDeductions)}</td>
                  <td className="hidden sm:table-cell px-4 py-3 text-right">{formatIDR(month.tax)}</td>
                  <td className="px-4 py-3 text-right font-medium text-slate-800">{formatIDR(month.netReceived)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot className="border-t border-slate-200 bg-slate-50 font-semibold text-slate-800">
              <tr>
                <td className="px-4 py-3">Jumlah</td>
                <td className="hidden sm:table-cell px-4 py-3 text-right text-emerald-600">{formatIDR(report.totalEarnings)}</td>
                <td className="hidden sm:table-cell px-4 py-3 text-right text-rose-600">{formatIDR(report.totalDeductions)}</td>
                <td className="hidden sm:table-cell px-4 py-3 text-right text-amber-600">{formatIDR(report.tax)}</td>
                <td className="px-4 py-3 text-right text-indigo-600">{formatIDR(report.netReceived)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
        {report.missingMonths.length > 0 && (
          <p className="mt-2 text-xs text-slate-500">Tidak ada slip gaji final untuk {report.missingMonths.join(', ')}.</p>
        )}
      </section>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
        <BreakdownTable title="Penerimaan" rows={report.earnings} total={report.totalEarnings} tone="text-emerald-600" />
        <div className="space-y-8">
          <BreakdownTable title="Potongan" rows={report.deductions} total={report.totalDeductions} tone="text-rose-600" />
          {report.tax !== 0 && (
            <BreakdownTable title="Pajak" rows={[{ group: 'PPh 21', amount: report.tax }]} total={report.tax} tone="text-amber-600" />
          )}
        </div>
      </div>

      <p className="text-xs text-slate-500">
        Rekap ini bukan bukti potong pajak. Bukti potong resmi PPh 21 adalah formulir BPA1.
      </p>
    </div>
  );
}
