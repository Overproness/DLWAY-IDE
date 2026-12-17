// Making a capsule: `captureStart` when a run is asked for (the script, the design, the data and the settings are fixed then), `finishCapsule` when it ends (the results, the
// environment it ran in and the model it made). Pure apart from hashing and the blob store it is given: what a run reports and what the browser knows come in as arguments.

import { canonicalJson } from "@/lib/portable/hash";
import { recordRowsOf } from "@/lib/ml/recordRows";
import { asSeed } from "../seed";
import type { CapsuleBlobs } from "./blobs";
import { hashJson, hashOf, plain, sealCapsule } from "./hash";
import { CAPSULE_VERSION, type Capsule, type CapsuleEpoch, type CapsuleRunKind, type CapsuleStart } from "./schema";

/** Which app wrote the script. */
export const generatorName = (appVersion: string) => `tfCodeGenerator@${appVersion}`;

interface GraphNode {
  id?: unknown;
  type?: unknown;
  config?: unknown;
}
interface GraphEdge {
  fromNode?: unknown;
  fromPort?: unknown;
  toNode?: unknown;
  toPort?: unknown;
}

/** The hash of what a graph is: its layers (id, type, settings) and connections. Where they sit on the canvas is not part of it. */
export async function graphHash(nodes: unknown[], connections: unknown[]): Promise<string> {
  return hashJson({
    nodes: (nodes as GraphNode[]).map((node) => ({ id: node.id, type: node.type, config: node.config })).sort((a, b) => String(a.id).localeCompare(String(b.id))),
    connections: (connections as GraphEdge[]).map((edge) => ({ fromNode: edge.fromNode, fromPort: edge.fromPort, toNode: edge.toNode, toPort: edge.toPort })),
  });
}

export interface DataFacts {
  datasetId: string | null;
  name: string;
  versionId: string | null;
  versionNumber: number | null;
  treeId?: string | null;
  headers: string[];
  records: Record<string, unknown>[];
  /** The columns the model reads, and the column it predicts. */
  features: string[];
  target: string | null;
  /** Hold-out seed and fraction, when the data does not say which rows are for validation. */
  holdOut?: { seed: number; fraction: number };
}

/** The rows of a table as a matrix, in column order: what is hashed, and what a capsule archive carries. A missing value is null; a number stays a number. */
export function rowMatrix(headers: string[], records: Record<string, unknown>[]): unknown[][] {
  return records.map((record) => headers.map((header) => plain(record[header] ?? null)));
}

/** The hash of a table's columns and rows. */
export async function matrixHash(columns: string[], matrix: unknown[][]): Promise<string> {
  return hashOf(canonicalJson({ columns, rows: matrix }));
}

/** One cell as canonicalJson(plain(cell)) writes it. A number, string or boolean is written as JSON writes it, without the round trip through JSON. */
const SMALL_INTEGERS = Array.from({ length: 256 }, (_, index) => String(index));
function cellJson(value: unknown): string {
  const type = typeof value;
  if (value === null || value === undefined) return "null";
  // Most cells of a one-hot encoded table are 0 or 1: written from a table, without making a new string each time.
  if (type === "number" && (value as number) >= 0 && (value as number) < 256 && Number.isInteger(value)) return SMALL_INTEGERS[value as number];
  if (type === "number" || type === "string" || type === "boolean") return JSON.stringify(value);
  return canonicalJson(plain(value));
}

const ROWS_PER_SLICE = 2000;
const pause = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** Text written as UTF-8 into one growing buffer, a piece at a time. */
class Utf8Buffer {
  private bytes = new Uint8Array(1 << 16);
  private used = 0;
  private readonly encoder = new TextEncoder();
  write(text: string) {
    // UTF-8 takes at most three bytes for each UTF-16 unit.
    const need = this.used + text.length * 3;
    if (need > this.bytes.length) {
      const grown = new Uint8Array(Math.max(need, this.bytes.length * 2));
      grown.set(this.bytes.subarray(0, this.used));
      this.bytes = grown;
    }
    this.used += this.encoder.encodeInto(text, this.bytes.subarray(this.used)).written;
  }
  result(): Uint8Array {
    return this.bytes.subarray(0, this.used);
  }
}

/** The hash of the rows a run read, in column order: the same text matrixHash(headers, rowMatrix(headers, records)) hashes, written and
 *  encoded a slice of rows at a time with a pause between slices, so a big table does not hold the page still. */
