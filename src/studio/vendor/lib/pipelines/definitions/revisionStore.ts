// Definitions, their editable draft, and the immutable content-hashed revisions a coordinator runs.
// A draft is the working copy (executable graph + canvas layout); publishing freezes its graph into
// a revision, or reuses the published revision when nothing executable changed. Mirrors
// lib/dataHub/transform/recipeStore.ts's saveTransformRecipe pattern: hash the content, write the
// immutable record, done.

import { get as idbGet, getAllByIndex as idbGetAllByIndex, runTransaction } from "@/lib/idb/db";
import { openStudioDb } from "@/lib/idb/schema";
import { hashBlob } from "@/lib/dataHub/storage/hash";
import { stableStringify } from "@/lib/stableStringify";
import { pinnedContentDrifted, snapshotPinnedContent } from "../assets/pinnedContent";
import { emitPipelineEvent } from "../events";
import { deleteRuns, queryRunsByProject } from "../runs/store";
import { clearResultCache } from "../runtime/resultCache";
import { resolveAssetBinding } from "../assets/resolveAssetBinding";
import { normalizeParameters, validateParameterDefinitions } from "../parameters";
import { normalizeCanvas, type CanvasObjects } from "../canvasObjects";
import type { AssetSnapshot, CapabilityName, PipelineDefinition, PipelineDraft, PipelineEdge, PipelineNode, PipelineParameter, PipelineRevision, PipelineTriggerConfig } from "../types";

function newId(prefix: string): string {
  const rand = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID().slice(0, 8) : Math.random().toString(36).slice(2, 10);
  return `${prefix}_${rand}`;
}

/** Identity of what a pipeline EXECUTES: nodes sorted by id, edges sorted, every object's keys
 *  sorted. Two graphs that differ only in the order things were added, or in canvas positions
 *  (which live outside nodes/edges), hash identically — so "unchanged" means unchanged. */
export async function computeGraphHash(nodes: PipelineNode[], edges: PipelineEdge[], parameterSchema?: PipelineParameter[]): Promise<string> {
  const edgeKey = (e: PipelineEdge) => [e.sourceNodeId, e.sourcePort, e.targetNodeId, e.targetPort, e.kind].join("\u0000");
  const canonical = stableStringify({
    nodes: [...nodes].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
    edges: [...edges].sort((a, b) => (edgeKey(a) < edgeKey(b) ? -1 : edgeKey(a) > edgeKey(b) ? 1 : 0)),
    parameterSchema,
  });
  return hashBlob(new Blob([canonical], { type: "application/json" }));
}

export interface SaveDraftInput {
  projectId: string;
  /** Omit to create a new PipelineDefinition (with no published revision yet). */
  definitionId?: string;
  name: string;
  nodes: PipelineNode[];
  edges: PipelineEdge[];
  parameters?: PipelineParameter[];
  layout: Record<string, { x: number; y: number }>;
  /** Annotations and groups on the canvas. */
  canvas?: CanvasObjects;
  /** What the pipeline is for. Left as it is when omitted; an empty string clears it. */
  description?: string;
  /** Labels for finding it. Left as they are when omitted; an empty list clears them. */
  tags?: string[];
}

export const MAX_DESCRIPTION_LENGTH = 500;
export const MAX_TAGS = 12;
export const MAX_TAG_LENGTH = 32;

/** A description trimmed and cut to length; undefined when there is nothing to keep. */
export function normalizeDescription(description: string | undefined): string | undefined {
  const text = (description ?? "").trim().slice(0, MAX_DESCRIPTION_LENGTH);
  return text === "" ? undefined : text;
}

/** Tags trimmed, de-duplicated without regard to case (the first spelling wins), cut to length and to MAX_TAGS; undefined when none. */
export function normalizeTags(tags: string[] | undefined): string[] | undefined {
  const seen = new Set<string>();
  const kept: string[] = [];
  for (const raw of tags ?? []) {
    const tag = raw.trim().replace(/\s+/g, " ").slice(0, MAX_TAG_LENGTH);
    if (tag === "" || seen.has(tag.toLowerCase())) continue;
    seen.add(tag.toLowerCase());
    kept.push(tag);
    if (kept.length === MAX_TAGS) break;
  }
  return kept.length > 0 ? kept : undefined;
}

/** `definition` with the description and tags the input carries put on it (or taken off, when empty); untouched when it carries none. */
function withDetails(definition: PipelineDefinition, input: Pick<SaveDraftInput, "description" | "tags">): PipelineDefinition {
  const { description: _description, tags: _tags, ...rest } = definition;
  void _description;
  void _tags;
  const description = input.description !== undefined ? normalizeDescription(input.description) : definition.description;
  const tags = input.tags !== undefined ? normalizeTags(input.tags) : definition.tags;
  return { ...rest, ...(description !== undefined ? { description } : {}), ...(tags !== undefined ? { tags } : {}) };
}

