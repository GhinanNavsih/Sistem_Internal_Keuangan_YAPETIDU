import { jsPDF } from 'jspdf';
import type { MoneyField } from '@/lib/payroll/domain';
import { isSocialComponentEarning, socialEarningGroup } from '@/lib/payroll/bpjsEarnings';
import { bpjsContributionRows, SOCIAL_CONTRIBUTION_TITLE, SOCIAL_EARNINGS_NOTE, socialPayrollLabel, type BpjsContributionSnapshot } from '@/lib/payroll/bpjsContributionDetails';
import { LOGO_YAPETIDU_BASE64, LOGO_UNIPDU_BASE64 } from './logoConstants';
import { mergeSatpamLegacyBonusIntoTunjangan } from '@/lib/payroll/satpamCompensation';
import { explainFamilyAllowance } from '@/lib/payroll/familyAllowanceSnapshot';
import { loyalisPresenceBreakdown } from '@/lib/payroll/loyalisPresencePay';
import {
  isOptionalLoyalisAllowanceLabel,
  loyalisFixedAllowanceGuidance,
  optionalLoyalisAllowanceRows,
} from '@/lib/payroll/loyalisAllowances';

/** Alias of the canonical MoneyField; see slipBuilders.SlipField. */
export type PaySlipField = MoneyField;

export interface PaySlipData {
  employeeName: string;
  employeeNo: number;
  period: string;
  jobCategory: string;
  earnings: PaySlipField[];
  deductions: PaySlipField[];
  /**
   * Income tax rows. Printed as their own block after Potongan — never mixed
   * into it — and subtracted from Gaji Bersih. Empty on an untaxed slip, in
   * which case the block is omitted entirely and the document is unchanged.
   */
  taxes?: PaySlipField[];
  bpjsContributions?: BpjsContributionSnapshot;
  taxMethod?: 'ter' | 'legacy_flat_5_percent' | 'pph21_final';
  ptkpStatus?: string;
  terCategory?: string;
  terRate?: number;
  pph21Gross?: number;
  isLoyalis?: boolean;
  niy?: string;
  npwp?: string;
  familyMetrics?: {
    spouse_count: number;
    children_sd: number;
    children_sltp: number;
    children_slta: number;
    children_pt: number;
    children_s1?: number;
    children_s2?: number;
  };
  gradeLevel?: string;
  yearsOfService?: number;
  baseDate?: string;
  educationLevel?: string;
  functionalTier?: string;
  cummulativeCredit?: number;
  designation?: string;
  presenceInfo?: {
    workingDays: number;
    expectedHours: number;
    absenceMinutes: number;
    bonusDeduction: number;
    /** False while the period has no imported attendance. */
    imported?: boolean;
  } | null;
  vakasiEvents?: { eventName: string; payGiven: number }[];
}

function spell(n: number): string {
  if (n == null || Number.isNaN(n)) return "";
  if (n < 0) return "minus " + spell(Math.abs(n));
  n = Math.floor(n);
  const angka = ["", "satu", "dua", "tiga", "empat", "lima", "enam", "tujuh", "delapan", "sembilan", "sepuluh", "sebelas"];
  let hasil = "";

  if (n < 12) {
    hasil = angka[n] || "";
  } else if (n < 20) {
    hasil = spell(n - 10) + " belas";
  } else if (n < 100) {
    hasil = spell(Math.floor(n / 10)) + " puluh " + spell(n % 10);
  } else if (n < 200) {
    hasil = "seratus " + spell(n - 100);
  } else if (n < 1000) {
    hasil = spell(Math.floor(n / 100)) + " ratus " + spell(n % 100);
  } else if (n < 2000) {
    hasil = "seribu " + spell(n - 1000);
  } else if (n < 1000000) {
    hasil = spell(Math.floor(n / 1000)) + " ribu " + spell(n % 1000);
  } else if (n < 1000000000) {
    hasil = spell(Math.floor(n / 1000000)) + " juta " + spell(n % 1000000);
  } else if (n < 1000000000000) {
    hasil = spell(Math.floor(n / 1000000000)) + " milyar " + spell(n % 1000000000);
  }

  return (hasil || "").replace(/\s+/g, " ").trim();
}

function terbilang(n: number): string {
  const cleaned = spell(n);
  if (!cleaned) return "Nol";
  return cleaned.split(" ").map(word => word.charAt(0).toUpperCase() + word.slice(1)).join(" ");
}

