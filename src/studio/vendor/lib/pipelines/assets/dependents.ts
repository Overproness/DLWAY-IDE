// Which pipelines use an asset — asked before it is deleted or trashed, so what would stop working is known first
// (plan §7.1: a referenced asset is never removed silently). Looks at each pipeline's draft AND its published
// revision (a schedule runs the published one), through the same settings slots the rebind and export code use.

import { getRevision, listDefinitionsByProject } from "../definitions/revisionStore";
import type { PipelineDefinition, PipelineNode } from "../types";
import { listAssetSlots } from "./references";

export interface PipelineDependent {
  definitionId: string;
  name: string;
  archived: boolean;
  /** How many steps point at one of the assets. */
  steps: number;
  inDraft: boolean;
  inPublished: boolean;
  /** A schedule or dataset trigger is on: the next run will fail rather than wait for someone to notice. */
  triggered: boolean;
}

/** How many of these steps point at one of the assets (an asset id, or the version a step is pinned to). */
function stepsUsing(nodes: Pick<PipelineNode, "id" | "operationId" | "config">[], ids: Set<string>): number {
  const using = new Set<string>();
  for (const slot of listAssetSlots(nodes)) {
    if (ids.has(slot.assetId) || (slot.pinnedVersionId && ids.has(slot.pinnedVersionId))) using.add(slot.nodeId);
  }
  return using.size;
}

/** The project's pipelines (archived included) that read or write any of `assetIds`, by name. Pass a dataset's id and its
 *  version ids together: a step may be pinned to a version. */
export async function findPipelinesUsing(projectId: string, assetIds: string[]): Promise<PipelineDependent[]> {
  const ids = new Set(assetIds.filter(Boolean));
  if (ids.size === 0) return [];
  const found: PipelineDependent[] = [];
  for (const definition of await listDefinitionsByProject(projectId)) {
    const draftSteps = definition.draft ? stepsUsing(definition.draft.nodes, ids) : 0;
    const publishedRevision = definition.publishedRevisionId ? await getRevision(definition.publishedRevisionId) : undefined;
    const publishedSteps = publishedRevision ? stepsUsing(publishedRevision.nodes, ids) : 0;
    if (draftSteps === 0 && publishedSteps === 0) continue;
    found.push({
      definitionId: definition.id,
      name: definition.name,
      archived: definition.archived,
      steps: Math.max(draftSteps, publishedSteps),
      inDraft: draftSteps > 0,
      inPublished: publishedSteps > 0,
      triggered: isTriggered(definition),
    });
  }
  return found.sort((a, b) => a.name.localeCompare(b.name));
}

function isTriggered(definition: PipelineDefinition): boolean {
  return !!definition.trigger && definition.trigger.enabled !== false;
}

/** What a confirmation says: "Used by 2 pipelines: “Churn” (scheduled), “Nightly load”. They will fail until …". With `trashed`, the way
 *  out is restoring it from the trash. */
export function describeDependents(dependents: PipelineDependent[], options: { trashed?: boolean } = {}): string {
  if (dependents.length === 0) return "";
  const names = dependents.map((d) => `“${d.name}”${d.triggered ? " (scheduled)" : ""}`);
  const shown = names.slice(0, 4).join(", ") + (names.length > 4 ? `, and ${names.length - 4} more` : "");
  const way = options.trashed ? "it is restored from the trash or another is chosen" : `another is chosen in ${dependents.length === 1 ? "its" : "their"} settings`;
  return `Used by ${dependents.length} pipeline${dependents.length === 1 ? "" : "s"}: ${shown}. ${dependents.length === 1 ? "It" : "They"} will fail until ${way}.`;
}
