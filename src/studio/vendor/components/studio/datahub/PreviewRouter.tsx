"use client";

import type { DataHubCell, LoadedFile } from "@/lib/dataHub/types";
import { useDatasetStore } from "@/lib/dataHub/store/datasetStore";
import { TablePreview } from "./TablePreview";
import { RawTextPreview } from "./RawTextPreview";
import { BinaryFilePreview } from "./BinaryFilePreview";

interface PreviewRouterProps {
  file: LoadedFile;
  headers: string[];
  rows: DataHubCell[][];
  formatBytes: (bytes: number) => string;
}

// Every format that normalizes to headers+rows (tabular or the document-row
// shape from Phase 5) renders through the same table grid for now.
const TABLE_PREVIEW_TYPES: LoadedFile["type"][] = [
  "csv",
  "tsv",
  "psv",
  "jsonl",
  "xml",
  "xlsx",
  "parquet",
  "arrow",
  "avro",
  "sqlite",
  "database",
  "pdf",
  "docx",
  "rtf",
  "srt",
  "vtt",
  "markdown",
  "html",
  "epub",
  "image",
  "tiff",
  "heic",
  "coco",
  "voc",
  "yolo",
  "labelme",
  "audio",
  "video",
  "geojson",
  "topojson",
  "kml",
  "kmz",
  "hdf5",
  "netcdf",
  "stata",
  "sas",
  "spss",
  "mat",
  "orc",
  "npy",
  "npz",
  "safetensors",
  "onnx",
  "tfrecord",
  "ply",
  "obj",
  "stl",
  "gltf",
  "glb",
];

/** Switches on the loaded file's type to pick a preview surface. Grows a `kind`-based
 * branch (document reader, thumbnail grid, map, tensor tree) as later tiers land. */
export function PreviewRouter({ file, headers, rows, formatBytes }: PreviewRouterProps) {
  // The formats saved with the dataset's current version (a currency, a percentage) show here as they do in Transform and on dashboards.
  const formats = useDatasetStore((s) => {
    const dataset = s.datasets[file.id];
    return dataset ? s.versions[dataset.currentVersionId]?.columnFormats : undefined;
  });
  if (TABLE_PREVIEW_TYPES.includes(file.type) || (file.type === "json" && file.parsed)) {
    const displayHeaders = headers.length ? headers : (file.parsed?.headers ?? []);
    const displayRows = headers.length ? rows : (file.parsed?.rows ?? []);
    return <TablePreview headers={displayHeaders} rows={displayRows} formats={formats} />;
  }

  if (file.type === "json" || file.type === "txt") {
    return <RawTextPreview text={file.text} />;
  }

  return (
    <BinaryFilePreview
      name={file.name}
      sizeLabel={formatBytes(file.size ?? file.file.size)}
      formatId={file.formatId ?? file.type}
    />
  );
}
