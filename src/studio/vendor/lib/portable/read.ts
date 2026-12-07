// Reading runs back: what a project folder's `dlway/runs/` holds, and how a finished run becomes the records the Web Studio works with.
//
// A run may have been made anywhere: the Python runner on a laptop's GPU, the Desktop app, a colleague's machine. All the Web Studio has is the folder.
// So everything here is checked rather than trusted. A folder is classified from what is in it (a `run.json` means the run is over; an `events.jsonl`
// still being written means it is running somewhere; one that stopped being written to without a `run.json` is incomplete). A finished run is imported
// only if it names a design and a dataset version the project knows, and its weights are the file `run.json` hashed, are a valid safetensors file and are
// exactly the tensors of the design's IR. A run that fails a check is still shown, with the reason; it just has no model.
//
// This file is pure: it reads through the small `ProjectFiles` interface (the folder is lib/portable/importRuns.ts, tests use a map) and builds records.
// It never writes, and it does not touch the Web Studio's stores.

import type { BuilderNodeData, Connection, TrainingSettings } from "@/components/studio/builder/types";
import type { ModelArtifactFile } from "@/lib/ml/modelArtifact";
import { designProblems } from "./browserRun";
import { canonicalJson, sha256 } from "./hash";
import { pytorchOnlyOps } from "./ir/core";
import { PYTORCH_ONLY_SENTENCE } from "./ir/layerSupport";
import { irSchema, runConfigSchema, runSchema, type Ir, type Project, type Run } from "./schema";
import { SafetensorsError, readSafetensors } from "./weights/safetensors";
import { artifactFromWeights, type ArtifactFromWeightsInput } from "./weights/tfModel";

export { describeRunPlace } from "./place";

/** A run whose `events.jsonl` was written to within this long ago is taken to be running. */
export const RUNNING_WINDOW_MS = 5 * 60 * 1000;
/** The largest `events.jsonl` that is read for progress. A longer one is read from its end. */
const MAX_EVENTS_BYTES = 8 * 1024 * 1024;

export interface ProjectFiles {
  /** The names of the folders directly inside a folder ("" is the project root); empty when there is none. */
  folders(dir: string): Promise<string[]>;
  /** The bytes of a file by its path from the project root, or null when it is not there. */
  bytes(path: string): Promise<Uint8Array | null>;
  /** When a file was last written, in milliseconds since 1970, or null when it is not there. */
  modifiedAt(path: string): Promise<number | null>;
}

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

async function jsonAt(files: ProjectFiles, path: string): Promise<{ ok: true; value: unknown } | { ok: false; reason: string }> {
  const bytes = await files.bytes(path);
  if (!bytes) return { ok: false, reason: `${path} is not in the folder` };
  try {
    return { ok: true, value: JSON.parse(text(bytes)) };
  } catch {
    return { ok: false, reason: `${path} is not valid JSON` };
  }
}

// ── What is in `dlway/runs/` ────────────────────────────────────────────────

export interface Progress {
  /** The last epoch the run reported, or null when it has not reported one. */
  epoch: number | null;
  totalEpochs: number | null;
  /** When the run last wrote to its event log, or null. */
  updatedAt: number | null;
}

export type RunFolder =
  /** `run.json` is there and valid: the run is over (completed, stopped or failed). */
  | { state: "finished"; id: string; path: string; run: Run }
  /** Only `config.json`: set up by an export, never started. */
  | { state: "prepared"; id: string; path: string }
  /** Still writing its event log. */
  | { state: "running"; id: string; path: string; progress: Progress }
  /** Wrote events, then stopped without a `run.json` (killed, or the machine went off). A checkpoint, if there is one, lets it be resumed. */
  | { state: "incomplete"; id: string; path: string; progress: Progress; hasCheckpoint: boolean }
  /** Something in the folder is wrong; the reason says what. */
  | { state: "invalid"; id: string; path: string; reason: string };

/** A run folder that is not finished: what the Runs tab lists apart from the runs it can import. */
export type WaitingRun = Exclude<RunFolder, { state: "finished" }>;

export const RUNS_DIR = "dlway/runs";

function issueText(error: { issues: { path: PropertyKey[]; message: string }[] }): string {
  const first = error.issues[0];
  return first ? `${first.path.map(String).join(".") || "root"}: ${first.message}` : "it does not match the run format";
}

