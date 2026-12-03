// Questions about the model on the canvas, answered from DLWAY's own checks (module plan M12 §4.3 `builder.explain` and §4.5 layer 4, "deterministic explanations first"):
// what is wrong (the validation and the shape engine's problems, with their fixes), what a layer is and does here (its kind's description, the shapes in and out, its weights),
// why the model is big or slow (where its weights are), and why the last run stopped (its error, and the problems expected to make a run fail).
//
// No model is asked: the answer is made of what the checks found, so it works with AI off and says nothing the evidence does not contain. A question it does not recognise
// returns null, and the request is read as an edit as before.

import { getLayerDef, LAYER_REGISTRY } from "./layerRegistry";
import { isAnnotation, layerNames } from "./nodeMeta";
import { formatShape, type ShapeReport } from "./shapes";
import { topoSort } from "./tfCodeGenerator";
import type { BuilderNodeData, ModelGraph } from "./types";
import type { GraphProblem } from "./validation";
import type { XrayFinding } from "@/lib/xray/rules";

export interface CanvasExplainInput {
  graph: ModelGraph;
  problems: readonly GraphProblem[];
  report: ShapeReport | null;
  /** The layers selected on the canvas, which a question with no name in it is about. */
  selected?: readonly string[];
  /** The message the last training run stopped with, when it failed. */
  lastRunError?: string | null;
  /** What the last run's X-ray found (M10), when it had X-ray on. */
  xray?: readonly XrayFinding[];
}

export interface CanvasExplanation {
  /** One line: what the answer is about. */
  title: string;
  /** The answer, in sentences. */
  text: string;
  /** DLWAY's own findings the answer is made of, word for word. */
  evidence: string[];
  /** The layer it is about, when it is about one. */
  nodeId?: string;
}

