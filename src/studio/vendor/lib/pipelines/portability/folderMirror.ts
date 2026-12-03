// A copy of a project's pipelines in its folder on disk, so they live in files as well as in this browser
// (plan §13.2). Under `.dlway/pipelines/<pipeline-id>/`:
//
//   definition.json          the pipeline as it stands now — the same file Export writes, so it can be imported anywhere
//   revisions/<id>.json      each published revision, frozen (written once)
//   runs/<run-id>/manifest.json   what a finished run did, step by step — small; logs and data are not copied
//   runs/<run-id>/metrics.json    an evaluation's metrics, when the run made one
//
// It follows the project's own retention: a run the browser has forgotten is removed from the folder too, and
// deleting a pipeline removes its folder. It goes through the acknowledged folder service, not the Code editor's
// fire-and-forget events, so a failed write is recorded and shown instead of vanishing. Nothing here holds code
// trust, a schedule or a project id — the same scrubbing as Export.
//
// A copy is only ever written when the project has a connected folder the browser may write to; a browser-only
// project simply has nothing to mirror to, which is not an error.

import { get as idbGet, put as idbPut } from "@/lib/idb/db";
import { openStudioDb } from "@/lib/idb/schema";
import { getAsset } from "@/lib/project-store";
import { stableStringify } from "@/lib/stableStringify";
import { getDefinition, listDefinitionsByProject, listRevisionsByDefinition } from "../definitions/revisionStore";
import { subscribePipelineEvents, type PipelineEvent } from "../events";
import { extrasOf } from "../nodeExtras";
import { getNodeRuns, getRun, queryRunsByProject } from "../runs/store";
import type { ArtifactReference, NodeRun, PipelineRevision, PipelineRun } from "../types";
import { buildPipelineExport, scrubConfig, serializePipelineExport } from "./exportDefinition";
import { importPipelineDefinition, type ImportResult } from "./importDefinition";
import { accessProjectFolder, describeFolderError, FOLDER_NEEDS_PERMISSION, listFolders, readTextFrom, removeFolderIn, writeFileInto } from "./projectFolder";

const PIPELINES_DIR = [".dlway", "pipelines"];
const pipelineDir = (definitionId: string) => [...PIPELINES_DIR, definitionId];
const runsDir = (definitionId: string) => [...pipelineDir(definitionId), "runs"];

export const MIRROR_FORMAT_VERSION = 1;

// ── The files ────────────────────────────────────────────────────────────────────────────────────────

export function revisionFileText(revision: PipelineRevision): string {
  return `${stableStringify(
    {
      format: "dlway-pipeline-revision",
      formatVersion: MIRROR_FORMAT_VERSION,
      id: revision.id,
      definitionId: revision.definitionId,
      revisionNumber: revision.revisionNumber,
      contentHash: revision.contentHash,
      createdAt: revision.createdAt,
      requiredCapabilities: revision.requiredCapabilities,
      parameters: revision.parameterSchema ?? [],
      nodes: revision.nodes.map((n) => ({
        id: n.id,
        operationId: n.operationId,
        operationVersion: n.operationVersion,
        config: scrubConfig(n.config, n.operationId),
        ...(n.parameterBindings && Object.keys(n.parameterBindings).length > 0 ? { parameterBindings: n.parameterBindings } : {}),
        ...(n.timeoutMs !== undefined ? { timeoutMs: n.timeoutMs } : {}),
        ...(n.retryPolicy !== undefined ? { retryPolicy: n.retryPolicy } : {}),
        ...extrasOf(n),
      })),
      edges: revision.edges,
      // What the revision pinned when it was published — named, not copied: the graphs stay in the project.
      dependencies: revision.dependencySnapshots.map((s) => ({ assetId: s.originalAssetId, contentHash: s.contentHash })),
    },
    2,
  )}\n`;
}

const summarizeRef = (ref: ArtifactReference) => ({ kind: ref.kind, assetId: ref.assetId, versionId: ref.versionId, label: ref.label });

export function runFileText(run: PipelineRun, nodeRuns: NodeRun[]): string {
  return `${stableStringify(
    {
      format: "dlway-pipeline-run",
      formatVersion: MIRROR_FORMAT_VERSION,
      id: run.id,
      definitionId: run.definitionId,
      revisionId: run.revisionId,
      status: run.status,
      createdAt: run.createdAt,
      updatedAt: run.updatedAt,
      trigger: run.triggerContext,
      parameters: run.parameterValues,
      summary: run.failureSummary,
      steps: [...nodeRuns]
        .sort((a, b) => (a.nodeId < b.nodeId ? -1 : 1))
        .map((n) => ({
          nodeId: n.nodeId,
          status: n.status,
          attempt: n.attempt,
          startedAt: n.startedAt,
          endedAt: n.endedAt,
          error: n.errorMessage,
          note: n.note,
          warnings: n.warnings,
          outputs: Object.fromEntries(Object.entries(n.outputsByPort ?? {}).map(([port, ref]) => [port, summarizeRef(ref)])),
        })),
    },
    2,
  )}\n`;
}

