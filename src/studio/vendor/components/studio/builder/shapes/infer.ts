// The shape engine: walks the graph the way the code generator will build it, asks each layer's rule what comes out, and says what is wrong with every
// connection that cannot work. Synchronous, pure, and cheap enough to run on every edit.
//
// An earlier problem does not cascade: a layer whose input is unknown gets no shape and no mark of its own, so one cause is one red connection.

import { isClassicalGraph } from "../classicalCodeGenerator";
import { isHubGraph } from "../hubGraph";
import { lowerGraph, type Lowered } from "@/lib/portable/ir/fromBuilderGraph";
import { isPyTorchOnlyLayerType } from "@/lib/portable/ir/layerSupport";
import { trainsOnPyTorch } from "@/lib/portable/engine";
import { getLayerDef } from "../layerRegistry";
import { layerNames } from "../nodeMeta";
import { collectOutputHeads, computeLabelValues, topoSort } from "../tfCodeGenerator";
import type { BuilderNodeData, Connection, ModelGraph, SharedDataset } from "../types";
import { fedFeatureColumns, isImageManifest } from "../datasetHints";
import { applyGraphFix, trialIds } from "./fixes";
import { formatShape } from "./format";
import { RULES, SKIPPED_TYPES, UNCHECKED_TYPES, type FixSpec, type IssueDraft, type RuleResult } from "./rules";
import type { EdgeShape, GraphFix, NodeShapes, Shape, ShapeContext, ShapeIssue, ShapeReport } from "./types";

/** Layers whose output is the model's own: what the end of the model is checked at. */
const NOT_STACKED = new Set(["input", "output", "cross_entropy", "mse_loss", "bce_loss", "adam", "adamw", "sgd", "rmsprop", "comment", "group_box"]);

/** The most issues that are offered fixes: each fix is tried on a copy of the graph, which is a whole inference. */
const MAX_ISSUES_WITH_FIXES = 24;

export interface InferOptions {
  /** Work out and verify fixes. Off for the inner runs that verify them. */
  fixes?: boolean;
}

/** What the bound dataset tells the engine, worked out with the code generator's own helpers so it describes the code that will run. */
export function shapeContextFor(dataset: SharedDataset | null | undefined, nodes: BuilderNodeData[], pytorch: boolean = trainsOnPyTorch()): ShapeContext {
  if (!dataset) return pytorch ? { pytorch } : {};
  const image = isImageManifest(dataset);
  const heads = collectOutputHeads(nodes);
  const head = heads.length === 1 && dataset.headers.includes(heads[0].targetColumn) ? heads[0] : null;
  return {
    ...(pytorch ? { pytorch } : null),
    datasetName: dataset.name,
    fedFeatures: image ? null : fedFeatureColumns(dataset, nodes).length || null,
    imageShape: image ? (dataset.modelMeta?.imageShape ?? null) : null,
    head: head
      ? { targetColumn: head.targetColumn, taskType: head.taskType, classes: head.taskType === "classification" ? computeLabelValues(dataset, head.targetColumn).length : 1 }
      : null,
  };
}

const worst = (a: "error" | "warning" | undefined, b: "error" | "warning"): "error" | "warning" => (a === "error" || b === "error" ? "error" : "warning");

/** The nearest layer upstream of a connection (following first inputs) that is one of `types` and does not already have `key` at `value`. */
function nearestUpstream(graph: ModelGraph, fromNode: string, types: readonly string[], key: string, value: string | number): BuilderNodeData | null {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const seen = new Set<string>();
  let current: string | undefined = fromNode;
  while (current && !seen.has(current)) {
    seen.add(current);
    const node = byId.get(current);
    if (!node) return null;
    if (types.includes(node.type) && String(node.config[key]) !== String(value)) return node;
    const feeding: Connection | undefined = graph.connections.filter((c) => c.toNode === current).sort((a, b) => a.toPort - b.toPort)[0];
    current = feeding?.fromNode;
  }
  return null;
}

