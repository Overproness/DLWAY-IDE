// Pins the CONTENT a step reads from another asset — a Model Builder graph, a PrepFlow workflow — at
// the moment a pipeline is published, so a revision keeps behaving the same after the source is
// edited. Without this a revision would only pin "train the graph called X": edit X in Model Builder
// and the very same "unchanged" revision would train something else. The captured copies live in
// the content-addressed snapshot store and are listed on the revision; a run hands them to the
// steps, which read the pinned copy in preference to the live asset.

import { getAsset } from "@/lib/project-store";
import { putAssetSnapshot, snapshotConfig } from "./snapshotStore";
import type { AssetSnapshot, PipelineNode } from "../types";

/** The config fields that name an asset whose graph a step reads. */
const PINNED_CONFIG_FIELDS = ["modelGraphAssetId", "prepFlowAssetId"] as const;

export function pinnedAssetIds(node: PipelineNode): string[] {
  const config = (node.config ?? {}) as Record<string, unknown>;
  return PINNED_CONFIG_FIELDS.map((field) => config[field]).filter((id): id is string => typeof id === "string" && id.length > 0);
}

/** Captures (and stores) the current graph of every asset the nodes read. An asset that is gone or has
 *  no saved graph yet is skipped — the run reports that itself when the step executes. */
export async function snapshotPinnedContent(projectId: string, nodes: PipelineNode[]): Promise<AssetSnapshot[]> {
  const snapshots = new Map<string, AssetSnapshot>();
  for (const node of nodes) {
    for (const assetId of pinnedAssetIds(node)) {
      const asset = getAsset(assetId, projectId);
      const graph = asset?.metadata?.graph;
      if (!asset || !graph) continue;
      const snapshot = await snapshotConfig({ projectId, originalAssetId: assetId, originalAssetVersion: asset.version, serialized: graph, schemaVersion: 1, adapterVersion: node.operationVersion });
      if (snapshots.has(snapshot.contentHash)) continue;
      await putAssetSnapshot(snapshot);
      snapshots.set(snapshot.contentHash, snapshot);
    }
  }
  return [...snapshots.values()];
}

/** Whether a graph a published revision pinned has since changed or gone — the comparison publishing itself
 *  makes, so "changed" here means exactly "the next publish would be a new revision". A graph that had none
 *  when published (nothing to pin) and has one now counts as changed too. */
export async function pinnedContentDrifted(projectId: string, nodes: PipelineNode[], snapshots: AssetSnapshot[]): Promise<boolean> {
  const pinnedHash = new Map(snapshots.map((s) => [s.originalAssetId, s.contentHash]));
  for (const node of nodes) {
    for (const assetId of pinnedAssetIds(node)) {
      const before = pinnedHash.get(assetId);
      const asset = getAsset(assetId, projectId);
      const graph = asset?.metadata?.graph;
      if (before === undefined) {
        if (graph) return true;
        continue;
      }
      if (!asset || !graph) return true;
      const now = await snapshotConfig({ projectId, originalAssetId: assetId, originalAssetVersion: asset.version, serialized: graph, schemaVersion: 1, adapterVersion: node.operationVersion });
      if (now.contentHash !== before) return true;
    }
  }
  return false;
}

/** What a run passes to its steps: each pinned asset's captured graph, by the asset's id. */
export function pinnedContentMap(snapshots: AssetSnapshot[]): Record<string, unknown> {
  return Object.fromEntries(snapshots.map((s) => [s.originalAssetId, s.serialized]));
}

/** One model graph or workflow a published pipeline pinned that no longer matches the asset as it is now. */
export interface PinnedDrift {
  assetId: string;
  /** The asset's name now, or its id when it is gone. */
  assetName: string;
  /** The steps that read it. */
  nodeIds: string[];
  state: "changed" | "removed" | "added";
  /** What was pinned when the pipeline was published (undefined when nothing was) and what the asset holds now (undefined when it is gone). */
  pinned?: unknown;
  current?: unknown;
}

/** Everything `pinnedContentDrifted` would call a change, asset by asset, with both sides so what changed can be shown. */
export async function listPinnedDrift(projectId: string, nodes: PipelineNode[], snapshots: AssetSnapshot[]): Promise<PinnedDrift[]> {
  const pinnedBy = new Map(snapshots.map((s) => [s.originalAssetId, s]));
  const readBy = new Map<string, { nodeIds: string[]; adapterVersion: number }>();
  for (const node of nodes) {
    for (const assetId of pinnedAssetIds(node)) {
      const entry = readBy.get(assetId) ?? { nodeIds: [], adapterVersion: node.operationVersion };
      entry.nodeIds.push(node.id);
      readBy.set(assetId, entry);
    }
  }
  const drift: PinnedDrift[] = [];
  for (const [assetId, { nodeIds, adapterVersion }] of readBy) {
    const before = pinnedBy.get(assetId);
    const asset = getAsset(assetId, projectId);
    const graph = asset?.metadata?.graph;
    const assetName = asset?.name ?? assetId;
    if (!before) {
      if (graph) drift.push({ assetId, assetName, nodeIds, state: "added", current: graph });
      continue;
    }
    if (!asset || !graph) {
      drift.push({ assetId, assetName, nodeIds, state: "removed", pinned: before.serialized });
      continue;
    }
    const now = await snapshotConfig({ projectId, originalAssetId: assetId, originalAssetVersion: asset.version, serialized: graph, schemaVersion: 1, adapterVersion });
    if (now.contentHash !== before.contentHash) drift.push({ assetId, assetName, nodeIds, state: "changed", pinned: before.serialized, current: graph });
  }
  return drift;
}
