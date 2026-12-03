// The model on the canvas, as text a language model can read: the layers in order under their canvas names, their settings, what flows out of each, what is wrong with it, and
// the training settings. Compact on purpose (a small model has a small window): about one line per layer. Module plan M12 §4.3, `builder.describe`.
//
// What the model reads here comes from this computer's canvas and goes only to the model server on this computer (lib/ai/local/client.ts).

import { formatShape, type ShapeReport } from "./shapes";
import { getLayerDef } from "./layerRegistry";
import { layerNames } from "./nodeMeta";
import { topoSort } from "./tfCodeGenerator";
import type { ModelGraph, SharedDataset, TrainingSettings } from "./types";
import type { GraphProblem } from "./validation";

/** Settings that say how weights start or are described, which no request is about. */
const SKIPPED = /init|description|seed/i;
const MAX_LAYERS = 60;
const MAX_PROBLEMS = 8;

export interface DescribeInput {
  graph: ModelGraph;
  modelName?: string;
  problems?: readonly GraphProblem[];
  report?: ShapeReport | null;
  training?: Pick<TrainingSettings, "epochs" | "batchSize">;
  dataset?: SharedDataset | null;
}

export function describeCanvas({ graph, modelName, problems = [], report, training, dataset }: DescribeInput): string {
  const names = layerNames(graph.nodes);
  const ordered = topoSort(graph.nodes, graph.connections);
  // topoSort leaves out layers on a cycle: they are still part of the picture.
  const rest = graph.nodes.filter((n) => !ordered.some((o) => o.id === n.id));
  const all = [...ordered, ...rest];
  const lines: string[] = [`Model${modelName ? ` “${modelName}”` : ""}: ${graph.nodes.length} layer${graph.nodes.length === 1 ? "" : "s"}.`];

  all.slice(0, MAX_LAYERS).forEach((node, index) => {
    const def = getLayerDef(node.type);
    const settings = (def?.fields ?? [])
      .filter((f) => !SKIPPED.test(f.key) && node.config[f.key] !== undefined && node.config[f.key] !== "")
      .map((f) => `${f.key}=${node.config[f.key]}`)
      .join(", ");
    const shape = report?.nodes.get(node.id)?.output;
    const into = graph.connections.filter((c) => c.toNode === node.id).map((c) => names.get(c.fromNode) ?? "?");
    const previous = index > 0 ? names.get(all[index - 1].id) : undefined;
    // Say where a layer's input comes from only when it is not simply the layer above it.
    const from = into.length > 0 && !(into.length === 1 && into[0] === previous) ? ` ← ${into.join(", ")}` : "";
    lines.push(`${index + 1}. ${names.get(node.id) ?? node.type}${settings ? ` (${settings})` : ""}${shape ? ` → ${formatShape(shape)}` : ""}${from}`);
  });
  if (all.length > MAX_LAYERS) lines.push(`… and ${all.length - MAX_LAYERS} more layers.`);

  const shown = problems.filter((p) => p.severity === "error" || p.severity === "warning").slice(0, MAX_PROBLEMS);
  lines.push(shown.length === 0 ? "Problems: none." : `Problems:\n${shown.map((p) => `- ${p.severity}: ${p.message}`).join("\n")}`);
  if (training) lines.push(`Training: ${training.epochs} epochs, batch size ${training.batchSize}.`);
  if (dataset) lines.push(`Dataset: ${dataset.name}, ${dataset.headers.length} columns.`);
  return lines.join("\n");
}
