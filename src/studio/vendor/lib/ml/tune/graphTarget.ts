// What a graph in Model Builder predicts, read the way training reads it, so a search scores the same thing the model is trained on.

import type { BuilderNodeData } from "@/components/studio/builder/types";
import type { DatasetMLSchema } from "@/lib/dataHub/schema/mlSchema";

interface DatasetLike {
  headers: readonly string[];
  modelMeta?: { targetColumns?: string[] };
  mlSchema?: DatasetMLSchema;
}

/** The column to predict: an Output node's choice, else the data's own (PrepFlow's or the Schema Editor's), else the last column, which is what a
 *  classical script falls back to. Never the `split` column. */
export function tuneTarget(nodes: readonly BuilderNodeData[], dataset: DatasetLike): string | null {
  const headers = dataset.headers.filter((h) => h !== "split");
  const fromOutput = nodes
    .filter((n) => n.type === "output")
    .map((n) => String(n.config?.targetColumn ?? "").trim())
    .find((c) => c.length > 0 && headers.includes(c));
  if (fromOutput) return fromOutput;
  const fromMeta = dataset.modelMeta?.targetColumns?.find((c) => headers.includes(c));
  if (fromMeta) return fromMeta;
  const fromSchema = dataset.mlSchema?.roles?.find((r) => r.role === "target" && headers.includes(r.name))?.name;
  return fromSchema ?? headers[headers.length - 1] ?? null;
}

/** Whether an algorithm node predicts a number or a class. */
export function taskOfNode(node: Pick<BuilderNodeData, "type" | "config">): "classification" | "regression" {
  if (node.type === "linear_regression") return "regression";
  if ((node.type === "random_forest" || node.type === "gradient_boosting") && String(node.config.taskType ?? "classification") === "regression") return "regression";
  return "classification";
}
