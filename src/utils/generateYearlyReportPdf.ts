import { jsPDF } from 'jspdf';
import autoTable, { type RowInput, type Styles } from 'jspdf-autotable';
import type { YearlyReport } from '@/lib/payroll/yearlyReport';
import { LOGO_UNIPDU_BASE64, LOGO_YAPETIDU_BASE64 } from './logoConstants';

export interface YearlyReportPdfInput {
  report: YearlyReport;
  employeeName: string;
  niy?: string;
  npwp?: string;
}

const MARGIN = 15;

export function generateYearlyReportPdf(
  { report, employeeName, niy, npwp }: YearlyReportPdfInput,
  saveToFile = true,
): jsPDF {
  const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageWidth = pdf.internal.pageSize.getWidth();
  const pageHeight = pdf.internal.pageSize.getHeight();
  const right = pageWidth - MARGIN;
  const amount = (value: number) =>
    value === 0 ? '-' : new Intl.NumberFormat('id-ID', { maximumFractionDigits: 0 }).format(value);
  const tableEnd = () => (pdf as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY;

  // Same letterhead as the monthly slip.
  pdf.addImage(LOGO_YAPETIDU_BASE64, 'PNG', MARGIN, 10, 14, 14);
  pdf.addImage(LOGO_UNIPDU_BASE64, 'PNG', right - 14, 10, 14, 14);
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(9.5);
  pdf.text("YAYASAN PESANTREN TINGGI DARUL 'ULUM", pageWidth / 2, 13, { align: 'center' });
  pdf.setFontSize(10.5);
  pdf.text("UNIVERSITAS PESANTREN TINGGI DARUL 'ULUM", pageWidth / 2, 17.5, { align: 'center' });
  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(7.5);
  pdf.text("Pondok Pesantren Darul 'Ulum Peterongan Jombang 61481 Telp. (0321) 873655", pageWidth / 2, 21.5, { align: 'center' });
  pdf.setLineWidth(0.6);
  pdf.line(MARGIN, 26, right, 26);
  pdf.setLineWidth(0.2);
  pdf.line(MARGIN, 27, right, 27);

  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(12);
  pdf.text('REKAP PENGHASILAN TAHUNAN', pageWidth / 2, 36, { align: 'center' });

  pdf.setFontSize(9.5);
  let y = 44;
  for (const [label, value] of [
    ['Nama', employeeName],
    ['NIY', niy || '-'],
    ['NPWP', npwp || '-'],
    // Helvetica in jsPDF has no en dash.
    ['Periode', report.coverage.replace('–', ' s.d. ')],
  ]) {
    pdf.setFont('helvetica', 'normal');
    pdf.text(label, MARGIN, y);
    pdf.text(':', MARGIN + 22, y);
    pdf.setFont('helvetica', 'bold');
    pdf.text(value, MARGIN + 25, y);
    y += 5;
  }

  const head: Partial<Styles> = { fillColor: [235, 235, 235], textColor: 0, fontStyle: 'bold' };
  const total: Partial<Styles> = { fillColor: [245, 245, 245], textColor: 0, fontStyle: 'bold' };
  const table = {
    theme: 'grid' as const,
    margin: { left: MARGIN, right: MARGIN },
    styles: { fontSize: 9, cellPadding: 1.3, textColor: 0, lineColor: 170, lineWidth: 0.1 },
    headStyles: head,
    footStyles: total,
    showFoot: 'lastPage' as const,
    rowPageBreak: 'avoid' as const,
  };
  const rightAligned = (content: string) => ({ content, styles: { halign: 'right' as const } });

  autoTable(pdf, {
    ...table,
    startY: y + 2,
    head: [['Bulan', ...['Penerimaan', 'Potongan', 'Pajak', 'Gaji bersih'].map(rightAligned)]],
    body: report.months.map((month) => [
      month.name,
      ...[month.totalEarnings, month.totalDeductions, month.tax, month.netReceived].map((value) => rightAligned(amount(value))),
    ]),
    foot: [[
      'Jumlah',
      ...[report.totalEarnings, report.totalDeductions, report.tax, report.netReceived].map((value) => rightAligned(amount(value))),
    ]],
  });

  // Penerimaan on the left, Potongan and Pajak on the right, as on the monthly slip.
  const section = (title: string, rows: { group: string; amount: number }[], sum: number): RowInput[] => [
    [{ content: title, colSpan: 2, styles: head }],
    ...rows.map((row) => [row.group, rightAligned(amount(row.amount))]),
    [{ content: `Jumlah ${title.toLowerCase()}`, styles: total }, { content: amount(sum), styles: { ...total, halign: 'right' } }],
  ];
  const columnWidth = (right - MARGIN - 6) / 2;
  const startY = tableEnd() + 6;
  autoTable(pdf, {
    ...table,
    startY,
    margin: { left: MARGIN, right: right - MARGIN - columnWidth + MARGIN },
    body: section('Penerimaan', report.earnings, report.totalEarnings),
  });
  const earningsEnd = tableEnd();
  autoTable(pdf, {
    ...table,
    startY,
    margin: { left: right - columnWidth, right: MARGIN },
    body: [
      ...section('Potongan', report.deductions, report.totalDeductions),
      ...(report.tax !== 0 ? section('Pajak', [{ group: 'PPh 21', amount: report.tax }], report.tax) : []),
    ],
  });
  autoTable(pdf, {
    ...table,
    startY: Math.max(earningsEnd, tableEnd()) + 4,
    body: [[
      { content: 'Gaji bersih diterima', styles: total },
      { content: `Rp ${amount(report.netReceived)}`, styles: { ...total, halign: 'right' } },
    ]],
  });

  const notes = [
    'Seluruh angka dalam rupiah dan berasal dari slip gaji yang sudah final.',
    ...(report.missingMonths.length ? [`Tidak ada slip gaji final untuk ${report.missingMonths.join(', ')}.`] : []),
    ...(report.cashPaid ? [`Gaji bersih termasuk Rp ${amount(report.cashPaid)} yang dibayar tunai.`] : []),
    'Dokumen ini bukan bukti potong pajak. Bukti potong resmi PPh 21 adalah formulir BPA1.',
  ];
  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(8);
  const lines = notes.flatMap((note) => pdf.splitTextToSize(note, right - MARGIN) as string[]);
  let noteY = tableEnd() + 6;
  if (noteY + lines.length * 4 > pageHeight - 10) {
    pdf.addPage();
    noteY = MARGIN;
  }
  lines.forEach((line, index) => pdf.text(line, MARGIN, noteY + index * 4));

  if (saveToFile) pdf.save(`Rekap_Penghasilan_${report.year}_${employeeName.replace(/\s+/g, '_')}.pdf`);
  return pdf;
}
