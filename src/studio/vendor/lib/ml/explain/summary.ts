// What a saved explanation's asset carries in its metadata, and how to read it. Kept apart from ./record.ts (which stores files) so the tables a dashboard
// draws can be built from the asset list alone.

import type { ExplainMethod } from "./types";

export interface ExplanationSummary {
  modelAssetId: string;
  modelName: string;
  hash: string;
  size: number;
  savedAt: string;
  shap?: { method: ExplainMethod; exact: boolean; target: string; rowsExplained: number; backgroundRows: number; impacts: { feature: string; impact: number }[] };
  permutation?: { metric: string; baseline: number; rows: number; repeats: number; features: { feature: string; mean: number; std: number }[] };
}

export const explanationAssetId = (modelAssetId: string): string => `explanation-${modelAssetId}`;

/** The explanation asset's summary, read from its metadata; null for an asset that is not one. */
export function summaryOf(asset: { metadata: Record<string, unknown> } | null | undefined): ExplanationSummary | null {
  const meta = asset?.metadata as Partial<ExplanationSummary> | undefined;
  return meta && typeof meta.modelAssetId === "string" && typeof meta.hash === "string" ? (meta as ExplanationSummary) : null;
}
