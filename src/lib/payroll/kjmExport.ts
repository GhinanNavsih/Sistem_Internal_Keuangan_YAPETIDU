import * as XLSX from 'xlsx';
import {
  filterKjmCourses,
  groupKjmCourses,
  type KjmCourse,
  type KjmEdits,
  type KjmEmployee,
  type KjmReview,
} from './kjm';

export const KJM_EXPORT_SHEET_NAMES = [
  '1. Bedakan Mata Kuliah',
  '2. Periksa Dosen & Rincian',
  '3. Perhitungan & Setujui',
] as const;

export interface KjmExportDraft {
  fileName: string;
  period: string;
  semester: string;
  status: string;
  courses: KjmCourse[];
  rateVersion: string;
}

export interface KjmExportParams {
  draft: KjmExportDraft;
  edits: KjmEdits;
  review: KjmReview;
  employees: KjmEmployee[];
  rateVersion: string;
}

type CellValue = string | number;

function computeColumnWidths(rows: CellValue[][], headerRowIndex: number, minWidths: number[] = []): XLSX.ColInfo[] {
  const header = rows[headerRowIndex] || [];
  const dataSlice = rows.slice(headerRowIndex);
  return header.map((colHeader, colIdx) => {
    let maxLen = String(colHeader ?? '').length;
    for (const row of dataSlice) {
      const value = row[colIdx];
      if (value === undefined || value === null) continue;
      const len = String(value).length;
      if (len > maxLen) maxLen = len;
    }
    const minW = minWidths[colIdx] ?? 10;
    return { wch: Math.min(Math.max(maxLen + 3, minW), 45) };
  });
}

function formatNumericColumns(
  ws: XLSX.WorkSheet,
  colIndices: number[],
  startRow: number,
  endRow: number,
  numFmt = '#,##0',
): void {
  for (let r = startRow; r <= endRow; r++) {
    for (const c of colIndices) {
      const ref = XLSX.utils.encode_cell({ r, c });
      const cell = ws[ref];
      if (cell && cell.t === 'n') {
        cell.z = numFmt;
      }
    }
  }
}

function buildExportFilename(draft: KjmExportDraft): string {
  const baseName = draft.fileName
    .replace(/\.xlsx$/i, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '') || 'KJM';
  const semesterSlug = draft.semester.replace('/', '-');
  return `KJM_${draft.period}_Sem_${semesterSlug}_${baseName}.xlsx`;
}

function buildClassificationSheet(
  draft: KjmExportDraft,
  visibleCourses: KjmCourse[],
  edits: KjmEdits,
): XLSX.WorkSheet {
  const groups = groupKjmCourses(visibleCourses);
  const statusLabel = draft.status === 'approved' ? 'Disetujui' : 'Draft belum dibayar';
  const reviewedLabel = edits.consortiumReviewed ? 'Sudah dikonfirmasi' : 'Belum dikonfirmasi';

  const headerRow: CellValue[] = [
    'No',
    'Program Studi',
    'Kode MK',
    'Nama Mata Kuliah',
    'Kelas',
    'SKS',
    'Baris Sumber',
    'Jenis',
    'Konsorsium?',
    'Kecualikan?',
  ];

  const dataRows: CellValue[][] = groups.map((group, idx) => {
    const consortiumCount = group.courseIds.filter(id => edits.courses[id]?.consortium === true).length;
    const excludedCount = group.courseIds.filter(id => !!edits.courses[id]?.exclude).length;

    const konsorsiumLabel =
      group.courseIds.length > 0 && consortiumCount === group.courseIds.length
        ? 'Ya'
        : consortiumCount > 0
          ? 'Sebagian'
          : 'Tidak';
    const jenisLabel =
      konsorsiumLabel === 'Ya'
        ? 'Konsorsium'
        : konsorsiumLabel === 'Sebagian'
          ? 'Sebagian Konsorsium'
          : 'Reguler';
    const kecualikanLabel =
      group.courseIds.length > 0 && excludedCount === group.courseIds.length
        ? 'Ya'
        : excludedCount > 0
          ? 'Sebagian'
          : 'Tidak';

    const sksCell: CellValue = group.sks.length === 1 ? group.sks[0] : group.sks.join(', ');

    return [
      idx + 1,
      group.program || '—',
      group.code,
      group.name,
      group.classes.join(', ') || '—',
      sksCell,
      group.courseIds.length,
      jenisLabel,
      konsorsiumLabel,
      kecualikanLabel,
    ];
  });

  const sheetData: CellValue[][] = [
    ['1. BEDAKAN MATA KULIAH'],
    [`Berkas: ${draft.fileName} | Periode: ${draft.period} | Semester: ${draft.semester} | Status: ${statusLabel}`],
    [`Konfirmasi pemeriksaan Reguler/Konsorsium: ${reviewedLabel}`],
    [],
    headerRow,
    ...dataRows,
  ];

  const ws = XLSX.utils.aoa_to_sheet(sheetData);
  ws['!cols'] = computeColumnWidths(sheetData, 4, [6, 24, 14, 36, 16, 8, 13, 14, 13, 13]);
  return ws;
}

