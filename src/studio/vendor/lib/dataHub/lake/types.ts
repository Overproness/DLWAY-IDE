// Lakehouse tables (Delta Lake and Apache Iceberg): a folder of Parquet data files plus a log or metadata that says which of them make up the table now, and which made it up at any point in the past. Reading one means
// working out that list of files (the snapshot), not reading the log's every row; the rows then come from the Parquet files, in place, by the engine.
export interface LakeColumn {
  name: string;
  /** The type as the table's own schema writes it ("long", "string", "decimal(10,2)", "int"…). */
  type: string;
  /** The name the Parquet files use for it, when the table maps column names (Delta column mapping). */
  physicalName?: string;
  /** The column is a partition column: its value is in the file's path or log entry, not in the file. */
  partition?: boolean;
}

export interface LakeFile {
  /** The path inside the folder, from its root. */
  path: string;
  /** Partition values as the log writes them (text), for a partition column. */
  partition: Record<string, string | null>;
  size?: number;
  rows?: number;
}

export interface LakeCommit {
  version: number;
  /** Milliseconds since 1970 when the commit was made, when the log says. */
  timestamp: number | null;
  operation: string;
  summary?: Record<string, unknown>;
}

export interface LakeTable {
  format: "delta" | "iceberg";
  /** The folder the table lives in, from the root of what was given ("" for the root itself). */
  root: string;
  /** The version (Delta) or snapshot id (Iceberg) this is the state at. */
  version: number;
  latestVersion: number;
  columns: LakeColumn[];
  partitionColumns: string[];
  files: LakeFile[];
  history: LakeCommit[];
  /** Total rows of the files when the log says (null when it does not). */
  rowCount: number | null;
  notes: string[];
}

/** A table the reader cannot read faithfully (row-level deletes, an encryption, a layout it does not know): said in a sentence rather than returning rows that would be wrong. */
export class LakeUnsupportedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LakeUnsupportedError";
  }
}

/** The folder a table is read from: its files by path. */
export interface LakeFolder {
  /** Every file path in the folder, relative to its root, with "/" between parts. */
  paths(): string[];
  /** The bytes of a file. */
  read(path: string): Promise<Uint8Array>;
  /** The file for the engine to read in place, without copying it. */
  file(path: string): Promise<File | Blob>;
}

export type ParquetRows = (bytes: Uint8Array) => Promise<Record<string, unknown>[]>;

export interface ReadLakeOptions {
  /** The state at this version (Delta) or snapshot id (Iceberg). */
  version?: number;
  /** The state at this time (ms since 1970, or an ISO date): the last version committed at or before it. */
  asOf?: number | string;
  /** Reads the rows of a Parquet file; needed for Delta checkpoints. */
  parquetRows?: ParquetRows;
}