export function drawPaySlip(doc: jsPDF, data: PaySlipData): void {
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const splitSocialEarnings = data.earnings.some((field) => isSocialComponentEarning(field.label));
  const displayLabel = (label: string) => socialPayrollLabel(label, splitSocialEarnings || Boolean(data.bpjsContributions));
  const contributions = data.bpjsContributions && !splitSocialEarnings ? bpjsContributionRows(data.bpjsContributions) : [];
  const paginateSocialEarnings = splitSocialEarnings || contributions.length > 0;
  const nextSlipPage = () => {
    doc.addPage();
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.text('SLIP GAJI LANJUTAN', 15, 15);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.text(data.employeeName + ' / ' + data.period, 15, 21);
    return 25;
  };
  const formatIDR = (amount: number): string => {
    if (amount === 0) return '-';
    return new Intl.NumberFormat('id-ID', {
      minimumFractionDigits: 0,
      maximumFractionDigits: 0,
    }).format(amount);
  };

  if (data.isLoyalis) {
    // ─── LOYALIS (WHITE COLLAR) DOUBLE-COLUMN LAYOUT ─────────────────
    const marginLeft = 15;
    const marginRight = 15;
    // Header (Kop Surat)
    doc.addImage(LOGO_YAPETIDU_BASE64, 'PNG', 15, 10, 14, 14);
    doc.addImage(LOGO_UNIPDU_BASE64, 'PNG', 181, 10, 14, 14);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.text("YAYASAN PESANTREN TINGGI DARUL 'ULUM", pageWidth / 2, 13, { align: 'center' });
    
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10.5);
    doc.text("UNIVERSITAS PESANTREN TINGGI DARUL 'ULUM", pageWidth / 2, 17.5, { align: 'center' });
    
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.text("Pondok Pesantren Darul 'Ulum Peterongan Jombang 61481 Telp. (0321) 873655", pageWidth / 2, 21.5, { align: 'center' });

    // Double line divider
    doc.setDrawColor(0);
    doc.setLineWidth(0.6);
    doc.line(15, 26, 195, 26);
    doc.setLineWidth(0.2);
    doc.line(15, 27, 195, 27);

    let y = 31;

    doc.setFont('helvetica', 'bolditalic');
    doc.setFontSize(11);
    doc.text(`SLIP GAJI BULAN ${data.period.toUpperCase()}`, marginLeft, y + 6.5);

    y += 13;

    // Horizontal Divider
    doc.setLineWidth(0.4);
    doc.line(marginLeft, y, 195, y);
    y += 6;

    // Employee Details
    doc.setFont('helvetica', 'bolditalic');
    doc.setFontSize(9.5);
    doc.text('NAMA', marginLeft, y);
    doc.text(':', marginLeft + 22, y);
    doc.text(data.employeeName.toUpperCase(), marginLeft + 25, y);

    y += 4.5;
    doc.setFont('helvetica', 'bold');
    doc.text('NIY', marginLeft, y);
    doc.text(':', marginLeft + 22, y);
    doc.text(data.niy || '-', marginLeft + 25, y);

    y += 4.5;
    doc.text('NPWP', marginLeft, y);
    doc.text(':', marginLeft + 22, y);
    doc.text(data.npwp || '-', marginLeft + 25, y);

    y += 7;

    // Table Headers
    let tableStartY = y;
    const drawTableHeader = () => {
      tableStartY = y;
      doc.setFillColor(235, 235, 235);
      doc.rect(15, y, 90, 6, 'F');
      doc.rect(105, y, 90, 6, 'F');
      doc.rect(15, y, 90, 6);
      doc.rect(105, y, 90, 6);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(9);
      doc.text('PENERIMAAN', 60, y + 4.2, { align: 'center' });
      doc.text('POTONGAN', 150, y + 4.2, { align: 'center' });
      y += 6;
    };
    drawTableHeader();

    // Parse items to classify them into standard slots
    interface CustomSlipRow {
      type: 'heading' | 'item' | 'family-sub' | 'hari-tua' | 'presensi' | 'contribution' | 'note';
      label: string;
      amount?: number;
      contributionValue?: string;
      countText?: string;
      pctText?: string;
      baseText?: string;
      presensiCount?: string;
      presensiUnit?: string;
      presensiTimes?: string;
      presensiRate?: string;
    }

    const leftRows: CustomSlipRow[] = [];

    // A. GAJI UTAMA
    leftRows.push({ type: 'heading', label: 'A. GAJI UTAMA' });

    // Gaji Pokok
    const gapokItem = data.earnings.find(e => e.label.toUpperCase() === 'GAJI POKOK');
    const gapokVal = gapokItem ? gapokItem.amount : 0;
    leftRows.push({ type: 'item', label: 'GAJI POKOK', amount: gapokVal });

    // T. Keluarga
    leftRows.push({ type: 'heading', label: 'T. KELUARGA' });

    const family = explainFamilyAllowance(data.earnings, data.familyMetrics, '');
    if (family.metrics) {
      const m = family.metrics;
      const gapokStr = formatIDR(gapokVal);

      // Spouse
      const spouseCount = m.spouse_count || 0;
      const spouseAmt = spouseCount > 0 ? Math.round(gapokVal * 0.05 * spouseCount) : 0;
      leftRows.push({
        type: 'family-sub',
        label: 'ISTRI/SUAMI',
        countText: spouseCount > 0 ? `${spouseCount}  x` : '-',
        pctText: spouseCount > 0 ? '5%  x' : '-',
        baseText: spouseCount > 0 ? gapokStr : '-',
        amount: spouseAmt
      });

      // Children SD
      const sdCount = m.children_sd || 0;
      const sdAmt = sdCount > 0 ? Math.round(gapokVal * 0.05 * sdCount) : 0;
      leftRows.push({
        type: 'family-sub',
        label: 'ANAK S/D SD',
        countText: sdCount > 0 ? `${sdCount}  x` : '-',
        pctText: sdCount > 0 ? '5%  x' : '-',
        baseText: sdCount > 0 ? gapokStr : '-',
        amount: sdAmt
      });

      // Children SLTP
      const sltpCount = m.children_sltp || 0;
      const sltpAmt = sltpCount > 0 ? Math.round(gapokVal * 0.075 * sltpCount) : 0;
      leftRows.push({
        type: 'family-sub',
        label: 'ANAK : SLTP',
        countText: sltpCount > 0 ? `${sltpCount}  x` : '-',
        pctText: sltpCount > 0 ? '7.5%  x' : '-',
        baseText: sltpCount > 0 ? gapokStr : '-',
        amount: sltpAmt
      });

      // Children SLTA
      const sltaCount = m.children_slta || 0;
      const sltaAmt = sltaCount > 0 ? Math.round(gapokVal * 0.1 * sltaCount) : 0;
      leftRows.push({
        type: 'family-sub',
        label: 'ANAK : SLTA',
        countText: sltaCount > 0 ? `${sltaCount}  x` : '-',
        pctText: sltaCount > 0 ? '10%  x' : '-',
        baseText: sltaCount > 0 ? gapokStr : '-',
        amount: sltaAmt
      });

      // Children PT
      const ptCount = m.children_pt || 0;
      const ptAmt = ptCount > 0 ? Math.round(gapokVal * 0.125 * ptCount) : 0;
      leftRows.push({
        type: 'family-sub',
        label: 'ANAK : PT',
        countText: ptCount > 0 ? `${ptCount}  x` : '-',
        pctText: ptCount > 0 ? '12.5%  x' : '-',
        baseText: ptCount > 0 ? gapokStr : '-',
        amount: ptAmt
      });
    } else {
      const savedFamily = data.earnings.find(field => ['T. KELUARGA', 'TUNJANGAN KELUARGA'].includes(field.label.trim().toUpperCase()));
      leftRows.push({ type: 'item', label: 'TUNJANGAN KELUARGA', amount: savedFamily?.amount || 0 });
    }

    // T. Fungsional
    const fungItem = data.earnings.find(e => e.label.toUpperCase() === 'T. FUNGSIONAL' || e.label.toUpperCase() === 'TUNJANGAN JABATAN');
    leftRows.push({ type: 'item', label: 'T. FUNGSIONAL', amount: fungItem ? fungItem.amount : 0 });

    // Kepangkatan
    const rankItem = data.earnings.find(e => e.label.toUpperCase() === 'KEPANGKATAN');
    leftRows.push({ type: 'item', label: 'KEPANGKATAN', amount: rankItem ? rankItem.amount : 0 });

    for (const allowance of optionalLoyalisAllowanceRows(data.earnings)) {
      leftRows.push({ type: 'item', label: allowance.label.toUpperCase(), amount: allowance.amount });
    }

    // T. Hari Tua (10% of gapok)
    const htItem = data.earnings.find(e => e.label.toUpperCase() === 'T. HARI TUA');
    const htAmt = htItem ? htItem.amount : Math.round(gapokVal * 0.1);
    leftRows.push({
      type: 'hari-tua',
      label: 'T. HARI TUA',
      pctText: '10%  x',
      baseText: formatIDR(gapokVal),
      amount: htAmt
    });

    for (const group of ['employment', 'health', 'combined'] as const) {
      const items = data.earnings.filter(e => socialEarningGroup(e.label) === group);
      for (const item of items) leftRows.push({ type: 'item', label: displayLabel(item.label), amount: item.amount });
      if (!items.length && group !== 'combined') {
        leftRows.push({ type: 'item', label: displayLabel(group === 'employment' ? 'T. BPJS TK' : 'T. BPJS KES'), amount: 0 });
      }
    }
    if (contributions.length) {
      leftRows.push({ type: 'heading', label: SOCIAL_CONTRIBUTION_TITLE });
      leftRows.push({ type: 'note', label: SOCIAL_EARNINGS_NOTE });
      for (const { label, value } of contributions) {
        leftRows.push({ type: 'contribution', label, contributionValue: value });
      }
    }

    // Beras
    const berasItem = data.earnings.find(e => e.label.toUpperCase() === 'BERAS' || e.label.toUpperCase() === 'TUNJANGAN BERAS');
    leftRows.push({ type: 'item', label: 'BERAS', amount: berasItem ? berasItem.amount : 0 });

    // Presensi
    const presItem = data.earnings.find(e => e.label.toUpperCase() === 'PRESENSI');
    const presAmt = presItem ? presItem.amount : 0;
    if (presAmt > 0) {
      const rate = 1650;
      const hours = presAmt / rate;
      const hoursStr = Number(hours.toFixed(2)).toString().replace('.', ',');
      leftRows.push({
        type: 'presensi',
        label: 'PRESENSI',
        presensiCount: hoursStr,
        presensiUnit: 'Jam',
        presensiTimes: 'x',
        presensiRate: '1.650',
        amount: presAmt
      });
    } else {
      leftRows.push({ type: 'presensi', label: 'PRESENSI', presensiCount: '-', presensiUnit: 'Jam', presensiTimes: 'x', presensiRate: '-', amount: 0 });
    }

    // Bonus Presensi
    const bonusPresItem = data.earnings.find(e => e.label.toUpperCase() === 'BONUS PRESENSI');
    leftRows.push({ type: 'item', label: 'BONUS PRESENSI', amount: bonusPresItem ? bonusPresItem.amount : 0 });

    // Piket
    const piketItem = data.earnings.find(e => e.label.toUpperCase() === 'PIKET');
    leftRows.push({
      type: 'presensi',
      label: 'PIKET',
      presensiCount: '-',
      presensiUnit: '',
      presensiTimes: 'x',
      presensiRate: '-',
      amount: piketItem ? piketItem.amount : 0
    });

    // Lembur
    const lemburItem = data.earnings.find(e => e.label.toUpperCase() === 'LEMBUR');
    leftRows.push({
      type: 'presensi',
      label: 'LEMBUR',
      presensiCount: '-',
      presensiUnit: '',
      presensiTimes: 'x',
      presensiRate: '-',
      amount: lemburItem ? lemburItem.amount : 0
    });

    // B. STRUKTURAL
    leftRows.push({ type: 'heading', label: 'B. STRUKTURAL' });
    const structItems = data.earnings.filter(e => e.label.toUpperCase().startsWith('STRUKTURAL:'));
    if (structItems.length > 0) {
      structItems.forEach(item => {
        const cleanLabel = item.label.substring(11).trim();
        leftRows.push({ type: 'item', label: cleanLabel, amount: item.amount });
      });
    } else {
      leftRows.push({ type: 'item', label: '-', amount: 0 });
    }

    // C. VAKASI TAMBAHAN
    leftRows.push({ type: 'heading', label: 'C. VAKASI TAMBAHAN' });

    const specialLabels = [
      'GAJI POKOK', 'T. KELUARGA', 'TUNJANGAN KELUARGA', 'T. FUNGSIONAL', 'TUNJANGAN JABATAN',
      'KEPANGKATAN', 'T. HARI TUA', 'T. BPJS TK', 'T. BPJS KES', 'BERAS', 'TUNJANGAN BERAS',
      'PRESENSI', 'BONUS PRESENSI', 'PIKET', 'LEMBUR'
    ];
    const eventItems = data.earnings.filter(e => {
      const labelUpper = e.label.toUpperCase();
      return !socialEarningGroup(e.label) && !isOptionalLoyalisAllowanceLabel(e.label) && !specialLabels.includes(labelUpper) && !labelUpper.startsWith('STRUKTURAL:');
    });

    if (eventItems.length > 0) {
      eventItems.forEach((item, idx) => {
        leftRows.push({ type: 'item', label: `${idx + 1}   ${displayLabel(item.label)}`, amount: item.amount });
      });
    } else {
      leftRows.push({ type: 'item', label: '-', amount: 0 });
    }

    // ─── POTONGAN SIDE ROWS ──────────────────────────────────────────
    const rightRows: CustomSlipRow[] = [];

    const findDeduction = (...labels: string[]) =>
      data.deductions.find(d => labels.includes(d.label.toUpperCase()));
    const deductionItems: { label: string; field?: PaySlipField; onlyWhenPresent?: boolean }[] = [
      { label: 'KOPERASI ROCHMAD', field: findDeduction('KOP. ROCHMAD', 'KOPERASI ROCHMAD') },
      { label: 'BPJS', field: findDeduction('BPJS') },
      { label: 'TABUNGAN HARI TUA BNI SIMPONI', field: findDeduction('TABUNGAN HARI TUA BNI SIMPONI', 'THT') },
      { label: 'TABUNGAN', field: findDeduction('TABUNGAN') },
      { label: 'ZAKAT INFAQ SODAQOH', field: findDeduction('ZAKAT INFAQ SODAQOH', 'ZIZ') },
      { label: 'REVISI GAJI', field: findDeduction('REVISI GAJI') },
      { label: 'PINLU/TAGIHAN', field: findDeduction('PINLU/TAGIHAN') },
      { label: 'PINJAMAN KOP. UNIPDU', field: findDeduction('PINJAMAN KOP. UNIPDU', 'KOP. UNIPDU REJOSO GEMILANG', 'KOPERASI UNIPDU REJOSO GEMILANG') },
      // Show the attendance deductions whenever the saved slip carries them.
      { label: 'POTONGAN PRESENSI', field: findDeduction('POTONGAN PRESENSI'), onlyWhenPresent: true },
      { label: 'POTONGAN BONUS PRESENSI', field: findDeduction('POTONGAN BONUS PRESENSI'), onlyWhenPresent: true },
      { label: 'IURAN POKOK KOP. UNIPDU', field: findDeduction('IURAN POKOK KOP. UNIPDU'), onlyWhenPresent: true },
      { label: 'IURAN WAJIB KOP. UNIPDU', field: findDeduction('IURAN WAJIB KOP. UNIPDU', 'IURAN WAJIB KOP. REJOSO GEMILANG', 'SIMPANAN WAJIB KOPERASI') },
    ];
    deductionItems
      .filter(item => !item.onlyWhenPresent || item.field)
      .forEach((item, index) => {
        rightRows.push({
          type: 'item',
          label: `${String(index + 1).padEnd(4)}${displayLabel(item.label)}`,
          amount: item.field ? item.field.amount : 0,
        });
      });

    // ─── Drawing Rows ──────────────────────────────────────────────
    const numRows = Math.max(leftRows.length, rightRows.length);
    const dividerX = 105;
    const drawTableBorders = () => {
      doc.setDrawColor(0);
      doc.setLineWidth(0.3);
      doc.rect(15, tableStartY, 180, y - tableStartY);
      doc.line(dividerX, tableStartY, dividerX, y);
    };

    for (let i = 0; i < numRows; i++) {
      // 1. Calculate split lines & determine dynamic row height for this step
      let leftLines: string[] = [];
      let leftStartX = 17;
      if (i < leftRows.length) {
        const row = leftRows[i];
        if (row.type === 'heading') {
          leftLines = doc.splitTextToSize(row.label, 85);
        } else if (row.type === 'contribution') {
          leftStartX = 20;
          leftLines = doc.splitTextToSize(row.label, 55);
        } else if (row.type === 'note') {
          leftLines = doc.splitTextToSize(row.label, 85);
        } else if (row.type === 'item') {
          const isIndented = row.label.startsWith('      ') || row.label.startsWith('    ');
          leftStartX = isIndented ? 21 : 17;
          leftLines = doc.splitTextToSize(row.label.trim(), 76 - leftStartX);
        } else {
          leftLines = [row.label];
        }
      }

      let rightLines: string[] = [];
      if (i < rightRows.length) {
        const row = rightRows[i];
        if (row.type === 'heading') {
          rightLines = doc.splitTextToSize(row.label, 85);
        } else {
          rightLines = doc.splitTextToSize(row.label, 60);
        }
      }

      const leftCount = leftLines.length;
      const rightCount = rightLines.length;
      const maxLines = Math.max(leftCount, rightCount, 1);
      const currentRowHeight = maxLines > 1 ? (maxLines * 3.4) + 1.2 : 4.2;
      if (paginateSocialEarnings && y + currentRowHeight > pageHeight - 52) {
        drawTableBorders();
        y = nextSlipPage();
        drawTableHeader();
      }
      const rowY = y;

      // Draw light horizontal divider at the bottom of the row
      doc.setDrawColor(210, 210, 210);
      doc.setLineWidth(0.15);
      doc.line(15, rowY + currentRowHeight, 195, rowY + currentRowHeight);

      // Left Column
      if (i < leftRows.length) {
        const row = leftRows[i];
        doc.setFontSize(7.5);

        if (row.type === 'heading') {
          doc.setFont('helvetica', 'bold');
          doc.text(leftLines, 17, rowY + 3.1);
        } else if (row.type === 'contribution' || row.type === 'note') {
          doc.setFont('helvetica', row.type === 'note' ? 'italic' : 'normal');
          doc.text(leftLines, leftStartX, rowY + 3.1);
          if (row.contributionValue) {
            doc.text(row.contributionValue, 102, rowY + 3.1, { align: 'right' });
          }
        } else if (row.type === 'family-sub') {
          doc.setFont('helvetica', 'normal');
          doc.text(row.label, 21, rowY + 3.1);
          
          doc.text(row.countText || '-', 43, rowY + 3.1);
          doc.text(row.pctText || '-', 50, rowY + 3.1);
          doc.text(row.baseText || '-', 60, rowY + 3.1);
          
          doc.text('=', 78, rowY + 3.1);
          const amtText = row.amount && row.amount > 0 ? formatIDR(row.amount) : '-';
          doc.text(amtText, 102, rowY + 3.1, { align: 'right' });
        } else if (row.type === 'hari-tua') {
          doc.setFont('helvetica', 'normal');
          doc.text(row.label, 17, rowY + 3.1);
          
          doc.text(row.pctText || '-', 50, rowY + 3.1);
          doc.text(row.baseText || '-', 60, rowY + 3.1);
          
          doc.text('=', 78, rowY + 3.1);
          const amtText = row.amount && row.amount > 0 ? formatIDR(row.amount) : '-';
          doc.text(amtText, 102, rowY + 3.1, { align: 'right' });
        } else if (row.type === 'presensi') {
          doc.setFont('helvetica', 'normal');
          doc.text(row.label, 17, rowY + 3.1);
          
          doc.text(row.presensiCount || '-', 43, rowY + 3.1);
          if (row.presensiUnit) {
            doc.text(row.presensiUnit, 50, rowY + 3.1);
          }
          doc.text(row.presensiTimes || 'x', 58, rowY + 3.1);
          doc.text(row.presensiRate || '-', 64, rowY + 3.1);
          
          doc.text('=', 78, rowY + 3.1);
          const amtText = row.amount && row.amount > 0 ? formatIDR(row.amount) : '-';
          doc.text(amtText, 102, rowY + 3.1, { align: 'right' });
        } else {
          doc.setFont('helvetica', 'normal');
          doc.text(leftLines, leftStartX, rowY + 3.1);
          
          doc.text('=', 78, rowY + 3.1);
          const amtText = row.amount && row.amount > 0 ? formatIDR(row.amount) : '-';
          doc.text(amtText, 102, rowY + 3.1, { align: 'right' });
        }
      }

      // Right Column
      if (i < rightRows.length) {
        const row = rightRows[i];
        doc.setFontSize(7.5);

        if (row.type === 'heading') {
          doc.setFont('helvetica', 'bold');
          doc.text(rightLines, 107, rowY + 3.1);
        } else {
          doc.setFont('helvetica', 'normal');
          doc.text(rightLines, 107, rowY + 3.1);
          
          doc.text('=', 168, rowY + 3.1);
          const amtText = row.amount && row.amount > 0 ? formatIDR(row.amount) : '-';
          doc.text(amtText, 192, rowY + 3.1, { align: 'right' });
        }
      }

      y += currentRowHeight;
    }

    // Outer borders and solid middle divider
    drawTableBorders();

    // ─── Table Footer ───
    const totalEarnings = data.earnings.reduce((sum, e) => sum + e.amount, 0);
    const totalDeductions = data.deductions.reduce((sum, d) => sum + d.amount, 0);
    const taxRows = data.taxes || [];
    const totalTax = taxRows.reduce((sum, t) => sum + t.amount, 0);
    
    doc.setFillColor(235, 235, 235);
    doc.rect(15, y, 90, 6, 'F');
    doc.rect(105, y, 90, 6, 'F');

    doc.rect(15, y, 90, 6);
    doc.rect(105, y, 90, 6);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.text('JUMLAH PENERIMAAN', 17, y + 4.2);
    doc.text(':', 78, y + 4.2);
    doc.text(formatIDR(totalEarnings), 102, y + 4.2, { align: 'right' });

    doc.text('JUMLAH POTONGAN', 107, y + 4.2);
    doc.text(':', 168, y + 4.2);
    doc.text(formatIDR(totalDeductions), 192, y + 4.2, { align: 'right' });

    y += 6;

    // ─── Pajak Row (own category, below Potongan) ───
    if (taxRows.length > 0) {
      doc.setFillColor(250, 250, 250);
      doc.rect(105, y, 90, 6, 'F');
      doc.rect(105, y, 90, 6);
      doc.rect(15, y, 90, 6);

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8);
      doc.text('PAJAK PENGHASILAN', 107, y + 4.2);
      doc.text(':', 168, y + 4.2);
      doc.text(formatIDR(totalTax), 192, y + 4.2, { align: 'right' });
      y += 6;
    }

    // ─── Net Salary Box ───
    const netSalary = totalEarnings - totalDeductions - totalTax;
    doc.setFillColor(245, 245, 245);
    doc.rect(15, y, 180, 10, 'F');
    doc.rect(15, y, 180, 10);

    doc.setFontSize(12);
    doc.setFont('helvetica', 'bold');
    doc.text('PENERIMAAN BERSIH', 20, y + 6.5);
    doc.text(formatIDR(netSalary), 192, y + 6.5, { align: 'right' });

    y += 10;

    // ─── Quote Block ───
    y += 4;
    doc.setFillColor(255, 253, 248);
    doc.setLineWidth(0.2);
    doc.rect(15, y, 180, 15, 'FD');

    const quote = '"Berimanlah kamu kepada Allah dan RasulNya dan nafkahkanlah sebagian dari hartamu yang Allah telah menjadikan kamu menguasainya. Maka orang-orang yang beriman diantara kamu dan yang menafkahkankan sebagian dari hartanya memperoleh pahala yang besar." (QS.57.7)';
    doc.setFont('times', 'italic');
    doc.setFontSize(8.5);
    const lines = doc.splitTextToSize(quote, 172);
    doc.text(lines, 105, y + 5.5, { align: 'center', maxWidth: 172 });

  } else {
    // ─── BLUE COLLAR STANDARD LAYOUT ──────────────────────────────────
    const isSatpam = data.jobCategory.toUpperCase().includes('SATPAM');
    const earnings = isSatpam
      ? mergeSatpamLegacyBonusIntoTunjangan(data.earnings)
      : data.earnings;
    const marginLeft = 35;
    const marginRight = 35;
    const contentWidth = pageWidth - marginLeft - marginRight;
    // Header (Kop Surat)
    doc.addImage(LOGO_YAPETIDU_BASE64, 'PNG', 15, 10, 14, 14);
    doc.addImage(LOGO_UNIPDU_BASE64, 'PNG', 181, 10, 14, 14);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.text("YAYASAN PESANTREN TINGGI DARUL 'ULUM", pageWidth / 2, 13, { align: 'center' });
    
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10.5);
    doc.text("UNIVERSITAS PESANTREN TINGGI DARUL 'ULUM", pageWidth / 2, 17.5, { align: 'center' });
    
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.text("Pondok Pesantren Darul 'Ulum Peterongan Jombang 61481 Telp. (0321) 873655", pageWidth / 2, 21.5, { align: 'center' });

    // Double line divider
    doc.setDrawColor(0);
    doc.setLineWidth(0.6);
    doc.line(15, 26, 195, 26);
    doc.setLineWidth(0.2);
    doc.line(15, 27, 195, 27);

    let y = 33;

    // Title: SLIP GAJI
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(12.5);
    doc.text('SLIP GAJI', pageWidth / 2, y, { align: 'center' });
    y += 5.5;

    // Sleek Pill for Job Category
    const pillHeight = 6.5;
    const pillWidth = 70; // Elegant centered width
    doc.setFillColor(242, 242, 242);
    doc.roundedRect((pageWidth - pillWidth) / 2, y, pillWidth, pillHeight, 1.5, 1.5, 'F');
    
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10.5);
    doc.text(data.jobCategory.toUpperCase(), pageWidth / 2, y + 4.5, { align: 'center' });
    y += pillHeight + 4;

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9.5);
    doc.text(`BULAN: ${data.period.toUpperCase()}`, pageWidth / 2, y, { align: 'center' });
    y += 9;

    // Employee Info
    doc.setFontSize(10);
    doc.setFont('helvetica', 'bold');
    doc.text('NAMA', marginLeft, y);
    doc.setFont('helvetica', 'normal');
    doc.text(':', marginLeft + 20, y);
    doc.text(data.employeeName.toUpperCase(), marginLeft + 23, y);
    y += 8;

    // Table Setup
    const colWidths = {
      no: 10,
      uraian: 70,
      jumlah: 30,
      total: 30
    };

    const startX = marginLeft;
    const tableWidth = colWidths.no + colWidths.uraian + colWidths.jumlah + colWidths.total;

    const drawRow = (rowY: number, rowHeight: number, isHeader: boolean = false, isGrey: boolean = false) => {
      if (paginateSocialEarnings && rowY + rowHeight > pageHeight - 42) {
        const font = doc.getFont();
        const fontSize = doc.getFontSize();
        y = nextSlipPage();
        rowY = y;
        doc.setFont(font.fontName, font.fontStyle);
        doc.setFontSize(fontSize);
      }
      if (isGrey) {
        doc.setFillColor(235, 235, 235);
        doc.rect(startX, rowY, tableWidth, rowHeight, 'F');
      }
      doc.setDrawColor(0);
      doc.setLineWidth(0.2);
      doc.rect(startX, rowY, tableWidth, rowHeight);
    };

    // Table Headers
    doc.setFontSize(11);
    doc.setFont('helvetica', 'bold');
    const headerHeight = 7;
    drawRow(y, headerHeight);
    doc.text('NO', startX + colWidths.no / 2, y + 5, { align: 'center' });
    doc.text('URAIAN', startX + colWidths.no + 5, y + 5);
    doc.text('JUMLAH', startX + colWidths.no + colWidths.uraian + colWidths.jumlah / 2, y + 5, { align: 'center' });
    doc.text('TOTAL', startX + colWidths.no + colWidths.uraian + colWidths.jumlah + colWidths.total / 2, y + 5, { align: 'center' });
    y += headerHeight;

    // Section Title: Penerimaan
    const rowH = 6;
    drawRow(y, rowH, false, true);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.text('I. PENERIMAAN', startX + 5, y + 4.5);
    y += rowH;

    // Earnings
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(10);
    let totalEarnings = 0;

    earnings.forEach((item, index) => {
      const label = doc.splitTextToSize(displayLabel(item.label).toUpperCase(), colWidths.uraian - 4);
      const height = Math.max(rowH, label.length * 4 + 2);
      drawRow(y, height);
      doc.text((index + 1).toString(), startX + colWidths.no / 2, y + 4.5, { align: 'center' as const });
      doc.text(label, startX + colWidths.no + 2, y + 4.5);
      doc.text(formatIDR(item.amount), startX + colWidths.no + colWidths.uraian + colWidths.jumlah - 2, y + 4.5, { align: 'right' as const });
      totalEarnings += item.amount;
      y += height;
    });

    if (contributions.length) {
      drawRow(y, rowH, false, true);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(9);
      doc.text(SOCIAL_CONTRIBUTION_TITLE, startX + 5, y + 4.5);
      y += rowH;
      drawRow(y, rowH);
      doc.setFont('helvetica', 'italic');
      doc.setFontSize(8);
      doc.text(SOCIAL_EARNINGS_NOTE, startX + 5, y + 4.5);
      y += rowH;
      for (const { label, value } of contributions) {
        drawRow(y, rowH);
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(8);
        doc.text(label, startX + colWidths.no + 3, y + 4.5);
        doc.text(value, startX + colWidths.no + colWidths.uraian + colWidths.jumlah - 2, y + 4.5, { align: 'right' });
        y += rowH;
      }
      doc.setFontSize(10);
    }

    // Earnings Total row
    doc.setFont('helvetica', 'bold');
    drawRow(y, rowH, false, true);
    doc.text('JUMLAH PENERIMAAN', startX + 5, y + 4.5);
    doc.text(formatIDR(totalEarnings), startX + tableWidth - 2, y + 4.5, { align: 'right' as const });
    y += rowH;

    // Empty row for spacing between sections
    drawRow(y, rowH);
    y += rowH;

    // Section Title: Potongan
    drawRow(y, rowH, false, true);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.text('II. POTONGAN', startX + 5, y + 4.5);
    y += rowH;

    // Deductions
    doc.setFont('helvetica', 'normal');
    let totalDeductions = 0;

    data.deductions.forEach((item, index) => {
      drawRow(y, rowH);
      doc.text((index + 1).toString(), startX + colWidths.no / 2, y + 4.5, { align: 'center' as const });
      doc.text(displayLabel(item.label).toUpperCase(), startX + colWidths.no + 2, y + 4.5);
      doc.text(formatIDR(item.amount), startX + colWidths.no + colWidths.uraian + colWidths.jumlah - 2, y + 4.5, { align: 'right' as const });
      totalDeductions += item.amount;
      y += rowH;
    });

    // Deductions Total row
    doc.setFont('helvetica', 'bold');
    drawRow(y, rowH, false, true);
    doc.text('JUMLAH POTONGAN', startX + 5, y + 4.5);
    doc.text(formatIDR(totalDeductions), startX + tableWidth - 2, y + 4.5, { align: 'right' as const });
    y += rowH;

    // Section III: Pajak — its own category, printed after Potongan. An
    // untaxed slip prints exactly as it always did.
    const taxRows = data.taxes || [];
    let totalTax = 0;

    if (taxRows.length > 0) {
      drawRow(y, rowH);
      y += rowH;

      drawRow(y, rowH, false, true);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(9.5);
      doc.text('III. PAJAK', startX + 5, y + 4.5);
      y += rowH;

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(10);
      taxRows.forEach((item, index) => {
        drawRow(y, rowH);
        doc.text((index + 1).toString(), startX + colWidths.no / 2, y + 4.5, { align: 'center' as const });
        doc.text(item.label.toUpperCase(), startX + colWidths.no + 2, y + 4.5);
        doc.text(formatIDR(item.amount), startX + colWidths.no + colWidths.uraian + colWidths.jumlah - 2, y + 4.5, { align: 'right' as const });
        totalTax += item.amount;
        y += rowH;
      });

      doc.setFont('helvetica', 'bold');
      drawRow(y, rowH, false, true);
      doc.text('JUMLAH PAJAK', startX + 5, y + 4.5);
      doc.text(formatIDR(totalTax), startX + tableWidth - 2, y + 4.5, { align: 'right' as const });
      y += rowH;
    }

    // Net Salary
    const netSalary = totalEarnings - totalDeductions - totalTax;
    drawRow(y, rowH + 1, false, true);
    doc.setFontSize(11);
    doc.text('GAJI BERSIH', startX + 5, y + 5);
    doc.text(formatIDR(netSalary), startX + tableWidth - 2, y + 5, { align: 'right' as const });
    y += rowH + 1;

    // Terbilang Row (Spelled out numbers in Indonesian)
    const words = `${terbilang(netSalary)} Rupiah`;
    drawRow(y, rowH, false, false);
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(8.5);
    doc.text(`Terbilang: "${words}"`, startX + 5, y + 4.5);
    y += rowH;

    // Quote Row in Cream Color
    const quoteText = '"Berimanlah kamu kepada Allah dan Rosulnya dan nafkahkanlah sebagian dari hartamu yang Allah telah menjadikan kamu menguasainya. Maka orang-orang yang beriman diantara kamu dan yang menafkahkankan sebagian dari hartanya memperoleh pahala yang besar."(QS.57.7)';
    doc.setFont('times', 'italic');
    doc.setFontSize(8.5);
    const quoteLines = doc.splitTextToSize(quoteText, tableWidth - 10);
    const quoteRowH = (quoteLines.length * 4.2) + 4;

    doc.setFillColor(253, 238, 221); // Beautiful cream background
    doc.rect(startX, y, tableWidth, quoteRowH, 'F');
    doc.setDrawColor(0);
    doc.setLineWidth(0.2);
    doc.rect(startX, y, tableWidth, quoteRowH);

    doc.setTextColor(0);
    let quoteY = y + 4.5;
    quoteLines.forEach((line: string) => {
      doc.text(line, startX + tableWidth / 2, quoteY, { align: 'center' });
      quoteY += 4.2;
    });
    y += quoteRowH + 5;
  }
}