function resolveFix(spec: FixSpec, node: BuilderNodeData, incoming: Connection[], graph: ModelGraph, shapes: Map<string, NodeShapes>): GraphFix | null {
  switch (spec.kind) {
    case "resolve-reshape": {
      const connection = incoming[spec.port];
      const upstream = connection ? nearestUpstream(graph, connection.fromNode, ["reshape"], "shape", "") : null;
      const resolved = upstream ? shapes.get(upstream.id)?.derived?.resolved : undefined;
      return upstream && typeof resolved === "string" ? { kind: "set", label: `${spec.label} (${resolved.split(",").join(" × ")})`, nodeId: upstream.id, key: "shape", value: resolved } : null;
    }
    case "set":
      return { kind: "set", label: spec.label, nodeId: spec.nodeId ?? node.id, key: spec.key, value: spec.value };
    case "auto":
      return { kind: "auto", label: spec.label, nodeId: node.id, key: spec.key, value: spec.value };
    case "remove":
      return { kind: "remove", label: spec.label, nodeId: node.id };
    case "insert": {
      const connection = incoming[spec.port];
      return connection ? { kind: "insert", label: spec.label, connectionId: connection.id, layer: spec.layer, config: spec.config } : null;
    }
    case "set-upstream": {
      const connection = incoming[spec.port];
      const upstream = connection ? nearestUpstream(graph, connection.fromNode, spec.types, spec.key, spec.value) : null;
      return upstream ? { kind: "set", label: spec.label, nodeId: upstream.id, key: spec.key, value: spec.value } : null;
    }
  }
}