// Writers of one definition row read it, change it and write it back. The scheduler now updates the
// same row in the background (a trigger's next time), so those read-modify-write cycles run one at a
// time per definition — otherwise a user's Save and a scheduled run's bookkeeping could overwrite each
// other. Everything that writes a definition runs in the project's single leader tab.
const writeChains = new Map<string, Promise<unknown>>();

function serialized<T>(definitionId: string | undefined, fn: () => Promise<T>): Promise<T> {
  if (!definitionId) return fn();
  const run = (writeChains.get(definitionId) ?? Promise.resolve()).then(fn);
  const tail = run.catch(() => undefined);
  writeChains.set(definitionId, tail);
  void tail.then(() => {
    if (writeChains.get(definitionId) === tail) writeChains.delete(definitionId);
  });
  return run;
}

/** Saves the editable working copy of a pipeline without publishing anything. */
export function saveDraft(input: SaveDraftInput): Promise<PipelineDefinition> {
  return serialized(input.definitionId, () => saveDraftNow(input));
}

async function saveDraftNow(input: SaveDraftInput): Promise<PipelineDefinition> {
  const db = await openStudioDb();
  const now = Date.now();
  const existing = input.definitionId ? await idbGet<PipelineDefinition>(db, "pipelineDefinitions", input.definitionId) : undefined;
  if (existing && existing.projectId !== input.projectId) throw new Error(`Pipeline "${existing.id}" belongs to a different project.`);

  // A draft may hold parameter definitions that aren't valid yet (the editor is mid-edit); publishing is what insists.
  const parameters = normalizeParameters(input.parameters);
  const canvas = normalizeCanvas(input.canvas, input.nodes.map((n) => n.id));
  const draft: PipelineDraft = {
    nodes: input.nodes,
    edges: input.edges,
    ...(parameters ? { parameters } : {}),
    layout: input.layout,
    ...(canvas.annotations.length > 0 || canvas.groups.length > 0 ? { canvas } : {}),
    contentHash: await computeGraphHash(input.nodes, input.edges, parameters),
    savedAt: now,
  };
  const definition: PipelineDefinition = withDetails(
    existing
      ? { ...existing, name: input.name, draft, updatedAt: now }
      : {
          id: input.definitionId ?? newId("pipelinedef"),
          projectId: input.projectId,
          name: input.name,
          schemaVersion: 1,
          draft,
          createdAt: now,
          updatedAt: now,
          archived: false,
        },
    input,
  );
  await runTransaction(db, ["pipelineDefinitions"], (tx) => {
    tx.objectStore("pipelineDefinitions").put(definition);
  });
  emitPipelineEvent({ kind: "draft", projectId: definition.projectId, definitionId: definition.id });
  return definition;
}

export interface PublishRevisionInput {
  projectId: string;
  /** Omit to create a new PipelineDefinition. */
  definitionId?: string;
  name: string;
  nodes: PipelineNode[];
  edges: PipelineEdge[];
  parameterSchema?: PipelineParameter[];
  requiredCapabilities: CapabilityName[];
}

export function publishRevision(input: PublishRevisionInput): Promise<PipelineRevision> {
  return serialized(input.definitionId, () => publishRevisionNow(input));
}

