// Finding a pipeline in the library: by its name, description and tags, and by what it uses — "which pipelines read orders.csv?".
// Pure matching, plus the lookup of the names of the datasets, models and workflows a pipeline's steps point at.

import { getAsset } from "@/lib/project-store";
import { listAssetSlots } from "../assets/references";
import type { PipelineDefinition, PipelineNode } from "../types";
import { getRevision } from "./revisionStore";

/** The names of the project assets the steps point at (datasets, recipes, workflows, models…), each once. An asset that no longer exists is left out. */
export function assetNamesUsedBy(projectId: string, nodes: Pick<PipelineNode, "id" | "operationId" | "config">[]): string[] {
  const names = new Set<string>();
  for (const slot of listAssetSlots(nodes)) {
    const name = getAsset(slot.assetId, projectId)?.name;
    if (name) names.add(name);
  }
  return [...names];
}

/** What a pipeline uses, by name — from its draft and from its published revision (a schedule runs the published one), so a pipeline is found by what it
 *  used when it was published even if the draft has moved on. */
export async function assetNamesForDefinition(projectId: string, definition: PipelineDefinition): Promise<string[]> {
  const names = new Set<string>();
  if (definition.draft) for (const name of assetNamesUsedBy(projectId, definition.draft.nodes)) names.add(name);
  if (definition.publishedRevisionId) {
    const revision = await getRevision(definition.publishedRevisionId).catch(() => undefined);
    if (revision) for (const name of assetNamesUsedBy(projectId, revision.nodes)) names.add(name);
  }
  return [...names];
}

/**
 * Whether `query` finds the pipeline. Words are matched one by one — every word has to be somewhere in the name, description, tags or
 * used assets, in any order and without regard to case. A word written `tag:sales` must be one of the pipeline's tags exactly, and
 * `uses:orders` must be part of the name of something the pipeline uses. An empty query finds everything.
 */
export function matchesPipelineSearch(query: string, definition: Pick<PipelineDefinition, "name" | "description" | "tags">, assetNames: string[]): boolean {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const tags = (definition.tags ?? []).map((t) => t.toLowerCase());
  const used = assetNames.map((n) => n.toLowerCase());
  const haystack = [definition.name, definition.description ?? "", ...tags, ...used].join("\n").toLowerCase();
  return words.every((word) => {
    if (word.startsWith("tag:")) return word.length > 4 && tags.includes(word.slice(4));
    if (word.startsWith("uses:")) return word.length > 5 && used.some((n) => n.includes(word.slice(5)));
    return haystack.includes(word);
  });
}

/** The distinct tags across pipelines, most used first (ties alphabetical), spelled as first seen. */
export function tagsInUse(definitions: Pick<PipelineDefinition, "tags">[]): { tag: string; count: number }[] {
  const counts = new Map<string, { tag: string; count: number }>();
  for (const definition of definitions) {
    for (const tag of definition.tags ?? []) {
      const key = tag.toLowerCase();
      const entry = counts.get(key) ?? { tag, count: 0 };
      entry.count++;
      counts.set(key, entry);
    }
  }
  return [...counts.values()].sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
}
