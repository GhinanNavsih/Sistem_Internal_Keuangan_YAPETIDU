/**
 * Packs receipt pages onto A4 sheets the way they were glued in the paper era: several receipts per sheet, each
 * with room for a caption. A grid is used only while every receipt on it keeps at least `minRelativeScale` of the
 * size it would have on a sheet of its own, so packing never shrinks a receipt into unreadability.
 *
 * Geometry is in mm from the top-left corner of the content area. This module has no PDF dependency.
 */

export type ReceiptLayoutImage = { width: number; height: number };

/** A receipt page's pixel size, or null when the receipt could not be loaded (it still gets a captioned cell). */
export type ReceiptLayoutItem = ReceiptLayoutImage | null;

export type ReceiptLayoutGeometry = {
  /** Size of the content area on the sheet. */
  width: number;
  height: number;
  /** Space between cells. */
  gap: number;
  /** Height reserved at the top of each cell for its caption. */
  caption: number;
  /** Smallest printed size allowed, as a share of the size the receipt gets on a sheet of its own. */
  minRelativeScale: number;
};

/** A4 with 14 mm side margins, 22 mm above the content (the sheet header) and 12 mm below it. */
export const RECEIPT_LAYOUT: ReceiptLayoutGeometry = { width: 182, height: 263, gap: 6, caption: 11, minRelativeScale: 0.5 };

export type ReceiptCell = {
  /** Index of the receipt page this cell shows, in the items given to `planReceiptPages`. */
  item: number;
  x: number;
  y: number;
  width: number;
  height: number;
  /** The printed receipt inside the cell; null when the item has no image. */
  image: { x: number; y: number; width: number; height: number } | null;
};

export type ReceiptSheetPlan = { cells: ReceiptCell[] };

export type ReceiptGrid = { columns: number; rows: number };
type Grid = ReceiptGrid;

const FULL_SHEET: Grid = { columns: 1, rows: 1 };

/** Candidate grids, smallest first, so that ties go to the layout with the largest cells. */
const GRIDS: Grid[] = [1, 2, 3].flatMap((columns) => [1, 2, 3, 4].map((rows) => ({ columns, rows })))
  .sort((a, b) => a.columns * a.rows - b.columns * b.rows);

function cellSize(grid: Grid, geometry: ReceiptLayoutGeometry) {
  return {
    width: (geometry.width - (grid.columns - 1) * geometry.gap) / grid.columns,
    height: (geometry.height - (grid.rows - 1) * geometry.gap) / grid.rows,
  };
}

/** The largest scale at which the image fits a box of this size, below the caption. */
function fitScale(image: ReceiptLayoutImage, boxWidth: number, boxHeight: number, caption: number) {
  return Math.min(boxWidth / image.width, (boxHeight - caption) / image.height);
}

function fitsCell(item: ReceiptLayoutItem, cell: { width: number; height: number }, geometry: ReceiptLayoutGeometry) {
  if (!item) return true;
  const alone = fitScale(item, geometry.width, geometry.height, geometry.caption);
  return fitScale(item, cell.width, cell.height, geometry.caption) >= alone * geometry.minRelativeScale;
}

function placeSheet(items: ReceiptLayoutItem[], first: number, count: number, grid: Grid, geometry: ReceiptLayoutGeometry): ReceiptSheetPlan {
  const size = cellSize(grid, geometry);
  const cells: ReceiptCell[] = [];
  for (let slot = 0; slot < count; slot += 1) {
    const item = first + slot;
    const x = (slot % grid.columns) * (size.width + geometry.gap);
    const y = Math.floor(slot / grid.columns) * (size.height + geometry.gap);
    const image = items[item];
    let placed: ReceiptCell['image'] = null;
    if (image) {
      const scale = fitScale(image, size.width, size.height, geometry.caption);
      const width = image.width * scale;
      const height = image.height * scale;
      placed = { x: x + (size.width - width) / 2, y: y + geometry.caption, width, height };
    }
    cells.push({ item, x, y, width: size.width, height: size.height, image: placed });
  }
  return { cells };
}

/** The grid with the most receipts from `first` that all stay at or above the minimum share of their own size. */
function chooseGrid(items: ReceiptLayoutItem[], first: number, geometry: ReceiptLayoutGeometry): { grid: Grid; count: number } {
  let best = { grid: FULL_SHEET, count: 1 };
  for (const grid of GRIDS) {
    const size = cellSize(grid, geometry);
    const capacity = grid.columns * grid.rows;
    let count = 0;
    while (count < capacity && first + count < items.length && fitsCell(items[first + count], size, geometry)) count += 1;
    if (count > best.count) best = { grid, count };
  }
  return best;
}

export type ReceiptPlanOptions = {
  /** Put every sheet on this grid, whatever the receipts' sizes. The readability floor is then not applied. */
  fixedGrid?: Grid;
};

/**
 * Splits the receipt pages, in order, into sheets. By default each sheet takes the most receipts that any grid can
 * show while every one of them stays at or above `minRelativeScale`; a receipt always gets a sheet of its own at
 * worst. With `fixedGrid`, every sheet takes that grid's full capacity.
 */
export function planReceiptPages(items: ReceiptLayoutItem[], geometry: ReceiptLayoutGeometry = RECEIPT_LAYOUT, options: ReceiptPlanOptions = {}): ReceiptSheetPlan[] {
  const sheets: ReceiptSheetPlan[] = [];
  let next = 0;
  while (next < items.length) {
    const choice = options.fixedGrid
      ? { grid: options.fixedGrid, count: Math.min(options.fixedGrid.columns * options.fixedGrid.rows, items.length - next) }
      : chooseGrid(items, next, geometry);
    sheets.push(placeSheet(items, next, choice.count, choice.grid, geometry));
    next += choice.count;
  }
  return sheets;
}
