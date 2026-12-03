// What changed between two versions of a pipeline — two revisions, or a revision and the draft — in terms a person
// reads: which steps were added, removed or had settings changed, which wires, which parameters, and whether a model
// graph or workflow the pipeline pinned is a different one. Also a short summary of what changed INSIDE such a graph,
// for "the model you pinned has been edited since". Pure: it compares what it is given and writes nothing.

import type { AssetSnapshot, PipelineEdge, PipelineNode, PipelineParameter } from "../types";

export interface SettingChange {
  /** Where in the step's settings, as a dotted path ("output.name", "conditions.0.value"). */
  path: string;
  before?: string;
  after?: string;
}

export interface StepChange {
  nodeId: string;
  kind: "added" | "removed" | "changed";
  /** The operation, when the step is new or removed or its operation differs. */
  operationId: string;
  settings: SettingChange[];
  /** More changes than are listed. */
  moreSettings: number;
}

export interface WireChange {
  kind: "added" | "removed";
  from: string;
  fromPort: string;
  to: string;
  toPort: string;
}

export interface ParameterChange {
  name: string;
  kind: "added" | "removed" | "changed";
  detail?: string;
}

export interface PinnedChange {
  assetId: string;
  kind: "added" | "removed" | "changed";
  /** What differs inside the graph (see summarizeGraphChange); empty when it can't be told. */
  lines: string[];
}

export interface GraphDiff {
  steps: StepChange[];
  wires: WireChange[];
  parameters: ParameterChange[];
  /** Model graphs / workflows the pipeline pinned: a different pinned copy on each side. */
  pinned: PinnedChange[];
  identical: boolean;
}

/** What to compare: a revision's content, or the draft's. */
export interface GraphSide {
  nodes: PipelineNode[];
  edges: PipelineEdge[];
  parameterSchema?: PipelineParameter[];
  /** Only a published revision has these; when either side has none, pinned content isn't compared. */
  dependencySnapshots?: AssetSnapshot[];
}

const MAX_SETTINGS_PER_STEP = 12;
const MAX_VALUE_LENGTH = 60;

/** One value, short enough to put in a row. Long text (code) is described, not printed. */
export function shortValue(value: unknown): string {
  if (value === undefined) return "(not set)";
  if (typeof value === "string") {
    if (value.length > MAX_VALUE_LENGTH || value.includes("\n")) {
      const lines = value.split("\n").length;
      return `text of ${value.length.toLocaleString()} characters${lines > 1 ? `, ${lines} lines` : ""}`;
    }
    return JSON.stringify(value);
  }
  if (value === null || typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) return `${value.length} item${value.length === 1 ? "" : "s"}`;
  const text = JSON.stringify(value);
  return text.length > MAX_VALUE_LENGTH ? `${Object.keys(value as object).length} settings` : text;
}

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

/** The leaves that differ between two settings values, by path. Arrays are compared element by element. */
export function diffValues(before: unknown, after: unknown, path = ""): SettingChange[] {
  if (Object.is(before, after)) return [];
  if (isObject(before) && isObject(after)) {
    const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
    return keys.flatMap((key) => diffValues(before[key], after[key], path ? `${path}.${key}` : key));
  }
  if (Array.isArray(before) && Array.isArray(after)) {
    const out: SettingChange[] = [];
    for (let i = 0; i < Math.max(before.length, after.length); i++) out.push(...diffValues(before[i], after[i], path ? `${path}.${i}` : String(i)));
    return out;
  }
  if (JSON.stringify(before) === JSON.stringify(after)) return [];
  return [{ path: path || "(value)", before: before === undefined ? undefined : shortValue(before), after: after === undefined ? undefined : shortValue(after) }];
}

const wireKey = (e: PipelineEdge) => [e.sourceNodeId, e.sourcePort, e.targetNodeId, e.targetPort, e.kind].join("\u0000");

function stepSettings(node: PipelineNode) {
  return { config: node.config, binding: node.binding, parameterBindings: node.parameterBindings, timeoutMs: node.timeoutMs, retryPolicy: node.retryPolicy, operationVersion: node.operationVersion, runAfter: node.runAfter, onFailure: node.onFailure, breakpoint: node.breakpoint, comment: node.comment };
}

function describeParameter(p: PipelineParameter): string {
  return `${p.type}, default ${shortValue(p.default)}`;
}

