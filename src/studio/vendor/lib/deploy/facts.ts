// What the project recorded about how a model was made, gathered for the model card and the checks. Reads the model's asset, the training
// run that made it and the dataset it was trained on; any of them may be missing (a model from an older version, a model that was imported).

import { getAsset } from "@/lib/project-store";
import type { CardFacts, Provenance } from "./card";
import { nativeTrainingLine } from "./native";
import { VERDICT_LABEL, type Verdict } from "@/lib/repro/verify/verdict";
import { verificationsOf } from "@/lib/repro/verify/record";
import { explanationAssetId, summaryOf } from "@/lib/ml/explain/summary";
import { IMAGE_METHOD_LABEL, type ImageMethod } from "@/lib/ml/explain/image/labels";

const num = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) ? value : undefined);

/** The run's own record of how reliable it is, as far as it kept one. Read without parsing the whole capsule: its hash and seed are all the card says. */
export function gatherProvenance(runMeta: Record<string, unknown>): Provenance | undefined {
  const out: Provenance = {};
  const native = nativeTrainingLine(runMeta);
  if (native) out.native = native;
  const capsule = runMeta.capsule as { hash?: unknown; training?: { seed?: unknown; seeded?: unknown } } | undefined;
  if (capsule && typeof capsule.hash === "string" && /^sha256:[0-9a-f]{64}$/.test(capsule.hash)) {
    out.capsule = { hash: capsule.hash, seed: num(capsule.training?.seed) ?? null, seeded: capsule.training?.seeded === true };
  }
  // the newest time it was judged: a verification that could not run says nothing about the run, so it is passed over
  const judged = verificationsOf(runMeta).filter((v) => v.verdict in VERDICT_LABEL && v.verdict !== "could-not-run");
  const latest = judged[judged.length - 1];
  if (latest) out.verification = { verdict: VERDICT_LABEL[latest.verdict as Verdict], summary: String(latest.summary ?? ""), at: num(latest.at) ?? 0 };
  const design = runMeta.design as { training?: { integrity?: { score?: unknown; band?: unknown; blocking?: unknown; trainedAnyway?: unknown } } } | undefined;
  const integrity = design?.training?.integrity;
  if (integrity && num(integrity.score) !== undefined && typeof integrity.band === "string") {
    out.integrity = { score: num(integrity.score) as number, band: integrity.band, blocking: Array.isArray(integrity.blocking) ? integrity.blocking.length : 0, trainedAnyway: integrity.trainedAnyway === true };
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** A model made from a Research run says what it reproduces. */
function withResearch(provenance: Provenance | undefined, meta: Record<string, unknown>): Provenance | undefined {
  const line = (meta.research as { line?: unknown } | undefined)?.line;
  return typeof line === "string" && line ? { ...provenance, research: line } : provenance;
}

/** The top features of the model's saved explanation, and how its picture maps fared in the randomisation check: only what was recorded. */
export function reliesOnLines(explanation: ReturnType<typeof summaryOf>, imageExplanations: unknown): string[] {
  const lines: string[] = [];
  const share = (list: { feature: string; value: number }[]) => list.filter((f) => f.value > 0).slice(0, 5).map((f) => `${f.feature} (${Number(f.value.toPrecision(3))})`);
  if (explanation?.shap?.impacts.length) {
    const top = share([...explanation.shap.impacts].sort((a, b) => b.impact - a.impact).map((f) => ({ feature: f.feature, value: f.impact })));
    if (top.length) lines.push(`**By SHAP** (mean size of each feature's effect on ${explanation.shap.target}, over ${explanation.shap.rowsExplained} rows): ${top.join(", ")}`);
  }
  if (explanation?.permutation?.features.length) {
    const top = share([...explanation.permutation.features].sort((a, b) => b.mean - a.mean).map((f) => ({ feature: f.feature, value: f.mean })));
    if (top.length) lines.push(`**By shuffling** (how far ${explanation.permutation.metric} falls when a feature is mixed up, over ${explanation.permutation.rows} rows): ${top.join(", ")}`);
  }
  const latest = Array.isArray(imageExplanations) ? (imageExplanations[0] as { sanity?: { method: ImageMethod; passed: boolean }[] } | undefined) : undefined;
  if (latest?.sanity?.length) lines.push(`**Picture explanations, randomisation check:** ${latest.sanity.map((s) => `${IMAGE_METHOD_LABEL[s.method] ?? s.method} ${s.passed ? "passed" : "failed"}`).join(", ")}`);
  return lines;
}

export function gatherCardFacts(projectId: string, modelAssetId: string): CardFacts {
  const model = getAsset(modelAssetId, projectId);
  if (!model) return {};
  const meta = model.metadata ?? {};
  const run = typeof meta.trainingRunId === "string" ? getAsset(meta.trainingRunId, projectId) : undefined;
  const dataset = typeof meta.datasetAssetId === "string" ? getAsset(meta.datasetAssetId, projectId) : undefined;
  const runMeta = run?.metadata ?? {};
  const ranAt = num(runMeta.ranAt);
  const metrics = runMeta.metrics as { loss?: number; accuracy?: number; valLoss?: number; valAccuracy?: number } | undefined;
  return {
    trainedOn: dataset?.name,
    datasetVersion: num(meta.datasetVersionNumber) ?? num(runMeta.datasetVersionNumber),
    targetColumn: typeof meta.targetColumn === "string" ? meta.targetColumn : undefined,
    epochs: num(runMeta.epochsCompleted),
    trainedAt: ranAt,
    metrics,
    provenance: withResearch(gatherProvenance(runMeta), meta),
    reliesOn: reliesOnLines(summaryOf(getAsset(explanationAssetId(modelAssetId), projectId)), meta.imageExplanations),
  };
}
