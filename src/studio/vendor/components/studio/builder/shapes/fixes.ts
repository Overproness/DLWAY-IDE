// Applying a fix to a graph, as one pure function the reducer and the engine's own "try it on a copy" both use.

import { getDefaultConfig, getLayerDef } from "../layerRegistry";
import { insertOnConnection } from "../graph";
import type { BuilderNodeData, Connection, ModelGraph } from "../types";
import type { GraphFix } from "./types";

/** Ids for the layer and connection a fix may add. */
export interface FixIds {
  node: string;
  connection: string;
}

/**
 * The graph with `fix` applied, or null when it cannot be (the layer or connection is gone, or taking a layer out would leave its other inputs without a
 * source). Never changes its argument.
 */
export function applyGraphFix(graph: ModelGraph, fix: GraphFix, ids: FixIds): ModelGraph | null {
  switch (fix.kind) {
    case "set":
    case "auto": {
      const target = graph.nodes.find((n) => n.id === fix.nodeId);
      if (!target) return null;
      return { ...graph, nodes: graph.nodes.map((n) => (n.id === fix.nodeId ? { ...n, config: { ...n.config, [fix.key]: fix.value } } : n)) };
    }
    case "insert": {
      const layer: BuilderNodeData = { id: ids.node, type: fix.layer, x: 0, y: 0, config: { ...getDefaultConfig(fix.layer), ...fix.config } };
      return insertOnConnection(graph, fix.connectionId, layer, ids.connection);
    }
    case "remove": {
      const node = graph.nodes.find((n) => n.id === fix.nodeId);
      if (!node) return null;
      const incoming = graph.connections.filter((c) => c.toNode === node.id).sort((a, b) => a.toPort - b.toPort);
      const outgoing = graph.connections.filter((c) => c.fromNode === node.id);
      const inputsOfLayer = getLayerDef(node.type)?.inputs ?? 1;
      if (inputsOfLayer > 1 && incoming.length > 1) return null;
      const bridge: Connection[] = incoming.length === 1 ? outgoing.map((out, index) => ({ id: `${ids.connection}_${index}`, fromNode: incoming[0].fromNode, fromPort: incoming[0].fromPort, toNode: out.toNode, toPort: out.toPort })) : [];
      return {
        ...graph,
        nodes: graph.nodes.filter((n) => n.id !== node.id),
        connections: [...graph.connections.filter((c) => c.fromNode !== node.id && c.toNode !== node.id), ...bridge],
      };
    }
  }
}

/** A unique id pair for a trial, so a fix tried on a copy cannot collide with a real layer. */
let trial = 0;
export const trialIds = (): FixIds => ({ node: `__shape_trial_${++trial}`, connection: `__shape_trial_link_${trial}` });
