// "Apply and compare" for an X-ray fix (M10, §4.3, D5): the design the run used, changed by the fix, is saved as a design of its own and queued to train on the same data version
// with the same seed. The run that comes back says which run it is to be compared with. "Repeat both" queues two more seeds of each side, so the answer is about more than one run.

import { applyGraphFix, trialIds, type FixIds } from "@/components/studio/builder/shapes/fixes";
import type { ModelGraph, TrainingSettings } from "@/components/studio/builder/types";
import type { XrayFix } from "@/lib/xray/rules";
import { annotateRun } from "@/lib/experiments/annotations";
import { seedsFor } from "@/lib/experiments/groups";
import { createModelDesign } from "@/lib/ml/modelDesigns";
import { designOfRun } from "@/lib/ml/runHistory";
import { getAsset, getProjectAssets } from "@/lib/project-store";
import { asSeed, freshSeed } from "@/lib/repro/seed";
import { enqueueTraining } from "@/lib/studio/trainingQueue";

const OPTIMIZERS = new Set(["adam", "adamw", "sgd", "rmsprop"]);

/** The design with the fix made, or null when it cannot be made (the layer is gone, or the setting needs an optimizer the design has none of). */
export function variantOf(graph: ModelGraph, training: TrainingSettings, fix: XrayFix, ids: FixIds = trialIds()): { graph: ModelGraph; training: TrainingSettings } | null {
  if (fix.kind !== "training") {
    const changed = applyGraphFix(graph, fix, ids);
    return changed ? { graph: changed, training } : null;
  }
  if (fix.key === "earlyStoppingEnabled") return { graph, training: { ...training, earlyStoppingEnabled: fix.value as boolean } };
  if (fix.key === "earlyStoppingPatience") return { graph, training: { ...training, earlyStoppingPatience: fix.value as number } };
  const optimizer = graph.nodes.find((n) => OPTIMIZERS.has(n.type) && (fix.key === "learningRate" || n.type === "adamw"));
  if (!optimizer) return null;
  const key = fix.key === "learningRate" ? "lr" : "weight_decay";
  return { graph: { ...graph, nodes: graph.nodes.map((n) => (n.id === optimizer.id ? { ...n, config: { ...n.config, [key]: fix.value as number } } : n)) }, training };
}

interface RunData {
  datasetId: string;
  datasetName: string | null;
  versionId: string;
  versionNumber: number | null;
  seed: number;
  modelName: string;
}

/** What a run was made of, from its record; null when it did not say which data it read. */
function dataOfRun(projectId: string, runId: string): RunData | null {
  const m = getAsset(runId, projectId)?.metadata;
  if (!m) return null;
  const datasetId = typeof m.datasetAssetId === "string" ? m.datasetAssetId : null;
  const versionId = typeof m.dataVersionId === "string" ? m.dataVersionId : null;
  if (!datasetId || !versionId) return null;
  const capsule = m.capsule as { training?: { seed?: unknown }; data?: { name?: string } } | undefined;
  const hyper = (m.hyperparams ?? {}) as { runSeed?: unknown; seed?: unknown };
  return {
    datasetId,
    datasetName: capsule?.data?.name ?? getAsset(datasetId, projectId)?.name ?? null,
    versionId,
    versionNumber: typeof m.datasetVersionNumber === "number" ? m.datasetVersionNumber : null,
    seed: asSeed(capsule?.training?.seed ?? hyper.runSeed ?? hyper.seed ?? m.seed) ?? freshSeed(),
    modelName: typeof m.modelName === "string" && m.modelName ? m.modelName : "Model",
  };
}

function queue(projectId: string, designId: string, name: string, label: string, graph: ModelGraph, training: Record<string, unknown>, data: RunData) {
  return enqueueTraining({
    projectId,
    label,
    modelName: name,
    modelGraphId: designId,
    design: structuredClone({ nodes: graph.nodes, connections: graph.connections, training }) as never,
    datasetId: data.datasetId,
    datasetName: data.datasetName,
    versionId: data.versionId,
    versionNumber: data.versionNumber,
    currentVersionNumber: data.versionNumber,
  });
}

export type Queued = { ok: true; label: string; designId: string } | { ok: false; reason: string };