function drawDocumentationPage(doc: jsPDF, data: PaySlipData): void {
  const earningsHaveContributions = data.earnings.some((field) => isSocialComponentEarning(field.label));
  const contributionNote = earningsHaveContributions
    ? 'Komponen tunjangan tercantum sebagai baris penerimaan.'
    : 'Rincian kontribusi tersedia di bagian Rincian Iuran Jaminan Sosial.';
  const displayLabel = (label: string) => socialPayrollLabel(label, Boolean(data.bpjsContributions));
  const formatIDR = (amount: number): string => {
    return 'Rp ' + new Intl.NumberFormat('id-ID', {
      minimumFractionDigits: 0,
      maximumFractionDigits: 0,
    }).format(amount);
  };
  const isSatpam = data.jobCategory.toUpperCase().includes('SATPAM');
  const earnings = isSatpam
    ? mergeSatpamLegacyBonusIntoTunjangan(data.earnings)
    : data.earnings;

  const startX = 15;
  const tableWidth = 180;
  const pageHeight = 297;
  const bottomMargin = 15;
  let y = 15;

  function drawPageHeader(titleText = 'LAMPIRAN: PANDUAN & PERHITUNGAN PENERIMAAN GAJI') {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.setTextColor(63, 81, 181); // Indigo color
    doc.text(titleText, startX, y);
    
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(100);
    doc.text(`Nama: ${data.employeeName.toUpperCase()}  |  NIY: ${data.niy || '-'}  |  Periode: ${data.period}`, startX, y + 4);
    
    doc.setDrawColor(200, 210, 230);
    doc.setLineWidth(0.4);
    doc.line(startX, y + 6, startX + tableWidth, y + 6);
    y += 12;
  }

  drawPageHeader();

  // Extract all amounts from data.earnings / data.deductions for calculations
  const gapokVal = earnings.find((e) => e.label.toUpperCase() === 'GAJI POKOK')?.amount || 0;
  const tunjKeluargaVal = earnings.find((e) => e.label.toUpperCase() === 'T. KELUARGA' || e.label.toUpperCase() === 'TUNJANGAN KELUARGA')?.amount || 0;
  const tunjFungsionalVal = earnings.find((e) => e.label.toUpperCase() === 'T. FUNGSIONAL' || e.label.toUpperCase() === 'TUNJANGAN FUNGSIONAL')?.amount || 0;
  const tunjKepangkatanVal = earnings.find((e) => e.label.toUpperCase() === 'KEPANGKATAN')?.amount || 0;
  const tunjHariTuaVal = earnings.find((e) => e.label.toUpperCase() === 'T. HARI TUA' || e.label.toUpperCase() === 'TUNJANGAN HARI TUA')?.amount || 0;
  const bpjsTkVal = earnings.filter((e) => socialEarningGroup(e.label) === 'employment').reduce((sum, e) => sum + e.amount, 0);
  const bpjsKesVal = earnings.filter((e) => socialEarningGroup(e.label) === 'health').reduce((sum, e) => sum + e.amount, 0);
  const berasVal = earnings.find((e) => e.label.toUpperCase() === 'BERAS')?.amount || 0;
  const totalStrukturalVal = earnings
    .filter((e) => e.label.toUpperCase().startsWith('STRUKTURAL:'))
    .reduce((sum, e) => sum + e.amount, 0);

  const totalVakasiVal = earnings
    .filter((e) => !socialEarningGroup(e.label) && !isOptionalLoyalisAllowanceLabel(e.label) && !['GAJI POKOK', 'T. KELUARGA', 'TUNJANGAN KELUARGA', 'T. FUNGSIONAL', 'TUNJANGAN FUNGSIONAL', 'KEPANGKATAN', 'T. HARI TUA', 'TUNJANGAN HARI TUA', 'BERAS', 'PRESENSI', 'BONUS PRESENSI', 'PIKET', 'LEMBUR'].includes(e.label.toUpperCase()) && !e.label.toUpperCase().startsWith('STRUKTURAL:'))
    .reduce((sum, e) => sum + e.amount, 0);

  // Reads both slip shapes: legacy (full earning + Potongan rows) and net.
  const presence = loyalisPresenceBreakdown({
    earnings,
    deductions: data.deductions,
    presenceInfo: data.presenceInfo,
  });
  const rp = (value: number) => formatIDR(value).replace(/\s+/g, '');

  let vakasiEvents = data.vakasiEvents || [];
  if (vakasiEvents.length === 0 && earnings) {
    const standardLabels = [
      'GAJI POKOK', 'T. KELUARGA', 'TUNJANGAN KELUARGA', 'T. FUNGSIONAL', 'TUNJANGAN FUNGSIONAL',
      'KEPANGKATAN', 'T. HARI TUA', 'TUNJANGAN HARI TUA',
      'T. BPJS TK', 'BPJS TK', 'T. BPJS KES', 'BPJS KES', 'BERAS', 'PRESENSI', 'BONUS PRESENSI',
      'TUNJANGAN JABATAN', 'PIKET', 'LEMBUR'
    ];
    const extracted = earnings.filter(e =>
      !socialEarningGroup(e.label) &&
      !isOptionalLoyalisAllowanceLabel(e.label) &&
      !standardLabels.includes(e.label.toUpperCase()) &&
      !e.label.toUpperCase().startsWith('STRUKTURAL:') &&
      e.amount > 0
    );
    vakasiEvents = extracted.map(e => ({
      eventName: e.label,
      payGiven: e.amount
    }));
  }
  const family = explainFamilyAllowance(earnings, data.familyMetrics, '');
  const famMetrics = family.metrics;

  const ensureSpace = (height: number, pageTitle = 'LAMPIRAN: PANDUAN & PERHITUNGAN PENERIMAAN GAJI') => {
    if (y + height > pageHeight - bottomMargin) {
      doc.addPage();
      y = 15;
      drawPageHeader(pageTitle);
    }
  };

  const getEarningAmount = (labels: string[]) => {
    const match = earnings.find((e) => labels.some(l => e.label.toUpperCase() === l.toUpperCase() || e.label.toUpperCase().includes(l.toUpperCase())));
    return match ? match.amount : 0;
  };
  const getDeductionAmount = (labels: string[]) => {
    const match = data.deductions.find((d) => labels.some(l => d.label.toUpperCase() === l.toUpperCase() || d.label.toUpperCase().includes(l.toUpperCase())));
    return match ? match.amount : 0;
  };

  const mapDeductionToSection = (d: PaySlipField, indexNum: number) => {
    const labelUpper = d.label.toUpperCase();
    let title = `${indexNum}. ${d.label.toUpperCase()}`;
    let bullets: string[] = [];
    let note = '';

    if (labelUpper.includes('BPJS')) {
      title = `${indexNum}. ${displayLabel('POTONGAN BPJS').toUpperCase()}`;
      bullets = data.bpjsContributions ? [
        'Nominal jaminan sosial yang dicatat pada sisi Potongan slip gaji.',
      ] : [
        'Iuran BPJS Ketenagakerjaan dan/atau Kesehatan yang dicatat pada sisi Potongan.',
        'Karena iuran ditanggung 100% oleh lembaga, nominal Potongan ini persis seimbang dengan Tunjangan BPJS pada sisi Penerimaan (Net Zero Effect).'
      ];
      note = data.bpjsContributions ? 'Potongan pada slip gaji' : 'Subsidi 100% Lembaga (Net Zero Effect)';
    } else if (labelUpper === 'IURAN POKOK KOP. UNIPDU') {
      title = `${indexNum}. IURAN POKOK KOPERASI UNIPDU`;
      bullets = ['Iuran satu kali saat menjadi anggota Koperasi UNIPDU.'];
      note = 'Simpanan Pokok Koperasi UNIPDU';
    } else if (labelUpper.includes('PINJAMAN KOP') || labelUpper.includes('KOPERASI UNIPDU')) {
      title = `${indexNum}. PINJAMAN KOPERASI UNIPDU`;
      bullets = [
        'Potongan cicilan bulanan pinjaman anggota Koperasi UNIPDU.',
        'Dipotong secara otomatis dari penggajian bulanan sesuai jadwal angsuran.'
      ];
      note = 'Cicilan Otomatis Koperasi UNIPDU';
    } else if (labelUpper.includes('IURAN WAJIB')) {
      title = `${indexNum}. IURAN WAJIB KOPERASI UNIPDU`;
      bullets = [
        'Iuran wajib keanggotaan Koperasi UNIPDU.',
        'Disisihkan setiap bulan sebagai simpanan wajib anggota.'
      ];
      note = 'Simpanan Wajib Koperasi UNIPDU';
    } else if (labelUpper.includes('BNI SIMPONI') || labelUpper.includes('THT')) {
      title = `${indexNum}. TABUNGAN HARI TUA DAN/ATAU BNI SIMPONI`;
      bullets = [
        'Potongan tabungan pensiun / hari tua melalui program Tabungan Hari Tua (THT) dan/atau BNI Simponi.',
        'Sesuai dengan kesepakatan dan profil kepegawaian.'
      ];
      note = 'Program Tabungan Pensiun THT / BNI Simponi';
    } else if (labelUpper.includes('ROCHMAD')) {
      title = `${indexNum}. KOPERASI ROCHMAD`;
      bullets = [
        'Potongan rutin keanggotaan atau angsuran Koperasi Rochmad.'
      ];
      note = 'Keanggotaan Koperasi Rochmad';
    } else if (labelUpper.includes('PINLU') || labelUpper.includes('TAGIHAN')) {
      title = `${indexNum}. PINLU / TAGIHAN`;
      bullets = [
        'Potongan pinjaman lunak (Pinlu) dari lembaga atau tagihan resmi lainnya yang dicicil/dibayar dari gaji.'
      ];
      note = 'Pinjaman Lunak / Tagihan Resmi';
    } else if (labelUpper.includes('PRESENSI') && !labelUpper.includes('BONUS')) {
      title = `${indexNum}. POTONGAN PRESENSI`;
      bullets = [
        'Potongan berdasarkan selisih antara waktu kehadiran aktual dan target waktu kerja (delta menit x Rp 27,5).'
      ];
      note = 'Deviasi Menit Kerja Aktif';
    } else if (labelUpper.includes('BONUS PRESENSI')) {
      title = `${indexNum}. POTONGAN BONUS PRESENSI`;
      bullets = [
        'Penyesuaian potongan bonus presensi berdasarkan stratum deviasi kedisiplinan.'
      ];
      note = 'Penyesuaian Stratum Bonus Presensi';
    } else if (labelUpper.includes('ZAKAT') || labelUpper.includes('INFAQ')) {
      title = `${indexNum}. ZAKAT / INFAQ / SODAQOH`;
      bullets = [
        'Potongan zakat profesi, infaq, atau sodaqoh yang disalurkan melalui lembaga.'
      ];
      note = 'Zakat & Infaq Pegawai';
    } else if (labelUpper.includes('TABUNGAN')) {
      title = `${indexNum}. TABUNGAN PEGAWAI`;
      bullets = [
        'Potongan tabungan wajib pegawai yang disisihkan setiap bulan.'
      ];
      note = 'Tabungan Rutin Bulanan';
    } else {
      title = `${indexNum}. ${d.label.toUpperCase()}`;
      bullets = [
        `Potongan resmi penggajian untuk ${d.label}.`
      ];
      note = 'Potongan Resmi Kepegawaian';
    }

    return {
      title,
      bullets,
      params: [
        { label: 'Jenis Potongan', val: d.label },
        { label: 'Keterangan Detail', val: note },
        { label: 'Nominal Potongan', val: formatIDR(d.amount), highlight: true }
      ]
    };
  };

  const totalDeductionsVal = data.deductions.reduce((sum, d) => sum + d.amount, 0);
  const totalEarningsVal = data.earnings.reduce((sum, e) => sum + e.amount, 0);
  const taxBaseVal = totalEarningsVal - totalDeductionsVal;

  /**
   * The tax appendix. It is grouped with the Potongan pages because both
   * reduce the take-home figure, but it is labelled as its own category so a
   * reader is never told the tax is a potongan.
   */
  const buildTaxSections = (startIndex: number) =>
    (data.taxes || [])
      .filter((tax) => tax.amount !== 0)
      .map((tax, idx) => {
        const isFinalPph21 = data.taxMethod === 'pph21_final';
        const isTer = !isFinalPph21 && (/\bTER [ABC]\b/i.test(tax.label) || data.taxMethod === 'ter');
        const rateMatch = tax.label.match(/\(([0-9.]+)%\)/);
        const rateDisplay = rateMatch
          ? `${rateMatch[1]}%`
          : (data.terRate != null ? `${(data.terRate * 100).toFixed(2).replace(/\.00$/, '')}%` : '-');
        const categoryMatch = tax.label.match(/TER\s+([A-C])/i);
        const categoryDisplay = data.terCategory || (categoryMatch ? categoryMatch[1].toUpperCase() : 'A');

        return {
          title: `${startIndex + idx}. ${tax.label.toUpperCase()}`,
          bullets: isFinalPph21 ? [
            'PPh 21 masa pajak terakhir adalah selisih antara PPh 21 setahun dan pemotongan pada masa pajak sebelumnya.',
          ] : isTer ? [
            'Pajak Penghasilan (PPh 21) dihitung menggunakan mekanisme Tarif Efektif Rata-Rata (TER) Bulanan berdasarkan PP No. 58 Tahun 2023 dan PMK No. 168 Tahun 2023.',
            `Kategori TER (${categoryDisplay}) ditentukan oleh status PTKP pegawai${data.ptkpStatus ? ` (${data.ptkpStatus})` : ''}.`,
            'Dasar pengenaan pajak adalah Penghasilan Bruto PPh 21 bulan berjalan.',
            'Pajak dicatat sebagai kategori tersendiri, terpisah dari Potongan rutin.',
          ] : [
            'Pajak penghasilan dikenakan saat gaji bersih (penerimaan dikurangi potongan) mencapai Rp 6.000.000.',
            'Tarif 5% dihitung dari gaji bersih sebelum pajak, bukan dari salah satu komponen penerimaan.',
            'Pajak dicatat sebagai kategori tersendiri, terpisah dari Potongan.',
          ],
          params: isFinalPph21 ? [
            { label: 'Penghasilan Bruto PPh 21 bulan ini', val: formatIDR(data.pph21Gross ?? totalEarningsVal) },
            { label: 'Selisih PPh 21', val: formatIDR(tax.amount), highlight: true },
          ] : isTer ? [
            { label: 'Dasar Pengenaan (Penghasilan Bruto)', val: formatIDR(data.pph21Gross ?? totalEarningsVal) },
            { label: 'Kategori TER', val: `Kategori ${categoryDisplay}${data.ptkpStatus ? ` (PTKP: ${data.ptkpStatus})` : ''}` },
            { label: 'Tarif Efektif (TER)', val: rateDisplay },
            { label: 'Nominal Pajak', val: formatIDR(tax.amount), highlight: true },
          ] : [
            { label: 'Dasar Pengenaan (Gaji Bersih Sebelum Pajak)', val: formatIDR(taxBaseVal) },
            { label: 'Tarif', val: '5%' },
            { label: 'Nominal Pajak', val: formatIDR(tax.amount), highlight: true },
          ],
          isTaxSection: true,
        };
      });

  let sections: any[] = [];

  if (data.isLoyalis) {
    const fixedAllowanceGuidance = loyalisFixedAllowanceGuidance(earnings);
    sections = [
      {
        title: '1. Gaji Pokok',
        bullets: [
          'Ditentukan oleh Masa Kerja dan ketentuan internal lembaga yang berlaku.',
          'Masa Kerja untuk Gaji Pokok dihitung berdasarkan Tanggal Diakui.',
        ],
        params: [
          { label: 'Masa Kerja', val: data.yearsOfService !== undefined ? `${data.yearsOfService} Tahun` : '-' },
          { label: 'Tanggal Diakui', val: data.baseDate ? new Date(data.baseDate).toLocaleDateString('id-ID', { year: 'numeric', month: 'long', day: 'numeric' }) : '-' },
          { label: 'Gaji Pokok', val: formatIDR(gapokVal), highlight: true }
        ]
      },
      {
        title: '2. Tunjangan Keluarga',
        bullets: [
          'Dihitung dari persentase anggota keluarga terdaftar:',
          'Suami/Istri: 5% (maks 1) | Anak SD: 5% | Anak SLTP: 7.5% | Anak SLTA: 10% | Anak S1/S2: 12.5%.'
        ],
        params: [
          ...(famMetrics ? [
            { label: 'Tanggungan Suami/Istri', val: `${famMetrics.spouse_count} orang (${famMetrics.spouse_count * 5}%)` },
            { label: 'Tanggungan Anak (SD/SLTP/SLTA/S1/S2)', val: `${famMetrics.children_sd}/${famMetrics.children_sltp}/${famMetrics.children_slta}/${famMetrics.children_s1}/${famMetrics.children_s2} orang${famMetrics.children_pt > famMetrics.children_s1 + famMetrics.children_s2 ? ` (+${famMetrics.children_pt - famMetrics.children_s1 - famMetrics.children_s2} PT lama)` : ''}` },
          ] : []),
          { label: 'Persentase Total', val: `${(family.percentage * 100).toFixed(1)}%` },
          { label: 'Tunjangan Keluarga', val: formatIDR(tunjKeluargaVal), highlight: true }
        ]
      },
      {
        title: '3. Tunjangan Fungsional',
        bullets: [
          'Ditentukan oleh tingkat pendidikan terakhir pegawai.',
          'Disesuaikan dengan jenjang jabatan fungsional akademik yang diakui.',
          'Menggunakan Nilai Dasar jika jenjang fungsional belum ditetapkan.'
        ],
        params: [
          { label: 'Pendidikan Terakhir', val: data.educationLevel || '-' },
          { label: 'Jenjang Fungsional', val: data.functionalTier || '-' },
          { label: 'Tunjangan Fungsional', val: formatIDR(tunjFungsionalVal), highlight: true }
        ]
      },
      {
        title: '4. Kepangkatan',
        bullets: [
          'Berdasarkan total akumulasi angka kredit kepangkatan (KUM).',
          'Nominal dicocokkan dengan Matriks Kepangkatan Yayasan.'
        ],
        params: [
          { label: 'Akumulasi Kredit (KUM)', val: data.cummulativeCredit !== undefined ? String(data.cummulativeCredit) : '-' },
          { label: 'Jenjang Kepangkatan', val: data.designation || '-' },
          { label: 'T. Kepangkatan', val: formatIDR(tunjKepangkatanVal), highlight: true }
        ]
      },
      {
        title: '5. Presensi & Bonus Presensi',
        bullets: presence.imported
          ? [
            'Presensi = (Target Menit - Kekurangan Menit) x Rp 27,5; Target Menit = Hari Kerja Aktif x Jam Kerja/hari x 60.',
            'Bonus Presensi = Rp 250.000 dikurangi potongan stratum kekurangan menit (Strata 5 = Rp 0).'
          ]
          : [
            'Data presensi bulan ini belum diimpor.',
            'Presensi dan Bonus Presensi dibayarkan setelah data presensi diimpor.'
          ],
        params: presence.imported
          ? [
            { label: 'Hari Kerja Aktif', val: `${presence.workingDays} hari` },
            { label: 'Total Waktu Kerja', val: `${presence.targetMinutes.toLocaleString('id-ID')} menit` },
            { label: 'Waktu Dikerjakan', val: `${presence.actualMinutes.toLocaleString('id-ID')} menit` },
            {
              label: 'Bersih Presensi',
              val: `${rp(presence.netPresensi)}\n= (${presence.targetMinutes.toLocaleString('id-ID')} x Rp27,5) - (${presence.absenceMinutes.toLocaleString('id-ID')} x Rp27,5)\n= ${rp(presence.grossPresensi)} - ${rp(presence.presensiShortfall)}\n= ${rp(presence.netPresensi)}`,
              highlight: true
            },
            {
              label: 'Bersih Bonus Presensi',
              val: `${rp(presence.netBonus)}\nStratum ${presence.stratum} (${presence.stratumRule})\n= ${rp(presence.fullBonus)} - ${rp(presence.bonusDeduction)}`,
              highlight: true
            }
          ]
          : [
            { label: 'Presensi', val: rp(0) },
            { label: 'Bonus Presensi', val: rp(0) }
          ]
      },
      {
        title: '6. Tunjangan Struktural',
        bullets: [
          'Dibayarkan penuh (100%) untuk jabatan dengan tunjangan tertinggi.',
          'Masing-masing jabatan struktural tambahan dibayar sebesar 50%.'
        ],
        params: [
          { label: 'Jabatan Terdaftar', val: data.jobCategory || '-' },
          { label: 'Total T. Struktural', val: formatIDR(totalStrukturalVal), highlight: true }
        ]
      },
      {
        title: `7. ${fixedAllowanceGuidance.title}`,
        bullets: fixedAllowanceGuidance.bullets,
        params: [
          { label: 'Tunjangan Hari Tua', val: formatIDR(tunjHariTuaVal) },
          ...fixedAllowanceGuidance.rows.map(row => ({ label: row.label, val: formatIDR(row.amount) })),
        ]
      },
      {
        title: data.bpjsContributions ? '8. Tunjangan Jaminan Sosial dan Beras' : '8. Tunjangan BPJS & Beras',
        bullets: data.bpjsContributions ? [
          'Tunjangan jaminan sosial dan kesehatan tercatat pada sisi Penerimaan.',
          contributionNote,
          'Tunjangan Beras adalah tunjangan pangan tetap.',
        ] : [
          'T. BPJS (TK & KES): Subsidi iuran 100% yang ditanggung oleh lembaga.',
          'Lembaga membayarkan seluruh iuran BPJS pegawai secara penuh di sisi Penerimaan.',
          'Tunjangan Beras = tunjangan pangan pokok yang bersifat tetap.'
        ],
        params: [
          { label: displayLabel('T. BPJS TK'), val: formatIDR(bpjsTkVal) },
          { label: displayLabel('T. BPJS KES'), val: formatIDR(bpjsKesVal) },
          { label: 'Tunjangan Beras', val: formatIDR(berasVal) }
        ]
      },
      {
        title: '9. Vakasi Tambahan',
        bullets: [
          'Akumulasi honorarium dari kepanitiaan/kegiatan resmi disetujui periode ini.'
        ],
        customDraw: (sectionY: number) => {
          let currentY = sectionY;
          if (vakasiEvents.length > 0) {
            doc.setFont('helvetica', 'bold');
            doc.setFontSize(7.5);
            doc.setTextColor(120);
            doc.text('Daftar Kegiatan Resmi:', startX + 5, currentY);
            currentY += 4;
            
            doc.setFont('helvetica', 'normal');
            doc.setFontSize(8);
            doc.setTextColor(50);
            vakasiEvents.forEach((evt) => {
              ensureSpace(5);
              doc.text(`• ${String(evt.eventName)}`, startX + 8, currentY);
              doc.setFont('helvetica', 'bold');
              doc.text(formatIDR(evt.payGiven), startX + 175, currentY, { align: 'right' });
              doc.setFont('helvetica', 'normal');
              currentY += 4.5;
            });
          } else {
            doc.setFont('helvetica', 'italic');
            doc.setFontSize(8);
            doc.setTextColor(140);
            doc.text('Tidak ada kegiatan resmi terdaftar pada periode ini.', startX + 5, currentY);
            currentY += 5;
          }
          
          ensureSpace(8);
          doc.setFillColor(235, 240, 250);
          doc.rect(startX + 3, currentY, tableWidth - 6, 7, 'F');
          doc.setFont('helvetica', 'bold');
          doc.setFontSize(8.5);
          doc.setTextColor(63, 81, 181);
          doc.text('Total Vakasi Tambahan', startX + 6, currentY + 4.8);
          doc.text(formatIDR(totalVakasiVal), startX + 174, currentY + 4.8, { align: 'right' });
          
          return currentY + 11;
        }
      }
    ];
    const activeDeductions = data.deductions.filter(d => d.amount > 0);
    const deductionSections = activeDeductions.map((d, idx) => ({
      ...mapDeductionToSection(d, 1 + idx),
      isFirstDeduction: idx === 0,
      isDeductionSection: true,
    }));
    const taxSections = buildTaxSections(1);
    sections = [...sections, ...deductionSections, ...taxSections];
  } else {
    // Pekarya Documentation
    const harianVal = getEarningAmount(['PRESENSI HARIAN', 'VAKASI HARIAN', 'HARIAN']);
    const jumatVal = getEarningAmount(['JUMAT & LIBUR', 'BONUS JUM\'AT', 'JUMAT']);
    const lemburSendiriVal = getEarningAmount(['LEMBUR SENDIRI']);
    const lemburCoverVal = getEarningAmount(['LEMBUR COVER']);
    const lemburVal = getEarningAmount(['LEMBUR']);
    const piketVal = getEarningAmount(['PIKET']);
    const praktekVal = getEarningAmount(['PRAKTEK']);
    const tunjanganJabatanVal = getEarningAmount(['TUNJANGAN JABATAN']);
    const bonusPekaryaVal = isSatpam
      ? 0
      : getEarningAmount(['BONUS PRESENSI', 'BONUS PRESENSI BULANAN', 'BONUS PRESENSI TRIWULANAN', 'BONUS MUTLAK']);
    const spjVal = getEarningAmount(['SPJ']);
    const bpjsPekaryaVal = earnings.filter((e) => socialEarningGroup(e.label)).reduce((sum, e) => sum + e.amount, 0)
      || getEarningAmount(['BPJS', 'T. BPJS (SUBSIDI)']);
    const berasVal = getEarningAmount(['BERAS']);
    const pinjamanKopVal = getDeductionAmount(['PINJAMAN KOP']);

    const pekaryaEarningsSections = [
      {
        title: '1. Gaji Pokok Pekarya',
        bullets: [
          'Ditetapkan berdasarkan gaji pokok dasar pegawai Pekarya pada master data.',
          'Nominal tidak tergantung pada jumlah jam kerja mingguan.'
        ],
        params: [
          { label: 'Kategori Pegawai', val: data.jobCategory || 'PEKARYA' },
          { label: 'Gaji Pokok', val: formatIDR(gapokVal), highlight: true }
        ]
      },
      {
        title: isSatpam
          ? '2. Insentif Shift & Vakasi Harian'
          : '2. Presensi Harian & Insentif Tugas',
        bullets: [
          isSatpam
            ? 'Insentif kehadiran dinas shift dan penugasan khusus harian pegawai Pekarya.'
            : 'Upah presensi dihitung dari durasi scan pada unggahan presensi aktif; penugasan lain tetap ditampilkan terpisah.'
        ],
        params: [
          { label: isSatpam ? 'Vakasi Harian' : 'Presensi Harian', val: formatIDR(harianVal) },
          { label: 'Jumat & Libur', val: formatIDR(jumatVal) },
          ...(lemburSendiriVal > 0 ? [{ label: 'Lembur Sendiri', val: formatIDR(lemburSendiriVal) }] : []),
          ...(lemburCoverVal > 0 ? [{ label: 'Lembur Cover', val: formatIDR(lemburCoverVal) }] : []),
          ...(lemburVal > 0 ? [{ label: 'Lembur', val: formatIDR(lemburVal) }] : []),
          ...(piketVal > 0 ? [{ label: 'Piket', val: formatIDR(piketVal) }] : []),
          ...(praktekVal > 0 ? [{ label: 'Praktek', val: formatIDR(praktekVal) }] : []),
          { label: isSatpam ? 'Total Insentif Shift' : 'Total Presensi & Tugas', val: formatIDR(harianVal + jumatVal + lemburSendiriVal + lemburCoverVal + lemburVal + piketVal + praktekVal), highlight: true }
        ]
      },
      isSatpam
        ? {
          title: '3. Tunjangan Jabatan',
          bullets: [
            'Rp 50.000 untuk seluruh Satpam sudah digabung langsung ke Tunjangan Jabatan.',
            'Ketua Shift / Ketua Satpam menerima tambahan tunjangan peran Rp 100.000.'
          ],
          params: [
            { label: 'Tunjangan Jabatan', val: formatIDR(tunjanganJabatanVal), highlight: true }
          ]
        }
        : {
          title: '3. Bonus Presensi & Ketertiban',
          bullets: [
            'Diberikan kepada pegawai Pekarya yang memenuhi kualifikasi kedisiplinan dan ketepatan presensi.'
          ],
          params: [
            { label: 'Bonus Presensi', val: formatIDR(bonusPekaryaVal), highlight: true }
          ]
        },
      {
        title: '4. SPJ (Surat Perintah Jalan & Pelaporan Kegiatan)',
        bullets: [
          'Akumulasi honor kegiatan harian, perjalanan dinas, serta event resmi disetujui.'
        ],
        params: [
          { label: 'Total SPJ Disetujui', val: formatIDR(spjVal), highlight: true }
        ]
      },
      {
        title: data.bpjsContributions ? '5. Tunjangan Jaminan Sosial dan Beras' : '5. BPJS (Tunjangan) & Tunjangan Beras',
        bullets: data.bpjsContributions ? [
          'Tunjangan jaminan sosial tercatat pada sisi Penerimaan.',
          contributionNote,
          'Tunjangan Beras adalah tunjangan pangan.',
        ] : [
          'BPJS (Tunjangan): Subsidi iuran dari lembaga (Lembaga menanggung 100% iuran BPJS).',
          'Potongan BPJS: Dicatat seimbang pada sisi Potongan (Net Zero Effect).',
          'Tunjangan Beras: Tunjangan natura bulanan.'
        ],
        params: [
          { label: data.bpjsContributions ? 'Tunjangan Jaminan Sosial' : 'T. BPJS (Subsidi)', val: formatIDR(bpjsPekaryaVal) },
          { label: 'Tunjangan Beras', val: formatIDR(berasVal) },
          { label: 'Total Tunjangan Tambahan', val: formatIDR(bpjsPekaryaVal + berasVal), highlight: true }
        ]
      }
    ];

    const activeDeductions = data.deductions.filter(d => d.amount > 0);
    const deductionSections = activeDeductions.map((d, idx) => ({
      ...mapDeductionToSection(d, 1 + idx),
      isFirstDeduction: idx === 0,
      isDeductionSection: true,
    }));
    const taxSections = buildTaxSections(1);

    sections = [...pekaryaEarningsSections, ...deductionSections, ...taxSections];
  }

  const DEDUCTION_PAGE_TITLE = 'LAMPIRAN: PANDUAN & RINCIAN POTONGAN GAJI';
  const TAX_PAGE_TITLE = 'LAMPIRAN: PANDUAN & RINCIAN PAJAK PENGHASILAN';
  const EARNINGS_PAGE_TITLE = 'LAMPIRAN: PANDUAN & PERHITUNGAN PENERIMAAN GAJI';

  const pageTitleFor = (sec: any) =>
    sec.isTaxSection
      ? TAX_PAGE_TITLE
      : sec.isDeductionSection
        ? DEDUCTION_PAGE_TITLE
        : EARNINGS_PAGE_TITLE;

  // Draw sections
  sections.forEach((sec, secIdx) => {
    // Tax opens its own page rather than continuing under the Potongan
    // heading — it is a separate category, and the appendix must say so.
    const startsTaxPage =
      sec.isTaxSection && !sections[secIdx - 1]?.isTaxSection;
    if (sec.isFirstDeduction || startsTaxPage) {
      doc.addPage();
      y = 15;
      drawPageHeader(pageTitleFor(sec));
    }

    const currentHeaderTitle = pageTitleFor(sec);

    // Estimate height needed
    let estimateH = 6;
    if (sec.bullets) {
      estimateH += sec.bullets.length * 4.5;
    }
    if (sec.params) {
      estimateH += sec.params.length * 4.5 + 6;
    } else {
      estimateH += (vakasiEvents.length || 1) * 4.5 + 18;
    }

    ensureSpace(estimateH, currentHeaderTitle);

    // Draw Title
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.setTextColor(40);
    doc.text(sec.title.toUpperCase(), startX, y);
    y += 4.5;

    // Draw Bullets
    if (sec.bullets && sec.bullets.length > 0) {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8);
      doc.setTextColor(80);
      sec.bullets.forEach((b: string) => {
        const lines = doc.splitTextToSize(b, tableWidth - 8);
        lines.forEach((ln: string) => {
          doc.text(`• ${ln}`, startX + 4, y);
          y += 4.2;
        });
      });
      y += 1.5;
    }

    // Draw parameters/data box
    if (sec.params) {
      let boxHeight = 3;
      sec.params.forEach((p: any) => {
        const valLines = String(p.val).split('\n');
        boxHeight += 4.5 + (valLines.length - 1) * 3.8;
      });
      
      doc.setFillColor(248, 249, 252);
      doc.setDrawColor(230, 235, 245);
      doc.setLineWidth(0.2);
      doc.rect(startX + 3, y, tableWidth - 6, boxHeight, 'FD');
      
      let paramY = y + 4.2;
      sec.params.forEach((p: any) => {
        if (p.highlight) {
          doc.setFont('helvetica', 'bold');
          doc.setTextColor(63, 81, 181);
        } else {
          doc.setFont('helvetica', 'normal');
          doc.setTextColor(100);
        }
        doc.setFontSize(8);
        doc.text(String(p.label), startX + 7, paramY);
        doc.text(':', startX + 65, paramY);
        
        if (p.highlight) {
          doc.setFont('helvetica', 'bold');
          doc.setTextColor(46, 125, 50); // Emerald-700 green
        } else {
          doc.setFont('helvetica', 'bold');
          doc.setTextColor(60);
        }
        
        const valLines = String(p.val).split('\n');
        valLines.forEach((line, lineIdx) => {
          if (lineIdx > 0) {
            doc.setFont('helvetica', 'normal');
            doc.setTextColor(120);
            doc.setFontSize(7.5);
          }
          doc.text(line, startX + 68, paramY);
          if (lineIdx < valLines.length - 1) {
            paramY += 3.8;
          }
        });
        
        paramY += 4.5;
      });
      
      y += boxHeight + 6;
    } else if (sec.customDraw) {
      y = sec.customDraw(y);
    }
  });
}

export function generatePaySlipPdf(data: PaySlipData, saveToFile = true): jsPDF {
  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
  });

  drawPaySlip(doc, data);

  doc.addPage();
  drawDocumentationPage(doc, data);

  if (saveToFile) {
    const filename = `Slip_Gaji_${data.employeeName.replace(/\s+/g, '_')}.pdf`;
    doc.save(filename);
  }
  return doc;
}

export function generateMultiPaySlipPdf(slips: PaySlipData[], filename = 'Multi_Slip_Gaji.pdf', saveToFile = true): jsPDF {
  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
  });

  slips.forEach((data, index) => {
    if (index > 0) {
      doc.addPage();
    }
    drawPaySlip(doc, data);
    doc.addPage();
    drawDocumentationPage(doc, data);
  });

  if (saveToFile) {
    doc.save(filename);
  }
  return doc;
}
