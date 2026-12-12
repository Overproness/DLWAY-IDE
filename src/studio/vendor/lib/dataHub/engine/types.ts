// Heavy-import-free — importable from anywhere without pulling in @duckdb/duckdb-wasm. The
// actual engine lives in duckdb.ts, loaded lazily via index.ts's dynamic import.

export interface EngineColumn {
  name: string;
  /** DuckDB's own type name (e.g. "BIGINT", "VARCHAR", "DOUBLE") — not yet mapped onto
   *  lib/ml/preprocessing/types.ts's ColumnType; callers needing that do it themselves. */
  type: string;
}

/** A single column's lazy accessor — the structural boundary that keeps apache-arrow's own
 *  Table/Vector types out of every file but duckdb.ts. A consumer (e.g. the DataGrid virtualizer)
 *  calls .get(row) only for the ~40x20 cells actually on screen; nothing here forces a full
 *  materialization of the result the way EngineQueryResult.rows does. */
export interface ColumnVector {
  readonly name: string;
  /** DuckDB's own type name, same convention as EngineColumn.type. */
  readonly type: string;
  readonly length: number;
  get(row: number): unknown;
  isNull(row: number): boolean;
}

export interface ArrowPage {
  columns: ColumnVector[];
  rowCount: number;
}

export interface EngineQueryResult {
  columns: EngineColumn[];
  rowCount: number;
  /** Row-major cells, already coerced to JS values (bigint -> number where safe, Date -> ISO
   *  string). Fine for previews/prototyping; a zero-copy Arrow-backed path is a later chunk 5
   *  concern (arrowView.ts), not needed to prove the engine boots and queries correctly. */
  rows: unknown[][];
}

/** A file on the browser's disk that the engine writes and the page reads back without the engine's heap holding it. */
export interface DiskFile {
  /** What to put after `TO` in SQL. */
  sqlName: string;
  /** The file as the engine left it, read from disk by whoever takes the Blob (a slice at a time). Ask after the engine has finished writing. */
  blob(): Promise<Blob>;
  /** Deletes the file; a Blob taken from it stops being readable. Safe to call twice. */
  release(): Promise<void>;
}

export interface EngineHandle {
  query(sql: string): Promise<EngineQueryResult>;
  /** Same query, but the result stays column-oriented and lazy (see ArrowPage) instead of being
   *  fully materialized into row arrays — the no-flatten path for grid rendering. */
  queryArrow(sql: string): Promise<ArrowPage>;
  /** Registers an in-browser File/Blob under `name` so SQL can reference it via read_csv_auto,
   *  read_parquet, etc. Uses BROWSER_FILEREADER — ranged reads, no full materialization. */
  registerFile(name: string, file: File | Blob): Promise<void>;
  /** Registers a file DuckDB reads over HTTP with range requests (e.g. a Parquet file on the
   *  Hugging Face Hub). The host must allow cross-origin range reads. */
  registerFileURL(name: string, url: string): Promise<void>;
  /** Reads back a file DuckDB itself wrote into its virtual FS (e.g. via `COPY ... TO`) —
   *  materializes the whole thing, so only meaningful for output files known to be reasonably
   *  small (see PARQUET_CONVERT_MAX_SOURCE_BYTES in convert.ts). */
  readFile(name: string): Promise<Uint8Array>;
  dropFile(name: string): Promise<void>;
  /** A file the engine can write to the browser's disk instead of to its own memory (`COPY ... TO <sqlName>`), for an output too big for the engine's heap (a file of a few hundred
   *  megabytes through `readFile` runs it out of memory: 100,000,000 rows of two columns failed in the browser, and went through to disk with 1.1 GB of the browser's memory). Null where
   *  the browser has no origin-private file system with synchronous access, and absent on the desktop's native engine, which has no such limit. Ask `engine.diskFile?.(...)`. */
  diskFile?(extension: string): Promise<DiskFile | null>;
  close(): Promise<void>;
}
