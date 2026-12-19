import assert from 'node:assert/strict';
import test from 'node:test';
import { RECEIPT_LAYOUT, planReceiptPages, type ReceiptLayoutItem } from './satkerReceiptLayout';

const tallStruk = { width: 1000, height: 2500 };
const fullA4 = { width: 1000, height: 1414 };
const landscape = { width: 1400, height: 1000 };
const square = { width: 1000, height: 1000 };

const sheetCounts = (items: ReceiptLayoutItem[]) => planReceiptPages(items).map((sheet) => sheet.cells.length);
const repeat = (item: ReceiptLayoutItem, times: number) => Array.from({ length: times }, () => item);
const EPSILON = 1e-9;

test('tall struk receipts share a sheet three across', () => {
  assert.deepEqual(sheetCounts(repeat(tallStruk, 7)), [3, 3, 1]);
});

test('full A4 documents keep a sheet each', () => {
  assert.deepEqual(sheetCounts(repeat(fullA4, 3)), [1, 1, 1]);
});

test('square receipts stack two to a sheet', () => {
  assert.deepEqual(sheetCounts(repeat(square, 3)), [2, 1]);
});

test('landscape receipts stack three to a sheet', () => {
  assert.deepEqual(sheetCounts(repeat(landscape, 5)), [3, 2]);
});

test('every receipt keeps at least the minimum share of its own-sheet size', () => {
  const mixed: ReceiptLayoutItem[] = [tallStruk, null, fullA4, landscape, tallStruk, square, tallStruk, tallStruk, null, landscape];
  const { width, height, caption, minRelativeScale } = RECEIPT_LAYOUT;
  for (const sheet of planReceiptPages(mixed)) {
    for (const cell of sheet.cells) {
      const item = mixed[cell.item];
      if (!item) continue;
      const alone = Math.min(width / item.width, (height - caption) / item.height);
      assert.ok(cell.image, `receipt ${cell.item} has a printed image`);
      assert.ok(cell.image.width / item.width >= alone * minRelativeScale - EPSILON, `receipt ${cell.item} is not shrunk below the minimum`);
    }
  }
});

test('receipts stay in order, each on exactly one sheet, and inside their cells', () => {
  const mixed: ReceiptLayoutItem[] = [tallStruk, null, fullA4, landscape, tallStruk, square, tallStruk, tallStruk, null, landscape, tallStruk];
  const sheets = planReceiptPages(mixed);
  const placed = sheets.flatMap((sheet) => sheet.cells.map((cell) => cell.item));
  assert.deepEqual(placed, mixed.map((_, index) => index));
  for (const sheet of sheets) {
    for (const cell of sheet.cells) {
      assert.ok(cell.x >= -EPSILON && cell.y >= -EPSILON, 'cell starts inside the content area');
      assert.ok(cell.x + cell.width <= RECEIPT_LAYOUT.width + EPSILON, 'cell stays within the content width');
      assert.ok(cell.y + cell.height <= RECEIPT_LAYOUT.height + EPSILON, 'cell stays within the content height');
      if (!cell.image) continue;
      assert.ok(cell.image.x >= cell.x - EPSILON && cell.image.x + cell.image.width <= cell.x + cell.width + EPSILON, 'image stays within its cell width');
      assert.ok(cell.image.y >= cell.y + RECEIPT_LAYOUT.caption - EPSILON && cell.image.y + cell.image.height <= cell.y + cell.height + EPSILON, 'image stays below its caption and within its cell');
    }
  }
});

test('a receipt that could not be loaded still gets a cell, without an image', () => {
  const sheets = planReceiptPages([tallStruk, null, tallStruk]);
  assert.deepEqual(sheets.length, 1);
  assert.equal(sheets[0].cells[1].image, null);
});

test('a fixed 3x3 grid puts nine receipts on every sheet, whatever their sizes', () => {
  const items: ReceiptLayoutItem[] = [...repeat(tallStruk, 10), ...repeat(fullA4, 9), null];
  const sheets = planReceiptPages(items, RECEIPT_LAYOUT, { fixedGrid: { columns: 3, rows: 3 } });
  assert.deepEqual(sheets.map((sheet) => sheet.cells.length), [9, 9, 2]);
  const placed = sheets.flatMap((sheet) => sheet.cells.map((cell) => cell.item));
  assert.deepEqual(placed, items.map((_, index) => index));
  const { width, height, gap } = RECEIPT_LAYOUT;
  const cellWidth = (width - 2 * gap) / 3;
  const cellHeight = (height - 2 * gap) / 3;
  const expected = [0, 1, 2].flatMap((row) => [0, 1, 2].map((column) => [column * (cellWidth + gap), row * (cellHeight + gap)]));
  const actual = sheets[0].cells.map((cell) => [cell.x, cell.y]);
  actual.forEach(([x, y], index) => {
    assert.ok(Math.abs(x - expected[index][0]) < EPSILON && Math.abs(y - expected[index][1]) < EPSILON, `cell ${index} sits in its grid slot`);
  });
});

test('an empty list makes no sheets', () => {
  assert.deepEqual(planReceiptPages([]), []);
});