/** Saves the changed design and queues it to train as the original run did. */
export function applyAndCompare(projectId: string, originalRunId: string, fix: XrayFix): Queued {
  const design = designOfRun(projectId, originalRunId);
  const data = dataOfRun(projectId, originalRunId);
  if (!design || !data) return { ok: false, reason: "The run did not keep its design and data, so it cannot be run again with a change. Train once more, then try the fix." };
  const variant = variantOf(design.graph, design.training, fix);
  if (!variant) return { ok: false, reason: "That change cannot be made to the design the run used." };
  const base = { ...variant.training } as Record<string, unknown>;
  for (const key of ["compareWith", "compareFix", "group", "repeats", "runSeed"]) delete base[key];
  const asset = createModelDesign(projectId, { name: `${data.modelName} + ${fix.label}`.slice(0, 80), from: { graph: variant.graph, training: base as unknown as TrainingSettings }, activate: false });
  if (!asset) return { ok: false, reason: "The changed design could not be saved." };
  const label = `${asset.name}, seed ${data.seed}`;
  queue(projectId, asset.id, asset.name, label, variant.graph, { ...base, modelName: asset.name, runSeed: data.seed, compareWith: originalRunId, compareFix: fix.label }, data);
  return { ok: true, label, designId: asset.id };
}

/** The same design, data and settings `more` times with new seeds, grouped with the run (M5, §4.3). The seeds count up from the largest the group already has, so none is repeated. */
export function repeatRun(projectId: string, runId: string, more = 3): { ok: true; queued: number; seeds: number[] } | { ok: false; reason: string } {
  const design = designOfRun(projectId, runId);
  const data = dataOfRun(projectId, runId);
  const run = getAsset(runId, projectId);
  if (!design || !data || !run) return { ok: false, reason: "The run did not keep its design and data, so it cannot be repeated. Train once more with Runs set to 3 or 5." };
  const group = typeof run.metadata.group === "string" && run.metadata.group ? run.metadata.group : (design.training as { group?: string }).group ?? `repeat-${runId}`;
  const siblings = getProjectAssets(projectId).filter((a) => a.type === "trainingRun" && (a.metadata.group === group || (a.metadata.hyperparams as { group?: unknown } | undefined)?.group === group));
  const taken = [data.seed, ...siblings.map((a) => asSeed((a.metadata.hyperparams as { runSeed?: unknown } | undefined)?.runSeed)).filter((s): s is number => s !== undefined)];
  const seeds = seedsFor(Math.max(...taken), more + 1).slice(1);
  annotateRun(projectId, runId, { group });
  const base = { ...design.training } as Record<string, unknown>;
  for (const key of ["compareWith", "compareFix"]) delete base[key];
  for (const seed of seeds) queue(projectId, (run.metadata.modelGraphId as string | undefined) ?? "", data.modelName, `${data.modelName}, seed ${seed}`, design.graph, { ...base, runSeed: seed, group, repeats: taken.length + more }, data);
  return { ok: true, queued: seeds.length, seeds };
}

/** Two more seeds of each side, grouped, so the two designs can be compared over three runs each. */
export function repeatBoth(projectId: string, originalRunId: string, variantRunId: string, repeats = 3): { ok: true; queued: number } | { ok: false; reason: string } {
  const sides = [originalRunId, variantRunId].map((runId) => ({ runId, design: designOfRun(projectId, runId), data: dataOfRun(projectId, runId), graphId: getAsset(runId, projectId)?.metadata?.modelGraphId as string | undefined }));
  if (sides.some((side) => !side.design || !side.data)) return { ok: false, reason: "A run did not keep its design and data." };
  const seeds = seedsFor(sides[0].data!.seed, repeats).slice(1);
  let queued = 0;
  for (const side of sides) {
    const metadata = getAsset(side.runId, projectId)!.metadata;
    const group = typeof metadata.group === "string" && metadata.group ? metadata.group : `compare-${side.runId}`;
    annotateRun(projectId, side.runId, { group });
    const base = { ...side.design!.training } as Record<string, unknown>;
    for (const key of ["compareWith", "compareFix"]) delete base[key];
    for (const seed of seeds) {
      queue(projectId, side.graphId ?? "", side.data!.modelName, `${side.data!.modelName}, seed ${seed}`, side.design!.graph, { ...base, runSeed: seed, group, repeats }, side.data!);
      queued++;
    }
  }
  return { ok: true, queued };
}
