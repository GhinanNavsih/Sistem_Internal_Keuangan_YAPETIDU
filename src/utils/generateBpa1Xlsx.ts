import * as XLSX from 'xlsx';
import { BPA1_PENDING_LABELS, type Bpa1Report, type Bpa1Row } from '@/lib/payroll/bpa1';
import { BPA1_DATE_COLUMN, BPA1_FIELDS, bpa1ConverterSheet, type Bpa1Withholder } from '@/lib/payroll/bpa1Export';

export interface Bpa1WorkbookOptions {
  report: Bpa1Report;
  withholder: Bpa1Withholder;
}

const rupiah = (value: number) => `Rp${Math.round(value).toLocaleString('id-ID')}`;

function taxMonths(row: Bpa1Row): string {
  return row.monthStart === row.monthEnd ? `${row.monthStart}` : `${row.monthStart}–${row.monthEnd}`;
}

function dataSheet({ report, withholder }: Bpa1WorkbookOptions): XLSX.WorkSheet {
  const sheet = XLSX.utils.aoa_to_sheet(bpa1ConverterSheet(withholder, report.rows));
  // Tanggal Pemotongan is an Excel date: the converter writes it as YYYY-MM-DD.
  const dateColumn = XLSX.utils.encode_col(BPA1_DATE_COLUMN);
  report.rows.forEach((_row, index) => {
    const cell = sheet[`${dateColumn}${index + 4}`];
    if (cell) cell.z = 'yyyy-mm-dd';
  });
  sheet['!cols'] = [
    { wch: 14 },
    ...BPA1_FIELDS.map((field) => ({ wch: Math.max(12, Math.min(34, field.header.length + 2)) })),
  ];
  return sheet;
}

const CHECK_HEADERS = [
  'Nama', 'NIK/NPWP', 'Status PTKP', 'Masa Pajak', 'Bruto Setahun', 'Biaya Jabatan', 'Iuran Pensiun/JHT', 'Zakat',
  'PKP', 'PPh 21 Setahun', 'Dipotong Sebelum Masa Terakhir', 'Kurang / (Lebih) Potong', 'Dipotong di Slip Final', 'Catatan',
];

function checkSheet({ report }: Bpa1WorkbookOptions): XLSX.WorkSheet {
  const rows: (string | number)[][] = [
    [`Pemeriksaan BPA1 Tahun Pajak ${report.year}`],
    ['Perhitungan SAKU untuk dibandingkan dengan hasil hitung Coretax setelah file diimpor. Coretax menghitung sendiri dari komponen penghasilan di sheet DATA.'],
    [],
    CHECK_HEADERS,
    ...report.rows.map((row) => [
      row.name,
      row.tin,
      row.ptkpStatus,
      taxMonths(row),
      row.grossTotal,
      row.occupationalExpense,
      row.pensionContribution,
      row.zakat,
      row.taxableIncome,
      row.annualTax,
      row.withheldBefore,
      row.finalBalance,
      row.slipFinalTax,
      row.warnings.map((warning) => warning.message).join(' '),
    ]),
  ];
  if (report.rows.length) {
    const { totals } = report;
    const sum = (pick: (row: Bpa1Row) => number) => report.rows.reduce((total, row) => total + pick(row), 0);
    rows.push([
      `JUMLAH (${totals.employees} pegawai)`, '', '', '',
      totals.grossTotal,
      sum((row) => row.occupationalExpense),
      sum((row) => row.pensionContribution),
      sum((row) => row.zakat),
      sum((row) => row.taxableIncome),
      totals.annualTax,
      totals.withheldBefore,
      totals.finalBalance,
      sum((row) => row.slipFinalTax),
      '',
    ]);
  }
  const sheet = XLSX.utils.aoa_to_sheet(rows);
  sheet['!cols'] = [
    { wch: 32 }, { wch: 20 }, { wch: 12 }, { wch: 12 }, { wch: 16 }, { wch: 15 }, { wch: 17 }, { wch: 12 },
    { wch: 16 }, { wch: 16 }, { wch: 18 }, { wch: 18 }, { wch: 18 }, { wch: 70 },
  ];
  return sheet;
}