/** The metrics any step of the run produced, or null when it produced none. */
export function metricsFileText(projectId: string, nodeRuns: NodeRun[]): string | null {
  const found: Record<string, unknown> = {};
  for (const nodeRun of nodeRuns) {
    for (const ref of Object.values(nodeRun.outputsByPort ?? {})) {
      if (ref.kind !== "MetricSet" || !ref.assetId) continue;
      const asset = getAsset(ref.assetId, projectId);
      if (asset?.metadata?.metrics) found[nodeRun.nodeId] = { name: asset.name, partition: asset.metadata.partition, taskType: asset.metadata.taskType, metrics: asset.metadata.metrics };
    }
  }
  return Object.keys(found).length > 0 ? `${stableStringify(found, 2)}\n` : null;
}

// ── Settings and status ─────────────────────────────────────────────────────────────────────────────

export interface MirrorState {
  /** Keep the folder up to date as pipelines change. On unless someone turned it off. */
  enabled: boolean;
  lastWriteAt?: number;
  lastError?: string;
  lastErrorAt?: number;
}

const stateKey = (projectId: string) => `pipelineMirror:${projectId}`;

export async function getMirrorState(projectId: string): Promise<MirrorState> {
  const db = await openStudioDb();
  const row = await idbGet<{ key: string; value: Partial<MirrorState> }>(db, "kv", stateKey(projectId));
  return { enabled: true, ...row?.value };
}

async function saveMirrorState(projectId: string, state: MirrorState): Promise<void> {
  const db = await openStudioDb();
  await idbPut(db, "kv", { key: stateKey(projectId), value: state });
}

export async function setMirrorEnabled(projectId: string, enabled: boolean): Promise<void> {
  await saveMirrorState(projectId, { ...(await getMirrorState(projectId)), enabled });
}

async function recordOutcome(projectId: string, outcome: { ok: true } | { ok: false; reason: string }): Promise<void> {
  const state = await getMirrorState(projectId);
  const { lastError: _error, lastErrorAt: _errorAt, ...rest } = state;
  void _error;
  void _errorAt;
  await saveMirrorState(projectId, outcome.ok ? { ...rest, lastWriteAt: Date.now() } : { ...rest, lastError: outcome.reason, lastErrorAt: Date.now() });
}

// ── Writing ─────────────────────────────────────────────────────────────────────────────────────────

export type MirrorOutcome = { ok: true; files: number } | { ok: false; reason: string };

type Root = FileSystemDirectoryHandle;

/** Writes one pipeline's definition and any revision not there yet. Returns how many files were written. */
async function writeDefinition(root: Root, projectId: string, definitionId: string): Promise<number> {
  const definition = await getDefinition(definitionId);
  if (!definition || definition.projectId !== projectId) return 0;
  let files = 0;
  const built = await buildPipelineExport(projectId, definition, new Date(definition.updatedAt));
  if (built.ok) {
    await writeFileInto(root, pipelineDir(definitionId), "definition.json", serializePipelineExport(built.file), "replace");
    files++;
  }
  for (const revision of await listRevisionsByDefinition(definitionId)) {
    const name = `${revision.id}.json`;
    if ((await readTextFrom(root, [...pipelineDir(definitionId), "revisions"], name)) !== null) continue; // a revision never changes
    await writeFileInto(root, [...pipelineDir(definitionId), "revisions"], name, revisionFileText(revision), "replace");
    files++;
  }
  return files;
}

/** Writes a finished run's manifest, then forgets the runs the project no longer keeps. */
async function writeRun(root: Root, projectId: string, runId: string): Promise<number> {
  const run = await getRun(runId);
  if (!run || run.projectId !== projectId) return 0;
  const nodeRuns = await getNodeRuns(runId);
  const dir = [...runsDir(run.definitionId), run.id];
  let files = 0;
  await writeFileInto(root, dir, "manifest.json", runFileText(run, nodeRuns), "replace");
  files++;
  const metrics = metricsFileText(projectId, nodeRuns);
  if (metrics) {
    await writeFileInto(root, dir, "metrics.json", metrics, "replace");
    files++;
  }
  await pruneRuns(root, projectId, run.definitionId);
  return files;
}

/** Removes mirrored runs the browser's run history no longer has, so the folder follows the same retention. */
async function pruneRuns(root: Root, projectId: string, definitionId: string): Promise<void> {
  const kept = new Set((await queryRunsByProject(projectId)).filter((r) => r.definitionId === definitionId).map((r) => r.id));
  for (const id of await listFolders(root, runsDir(definitionId))) if (!kept.has(id)) await removeFolderIn(root, runsDir(definitionId), id);
}

async function withFolder(projectId: string, prompt: boolean, work: (root: Root) => Promise<number>): Promise<MirrorOutcome> {
  const access = await accessProjectFolder(projectId, { prompt });
  if (!access.ok) return { ok: false, reason: access.reason };
  try {
    return { ok: true, files: await work(access.root) };
  } catch (err) {
    return { ok: false, reason: describeFolderError(err) };
  }
}

