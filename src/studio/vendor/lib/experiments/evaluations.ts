// What the evaluation records say about each model (M5 §4.1): the figures an Evaluate step or the Model Builder recorded on the test, validation and training rows, named as a classical model's run
// already names them ("testAccuracy", "valMacroF1", and the training rows without a prefix), so one column holds the same figure whichever module made the run.

import type { ProjectAsset } from "@/lib/project-store";

const PREFIX: Record<string, string> = { test: "test", val: "val", train: "" };

const named = (prefix: string, key: string) => (prefix ? `${prefix}${key[0].toUpperCase()}${key.slice(1)}` : key);

/** The figures of one evaluation record, under the names a run uses. A record of one head of a multi-head model ends each name with the head's. */
export function figuresOfEvaluation(metadata: Record<string, unknown>): Record<string, number> {
  const partition = typeof metadata.partition === "string" ? metadata.partition : "";
  if (!(partition in PREFIX)) return {};
  const metrics = (metadata.metrics ?? {}) as { kind?: string; accuracy?: unknown; macro?: { f1?: unknown }; rmse?: unknown; mae?: unknown; r2?: unknown };
  const auc = (metadata.scores as { rocAuc?: { macro?: unknown } } | undefined)?.rocAuc?.macro;
  const values: Record<string, unknown> = metrics.kind === "classification" ? { accuracy: metrics.accuracy, macroF1: metrics.macro?.f1, auc } : metrics.kind === "regression" ? { rmse: metrics.rmse, mae: metrics.mae, r2: metrics.r2 } : {};
  const head = typeof metadata.head === "string" && metadata.head ? `.${metadata.head.replace(/\s+/g, "_")}` : "";
  const out: Record<string, number> = {};
  for (const [key, value] of Object.entries(values)) if (typeof value === "number" && Number.isFinite(value)) out[`${named(PREFIX[partition], key)}${head}`] = value;
  return out;
}

/** Every model's evaluated figures. Of two records of the same model and part, the newer wins. */
export function figuresByModel(assets: readonly ProjectAsset[]): Map<string, Record<string, number>> {
  const out = new Map<string, Record<string, number>>();
  const records = assets.filter((a) => a.type === "evaluationRun" && a.status !== "archived" && typeof a.metadata?.modelAssetId === "string").sort((a, b) => (a.updatedAt ?? 0) - (b.updatedAt ?? 0));
  for (const record of records) {
    const model = record.metadata.modelAssetId as string;
    out.set(model, { ...(out.get(model) ?? {}), ...figuresOfEvaluation(record.metadata) });
  }
  return out;
}
