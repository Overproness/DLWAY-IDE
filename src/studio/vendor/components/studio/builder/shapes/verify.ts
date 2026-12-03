// Tier two: ask TensorFlow.js itself. The model is built (not trained) from the code the generator writes, in the TF.js worker, and what the library made of every
// layer is set beside what the engine said. When they agree the canvas can say "checked by TF.js"; when they do not, the canvas shows TF.js's answer and the
// difference is kept in a local log (nothing is sent anywhere), so a gap in the engine is found and fixed.

import { BUILD_REPORT_MARK, generateTFJSCode, unweightedName } from "../tfCodeGenerator";
import { layerName } from "../startingWeights";
import type { BuilderNodeData, ModelGraph, SharedDataset } from "../types";
import { formatShape } from "./format";
import { inferGraphShapes, shapeContextFor } from "./infer";
import type { Shape, ShapeReport } from "./types";

/** What the build-only script reports for one layer. `shape` includes the batch axis (null first), as TF.js has it. */
export interface TfLayerReport {
  name: string;
  shape: unknown;
  params: number;
}

export interface ShapeDifference {
  nodeId: string;
  /** The layer in the engine's words ("Dense 2"). */
  layer: string;
  engine: Shape;
  tfjs: Shape;
  /** The engine's weight count and TF.js's, when it is the weights that differ. */
  weights?: { engine: number; tfjs: number };
}

export type VerifyResult =
  /** Every layer TF.js built has the shape and the weights the engine gave it. */
  | { status: "agree"; layers: number }
  /** TF.js built the model, and at least one layer is not what the engine said. */
  | { status: "differ"; layers: number; differences: ShapeDifference[] }
  /** TF.js refused the model and so did the engine: they agree it is wrong. */
  | { status: "agree-on-error"; message: string }
  /** TF.js refused a model the engine found no error in: a gap in the engine. */
  | { status: "tfjs-refused"; message: string }
  /** Nothing could be asked (the worker did not start, or the engine does not check this kind of graph). */
  | { status: "unavailable"; message: string };

/** Runs a script in the TF.js worker and hands back what it printed. */
export type TfjsBuildRunner = (code: string, onOutput: (text: string) => void, signal?: AbortSignal) => Promise<void>;

/** Reads the report line out of what the script printed. */
export function parseBuildReport(output: string[]): TfLayerReport[] | null {
  for (const text of output) {
    const at = text.indexOf(BUILD_REPORT_MARK);
    if (at === -1) continue;
    try {
      const parsed = JSON.parse(text.slice(at + BUILD_REPORT_MARK.length));
      return Array.isArray(parsed) ? (parsed as TfLayerReport[]) : null;
    } catch {
      return null;
    }
  }
  return null;
}

const sameSize = (engine: number | null, tfjs: number | null) => engine === null || tfjs === null || engine === tfjs;

/** The layers TF.js built for each node: a node is one layer, or several for a stacked recurrent layer (`<name>`, `<name>_2`, …); its output is the last one's. */
function layersByNode(nodes: BuilderNodeData[], layers: TfLayerReport[]): Map<string, { last: TfLayerReport; weights: number }> {
  const byName = new Map(layers.map((layer) => [layer.name, layer]));
  const found = new Map<string, { last: TfLayerReport; weights: number }>();
  for (const node of nodes) {
    const bases = [layerName(node), unweightedName(node)];
    for (const base of bases) {
      let last = byName.get(base);
      if (!last) continue;
      let weights = last.params;
      for (let step = 2; byName.has(`${base}_${step}`); step++) {
        last = byName.get(`${base}_${step}`)!;
        weights += last.params;
      }
      found.set(node.id, { last, weights });
      break;
    }
  }
  return found;
}

/** Sets what TF.js built beside what the engine said. */
export function compareWithEngine(graph: ModelGraph, report: ShapeReport, layers: TfLayerReport[], names: (id: string) => string): ShapeDifference[] {
  const built = layersByNode(graph.nodes, layers);
  const differences: ShapeDifference[] = [];
  for (const node of graph.nodes) {
    const mine = report.nodes.get(node.id);
    const theirs = built.get(node.id);
    if (!mine || !mine.output || !theirs || !Array.isArray(theirs.last.shape)) continue;
    const raw = theirs.last.shape as unknown[];
    // A layer with several outputs (a split) reports a list of shapes; the engine does not give those a single shape.
    if (raw.length > 0 && Array.isArray(raw[0])) continue;
    const tfjs = (raw as (number | null)[]).slice(1);
    const shapeDiffers = tfjs.length !== mine.output.length || mine.output.some((d, i) => !sameSize(d, tfjs[i]));
    const weightsDiffer = mine.params !== theirs.weights;
    if (shapeDiffers || weightsDiffer) differences.push({ nodeId: node.id, layer: names(node.id), engine: mine.output, tfjs, ...(weightsDiffer ? { weights: { engine: mine.params, tfjs: theirs.weights } } : null) });
  }
  return differences;
}

