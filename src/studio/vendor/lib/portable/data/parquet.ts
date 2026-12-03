// A small Parquet writer for the portable project's data files: flat tables of numbers and strings, no nulls, no compression.
//
// It exists because the file's bytes are hashed (a dataset version's `contentHash` and every `sha256` in a manifest), so the same table must always make the
// same bytes, on every browser and every run. A general writer puts a timestamp, a library version or a different row-group layout in the file; this one writes
// nothing it was not told, and has no dependencies. What it writes is read back by hyparquet and by pyarrow (the tests check both).
//
// Format notes (https://parquet.apache.org/docs/file-format/): magic "PAR1"; per row group, per column, one data page (PLAIN, uncompressed, REQUIRED so no
// definition levels); the footer is the Thrift-compact FileMetaData, its length as a little-endian int32, and "PAR1" again.

export type ParquetColumn = { name: string; type: "double"; values: ArrayLike<number> } | { name: string; type: "string"; values: ArrayLike<string> };

export interface ParquetOptions {
  /** Rows per row group. Fixed, never chosen from the data, so the layout (and the bytes) depend only on the row count. */
  rowGroupSize?: number;
}

export const PARQUET_ROW_GROUP_SIZE = 131072;
const CREATED_BY = "dlway portable 1";

// ─── Thrift compact protocol, just enough of it ─────────────────────────────────────────────────

const T_I32 = 5;
const T_I64 = 6;
const T_BINARY = 8;
const T_LIST = 9;
const T_STRUCT = 12;

class Bytes {
  private chunks: number[] = [];
  get length() {
    return this.chunks.length;
  }
  byte(value: number) {
    this.chunks.push(value & 0xff);
  }
  varint(value: number) {
    // Values here are small enough for 53-bit integers; no BigInt needed until a file passes 2^53 bytes.
    let v = value;
    while (v >= 0x80) {
      this.chunks.push((v % 128) | 0x80);
      v = Math.floor(v / 128);
    }
    this.chunks.push(v);
  }
  zigzag(value: number) {
    this.varint(value >= 0 ? value * 2 : -value * 2 - 1);
  }
  bytes(data: ArrayLike<number>) {
    for (let i = 0; i < data.length; i++) this.chunks.push(data[i]);
  }
  toUint8Array() {
    return Uint8Array.from(this.chunks);
  }
}

/** Writes one Thrift struct: fields must be added in increasing id order. */
class Struct {
  private last = 0;
  constructor(private out: Bytes) {}
  private header(id: number, type: number) {
    const delta = id - this.last;
    if (delta > 0 && delta <= 15) this.out.byte((delta << 4) | type);
    else {
      this.out.byte(type);
      this.out.zigzag(id);
    }
    this.last = id;
  }
  i32(id: number, value: number) {
    this.header(id, T_I32);
    this.out.zigzag(value);
  }
  i64(id: number, value: number) {
    this.header(id, T_I64);
    this.out.zigzag(value);
  }
  string(id: number, value: string) {
    this.header(id, T_BINARY);
    const encoded = new TextEncoder().encode(value);
    this.out.varint(encoded.length);
    this.out.bytes(encoded);
  }
  /** A list of structs, each written by `write`. */
  structs<T>(id: number, items: readonly T[], write: (item: T, struct: Struct) => void) {
    this.header(id, T_LIST);
    this.listHeader(items.length, T_STRUCT);
    for (const item of items) {
      const child = new Struct(this.out);
      write(item, child);
      child.end();
    }
  }
  i32s(id: number, items: readonly number[]) {
    this.header(id, T_LIST);
    this.listHeader(items.length, T_I32);
    for (const item of items) this.out.zigzag(item);
  }
  strings(id: number, items: readonly string[]) {
    this.header(id, T_LIST);
    this.listHeader(items.length, T_BINARY);
    for (const item of items) {
      const encoded = new TextEncoder().encode(item);
      this.out.varint(encoded.length);
      this.out.bytes(encoded);
    }
  }
  struct(id: number, write: (struct: Struct) => void) {
    this.header(id, T_STRUCT);
    const child = new Struct(this.out);
    write(child);
    child.end();
  }
  end() {
    this.out.byte(0);
  }
  private listHeader(size: number, elementType: number) {
    if (size < 15) this.out.byte((size << 4) | elementType);
    else {
      this.out.byte(0xf0 | elementType);
      this.out.varint(size);
    }
  }
}

// ─── Parquet ────────────────────────────────────────────────────────────────────────────────────

const TYPE_DOUBLE = 5;
const TYPE_BYTE_ARRAY = 6;
const ENCODING_PLAIN = 0;
const ENCODING_RLE = 3;
const CODEC_UNCOMPRESSED = 0;
const REQUIRED = 0;
const CONVERTED_UTF8 = 0;

