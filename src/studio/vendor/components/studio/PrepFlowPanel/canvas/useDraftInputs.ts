"use client";
import { useEffect, useMemo, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { usePrepFlowStore } from "@/lib/ml/preprocessing/prepFlowStore";
import { readPrepFlowSource } from "@/hooks/use-attached-datasets-bridge";
import { runGraph } from "@/lib/ml/preprocessing/graph/graphRunner";
import { inputNodeIdsInOrder } from "@/lib/ml/preprocessing/graph/graphUtils";
import type { DataSource } from "@/lib/dataHub/types";
import type { NodeResult, PrepFlowNode } from "@/lib/ml/preprocessing/graph/types";
import type { Edge } from "@xyflow/react";

/** Every node `nodeId` depends on, and the node itself. */
export function upstreamOf(edges: Edge[], nodeId: string): Set<string> {
  const seen = new Set<string>([nodeId]);
  const queue = [nodeId];
  while (queue.length) {
    for (const id of inputNodeIdsInOrder(edges, queue.shift()!)) {
      if (seen.has(id)) continue;
      seen.add(id);
      queue.push(id);
    }
  }
  return seen;
}

/**
 * The steps leading up to `nodeId` run, so a step whose input is another step can show that step's columns and data without running
 * the whole flow first. It is the same runner a Run uses, on just the part of the graph behind the node, and its results are kept, as
 * a Run's would be. Sources the page has not read yet are read first. The result for `nodeId`, or why there is none.
 */
export async function runUpTo(nodeId: string, datasets: DataSource[]): Promise<NodeResult | undefined> {
  const store = usePrepFlowStore.getState();
  const graph = store.graph;
  if (!graph) return undefined;
  const wanted = upstreamOf(graph.edges, nodeId);
  const nodes: PrepFlowNode[] = graph.nodes.filter((n) => wanted.has(n.id));
  const edges = graph.edges.filter((e) => wanted.has(e.source) && wanted.has(e.target));
  const results: Record<string, NodeResult> = { ...store.nodeResults };
  for (const node of nodes) {
    if (node.data.kind !== "source" || results[node.id]) continue;
    const source = datasets.find((ds) => `source-${ds.id}` === node.id);
    if (!source) continue;
    try {
      results[node.id] = await readPrepFlowSource(source);
    } catch (error) {
      return { status: "error", error: `Couldn't read ${source.name}: ${error instanceof Error ? error.message : String(error)}` };
    }
  }
  let mine: NodeResult | undefined = results[nodeId];
  await runGraph(
    nodes,
    edges,
    results,
    {
      onNodeResult: (id, result) => {
        // Only while the graph is the one this started from: a change meanwhile makes these results stale.
        if (usePrepFlowStore.getState().graph?.nodes.some((n) => n.id === id)) usePrepFlowStore.getState().setNodeResult(id, result);
        if (id === nodeId) mine = result;
      },
      onNodeStatus: (id, status, errorMessage) => {
        if (usePrepFlowStore.getState().graph?.nodes.some((n) => n.id === id)) usePrepFlowStore.getState().updateNodeData(id, { status, errorMessage });
      },
    },
    graph.targetColumns,
  );
  if (!mine) {
    const node = graph.nodes.find((n) => n.id === nodeId);
    const name = node?.data.kind === "step" ? node.data.label || node.data.transformId : "the step before";
    return { status: "error", error: `“${name}” could not run yet: finish its settings, and check that everything before it is connected.` };
  }
  return mine;
}

/** An input can be inspected before its source or wire is saved to the graph, and before the steps behind it have been run. */
export function useDraftInputs(ids: string[]) {
  const saved = usePrepFlowStore(
    useShallow((s) => ids.map((id) => s.nodeResults[id])),
  );
  const datasets = usePrepFlowStore((s) => s.availableDatasets);
  const stepIds = usePrepFlowStore(
    useShallow((s) => (s.graph?.nodes ?? []).filter((n) => n.data.kind === "step").map((n) => n.id)),
  );
  const toLoad = useMemo(
    () =>
      ids.flatMap((id, i) => {
        const source = datasets.find((ds) => `source-${ds.id}` === id);
        return !saved[i] && source ? [source] : [];
      }),
    [ids, saved, datasets],
  );
  // Steps chosen as inputs that have no result yet.
  const toRun = useMemo(
    () => ids.filter((id, i) => !saved[i] && stepIds.includes(id)),
    [ids, saved, stepIds],
  );
  const [loaded, setLoaded] = useState<
    { source: DataSource; result: NodeResult }[]
  >([]);
  const [ran, setRan] = useState<Record<string, NodeResult>>({});
  useEffect(() => {
    if (!toLoad.length) return;
    let active = true;
    void Promise.all(
      toLoad.map(async (source) => {
        try {
          return { source, result: await readPrepFlowSource(source) };
        } catch (error) {
          return {
            source,
            result: {
              status: "error" as const,
              error: error instanceof Error ? error.message : String(error),
            },
          };
        }
      }),
    ).then((results) => {
      if (active) setLoaded(results);
    });
    return () => {
      active = false;
    };
  }, [toLoad]);
  useEffect(() => {
    if (!toRun.length) return;
    let active = true;
    void (async () => {
      const out: Record<string, NodeResult> = {};
      for (const id of toRun) {
        try {
          const result = await runUpTo(id, datasets);
          if (result) out[id] = result;
        } catch (error) {
          out[id] = { status: "error", error: error instanceof Error ? error.message : String(error) };
        }
      }
      if (active) setRan(out);
    })();
    return () => {
      active = false;
    };
  }, [toRun, datasets]);
  return useMemo(
    () =>
      saved.every(Boolean)
        ? saved
        : ids.map(
            (id, i) =>
              saved[i] ??
              ran[id] ??
              loaded.find(
                (entry) =>
                  `source-${entry.source.id}` === id &&
                  datasets.includes(entry.source),
              )?.result,
          ),
    [ids, saved, loaded, ran, datasets],
  );
}
