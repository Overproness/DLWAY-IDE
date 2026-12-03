"use client";

import { useLayoutEffect } from "react";
import { peekProject, setActiveAsset, upsertAsset } from "@/lib/project-store";
import { usePrepFlowStore } from "@/lib/ml/preprocessing/prepFlowStore";
import { deserializeGraph, serializeGraph } from "@/lib/ml/preprocessing/graph/graphSerialization";
import type { PreprocessingGraph } from "@/lib/ml/preprocessing/graph/types";

/** Flush to the owning project before switching, and never carry cached rows between projects. */
export function bindPrepFlowProject(projectId: string | null): () => void {
  const project = projectId ? peekProject(projectId) : null;
  const asset = project?.assets[project.active.prepFlowId ?? ""] ?? Object.values(project?.assets ?? {}).find((item) => item.type === "prepFlow");
  const saved = asset?.metadata.editorGraph ?? asset?.metadata.graph;
  const restored = deserializeGraph(saved);
  const graph: PreprocessingGraph | null = restored && asset ? {
    ...restored, id: asset.id, name: asset.name, version: 1,
    createdAt: asset.createdAt, updatedAt: asset.updatedAt,
    targetColumns: (saved as { targetColumns?: string[] }).targetColumns,
  } : null;
  usePrepFlowStore.setState({ ...usePrepFlowStore.getInitialState(), graph,
    attachedDatasetIds: graph?.nodes.flatMap((node) => node.data.kind === "source" ? [node.data.datasetId] : []) ?? [],
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending: PreprocessingGraph | null = null;
  const flush = () => {
    clearTimeout(timer);
    const draft = pending;
    pending = null;
    if (!draft || !projectId) return;
    const owner = peekProject(projectId);
    if (!owner) return;
    upsertAsset({ id: draft.id, name: draft.name, type: "prepFlow", module: "prepFlow", status: owner.assets[draft.id]?.status ?? "draft",
      inputs: draft.nodes.flatMap((node) => node.data.kind === "source" ? [node.data.datasetId] : []),
      metadata: { editorGraph: { ...serializeGraph(draft.nodes, draft.edges), targetColumns: draft.targetColumns } },
    }, projectId);
    setActiveAsset("prepFlowId", draft.id, projectId);
  };
  const unsubscribe = usePrepFlowStore.subscribe((state, previous) => {
    if (state.graph === previous.graph || !state.graph) return;
    pending = state.graph;
    clearTimeout(timer);
    timer = setTimeout(flush, 400);
  });
  window.addEventListener("pagehide", flush);
  return () => { unsubscribe(); window.removeEventListener("pagehide", flush); flush(); };
}

export function usePrepFlowProject(projectId: string | null) {
  useLayoutEffect(() => bindPrepFlowProject(projectId), [projectId]);
}