const QUESTION_START = /^(why|what|what's|whats|how|is|are|does|do|explain|describe|tell me|show me (the )?(problem|issue|error)s?|any (problem|issue|error)s?)\b/i;

/** Whether a request reads as a question rather than an edit. */
export function isQuestion(text: string): boolean {
  const t = text.trim();
  return t.endsWith("?") || QUESTION_START.test(t);
}

const group = (n: number) => n.toLocaleString("en-US");
const share = (part: number, total: number) => {
  const pct = (part / total) * 100;
  return pct < 1 ? "under 1%" : `${pct.toFixed(0)}%`;
};
const sentence = (text: string) => text.charAt(0).toLowerCase() + text.slice(1).replace(/\.$/, "");
/** "256 numbers", "28 × 28 × 32 numbers": what flows, per example. */
const amount = (shape: Parameters<typeof formatShape>[0]) => `${formatShape(shape)} number${shape && shape.length === 1 && shape[0] === 1 ? "" : "s"}`;
const ORDINALS: Record<string, number> = { first: 0, second: 1, third: 2, fourth: 3, fifth: 4, last: -1 };

/** The layer a question names: a canvas name ("Dense 2"), "the first/last <kind>", or one kind with only one layer of it. Falls back to the selection. */
function layerOf(text: string, graph: ModelGraph, names: Map<string, string>, selected: readonly string[] = []): BuilderNodeData | null {
  const lower = text.toLowerCase();
  const nodes = graph.nodes.filter((n) => !isAnnotation(n.type));
  // The longest canvas name in the text wins ("Dense 12" over "Dense 1").
  const byName = nodes
    .map((node) => ({ node, name: (names.get(node.id) ?? "").toLowerCase() }))
    .filter(({ name }) => name && new RegExp(`(^|[^a-z0-9])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^a-z0-9])`).test(lower))
    .sort((a, b) => b.name.length - a.name.length);
  if (byName.length > 0) return byName[0].node;
  const ordered = topoSort(nodes, graph.connections);
  for (const [word, index] of Object.entries(ORDINALS)) {
    const match = new RegExp(`\\b${word}\\s+([a-z0-9_ ]+?)(\\s+layer)?\\b`).exec(lower);
    if (!match) continue;
    const kind = match[1].trim();
    const ofKind = ordered.filter((n) => (getLayerDef(n.type)?.label ?? n.type).toLowerCase() === kind || n.type.toLowerCase() === kind.replace(/\s+/g, "_"));
    if (ofKind.length > 0) return index < 0 ? ofKind[ofKind.length - 1] : (ofKind[index] ?? null);
  }
  const kinds = nodes.filter((n) => {
    const label = (getLayerDef(n.type)?.label ?? n.type).toLowerCase();
    return new RegExp(`\\b${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(lower);
  });
  if (kinds.length > 0 && new Set(kinds.map((n) => n.type)).size === 1 && kinds.length === 1) return kinds[0];
  if (selected.length === 1) return nodes.find((n) => n.id === selected[0]) ?? null;
  return null;
}

/** A kind of layer named in the text ("what does Dropout do?"), on the canvas or not: the longest label that appears. */
function kindOf(text: string): string | null {
  const lower = text.toLowerCase();
  const found = LAYER_REGISTRY.filter((def) => def.label && new RegExp(`(^|[^a-z0-9])${def.label.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^a-z0-9])`).test(lower)).sort((a, b) => b.label.length - a.label.length);
  return found[0]?.type ?? null;
}

function problemsAnswer(problems: readonly GraphProblem[], about: BuilderNodeData | null, names: Map<string, string>): CanvasExplanation {
  const relevant = about ? problems.filter((p) => p.nodeId === about.id) : problems;
  const name = about ? (names.get(about.id) ?? about.type) : null;
  if (relevant.length === 0) {
    return {
      title: name ? `${name}: nothing wrong` : "Nothing wrong",
      text: name ? `DLWAY's checks find nothing wrong with ${name}.${problems.length > 0 ? ` Elsewhere in the model they find ${problems.length} problem${problems.length === 1 ? "" : "s"}: ask “what is wrong?”.` : ""}` : "DLWAY's checks find nothing wrong with this model: every layer's shapes fit, and nothing in its settings is flagged.",
      evidence: [],
      nodeId: about?.id,
    };
  }
  const errors = relevant.filter((p) => p.severity === "error").length;
  const lines = relevant.slice(0, 6).map((p) => {
    const fix = p.fixes?.[0]?.label ?? p.fix?.label;
    return `${p.message}${fix ? ` One way to mend it: ${fix}.` : ""}`;
  });
  return {
    title: `${name ? `${name}: ` : ""}${relevant.length} problem${relevant.length === 1 ? "" : "s"}${errors ? ` (${errors} error${errors === 1 ? "" : "s"})` : ""}`,
    text: `${lines.join(" ")}${relevant.length > 6 ? ` And ${relevant.length - 6} more in the Problems tab.` : ""}${relevant.some((p) => p.fails) ? " A run is expected to fail until the errors are mended." : ""}`,
    evidence: relevant.slice(0, 6).map((p) => `${p.severity}: ${p.message}`),
    nodeId: about?.id ?? relevant.find((p) => p.nodeId)?.nodeId,
  };
}

function layerAnswer(node: BuilderNodeData, report: ShapeReport | null, problems: readonly GraphProblem[], names: Map<string, string>): CanvasExplanation {
  const def = getLayerDef(node.type);
  const name = names.get(node.id) ?? node.type;
  const shapes = report?.nodes.get(node.id);
  const settings = (def?.fields ?? [])
    .filter((f) => !/init|description|seed/i.test(f.key) && node.config[f.key] !== undefined && node.config[f.key] !== "")
    .map((f) => `${f.label} ${node.config[f.key]}`)
    .slice(0, 6);
  const evidence: string[] = [];
  const parts: string[] = [`${name} is a ${def?.label ?? node.type} layer${def?.description ? `: ${sentence(def.description)}` : ""}.`];
  if (shapes) {
    const into = shapes.inputs.filter(Boolean).map((s) => amount(s)).join(" and ");
    if (into || shapes.output) {
      const line = `Here it takes ${into || "nothing it can know yet"} per example and gives ${shapes.output ? amount(shapes.output) : "nothing that can be worked out (an earlier layer has a problem)"}`;
      parts.push(`${line}.`);
      evidence.push(line);
    }
    if (shapes.params > 0) {
      const line = `${group(shapes.params)} weights${shapes.trainable !== shapes.params ? `, ${group(shapes.trainable)} of them trained` : ""}`;
      parts.push(`It has ${line}.`);
      evidence.push(line);
    }
  }
  if (settings.length > 0) parts.push(`Its settings: ${settings.join(", ")}.`);
  const own = problems.filter((p) => p.nodeId === node.id);
  if (own.length > 0) {
    parts.push(`The checks find ${own.length === 1 ? "a problem" : `${own.length} problems`} with it: ${own.map((p) => p.message).join(" ")}`);
    evidence.push(...own.map((p) => `${p.severity}: ${p.message}`));
  }
  return { title: `${name} (${def?.label ?? node.type})`, text: parts.join(" "), evidence, nodeId: node.id };
}

/** The kinds of layer that can hold weights. */
const WEIGHTED = new Set(["Core", "Convolutional", "Recurrent", "Attention / Transformer", "Normalization"]);

function sizeAnswer(graph: ModelGraph, report: ShapeReport | null, names: Map<string, string>, slow: boolean): CanvasExplanation | null {
  if (!report) return null;
  const rows = graph.nodes.map((n) => ({ node: n, params: report.nodes.get(n.id)?.params ?? 0, output: report.nodes.get(n.id)?.output ?? null })).filter((r) => !isAnnotation(r.node.type));
  const total = rows.reduce((sum, r) => sum + r.params, 0);
  const title = slow ? "Why the model takes time" : "Where the model's size is";
  // A layer whose size could not be worked out is not counted, and the answer says so rather than give the rest as the whole.
  const missing = rows
    .filter((r) => r.params === 0 && !r.output && report.nodes.get(r.node.id)?.unknown && WEIGHTED.has(getLayerDef(r.node.type)?.category ?? ""))
    .map((r) => names.get(r.node.id) ?? r.node.type);
  if (total === 0) return missing.length === 0 ? null : { title, text: `The model's weights cannot be counted here: the size of ${missing.join(", ")} could not be worked out. Ask “what is wrong?”.`, evidence: [] };
  const top = [...rows].sort((a, b) => b.params - a.params).filter((r) => r.params > 0).slice(0, 3);
  const evidence = top.map((r) => `${names.get(r.node.id) ?? r.node.type}: ${group(r.params)} weights (${share(r.params, total)})`);
  const parts = [`The model has ${group(total)} weights. Most are in ${top.map((r) => `${names.get(r.node.id) ?? r.node.type} (${share(r.params, total)})`).join(", ")}.`];
  const end = report.end;
  if (end?.shape) parts.push(`It ends in ${amount(end.shape)} per example (${names.get(end.nodeId) ?? "its last layer"}): a classifier needs one for each class, or one for two classes.`);
  const biggestDense = top.find((r) => r.node.type === "dense");
  if (biggestDense) {
    const input = report.nodes.get(biggestDense.node.id)?.inputs[0];
    if (input && input.length > 0) parts.push(`${names.get(biggestDense.node.id)} connects every one of its ${group(input[input.length - 1] ?? 0)} inputs to each of its units, which is where a model's weights usually pile up; a pooling layer before it, or fewer units, makes it smaller.`);
  }
  if (slow) {
    const widest = rows.filter((r) => r.output).map((r) => ({ ...r, size: (r.output ?? []).reduce<number>((p, d) => p * (d ?? 1), 1) })).sort((a, b) => b.size - a.size)[0];
    if (widest) {
      const line = `${names.get(widest.node.id) ?? widest.node.type} gives ${formatShape(widest.output)} numbers per example`;
      parts.push(`Time per step grows with the weights and with how much flows between layers; the most is out of ${line.replace(/^.*? gives /, `${names.get(widest.node.id) ?? widest.node.type}, `)}. A larger batch, or a GPU backend, also changes the time.`);
      evidence.push(line);
    }
  }
  if (missing.length > 0) parts.push(`This leaves out ${missing.join(", ")}, whose size could not be worked out here, so the real model is larger.`);
  return { title, text: parts.join(" "), evidence };
}

/** The answer to a question about the canvas, from DLWAY's own checks, or null when the question is not one of these. */
export function explainCanvas(request: string, input: CanvasExplainInput): CanvasExplanation | null {
  if (!isQuestion(request)) return null;
  const text = request.trim();
  const lower = text.toLowerCase();
  const names = layerNames(input.graph.nodes);

  if (/\b(train(ing)?|run)\b.*\b(fail|failed|stop|stopped|crash|crashed|error)\b|\b(last|training|run) error\b/.test(lower)) {
    const failing = input.problems.filter((p) => p.fails);
    if (!input.lastRunError && failing.length === 0) return { title: "The last run", text: "The last run did not stop with an error, and DLWAY's checks find nothing expected to make a run fail.", evidence: [] };
    const parts: string[] = [];
    if (input.lastRunError) parts.push(`The last run stopped with: “${input.lastRunError}”.`);
    if (failing.length > 0) parts.push(`DLWAY's checks find ${failing.length === 1 ? "a problem" : `${failing.length} problems`} expected to make a run fail: ${failing.slice(0, 4).map((p) => p.message).join(" ")}`);
    return { title: "Why the run stopped", text: parts.join(" "), evidence: [...(input.lastRunError ? [`run error: ${input.lastRunError}`] : []), ...failing.slice(0, 4).map((p) => `${p.severity}: ${p.message}`)], nodeId: failing.find((p) => p.nodeId)?.nodeId };
  }

  if (/\b(dead|dying|explod\w*|vanish\w*|saturat\w*|x-?ray|overfit\w*|not learning|learn(s|ing)?|nan)\b/.test(lower)) {
    const about = layerOf(text, input.graph, names, /\b(this|it|selected)\b/.test(lower) ? input.selected : []);
    const found = (input.xray ?? []).filter((f) => !about || f.nodeIds.includes(about.id));
    if (found.length === 0) {
      return {
        title: "The last run's X-ray",
        text: (input.xray ?? []).length === 0 ? "The last run's X-ray has nothing to say: either X-ray was off (turn it on under Training, X-ray), or it found nothing wrong in how the layers learned." : `The last run's X-ray finds nothing about ${names.get(about!.id) ?? "that layer"}.`,
        evidence: [],
        nodeId: about?.id,
      };
    }
    return {
      title: `The last run's X-ray: ${found.length} finding${found.length === 1 ? "" : "s"}`,
      text: found.slice(0, 4).map((f) => `${f.title}. ${f.why}${f.fixes[0] ? ` One way to act on it: ${f.fixes[0].label}.` : ""}`).join(" "),
      evidence: found.slice(0, 4).map((f) => `${f.rule} ${f.severity}: ${f.title}${f.evidence.text ? ` (${f.evidence.text})` : ""}`),
      nodeId: found[0].nodeIds[0],
    };
  }

  if (/\b(wrong|problems?|issues?|errors?|warnings?|red|broken|invalid|fix)\b/.test(lower)) {
    return problemsAnswer(input.problems, layerOf(text, input.graph, names, /\b(this|it|selected)\b/.test(lower) ? input.selected : []), names);
  }

  if (/\b(slow|fast|speed|time)\b/.test(lower)) return sizeAnswer(input.graph, input.report, names, true);
  if (/\b(big|large|small|size|heavy|parameters?|weights|how many)\b/.test(lower)) return sizeAnswer(input.graph, input.report, names, false);

  if (/^(explain|describe|tell me about|what('s| is| are| does| do)|whats)\b/.test(lower)) {
    const node = layerOf(text, input.graph, names, input.selected);
    if (node) return layerAnswer(node, input.report, input.problems, names);
    const type = kindOf(text);
    const def = type ? getLayerDef(type) : null;
    if (def?.description) return { title: def.label, text: `${def.label}: ${sentence(def.description)}.`, evidence: [] };
  }
  return null;
}