function buildLecturersSheet(
  draft: KjmExportDraft,
  visibleCourses: KjmCourse[],
  excludedCourseCount: number,
  edits: KjmEdits,
  review: KjmReview,
  employeeById: Map<string, KjmEmployee>,
): XLSX.WorkSheet {
  const lecturers = [...new Set(visibleCourses.map(c => c.lecturer))];

  const headerRow: CellValue[] = [
    'No',
    'Identitas Sumber (Dosen)',
    'NIPY Sumber',
    'Status Pemetaan',
    'NIPY Pegawai',
    'Nama Pegawai',
    'Tipe Pegawai',
    'isDosen',
    'Pendidikan',
    'Jabatan',
    'Rate Reguler Dipilih',
    'Alasan',
    'Kecualikan Dosen?',
    'Sumber',
    'Program Studi',
    'Kode MK',
    'Nama Mata Kuliah',
    'Kelas',
    'SKS',
    'Hadir Asli',
    'Hadir Dikoreksi',
    'SKS × Diakui',
    'Jenis',
    'Kecualikan MK?',
  ];

  const dataRows: CellValue[][] = [];
  let rowNo = 0;
  let totalWeightedHours = 0;

  for (const lecturer of lecturers) {
    const assignment = edits.lecturers[lecturer] || {};
    const ignored = review.ignored.find(s => s.startsWith(`${lecturer}:`));
    const employeeId = review.assignments[lecturer] || '';
    const employee = employeeId ? employeeById.get(employeeId) : undefined;
    const inactive = ignored?.endsWith(': Non-Aktif') ?? false;
    const mappingStatus = ignored
      ? `Diabaikan: ${ignored.split(': ').slice(1).join(': ')}`
      : employee
        ? 'Terpetakan'
        : 'Perlu pemetaan';
    const selectedRate = assignment.rateKey || (employee ? `Otomatis: ${employee.education || 'belum dipetakan'}` : '');
    const lecturerCourses = visibleCourses.filter(c => c.lecturer === lecturer);

    for (const course of lecturerCourses) {
      rowNo += 1;
      const courseEdit = edits.courses[course.id] || {};
      const correctedAttendance = courseEdit.attendance ?? Math.min(course.attendance, 14);
      const isRowExcluded = !!courseEdit.exclude || !!assignment.exclude || inactive;
      const weightedHours = isRowExcluded ? 0 : course.sks * Math.min(correctedAttendance, 14);
      const courseType = courseEdit.consortium === true ? 'Konsorsium' : 'Reguler';
      totalWeightedHours += weightedHours;

      dataRows.push([
        rowNo,
        lecturer,
        course.nipy,
        mappingStatus,
        employee?.nipy || '',
        employee?.name || '',
        employee?.type || '',
        employee ? String(employee.isDosen) : '',
        employee?.education || '',
        employee ? employee.role || 'kosong' : '',
        selectedRate,
        assignment.reason || '',
        assignment.exclude ? 'Ya' : 'Tidak',
        `${course.sheet}:${course.row}`,
        course.program,
        course.code,
        course.name,
        course.kelas,
        course.sks,
        course.attendance,
        correctedAttendance,
        weightedHours,
        courseType,
        courseEdit.exclude ? 'Ya' : 'Tidak',
      ]);
    }
  }

  const totalRow: CellValue[] = new Array(headerRow.length).fill('');
  totalRow[1] = 'TOTAL SKS × DIAKUI';
  totalRow[21] = totalWeightedHours;

  const extraNote = excludedCourseCount > 0
    ? ` · ${excludedCourseCount} baris dikecualikan otomatis dari Tetap Asli`
    : '';
  const issuesNote = review.issues.length > 0 ? ` · ${review.issues.length} masalah` : '';

  const sheetData: CellValue[][] = [
    ['2. PERIKSA DOSEN DAN RINCIAN MATA KULIAH'],
    [`Berkas: ${draft.fileName} | Periode: ${draft.period} | Semester: ${draft.semester}`],
    [`${visibleCourses.length} baris · ${lecturers.length} identitas sumber${extraNote}${issuesNote}`],
    [],
    headerRow,
    ...dataRows,
    totalRow,
  ];

  if (review.issues.length > 0) {
    sheetData.push([]);
    sheetData.push([`DAFTAR MASALAH (${review.issues.length})`]);
    review.issues.forEach((issue, idx) => {
      sheetData.push([idx + 1, issue]);
    });
  }

  const ws = XLSX.utils.aoa_to_sheet(sheetData);
  const tableEndRow = 4 + dataRows.length + 1;
  ws['!cols'] = computeColumnWidths(sheetData.slice(0, tableEndRow + 1), 4, [
    6, 28, 14, 22, 14, 28, 12, 10, 14, 18, 22, 24, 16, 16, 22, 14, 34, 10, 8, 11, 15, 13, 12, 14,
  ]);
  return ws;
}