/** The last epoch an event log reports. Lines that are not JSON (a write cut short by the machine going off) are skipped. */
export function progressOf(log: string, updatedAt: number | null): Progress {
  let epoch: number | null = null;
  let totalEpochs: number | null = null;
  for (const line of log.split("\n")) {
    if (!line.includes('"epoch"')) continue;
    try {
      const event = JSON.parse(line) as { kind?: unknown; epoch?: unknown; totalEpochs?: unknown };
      if (event.kind === "epoch" && typeof event.epoch === "number") {
        epoch = event.epoch;
        if (typeof event.totalEpochs === "number") totalEpochs = event.totalEpochs;
      }
    } catch {
      // a partial line
    }
  }
  return { epoch, totalEpochs, updatedAt };
}

async function readEvents(files: ProjectFiles, path: string): Promise<string | null> {
  const bytes = await files.bytes(path);
  if (!bytes) return null;
  const tail = bytes.byteLength > MAX_EVENTS_BYTES ? bytes.subarray(bytes.byteLength - MAX_EVENTS_BYTES) : bytes;
  const log = text(tail);
  // A tail cut mid-line starts with a partial one.
  return tail === bytes ? log : log.slice(log.indexOf("\n") + 1);
}

/** Classifies each folder of `dlway/runs/` from what is in it. */
export async function scanRuns(files: ProjectFiles, now: number): Promise<RunFolder[]> {
  const out: RunFolder[] = [];
  for (const id of await files.folders(RUNS_DIR)) {
    const path = `${RUNS_DIR}/${id}`;
    const record = await files.bytes(`${path}/run.json`);
    if (record) {
      let json: unknown;
      try {
        json = JSON.parse(text(record));
      } catch {
        out.push({ state: "invalid", id, path, reason: "run.json is not valid JSON" });
        continue;
      }
      const parsed = runSchema.safeParse(json);
      if (!parsed.success) out.push({ state: "invalid", id, path, reason: `run.json is not valid (${issueText(parsed.error)})` });
      else if (parsed.data.id !== id) out.push({ state: "invalid", id, path, reason: `run.json says this is run ${parsed.data.id}, but its folder is called ${id}` });
      else out.push({ state: "finished", id, path, run: parsed.data });
      continue;
    }
    const log = await readEvents(files, `${path}/events.jsonl`);
    if (log === null) {
      out.push((await files.bytes(`${path}/config.json`)) ? { state: "prepared", id, path } : { state: "invalid", id, path, reason: "the folder has no config.json, events.jsonl or run.json" });
      continue;
    }
    const updatedAt = await files.modifiedAt(`${path}/events.jsonl`);
    const progress = progressOf(log, updatedAt);
    if (updatedAt !== null && now - updatedAt < RUNNING_WINDOW_MS) out.push({ state: "running", id, path, progress });
    else out.push({ state: "incomplete", id, path, progress, hasCheckpoint: (await files.modifiedAt(`${path}/checkpoint.pt`)) !== null });
  }
  return out;
}

// ── A finished run ──────────────────────────────────────────────────────────

export interface EpochRecord {
  epoch: number;
  loss?: number;
  accuracy?: number;
  valLoss?: number;
  valAccuracy?: number;
}

/** What the Web Studio records of a run it did not make. */
export interface ImportedRun {
  runId: string;
  runPath: string;
  status: Run["status"];
  runtime: Run["runtime"];
  seed: number;
  hardware: Run["hardware"];
  environment: Record<string, string>;
  writer: Run["writer"];
  startedAt: number;
  finishedAt: number;
  durationMs: number;
  metrics: Record<string, number>;
  history: EpochRecord[];
  epochsCompleted: number;
  totalEpochs: number;
  /** The settings the run trained with, in the names the Builder's own run records use. */
  settings: { epochs: number; batchSize: number; shuffle: boolean; earlyStoppingEnabled: boolean; earlyStoppingPatience?: number };
  startFrom: string | null;
  designId: string;
  designSlug: string | null;
  /** The canvas the run was made from, as the project's `graph.json` holds it. */
  designSnapshot: { nodes: BuilderNodeData[]; connections: Connection[]; training: Partial<TrainingSettings> } | null;
  datasetVersionId: string;
  datasetVersionNumber: number | null;
  /** The hash of the data the run read, which the dataset version in the folder must still have. */
  dataContentHash: string;
  modelName: string;
  weightsPath: string | null;
  onnxPath: string | null;
  /** What run.json hashed the ONNX file as ("sha256:…"), so the file is only used when it is still the one the run wrote. */
  onnxSha256?: string | null;
  error: { code: string; message: string } | null;
  /** The IR the run was made from, when it could be read and is the design's. */
  ir: Ir | null;
  /** A few rows the run's model answered, with its answers (`sample_predictions.json`); null when the run wrote none. */
  samples: RecordedSamples | null;
}