function notesSheet({ report, withholder }: Bpa1WorkbookOptions): XLSX.WorkSheet {
  const lines: string[][] = [
    [`BPA1 Tahun Pajak ${report.year}`],
    [`Pemotong: ${withholder.name} · NPWP ${withholder.tin} · NITKU ${withholder.nitku}`],
    [`${report.rows.length} pegawai siap diunggah, ${report.pending.length} belum bisa diekspor.`],
    [],
    ['Cara memakai'],
    ['1. Pastikan Bukti Pemotongan Bulanan (BPMP) semua masa pajak sebelum masa terakhir pegawai (Januari–November untuk pegawai setahun penuh) sudah terbit di Coretax. '
      + 'Coretax mengambil PPh 21 yang telah dipotong dari BPMP itu; kolom "PPh Pasal 21*" sengaja diisi 0 sesuai petunjuk converter DJP.'],
    ['2. Cocokkan lembar PEMERIKSAAN dengan hasil hitung Coretax untuk 2–3 pegawai sebelum mengunggah semuanya.'],
    ['3. Jalur XML: unggah file XML dari SAKU di Coretax (e-Bupot 21/26, bukti pemotongan A1). Nama menu dapat berubah mengikuti pembaruan Coretax.'],
    ['4. Jalur Excel: buka "BPA1 Excel to XML.xlsx" dari pajak.go.id (hanya berjalan di Excel untuk Windows). Salin NPWP Pemotong ke sel C1 dan baris pegawai dari sheet DATA mulai kolom B baris 4, lalu Developer → Export → XML.'],
    ['5. Jadwal umum: SPT Masa PPh 21 masa pajak terakhir paling lambat tanggal 20 bulan berikutnya, dan BPA1 diserahkan ke pegawai paling lambat akhir Januari. Periksa ketentuan DJP terbaru.'],
    [],
    ['Batasan'],
    ['• Hanya pegawai Loyalis dengan slip masa pajak terakhir (Desember atau bulan keluar) yang sudah dikunci.'],
    ['• Bruto setahun diambil dari input Pajak pada slip final. Rincian kolom penghasilan dibaca dari slip tiap bulan; Gaji adalah sisa bruto setelah kolom lain.'],
    ['• Pegawai yang tidak bekerja setahun penuh memakai status PartialYear; SAKU menghitung dengan PTKP setahun penuh, jadi bandingkan dengan Coretax.'],
  ];

  if (report.defaultedLabels.length) {
    lines.push([], ['Baris slip yang tidak dikenali (dicatat sebagai Honorarium)']);
    for (const entry of report.defaultedLabels) {
      lines.push([`• ${entry.label}: ${rupiah(entry.amount)} (${entry.employees} pegawai)`]);
    }
  }
  if (report.pending.length) {
    lines.push([], ['Belum bisa diekspor']);
    for (const entry of report.pending) {
      lines.push([`• ${entry.name}: ${BPA1_PENDING_LABELS[entry.reason]}. ${entry.message}`]);
    }
  }
  const sheet = XLSX.utils.aoa_to_sheet(lines);
  sheet['!cols'] = [{ wch: 150 }];
  return sheet;
}

export function buildBpa1Workbook(options: Bpa1WorkbookOptions): { workbook: XLSX.WorkBook; filename: string } {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, dataSheet(options), 'DATA');
  XLSX.utils.book_append_sheet(workbook, checkSheet(options), 'PEMERIKSAAN');
  XLSX.utils.book_append_sheet(workbook, notesSheet(options), 'CATATAN');
  return { workbook, filename: `BPA1_Tahun_Pajak_${options.report.year}.xlsx` };
}

export function generateBpa1Xlsx(options: Bpa1WorkbookOptions): void {
  const { workbook, filename } = buildBpa1Workbook(options);
  XLSX.writeFile(workbook, filename);
}