export async function rowsHash(headers: string[], records: Record<string, unknown>[]): Promise<string> {
  const out = new Utf8Buffer();
  out.write(`{"columns":${canonicalJson(headers)},"rows":[`);
  // Records made from row arrays in these headers' order are read from the arrays, which is much quicker on a wide table (lib/ml/recordRows.ts).
  const known = recordRowsOf(records);
  const matrix = known && known.headers.length === headers.length && known.headers.every((header, index) => header === headers[index]) ? known.rows : null;
  for (let start = 0; start < records.length; start += ROWS_PER_SLICE) {
    if (start > 0) await pause();
    const end = Math.min(records.length, start + ROWS_PER_SLICE);
    const lines: string[] = new Array(end - start);
    for (let index = start; index < end; index++) {
      let line = "[";
      if (matrix) {
        const cells = matrix[index];
        for (let column = 0; column < headers.length; column++) {
          if (column > 0) line += ",";
          line += cellJson(cells[column]);
        }
      } else {
        const record = records[index];
        for (let column = 0; column < headers.length; column++) {
          if (column > 0) line += ",";
          line += cellJson(record[headers[column]]);
        }
      }
      lines[index - start] = line + "]";
    }
    out.write((start > 0 ? "," : "") + lines.join(","));
  }
  out.write("]}");
  return hashOf(out.result());
}

/** The classes of a target column, when it has few enough to be classes. */
export function classesOf(records: Record<string, unknown>[], target: string | null): string[] | null {
  if (!target) return null;
  const seen = new Set<string>();
  for (const record of records) {
    const value = record[target];
    if (value === null || value === undefined || value === "") continue;
    seen.add(String(value));
    if (seen.size > 100) return null;
  }
  return seen.size >= 2 && records.every((record) => typeof record[target] !== "number" || Number.isInteger(record[target])) ? [...seen].sort() : null;
}

export async function describeData(facts: DataFacts): Promise<NonNullable<Capsule["data"]>> {
  const hasSplitColumn = facts.headers.includes("split");
  return {
    datasetId: facts.datasetId,
    name: facts.name,
    versionId: facts.versionId,
    versionNumber: facts.versionNumber,
    treeId: facts.treeId ?? null,
    contentHash: await rowsHash(facts.headers, facts.records),
    rows: facts.records.length,
    columns: facts.headers,
    features: facts.features,
    target: facts.target,
    classes: classesOf(facts.records, facts.target),
    split: hasSplitColumn ? { method: "column", seed: null, fraction: null } : facts.holdOut ? { method: "held-out", seed: facts.holdOut.seed, fraction: facts.holdOut.fraction } : { method: "none", seed: null, fraction: null },
  };
}

export interface StartInput {
  kind: CapsuleRunKind;
  filename: string;
  code: string;
  appVersion: string;
  design: { modelGraphId: string | null; nodes: unknown[]; connections: unknown[] } | null;
  data: DataFacts | null;
  /** The training settings, as the run was asked for them. */
  settings: Record<string, unknown>;
  seed: number | null;
  verifyOf?: string | null;
}

/** What a run is made of, fixed when it is asked for. */
export async function captureStart(input: StartInput): Promise<CapsuleStart> {
  return {
    filename: input.filename,
    codeText: input.code,
    codeHash: await hashOf(input.code),
    generator: generatorName(input.appVersion),
    design: input.design ? { modelGraphId: input.design.modelGraphId, graphHash: await graphHash(input.design.nodes, input.design.connections), layers: input.design.nodes.filter((node) => !["input", "output", "comment", "group_box"].includes(String((node as GraphNode).type))).length } : null,
    data: input.data ? await describeData(input.data) : null,
    settings: plain(input.settings),
    seed: input.seed === null ? null : (asSeed(input.seed) ?? null),
    kind: input.kind,
    verifyOf: input.verifyOf ?? null,
  };
}

/** What the browser knows of itself, and of the GPU it was given (null for a fact it did not give). */
export interface BrowserFacts {
  brands: string | null;
  platform: string | null;
  deviceMemoryGB: number | null;
  cores: number | null;
  gpu: { vendor: string | null; architecture: string | null; description: string | null; kind: string | null } | null;
}

export interface FinishInput {
  start: CapsuleStart;
  run: { id: string; projectId: string; startedAt: number | null; finishedAt: number | null; status: "completed" | "stopped" | "failed" };
  epochs: CapsuleEpoch[];
  /** What the worker said of the run: backend, TensorFlow.js version, flags, the seed it applied. Null when it said nothing. */
  runInfo: Record<string, unknown> | null;
  browser: BrowserFacts | null;
  appVersion: { version: string; commit: string | null; buildTime: string | null };
  model: { assetId: string | null; path: string | null; weightsHash: string | null; parameters: number | null } | null;
  blobs: CapsuleBlobs;
  /** What the guard did when the run ran out of memory (M7), when it did. */
  recoveries?: Record<string, unknown>[] | null;
  effective?: Record<string, unknown> | null;
  predictions?: { rows: number; blob: string; hash: string } | null;
  /** Why the run has no data hash, when it knows. */
  dataNote?: string;
  /** Figures a run has that its epochs do not (a classical model is fitted in one go). */
  metrics?: Record<string, number>;
  /** The project's git state (git.ts); null when it has no repository. */
  git?: Capsule["project"]["git"];
}

const text = (value: unknown): string | null => (typeof value === "string" && value ? value : null);
const finite = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) ? value : undefined);

