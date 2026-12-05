/** Prepare ordinary record tables for the mobile card styles without changing their contents. */
export function prepareMobileAdminTable(table: HTMLTableElement): boolean {
  const header = table.tHead;
  const headerRow = header?.rows[0];
  const complex = !header || !headerRow ||
    table.hasAttribute('data-mobile-table-scroll') ||
    !!table.closest('[contenteditable="true"]') ||
    !!table.querySelector('table') ||
    Array.from(table.tBodies).some(body => Array.from(body.rows).some(row =>
      Array.from(row.cells).some(cell => cell.rowSpan !== 1),
    ));

  if (complex || !headerRow.cells.length) {
    table.removeAttribute('data-mobile-cards');
    return false;
  }

  // Expand grouped headers into column paths, e.g. "November · Debet".
  // Retain the original header elements so sorting and checkboxes still work.
  const headerRows = Array.from(header.rows);
  const grid: HTMLTableCellElement[][] = headerRows.map(() => []);
  headerRows.forEach((row, rowIndex) => {
    let column = 0;
    for (const cell of Array.from(row.cells)) {
      while (grid[rowIndex][column]) column++;
      for (let y = rowIndex; y < Math.min(headerRows.length, rowIndex + cell.rowSpan); y++) {
        for (let x = column; x < column + cell.colSpan; x++) grid[y][x] = cell;
      }
      column += cell.colSpan;
    }
  });
  const columnCount = Math.max(...grid.map(row => row.length));
  const headings = Array.from({ length: columnCount }, (_, column) => {
    const cells = new Set(headerRows.map((_, row) => grid[row][column]).filter(Boolean));
    return Array.from(cells, cell => (cell.textContent || '').replace(/\s+/g, ' ').trim())
      .filter(Boolean).join(' · ');
  });
  let hasControls = false;
  headerRows.flatMap(row => Array.from(row.cells)).forEach(cell => {
    const interactive = cell.classList.contains('cursor-pointer') ||
      !!cell.querySelector('button, input, select, a, [role="checkbox"], [role="button"]');
    if (interactive) {
      cell.setAttribute('data-mobile-header-control', '');
      hasControls = true;
    } else {
      cell.removeAttribute('data-mobile-header-control');
    }
  });
  header.toggleAttribute('data-mobile-header-controls', hasControls);

  for (const section of [...Array.from(table.tBodies), ...(table.tFoot ? [table.tFoot] : [])]) {
    for (const row of Array.from(section.rows)) {
      let column = 0;
      for (const cell of Array.from(row.cells)) {
        const hasContent = !!cell.textContent?.trim() || !!cell.querySelector('input, select, textarea, button, a, [role="checkbox"]');
        const label = cell.colSpan === 1 && hasContent
          ? headings[column] || (cell.querySelector('button, a') ? 'Aksi' : '')
          : '';
        if (label) cell.setAttribute('data-mobile-label', label);
        else cell.removeAttribute('data-mobile-label');
        column += cell.colSpan;
      }
    }
  }
  table.setAttribute('data-mobile-cards', '');
  return true;
}