async function publishRevisionNow(input: PublishRevisionInput): Promise<PipelineRevision> {
  const parameterSchema = normalizeParameters(input.parameterSchema);
  const parameterProblems = validateParameterDefinitions(parameterSchema);
  if (parameterProblems.length > 0) throw new Error(`Can't publish: ${parameterProblems.join(" ")}`);
  const db = await openStudioDb();
  const now = Date.now();

  let definition = input.definitionId ? await idbGet<PipelineDefinition>(db, "pipelineDefinitions", input.definitionId) : undefined;
  const definitionId = definition?.id ?? input.definitionId ?? newId("pipelinedef");
  if (!definition) {
    definition = {
      id: definitionId,
      projectId: input.projectId,
      name: input.name,
      schemaVersion: 1,
      draft: null,
      createdAt: now,
      updatedAt: now,
      archived: false,
    };
  }

  // What the steps read from other assets (Model Builder graphs, PrepFlow workflows) is captured NOW,
  // and is part of the revision's identity: change a graph and the next publish is a new revision,
  // while a revision that was already published keeps the content it captured.
  const pinnedSnapshots = await snapshotPinnedContent(input.projectId, input.nodes);
  const graphHash = await computeGraphHash(input.nodes, input.edges, parameterSchema);
  const contentHash =
    pinnedSnapshots.length === 0
      ? graphHash
      : await hashBlob(new Blob([stableStringify({ graph: graphHash, pinned: pinnedSnapshots.map((s) => [s.originalAssetId, s.contentHash]).sort() })], { type: "application/json" }));

  // Nothing executable changed since the published revision: reuse it (only the name may differ)
  // instead of minting an identical one on every Publish & Run.
  if (definition.publishedRevisionId) {
    const published = await idbGet<PipelineRevision>(db, "pipelineRevisions", definition.publishedRevisionId);
    if (published && published.contentHash === contentHash) {
      const unchanged = definition;
      if (unchanged.name !== input.name || unchanged.publishedContentHash !== graphHash) {
        await runTransaction(db, ["pipelineDefinitions"], (tx) => {
          tx.objectStore("pipelineDefinitions").put({ ...unchanged, name: input.name, publishedContentHash: graphHash, updatedAt: now });
        });
      }
      return published;
    }
  }

  // Snapshot every transformRecipe binding at publish time — publish-time provenance only. A
  // resolution failure here isn't fatal to publishing; the coordinator hits the same failure at
  // admission time and surfaces it there, so this is best-effort capture, not a validation gate.
  const dependencySnapshots: AssetSnapshot[] = [...pinnedSnapshots];
  for (const node of input.nodes) {
    if (node.binding?.expectedType !== "transformRecipe") continue;
    const result = await resolveAssetBinding(node.binding);
    if (result.ok && result.kind === "recipeSnapshot") dependencySnapshots.push(result.snapshot);
  }

  const priorRevisions = await idbGetAllByIndex<PipelineRevision>(
    db,
    "pipelineRevisions",
    "by_definition",
    IDBKeyRange.bound([definitionId, 0], [definitionId, Number.MAX_SAFE_INTEGER]),
  );
  const revisionNumber = priorRevisions.length + 1;

  const revision: PipelineRevision = {
    id: newId("pipelinerev"),
    projectId: input.projectId,
    definitionId,
    revisionNumber,
    contentHash,
    nodes: input.nodes,
    edges: input.edges,
    ...(parameterSchema ? { parameterSchema } : {}),
    dependencySnapshots,
    requiredCapabilities: input.requiredCapabilities,
    createdAt: now,
  };
  const updatedDefinition: PipelineDefinition = {
    ...definition,
    name: input.name,
    updatedAt: now,
    publishedRevisionId: revision.id,
    // The graph alone — what the editor's draft is compared with to say "unpublished changes".
    publishedContentHash: graphHash,
  };

  await runTransaction(db, ["pipelineDefinitions", "pipelineRevisions"], (tx) => {
    tx.objectStore("pipelineDefinitions").put(updatedDefinition);
    tx.objectStore("pipelineRevisions").put(revision);
  });
  emitPipelineEvent({ kind: "published", projectId: input.projectId, definitionId });

  return revision;
}

export async function getRevision(revisionId: string): Promise<PipelineRevision | undefined> {
  const db = await openStudioDb();
  return idbGet<PipelineRevision>(db, "pipelineRevisions", revisionId);
}

/** Every published revision of a pipeline, oldest first. */
export async function listRevisionsByDefinition(definitionId: string): Promise<PipelineRevision[]> {
  const db = await openStudioDb();
  return idbGetAllByIndex<PipelineRevision>(db, "pipelineRevisions", "by_definition", IDBKeyRange.bound([definitionId, 0], [definitionId, Number.MAX_SAFE_INTEGER]));
}

export async function getDefinition(definitionId: string): Promise<PipelineDefinition | undefined> {
  const db = await openStudioDb();
  return idbGet<PipelineDefinition>(db, "pipelineDefinitions", definitionId);
}

export async function listDefinitionsByProject(projectId: string): Promise<PipelineDefinition[]> {
  const db = await openStudioDb();
  return idbGetAllByIndex<PipelineDefinition>(db, "pipelineDefinitions", "by_project", projectId);
}

export type PipelineDefinitionStatus = "draft" | "published" | "unpublished-changes";

/** Where a definition stands: never published, published and unchanged, or edited since. */
export function definitionStatus(definition: PipelineDefinition): PipelineDefinitionStatus {
  if (!definition.publishedRevisionId) return "draft";
  if (definition.draft && definition.publishedContentHash && definition.draft.contentHash !== definition.publishedContentHash) return "unpublished-changes";
  return "published";
}