/** The capsule of a run that ended: the start, plus what it did. */
export async function finishCapsule(input: FinishInput): Promise<Capsule> {
  const { start, runInfo, browser } = input;
  const notRecorded: Capsule["notRecorded"] = [];
  const note = (field: string, reason: string) => notRecorded.push({ field, reason });

  const codeBlob = await input.blobs.put(start.codeText);
  if (codeBlob !== start.codeHash) throw new Error("The script was stored under another hash than the one it was hashed with.");

  const tfjsVersion = text(runInfo?.tfjs);
  const backend = text(runInfo?.backend);
  if (!runInfo) note("environment.tfjs", "the worker did not say which TensorFlow.js version and backend it ran on");
  // The GPU: what the worker was told by WebGPU, else what the page could read of it.
  const adapter = (runInfo?.adapter ?? null) as { vendor?: unknown; architecture?: unknown; description?: unknown; device?: unknown } | null;
  const gpu = adapter
    ? { vendor: text(adapter.vendor), architecture: text(adapter.architecture), description: text(adapter.description) ?? text(adapter.device), kind: browser?.gpu?.kind ?? null }
    : (browser?.gpu ?? null);
  if (!gpu) note("environment.gpu", "this browser did not say which GPU it used");

  const seeded = finite(runInfo?.seed) !== undefined && start.seed !== null && finite(runInfo?.seed) === start.seed;
  if (start.seed === null) note("training.seed", "the run was not given a seed, so it cannot be repeated exactly");
  else if (!seeded) note("training.seeded", "the worker did not confirm that it applied the seed");
  if (!input.model?.weightsHash) note("artifacts.model.weightsHash", "the model was written to the project folder, which this run did not read back");
  if (!start.data) note("data", input.dataNote ?? "the run did not say which data it read");
  if (!input.git) note("project.git", "the project has no git repository, or none that could be read");
  // The model's answers on the held-out rows, when the script reported them: kept as a file, so a repeat can be compared row by row.
  const heldOut = Array.isArray(runInfo?.heldOut) ? (runInfo.heldOut as unknown[]) : null;
  let predictions = input.predictions ?? null;
  if (!predictions && heldOut?.length) {
    const blob = await input.blobs.put(canonicalJson(heldOut));
    predictions = { rows: heldOut.length, blob, hash: blob };
  }

  const metrics: Record<string, number> = { ...input.metrics };
  const last = input.epochs[input.epochs.length - 1];
  if (last) for (const key of ["loss", "accuracy", "valLoss", "valAccuracy"] as const) if (finite(last[key]) !== undefined) metrics[key] = last[key]!;

  const capsule: Capsule = {
    capsuleVersion: CAPSULE_VERSION,
    run: { id: input.run.id, kind: start.kind, projectId: input.run.projectId, startedAt: input.run.startedAt, finishedAt: input.run.finishedAt, status: input.run.status, verifyOf: start.verifyOf },
    design: start.design ? { ...start.design, parameters: input.model?.parameters ?? null } : null,
    code: { filename: start.filename, blob: codeBlob, hash: start.codeHash, generator: start.generator },
    data: start.data,
    training: { settings: start.settings, seed: start.seed, seeded, effective: input.effective ?? null, recoveries: input.recoveries && input.recoveries.length > 0 ? input.recoveries : null },
    environment: {
      dlway: input.appVersion,
      runtime: "browser",
      browser: browser ? { brands: browser.brands, platform: browser.platform, deviceMemoryGB: browser.deviceMemoryGB, cores: browser.cores } : null,
      tfjs: tfjsVersion || backend ? { version: tfjsVersion, backend, flags: ((runInfo?.flags ?? {}) as Record<string, unknown>) ?? {} } : null,
      gpu,
      python: null,
    },
    project: { git: input.git ?? null },
    results: { history: input.epochs.map((epoch) => plain(epoch)), metrics, predictions },
    artifacts: { model: input.model ? { assetId: input.model.assetId, path: input.model.path, weightsHash: input.model.weightsHash } : null },
    notRecorded,
    hash: `sha256:${"0".repeat(64)}`,
  };
  return sealCapsule(capsule);
}

/** The hash of a model's weights: of the bytes TensorFlow.js wrote, not of the file around them. */
export async function weightsHashOf(artifact: { weightDataBase64?: unknown }): Promise<string | null> {
  const base64 = artifact.weightDataBase64;
  if (typeof base64 !== "string" || !base64) return null;
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return hashOf(bytes);
}

/** How many weights a model holds, from the shapes it lists. */
export function parameterCount(weightSpecs: unknown): number | null {
  if (!Array.isArray(weightSpecs)) return null;
  let total = 0;
  for (const spec of weightSpecs as { shape?: unknown }[]) {
    if (!Array.isArray(spec?.shape)) return null;
    total += (spec.shape as number[]).reduce((product, size) => product * size, 1);
  }
  return total;
}