export interface VerifyInput {
  graph: ModelGraph;
  dataset?: SharedDataset | null;
  run: TfjsBuildRunner;
  signal?: AbortSignal;
  /** For the layer names in a difference. */
  names?: (id: string) => string;
}

/** Builds the model in TensorFlow.js and compares every layer with what the engine says. */
export async function verifyWithTfjs({ graph, dataset, run, signal, names = (id) => id }: VerifyInput): Promise<VerifyResult> {
  const report = inferGraphShapes(graph, shapeContextFor(dataset, graph.nodes));
  if (report.unchecked) return { status: "unavailable", message: "The shape check does not cover this kind of model." };
  const engineErrors = report.issues.filter((issue) => issue.severity === "error");
  let code: string;
  try {
    code = generateTFJSCode(graph.nodes, graph.connections, dataset ?? null, { buildOnly: true });
  } catch (error) {
    // The generator itself refuses (a branched model with a layer it cannot build): that is the engine's error too, in other words.
    const message = error instanceof Error ? error.message : String(error);
    return engineErrors.length > 0 ? { status: "agree-on-error", message } : { status: "tfjs-refused", message };
  }
  const printed: string[] = [];
  try {
    await run(code, (text) => printed.push(text), signal);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/worker|initiali[sz]e|network|fetch|cdn/i.test(message) && !/shape|layer|dimension|incompatible/i.test(message)) return { status: "unavailable", message };
    return engineErrors.length > 0 ? { status: "agree-on-error", message } : { status: "tfjs-refused", message };
  }
  const layers = parseBuildReport(printed);
  if (!layers) return { status: "unavailable", message: "TensorFlow.js did not report what it built." };
  if (engineErrors.length > 0) {
    // The engine says it will not build and TF.js did: the engine is stricter than the library (a Reshape's size, a layer left out), which is the point of it.
    return { status: "agree-on-error", message: "TensorFlow.js builds this model, but the checker found a problem that stops it training." };
  }
  const differences = compareWithEngine(graph, report, layers, names);
  return differences.length > 0 ? { status: "differ", layers: layers.length, differences } : { status: "agree", layers: layers.length };
}

/** A one-line account of a difference, for the canvas and the log. */
export function describeDifference(difference: ShapeDifference): string {
  const shape = `${difference.layer}: TF.js builds ${formatShape(difference.tfjs)}, the checker said ${formatShape(difference.engine)}`;
  return difference.weights ? `${shape}; ${difference.weights.tfjs.toLocaleString("en-US")} weights, not ${difference.weights.engine.toLocaleString("en-US")}` : shape;
}

// ── the local mismatch log ───────────────────────────────────────────────────────────────────────────────────────────────────────

const LOG_KEY = "dlway:shapes:mismatches";
const LOG_LIMIT = 50;

export interface MismatchEntry {
  at: string;
  kind: "differ" | "tfjs-refused";
  text: string;
}

/** What differed, kept in this browser only. Nothing is sent: analytics are a separate decision. */
export function recordMismatch(result: VerifyResult, storage: Pick<Storage, "getItem" | "setItem"> | null = typeof localStorage === "undefined" ? null : localStorage): void {
  if (!storage || (result.status !== "differ" && result.status !== "tfjs-refused")) return;
  try {
    const entries = readMismatchLog(storage);
    const at = new Date().toISOString();
    if (result.status === "differ") for (const difference of result.differences) entries.push({ at, kind: "differ", text: describeDifference(difference) });
    else entries.push({ at, kind: "tfjs-refused", text: result.message });
    storage.setItem(LOG_KEY, JSON.stringify(entries.slice(-LOG_LIMIT)));
  } catch {
    // Storage may be unavailable (a private window); the log is a convenience.
  }
}

export function readMismatchLog(storage: Pick<Storage, "getItem"> | null = typeof localStorage === "undefined" ? null : localStorage): MismatchEntry[] {
  try {
    const parsed = JSON.parse(storage?.getItem(LOG_KEY) ?? "[]");
    return Array.isArray(parsed) ? (parsed as MismatchEntry[]) : [];
  } catch {
    return [];
  }
}