function encodePage(column: ParquetColumn, from: number, to: number): Uint8Array {
  if (column.type === "double") {
    const out = new Uint8Array((to - from) * 8);
    const view = new DataView(out.buffer);
    for (let i = from; i < to; i++) {
      const value = column.values[i];
      if (!Number.isFinite(value)) throw new Error(`column “${column.name}”, row ${i}: ${value} is not a finite number`);
      view.setFloat64((i - from) * 8, value, true);
    }
    return out;
  }
  const encoder = new TextEncoder();
  const parts: Uint8Array[] = [];
  let total = 0;
  for (let i = from; i < to; i++) {
    const text = column.values[i];
    if (typeof text !== "string") throw new Error(`column “${column.name}”, row ${i}: a string was expected`);
    const encoded = encoder.encode(text);
    parts.push(encoded);
    total += 4 + encoded.length;
  }
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  let at = 0;
  for (const encoded of parts) {
    view.setUint32(at, encoded.length, true);
    out.set(encoded, at + 4);
    at += 4 + encoded.length;
  }
  return out;
}

function pageHeader(size: number, rows: number): Uint8Array {
  const out = new Bytes();
  const header = new Struct(out);
  header.i32(1, 0); // DATA_PAGE
  header.i32(2, size);
  header.i32(3, size);
  header.struct(5, (page) => {
    page.i32(1, rows);
    page.i32(2, ENCODING_PLAIN);
    page.i32(3, ENCODING_RLE);
    page.i32(4, ENCODING_RLE);
  });
  header.end();
  return out.toUint8Array();
}

/** The Parquet file for these columns. Every column has the same number of rows (at least one). */
export function writeParquet(columns: readonly ParquetColumn[], options: ParquetOptions = {}): Uint8Array {
  if (columns.length === 0) throw new Error("a Parquet file needs at least one column");
  const rows = columns[0].values.length;
  if (rows === 0) throw new Error("a Parquet file needs at least one row");
  const names = new Set<string>();
  for (const column of columns) {
    if (column.values.length !== rows) throw new Error(`column “${column.name}” has ${column.values.length} rows, but “${columns[0].name}” has ${rows}`);
    if (!column.name || names.has(column.name)) throw new Error(`column names must be distinct and not empty (“${column.name}”)`);
    names.add(column.name);
  }
  const groupSize = Math.max(1, Math.floor(options.rowGroupSize ?? PARQUET_ROW_GROUP_SIZE));

  const file = new Bytes();
  file.bytes([0x50, 0x41, 0x52, 0x31]); // PAR1
  interface Chunk {
    column: ParquetColumn;
    offset: number;
    size: number;
    values: number;
  }
  const groups: { rows: number; chunks: Chunk[] }[] = [];
  for (let from = 0; from < rows; from += groupSize) {
    const to = Math.min(rows, from + groupSize);
    const chunks: Chunk[] = [];
    for (const column of columns) {
      const page = encodePage(column, from, to);
      const header = pageHeader(page.length, to - from);
      const offset = file.length;
      file.bytes(header);
      file.bytes(page);
      chunks.push({ column, offset, size: header.length + page.length, values: to - from });
    }
    groups.push({ rows: to - from, chunks });
  }

  const footer = new Bytes();
  const meta = new Struct(footer);
  meta.i32(1, 1); // version
  meta.structs(2, [null, ...columns] as (ParquetColumn | null)[], (item, element) => {
    if (item === null) {
      element.string(4, "schema");
      element.i32(5, columns.length);
      return;
    }
    element.i32(1, item.type === "double" ? TYPE_DOUBLE : TYPE_BYTE_ARRAY);
    element.i32(3, REQUIRED);
    element.string(4, item.name);
    if (item.type === "string") {
      element.i32(6, CONVERTED_UTF8);
      element.struct(10, (logical) => logical.struct(1, () => {})); // LogicalType.STRING
    }
  });
  meta.i64(3, rows);
  meta.structs(4, groups, (group, rowGroup) => {
    rowGroup.structs(1, group.chunks, (chunk, columnChunk) => {
      columnChunk.i64(2, chunk.offset);
      columnChunk.struct(3, (metaData) => {
        metaData.i32(1, chunk.column.type === "double" ? TYPE_DOUBLE : TYPE_BYTE_ARRAY);
        metaData.i32s(2, [ENCODING_PLAIN, ENCODING_RLE]);
        metaData.strings(3, [chunk.column.name]);
        metaData.i32(4, CODEC_UNCOMPRESSED);
        metaData.i64(5, chunk.values);
        metaData.i64(6, chunk.size);
        metaData.i64(7, chunk.size);
        metaData.i64(9, chunk.offset);
      });
    });
    rowGroup.i64(2, group.chunks.reduce((sum, chunk) => sum + chunk.size, 0));
    rowGroup.i64(3, group.rows);
  });
  meta.string(6, CREATED_BY);
  meta.end();

  const footerBytes = footer.toUint8Array();
  file.bytes(footerBytes);
  const length = new Uint8Array(4);
  new DataView(length.buffer).setUint32(0, footerBytes.length, true);
  file.bytes(length);
  file.bytes([0x50, 0x41, 0x52, 0x31]);
  return file.toUint8Array();
}
