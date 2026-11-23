/**
 * Where a key moves the focus in a table of `columns` × `rows` cells counted row by row: the arrows stop at the
 * edges, Home and End go to the ends of the row. Null for a key the table does not take.
 */
export function moveIn(key: string, at: number, columns: number, rows: number): number | null {
  if (columns <= 0 || rows <= 0) return null;
  const row = Math.floor(at / columns);
  const column = at % columns;
  switch (key) {
    case "ArrowRight": return column < columns - 1 ? at + 1 : at;
    case "ArrowLeft": return column > 0 ? at - 1 : at;
    case "ArrowDown": return row < rows - 1 ? at + columns : at;
    case "ArrowUp": return row > 0 ? at - columns : at;
    case "Home": return row * columns;
    case "End": return row * columns + columns - 1;
    default: return null;
  }
}
