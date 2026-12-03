// A preprocessing pipeline whose steps were FITTED on the training partition only — the statistics
// (means, vocabularies, encodings) live in `pipeline.fittedStates`. Kept as a content-addressed blob
// in browser storage and registered as a `fittedPreprocessing` asset, so the exact preprocessing a
// model was trained with can be applied again, unchanged, to validation rows, test rows or brand-new
// data. Applying never re-fits: that is what keeps held-out rows from leaking into the statistics.

import { getBlobByHash, putBlob } from "@/lib/dataHub/storage/opfs";
import type { ContentHash } from "@/lib/dataHub/model/types";
import { getAsset, upsertAsset, type ProjectAsset } from "@/lib/project-store";
import type { ColumnType, PreprocessingPipeline } from "./preprocessing/types";

export const FITTED_PREPROCESSING_FORMAT_VERSION = 1 as const;

export interface FittedPreprocessingFile {
  formatVersion: typeof FITTED_PREPROCESSING_FORMAT_VERSION;
  kind: "fittedPreprocessing";
  /** The steps, each with its fitted state in `fittedStates`. */
  pipeline: PreprocessingPipeline;
  /** The columns (name and type) the steps were fitted on — what a dataset must have to be transformed. */
  inputColumns: { name: string; type: ColumnType }[];
  /** The columns the pipeline produces. */
  outputColumns: string[];
  fit: {
    /** Which partition of the data the statistics came from. */
    partition: "train";
    rowsFitted: number;
    sourceVersionId?: string;
    prepFlowAssetId?: string;
    targetColumn?: string;
  };
  fittedAt: string;
}

export function isFittedPreprocessingFile(value: unknown): value is FittedPreprocessingFile {
  if (!value || typeof value !== "object") return false;
  const v = value as Partial<FittedPreprocessingFile>;
  return (
    v.formatVersion === FITTED_PREPROCESSING_FORMAT_VERSION &&
    v.kind === "fittedPreprocessing" &&
    !!v.pipeline &&
    Array.isArray(v.pipeline.steps) &&
    typeof v.pipeline.fittedStates === "object" &&
    Array.isArray(v.inputColumns)
  );
}

export interface SavedFittedPreprocessing {
  hash: ContentHash;
  size: number;
}

export async function saveFittedPreprocessing(projectId: string, file: FittedPreprocessingFile): Promise<SavedFittedPreprocessing> {
  const stored = await putBlob(projectId, new Blob([JSON.stringify(file)], { type: "application/json" }));
  return { hash: stored.hash, size: stored.size };
}

/** Null (never throws) for a missing hash or content that isn't a fitted-preprocessing file. */
export async function loadFittedPreprocessing(projectId: string, hash: ContentHash): Promise<FittedPreprocessingFile | null> {
  const blob = await getBlobByHash(projectId, hash);
  if (!blob) return null;
  try {
    const parsed = JSON.parse(await blob.text());
    return isFittedPreprocessingFile(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export interface RegisterFittedPreprocessingOptions {
  name: string;
  /** Use this id for the asset (registering again with it updates that asset instead of adding another). */
  assetId?: string;
  /** Assets it derives from — the data version it was fitted on, the workflow it came from. */
  inputs?: string[];
  metadata?: Record<string, unknown>;
}

/** Stores the fitted state and registers it as a new asset. */
export async function registerFittedPreprocessing(
  projectId: string,
  file: FittedPreprocessingFile,
  options: RegisterFittedPreprocessingOptions,
): Promise<{ asset: ProjectAsset; hash: ContentHash; size: number } | null> {
  const saved = await saveFittedPreprocessing(projectId, file);
  const asset = upsertAsset(
    {
      ...(options.assetId ? { id: options.assetId } : {}),
      type: "fittedPreprocessing",
      name: options.name,
      status: "ready",
      module: "prepFlow",
      inputs: (options.inputs ?? []).filter((id) => !!getAsset(id, projectId)),
      metadata: {
        storage: "browser",
        hash: saved.hash,
        size: saved.size,
        stepCount: file.pipeline.steps.filter((s) => s.enabled).length,
        rowsFitted: file.fit.rowsFitted,
        inputColumns: file.inputColumns.map((c) => c.name),
        outputColumns: file.outputColumns,
        fittedAt: file.fittedAt,
        ...options.metadata,
      },
    },
    projectId,
  );
  return asset ? { asset, hash: saved.hash, size: saved.size } : null;
}

export function isFittedPreprocessingAsset(asset: ProjectAsset): boolean {
  return asset.type === "fittedPreprocessing" && asset.metadata?.storage === "browser" && typeof asset.metadata?.hash === "string";
}
