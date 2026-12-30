import type { jsPDF } from 'jspdf';
import autoTable, { type RowInput, type Styles } from 'jspdf-autotable';
import { ACCOUNT_CATEGORIES, type AccountCategoryDigit } from '@/lib/satker-finance/core';
import { LEDGER_RECEIPT_CATEGORY_DIGITS, type LedgerReceiptRef, type PrintableLedger } from '@/lib/satker-finance/ledger';
import type { ReceiptPageImage } from './satkerReceiptImages';
import { planReceiptPages } from './satkerReceiptLayout';
import { addReportHeader } from './satkerReportLayout';

export type LedgerReportInput = {
  unitName: string;
  /** "November 2026", or "Tahun Akademik 2026/2027" for the whole year. */
  period: string;
  ledgers: PrintableLedger[];
  /** Account categories (1–5) configured to attach transaction receipts under their table. */
  receiptCategoryDigits?: readonly AccountCategoryDigit[];
  /** Loads a receipt's page images. When provided, receipts on configured ledgers are pasted below their table. */
  loadReceipt?: (receipt: LedgerReceiptRef) => Promise<ReceiptPageImage[]>;
  /** Called as each unique receipt finishes loading. */
  onReceiptProgress?: (loaded: number, total: number) => void;
};

function receiptCategoriesNote(digits: readonly AccountCategoryDigit[]): string {
  const ordered = (Object.keys(ACCOUNT_CATEGORIES) as AccountCategoryDigit[]).filter((digit) => digits.includes(digit));
  if (!ordered.length) return '';
  const labels = ordered.map((digit) => `${digit} (${ACCOUNT_CATEGORIES[digit].label})`);
  const list = labels.length === 1
    ? labels[0]
    : `${labels.slice(0, -1).join(', ')} dan ${labels[labels.length - 1]}`;
  return ` Bukti transaksi dilampirkan di bawah tabel untuk kategori ${list}.`;
}

const MARGIN = 14;
const TOP_Y = 18;
const BOTTOM_MARGIN = 16;
const RECEIPT_LOAD_CONCURRENCY = 4;
const RECEIPT_COLUMNS = 3;
const RECEIPT_GAP = 5;
const RECEIPT_CAPTION = 11;
const RECEIPT_HEADER_GAP = 5;
const RECEIPT_HEADER_HEIGHT = 6;
const RECEIPT_MAX_ROWS_PER_PAGE = 3;
const BAR: Partial<Styles> = { fillColor: [139, 0, 0], textColor: [255, 255, 255], fontStyle: 'bold' };
const COLUMN_HEAD: Partial<Styles> = { fillColor: [238, 238, 238], textColor: [40, 40, 40], fontStyle: 'bold' };
const SUBTOTAL: Partial<Styles> = { fontStyle: 'bold', fillColor: [246, 246, 246] };

const number = (value: number) => new Intl.NumberFormat('id-ID').format(value);
/** A debit or credit cell: blank money reads "-" so the column is easy to scan. */
const movement = (value: number) => (value ? number(value) : '-');
const dayMonthYear = (value: string) => value.split('-').reverse().join('/');
const receiptKey = (receipt: Pick<LedgerReceiptRef, 'entryId' | 'index'>) => `${receipt.entryId}:${receipt.index}`;

/** Cuts `text` to fit `maxWidth` on the current font, ending with "..." when it is shortened. */
function fitText(pdf: jsPDF, text: string, maxWidth: number) {
  if (pdf.getTextWidth(text) <= maxWidth) return text;
  let shown = text;
  while (shown.length > 1 && pdf.getTextWidth(`${shown}...`) > maxWidth) shown = shown.slice(0, -1);
  return `${shown.trimEnd()}...`;
}

async function loadUniqueReceipts(
  ledgers: PrintableLedger[],
  loadReceipt: (receipt: LedgerReceiptRef) => Promise<ReceiptPageImage[]>,
  onProgress?: (loaded: number, total: number) => void,
) {
  const unique = new Map<string, LedgerReceiptRef>();
  for (const ledger of ledgers) {
    for (const receipt of ledger.receipts ?? []) {
      const key = receiptKey(receipt);
      if (!unique.has(key)) unique.set(key, receipt);
    }
  }
  const refs = [...unique.values()];
  const loaded = new Map<string, ReceiptPageImage[] | null>();
  let next = 0;
  let done = 0;
  await Promise.all(Array.from({ length: Math.min(RECEIPT_LOAD_CONCURRENCY, refs.length) }, async () => {
    while (next < refs.length) {
      const ref = refs[next++];
      const key = receiptKey(ref);
      try { loaded.set(key, await loadReceipt(ref)); } catch { loaded.set(key, null); }
      onProgress?.(++done, refs.length);
    }
  }));
  const missing = [...loaded.values()].filter((pages) => !pages?.length).length;
  return { loaded, missing };
}

