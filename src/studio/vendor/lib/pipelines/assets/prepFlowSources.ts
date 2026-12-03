// What a saved PrepFlow workflow reads and produces, without importing PrepFlow's runtime (this
// runs in the pipeline editor's asset panel and node config, which must stay light). `graph` is the
// asset's `metadata.graph` — a serialized PrepFlow graph plus the fields PrepFlowPanel's save adds.

export interface PrepFlowSourceInfo {
  /** The source node's id in the saved graph — the key a pipeline node's `sources` map uses. */
  nodeId: string;
  datasetId: string;
  datasetName: string;
}

interface LooseGraph {
  nodes?: { id?: unknown; data?: { kind?: unknown; datasetId?: unknown; datasetName?: unknown } }[];
  outputNodeId?: unknown;
}

/** The workflow's source nodes, or null when it can't run as a pipeline node: no saved graph (a
 *  workflow saved before graphs were persisted), no designated output node, or no sources. */
export function listPrepFlowSources(graph: unknown): PrepFlowSourceInfo[] | null {
  const g = graph as LooseGraph | undefined;
  if (!g || !Array.isArray(g.nodes) || typeof g.outputNodeId !== "string" || !g.outputNodeId) return null;
  const sources: PrepFlowSourceInfo[] = [];
  for (const node of g.nodes) {
    if (node?.data?.kind !== "source") continue;
    if (typeof node.id !== "string" || typeof node.data.datasetId !== "string") continue;
    sources.push({
      nodeId: node.id,
      datasetId: node.data.datasetId,
      datasetName: typeof node.data.datasetName === "string" ? node.data.datasetName : node.data.datasetId,
    });
  }
  return sources.length > 0 ? sources : null;
}

interface ChainGraph {
  nodes?: { id?: unknown; data?: { kind?: unknown; datasetId?: unknown; datasetName?: unknown } }[];
  edges?: { source?: unknown; target?: unknown }[];
  outputNodeId?: unknown;
}

export type LinearChain = { ok: true; sourceDatasetId: string; sourceDatasetName: string; stepCount: number } | { ok: false; reason: string };

/** Follows a workflow back from its output node to the one source it reads, without importing
 *  PrepFlow's runtime. A chain is what can be fitted once and replayed elsewhere: a join or union along
 *  the way needs a second dataset every time, and a path that never reaches a source isn't runnable.
 *  Other sources on the canvas that the output doesn't depend on don't matter. */
export function traceLinearChain(graph: unknown): LinearChain {
  const g = graph as ChainGraph | undefined;
  if (!g || !Array.isArray(g.nodes) || !Array.isArray(g.edges) || typeof g.outputNodeId !== "string" || !g.outputNodeId) {
    return { ok: false, reason: "has no saved graph with an output node" };
  }
  const byId = new Map(g.nodes.map((n) => [n.id, n]));
  let cursor = g.outputNodeId as string;
  let stepCount = 0;
  for (let hops = 0; hops <= g.nodes.length; hops++) {
    const node = byId.get(cursor);
    if (!node?.data) return { ok: false, reason: "is missing a node its output depends on" };
    if (node.data.kind === "source") {
      if (typeof node.data.datasetId !== "string") return { ok: false, reason: "has a source with no dataset" };
      const name = typeof node.data.datasetName === "string" ? node.data.datasetName : node.data.datasetId;
      return { ok: true, sourceDatasetId: node.data.datasetId, sourceDatasetName: name, stepCount };
    }
    const incoming = g.edges.filter((e) => e.target === cursor);
    if (incoming.length === 0) return { ok: false, reason: "has a step that isn't connected to a source" };
    if (incoming.length > 1) return { ok: false, reason: "combines two datasets" };
    if (node.data.kind === "step") stepCount++;
    cursor = incoming[0].source as string;
  }
  return { ok: false, reason: "contains a cycle" };
}
