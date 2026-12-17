// A DataFrame packed to cross into a worker cheaply. Handing a table to a worker copies every cell on the page's own thread
// (structured cloning), and a table of a few million cells froze the page for a noticeable moment each time a step's settings opened.
// Packed, a column of numbers is one Float64Array and a column of repeated text is its distinct values plus an Int32Array of codes:
// the arrays are transferred (moved, not copied), so the page does a quick pass over each column instead. Unpacking gives back the same
// table, cell for cell.

import type { CellValue, Column, DataFrame } from "./types";

type PackedColumn =
  | { kind: "raw"; column: Column }
  | { kind: "num"; name: string; type: Column["type"]; values: Float64Array; nulls: Uint8Array | null; rest: Record<string, unknown> }
  | { kind: "dict"; name: string; type: Column["type"]; codes: Int32Array; dictionary: string[]; rest: Record<string, unknown> };

export interface PackedFrame {
  packed: true;
  rowCount: number;
  metadata?: Record<string, unknown>;
  columns: PackedColumn[];
}

const restOf = (column: Column): Record<string, unknown> => {
  const { name: _name, type: _type, values: _values, ...rest } = column as Column & Record<string, unknown>;
  return rest;
};

function packColumn(column: Column, transfer: Transferable[]): PackedColumn {
  const values = column.values;
  const n = values.length;
  // Numbers (and empty cells) only?
  let numeric = true;
  let hasNull = false;
  for (let i = 0; i < n; i++) {
    const v = values[i];
    if (v === null) hasNull = true;
    else if (typeof v !== "number") {
      numeric = false;
      break;
    }
  }
  if (numeric) {
    const out = new Float64Array(n);
    const nulls = hasNull ? new Uint8Array(n) : null;
    for (let i = 0; i < n; i++) {
      const v = values[i] as number | null;
      if (v === null) nulls![i] = 1;
      else out[i] = v;
    }
    transfer.push(out.buffer);
    if (nulls) transfer.push(nulls.buffer);
    return { kind: "num", name: column.name, type: column.type, values: out, nulls, rest: restOf(column) };
  }
  // Text (and empty cells) with values that repeat: a dictionary and codes.
  const index = new Map<string, number>();
  const dictionary: string[] = [];
  const codes = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    const v = values[i];
    if (v === null) {
      codes[i] = -1;
      continue;
    }
    if (typeof v !== "string") return { kind: "raw", column };
    let code = index.get(v);
    if (code === undefined) {
      code = dictionary.length;
      index.set(v, code);
      dictionary.push(v);
      // Mostly distinct text gains nothing from a dictionary.
      if (dictionary.length > 1024 && dictionary.length > n / 4) return { kind: "raw", column };
    }
    codes[i] = code;
  }
  transfer.push(codes.buffer);
  return { kind: "dict", name: column.name, type: column.type, codes, dictionary, rest: restOf(column) };
}

/** The frame packed, and the buffers to transfer with it. */
export function packFrame(df: DataFrame): { frame: PackedFrame; transfer: Transferable[] } {
  const transfer: Transferable[] = [];
  return { frame: { packed: true, rowCount: df.rowCount, metadata: df.metadata, columns: df.columns.map((c) => packColumn(c, transfer)) }, transfer };
}

export function isPackedFrame(value: unknown): value is PackedFrame {
  return !!value && typeof value === "object" && (value as { packed?: unknown }).packed === true;
}

/** The frame as it was before packing. */
export function unpackFrame(frame: PackedFrame | DataFrame): DataFrame {
  if (!isPackedFrame(frame)) return frame;
  const columns = frame.columns.map((c): Column => {
    if (c.kind === "raw") return c.column;
    const n = c.kind === "num" ? c.values.length : c.codes.length;
    const values: CellValue[] = new Array(n);
    if (c.kind === "num") {
      for (let i = 0; i < n; i++) values[i] = c.nulls && c.nulls[i] ? null : c.values[i];
    } else {
      for (let i = 0; i < n; i++) values[i] = c.codes[i] < 0 ? null : c.dictionary[c.codes[i]];
    }
    return { ...c.rest, name: c.name, type: c.type, values } as Column;
  });
  return { columns, rowCount: frame.rowCount, ...(frame.metadata !== undefined ? { metadata: frame.metadata } : {}) };
}
