// A request the canvas's command layer understood (lib/ai/canvas/commands.ts), made into a PROPOSAL: the graph the edit would leave, written out as a few plain lines, and
// checked first. Nothing here touches the canvas. The command bar shows the proposal and, on Apply, the Builder commits the graph as one undoable edit.
//
// How it stays honest (module plan M12 §4.3):
//   • every command is run through the editor's own reducer, on a copy, so "add dropout after Dense 1" lands exactly where the same edit made by hand would;
//   • the copy is then checked by the same engine the canvas uses (validateGraph, with the shape engine inside it). An edit that adds an ERROR is not proposed: the
//     engine's own message is the answer. A warning the edit adds is shown beside the proposal. Problems the edit does not add are not its business;
//   • a request that cannot be made as written (a layer that feeds two others and no place named, a connection that would close a loop) is refused with the reason,
//     never made up as something near it.

import type { CanvasCommand, Fields, LayerRef, Position } from "@/lib/ai/canvas/commands";
import { connectionRefusal } from "./hubGraph";
import { canConnect, findTail, freeInputPort, nextConnectionId, nextNodeId } from "./graph";
import { editorReducer, initialEditorState, type EditorAction, type EditorState } from "./editorState";
import { getLayerDef, type FieldDef } from "./layerRegistry";
import { layerNames } from "./nodeMeta";
import { formatShape, inferGraphShapes, shapeContextFor, type FixIds } from "./shapes";
import type { BuilderNodeData, ModelGraph, SharedDataset, TrainingSettings } from "./types";
import { validateGraph, type GraphProblem } from "./validation";

export interface ProposalContext {
  dataset?: SharedDataset | null;
  /** The training settings now, so a change can say what it was. */
  training?: Pick<TrainingSettings, "epochs" | "batchSize" | "seed">;
  /** Ids for the layers and connections an edit adds. The Builder's own generators by default; a test gives counters. */
  ids?: { node: () => string; connection: () => string };
}

export interface Proposal {
  /** The graph the proposal was made from: Apply is only offered while the canvas still holds it. */
  before: ModelGraph;
  /** The graph the edit leaves. */
  graph: ModelGraph;
  /** The layers the edit added, to select once it is applied. */
  added: string[];
  /** One line each, in the canvas's names: what is added, removed, set, connected, and what now flows into a layer. */
  lines: string[];
  /** Problems the edit adds that are not errors. */
  warnings: string[];
  /** How many problems the edit removes. */
  fixed: number;
  /** Training settings the request changes (they live in the Training dialog, not in the graph, and are not part of Undo). */
  training: Partial<Pick<TrainingSettings, "epochs" | "batchSize" | "seed">> | null;
}

export type ProposalOutcome = { ok: true; proposal: Proposal } | { ok: false; reason: string };

/** Stops the request with a reason. Thrown inside, caught at the door, never leaves this module. */
class Refusal extends Error {}
const refuse = (reason: string): never => {
  throw new Refusal(reason);
};

const NOT_EDITED = new Set(["input", "output"]);

// ---- fields ---------------------------------------------------------------------------------------------------------------------------------

/** The config a request's fields mean for a layer, checked against what the registry accepts for each. */
function configFrom(type: string, fields: Fields): Record<string, string | number> {
  const def = getLayerDef(type);
  if (!def) return refuse(`“${type}” is not a layer this canvas knows.`);
  const out: Record<string, string | number> = {};
  for (const [key, raw] of Object.entries(fields)) {
    const field: FieldDef | undefined = def.fields.find((f) => f.key === key);
    if (!field) return refuse(`${def.label} has no “${key.replace(/_/g, " ")}” setting.`);
    if (field.type === "number" || field.type === "slider") {
      const value = Number(raw);
      if (!Number.isFinite(value)) return refuse(`${field.label} needs a number.`);
      if ((field.min !== undefined && value < field.min) || (field.max !== undefined && value > field.max)) return refuse(`${def.label} ${field.label.toLowerCase()} must be between ${field.min ?? "any"} and ${field.max ?? "any"}.`);
      out[key] = value;
    } else if (field.type === "select") {
      if (!field.options?.some((o) => o.value === String(raw))) return refuse(`${def.label} ${field.label.toLowerCase()} must be one of ${field.options?.map((o) => o.label).join(", ")}.`);
      out[key] = String(raw);
    } else {
      out[key] = raw;
    }
  }
  return out;
}

