// What can be done to a notebook's cells. Each returns a new notebook and the cell to select; nothing is changed in place.

import { emptyCell, newCellId, type CellType, type Notebook, type NotebookCell } from "./format";

export interface Edit {
  notebook: Notebook;
  selected: number;
}

const clamp = (n: number, max: number) => Math.max(0, Math.min(n, max));
const withCells = (notebook: Notebook, cells: NotebookCell[], selected: number): Edit => ({ notebook: { ...notebook, cells }, selected: clamp(selected, cells.length - 1) });

export function insertCell(notebook: Notebook, at: number, cell: NotebookCell): Edit {
  const cells = [...notebook.cells];
  const index = clamp(at, cells.length);
  cells.splice(index, 0, cell);
  return withCells(notebook, cells, index);
}

/** The last cell is emptied rather than removed: a notebook always has a cell. */
export function deleteCell(notebook: Notebook, index: number): Edit {
  if (notebook.cells.length <= 1) return withCells(notebook, [emptyCell("code")], 0);
  return withCells(notebook, notebook.cells.filter((_, i) => i !== index), index);
}

export function moveCell(notebook: Notebook, index: number, by: number): Edit {
  const to = index + by;
  if (to < 0 || to >= notebook.cells.length) return { notebook, selected: index };
  const cells = [...notebook.cells];
  [cells[index], cells[to]] = [cells[to], cells[index]];
  return withCells(notebook, cells, to);
}

/** A copy of `cell` with an id of its own, as pasting or duplicating needs. */
export const copyCell = (cell: NotebookCell): NotebookCell => ({ ...cell, id: newCellId() });

export function changeType(notebook: Notebook, index: number, type: CellType): Edit {
  const cell = notebook.cells[index];
  if (!cell || cell.cell_type === type) return { notebook, selected: index };
  const cells = [...notebook.cells];
  cells[index] = { ...cell, cell_type: type, outputs: [], execution_count: null };
  return withCells(notebook, cells, index);
}

export function mergeBelow(notebook: Notebook, index: number): Edit {
  const first = notebook.cells[index];
  const second = notebook.cells[index + 1];
  if (!first || !second) return { notebook, selected: index };
  const cells = [...notebook.cells];
  cells.splice(index, 2, { ...first, source: [first.source, second.source].filter(Boolean).join("\n\n"), outputs: [], execution_count: null });
  return withCells(notebook, cells, index);
}

export function splitCell(notebook: Notebook, index: number, offset: number): Edit {
  const cell = notebook.cells[index];
  if (!cell) return { notebook, selected: index };
  const above = cell.source.slice(0, offset).replace(/\n$/, "");
  const below = cell.source.slice(offset).replace(/^\n/, "");
  const cells = [...notebook.cells];
  cells.splice(index, 1, { ...cell, source: above, outputs: [], execution_count: null }, emptyCell(cell.cell_type, below));
  return withCells(notebook, cells, index + 1);
}

export function clearOutputs(notebook: Notebook): Notebook {
  return { ...notebook, cells: notebook.cells.map((c) => (c.outputs.length || c.execution_count !== null ? { ...c, outputs: [], execution_count: null } : c)) };
}