/** Rows a native run's model answered, as the layers read them: what a deployed copy of that model is held to. */
export interface RecordedSamples {
  shape: number[];
  inputs: number[][];
  outputs: number[][];
}

/** The run's own sample answers, kept only when they belong to the weights run.json hashed and are the size the file says. */
async function samplesOf(files: ProjectFiles, run: Run, runPath: string): Promise<RecordedSamples | null> {
  const read = await jsonAt(files, `${runPath}/sample_predictions.json`);
  if (!read.ok) return null;
  const value = read.value as { formatVersion?: unknown; weights?: unknown; shape?: unknown; inputs?: unknown; outputs?: unknown } | null;
  if (!value || value.formatVersion !== 1 || !run.artifacts.weights || `sha256:${String(value.weights).replace(/^sha256:/, "")}` !== run.artifacts.weights.sha256) return null;
  const rows = (list: unknown): list is number[][] => Array.isArray(list) && list.every((row) => Array.isArray(row) && row.every(finite));
  if (!Array.isArray(value.shape) || !value.shape.every(finite) || !rows(value.inputs) || !rows(value.outputs)) return null;
  const width = (value.shape as number[]).reduce((a, b) => a * b, 1);
  if (value.inputs.length === 0 || value.inputs.length !== value.outputs.length || value.inputs.length > 64 || value.inputs.some((row) => row.length !== width)) return null;
  return { shape: value.shape as number[], inputs: value.inputs, outputs: value.outputs };
}

export type ModelOutcome = { ok: true; artifact: ModelArtifactFile } | { ok: false; note: string; /** The design has a layer with no TF.js twin: only the run's ONNX file can be deployed. */ onnxOnly?: true };

/** The tools that build a saved model (TensorFlow.js is large, so it is only loaded when a model is). */
export type ModelTools = Pick<ArtifactFromWeightsInput, "tf" | "serialize">;

export interface ReadRunInput {
  files: ProjectFiles;
  index: Project;
  run: Run;
  runPath: string;
  tools: () => Promise<ModelTools>;
}

const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);

function epochOf(raw: unknown): EpochRecord | null {
  const e = raw as Record<string, unknown> | null;
  if (!e || !finite(e.epoch)) return null;
  return { epoch: e.epoch, ...(finite(e.loss) ? { loss: e.loss } : {}), ...(finite(e.accuracy) ? { accuracy: e.accuracy } : {}), ...(finite(e.valLoss) ? { valLoss: e.valLoss } : {}), ...(finite(e.valAccuracy) ? { valAccuracy: e.valAccuracy } : {}) };
}

/** The epochs a run went through: `history.json` when it wrote one, otherwise the epoch lines of its event log. */
async function historyOf(files: ProjectFiles, runPath: string): Promise<EpochRecord[]> {
  const written = await jsonAt(files, `${runPath}/history.json`);
  if (written.ok) {
    const epochs = (written.value as { epochs?: unknown } | null)?.epochs;
    if (Array.isArray(epochs)) return epochs.flatMap((raw) => epochOf(raw) ?? []);
  }
  const log = await readEvents(files, `${runPath}/events.jsonl`);
  if (!log) return [];
  const out: EpochRecord[] = [];
  for (const line of log.split("\n")) {
    if (!line.includes('"epoch"')) continue;
    try {
      const event = JSON.parse(line) as { kind?: unknown };
      const epoch = event.kind === "epoch" ? epochOf(event) : null;
      if (epoch) out.push(epoch);
    } catch {
      // a partial line
    }
  }
  return out;
}

