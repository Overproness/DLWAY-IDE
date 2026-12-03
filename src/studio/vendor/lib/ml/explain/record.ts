// An explanation kept in the project, as an `explanation` asset: one per model, replaced when the model is explained again. The numbers a dashboard
// needs (each feature's impact) sit in the asset's metadata, so the "Feature impact" table is built without opening anything; the full SHAP rows
// (one value per feature per explained row, up to a thousand rows) live in the project's blob store and are read when the Explain tab is opened.

import { getAsset, upsertAsset, type ProjectAsset } from "@/lib/project-store";
import { getBlobByHash, putBlob } from "@/lib/dataHub/storage/opfs";
import { meanAbsShap, type PermutationResult, type ShapExplanation } from "./types";
import { explanationAssetId, summaryOf, type ExplanationSummary } from "./summary";

export { explanationAssetId, summaryOf, type ExplanationSummary };

export interface ExplanationFile {
  format: "dlway-explanation";
  version: 1;
  shap?: ShapExplanation;
  permutation?: PermutationResult;
}

export function isExplanationFile(value: unknown): value is ExplanationFile {
  return !!value && typeof value === "object" && (value as { format?: unknown }).format === "dlway-explanation" && (value as { version?: unknown }).version === 1;
}

const round = (n: number): number => Math.round(n * 1e6) / 1e6;

/** The full explanation behind an asset; null when it is not one or its stored copy is gone. */
export async function loadExplanation(projectId: string, asset: ProjectAsset | null | undefined): Promise<ExplanationFile | null> {
  const summary = summaryOf(asset);
  if (!summary) return null;
  const blob = await getBlobByHash(projectId, summary.hash);
  if (!blob) return null;
  try {
    const parsed: unknown = JSON.parse(await blob.text());
    return isExplanationFile(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export interface SaveExplanationInput {
  model: { id: string; name: string };
  shap?: ShapExplanation;
  permutation?: PermutationResult;
  /** Assets this derives from (the model, the dataset version). */
  inputs?: string[];
}

/** Stores an explanation and registers (or replaces) the model's explanation asset. Saving SHAP values keeps the model's permutation importance, and
 *  the other way round, so the two can be run one after the other. */
export async function saveExplanation(projectId: string, input: SaveExplanationInput): Promise<ProjectAsset | null> {
  const id = explanationAssetId(input.model.id);
  const previous = await loadExplanation(projectId, getAsset(id, projectId));
  const shap = input.shap ?? previous?.shap;
  const permutation = input.permutation ?? previous?.permutation;
  if (!shap && !permutation) return null;

  const file: ExplanationFile = { format: "dlway-explanation", version: 1, ...(shap ? { shap } : {}), ...(permutation ? { permutation } : {}) };
  const stored = await putBlob(projectId, new Blob([JSON.stringify(file)], { type: "application/json" }));
  const summary: ExplanationSummary = {
    modelAssetId: input.model.id,
    modelName: input.model.name,
    hash: stored.hash,
    size: stored.size,
    savedAt: new Date().toISOString(),
    ...(shap
      ? {
          shap: {
            method: shap.method,
            exact: shap.exact,
            target: shap.target.label,
            rowsExplained: shap.settings.rowsExplained,
            backgroundRows: shap.settings.backgroundRows,
            impacts: meanAbsShap(shap).map((i) => ({ feature: i.feature, impact: round(i.impact) })),
          },
        }
      : {}),
    ...(permutation
      ? {
          permutation: {
            metric: permutation.metric,
            baseline: round(permutation.baseline),
            rows: permutation.settings.rows,
            repeats: permutation.settings.repeats,
            features: permutation.features.map((f) => ({ feature: f.feature, mean: round(f.mean), std: round(f.std) })),
          },
        }
      : {}),
  };
  return upsertAsset(
    {
      id,
      type: "explanation",
      name: `Explanation of ${input.model.name}`,
      status: "ready",
      module: "modelBuilder",
      inputs: [input.model.id, ...(input.inputs ?? [])].filter((value, i, all) => all.indexOf(value) === i),
      metadata: { ...summary },
    },
    projectId,
  );
}
