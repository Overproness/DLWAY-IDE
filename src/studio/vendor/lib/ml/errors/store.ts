// Keeping an evaluation's per-row predictions, and the analysis worked out from them, in the project's blob store. The evaluation's asset only carries
// the hash, the row count and how rows are keyed (the arrays would bloat the project manifest); the analysis is tied to the predictions it came from
// by `errorAnalysisFor`, so a re-evaluation never shows a stale analysis.

import { getBlobByHash, putBlob, releaseBlob, canUseOpfs } from "@/lib/dataHub/storage/opfs";
import { decodeRowPredictions, encodeRowPredictions } from "./rowPredictions";
import { ERROR_ANALYSIS_VERSION, type ErrorAnalysis } from "./analyze";
import type { RowPredictions } from "./types";

export interface PredictionsRef {
  hash: string;
  rows: number;
  rowsEvaluated: number;
  keyKind: "position" | "id";
}

type Metadata = Record<string, unknown> | undefined;

const toBlob = (bytes: Uint8Array, type: string): Blob => new Blob([bytes.slice().buffer], { type });

/** Stores the predictions and says where. Null (and nothing stored) when the browser has no private storage: the evaluation is still recorded without them. */
export async function putRowPredictions(projectId: string, p: RowPredictions, previousHash?: string): Promise<PredictionsRef | null> {
  if (!canUseOpfs()) return null;
  try {
    const stored = await putBlob(projectId, toBlob(encodeRowPredictions(p), "application/octet-stream"));
    if (previousHash && previousHash !== stored.hash) await releaseBlob(projectId, previousHash).catch(() => {});
    return { hash: stored.hash, rows: p.keys.length, rowsEvaluated: p.rowsEvaluated, keyKind: p.keyKind };
  } catch {
    return null;
  }
}

/** The evaluation asset's metadata fields that say where its predictions are. */
export function predictionsMetadata(ref: PredictionsRef): Record<string, unknown> {
  return { predictionsHash: ref.hash, predictionRows: ref.rows, predictionRowsEvaluated: ref.rowsEvaluated, rowKey: ref.keyKind };
}

export function predictionsHashOf(metadata: Metadata): string | null {
  const hash = metadata?.predictionsHash;
  return typeof hash === "string" && hash ? hash : null;
}

/** The predictions an evaluation kept, or null when it kept none (an evaluation from before this existed, or storage was unavailable) or they are gone. */
export async function loadRowPredictions(projectId: string, metadata: Metadata): Promise<RowPredictions | null> {
  const hash = predictionsHashOf(metadata);
  if (!hash) return null;
  const blob = await getBlobByHash(projectId, hash);
  if (!blob) return null;
  return decodeRowPredictions(new Uint8Array(await blob.arrayBuffer()));
}

/** Stores an analysis as JSON; the returned metadata fields tie it to the predictions it was computed from. */
export async function putErrorAnalysis(projectId: string, analysis: ErrorAnalysis, predictionsHash: string, previousHash?: string): Promise<Record<string, unknown> | null> {
  if (!canUseOpfs()) return null;
  try {
    const stored = await putBlob(projectId, new Blob([JSON.stringify(analysis)], { type: "application/json" }));
    if (previousHash && previousHash !== stored.hash) await releaseBlob(projectId, previousHash).catch(() => {});
    return { errorAnalysisHash: stored.hash, errorAnalysisFor: predictionsHash, errorAnalysisVersion: ERROR_ANALYSIS_VERSION };
  } catch {
    return null;
  }
}

/** The analysis kept with an evaluation, when it is current: it was made from these predictions by this version of the analysis. */
export async function loadErrorAnalysis(projectId: string, metadata: Metadata): Promise<ErrorAnalysis | null> {
  const hash = metadata?.errorAnalysisHash;
  if (typeof hash !== "string" || !hash) return null;
  if (metadata?.errorAnalysisFor !== predictionsHashOf(metadata) || metadata?.errorAnalysisVersion !== ERROR_ANALYSIS_VERSION) return null;
  const blob = await getBlobByHash(projectId, hash);
  if (!blob) return null;
  try {
    const parsed = JSON.parse(await blob.text()) as ErrorAnalysis;
    return parsed.version === ERROR_ANALYSIS_VERSION ? parsed : null;
  } catch {
    return null;
  }
}
