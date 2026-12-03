// How a Dataset is presented across the DataHub screens: its modality (the design's
// Tabular / Images / Text / Audio / Archives filter chips), its 2-letter type badge, its
// "rows / files" shape label, and its source pill.
//
// DatasetKind alone can't answer "is this images or audio" — a folder of JPEGs and a folder of
// WAVs are both kind "manifest" — so modality also looks at the primary file's extension and at
// the Structure Manager's applied layout template, both real stored facts.

import type { Dataset, DatasetVersion } from "@/lib/dataHub/model/types";
import { formatBytes, formatCompact } from "./format";

export type Modality = "tabular" | "images" | "text" | "audio" | "archives" | "files" | "geo";

export const MODALITY_FILTERS: { id: Modality; label: string }[] = [
  { id: "tabular", label: "Tabular" },
  { id: "images", label: "Images" },
  { id: "text", label: "Text" },
  { id: "audio", label: "Audio" },
  { id: "archives", label: "Archives" },
];

export const MODALITY_LABEL: Record<Modality, string> = {
  tabular: "tabular",
  images: "images",
  text: "text",
  audio: "audio",
  archives: "archive",
  files: "files",
  geo: "geo",
};

export const MODALITY_BADGE: Record<Modality, string> = {
  tabular: "TB",
  images: "IM",
  text: "TX",
  audio: "AU",
  archives: "AR",
  files: "FS",
  geo: "GE",
};

const IMAGE_EXT = /\.(jpe?g|png|gif|bmp|webp|tiff?|heic|avif)$/i;
const AUDIO_EXT = /\.(wav|mp3|flac|ogg|m4a|aac|opus)$/i;
const ARCHIVE_EXT = /\.(zip|tar|gz|tgz|bz2|xz|rar|7z)$/i;
const TEXT_EXT = /\.(txt|md|jsonl|ndjson|pdf|docx?|html?|rtf)$/i;
const IMAGE_TEMPLATES = new Set(["coco", "yolo", "voc", "imagefolder", "image-folder"]);

export function modalityOf(dataset: Dataset, version: DatasetVersion | undefined): Modality {
  const path = version?.primaryAssetPath ?? "";
  if (ARCHIVE_EXT.test(path)) return "archives";
  if (IMAGE_EXT.test(path)) return "images";
  if (AUDIO_EXT.test(path)) return "audio";
  if (dataset.kind === "tabular") return "tabular";
  if (dataset.kind === "document" || TEXT_EXT.test(path)) return "text";
  if (dataset.kind === "geo") return "geo";
  const template = dataset.structureMapping?.templateId?.toLowerCase();
  if (template && IMAGE_TEMPLATES.has(template)) return "images";
  if (dataset.kind === "tensor") return "images";
  return "files";
}

export const ORIGIN_LABEL: Record<Dataset["origin"], string> = {
  data_hub: "upload",
  kaggle_import: "kaggle",
  huggingface: "hugging face",
  cloud_storage: "cloud bucket",
  cloud_drive: "cloud drive",
  database: "database",
  transform: "transform",
  preprocessing_output: "prepflow",
};

/** "1.2M × 48", "8,120 files", "—". */
export function shapeLabel(version: DatasetVersion | undefined): string {
  if (!version) return "-";
  const { rowCount, columnCount, fileCount } = version.stats;
  if (rowCount != null) return columnCount != null ? `${formatCompact(rowCount)} × ${columnCount}` : `${formatCompact(rowCount)} rows`;
  if (fileCount > 1 || version.primaryAssetPath == null) return `${fileCount.toLocaleString()} file${fileCount === 1 ? "" : "s"}`;
  return "-";
}

/** What the SIZE of a dataset's row means, for its tooltip. The size is that of the CURRENT version as it is stored, which is not the size of the file that was uploaded: a version made by
 *  Transform, Splits, PrepFlow or a pipeline is saved as compressed Parquet, usually 5 to 10 times smaller than the CSV it came from, with every row and column kept. */
export function sizeHint(version: DatasetVersion | undefined): string {
  if (!version) return "";
  const size = formatBytes(version.stats.totalBytes);
  if (version.createdBy === "import" && version.versionNumber === 1) return `${size}: the file as it was uploaded.`;
  return `${size}: the stored size of the current version (v${version.versionNumber}). Tables saved by Transform, Splits or PrepFlow are compressed Parquet, usually 5 to 10 times smaller than the CSV they came from. No rows or columns are dropped: the counts beside it are the table's own. Versions shows the size of each one.`;
}

/** A dataset with no single primary file is a multi-file tree — the Structure Manager is the only
 *  screen that understands it. */
export function isStructureManaged(version: DatasetVersion | undefined): boolean {
  return !!version && version.primaryAssetPath == null;
}

/** Profile, schema editor and Transform all read a single DuckDB-readable tabular file. */
export function isProfileable(dataset: Dataset, version: DatasetVersion | undefined): boolean {
  return !!version?.primaryAssetPath && dataset.kind === "tabular";
}

/** Quality score used everywhere a single number is shown — share of non-missing cells. */
export function qualityFromProfiles(profiles: { count: number; missing: number }[]): number | null {
  const total = profiles.reduce((sum, p) => sum + p.count, 0);
  const missing = profiles.reduce((sum, p) => sum + p.missing, 0);
  return total > 0 ? Math.round(100 * (1 - missing / total)) : null;
}