function buildCalculationSheet(
  draft: KjmExportDraft,
  review: KjmReview,
  rateVersion: string,
): XLSX.WorkSheet {
  const statusLabel = draft.status === 'approved' ? 'Disetujui' : 'Draft belum dibayar';
  const headerRow: CellValue[] = [
    'No',
    'NIPY',
    'Nama Pegawai',
    'Tipe',
    'Pendidikan',
    'Jabatan',
    'Jam Reguler',
    'Jam Konsorsium',
    'Total Jam Dihitung',
    'Wajib Dasar',
    'Pengurangan',
    'Wajib Efektif',
    'Batas',
    'Kelebihan Total',
    'Lebih Reguler',
    'Lebih Konsorsium',
    'Kode Rate',
    'Rate Reguler (Rp)',
    'Rp Reguler',
    'Rp Konsorsium',
    'Total KJM (Rp)',
  ];

  let sumRegular = 0;
  let sumConsortium = 0;
  let sumTotalTeaching = 0;
  let sumBase = 0;
  let sumReduction = 0;
  let sumObligation = 0;
  let sumExcess = 0;
  let sumRegularExcess = 0;
  let sumConsortiumExcess = 0;
  let sumRegularPay = 0;
  let sumConsortiumPay = 0;

  const dataRows: CellValue[][] = review.results.map((r, idx) => {
    const totalTeaching = r.regular + r.consortium;
    sumRegular += r.regular;
    sumConsortium += r.consortium;
    sumTotalTeaching += totalTeaching;
    sumBase += r.base;
    sumReduction += r.reduction;
    sumObligation += r.obligation;
    sumExcess += r.excess;
    sumRegularExcess += r.regularExcess;
    sumConsortiumExcess += r.consortiumExcess;
    sumRegularPay += r.regularPay;
    sumConsortiumPay += r.consortiumPay;

    return [
      idx + 1,
      r.employee.nipy,
      r.employee.name,
      r.employee.type,
      r.employee.education,
      r.employee.role || '',
      r.regular,
      r.consortium,
      totalTeaching,
      r.base,
      r.reduction,
      r.obligation,
      r.cap,
      r.excess,
      r.regularExcess,
      r.consortiumExcess,
      r.rateKey,
      r.rate,
      r.regularPay,
      r.consortiumPay,
      r.total,
    ];
  });

  const totalRow: CellValue[] = [
    '',
    '',
    'TOTAL',
    '',
    '',
    '',
    sumRegular,
    sumConsortium,
    sumTotalTeaching,
    sumBase,
    sumReduction,
    sumObligation,
    '',
    sumExcess,
    sumRegularExcess,
    sumConsortiumExcess,
    '',
    '',
    sumRegularPay,
    sumConsortiumPay,
    review.total,
  ];

  const sheetData: CellValue[][] = [
    ['3. PERIKSA PERHITUNGAN DAN SETUJUI'],
    [`Berkas: ${draft.fileName} | Periode: ${draft.period} | Semester: ${draft.semester} | Status: ${statusLabel}`],
    [`Matrix: ${rateVersion} | Tanggal Penilaian: ${review.assessmentDate} | Pegawai: ${review.results.length} | Total KJM: ${review.total}`],
    [],
    headerRow,
    ...dataRows,
    totalRow,
  ];

  if (review.ignored.length > 0) {
    sheetData.push([]);
    sheetData.push([`IDENTITAS DIABAIKAN (${review.ignored.length})`]);
    review.ignored.forEach((item, idx) => {
      sheetData.push([idx + 1, item]);
    });
  }

  const ws = XLSX.utils.aoa_to_sheet(sheetData);
  const totalRowIndex = 5 + dataRows.length;
  formatNumericColumns(ws, [17, 18, 19, 20], 5, totalRowIndex);
  ws['!cols'] = computeColumnWidths(sheetData.slice(0, totalRowIndex + 1), 4, [
    6, 14, 30, 12, 16, 20, 12, 14, 16, 12, 12, 13, 8, 14, 13, 16, 14, 18, 16, 16, 18,
  ]);
  return ws;
}