async function weightsOf(files: ProjectFiles, run: Run, runPath: string): Promise<{ ok: true; bytes: Uint8Array } | { ok: false; note: string }> {
  const artifact = run.artifacts.weights;
  if (!artifact) return { ok: false, note: run.status === "failed" ? "the run failed before it made weights" : "the run recorded no weights" };
  if (!artifact.path.startsWith(`${runPath}/`)) return { ok: false, note: `run.json points at ${artifact.path}, which is outside the run's own folder` };
  const bytes = await files.bytes(artifact.path);
  if (!bytes) return { ok: false, note: `${artifact.path} is not in the folder (it may not have been copied with the rest)` };
  if (`sha256:${await sha256(bytes)}` !== artifact.sha256) return { ok: false, note: `${artifact.path} is not the file run.json hashed: it was changed or damaged after the run` };
  return { ok: true, bytes };
}

/**
 * The class names a run's model was trained with: the design's own (`ir.json`, when it is the one the run hashed), else the data version's (`manifest.json`, when it is the very data the run read).
 * Null when neither can be trusted; the caller still checks the count against the model's outputs.
 */
export async function classesOfRun(files: ProjectFiles, index: Project, run: Run): Promise<string[] | null> {
  const design = index.designs.find((d) => d.id === run.designId);
  if (design && design.irHash === run.irHash) {
    const file = await jsonAt(files, `${design.path}/ir.json`);
    const parsed = file.ok ? irSchema.safeParse(file.value) : null;
    if (parsed?.success && `sha256:${await sha256(canonicalJson(parsed.data))}` === run.irHash) return parsed.data.data.classes.length > 0 ? parsed.data.data.classes : null;
  }
  const version = index.datasets.flatMap((d) => d.versions).find((v) => v.id === run.datasetVersionId);
  if (!version || version.contentHash !== run.dataContentHash) return null;
  const manifest = await jsonAt(files, `${version.path}/manifest.json`);
  const classes = manifest.ok ? (manifest.value as { classes?: unknown } | null)?.classes : null;
  return Array.isArray(classes) && classes.length >= 2 && classes.every((c) => typeof c === "string") ? (classes as string[]) : null;
}

/**
 * A finished run as the Web Studio records it, and the saved model its weights make when they can be turned into one. The record is returned whatever
 * happens to the model: a run whose weights cannot be used is still a run that happened, and the note says why it has no model.
 */