// ---- placing layers -------------------------------------------------------------------------------------------------------------------------

interface Env {
  ids: { node: () => string; connection: () => string };
  added: string[];
  training: Proposal["training"];
  dataset: SharedDataset | null;
}

/** Where new layers go: after `sourceId`, on `connectionId` when the place is a particular connection. An empty source is an empty canvas. */
interface Anchor {
  sourceId: string;
  connectionId?: string;
}

const step = (state: EditorState, action: EditorAction): EditorState => editorReducer(state, action);

function nameOf(graph: ModelGraph, id: string): string {
  return layerNames(graph.nodes).get(id) ?? "that layer";
}

function nodeOf(graph: ModelGraph, ref: LayerRef): BuilderNodeData {
  return graph.nodes.find((n) => n.id === ref.id) ?? refuse(`${ref.name} is no longer on the canvas.`);
}

function anchorOf(graph: ModelGraph, position: Position): Anchor {
  const names = layerNames(graph.nodes);
  const called = (id: string) => names.get(id) ?? "that layer";
  switch (position.at) {
    case "end": {
      if (graph.nodes.length === 0) return { sourceId: "" };
      const tail = findTail(graph);
      if (!tail) return refuse("The model has more than one end, so say where: for example “after Dense 2”.");
      return { sourceId: tail.id };
    }
    case "start": {
      const input = graph.nodes.find((n) => n.type === "input");
      return input ? { sourceId: input.id } : refuse("There is no Input layer to start from.");
    }
    case "after": {
      const ref = nodeOf(graph, position.ref);
      if ((getLayerDef(ref.type)?.outputs ?? 0) === 0) return refuse(`${called(ref.id)} passes nothing on, so nothing can follow it.`);
      const outgoing = graph.connections.filter((c) => c.fromNode === ref.id);
      if (outgoing.length > 1) return refuse(`${called(ref.id)} feeds ${outgoing.length} layers (${outgoing.map((c) => called(c.toNode)).join(", ")}). Say which connection: for example “between ${called(ref.id)} and ${called(outgoing[0].toNode)}”.`);
      return { sourceId: ref.id };
    }
    case "before": {
      const ref = nodeOf(graph, position.ref);
      const incoming = graph.connections.filter((c) => c.toNode === ref.id);
      if (incoming.length === 0) return refuse(`Nothing feeds ${called(ref.id)}, so nothing can go before it.`);
      if (incoming.length > 1) return refuse(`${called(ref.id)} takes ${incoming.length} inputs (${incoming.map((c) => called(c.fromNode)).join(", ")}). Say which connection: for example “between ${called(incoming[0].fromNode)} and ${called(ref.id)}”.`);
      return { sourceId: incoming[0].fromNode, connectionId: incoming[0].id };
    }
    case "between": {
      const from = nodeOf(graph, position.from);
      const to = nodeOf(graph, position.to);
      const connection = graph.connections.find((c) => c.fromNode === from.id && c.toNode === to.id);
      return connection ? { sourceId: from.id, connectionId: connection.id } : refuse(`${called(from.id)} does not feed ${called(to.id)} directly.`);
    }
  }
}

/** One layer after `anchor`: on the connection it names, on the only one the source has, or at the source's end. */
function place(state: EditorState, anchor: Anchor, layer: string, config: Record<string, string | number>, env: Env): { state: EditorState; id: string } {
  const def = getLayerDef(layer);
  if (!def) return refuse(`“${layer}” is not a layer this canvas knows.`);
  const id = env.ids.node();
  const item = { layer, id, connectionId: env.ids.connection(), config };
  const outgoing = state.graph.connections.filter((c) => c.fromNode === anchor.sourceId);
  let next: EditorState;
  if (anchor.connectionId) next = step(state, { type: "insert", connectionId: anchor.connectionId, item });
  else if (!anchor.sourceId) next = step({ ...state, selected: [] }, { type: "add", items: [item], center: { x: 0, y: 0 } });
  else if (outgoing.length === 0) next = step({ ...state, selected: [anchor.sourceId] }, { type: "add", items: [item], center: { x: 0, y: 0 } });
  else if (outgoing.length === 1) next = step(state, { type: "insert", connectionId: outgoing[0].id, item });
  else return refuse(`${nameOf(state.graph, anchor.sourceId)} feeds more than one layer; say which connection.`);
  const made = next.graph.nodes.find((n) => n.id === id);
  if (!made) return refuse(`${def.label} cannot go there.`);
  // Added after a layer it may not follow, the reducer still adds it, unconnected. A request is not "done" that leaves a layer lying loose.
  if (def.inputs > 0 && !next.graph.connections.some((c) => c.toNode === id)) return refuse(`${def.label} cannot follow ${anchor.sourceId ? nameOf(state.graph, anchor.sourceId) : "an empty canvas"}.`);
  env.added.push(id);
  return { state: { ...next, selected: state.selected }, id };
}

