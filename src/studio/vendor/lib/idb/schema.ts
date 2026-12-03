import { openDatabase, type IdbStoreDef } from "./db";

export const DB_NAME = "dlway-studio";
export const DB_VERSION = 4;

// Full v1 schema up front, even though only `projects`, `assets`, and `kv` have
// a writer yet (project-store.ts, chunk 1). `datasets`/`versions`/`trees` land
// in chunk 2, `blobs` in chunk 3, `profiles` in chunk 6, `recipes`/`jobs` in
// chunks 7/9 — defining their stores now avoids a version-bump migration per
// future chunk. An empty, unused object store costs nothing.
//
// v2 (Pipelines P1) appends 7 stores for definitions/revisions/runs/attempts/events/snapshots —
// see below. openDatabase()'s onupgradeneeded skips any store name already present, so this is a
// purely additive migration: every v1 store and its data is untouched.
export const STORES: IdbStoreDef[] = [
  // Studio Agent v4: additive, with project-local conversations and resumable execution.
  { name: "agentSessions", keyPath: "id", indexes: [{ name: "by_project", keyPath: "projectId" }] },
  { name: "agentPlans", keyPath: "id" },
  { name: "agentRuns", keyPath: "id", indexes: [{ name: "by_project", keyPath: "projectId" }] },
  { name: "agentSteps", keyPath: ["runId", "id"] },
  { name: "agentApprovals", keyPath: "id" },
  { name: "agentEvents", keyPath: ["runId", "sequence"], indexes: [{ name: "by_run", keyPath: "runId" }] },
  { name: "projects", keyPath: "id", indexes: [{ name: "by_updated", keyPath: "updatedAt" }] },
  {
    name: "assets",
    keyPath: "id",
    indexes: [
      { name: "by_project", keyPath: "projectId" },
      { name: "by_project_type", keyPath: ["projectId", "type"] },
      { name: "by_project_updated", keyPath: ["projectId", "updatedAt"] },
    ],
  },
  {
    name: "datasets",
    keyPath: "id",
    indexes: [
      { name: "by_project", keyPath: "projectId" },
      { name: "by_project_updated", keyPath: ["projectId", "updatedAt"] },
    ],
  },
  {
    name: "versions",
    keyPath: "id",
    indexes: [
      { name: "by_dataset", keyPath: ["datasetId", "versionNumber"] },
      { name: "by_project", keyPath: "projectId" },
    ],
  },
  {
    name: "trees",
    keyPath: ["treeId", "path"],
    indexes: [
      { name: "by_parent", keyPath: ["treeId", "parentPath"] },
      { name: "by_name", keyPath: ["treeId", "nameLower"] },
      { name: "by_hash", keyPath: "blob.hash" },
    ],
  },
  {
    name: "blobs",
    keyPath: ["projectId", "hash"],
    indexes: [
      { name: "by_opfsKey", keyPath: "opfsKey" },
      { name: "by_refcount", keyPath: ["projectId", "refCount"] },
    ],
  },
  { name: "profiles", keyPath: ["versionId", "assetPath"] },
  { name: "recipes", keyPath: "id", indexes: [{ name: "by_project", keyPath: "projectId" }] },
  { name: "jobs", keyPath: "id", indexes: [{ name: "by_project_state", keyPath: ["projectId", "state"] }] },
  { name: "kv", keyPath: "key" },

  // v2 (Pipelines P1) — durable definitions/revisions/runs/attempts/events/snapshots.
  {
    name: "pipelineDefinitions",
    keyPath: "id",
    indexes: [
      { name: "by_project", keyPath: "projectId" },
      { name: "by_project_updated", keyPath: ["projectId", "updatedAt"] },
    ],
  },
  {
    name: "pipelineRevisions",
    keyPath: "id",
    indexes: [
      { name: "by_definition", keyPath: ["definitionId", "revisionNumber"] },
      { name: "by_project", keyPath: "projectId" },
    ],
  },
  // Content-addressed, same [projectId, contentHash] shape as `blobs`.
  { name: "assetSnapshots", keyPath: ["projectId", "contentHash"] },
  {
    name: "pipelineRuns",
    keyPath: "id",
    indexes: [
      { name: "by_project", keyPath: "projectId" },
      { name: "by_project_status", keyPath: ["projectId", "status"] },
      { name: "by_definition", keyPath: ["definitionId", "createdAt"] },
    ],
  },
  // [runId, nodeId] compound primary key — queried via the IDBKeyRange.bound([runId,""],
  // [runId,"￿"]) idiom already used by opfs.ts's gcProject, no extra index needed.
  { name: "nodeRuns", keyPath: ["runId", "nodeId"] },
  { name: "nodeAttempts", keyPath: "attemptId", indexes: [{ name: "by_run_node", keyPath: ["runId", "nodeId"] }] },
  // [runId, sequence] — sequence is an app-assigned monotonic counter per run, not IDB autoIncrement.
  { name: "runEvents", keyPath: ["runId", "sequence"] },
  // Research v3: additive stores; existing dataset and pipeline records are untouched.
  { name: "researchSessions", keyPath: "id", indexes: [{ name: "by_project", keyPath: "projectId" }, { name: "by_project_updated", keyPath: ["projectId", "updatedAt"] }] },
  { name: "researchDocuments", keyPath: "id", indexes: [{ name: "by_project", keyPath: "projectId" }, { name: "by_project_hash", keyPath: ["projectId", "hash"] }] },
  { name: "researchExtractions", keyPath: "id", indexes: [{ name: "by_project", keyPath: "projectId" }, { name: "by_document", keyPath: "documentId" }, { name: "by_session", keyPath: "sessionId" }] },
  { name: "researchSpecRevisions", keyPath: "id", indexes: [{ name: "by_project", keyPath: "projectId" }, { name: "by_session_revision", keyPath: ["sessionId", "revision"] }] },
  { name: "researchTasks", keyPath: "id", indexes: [{ name: "by_project", keyPath: "projectId" }, { name: "by_session_state", keyPath: ["sessionId", "state"] }] },
  { name: "researchGenerations", keyPath: "id", indexes: [{ name: "by_project", keyPath: "projectId" }, { name: "by_spec", keyPath: "specId" }] },
];

let dbPromise: Promise<IDBDatabase> | null = null;

/** Opens (or returns the already-open) shared Studio database. Cached per module instance. */
export function openStudioDb(): Promise<IDBDatabase> {
  if (!dbPromise) dbPromise = openDatabase(DB_NAME, DB_VERSION, STORES).then(db => {
    db.onversionchange = () => {
      db.close(); dbPromise = null;
      if (typeof window !== "undefined") window.dispatchEvent(new Event("studio:storageVersionChanged"));
    };
    return db;
  }).catch(error => { dbPromise = null; throw error; });
  return dbPromise;
}

/** Test-only: forces the next openStudioDb() call to re-open. fake-indexeddb resets its
 *  backing store between test files but this module's cached promise would otherwise survive. */
export function resetStudioDbHandle(): void {
  dbPromise = null;
}
