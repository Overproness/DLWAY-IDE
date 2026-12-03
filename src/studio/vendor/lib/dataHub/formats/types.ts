export type FormatCategory =
  | "tabular"
  | "document"
  | "image"
  | "audio"
  | "video"
  | "annotation"
  | "tensor"
  | "geo"
  | "scientific"
  | "archive"
  | "model"
  | "unsupported";

export type DatasetKind = "tabular" | "document" | "manifest" | "tensor" | "geo";

export type ParserLocation = "worker" | "main" | "pyodide" | "server";

export type SizeStrategy =
  | "inline" // parse fully; inline if < INLINE_THRESHOLD_BYTES
  | "line-cursor" // newline-indexable text (CSV/TSV/JSONL): OPFS blob + RowIndex
  | "block-cursor" // internally chunked binary (Parquet row groups, Arrow batches, SQLite pages)
  | "blob-reference"; // media/tensor blobs in OPFS, referenced from manifest rows

export type WorkerCategory = "tabular" | "document" | "media" | "science" | "geo" | "archive";

export interface MagicMatcher {
  /** Byte offset to match at. Negative counts back from end-of-file (needs `tail` bytes at sniff time). */
  offset: number;
  bytes: number[];
  mask?: number[];
}

export interface FormatDescriptor {
  id: string;
  label: string;
  category: FormatCategory;
  datasetKind: DatasetKind;
  extensions: string[];
  mimeTypes: string[];
  magic?: MagicMatcher[];
  /** Generic catch-all matches (plain text, unknown binary) that a content sniff is allowed to override. */
  weakMatch?: boolean;
  /** For a more-specific interpretation of a generic container (e.g. "coco" refines "json") — lets
   * content-sniffing override a confident extension match when the guess is a subtype of it. */
  refines?: string;
  refine?: (
    head: Uint8Array,
    info: { name: string; size: number },
  ) => Promise<string | null> | string | null;
  sizeStrategy: SizeStrategy;
  parserLocation: ParserLocation;
  workerCategory?: WorkerCategory;
  capabilities: { preview: boolean; fullParse: boolean; streaming: boolean };
  configComponent?:
    | "sheet-picker"
    | "table-picker"
    | "record-path"
    | "fixed-width"
    | "chunking"
    | null;
  securityNotes?: string;
  /** SQL-native formats only: given a name already registered against the DuckDB engine (see
   * lib/dataHub/engine), returns a table-producing SQL expression for it (e.g.
   * `read_csv_auto('name')`). Absent for formats DuckDB can't read directly — those still ingest
   * via the worker parser -> Arrow IPC -> registerFileBuffer path instead. */
  duckdbReader?: (registeredFileName: string) => string;
}