/** Layers one after another from an anchor. Returns the state and the ids in order. */
function placeSequence(state: EditorState, anchor: Anchor, layers: [string, Record<string, string | number>][], env: Env): { state: EditorState; ids: string[] } {
  const ids: string[] = [];
  let at = anchor;
  let current = state;
  for (const [layer, config] of layers) {
    const placed = place(current, at, layer, config, env);
    current = placed.state;
    ids.push(placed.id);
    at = { sourceId: placed.id };
  }
  return { state: current, ids };
}

// ---- blocks ---------------------------------------------------------------------------------------------------------------------------------

/** The shape that comes out of `id` on `graph`, from the shape engine. */
function outputShape(graph: ModelGraph, id: string, dataset: SharedDataset | null): (number | null)[] | null {
  const report = inferGraphShapes(graph, shapeContextFor(dataset, graph.nodes));
  return report.nodes.get(id)?.output ?? null;
}

function convBlockLayers(fields: Fields): [string, Record<string, string | number>][] {
  const filters = Number(fields.filters ?? 32);
  const kernel = Number(fields.kernel ?? 3);
  return [
    ["conv2d", configFrom("conv2d", { out_channels: filters, kernel_size: kernel, padding: "same", activation: "none" })],
    // 0 lets the layer follow its input, so the block fits wherever it is put.
    ["batch_norm", { num_features: 0 }],
    ["relu", {}],
    ...(fields.pool ? ([["max_pool2d", configFrom("max_pool2d", { kernel_size: 2 })]] as [string, Record<string, string | number>][]) : []),
  ];
}

function applyBlock(state: EditorState, block: "conv" | "residual" | "head", fields: Fields, position: Position, env: Env): EditorState {
  const anchor = anchorOf(state.graph, position);
  if (block === "conv") return placeSequence(state, anchor, convBlockLayers(fields), env).state;

  if (block === "residual") {
    if (!anchor.sourceId) return refuse("A residual block needs layers before it: it adds its result to what flows into it.");
    const sourceShape = outputShape(state.graph, anchor.sourceId, env.dataset);
    if (!sourceShape || sourceShape.length !== 3) return refuse(`A residual block works on pictures, and ${nameOf(state.graph, anchor.sourceId)} does not give one (it gives ${formatShape(sourceShape)}).`);
    const channels = sourceShape[2];
    const filters = Number(fields.filters ?? channels ?? 32);
    const kernel = Number(fields.kernel ?? 3);
    const conv = (): [string, Record<string, string | number>] => ["conv2d", configFrom("conv2d", { out_channels: filters, kernel_size: kernel, padding: "same", activation: "none" })];
    const main = placeSequence(state, anchor, [conv(), ["batch_norm", { num_features: 0 }], ["relu", {}], conv(), ["batch_norm", { num_features: 0 }], ["add", {}], ["relu", {}]], env);
    let current = main.state;
    const addId = main.ids[5];
    let skipFrom = anchor.sourceId;
    // The skip adds its input to the block's result, so they must be the same size: a 1 × 1 convolution carries it over when the number of channels changes.
    if (channels !== filters) {
      const projectionId = env.ids.node();
      const projected = step({ ...current, selected: [anchor.sourceId] }, { type: "add", items: [{ layer: "conv2d", id: projectionId, connectionId: env.ids.connection(), config: configFrom("conv2d", { out_channels: filters, kernel_size: 1, padding: "same", activation: "none" }) }], center: { x: 0, y: 0 } });
      if (!projected.graph.nodes.some((n) => n.id === projectionId) || !projected.graph.connections.some((c) => c.toNode === projectionId)) return refuse("The skip connection's projection could not be added.");
      env.added.push(projectionId);
      current = { ...projected, selected: current.selected };
      skipFrom = projectionId;
    }
    const joined = step(current, { type: "connect", id: env.ids.connection(), from: skipFrom, fromPort: 0, to: addId, toPort: 1 });
    if (joined === current) return refuse("The skip connection could not be drawn.");
    return joined;
  }

  // The classifier head: bring the picture or sequence down to a row, a hidden layer, dropout, and one unit per class.
  const classes = fields.classes !== undefined ? Number(fields.classes) : (shapeContextFor(env.dataset, state.graph.nodes).head?.classes ?? null);
  if (!classes || classes < 2) return refuse("How many classes should the head predict? Say it in the request: for example “add a classifier head with 10 classes”.");
  const shape = anchor.sourceId ? outputShape(state.graph, anchor.sourceId, env.dataset) : null;
  const rows: [string, Record<string, string | number>][] = [];
  if (shape && shape.length === 3) rows.push(["global_avg_pool2d", {}]);
  else if (!shape || shape.length > 1) rows.push(["flatten", {}]);
  rows.push(["dense", configFrom("dense", { units: Number(fields.units ?? 128), activation: "relu" })]);
  rows.push(["dropout", configFrom("dropout", { p: 0.3 })]);
  rows.push(["dense", configFrom("dense", { units: classes, activation: "softmax" })]);
  return placeSequence(state, anchor, rows, env).state;
}

