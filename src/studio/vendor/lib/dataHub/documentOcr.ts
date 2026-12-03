// "Read the text with OCR" in Data Hub (OCR plan P4). A PDF dataset's scanned pages are read on this device into a new version of the dataset (the PDF itself is kept as it was; only its table
// of pages changes). Pictures are read into a new text dataset beside them. Same engine and languages as Research.

import { toCsvText } from "@/lib/ml/csvText";
import { readOcrPreferences } from "@/lib/research/ocrPreferences";
import type { DataHubCell } from "./types";
import type { ParsedTable } from "./parse/documentRows";
import { CONFIDENCE_COLUMN, pagesToRead, readPictures, readScannedRows, type OcrTableDeps, type OcrTableResult } from "./parse/ocr/tableOcr";
import { getBlobByHash, putBlob } from "./storage/opfs";
import { useDatasetStore } from "./store/datasetStore";
import { useJobStore } from "@/lib/jobs/jobStore";
import type { JobContext } from "@/lib/jobs/types";
import type { Dataset, DatasetAsset, DatasetVersion } from "./model/types";

const PICTURE_NAME = /\.(png|jpe?g|webp|bmp|gif|avif|tiff?|heic|heif)$/i;

export type OcrOffer = { kind: "pdf"; pages: number } | { kind: "pictures"; count: number } | null;

const isPicture = (asset: DatasetAsset) => asset.kind === "file" && !!asset.blob && PICTURE_NAME.test(asset.name);

async function parsedTableOf(projectId: string, asset: DatasetAsset): Promise<ParsedTable | null> {
  if (!asset.parsedTable) return null;
  const blob = await getBlobByHash(projectId, asset.parsedTable.hash);
  if (!blob) return null;
  const table = JSON.parse(await blob.text()) as Partial<ParsedTable>;
  return Array.isArray(table.headers) && Array.isArray(table.rows) ? (table as ParsedTable) : null;
}

/** What OCR could read in this version: a PDF's scanned pages, or its pictures. */
export async function ocrOffer(projectId: string, version: DatasetVersion): Promise<OcrOffer> {
  const assets = await useDatasetStore.getState().listAllAssets(version.treeId);
  const primary = assets.find((asset) => asset.path === version.primaryAssetPath);
  if (primary && (primary.formatId === "pdf" || /\.pdf$/i.test(primary.name))) {
    const table = await parsedTableOf(projectId, primary);
    const pages = table ? pagesToRead(table).length : 0;
    return pages ? { kind: "pdf", pages } : null;
  }
  const pictures = assets.filter(isPicture).length;
  return pictures ? { kind: "pictures", count: pictures } : null;
}

export interface DocumentOcrOptions {
  signal?: AbortSignal;
  onProgress?: (done: number, total: number) => void;
  /** For tests. */
  deps?: Partial<Pick<OcrTableDeps, "createEngine" | "openRenderer" | "turnPicture">>;
}

function depsFor(options: DocumentOcrOptions): OcrTableDeps {
  const languages = readOcrPreferences().languages;
  return {
    createEngine: options.deps?.createEngine ?? (async (workers) => (await import("./parse/ocr/tesseractEngine")).createTesseractEngine({ languages, workers, signal: options.signal })),
    openRenderer: options.deps?.openRenderer ?? (async (pdf) => (await import("./parse/ocr/renderPage")).openPageRenderer(pdf)),
    signal: options.signal,
    onProgress: options.onProgress,
    ...(options.deps?.turnPicture ? { turnPicture: options.deps.turnPicture } : {}),
  };
}

function currentVersion(datasetId: string): { dataset: Dataset; version: DatasetVersion } {
  const { datasets, versions } = useDatasetStore.getState();
  const dataset = datasets[datasetId];
  const version = dataset ? versions[dataset.currentVersionId] : undefined;
  if (!dataset || !version) throw new Error("This dataset is no longer here.");
  return { dataset, version };
}

/** Reads a PDF dataset's scanned pages into a new version of it. */
export async function readPdfPagesIntoVersion(projectId: string, datasetId: string, options: DocumentOcrOptions = {}): Promise<OcrTableResult> {
  const { dataset, version } = currentVersion(datasetId);
  const store = useDatasetStore.getState();
  const assets = await store.listAllAssets(version.treeId);
  const primary = assets.find((asset) => asset.path === version.primaryAssetPath);
  const table = primary ? await parsedTableOf(projectId, primary) : null;
  if (!primary?.blob || !table) throw new Error("The PDF of this dataset is not stored in this browser. Add it again.");
  const pdf = await getBlobByHash(projectId, primary.blob.hash);
  if (!pdf) throw new Error("The PDF of this dataset is no longer in this browser's storage. Add it again.");
  const result = await readScannedRows(await pdf.arrayBuffer(), table, depsFor(options));
  if (!result.read) throw new Error(result.failed.length ? `OCR could not read ${result.failed.join(", ")}.` : "There were no scanned pages to read.");
  // another change while OCR ran would be undone by writing this version on top
  if (useDatasetStore.getState().datasets[datasetId]?.currentVersionId !== version.id) throw new Error(`${dataset.name} changed while OCR was reading it, so nothing was saved. Read it again.`);
  const parsed = await putBlob(projectId, new Blob([JSON.stringify(result.table)], { type: "application/json" }));
  const next = assets.map((asset) => (asset.path === primary.path ? { ...asset, parsedTable: { hash: parsed.hash, size: parsed.size, contentType: "application/json" }, parquet: undefined, schema: undefined, headers: result.table.headers, rowCount: result.table.rows.length } : asset));
  await useDatasetStore.getState().addVersion(datasetId, {
    createdBy: "transform",
    label: `Read ${result.read} scanned page${result.read === 1 ? "" : "s"} with OCR`,
    assets: next,
    primaryAssetPath: version.primaryAssetPath,
    stats: { ...version.stats, rowCount: result.table.rows.length, columnCount: result.table.headers.length },
  });
  return result;
}

