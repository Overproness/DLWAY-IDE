// A training run the browser finished, written the way a native run is: `dlway/runs/<id>/` with `config.json`, `run.json`, `history.json` and
// `weights.safetensors` (the TF.js weights in the canonical layout). Either app can then list, compare and warm-start from it.
//
// A run is only written into a project that already holds the design and the dataset version it ran on (an export of the design wrote them): the run
// names them by hash, so it has to be able to point at them. Whether the run really is a run of the exported design is checked, not assumed: the canvas it
// was started from must lower to the exported IR (same ops, same parameters, same head, same optimizer) and have the training settings the IR records, and
// the model's weights must be exactly the IR's parameters. Anything else is reported as the reason the run was not kept here, never written wrongly.
//
// This file is pure: the folder, the clock and the Web Studio's records are lib/portable/keepRun.ts.

import { collectOutputHeads } from "@/components/studio/builder/tfCodeGenerator";
import type { BuilderNodeData, Connection, TrainingSettings } from "@/components/studio/builder/types";
import type { ExportedFile } from "./data/exportVersion";
import { WRITER_VERSION } from "./export";
import { canonicalJson, sha256 } from "./hash";
import { lowerGraph } from "./ir/fromBuilderGraph";
import { asSeed } from "@/lib/repro/seed";
import { PROJECT_FORMAT_VERSION, irSchema, runConfigSchema, runSchema, type Ir, type Project } from "./schema";
import { tfjsToCanonical, type TfjsWeights } from "./weights/convert";
import { writeSafetensors } from "./weights/safetensors";

export interface BrowserRunEpoch {
  epoch: number;
  totalEpochs?: number;
  loss: number;
  accuracy?: number;
  valLoss?: number;
  valAccuracy?: number;
}

export interface BrowserRunInput {
  /** The project's index, as it is now. */
  index: Project;
  /** The exported design's `ir.json`, read from the folder. */
  ir: unknown;
  /** The design the run was started from, copied when it started. */
  snapshot: { id: string; nodes: BuilderNodeData[]; connections: Connection[]; training: Partial<TrainingSettings> };
  /** The dataset version the run read, when the run says which. */
  datasetVersionId: string | null;
  /** The weights of the model the run produced. */
  weights: TfjsWeights;
  epochs: readonly BrowserRunEpoch[];
  startedAt: number | null;
  finishedAt: number;
  /** For a deterministic id and timestamps in tests. */
  runId?: string;
}

export type BrowserRunResult = { ok: true; runId: string; path: string; files: ExportedFile[]; project: Project } | { ok: false; reason: string };

const encode = (text: string) => new TextEncoder().encode(text);
const json = (value: unknown) => encode(JSON.stringify(value, null, 2) + "\n");
const same = (a: unknown, b: unknown) => canonicalJson(a) === canonicalJson(b);

/** What differs between the canvas a run started from and the IR that was exported: empty when it is the same design with the same settings. */
export function designProblems(snapshot: BrowserRunInput["snapshot"], ir: Ir): string[] {
  const problems: string[] = [];
  const lowered = lowerGraph({ nodes: snapshot.nodes, connections: snapshot.connections });
  if (!lowered.ok || !lowered.input) {
    problems.push("the design the run started from is not portable any more");
    return problems;
  }
  if (!same(lowered.input, ir.input) || !same(lowered.ops, ir.ops) || !same(lowered.parameters, ir.parameters)) problems.push("the layers changed since the project was exported");
  if (!same(lowered.optimizer, ir.training.optimizer)) problems.push("the optimizer changed since the project was exported");
  const [head] = collectOutputHeads(snapshot.nodes);
  if (!head || head.targetColumn !== ir.data.target || head.taskType !== ir.data.task) problems.push("the Output head changed since the project was exported");
  const training = snapshot.training;
  const spec = ir.training;
  const stopping = training.earlyStoppingEnabled ? { patience: Math.max(1, Math.floor(training.earlyStoppingPatience ?? 3)) } : null;
  if (
    Math.max(1, Math.floor(training.epochs ?? 10)) !== spec.epochs ||
    Math.max(1, Math.floor(training.batchSize ?? 32)) !== spec.batchSize ||
    (training.shuffle ?? true) !== spec.shuffle ||
    (stopping?.patience ?? null) !== (spec.earlyStopping?.patience ?? null)
  ) {
    problems.push(`the training settings changed since the project was exported (the export has ${spec.epochs} epochs, batch ${spec.batchSize}${spec.shuffle ? "" : ", no shuffle"}${spec.earlyStopping ? `, early stopping after ${spec.earlyStopping.patience}` : ""})`);
  }
  if (typeof training.seed === "number" && Number.isFinite(training.seed) && Math.trunc(training.seed) !== spec.seed) problems.push(`the seed changed since the project was exported (the export has ${spec.seed})`);
  return problems;
}

const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);