/**
 * Build a 3-sheet KJM workbook matching the 3 review sections on the KJM page.
 */
export function buildKjmWorkbook({
  draft,
  edits,
  review,
  employees,
  rateVersion,
}: KjmExportParams): { workbook: XLSX.WorkBook; filename: string } {
  const visibleCourses = filterKjmCourses(draft.courses);
  const excludedCourseCount = draft.courses.length - visibleCourses.length;
  const employeeById = new Map(employees.map(employee => [employee.id, employee]));

  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    workbook,
    buildClassificationSheet(draft, visibleCourses, edits),
    KJM_EXPORT_SHEET_NAMES[0],
  );
  XLSX.utils.book_append_sheet(
    workbook,
    buildLecturersSheet(draft, visibleCourses, excludedCourseCount, edits, review, employeeById),
    KJM_EXPORT_SHEET_NAMES[1],
  );
  XLSX.utils.book_append_sheet(
    workbook,
    buildCalculationSheet(draft, review, rateVersion),
    KJM_EXPORT_SHEET_NAMES[2],
  );

  return { workbook, filename: buildExportFilename(draft) };
}

/**
 * Trigger a browser download of the 3-sheet KJM workbook.
 */
export function exportKjmDraftXlsx(params: KjmExportParams): string {
  const { workbook, filename } = buildKjmWorkbook(params);
  XLSX.writeFile(workbook, filename);
  return filename;
}