/** What differs going from `before` to `after`. */
export function diffPipelineGraphs(before: GraphSide, after: GraphSide): GraphDiff {
  const beforeNodes = new Map(before.nodes.map((n) => [n.id, n]));
  const afterNodes = new Map(after.nodes.map((n) => [n.id, n]));
  const steps: StepChange[] = [];

  for (const [id, node] of afterNodes) {
    const was = beforeNodes.get(id);
    if (!was) {
      steps.push({ nodeId: id, kind: "added", operationId: node.operationId, settings: [], moreSettings: 0 });
      continue;
    }
    const changes: SettingChange[] = [];
    if (was.operationId !== node.operationId) changes.push({ path: "operation", before: was.operationId, after: node.operationId });
    changes.push(...diffValues(stepSettings(was), stepSettings(node)));
    if (changes.length > 0) steps.push({ nodeId: id, kind: "changed", operationId: node.operationId, settings: changes.slice(0, MAX_SETTINGS_PER_STEP), moreSettings: Math.max(0, changes.length - MAX_SETTINGS_PER_STEP) });
  }
  for (const [id, node] of beforeNodes) {
    if (!afterNodes.has(id)) steps.push({ nodeId: id, kind: "removed", operationId: node.operationId, settings: [], moreSettings: 0 });
  }

  const beforeWires = new Map(before.edges.map((e) => [wireKey(e), e]));
  const afterWires = new Map(after.edges.map((e) => [wireKey(e), e]));
  const wire = (kind: WireChange["kind"], e: PipelineEdge): WireChange => ({ kind, from: e.sourceNodeId, fromPort: e.sourcePort, to: e.targetNodeId, toPort: e.targetPort });
  const wires = [
    ...[...afterWires].filter(([key]) => !beforeWires.has(key)).map(([, e]) => wire("added", e)),
    ...[...beforeWires].filter(([key]) => !afterWires.has(key)).map(([, e]) => wire("removed", e)),
  ];

  const beforeParams = new Map((before.parameterSchema ?? []).map((p) => [p.name, p]));
  const afterParams = new Map((after.parameterSchema ?? []).map((p) => [p.name, p]));
  const parameters: ParameterChange[] = [];
  for (const [name, p] of afterParams) {
    const was = beforeParams.get(name);
    if (!was) parameters.push({ name, kind: "added", detail: describeParameter(p) });
    else if (JSON.stringify(was) !== JSON.stringify(p)) parameters.push({ name, kind: "changed", detail: `${describeParameter(was)} → ${describeParameter(p)}` });
  }
  for (const [name] of beforeParams) if (!afterParams.has(name)) parameters.push({ name, kind: "removed" });

  // Pinned graphs are only comparable when both sides were published.
  const pinned: PinnedChange[] = [];
  if (before.dependencySnapshots && after.dependencySnapshots) {
    const byAsset = (snapshots: AssetSnapshot[]) => new Map(snapshots.map((s) => [s.originalAssetId, s]));
    const was = byAsset(before.dependencySnapshots);
    const now = byAsset(after.dependencySnapshots);
    for (const [assetId, snapshot] of now) {
      const earlier = was.get(assetId);
      if (!earlier) pinned.push({ assetId, kind: "added", lines: [] });
      else if (earlier.contentHash !== snapshot.contentHash) pinned.push({ assetId, kind: "changed", lines: summarizeGraphChange(earlier.serialized, snapshot.serialized) });
    }
    for (const assetId of was.keys()) if (!now.has(assetId)) pinned.push({ assetId, kind: "removed", lines: [] });
  }

  return { steps, wires, parameters, pinned, identical: steps.length === 0 && wires.length === 0 && parameters.length === 0 && pinned.length === 0 };
}

// ── inside a pinned graph ────────────────────────────────────────────────────────────────────────

interface GraphNodeLike {
  id?: unknown;
  type?: unknown;
  data?: unknown;
}

const nodesOf = (graph: unknown): GraphNodeLike[] => (isObject(graph) && Array.isArray(graph.nodes) ? (graph.nodes as GraphNodeLike[]).filter(isObject) : []);

function labelOf(node: GraphNodeLike): string {
  const data = isObject(node.data) ? node.data : {};
  for (const key of ["label", "transformId", "name", "title"]) if (typeof data[key] === "string" && data[key]) return data[key] as string;
  return typeof node.type === "string" ? node.type : "a step";
}

/**
 * A few plain lines on what is different between a graph a pipeline pinned (`before`) and the same asset now (`after`):
 * nodes added, removed or changed, wires, and settings outside the nodes (training settings, a PrepFlow's targets).
 * Meant for "the model graph was edited since you published" — not a full diff.
 */
export function summarizeGraphChange(before: unknown, after: unknown): string[] {
  const lines: string[] = [];
  const was = new Map(nodesOf(before).map((n) => [String(n.id), n]));
  const now = new Map(nodesOf(after).map((n) => [String(n.id), n]));
  const added = [...now].filter(([id]) => !was.has(id)).map(([, n]) => labelOf(n));
  const removed = [...was].filter(([id]) => !now.has(id)).map(([, n]) => labelOf(n));
  const changed = [...now].filter(([id, n]) => was.has(id) && JSON.stringify({ type: was.get(id)!.type, data: was.get(id)!.data }) !== JSON.stringify({ type: n.type, data: n.data })).map(([, n]) => labelOf(n));
  const list = (names: string[]) => `${names.length} (${[...new Set(names)].slice(0, 4).join(", ")}${new Set(names).size > 4 ? ", …" : ""})`;
  if (added.length > 0) lines.push(`${list(added)} added`);
  if (removed.length > 0) lines.push(`${list(removed)} removed`);
  if (changed.length > 0) lines.push(`${list(changed)} changed`);

  const connectionsOf = (graph: unknown) => (isObject(graph) ? ((graph.connections ?? graph.edges) as unknown) : undefined);
  const wiresBefore = Array.isArray(connectionsOf(before)) ? (connectionsOf(before) as unknown[]).length : 0;
  const wiresAfter = Array.isArray(connectionsOf(after)) ? (connectionsOf(after) as unknown[]).length : 0;
  if (wiresBefore !== wiresAfter) lines.push(`connections ${wiresBefore} → ${wiresAfter}`);
  else if (JSON.stringify(connectionsOf(before)) !== JSON.stringify(connectionsOf(after))) lines.push("connections rewired");

  // everything that is not the node list itself (and not where things sit on the canvas)
  const strip = (graph: unknown) => {
    if (!isObject(graph)) return {};
    const { nodes: _n, connections: _c, edges: _e, viewport: _v, ...rest } = graph;
    void _n; void _c; void _e; void _v;
    return rest;
  };
  for (const change of diffValues(strip(before), strip(after)).slice(0, 6)) lines.push(`${change.path}: ${change.before ?? "(not set)"} → ${change.after ?? "(not set)"}`);
  return lines;
}
