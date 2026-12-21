import * as XLSX from 'xlsx';
import { BPMP_DATE_COLUMN, BPMP_FIELDS, BPMP_FIRST_DATA_ROW, bpmpConverterSheet, type BpmpWithholder } from '@/lib/payroll/bpmpExport';
import {
  prepareBpmpRows,
  resolveCoretaxWithholder,
  type CoretaxExportParams,
  type PreparedBpmpRow,
} from '@/lib/payroll/coretaxExport';

type Ready = PreparedBpmpRow & { row: NonNullable<PreparedBpmpRow['row']> };

const isReady = (entry: PreparedBpmpRow): entry is Ready => entry.row !== null;

/** The converter's own DATA sheet, so its rows can be pasted into DJP's "BPMP Excel to XML". */
function dataSheet(withholder: BpmpWithholder, ready: readonly Ready[]): XLSX.WorkSheet {
  const sheet = XLSX.utils.aoa_to_sheet(bpmpConverterSheet(withholder, ready.map((entry) => entry.row)));
  // Tgl Pemotongan is an Excel date: the converter writes it as YYYY-MM-DD.
  const dateColumn = XLSX.utils.encode_col(BPMP_DATE_COLUMN);
  ready.forEach((_entry, index) => {
    const cell = sheet[`${dateColumn}${BPMP_FIRST_DATA_ROW + index}`];
    if (cell) cell.z = 'yyyy-mm-dd';
  });
  sheet['!cols'] = [
    { wch: 14 },
    ...BPMP_FIELDS.map((field) => ({ wch: Math.max(12, Math.min(34, field.header.length + 2)) })),
  ];
  return sheet;
}

const CHECK_HEADERS = [
  'No', 'Nama', 'NIK/NPWP', 'Status PTKP', 'Kategori TER', 'Penghasilan Kotor', 'Tarif (%)',
  'PPh Slip SAKU', 'Bruto × Tarif', 'Status', 'Catatan',
];

/** Names and figures for every employee, since the converter's sheet carries no names. */
function checkSheet(
  params: CoretaxExportParams,
  withholder: BpmpWithholder,
  prepared: readonly PreparedBpmpRow[],
): XLSX.WorkSheet {
  const ready = prepared.filter(isReady);
  const product = (entry: PreparedBpmpRow) => Math.round(entry.source.penghasilanBruto * entry.source.tarifPersen / 100);
  const rows: (string | number)[][] = [
    [`Pemeriksaan BPMP ${params.periodLabel}`],
    [`Pemotong: ${withholder.name} · NPWP ${withholder.tin}`],
    ['Coretax menghitung PPh dari Penghasilan Kotor × Tarif; file DJP tidak memuat jumlah PPh. Tarif harus sama dengan tabel TER.'],
    [],
    CHECK_HEADERS,
    ...prepared.map((entry) => [
      entry.source.no,
      entry.source.name,
      entry.row?.tin ?? '',
      entry.source.ptkp,
      entry.source.terCategory,
      Math.round(entry.source.penghasilanBruto),
      entry.source.tarifPersen,
      Math.round(entry.source.pphDipotong),
      product(entry),
      entry.row ? 'Siap' : 'Ditahan',
      [...entry.problems, ...entry.notes].join(' '),
    ]),
  ];
  if (ready.length) {
    rows.push([
      `JUMLAH (${ready.length} pegawai diekspor)`, '', '', '', '',
      ready.reduce((total, entry) => total + entry.row.gross, 0),
      '',
      ready.reduce((total, entry) => total + Math.round(entry.source.pphDipotong), 0),
      ready.reduce((total, entry) => total + product(entry), 0),
      '', '',
    ]);
  }
  const sheet = XLSX.utils.aoa_to_sheet(rows);
  sheet['!cols'] = [
    { wch: 6 }, { wch: 34 }, { wch: 20 }, { wch: 12 }, { wch: 13 }, { wch: 18 }, { wch: 10 },
    { wch: 16 }, { wch: 16 }, { wch: 10 }, { wch: 80 },
  ];
  return sheet;
}

/** Counts by TER category for the rows that went into the DATA sheet. */
function summarySheet(params: CoretaxExportParams, prepared: readonly PreparedBpmpRow[]): XLSX.WorkSheet {
  const ready = prepared.filter(isReady);
  const inCategory = (category: string) => ready.filter((entry) => entry.source.terCategory === category).length;
  const taxable = ready.filter((entry) => entry.source.pphDipotong > 0).length;
  const totalBruto = ready.reduce((total, entry) => total + entry.row.gross, 0);
  const totalPph = ready.reduce((total, entry) => total + Math.round(entry.source.pphDipotong), 0);
  const sheet = XLSX.utils.aoa_to_sheet([
    ['RINGKASAN PELAPORAN CORETAX PPh 21 (TER BULANAN)'],
    [`Periode: ${params.periodLabel}`],
    [],
    ['Metrik', 'Jumlah Pegawai', 'Keterangan'],
    ['Kategori TER A (TK/0, TK/1, K/0)', inCategory('A'), 'PTKP 54 jt - 58.5 jt'],
    ['Kategori TER B (TK/2, TK/3, K/1, K/2)', inCategory('B'), 'PTKP 63 jt - 67.5 jt'],
    ['Kategori TER C (K/3)', inCategory('C'), 'PTKP 72 jt'],
    [],
    ['Pegawai Terkena Pajak (Tax > 0)', taxable, 'PPh 21 dipotong otomatis'],
    ['Pegawai Tarif 0% (Nihil)', ready.length - taxable, 'Bruto di bawah batas kena pajak'],
    ['Total Pegawai Diekspor', ready.length, ''],
    ['Pegawai Ditahan (tidak diekspor)', prepared.length - ready.length, 'Alasannya di lembar PEMERIKSAAN'],
    [],
    ['Total Penghasilan Bruto', `Rp ${totalBruto.toLocaleString('id-ID')}`, 'Dasar Pengenaan Pajak'],
    ['Total PPh 21 Slip SAKU', `Rp ${totalPph.toLocaleString('id-ID')}`, 'Pajak Disetor / Dilaporkan'],
  ]);
  sheet['!cols'] = [{ wch: 38 }, { wch: 25 }, { wch: 34 }];
  return sheet;
}

/**
 * The monthly Coretax workbook: DATA in the layout of DJP's "BPMP Excel to XML"
 * converter, PEMERIKSAAN with the names and the figures behind each row, and
 * REKAP_TER with the counts per TER category.
 */
export function generateCoretaxBpmpExcel(params: CoretaxExportParams): XLSX.WorkBook {
  const { withholder, problems } = resolveCoretaxWithholder(params);
  if (!withholder) throw new Error(problems.join(' '));
  const prepared = prepareBpmpRows(params);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, dataSheet(withholder, prepared.filter(isReady)), 'DATA');
  XLSX.utils.book_append_sheet(workbook, checkSheet(params, withholder, prepared), 'PEMERIKSAAN');
  XLSX.utils.book_append_sheet(workbook, summarySheet(params, prepared), 'REKAP_TER');
  return workbook;
}