export function inferGraphShapes(graph: ModelGraph, ctx: ShapeContext = {}, options: InferOptions = {}): ShapeReport {
  const { nodes, connections } = graph;
  const empty = (unchecked: ShapeReport["unchecked"]): ShapeReport => ({ nodes: new Map(), edges: new Map(), issues: [], end: null, unchecked });
  if (nodes.length === 0) return empty("empty");
  // Hugging Face graphs and classical algorithms have checks and generators of their own. A head on an encoder is checked as the ordinary graph it becomes.
  if (isHubGraph(nodes)) return empty("hub");
  if (isClassicalGraph(nodes)) return empty("classical");

  const names = layerNames(nodes);
  const nameOf = (id: string) => names.get(id) ?? id;
  const order = topoSort(nodes, connections);
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const incomingOf = new Map<string, Connection[]>();
  for (const connection of connections) {
    const list = incomingOf.get(connection.toNode);
    if (list) list.push(connection);
    else incomingOf.set(connection.toNode, [connection]);
  }
  for (const list of incomingOf.values()) list.sort((a, b) => a.toPort - b.toPort);

  const shapes = new Map<string, NodeShapes>();
  // The layers with no TF.js layer are built by PyTorch when Train runs there; their shapes are the portable format's own, read from compiling the graph once.
  let compiled: Lowered | null = null;
  const issues: ShapeIssue[] = [];
  const drafts: { issue: ShapeIssue; candidates: ({ fix: GraphFix } | { spec: FixSpec })[]; node: BuilderNodeData; incoming: Connection[] }[] = [];

  const record = (node: BuilderNodeData, incoming: Connection[], draft: IssueDraft, resolved: GraphFix[] = []) => {
    const connection = draft.port !== null ? incoming[draft.port] : undefined;
    const base = `${draft.code}:${node.id}${connection ? `:${connection.id}` : ""}`;
    const duplicates = issues.filter((i) => i.id === base || i.id.startsWith(`${base}#`)).length;
    const issue: ShapeIssue = {
      id: duplicates ? `${base}#${duplicates + 1}` : base,
      code: draft.code,
      severity: draft.severity,
      nodeId: node.id,
      ...(connection ? { connectionId: connection.id } : null),
      message: draft.message,
      ...(draft.detail ? { detail: draft.detail } : null),
      fails: draft.fails ?? draft.severity === "error",
      fixes: [],
    };
    issues.push(issue);
    drafts.push({ issue, candidates: [...resolved.map((fix) => ({ fix })), ...(draft.fixes ?? []).map((spec) => ({ spec }))], node, incoming });
  };

  for (const node of order) {
    const def = getLayerDef(node.type);
    const incoming = incomingOf.get(node.id) ?? [];
    const sourceShapes = incoming.map((c) => shapes.get(c.fromNode)?.output ?? null);
    const unknown = (reason: NodeShapes["unknown"], build: NodeShapes["build"] = "built") => {
      shapes.set(node.id, { inputs: sourceShapes, output: null, params: 0, trainable: 0, build, unknown: reason });
    };
    if (!def || UNCHECKED_TYPES.has(node.type) || !RULES[node.type]) {
      unknown("unchecked");
      continue;
    }
    const wanted = def.inputs;
    if (wanted > 0 && incoming.length === 0) {
      unknown("upstream");
      continue;
    }
    const builtByPyTorch = ctx.pytorch === true && isPyTorchOnlyLayerType(node.type);
    if (sourceShapes.some((s) => s === null)) {
      // An earlier layer is wrong or unknown: this one waits for it, without a mark of its own. A layer the browser leaves out is still said so.
      if (SKIPPED_TYPES.has(node.type) && !builtByPyTorch) {
        const result = RULES[node.type]({ node, name: nameOf(node.id), inputs: [], ctx, sources: [] });
        for (const draft of result.issues ?? []) record(node, incoming, draft);
        shapes.set(node.id, { inputs: sourceShapes, output: null, params: 0, trainable: 0, build: "skipped", unknown: "unchecked" });
      } else {
        unknown("upstream");
      }
      continue;
    }
    if (builtByPyTorch) {
      compiled ??= lowerGraph(graph);
      const dims = compiled.nodeShapes.get(node.id);
      const blockers = compiled.diagnostics.filter((d) => d.severity === "blocker" && d.nodeId === node.id);
      for (const diagnostic of blockers) record(node, incoming, { code: "E5", severity: "error", port: incoming.length > 0 ? 0 : null, fails: true, message: diagnostic.message, fixes: [] });
      // Compiling stopped before this layer for a reason that is not its own: it waits, as a layer after a wrong one does.
      if (!dims && blockers.length === 0) {
        unknown("upstream");
        continue;
      }
      const opIds = new Set(compiled.opsOfNode.get(node.id) ?? []);
      const params = compiled.parameters.filter((p) => opIds.has(p.name.split(".")[0])).reduce((sum, p) => sum + p.shape.reduce((a, b) => a * b, 1), 0);
      shapes.set(node.id, { inputs: sourceShapes, output: dims ? [...dims] : null, params, trainable: params, build: "built", ...(dims ? null : { unknown: "error" as const }) });
      continue;
    }
    const result: RuleResult = RULES[node.type]({ node, name: nameOf(node.id), inputs: sourceShapes as Shape[], ctx, sources: incoming.map((c) => nameOf(c.fromNode)) });
    for (const draft of result.issues ?? []) record(node, incoming, draft);
    const build = result.build ?? "built";
    shapes.set(node.id, {
      inputs: sourceShapes,
      output: result.output,
      params: result.params ?? 0,
      trainable: result.trainable ?? result.params ?? 0,
      ...(result.derived ? { derived: result.derived } : null),
      build,
      ...(result.output === null && build !== "not-a-layer" ? { unknown: build === "skipped" ? ("unchecked" as const) : ("error" as const) } : null),
    });
  }
  // Nodes on a cycle are not in `order`: they get nothing, and validateGraph says why.
  for (const node of nodes) if (!shapes.has(node.id)) shapes.set(node.id, { inputs: [], output: null, params: 0, trainable: 0, build: "built", unknown: "upstream" });

  // ── the end of the model ───────────────────────────────────────────────────────────────────────────────────────────────────────
  let end: ShapeReport["end"] = null;
  const outputNode = order.find((n) => n.type === "output");
  const outputIncoming = outputNode ? incomingOf.get(outputNode.id)?.[0] : undefined;
  if (outputNode && outputIncoming) end = { nodeId: outputIncoming.fromNode, connectionId: outputIncoming.id, shape: shapes.get(outputIncoming.fromNode)?.output ?? null };
  else {
    const stacked = order.filter((n) => !NOT_STACKED.has(n.type) && shapes.get(n.id)?.build !== "not-a-layer");
    const lastLayer = stacked[stacked.length - 1];
    if (lastLayer) end = { nodeId: lastLayer.id, shape: shapes.get(lastLayer.id)?.output ?? null };
  }
  if (end && ctx.head && end.shape) {
    const sizedByUnits = getLayerDef(byId.get(end.nodeId)?.type ?? "")?.fields.some((f) => f.key === "units");
    const wantedSize = ctx.head.classes;
    const per = ctx.head.taskType === "classification" ? "one per class" : ctx.head.taskType === "binary" ? "one probability" : "one number";
    const holder = outputNode ?? byId.get(end.nodeId)!;
    const holderIncoming = incomingOf.get(holder.id) ?? [];
    const flat = end.shape.length === 1;
    if (!flat) {
      // A Dense that works on each position of a grid is usually why the model ends in one: a Flatten before it mends both.
      const culprit = drafts.find((d) => d.issue.code === "E2");
      const culpritFix: GraphFix[] = culprit && culprit.incoming[0] ? [{ kind: "insert", label: `Insert Flatten before ${nameOf(culprit.node.id)}`, connectionId: culprit.incoming[0].id, layer: "flatten" }] : [];
      record(
        holder,
        holderIncoming,
        {
          code: "E6",
          severity: "error",
          port: outputNode && outputIncoming ? 0 : null,
          fails: true,
          message: `The model ends in ${formatShape(end.shape)} numbers per example, but target “${ctx.head.targetColumn}” needs ${wantedSize} (${per}).`,
          fixes: [{ kind: "insert", label: "Insert Flatten at the end", layer: "flatten", port: 0 }],
        },
        culpritFix,
      );
    } else if (!sizedByUnits && end.shape[0] !== null && end.shape[0] !== wantedSize) {
      const activation = ctx.head.taskType === "regression" ? "none" : ctx.head.taskType === "binary" ? "sigmoid" : "softmax";
      record(holder, holderIncoming, {
        code: "E6",
        severity: "error",
        port: outputNode && outputIncoming ? 0 : null,
        fails: true,
        message: `The model ends in ${end.shape[0]} numbers per example, but target “${ctx.head.targetColumn}” needs ${wantedSize} (${per}).`,
        fixes: [{ kind: "insert", label: `Insert Dense with ${wantedSize} ${wantedSize === 1 ? "unit" : "units"}`, layer: "dense", config: { units: wantedSize, activation }, port: 0 }],
      });
    }
  }

  // ── fixes: each one tried on a copy, and kept only if it removes the issue it is for ───────────────────────────────────────────
  if (options.fixes !== false && drafts.length > 0) {
    const errorsBefore = issues.filter((i) => i.severity === "error").length;
    const endRank = end?.shape?.length ?? 0;
    drafts.slice(0, MAX_ISSUES_WITH_FIXES).forEach(({ issue, candidates, node, incoming }) => {
      for (const candidate of candidates) {
        const fix = "fix" in candidate ? candidate.fix : resolveFix(candidate.spec, node, incoming, graph, shapes);
        if (!fix) continue;
        const next = applyGraphFix(graph, fix, trialIds());
        if (!next) continue;
        const after = inferGraphShapes(next, ctx, { fixes: false });
        const stillThere = after.issues.some((i) => i.code === issue.code && i.nodeId === issue.nodeId);
        // The end of the model getting closer to what the target needs counts as progress, though the same issue is still there.
        const closer = issue.code === "E6" && (after.end?.shape?.length ?? Infinity) < endRank;
        const errorsAfter = after.issues.filter((i) => i.severity === "error").length;
        if ((!stillThere || closer) && errorsAfter <= errorsBefore) issue.fixes.push(fix);
      }
    });
  }

  // ── edges ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
  const edges = new Map<string, EdgeShape>();
  for (const connection of connections) edges.set(connection.id, { shape: shapes.get(connection.fromNode)?.output ?? null, issueIds: [] });
  for (const issue of issues) {
    if (!issue.connectionId) continue;
    const edge = edges.get(issue.connectionId);
    if (!edge) continue;
    edge.issueIds.push(issue.id);
    edge.severity = worst(edge.severity, issue.severity);
  }
  void byId;
  return { nodes: shapes, edges, issues, end };
}
