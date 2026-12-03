// What deleting a project leaves behind, and its removal. `deleteProject` removes the project's manifest, its research data and its
// files (the whole of its folder in browser storage), but not the project's rows in the dataset, blob, profile, recipe, job and
// pipeline stores. They are small and, until now, never reclaimed. This removes them, and only the project's: a file list is
// content-addressed and another project's version may share it, so it stays while anything still uses it.

import { getAll as idbGetAll, getAllByIndex, bulkDelete, runTransaction } from "@/lib/idb/db";
import { openStudioDb } from "@/lib/idb/schema";
import type { Dataset, DatasetVersion } from "@/lib/dataHub/model/types";
import type { PipelineDefinition, PipelineRun } from "@/lib/pipelines/types";
import { deleteRuns } from "@/lib/pipelines/runs/store";
import type { AgentRun } from "@/lib/ai/agent/types";

const PROJECT_RANGE = (projectId: string) => IDBKeyRange.bound([projectId, ""], [projectId, "￿"]);

export interface ProjectRecordsRemoved {
  datasets: number;
  versions: number;
  fileLists: number;
  blobRows: number;
  pipelines: number;
  runs: number;
  other: number;
}

export async function deleteProjectRecords(projectId: string): Promise<ProjectRecordsRemoved> {
  const db = await openStudioDb();
  const removed: ProjectRecordsRemoved = { datasets: 0, versions: 0, fileLists: 0, blobRows: 0, pipelines: 0, runs: 0, other: 0 };

  // Datasets, their versions, the file lists no other project's version uses, and cached profiles.
  const datasets = await getAllByIndex<Dataset>(db, "datasets", "by_project", projectId);
  const versions = await getAllByIndex<DatasetVersion>(db, "versions", "by_project", projectId);
  const usedElsewhere = new Set((await idbGetAll<DatasetVersion>(db, "versions")).filter((v) => v.projectId !== projectId).map((v) => v.treeId));
  const doomedTrees = [...new Set(versions.map((v) => v.treeId))].filter((treeId) => !usedElsewhere.has(treeId));
  await runTransaction(db, ["trees", "profiles", "versions", "datasets"], (tx) => {
    for (const treeId of doomedTrees) tx.objectStore("trees").delete(IDBKeyRange.bound([treeId, ""], [treeId, "￿"]));
    for (const version of versions) tx.objectStore("profiles").delete(IDBKeyRange.bound([version.id, ""], [version.id, "￿"]));
    for (const version of versions) tx.objectStore("versions").delete(version.id);
    for (const dataset of datasets) tx.objectStore("datasets").delete(dataset.id);
  });
  removed.datasets = datasets.length;
  removed.versions = versions.length;
  removed.fileLists = doomedTrees.length;

  // The project's own rows: its files' bookkeeping (the files themselves went with its folder), recipes, jobs, pipeline snapshots.
  const recipes = await getAllByIndex<{ id: string }>(db, "recipes", "by_project", projectId);
  const jobs = await getAllByIndex<{ id: string }>(db, "jobs", "by_project_state", PROJECT_RANGE(projectId));
  const blobRows = await idbGetAll<{ projectId: string; hash: string }>(db, "blobs", PROJECT_RANGE(projectId));
  await runTransaction(db, ["recipes", "blobs", "jobs", "assetSnapshots"], (tx) => {
    for (const recipe of recipes) tx.objectStore("recipes").delete(recipe.id);
    for (const job of jobs) tx.objectStore("jobs").delete(job.id);
    for (const row of blobRows) tx.objectStore("blobs").delete([row.projectId, row.hash]);
    tx.objectStore("assetSnapshots").delete(PROJECT_RANGE(projectId));
  });
  removed.blobRows = blobRows.length;
  removed.other += recipes.length + jobs.length;

  // Pipelines: runs first (with what is recorded under each), then revisions and definitions.
  const definitions = await getAllByIndex<PipelineDefinition>(db, "pipelineDefinitions", "by_project", projectId);
  const revisions = await getAllByIndex<{ id: string }>(db, "pipelineRevisions", "by_project", projectId);
  const runs = await getAllByIndex<PipelineRun>(db, "pipelineRuns", "by_project", projectId);
  await deleteRuns(runs.map((run) => run.id));
  await bulkDelete(db, "pipelineRevisions", revisions.map((revision) => revision.id));
  await bulkDelete(db, "pipelineDefinitions", definitions.map((definition) => definition.id));
  removed.pipelines = definitions.length;
  removed.runs = runs.length;
  const agentRuns = await getAllByIndex<AgentRun>(db, "agentRuns", "by_project", projectId);
  await runTransaction(db, ["agentRuns", "agentSessions", "agentPlans", "agentApprovals", "agentSteps", "agentEvents"], tx => {
    for (const run of agentRuns) {
      tx.objectStore("agentRuns").delete(run.id); tx.objectStore("agentSessions").delete(run.sessionId); tx.objectStore("agentPlans").delete(run.id); tx.objectStore("agentApprovals").delete(run.id);
      tx.objectStore("agentSteps").delete(IDBKeyRange.bound([run.id, ""], [run.id, "￿"]));
      tx.objectStore("agentEvents").delete(IDBKeyRange.bound([run.id, 0], [run.id, Number.MAX_SAFE_INTEGER]));
    }
  });
  removed.other += agentRuns.length;

  // Settings and caches kept by key: those that carry the project's id, or name it in their key.
  const kv = (await idbGetAll<{ key: string; projectId?: string }>(db, "kv")).filter((row) => typeof row.key === "string" && (row.projectId === projectId || row.key.includes(`:${projectId}:`) || row.key.endsWith(`:${projectId}`)));
  await bulkDelete(db, "kv", kv.map((row) => row.key));
  removed.other += kv.length;
  return removed;
}
