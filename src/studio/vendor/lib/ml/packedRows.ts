// A table's rows (an array of records) packed column by column to go to a worker: a column of numbers becomes a Float64Array that is moved, not
// copied, so a big table (45,000 rows × 107 columns after one-hot encoding) leaves the page in moments instead of being written out as JSON
// on the main thread. The worker rebuilds the records (public/tfjs-worker.js, dlwayUnpackRows, which matches unpackRows here).
//
// What the worker gets is what JSON.parse(JSON.stringify(records)) gives: a NaN or an infinity becomes null, a missing or undefined value is
// left out of its record, and anything that is not a number, string, boolean or null goes through JSON.

import { recordRowsOf } from "./recordRows";

/** How a cell of a number column is missing: 0 = it has a number, 1 = null, 2 = left out of the record. */
type Missing = Uint8Array;

export type PackedColumn = { kind: "number"; values: Float64Array; missing: Missing | null } | { kind: "plain"; values: unknown[]; missing: Missing | null };

export interface PackedRows {
  dlwayPackedRows: 1;
  length: number;
  keys: string[];
  columns: PackedColumn[];
}

const ROWS_PER_SLICE = 2000;
const pause = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function jsonCell(value: unknown): unknown {
  if (value === null) return null;
  const type = typeof value;
  if (type === "number") return Number.isFinite(value) ? value : null;
  if (type === "string" || type === "boolean") return value;
  if (type === "undefined" || type === "function" || type === "symbol") return undefined;
  return JSON.parse(JSON.stringify(value) ?? "null");
}

/** One column while it is packed: numbers until a cell is not a number, then plain values. */
class ColumnBuilder {
  numbers: Float64Array | null;
  plain: unknown[] | null = null;
  missing: Uint8Array | null = null;
  /** The last row this column had a value (or a null) in. */
  seen = -1;
  constructor(private readonly length: number, firstRow: number) {
    this.numbers = new Float64Array(length);
    // Rows before the first that had this key did not have it.
    for (let row = 0; row < firstRow; row++) this.mark(row, 2);
  }
  mark(row: number, how: 1 | 2) {
    if (!this.missing) this.missing = new Uint8Array(this.length);
    this.missing[row] = how;
  }
  put(row: number, value: unknown) {
    this.seen = row;
    if (this.numbers) {
      if (typeof value === "number") {
        if (Number.isFinite(value)) this.numbers[row] = value;
        else this.mark(row, 1);
        return;
      }
      if (value === null) return this.mark(row, 1);
      if (value === undefined) return this.mark(row, 2);
      // The first cell that is not a number: the column holds plain values from now on.
      const plain: unknown[] = new Array(this.length);
      for (let earlier = 0; earlier < row; earlier++) if (!this.missing || this.missing[earlier] === 0) plain[earlier] = this.numbers[earlier];
      this.plain = plain;
      this.numbers = null;
    }
    const cell = jsonCell(value);
    if (cell === undefined) this.mark(row, 2);
    else if (cell === null) this.mark(row, 1);
    else this.plain![row] = cell;
  }
  done(): { column: PackedColumn; buffers: ArrayBuffer[] } {
    const buffers: ArrayBuffer[] = [];
    if (this.missing) buffers.push(this.missing.buffer as ArrayBuffer);
    if (this.numbers) {
      buffers.push(this.numbers.buffer as ArrayBuffer);
      return { column: { kind: "number", values: this.numbers, missing: this.missing }, buffers };
    }
    return { column: { kind: "plain", values: this.plain!, missing: this.missing }, buffers };
  }
}

/** Packs records for postMessage, a slice of rows at a time with a pause between slices. `transfer` lists the buffers to move with it.
 *  It reads each record once with for…in, in its own key order: for records of one table that share a shape, that is much faster than
 *  looking each column up in each record. */
export async function packRows(records: Record<string, unknown>[]): Promise<{ packed: PackedRows; transfer: ArrayBuffer[] }> {
  const known = recordRowsOf(records);
  if (known) return packMatrix(known.headers, known.rows);
  const length = records.length;
  const keys: string[] = [];
  const builders: ColumnBuilder[] = [];
  const index = new Map<string, number>();
  for (let start = 0; start < length; start += ROWS_PER_SLICE) {
    if (start > 0) await pause();
    const end = Math.min(length, start + ROWS_PER_SLICE);
    for (let row = start; row < end; row++) {
      const record = records[row];
      let position = 0;
      let count = 0;
      for (const key in record) {
        if (!Object.prototype.hasOwnProperty.call(record, key)) continue;
        // Most records have their keys in the same order as the first: compare by position before looking the key up.
        let column = position < keys.length && keys[position] === key ? position : index.get(key);
        if (column === undefined) {
          column = keys.length;
          keys.push(key);
          index.set(key, column);
          builders.push(new ColumnBuilder(length, row));
        }
        builders[column].put(row, record[key]);
        position = column + 1;
        count++;
      }
      if (count < keys.length) for (const builder of builders) if (builder.seen !== row) builder.mark(row, 2);
    }
  }
  const columns: PackedColumn[] = [];
  const transfer: ArrayBuffer[] = [];
  for (const builder of builders) {
    const { column, buffers } = builder.done();
    columns.push(column);
    transfer.push(...buffers);
  }
  return { packed: { dlwayPackedRows: 1, length, keys, columns }, transfer };
}

/** Packs rows that are arrays in `headers` order (what records were made from, lib/ml/recordRows.ts): the same result as packing the records. */
async function packMatrix(headers: string[], rows: unknown[][]): Promise<{ packed: PackedRows; transfer: ArrayBuffer[] }> {
  const length = rows.length;
  const width = headers.length;
  const builders = headers.map(() => new ColumnBuilder(length, 0));
  for (let start = 0; start < length; start += ROWS_PER_SLICE) {
    if (start > 0) await pause();
    const end = Math.min(length, start + ROWS_PER_SLICE);
    for (let column = 0; column < width; column++) {
      const builder = builders[column];
      for (let row = start; row < end; row++) {
        const value = rows[row][column];
        // A finite number in a column of numbers goes straight in; anything else is the builder's to sort out.
        const numbers = builder.numbers;
        if (numbers && typeof value === "number" && Number.isFinite(value)) numbers[row] = value;
        else builder.put(row, value);
      }
    }
  }
  const columns: PackedColumn[] = [];
  const transfer: ArrayBuffer[] = [];
  for (const builder of builders) {
    const { column, buffers } = builder.done();
    columns.push(column);
    transfer.push(...buffers);
  }
  return { packed: { dlwayPackedRows: 1, length, keys: [...headers], columns }, transfer };
}

/** The records back from packRows: the same as JSON.parse(JSON.stringify(records)). */
export function unpackRows(packed: PackedRows): Record<string, unknown>[] {
  const { length, keys, columns } = packed;
  const records: Record<string, unknown>[] = new Array(length);
  for (let row = 0; row < length; row++) {
    const record: Record<string, unknown> = {};
    for (let index = 0; index < keys.length; index++) {
      const column = columns[index];
      const how = column.missing ? column.missing[row] : 0;
      if (how === 2) continue;
      record[keys[index]] = how === 1 ? null : column.values[row];
    }
    records[row] = record;
  }
  return records;
}