function ledgerTable(pdf: jsPDF, ledger: PrintableLedger, startY: number) {
  const side = ledger.normalBalance === 'CREDIT' ? 'K' : 'D';
  const body: RowInput[] = [
    [{ content: '', styles: SUBTOTAL }, { content: 'Saldo awal', styles: SUBTOTAL }, { content: '', styles: SUBTOTAL }, { content: '', styles: SUBTOTAL }, { content: number(ledger.beginning), styles: SUBTOTAL }],
    ...ledger.rows.map((row) => [dayMonthYear(row.date), row.description, movement(row.debit), movement(row.credit), number(row.balance)]),
    [{ content: '', styles: SUBTOTAL }, { content: 'Jumlah mutasi', styles: SUBTOTAL }, { content: movement(ledger.totalDebit), styles: SUBTOTAL }, { content: movement(ledger.totalCredit), styles: SUBTOTAL }, { content: '', styles: SUBTOTAL }],
    [{ content: '', styles: BAR }, { content: 'Saldo akhir', styles: BAR }, { content: '', styles: BAR }, { content: '', styles: BAR }, { content: number(ledger.ending), styles: BAR }],
  ];
  autoTable(pdf, {
    startY,
    theme: 'grid',
    margin: { left: MARGIN, right: MARGIN, top: TOP_Y, bottom: BOTTOM_MARGIN },
    rowPageBreak: 'avoid',
    styles: { fontSize: 8.5, textColor: [40, 40, 40], lineColor: [190, 190, 190], lineWidth: 0.1, cellPadding: 1.8 },
    head: [
      [{ content: `${ledger.code} · ${ledger.name}`, colSpan: 3, styles: { ...BAR, halign: 'left' } }, { content: `Saldo normal: ${ledger.normalBalance === 'CREDIT' ? 'Kredit' : 'Debet'}`, colSpan: 2, styles: { ...BAR, halign: 'right' } }],
      [{ content: 'Tanggal', styles: COLUMN_HEAD }, { content: 'Uraian', styles: COLUMN_HEAD }, { content: 'Debet', styles: { ...COLUMN_HEAD, halign: 'right' } }, { content: 'Kredit', styles: { ...COLUMN_HEAD, halign: 'right' } }, { content: `Saldo (${side})`, styles: { ...COLUMN_HEAD, halign: 'right' } }],
    ],
    body,
    columnStyles: { 0: { cellWidth: 22 }, 1: { cellWidth: 'auto' }, 2: { cellWidth: 30, halign: 'right' }, 3: { cellWidth: 30, halign: 'right' }, 4: { cellWidth: 32, halign: 'right' } },
    // A balance on the opposite side of the account's normal one is printed in red, like the amber minus on screen.
    didParseCell: (hook) => {
      if (hook.section === 'body' && hook.column.index === 4 && typeof hook.cell.raw === 'string' && hook.cell.raw.startsWith('-')) hook.cell.styles.textColor = [170, 0, 0];
    },
  });
  return (pdf as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY;
}

/** Pastes an account's transaction receipt pages right beneath its ledger table, continuing onto fresh pages as needed. */
function addLedgerReceipts(
  pdf: jsPDF,
  ledger: PrintableLedger,
  loaded: Map<string, ReceiptPageImage[] | null>,
  tableEnd: number,
): number {
  const receipts = ledger.receipts ?? [];
  if (!receipts.length) return tableEnd;
  const pageWidth = pdf.internal.pageSize.getWidth();
  const pageHeight = pdf.internal.pageSize.getHeight();
  const contentWidth = pageWidth - MARGIN * 2;
  const maxBottom = pageHeight - BOTTOM_MARGIN;
  const fullPageRowsHeight = maxBottom - (TOP_Y + RECEIPT_HEADER_HEIGHT);
  const rowHeight = (fullPageRowsHeight - (RECEIPT_MAX_ROWS_PER_PAGE - 1) * RECEIPT_GAP) / RECEIPT_MAX_ROWS_PER_PAGE;

  const entries = receipts.flatMap((receipt, receiptIndex) => {
    const pages = loaded.get(receiptKey(receipt));
    const resolved = pages?.length ? pages : [null];
    return resolved.map((image, pageIndex) => ({
      receipt,
      receiptIndex,
      pageLabel: resolved.length > 1 ? ` (hal. ${pageIndex + 1}/${resolved.length})` : '',
      image,
    }));
  });

  let cursor = 0;
  let currentY = tableEnd + RECEIPT_HEADER_GAP;
  let endY = tableEnd;
  let continued = false;
  while (cursor < entries.length) {
    const remainingForRows = maxBottom - (currentY + RECEIPT_HEADER_HEIGHT);
    let rowsOnPage = Math.min(RECEIPT_MAX_ROWS_PER_PAGE, Math.floor((remainingForRows + RECEIPT_GAP) / (rowHeight + RECEIPT_GAP)));
    if (rowsOnPage < 1) {
      pdf.addPage();
      currentY = TOP_Y;
      rowsOnPage = RECEIPT_MAX_ROWS_PER_PAGE;
    }
    const rowsNeeded = Math.ceil((entries.length - cursor) / RECEIPT_COLUMNS);
    const rowsUsed = Math.max(1, Math.min(rowsOnPage, rowsNeeded));
    const chunk = entries.slice(cursor, cursor + rowsUsed * RECEIPT_COLUMNS);

    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(8.5);
    pdf.setTextColor(139, 0, 0);
    const heading = continued
      ? `Bukti Transaksi · ${ledger.code} ${ledger.name} (lanjutan)`
      : `Bukti Transaksi · ${ledger.code} ${ledger.name}`;
    pdf.text(fitText(pdf, heading, contentWidth), MARGIN, currentY + 4);
    pdf.setDrawColor(210, 190, 190);
    pdf.setLineWidth(0.2);
    pdf.line(MARGIN, currentY + 5.2, MARGIN + contentWidth, currentY + 5.2);
    pdf.setTextColor(0);

    const gridTop = currentY + RECEIPT_HEADER_HEIGHT;
    const gridHeight = rowsUsed * rowHeight + (rowsUsed - 1) * RECEIPT_GAP;
    const [sheet] = planReceiptPages(
      chunk.map((entry) => entry.image),
      { width: contentWidth, height: gridHeight, gap: RECEIPT_GAP, caption: RECEIPT_CAPTION, minRelativeScale: 0.5 },
      { fixedGrid: { columns: RECEIPT_COLUMNS, rows: rowsUsed } },
    );

    for (const cell of sheet.cells) {
      const entry = chunk[cell.item];
      const { receipt } = entry;
      const x = MARGIN + cell.x;
      const y = gridTop + cell.y;
      const amountLabel = receipt.debit && receipt.credit
        ? `D Rp ${number(receipt.debit)} · K Rp ${number(receipt.credit)}`
        : receipt.debit
          ? `Debet Rp ${number(receipt.debit)}`
          : receipt.credit
            ? `Kredit Rp ${number(receipt.credit)}`
            : 'Rp 0';
      const journalLabel = receipt.count > 1 ? ` (bukti ${receipt.index + 1}/${receipt.count})` : '';
      const captionLines = [
        { text: `Bukti ${entry.receiptIndex + 1}/${receipts.length}${entry.pageLabel} · ${dayMonthYear(receipt.date)}`, bold: true },
        { text: `${amountLabel}${journalLabel}`, bold: false },
        { text: receipt.description, bold: false },
      ];
      captionLines.forEach((line, row) => {
        pdf.setFont('helvetica', line.bold ? 'bold' : 'normal');
        pdf.setFontSize(line.bold ? 8 : 7.5);
        pdf.setTextColor(0);
        pdf.text(fitText(pdf, line.text, cell.width), x, y + 3.2 + row * 3.2);
      });
      if (!cell.image || !entry.image) {
        pdf.setFont('helvetica', 'normal');
        pdf.setFontSize(8.5);
        pdf.setTextColor(150, 0, 0);
        pdf.text(pdf.splitTextToSize('Bukti ini tidak dapat ditampilkan pada cetakan. Buka dari tab Jurnal.', cell.width), x, y + RECEIPT_CAPTION + 4);
        pdf.setTextColor(0);
        continue;
      }
      const imageX = MARGIN + cell.image.x;
      const imageY = gridTop + cell.image.y;
      pdf.addImage(entry.image.dataUrl, 'JPEG', imageX, imageY, cell.image.width, cell.image.height);
      pdf.setDrawColor(170);
      pdf.setLineWidth(0.2);
      pdf.rect(imageX, imageY, cell.image.width, cell.image.height);
    }

    cursor += chunk.length;
    endY = gridTop + gridHeight;
    currentY = endY + RECEIPT_HEADER_GAP;
    continued = true;
  }
  return endY;
}

/**
 * Appends the printable Buku Besar pages to an existing `jsPDF` document (or fills its first page when
 * `addPageFirst` is false): the SatKer letterhead, then each account's ledger (opening balance, every line with its
 * running balance, the period's totals and the closing balance). When `loadReceipt` is supplied, accounts in
 * configured categories paste their period's transaction receipts under their table. The Buku Besar carries no
 * signatures.
 * `missing` counts unique receipts that could not be fetched or drawn; each still gets a labeled cell that says so.
 */
export async function appendLedgerReportPages(
  pdf: jsPDF,
  input: LedgerReportInput,
  options: { addPageFirst?: boolean } = {},
) {
  const receiptLoad = input.loadReceipt
    ? await loadUniqueReceipts(input.ledgers, input.loadReceipt, input.onReceiptProgress)
    : { loaded: new Map<string, ReceiptPageImage[] | null>(), missing: 0 };
  if (options.addPageFirst) pdf.addPage();
  const startPage = pdf.getNumberOfPages();
  const pageWidth = pdf.internal.pageSize.getWidth();
  const pageHeight = pdf.internal.pageSize.getHeight();
  const ruleY = addReportHeader(pdf, { title: `Buku Besar ${input.unitName}`, subtitle: `Periode ${input.period}` });
  pdf.setFont('helvetica', 'italic'); pdf.setFontSize(8); pdf.setTextColor(100);
  const noteLines: string[] = pdf.splitTextToSize(
    `Saldo ditampilkan menurut sisi normal akun (D = Debet, K = Kredit). Tanda minus berarti saldo berada di sisi sebaliknya.${receiptCategoriesNote(input.receiptCategoryDigits ?? LEDGER_RECEIPT_CATEGORY_DIGITS)}`,
    pageWidth - MARGIN * 2,
  );
  pdf.text(noteLines, MARGIN, ruleY + 5);
  pdf.setTextColor(0);

  let y = ruleY + 5 + noteLines.length * 3.6 + 2;
  let tableEnd = y;
  if (!input.ledgers.length) {
    pdf.setFont('helvetica', 'normal'); pdf.setFontSize(10);
    pdf.text('Tidak ada saldo atau transaksi pada periode ini.', MARGIN, y + 6);
  }
  input.ledgers.forEach((ledger, index) => {
    if (index > 0) {
      y = tableEnd + 8;
      // Keep the account's heading with at least its first rows.
      if (y > pageHeight - 55) { pdf.addPage(); y = TOP_Y; }
    }
    tableEnd = ledgerTable(pdf, ledger, y);
    if (input.loadReceipt && ledger.receipts?.length) {
      tableEnd = addLedgerReceipts(pdf, ledger, receiptLoad.loaded, tableEnd);
    }
  });

  const lastPage = pdf.getNumberOfPages();
  const sectionPages = lastPage - startPage + 1;
  for (let page = startPage; page <= lastPage; page += 1) {
    pdf.setPage(page);
    pdf.setFont('helvetica', 'normal'); pdf.setFontSize(8); pdf.setTextColor(110);
    pdf.text(`Buku Besar ${input.unitName} · ${input.period}`, MARGIN, pageHeight - 8);
    pdf.text(`Halaman ${page - startPage + 1} dari ${sectionPages}`, pageWidth - MARGIN, pageHeight - 8, { align: 'right' });
  }
  pdf.setTextColor(0);
  return { missing: receiptLoad.missing };
}

/**
 * The printable Buku Besar: the SatKer letterhead, then each account's ledger (opening balance, every line with its
 * running balance, the period's totals and the closing balance). When `loadReceipt` is supplied, accounts in
 * categories 2 (Liabilitas/Utang), 4 (Pendapatan), and 5 (Beban/Biaya) paste their period's transaction receipts
 * under their table. The Buku Besar carries no signatures.
 * `missing` counts unique receipts that could not be fetched or drawn; each still gets a labeled cell that says so.
 */
export async function generateLedgerReportPdf(input: LedgerReportInput) {
  const { jsPDF } = await import('jspdf');
  const pdf = new jsPDF();
  const { missing } = await appendLedgerReportPages(pdf, input, { addPageFirst: false });
  return { pdf, missing };
}