export async function buildBrowserRun(input: BrowserRunInput): Promise<BrowserRunResult> {
  const parsed = irSchema.safeParse(input.ir);
  if (!parsed.success) return { ok: false, reason: "the exported ir.json is not a valid portable model" };
  const runSeed = asSeed((input.snapshot.training as { runSeed?: unknown }).runSeed) ?? 0;
  const seeded = asSeed((input.snapshot.training as { runSeed?: unknown }).runSeed) !== undefined;
  const ir = parsed.data;
  const irHash = `sha256:${await sha256(canonicalJson(ir))}`;

  const design = input.index.designs.find((d) => d.id === input.snapshot.id);
  if (!design) return { ok: false, reason: "this design has not been exported to the project yet" };
  if (design.irHash !== irHash) return { ok: false, reason: "the project's ir.json is not the one it lists (it was edited outside the Studio)" };
  const mismatch = designProblems(input.snapshot, ir);
  if (mismatch.length > 0) return { ok: false, reason: `${mismatch.join("; ")}. Export the project again to keep runs of the new design.` };

  const versions = input.index.datasets.flatMap((d) => d.versions);
  const version = input.datasetVersionId ? versions.find((v) => v.id === input.datasetVersionId) : versions.length === 1 ? versions[0] : undefined;
  if (!version) return { ok: false, reason: input.datasetVersionId ? `the dataset version this run read (${input.datasetVersionId}) has not been exported to the project` : "the run does not say which dataset version it read, and the project holds more than one" };

  const converted = tfjsToCanonical(input.weights, ir);
  if (!converted.ok) return { ok: false, reason: `the model's weights are not the design's: ${converted.problems.slice(0, 3).join("; ")}` };
  const weightBytes = writeSafetensors(converted.tensors, { format: "pt", writer: WRITER_VERSION, runtime: "browser-tfjs" });
  const weightHash = `sha256:${await sha256(weightBytes)}`;

  const finishedAt = new Date(input.finishedAt);
  const startedAt = new Date(input.startedAt ?? input.finishedAt);
  const stamp = finishedAt.toISOString().replace(/[-:T]/g, "").slice(0, 14);
  const runId = input.runId ?? `run_${stamp}_${weightHash.slice(7, 13)}`;
  const folder = `dlway/runs/${runId}`;
  const writer = { app: "web-studio" as const, version: WRITER_VERSION, at: finishedAt.toISOString() };

  const last = input.epochs.at(-1);
  const metrics: Record<string, number> = {};
  if (last) {
    if (finite(last.loss)) metrics.loss = last.loss;
    if (finite(last.accuracy)) metrics.accuracy = last.accuracy;
    if (finite(last.valLoss)) metrics.valLoss = last.valLoss;
    if (finite(last.valAccuracy)) metrics.valAccuracy = last.valAccuracy;
  }
  const config = runConfigSchema.parse({ formatVersion: PROJECT_FORMAT_VERSION, id: runId, designId: design.id, irHash, datasetVersionId: version.id, dataContentHash: version.contentHash, training: ir.training, startFrom: null, createdBy: writer });
  const record = runSchema.parse({
    formatVersion: PROJECT_FORMAT_VERSION,
    id: runId,
    designId: design.id,
    irHash,
    datasetVersionId: version.id,
    dataContentHash: version.contentHash,
    runtime: "browser-tfjs",
    status: "completed",
    config: ir.training,
    // A run the canvas started is seeded (lib/repro/seed.ts): this is the seed it used. A run that was not (an older one) says so, and carries the seed the design was exported with.
    seed: seeded ? runSeed : ir.training.seed,
    hardware: { device: "browser" },
    environment: { runtime: "browser", tfjs: "4.22.0", seeded: seeded ? "true" : "false" },
    startedAt: startedAt.toISOString(),
    finishedAt: finishedAt.toISOString(),
    durationMs: Math.max(0, finishedAt.getTime() - startedAt.getTime()),
    metrics,
    artifacts: { weights: { path: `${folder}/weights.safetensors`, sha256: weightHash }, onnx: null },
    writer,
  });
  const history = { epochs: input.epochs.map(({ epoch, loss, accuracy, valLoss, valAccuracy }) => ({ epoch, loss, ...(finite(accuracy) ? { accuracy } : {}), ...(finite(valLoss) ? { valLoss } : {}), ...(finite(valAccuracy) ? { valAccuracy } : {}) })) };

  const files: ExportedFile[] = [
    { path: `${folder}/config.json`, bytes: json(config) },
    { path: `${folder}/history.json`, bytes: json(history) },
    { path: `${folder}/weights.safetensors`, bytes: weightBytes },
    { path: `${folder}/run.json`, bytes: json(record) },
  ];
  const fileHashes: Record<string, string> = { ...input.index.files };
  for (const file of files) fileHashes[file.path] = `sha256:${await sha256(file.bytes)}`;
  const project: Project = {
    ...input.index,
    revision: input.index.revision + 1,
    writer,
    runs: [...input.index.runs.filter((r) => r.id !== runId), { id: runId, path: folder, designId: design.id, datasetVersionId: version.id, runtime: "browser-tfjs", status: "completed" }],
    files: Object.fromEntries(Object.entries(fileHashes).sort(([a], [b]) => (a < b ? -1 : 1))),
  };
  return { ok: true, runId, path: folder, files, project };
}
