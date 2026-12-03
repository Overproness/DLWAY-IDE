// Which pipeline step wrote an asset. Adapters that register assets (training runs, evaluations,
// decisions, packages…) already record `pipelineRunId` and `nodeId` in their metadata; this gives a
// dataset VERSION the same two keys (plus the attempt id). If a run is cut off — the tab closed, the
// page reloaded — recovery reads them to say what an interrupted step had already written, instead
// of leaving the run to look as if nothing happened.

import { createAssetId, getAsset, getProjectAssets, removeAsset, upsertAsset, type ProjectAsset, type ProjectAssetDraft } from "@/lib/project-store";

export interface PipelineCommit {
  runId: string;
  nodeId: string;
  attemptId: string;
}

/** Records the step on an existing asset without changing anything else about it. */
export function stampPipelineCommit(projectId: string, assetId: string, commit: PipelineCommit): void {
  const asset = getAsset(assetId, projectId);
  if (!asset) return;
  upsertAsset(
    { id: asset.id, type: asset.type, name: asset.name, module: asset.module, status: asset.status, metadata: { ...asset.metadata, pipelineRunId: commit.runId, nodeId: commit.nodeId, attemptId: commit.attemptId } },
    projectId,
  );
}

/** Where an asset a step registered stands. A step registers what it produces as "staged"; the run confirms ("committed") it
 *  only once the step's own result is durably recorded, and takes it back if the step then fails. A run cut off in between
 *  leaves it "unconfirmed" for a person to check. An asset with no state (older ones, dataset versions) counts as committed. */
export type CommitState = "staged" | "committed" | "unconfirmed";

/** A short stable hash (FNV-1a, two lanes) of some text — not for security, only to make ids repeatable. */
function stableHash(text: string): string {
  let a = 0x811c9dc5;
  let b = 0x01000193 ^ text.length;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193) >>> 0;
    b = Math.imul(b ^ (c + i), 0x85ebca6b) >>> 0;
  }
  return a.toString(16).padStart(8, "0") + b.toString(16).padStart(8, "0");
}

/** The id an asset of `type` gets for this step of this run. The same step of the same run always gets the same one, so
 *  executing it twice (a retry, a takeover) writes the same asset again instead of leaving a second copy. */
export function commitAssetId(type: ProjectAsset["type"], commit: Pick<PipelineCommit, "runId" | "nodeId">, role = ""): string {
  const prefix = createAssetId(type).replace(/-[^-]*$/, "");
  return `${prefix}-${stableHash(`${commit.runId}|${commit.nodeId}|${type}|${role}`)}`;
}

/** The metadata that ties an asset to the step that registered it, staged (for assets registered through helpers that take an
 *  `assetId` and `metadata`, like a model's). */
export function stepStamp(commit: Pick<PipelineCommit, "runId" | "nodeId"> & { attemptId?: string }): Record<string, unknown> {
  return { pipelineRunId: commit.runId, nodeId: commit.nodeId, ...(commit.attemptId ? { attemptId: commit.attemptId } : {}), commitState: "staged" satisfies CommitState };
}

export interface StepAssetOptions {
  /** Tells apart two assets of one type written by one step. */
  role?: string;
  /** Evidence a failed step keeps on purpose (a validation report): committed at once, never taken back. */
  keepOnFailure?: boolean;
}

/** Registers what a step produces: with an id that is the same whenever this step of this run writes it, stamped with the
 *  step, and staged until the run confirms it (see settleNode in runtime/coordinator.ts). */
export function upsertStepAsset(draft: Omit<ProjectAssetDraft, "id">, projectId: string, commit: Pick<PipelineCommit, "runId" | "nodeId"> & { attemptId?: string }, options: StepAssetOptions = {}): ProjectAsset | null {
  return upsertAsset(
    {
      ...draft,
      id: commitAssetId(draft.type, commit, options.role),
      metadata: { ...draft.metadata, pipelineRunId: commit.runId, nodeId: commit.nodeId, ...(commit.attemptId ? { attemptId: commit.attemptId } : {}), commitState: options.keepOnFailure ? "committed" : "staged" },
    },
    projectId,
  );
}

const stagedFor = (projectId: string, runId: string, nodeId: string): ProjectAsset[] => findStepOutputs(projectId, runId, nodeId).filter((a) => a.metadata?.commitState === "staged");

/** The step's result is recorded: what it registered is now a result. */
export function confirmStepAssets(projectId: string, runId: string, nodeId: string): number {
  const staged = findStepOutputs(projectId, runId, nodeId).filter(asset => ["staged", "unconfirmed"].includes(String(asset.metadata?.commitState)));
  for (const a of staged) upsertAsset({ id: a.id, type: a.type, name: a.name, module: a.module, status: a.status, metadata: { ...a.metadata, commitState: "committed" satisfies CommitState } }, projectId);
  return staged.length;
}

/** The step failed or was cancelled after registering something: it never became a result, so it is removed. Returns the names. */
export function rollBackStepAssets(projectId: string, runId: string, nodeId: string): string[] {
  const staged = stagedFor(projectId, runId, nodeId);
  for (const a of staged) removeAsset(a.id, projectId);
  return staged.map((a) => a.name);
}

/** The run was cut off before it could confirm: keep what the step registered, but say it was never confirmed. */
export function markStepAssetsUnconfirmed(projectId: string, runId: string, nodeId: string): ProjectAsset[] {
  const staged = stagedFor(projectId, runId, nodeId);
  for (const a of staged) upsertAsset({ id: a.id, type: a.type, name: a.name, module: a.module, status: a.status, metadata: { ...a.metadata, commitState: "unconfirmed" satisfies CommitState } }, projectId);
  return staged;
}

/** The assets a step recorded, found by the `pipelineRunId` / `nodeId` every pipeline adapter stamps. */
export function findStepOutputs(projectId: string, runId: string, nodeId: string): ProjectAsset[] {
  return getProjectAssets(projectId).filter((a) => a.metadata?.pipelineRunId === runId && a.metadata?.nodeId === nodeId);
}