/** Whether a model graph or PrepFlow workflow the published version was built on has changed since. */
export async function hasPinnedDrift(definition: PipelineDefinition): Promise<boolean> {
  if (!definition.publishedRevisionId) return false;
  const revision = await getRevision(definition.publishedRevisionId);
  return revision ? pinnedContentDrifted(definition.projectId, revision.nodes, revision.dependencySnapshots) : false;
}

/** Archives a pipeline (hides it from the library, stops its schedule and its folder mirror, keeps everything) or brings it back. */
export function setArchived(definitionId: string, archived: boolean): Promise<PipelineDefinition | undefined> {
  return serialized(definitionId, async () => {
    const db = await openStudioDb();
    const existing = await idbGet<PipelineDefinition>(db, "pipelineDefinitions", definitionId);
    if (!existing) return undefined;
    if (existing.archived === archived) return existing;
    const next: PipelineDefinition = { ...existing, archived };
    await runTransaction(db, ["pipelineDefinitions"], (tx) => {
      tx.objectStore("pipelineDefinitions").put(next);
    });
    // A change, not a deletion: the folder mirror removes a pipeline's copy on disk when one is deleted, and archiving keeps everything.
    emitPipelineEvent({ kind: "draft", projectId: existing.projectId, definitionId });
    return next;
  });
}

/** Sets or clears a pipeline's automatic-run trigger. Returns the updated definition. */
export function setTrigger(
  definitionId: string,
  trigger: PipelineTriggerConfig | null,
  /** Checked against the stored trigger inside the write; false leaves it untouched. */
  options?: { onlyIf?: (current: PipelineTriggerConfig | undefined) => boolean },
): Promise<PipelineDefinition | undefined> {
  return serialized(definitionId, async () => {
    const db = await openStudioDb();
    const existing = await idbGet<PipelineDefinition>(db, "pipelineDefinitions", definitionId);
    if (!existing) return undefined;
    if (options?.onlyIf && !options.onlyIf(existing.trigger)) return existing;
    const { trigger: _previous, ...rest } = existing;
    void _previous;
    const next: PipelineDefinition = trigger ? { ...rest, trigger } : rest;
    await runTransaction(db, ["pipelineDefinitions"], (tx) => {
      tx.objectStore("pipelineDefinitions").put(next);
    });
    return next;
  });
}

/** A copy of a pipeline as an unpublished draft: the same steps, connections and layout, under a new
 *  name. It gets its own output datasets on its first run (they are keyed by pipeline and step), so
 *  running the copy never writes into the original's. Copies the working draft, or the published
 *  revision when there is no draft. Returns undefined when the pipeline doesn't exist. */
export async function duplicateDefinition(definitionId: string, name: string): Promise<PipelineDefinition | undefined> {
  const source = await getDefinition(definitionId);
  if (!source) return undefined;
  const revision = source.publishedRevisionId ? await getRevision(source.publishedRevisionId) : undefined;
  const nodes = source.draft?.nodes ?? revision?.nodes;
  const edges = source.draft?.edges ?? revision?.edges;
  if (!nodes || !edges) return undefined;
  return saveDraft({ projectId: source.projectId, name, nodes: structuredClone(nodes), edges: structuredClone(edges), parameters: source.draft?.parameters ?? revision?.parameterSchema, layout: { ...(source.draft?.layout ?? {}) }, canvas: source.draft?.canvas ? structuredClone(source.draft.canvas) : undefined });
}

/** Deletes a pipeline with its revisions and run history. What its runs produced — datasets, models,
 *  reports — stays in the project. Refuses while one of its runs is still active. */
export async function deleteDefinition(definitionId: string): Promise<{ ok: true } | { ok: false; reason: string }> {
  const definition = await getDefinition(definitionId);
  if (!definition) return { ok: true };
  const runs = (await queryRunsByProject(definition.projectId)).filter((r) => r.definitionId === definitionId);
  if (runs.some((r) => ["queued", "validating", "running", "cancelling"].includes(r.status))) {
    return { ok: false, reason: "This pipeline has a run in progress, cancel it or wait for it to finish first." };
  }
  await deleteRuns(runs.map((r) => r.id));
  await clearResultCache(definition.projectId, definitionId);
  const db = await openStudioDb();
  const revisions = await idbGetAllByIndex<PipelineRevision>(db, "pipelineRevisions", "by_definition", IDBKeyRange.bound([definitionId, 0], [definitionId, Number.MAX_SAFE_INTEGER]));
  await runTransaction(db, ["pipelineDefinitions", "pipelineRevisions"], (tx) => {
    for (const revision of revisions) tx.objectStore("pipelineRevisions").delete(revision.id);
    tx.objectStore("pipelineDefinitions").delete(definitionId);
  });
  emitPipelineEvent({ kind: "deleted", projectId: definition.projectId, definitionId });
  return { ok: true };
}
