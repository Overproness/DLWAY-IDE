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
  close(): Promise<void>;
}