// ---- commands -------------------------------------------------------------------------------------------------------------------------------

function applyCommand(state: EditorState, command: CanvasCommand, env: Env, training: Pick<TrainingSettings, "epochs" | "batchSize" | "seed"> | undefined): EditorState {
  const graph = state.graph;
  switch (command.op) {
    case "add": {
      const config = configFrom(command.type, command.fields);
      // As in a conv block: a BatchNorm nobody gave a size follows its input. The default of 64 fits few places, and the PyTorch export fails where it does not.
      if (command.type === "batch_norm" && command.fields.num_features === undefined) config.num_features = 0;
      return place(state, anchorOf(graph, command.position), command.type, config, env).state;
    }
    case "block":
      return applyBlock(state, command.block, command.fields, command.position, env);
    case "remove": {
      let current = state;
      for (const ref of command.refs) {
        const node = nodeOf(current.graph, ref);
        if (NOT_EDITED.has(node.type)) return refuse(`${ref.name} is an end of the model. Remove it by hand if you mean to.`);
        const next = step(current, { type: "fix", fix: { kind: "remove", label: `Remove ${ref.name}`, nodeId: node.id }, ids: { node: env.ids.node(), connection: env.ids.connection() } satisfies FixIds });
        if (next === current) return refuse(`${ref.name} merges several inputs, so taking it out would leave them without a place to go. Disconnect them first.`);
        current = next;
      }
      return current;
    }
    case "set": {
      const node = nodeOf(graph, command.ref);
      const patch = configFrom(node.type, command.fields);
      return step(state, { type: "config", id: node.id, patch, at: 0 });
    }
    case "connect": {
      const from = nodeOf(graph, command.from);
      const to = nodeOf(graph, command.to);
      if ((getLayerDef(from.type)?.outputs ?? 0) === 0) return refuse(`${command.from.name} passes nothing on.`);
      const port = freeInputPort(graph.connections, to);
      if (port === null) return refuse(`${command.to.name} has no free input: ${(getLayerDef(to.type)?.inputs ?? 0) === 0 ? "it takes none" : "all of them are connected already"}.`);
      const why = connectionRefusal(graph.nodes, from.id, to.id, graph.connections);
      if (why) return refuse(why);
      if (!canConnect(graph.connections, from.id, to.id, port)) return refuse(graph.connections.some((c) => c.fromNode === from.id && c.toNode === to.id) ? `${command.from.name} is connected to ${command.to.name} already.` : `Connecting ${command.from.name} to ${command.to.name} would make a loop.`);
      const used = new Set(graph.connections.filter((c) => c.fromNode === from.id).map((c) => c.fromPort));
      const fromPort = [...Array(getLayerDef(from.type)?.outputs ?? 1).keys()].find((p) => !used.has(p)) ?? 0;
      return step(state, { type: "connect", id: env.ids.connection(), from: from.id, fromPort, to: to.id, toPort: port });
    }
    case "disconnect": {
      const connection = graph.connections.find((c) => c.fromNode === command.from.id && c.toNode === command.to.id);
      if (!connection) return refuse(`${command.from.name} is not connected to ${command.to.name}.`);
      return step(state, { type: "remove", ids: [], connections: [connection.id] });
    }
    case "rename": {
      const node = nodeOf(graph, command.ref);
      const key = node.type === "output" ? "name" : node.type === "group_box" ? "label" : null;
      if (!key) return refuse("Layers are named for their kind (Dense, Conv2D), numbered from the top. Only an Output head or a group box has a name of its own to change.");
      return step(state, { type: "config", id: node.id, patch: { [key]: command.name }, at: 0 });
    }
    case "training": {
      const { learningRate, ...rest } = command.settings;
      if (learningRate !== undefined) {
        const optimizers = graph.nodes.filter((n) => getLayerDef(n.type)?.category === "Optimizer");
        if (optimizers.length === 0) return refuse("There is no optimizer layer to take a learning rate. Add one (Adam, for example) first.");
        if (optimizers.length > 1) return refuse(`There are ${optimizers.length} optimizers (${optimizers.map((n) => nameOf(graph, n.id)).join(", ")}). Say which: “set ${nameOf(graph, optimizers[0].id)} learning rate to ${learningRate}”.`);
        const field = getLayerDef(optimizers[0].type)?.fields.find((f) => f.key === "lr");
        if (!field) return refuse(`${nameOf(graph, optimizers[0].id)} has no learning rate.`);
        const patch = configFrom(optimizers[0].type, { lr: learningRate });
        state = step(state, { type: "config", id: optimizers[0].id, patch, at: 0 });
      }
      const changes: NonNullable<Proposal["training"]> = {};
      if (rest.epochs !== undefined && rest.epochs !== training?.epochs) changes.epochs = rest.epochs;
      if (rest.batchSize !== undefined && rest.batchSize !== training?.batchSize) changes.batchSize = rest.batchSize;
      if (rest.seed !== undefined && rest.seed !== training?.seed) changes.seed = rest.seed;
      if (Object.keys(changes).length > 0) env.training = { ...(env.training ?? {}), ...changes };
      return state;
    }
  }
}