/** Writes everything: every pipeline, its revisions, and the runs the project still has. Meant for a click —
 *  `prompt` lets the browser ask for permission to write. */
export async function mirrorEverything(projectId: string, options: { prompt: boolean }): Promise<MirrorOutcome & { pipelines?: number; runs?: number }> {
  let pipelines = 0;
  let runs = 0;
  const outcome = await withFolder(projectId, options.prompt, async (root) => {
    let files = 0;
    const definitions = (await listDefinitionsByProject(projectId)).filter((d) => !d.archived);
    for (const definition of definitions) {
      files += await writeDefinition(root, projectId, definition.id);
      pipelines++;
    }
    const known = new Set(definitions.map((d) => d.id));
    for (const run of (await queryRunsByProject(projectId)).filter((r) => known.has(r.definitionId) && !["queued", "validating", "running", "cancelling"].includes(r.status))) {
      files += await writeRun(root, projectId, run.id);
      runs++;
    }
    return files;
  });
  await recordOutcome(projectId, outcome.ok ? { ok: true } : outcome);
  return outcome.ok ? { ...outcome, pipelines, runs } : outcome;
}

// ── Reading back ────────────────────────────────────────────────────────────────────────────────────

export interface FolderPipeline {
  id: string;
  name: string;
  steps: number;
  /** When the definition file was written, per the file. */
  savedAt?: string;
  /** Already in this browser's project — so nothing to restore. */
  inLibrary: boolean;
  /** Why it can't be restored, when it can't. */
  problem?: string;
}

/** The pipelines found in the project folder. */
export async function scanFolderPipelines(projectId: string, options: { prompt: boolean }): Promise<{ ok: true; pipelines: FolderPipeline[] } | { ok: false; reason: string }> {
  const access = await accessProjectFolder(projectId, { prompt: options.prompt });
  if (!access.ok) return { ok: false, reason: access.reason };
  try {
    const pipelines: FolderPipeline[] = [];
    for (const id of await listFolders(access.root, PIPELINES_DIR)) {
      const inLibrary = (await getDefinition(id))?.projectId === projectId;
      const text = await readTextFrom(access.root, pipelineDir(id), "definition.json");
      let file: { pipeline?: { name?: unknown }; nodes?: unknown; exportedAt?: unknown } | null = null;
      try {
        file = text ? JSON.parse(text) : null;
      } catch {
        file = null;
      }
      if (!file || typeof file.pipeline?.name !== "string" || !Array.isArray(file.nodes)) {
        pipelines.push({ id, name: id, steps: 0, inLibrary, problem: text === null ? "It has no definition.json." : "Its definition.json can't be read." });
        continue;
      }
      pipelines.push({ id, name: file.pipeline.name, steps: file.nodes.length, savedAt: typeof file.exportedAt === "string" ? file.exportedAt : undefined, inLibrary });
    }
    return { ok: true, pipelines };
  } catch (err) {
    return { ok: false, reason: describeFolderError(err) };
  }
}

/** Brings one pipeline back from the folder as a draft under its own id. It goes through the same checks as importing a
 *  file — nothing is published, scheduled or run, and code isn't trusted. */
export async function restoreFolderPipeline(projectId: string, definitionId: string, options: { prompt: boolean }): Promise<ImportResult> {
  const access = await accessProjectFolder(projectId, { prompt: options.prompt });
  if (!access.ok) return { ok: false, message: access.reason };
  try {
    const text = await readTextFrom(access.root, pipelineDir(definitionId), "definition.json");
    if (text === null) return { ok: false, message: "That pipeline's definition.json isn't in the project folder any more." };
    return await importPipelineDefinition(projectId, text, { definitionId });
  } catch (err) {
    return { ok: false, message: describeFolderError(err) };
  }
}

// ── Keeping it up to date ───────────────────────────────────────────────────────────────────────────

async function handle(event: PipelineEvent): Promise<void> {
  const { projectId } = event;
  if (!(await getMirrorState(projectId)).enabled) return;
  const access = await accessProjectFolder(projectId, { prompt: false });
  if (!access.ok) {
    // No folder is the normal state of a browser-only project. A folder that needs its permission back is worth saying.
    if (access.reason === FOLDER_NEEDS_PERMISSION) await recordOutcome(projectId, { ok: false, reason: access.reason });
    return;
  }
  try {
    if (event.kind === "run") await writeRun(access.root, projectId, event.runId);
    else if (event.kind === "deleted") await removeFolderIn(access.root, PIPELINES_DIR, event.definitionId);
    else await writeDefinition(access.root, projectId, event.definitionId);
    await recordOutcome(projectId, { ok: true });
  } catch (err) {
    await recordOutcome(projectId, { ok: false, reason: describeFolderError(err) });
  }
}

/** Starts mirroring: every change to a pipeline is written to the project folder, one at a time per project. Returns a stop function. */
export function startPipelineMirror(): () => void {
  const queues = new Map<string, Promise<void>>();
  return subscribePipelineEvents((event) => {
    const next = (queues.get(event.projectId) ?? Promise.resolve()).then(() => handle(event)).catch(() => {});
    queues.set(event.projectId, next);
  });
}