/** Reads a dataset's pictures into a new text dataset: one row per picture. */
export async function readPicturesIntoDataset(projectId: string, datasetId: string, options: DocumentOcrOptions & { asImage?: (blob: Blob, name: string, page: number) => Promise<Blob>; countPages?: (name: string, bytes: ArrayBuffer) => number } = {}): Promise<{ dataset: Dataset } & OcrTableResult> {
  const { dataset, version } = currentVersion(datasetId);
  const assets = (await useDatasetStore.getState().listAllAssets(version.treeId)).filter(isPicture);
  if (!assets.length) throw new Error("This dataset has no pictures OCR can read (PNG, JPEG, WebP, BMP, GIF, AVIF, TIFF or HEIC).");
  const asImage = options.asImage ?? (async (blob, name, page) => (await import("./parse/ocr/pictureImages")).engineImage(name, blob, page));
  const stored = async (asset: DatasetAsset): Promise<Blob> => {
    const blob = await getBlobByHash(projectId, asset.blob!.hash);
    if (!blob) throw new Error("This picture is no longer in this browser's storage.");
    return new Blob([blob], { type: asset.blob!.contentType || blob.type || `image/${asset.name.split(".").pop()!.toLowerCase().replace("jpg", "jpeg")}` });
  };
  // a TIFF can hold a whole document; each of its pages is a row of its own
  const pictures: { name: string; location?: string; load: () => Promise<Blob> }[] = [];
  for (const asset of assets) {
    let count = 1;
    if (/\.tiff?$/i.test(asset.name)) {
      const countPages = options.countPages ?? (await import("./parse/ocr/pictureImages")).pictureCount;
      count = countPages(asset.name, await (await stored(asset)).arrayBuffer());
    }
    for (let page = 0; page < count; page++) pictures.push({ name: asset.path, ...(count > 1 ? { location: `picture page ${page + 1}` } : {}), load: async () => asImage(await stored(asset), asset.name, page) });
  }
  const result = await readPictures(pictures, depsFor(options));
  if (!result.read) throw new Error("OCR could not read any of the pictures.");
  const name = `${dataset.name.replace(/\.[a-z0-9]+$/i, "")} (text).csv`;
  const csv = await putBlob(projectId, new Blob([toCsvText(result.table.headers, result.table.rows as DataHubCell[][])], { type: "text/csv" }));
  const asset: DatasetAsset = {
    treeId: "",
    path: name,
    parentPath: "",
    name,
    nameLower: name.toLowerCase(),
    kind: "file",
    role: "primary",
    formatId: "csv",
    blob: { hash: csv.hash, size: csv.size, contentType: "text/csv" },
    headers: result.table.headers,
    rowCount: result.table.rows.length,
    addedAt: Date.now(),
  };
  const created = await useDatasetStore.getState().addDataset({
    name,
    kind: "tabular",
    origin: "data_hub",
    folderPath: dataset.folderPath,
    initialVersion: {
      createdBy: "transform",
      label: `Text of ${dataset.name}, read with OCR`,
      assets: [asset],
      primaryAssetPath: name,
      stats: { fileCount: 1, totalBytes: csv.size, rowCount: result.table.rows.length, columnCount: result.table.headers.length },
    },
  });
  return { dataset: created, ...result };
}

// ---- as a background job --------------------------------------------------------------------------------------------------------------------

export type DatasetOcrKind = "pdf" | "pictures";
export interface DatasetOcrInput {
  module: "datahub";
  datasetId: string;
  kind: DatasetOcrKind;
}

/** Handles an "ocr" job of Data Hub (lib/research/workflow.ts hands them on). */
export async function datasetOcrJob(ctx: JobContext, deps?: DocumentOcrOptions["deps"]): Promise<Record<string, unknown>> {
  const { datasetId, kind } = ctx.job.input as DatasetOcrInput;
  const options: DocumentOcrOptions = { signal: ctx.signal, deps, onProgress: (done, total) => ctx.report({ done, total, unit: "files", stage: "Reading with OCR" }) };
  await useDatasetStore.getState().load(ctx.job.projectId);
  const result = kind === "pdf" ? await readPdfPagesIntoVersion(ctx.job.projectId, datasetId, options) : await readPicturesIntoDataset(ctx.job.projectId, datasetId, options);
  if (result.failed.length) ctx.log("warn", `Not read: ${result.failed.join(", ")}`);
  const newDataset = "dataset" in result ? (result as { dataset: Dataset }).dataset : null;
  return { module: "datahub", datasetId, kind, read: result.read, failed: result.failed, meanConfidence: result.meanConfidence, ...(newDataset ? { newDatasetId: newDataset.id, newDatasetName: newDataset.name } : {}) };
}

/** Starts reading a dataset in the background; one run per dataset at a time. */
export function enqueueDatasetOcr(projectId: string, datasetId: string, kind: DatasetOcrKind, name: string) {
  const existing = Object.values(useJobStore.getState().jobs).find((job) => job.projectId === projectId && job.kind === "ocr" && ["queued", "running"].includes(job.state) && (job.input as Partial<DatasetOcrInput>)?.datasetId === datasetId);
  if (existing) return existing;
  return useJobStore.getState().enqueue({ projectId, kind: "ocr", title: `Data Hub · OCR ${name}`, input: { module: "datahub", datasetId, kind } satisfies DatasetOcrInput });
}

export { CONFIDENCE_COLUMN };
