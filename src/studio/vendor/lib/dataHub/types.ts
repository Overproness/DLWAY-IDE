import type { DatabaseDatasetBinding, TableRef } from "@/lib/database/types";
import type { DatasetSchema } from "@/lib/ml/preprocessing/columnSchema";
import type { DatasetMLSchema } from "./schema/mlSchema";

/** What a preview/downstream consumer should render for this dataset. Defaults to "tabular" for back-compat. */
export type DatasetKind = "tabular" | "document" | "manifest" | "tensor" | "geo";

export type DataHubCell = string | number | boolean | null;

export interface ParsedDataset {
  headers: string[];
  rows: DataHubCell[][];
}

export interface SharedDataset extends ParsedDataset {
  name: string;
  records: Record<string, DataHubCell>[];
}

export interface LoadedFile {
  id: string;
  name: string;
  file: File;
  folder?: string;
  parsed?: ParsedDataset;
  size?: number;
  text?: string;
  /** Registry format id (e.g. "tiff", "pickle") as detected at import time — preserved
   * even when `type` collapses to the generic "binary" bucket, so the preview can still
   * show format-specific info instead of a one-size-fits-all fallback. */
  formatId?: string;
  type:
    | "csv"
    | "tsv"
    | "psv"
    | "jsonl"
    | "xml"
    | "json"
    | "txt"
    | "xlsx"
    | "parquet"
    | "arrow"
    | "avro"
    | "sqlite"
    | "pdf"
    | "docx"
    | "rtf"
    | "srt"
    | "vtt"
    | "markdown"
    | "html"
    | "epub"
    | "image"
    | "tiff"
    | "heic"
    | "coco"
    | "voc"
    | "yolo"
    | "labelme"
    | "audio"
    | "video"
    | "geojson"
    | "topojson"
    | "kml"
    | "kmz"
    | "hdf5"
    | "netcdf"
    | "stata"
    | "sas"
    | "spss"
    | "mat"
    | "orc"
    | "npy"
    | "npz"
    | "safetensors"
    | "onnx"
    | "tfrecord"
    | "ply"
    | "obj"
    | "stl"
    | "gltf"
    | "glb"
    | "nifti"
    | "dicom"
    | "binary"
    | "database";
  databaseBinding?: DatabaseDatasetBinding;
  databaseToken?: string;
  // Cursor support
  cursorBacked?: boolean;
  blobKey?: string;
  rowIndexKey?: string;
  rowIndex?: RowIndex;
}

// ─── DataSource (discriminated union) ───────────────────────────────────────

interface BaseDataSourceFields {
  id: string;
  name: string;
  /** The Data Hub dataset version this source was built from (set by datasetToDataSource). Lets a
   *  consumer that caches the loaded rows — the Dashboard — notice that a newer version exists. */
  versionId?: string;
  folderPath?: string;
  format?: string;
  /** Registry format id (e.g. "csv", "json"); absent on sources created before the format registry. */
  formatId?: string;
  /** Drives which preview/downstream affordances apply. Absent means "tabular" (back-compat). */
  kind?: DatasetKind;
  blobKey?: string;
  rowIndexKey?: string;
  sourceKind?: "file" | "databaseQuery";
  connectionId?: string;
  serverDatasetId?: string;
  tableRef?: TableRef;
  queryBacked?: boolean;
  rowCountEstimate?: number | null;
  databaseToken?: string;
  size?: number;
  addedAt: number;
  /** A table the app builds from the project's own records (the model results), rebuilt as they change: read-only, never stored, and not a Data
   *  Hub dataset. */
  live?: boolean;
  inferredSchema?: DatasetSchema;
  /** Absent/undefined means "data_hub" (back-compat: sources created before this field existed). */
  origin?: "data_hub" | "preprocessing_output" | "kaggle_import";
  /** Set when `origin` is "kaggle_import" — provenance for a UI badge and the "check for updates"
   *  comparison (lib/dataHub/kaggleSync.ts); not used for behavior (a Kaggle import is a one-shot
   *  static download, handled identically to an uploaded file everywhere else). */
  kaggleRef?: {
    ownerSlug: string;
    datasetSlug: string;
    fileName?: string;
    importedAt: number;
    versionNumber?: number | null;
    upstreamLastUpdated?: string | null;
    licenseName?: string | null;
  };
  /**
   * Set when the dataset was also mirrored to the project's real disk folder (in addition to
   * OPFS, which remains the authoritative store reads go through) — see
   * DATASET_DISK_PERSIST_THRESHOLD_BYTES in lib/dataHub/materialize.ts. Path is relative to the
   * project root, e.g. ".dlway/datasets/<projectId>/<id>.json".
   */
  diskPath?: string;
  /**
   * Model-relevant metadata carried through from PrepFlow (via materialize.ts) — target column(s)
   * picked in PrepFlow's toolbar, and a deterministic image input shape from an Image Resize step,
   * if either was set. Model Builder reads this to pre-populate Output node(s) and infer input
   * shape instead of guessing from raw row data. Absent for datasets ingested directly in Data Hub.
   */
  modelMeta?: {
    targetColumns?: string[];
    imageShape?: [number, number, number];
  };
  /** The Schema Editor's saved ML column roles (lib/dataHub/schema/mlSchema.ts), carried through
   *  from Dataset.mlSchema — see that field's own doc comment. Model Builder reads this to filter
   *  which columns are real training features (excluding id/timestamp/group/ignore/unresolved)
   *  and to suggest a default target column ahead of the historical "last column" convention.
   *  Absent for a dataset whose Schema Editor was never opened/saved. */
  mlSchema?: DatasetMLSchema;
}

/** Full row index stored alongside cursor datasets — one byte offset per row. */
export interface RowIndex {
  offsets: number[];
  /** Data rows. Older indices omitted headerRows and counted physical rows. */
  totalRows: number;
  headerRows?: 0 | 1;
  delimiter?: string;
}

export const INLINE_THRESHOLD_BYTES = 2 * 1024 * 1024; // 2 MB

export interface InlineDataSource extends BaseDataSourceFields {
  access: "inline";
  headers: string[];
  rows: DataHubCell[][];
  records: Record<string, DataHubCell>[];
  /** Optional convenience copy – mirrors headers + rows */
  parsed?: ParsedDataset;
  /**
   * Set when the full dataset was too large to persist inline in the project
   * manifest (see INLINE_MANIFEST_CAP_BYTES). `rows`/`records` hold only a
   * preview; the full data lives in OPFS under this key and is lazily
   * rehydrated back into the in-memory registry after project load.
   */
  inlineSpillKey?: string;
}

export interface CursorDataSource extends BaseDataSourceFields {
  access: "cursor";
  headers: string[];
  blobKey: string;
  rowIndex: RowIndex;
  totalRows: number;
  /** A dataset too large to hold in the page that has no line index (a Parquet file, a table the engine wrote): read through the data engine, a window of rows at a
   *  time (lib/dataHub/cursor.ts openEngineCursor). Its `rowIndex` has no offsets. */
  engineRead?: boolean;
  // rows / records intentionally absent – must go through openCursor()
}

export type DataSource = InlineDataSource | CursorDataSource;

export interface DataRegistry {
  sources: DataSource[];
  activeId: string | null;
}