export async function readFinishedRun(input: ReadRunInput): Promise<{ imported: ImportedRun; model: ModelOutcome }> {
  const { files, index, run, runPath } = input;
  const design = index.designs.find((d) => d.id === run.designId) ?? null;
  const version = index.datasets.flatMap((d) => d.versions).find((v) => v.id === run.datasetVersionId) ?? null;
  const history = await historyOf(files, runPath);
  const config = await jsonAt(files, `${runPath}/config.json`);
  const parsedConfig = config.ok ? runConfigSchema.safeParse(config.value) : null;
  const training = run.config;

  // The design the run was made from: the IR in the folder must be the one the run hashed, and the canvas must lower to it.
  let ir: Ir | null = null;
  let snapshot: ImportedRun["designSnapshot"] = null;
  let note: string | null = null;
  if (!design) note = `the project does not list the design this run was made from (${run.designId})`;
  else if (design.irHash !== run.irHash) note = `the design “${design.slug}” was exported again after this run, so its layers may no longer be the ones the weights are for`;
  else {
    const irFile = await jsonAt(files, `${design.path}/ir.json`);
    const graphFile = await jsonAt(files, `${design.path}/graph.json`);
    const parsedIr = irFile.ok ? irSchema.safeParse(irFile.value) : null;
    if (!irFile.ok) note = irFile.reason;
    else if (!parsedIr?.success) note = `${design.path}/ir.json is not a valid model`;
    else if (`sha256:${await sha256(canonicalJson(parsedIr.data))}` !== run.irHash) note = `${design.path}/ir.json is not the model this run hashed (it was edited outside the Studio)`;
    else if (!graphFile.ok) note = graphFile.reason;
    else {
      const graph = graphFile.value as { nodes?: unknown; connections?: unknown; training?: unknown } | null;
      if (!graph || !Array.isArray(graph.nodes) || !Array.isArray(graph.connections)) note = `${design.path}/graph.json is not a canvas`;
      else {
        const candidate = { id: design.id, nodes: graph.nodes as BuilderNodeData[], connections: graph.connections as Connection[], training: (graph.training ?? {}) as Partial<TrainingSettings> };
        const problems = designProblems(candidate, parsedIr.data);
        if (problems.length > 0) note = `${design.path}/graph.json no longer describes ir.json (${problems[0]})`;
        else {
          ir = parsedIr.data;
          snapshot = { nodes: candidate.nodes, connections: candidate.connections, training: candidate.training };
        }
      }
    }
  }

  const modelName = (snapshot?.training.modelName ?? "").toString().trim() || design?.slug || "imported-model";
  const last = history[history.length - 1];
  const stopping = training.earlyStopping;
  const imported: ImportedRun = {
    runId: run.id,
    runPath,
    status: run.status,
    runtime: run.runtime,
    seed: run.seed,
    hardware: run.hardware,
    environment: run.environment,
    writer: run.writer,
    startedAt: Date.parse(run.startedAt),
    finishedAt: Date.parse(run.finishedAt),
    durationMs: run.durationMs,
    metrics: run.metrics,
    history,
    epochsCompleted: last?.epoch ?? 0,
    totalEpochs: training.epochs,
    settings: { epochs: training.epochs, batchSize: training.batchSize, shuffle: training.shuffle, earlyStoppingEnabled: !!stopping, ...(stopping ? { earlyStoppingPatience: stopping.patience } : {}) },
    startFrom: parsedConfig?.success ? parsedConfig.data.startFrom : null,
    designId: run.designId,
    designSlug: design?.slug ?? null,
    designSnapshot: snapshot,
    datasetVersionId: run.datasetVersionId,
    datasetVersionNumber: version?.number ?? null,
    dataContentHash: run.dataContentHash,
    modelName,
    weightsPath: run.artifacts.weights?.path ?? null,
    onnxPath: run.artifacts.onnx?.path ?? null,
    onnxSha256: run.artifacts.onnx?.sha256 ?? null,
    error: run.error ? { code: run.error.code, message: run.error.message } : null,
    ir,
    samples: await samplesOf(files, run, runPath),
  };

  if (run.status === "failed") return { imported, model: { ok: false, note: `the run failed (${run.error?.code ?? "no code"})` } };
  if (!ir || !snapshot) return { imported, model: { ok: false, note: note ?? "the design could not be read" } };
  const weights = await weightsOf(files, run, runPath);
  if (!weights.ok) return { imported, model: weights };
  let tensors;
  try {
    tensors = readSafetensors(weights.bytes).tensors;
  } catch (error) {
    return { imported, model: { ok: false, note: error instanceof SafetensorsError ? `${run.artifacts.weights!.path} is not a valid weights file: ${error.message}` : String(error) } };
  }
  // A design with a layer the browser has no TF.js layer for cannot come back as a TF.js model: the run's own ONNX file is what Deployment offers (plan 19 L, D4).
  const onnxOnly = pytorchOnlyOps(ir);
  if (onnxOnly.length > 0) {
    const kinds = [...new Set(ir.ops.filter((op) => op.pytorchOnly === true).map((op) => op.kind))];
    return { imported, model: { ok: false, note: `${PYTORCH_ONLY_SENTENCE} ${kinds.length === 1 ? `The browser has no layer for “${kinds[0]}”` : `The browser has no layer for ${kinds.length} of its layer kinds (${kinds.join(", ")})`}, so there is no TF.js model of it${imported.onnxPath ? "" : ", and the run wrote no ONNX file (the onnx package is not in the Python it ran on), so there is nothing to deploy: install onnx there and train again"}`, onnxOnly: true } };
  }
  try {
    const tools = await input.tools();
    const made = await artifactFromWeights({ ...tools, design: snapshot, ir, tensors, modelName });
    return { imported, model: made.ok ? { ok: true, artifact: made.artifact } : { ok: false, note: `the weights are not the design's: ${made.problems.slice(0, 3).join("; ")}` } };
  } catch (error) {
    return { imported, model: { ok: false, note: `the model could not be built: ${error instanceof Error ? error.message : String(error)}` } };
  }
}