// ---- describing -----------------------------------------------------------------------------------------------------------------------------

const joinNames = (names: string[]): string => (names.length <= 1 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`);

/** Problems are told apart by what they are about, not by their ids, which carry the id of a connection an edit may have replaced. */
const problemKey = (problem: GraphProblem): string => (problem.code ? `${problem.code}:${problem.nodeId ?? ""}` : problem.id);

/** Whether `to` still follows `from` once the layers in `added` are counted: the connection between them was not cut, a layer was put on it. */
function reachesThroughAdded(graph: ModelGraph, from: string, to: string, added: ReadonlySet<string>): boolean {
  const seen = new Set<string>();
  const stack = graph.connections.filter((c) => c.fromNode === from && added.has(c.toNode)).map((c) => c.toNode);
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    for (const c of graph.connections) {
      if (c.fromNode !== id) continue;
      if (c.toNode === to) return true;
      if (added.has(c.toNode)) stack.push(c.toNode);
    }
  }
  return false;
}

function describeChange(before: ModelGraph, after: ModelGraph, added: string[], training: Proposal["training"], current: ProposalContext["training"], dataset: SharedDataset | null): string[] {
  const lines: string[] = [];
  const namesBefore = layerNames(before.nodes);
  const namesAfter = layerNames(after.nodes);
  const idsBefore = new Set(before.nodes.map((n) => n.id));
  const idsAfter = new Set(after.nodes.map((n) => n.id));

  const addedNames = added.filter((id) => idsAfter.has(id)).map((id) => namesAfter.get(id) ?? id);
  if (addedNames.length > 0) lines.push(`Adds ${joinNames(addedNames)}.`);
  const removed = before.nodes.filter((n) => !idsAfter.has(n.id)).map((n) => namesBefore.get(n.id) ?? n.type);
  if (removed.length > 0) lines.push(`Removes ${joinNames(removed)}.`);

  for (const node of after.nodes) {
    const was = before.nodes.find((n) => n.id === node.id);
    if (!was) continue;
    const def = getLayerDef(node.type);
    for (const key of Object.keys(node.config)) {
      if (was.config[key] === node.config[key]) continue;
      const label = def?.fields.find((f) => f.key === key)?.label ?? key;
      lines.push(`${namesAfter.get(node.id) ?? node.type}: ${label.toLowerCase()} ${was.config[key] ?? "unset"} → ${node.config[key]}.`);
    }
  }

  const pairs = (graph: ModelGraph) => new Set(graph.connections.map((c) => `${c.fromNode}>${c.toNode}`));
  const pairsBefore = pairs(before);
  const pairsAfter = pairs(after);
  const fresh: ReadonlySet<string> = new Set(added);
  for (const c of after.connections) {
    if (pairsBefore.has(`${c.fromNode}>${c.toNode}`) || fresh.has(c.fromNode) || fresh.has(c.toNode) || !idsBefore.has(c.fromNode) || !idsBefore.has(c.toNode)) continue;
    lines.push(`Connects ${namesAfter.get(c.fromNode)} to ${namesAfter.get(c.toNode)}.`);
  }
  for (const c of before.connections) {
    if (pairsAfter.has(`${c.fromNode}>${c.toNode}`) || !idsAfter.has(c.fromNode) || !idsAfter.has(c.toNode)) continue;
    // A layer put on a connection splits it in two; that is "adds", not a disconnection.
    if (reachesThroughAdded(after, c.fromNode, c.toNode, fresh)) continue;
    lines.push(`Disconnects ${namesBefore.get(c.fromNode)} from ${namesBefore.get(c.toNode)}.`);
  }

  // What now flows into a layer that was there already: the line the person checks a change against.
  const shapesBefore = inferGraphShapes(before, shapeContextFor(dataset, before.nodes));
  const shapesAfter = inferGraphShapes(after, shapeContextFor(dataset, after.nodes));
  const shapeLines: string[] = [];
  for (const node of after.nodes) {
    if (!idsBefore.has(node.id) || fresh.has(node.id)) continue;
    const was = shapesBefore.nodes.get(node.id)?.inputs[0];
    const now = shapesAfter.nodes.get(node.id)?.inputs[0];
    if (!was || !now || formatShape(was) === formatShape(now)) continue;
    shapeLines.push(`${namesAfter.get(node.id)} now receives ${formatShape(now)} instead of ${formatShape(was)}.`);
  }
  lines.push(...shapeLines.slice(0, 3));
  if (shapeLines.length > 3) lines.push(`${shapeLines.length - 3} more layers receive a different size.`);

  if (training) {
    const words: [keyof NonNullable<Proposal["training"]>, string][] = [["epochs", "Epochs"], ["batchSize", "Batch size"], ["seed", "Seed"]];
    for (const [key, label] of words) {
      if (training[key] !== undefined) lines.push(`${label}: ${current?.[key] ?? "default"} → ${training[key]}. (Training settings are not part of Undo; change them back in Training.)`);
    }
  }
  return lines;
}

// ---- the door -------------------------------------------------------------------------------------------------------------------------------

/**
 * Runs `commands` one after another on a copy of `graph` and says what that does. Returns the proposal, or the reason the request cannot be made. The graph is never changed.
 */
export function proposeCommands(graph: ModelGraph, commands: readonly CanvasCommand[], context: ProposalContext = {}): ProposalOutcome {
  const dataset = context.dataset ?? null;
  const env: Env = { ids: context.ids ?? { node: nextNodeId, connection: nextConnectionId }, added: [], training: null, dataset };
  try {
    let state = initialEditorState(graph);
    for (const command of commands) state = applyCommand(state, command, env, context.training);
    const after = state.graph;
    if (after === graph && !env.training) return { ok: false, reason: "That is already how the canvas is, so there is nothing to change." };

    const problemsBefore = validateGraph(graph, dataset);
    const problemsAfter = validateGraph(after, dataset);
    const known = new Set(problemsBefore.map(problemKey));
    const introduced = problemsAfter.filter((p) => !known.has(problemKey(p)));
    const broken = introduced.find((p) => p.severity === "error");
    if (broken) return { ok: false, reason: `That would break the model: ${broken.message}${broken.detail ? ` ${broken.detail}` : ""}` };
    const stillThere = new Set(problemsAfter.map(problemKey));
    const afterIds = new Set(after.nodes.map((n) => n.id));

    return {
      ok: true,
      proposal: {
        before: graph,
        graph: after,
        added: env.added.filter((id) => afterIds.has(id)),
        lines: describeChange(graph, after, env.added, env.training, context.training, dataset),
        warnings: introduced.map((p) => p.message),
        fixed: problemsBefore.filter((p) => !stillThere.has(problemKey(p))).length,
        training: env.training,
      },
    };
  } catch (error) {
    if (error instanceof Refusal) return { ok: false, reason: error.message };
    throw error;
  }
}
