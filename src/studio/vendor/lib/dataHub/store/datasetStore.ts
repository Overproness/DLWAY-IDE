"use client";
// The Dataset -> DatasetVersion -> DatasetAsset model's live store (Zustand, matching
// lib/ml/preprocessing/prepFlowStore.ts's conventions). Backed by IndexedDB (lib/idb/schema.ts's
// `datasets`/`versions`/`trees` stores); every mutator writes IDB *and* calls
// project-store.ts's upsertAsset/recordLineage so the ProjectAsset DAG stays the single
// lineage source of truth (see lib/project-store.ts's own header comment on that).
//
// On load(), any legacy dataSource/dataset/predictionDataset ProjectAsset not yet represented
// here is migrated in place (lib/dataHub/model/migrate.ts) — additively: the original
// ProjectAsset is never mutated, so components/studio/StudioShell.tsx's dataSourceFromAsset keeps reading it
// unchanged until that read path is switched over to this store in a later pass.

import { create } from "zustand";
import { openStudioDb } from "@/lib/idb/schema";
import { clearBlobReferences, gcProject } from "../storage/opfs";
import { get as idbGet, getAll as idbGetAll, getAllByIndex, put as idbPut, bulkPut as idbBulkPut, del as idbDel, bulkDelete as idbBulkDelete, txDone } from "@/lib/idb/db";
import { getProjectAssets, upsertAsset, recordLineage, removeAssets as removeProjectAssets, setAssetsStatus } from "@/lib/project-store";
import { migrateLegacyAsset } from "../model/migrate";
import { assetTreeEntries, computeTreeId } from "../model/types";
import { assetBlobRefs } from "../bundle/format";
import type { ColumnFormatSpec } from "../../ml/preprocessing/columnFormat";
import type { Dataset, DatasetField, DatasetMeasure, DatasetVersion, DatasetAsset, DatasetVersionStats, StructureMapping } from "../model/types";
import type { DatasetMLSchema } from "../schema/mlSchema";
import type { DatasetConstraints } from "../schema/constraints";
import type { DatasetKind } from "../types";
import { unlinkDatasetSource } from "../sourceLinks";
import { track } from "@/lib/analytics/track";
import type { DatasetSchema } from "@/lib/ml/preprocessing/columnSchema";

function newId(prefix: string): string {
  const rand =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 10);
  return `${prefix}_${rand}`;
}

// Every project change (each upsertAsset/recordLineage) makes the studio re-run load(), so several
// loads routinely overlap. Two counters keep the in-memory store from ever being overwritten by a
// stale snapshot: `loadGeneration` lets only the newest load commit, and `mutationCount` (bumped
// after each IndexedDB commit by a mutator) makes a load whose reads may predate that commit read
// again instead of committing them.
let loadGeneration = 0;
// The most recent load() call. A superseded load waits for it before resolving, so a caller that awaits
// load() and then reads the store never sees the empty state a still-running newer load has yet to fill.
let newestLoad: Promise<void> = Promise.resolve();
let mutationCount = 0;
const MAX_LOAD_ATTEMPTS = 3;

/** Bounds a compound-key index/range to every entry for one id, across the second key part. */
function allForId(id: string): IDBKeyRange {
  return IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER]);
}

/** Deletes the file lists no version refers to any more and returns the hashes they named. A file list is shared by every
 *  version, of any dataset or project, whose files are the same (its id comes from the paths and hashes), so it goes only
 *  when no version is left that uses it. Call it after the versions themselves are gone. */
async function dropUnusedTrees(db: IDBDatabase, treeIds: Iterable<string>): Promise<Set<string>> {
  const stillUsed = new Set((await idbGetAll<DatasetVersion>(db, "versions")).map((v) => v.treeId));
  const goneHashes = new Set<string>();
  for (const treeId of new Set(treeIds)) {
    if (stillUsed.has(treeId)) continue;
    const rows = await idbGetAll<DatasetAsset>(db, "trees", IDBKeyRange.bound([treeId, ""], [treeId, "￿"]));
    for (const row of rows) for (const ref of assetBlobRefs(row)) goneHashes.add(ref.hash);
    await idbBulkDelete(db, "trees", rows.map((r) => [r.treeId, r.path]));
  }
  return goneHashes;
}

/** Releases the project's copy of each blob no remaining file list names, then sweeps. Files kept under a legacy shared
 *  key are not this store's to delete. Returns the bytes given back. */
async function freeUnusedBlobs(db: IDBDatabase, projectId: string, hashes: Set<string>): Promise<number> {
  if (hashes.size === 0) return 0;
  const remaining = new Set((await idbGetAll<DatasetAsset>(db, "trees")).flatMap((asset) => assetBlobRefs(asset).map((ref) => ref.hash)));
  let freedBytes = 0;
  for (const hash of hashes) {
    if (hash.startsWith("legacy-") || remaining.has(hash)) continue;
    const row = await idbGet<{ size?: number }>(db, "blobs", [projectId, hash]);
    freedBytes += row?.size ?? 0;
    await clearBlobReferences(projectId, hash);
  }
  await gcProject(projectId).catch(() => {});
  return freedBytes;
}

/** The same "one row per file" stats convention ingestFolderAsDataset's own initial version
 *  already uses (fileCount/rowCount both count real files, directories don't count as a "row") —
 *  reused here so addDirectory/moveAsset's own new versions stay consistent with it rather than
 *  drifting to a second, slightly different computation. */
function manifestStats(assets: DatasetAsset[]): DatasetVersionStats {
  const fileAssets = assets.filter((a) => a.kind === "file");
  const totalBytes = fileAssets.reduce((sum, a) => sum + (a.blob?.size ?? 0), 0);
  return { fileCount: fileAssets.length, totalBytes, rowCount: fileAssets.length, columnCount: null };
}

export interface NewDatasetInput {
  name: string;
  kind: DatasetKind;
  origin: Dataset["origin"];
  folderPath?: string;
  tags?: string[];
  /** Overrides the generated id — for a caller (DataHub.tsx's ingest path) that already
   *  generated an id for the LoadedFile/DataSource this Dataset must line up with 1:1, the same
   *  reason session.ts's addStep takes an options.stepId override. Defaults to a fresh id. */
  id?: string;
  /** ML column roles to start the dataset with (a derived dataset inheriting its source's). Written
   *  with the dataset's own row — setMLSchema() can't be used right after creation, since it does
   *  nothing while the in-memory store is mid-reload. */
  mlSchema?: DatasetMLSchema;
  /** Content present at creation is v1, committed with the dataset and tree. Omit only when
   *  deliberately creating an empty dataset (for example, a reserved pipeline output). */
  initialVersion?: Omit<NewVersionInput, "parentVersionId">;
}

export interface NewVersionInput {
  createdBy: DatasetVersion["createdBy"];
  /** Defaults to the dataset's current version id. */
  parentVersionId?: string | null;
  assets: DatasetAsset[];
  primaryAssetPath: string | null;
  schema?: DatasetSchema;
  stats: DatasetVersionStats;
  label?: string;
  recipeRef?: DatasetVersion["recipeRef"];
  /** Display formats to save with the version — see DatasetVersion.columnFormats. */
  columnFormats?: DatasetVersion["columnFormats"];
  /** Marks the version as a copy of an earlier one — see DatasetVersion.restoredFromVersionId. */
  restoredFromVersionId?: string;
  /** Provenance of the CONTENT (where it came from: Kaggle, a database, Hugging Face, the model it was prepared for), carried onto
   *  the new version when it holds the same content as an earlier one. */
  carryOver?: Partial<Pick<DatasetVersion, "modelMeta" | "kaggleRef" | "databaseRef" | "hfRef" | "bucketRef">>;
}

interface DatasetStoreState {
  ready: boolean;
  projectId: string | null;

  datasets: Record<string, Dataset>;
  /** Stable, sorted (most-recently-updated first) list of dataset ids for rendering. */
  datasetOrder: string[];
  /** Current versions only — full history is loaded lazily via loadVersionHistory. */
  versions: Record<string, DatasetVersion>;
  versionIdsByDataset: Record<string, string[]>;

  activeDatasetId: string | null;
  /** Per-dataset time-travel selection — defaults to the current version when absent. */
  activeVersionIdByDataset: Record<string, string>;

  load(projectId: string): Promise<void>;
  addDataset(input: NewDatasetInput): Promise<Dataset>;
  addVersion(datasetId: string, input: NewVersionInput): Promise<DatasetVersion>;
  renameDataset(id: string, name: string): Promise<void>;
  /** Post-hoc provenance patch for DataHub.tsx's Kaggle import flow, which only learns a file
   *  came from Kaggle *after* addFile/emitToRegistry already created the dataset — sets
   *  Dataset.origin and attaches kaggleRef to the current version. Narrow and Kaggle-specific
   *  rather than a generic "set origin" API, since nothing else needs one today. */
  setDatasetKaggleOrigin(id: string, kaggleRef: NonNullable<DatasetVersion["kaggleRef"]>): Promise<void>;
  /** The Hugging Face counterpart of setDatasetKaggleOrigin. */
  setDatasetHuggingFaceOrigin(id: string, hfRef: NonNullable<DatasetVersion["hfRef"]>): Promise<void>;
  /** The cloud-bucket counterpart of setDatasetHuggingFaceOrigin. */
  setDatasetBucketOrigin(id: string, bucketRef: NonNullable<DatasetVersion["bucketRef"]>): Promise<void>;
  /** The Google Drive / OneDrive counterpart. */
  setDatasetDriveOrigin(id: string, driveRef: NonNullable<DatasetVersion["driveRef"]>): Promise<void>;
  /** Writes a complete dataset (all its versions and trees) read from a .dlway bundle, creating
   *  its project assets and lineage. Overwrites records with the same ids (an archive restore). */
  importDatasetRecords(entry: { dataset: Dataset; versions: DatasetVersion[]; assets: DatasetAsset[] }): Promise<void>;
  /** Archive flags (lib/dataHub/bundle/archive.ts owns the byte moves). `patch` null clears. */
  setArchiveState(id: string, patch: Pick<Dataset, "archivedAt" | "archive"> | null): Promise<void>;
  /** Replaces a dataset row as-is (versions untouched) — restoring an archive's current metadata. */
  putDatasetRecord(dataset: Dataset): Promise<void>;
  /** Soft delete — sets deletedAt, touches nothing else. Reversible via restoreDataset(). */
  trashDataset(id: string, reason?: Dataset["deletedReason"]): Promise<void>;
  restoreDataset(id: string): Promise<void>;
  /** `trashDataset` / `restoreDataset` for many at once, with one write of the project and one update of the store: a screen listing hundreds of datasets redraws once, not once for each. */
  trashDatasets(ids: readonly string[], reason?: Dataset["deletedReason"]): Promise<void>;
  restoreDatasets(ids: readonly string[]): Promise<void>;
  /** Adds `collection` to each dataset's Dataset.tags if not already present — a no-op per
   *  dataset that already carries it. Flat, manually-assigned membership only; there's no nesting
   *  and no rule-based ("smart") collections here, both real, disclosed cuts from artboard 16a. */
  addDatasetsToCollection(ids: string[], collection: string): Promise<void>;
  removeDatasetFromCollection(id: string, collection: string): Promise<void>;
  /** Saves the Structure Manager's Roles-tab mapping (template + rules) for a dataset — see
   *  Dataset.structureMapping's own doc comment on why this lives on Dataset, not DatasetVersion. */
  setStructureMapping(id: string, mapping: StructureMapping): Promise<void>;
  setMLSchema(id: string, schema: DatasetMLSchema): Promise<void>;
  setConstraints(id: string, constraints: DatasetConstraints): Promise<void>;
  /** Replaces the measures saved on a dataset (lib/formula/datasetMeasures.ts). */
  setMeasures(id: string, measures: DatasetMeasure[]): Promise<void>;
  /** Sets (or, with null, clears) the display format of one column of the dataset's current version: the one format Transform, Profile, dashboards and PrepFlow all read. */
  setColumnFormat(datasetId: string, column: string, format: ColumnFormatSpec | null): Promise<void>;
  /** Replaces the bins and groups saved on a dataset (lib/formula/datasetFields.ts). */
  setFields(id: string, fields: DatasetField[]): Promise<void>;
  /** Replaces the saved order of values, by column or field name. */
  setValueOrders(id: string, orders: Record<string, string[]>): Promise<void>;
  /** Adds a real, empty "dir"-kind placeholder row — the one thing a flat file-list ingest
   *  (ingestFolderAsDataset) can never produce on its own, and the prerequisite drag-to-reorganize
   *  needs for "move a file into a brand-new, not-yet-existing folder." A new DatasetVersion,
   *  the same as every other structural tree edit (addVersion recomputes treeId from the full
   *  asset list) — this is a real content change, not a side-channel mutation of an otherwise-
   *  immutable existing version's tree. Throws if `parentPath/name` already exists. */
  addDirectory(datasetId: string, parentPath: string, name: string): Promise<void>;
  /** Moves one file (not a directory — see the implementation's own note) to a new parent path,
   *  creating a new DatasetVersion with that one asset's path/parentPath rewritten. Throws if the
   *  source path doesn't exist, isn't a file, or the destination path is already taken. */
  moveAsset(datasetId: string, fromPath: string, toParentPath: string): Promise<void>;
  /** "Promote"/"Rollback" (design artboard 12b) — both the SAME real mutation: point
   *  Dataset.currentVersionId at an already-existing version, with no new version created and no
   *  treeId recomputed (unlike every other mutator here, which all create a new version). The
   *  version being promoted to must already be known locally (e.g. from loadVersionHistory) —
   *  passed in directly rather than re-fetched, since a caller showing a version list already has
   *  it in hand. Throws if `version.datasetId` doesn't match `datasetId`, a real guard against a
   *  caller accidentally promoting a version from the wrong dataset. */
  promoteVersion(datasetId: string, version: DatasetVersion): Promise<void>;
  /** "Restore as new version": creates the next version holding the SAME files as an earlier one, labelled "restored from vN", and makes it
   *  current. The newest version is then always the current one and history stays a straight line, where moving the current pointer
   *  (promoteVersion) left the old branch hanging. It costs no storage: versions with the same files share one file tree. The restored
   *  version's parent is the version that was current, so "from vN" in the timeline still says what the new version replaced. Throws if
   *  the version belongs to a different dataset. */
  restoreVersionAsNew(datasetId: string, version: DatasetVersion): Promise<DatasetVersion>;
  /** "📌 Pin for training" (design artboard 12b) — a real, stored, displayed fact (Dataset.
   *  pinnedVersionId), but see that field's own doc comment for the real, disclosed limit: nothing
   *  downstream consumes it yet. `versionId: null` clears an existing pin. */
  setPinnedVersion(datasetId: string, versionId: string | null): Promise<void>;
  /** Permanent, irreversible delete — versions, tree rows, the ProjectAsset DAG entries and the bytes only this dataset held are
   *  all removed. A file list or file another dataset's versions still use stays (a duplicate dataset shares them). Returns the
   *  bytes given back. Whatever else points at the dataset — a pipeline, a model trained on it — is the caller's to check first. */
  removeDataset(id: string): Promise<{ freedBytes: number }>;
  /** `removeDataset` for many at once. Each dataset's records and files go one after another (a file two of them share stays until the last goes), but the project is written and the store updated once at the end, so
   *  a screen listing hundreds of them redraws once. `onProgress` is told after each; `signal` stops between datasets (what was already removed stays removed). */
  removeDatasets(ids: readonly string[], options?: { onProgress?: (done: number, total: number) => void; signal?: AbortSignal }): Promise<{ freedBytes: number; removed: number }>;
  /** Permanently removes some OLD versions of one dataset, keeping the dataset and its other versions: their rows, the file lists
   *  no other version uses, the version's entry in the project's asset graph, and the bytes only they held. The dataset's current
   *  version and its pinned version are never removed (they are skipped and reported), and a version that was not asked for is
   *  never touched. Whatever else still points at a removed version — a pipeline, a dashboard, a model trained on it — is the
   *  caller's to check first (see lib/pipelines/catalogue/compaction.ts, which does). Version numbers are not reused. */
  removeVersions(datasetId: string, versionIds: string[]): Promise<{ removed: string[]; skipped: string[]; freedBytes: number }>;
  setActive(datasetId: string | null): void;
  setActiveVersion(datasetId: string, versionId: string): void;
  loadVersionHistory(datasetId: string): Promise<DatasetVersion[]>;
  listChildren(treeId: string, parentPath: string): Promise<DatasetAsset[]>;
  /** Every asset row for one tree at once — see the implementation's own doc comment. */
  listAllAssets(treeId: string): Promise<DatasetAsset[]>;
  /** Fetches one specific asset by its exact path — the [treeId, path] primary key. */
  getAsset(treeId: string, path: string): Promise<DatasetAsset | null>;
}

interface DatasetSnapshot {
  datasets: Record<string, Dataset>;
  datasetOrder: string[];
  versions: Record<string, DatasetVersion>;
  versionIdsByDataset: Record<string, string[]>;
}

/** Reads (and, for legacy assets not yet represented here, migrates) one project's datasets
 *  from IndexedDB. Pure with respect to the store: load() decides whether the result may be committed. */
async function readSnapshot(projectId: string): Promise<DatasetSnapshot> {
  const db = await openStudioDb();
  const existingDatasets = await getAllByIndex<Dataset>(db, "datasets", "by_project", projectId);
  const existingById = new Map(existingDatasets.map((d) => [d.id, d]));

  const legacyAssets = getProjectAssets(projectId).filter(
    (a) => a.type === "dataSource" || a.type === "dataset" || a.type === "predictionDataset",
  );

  const allDatasets: Dataset[] = [];
  const currentVersions: DatasetVersion[] = [];

  for (const asset of legacyAssets) {
    const existing = existingById.get(asset.id);

    if (!existing) {
      // First-time migration.
      const result = migrateLegacyAsset(projectId, asset);
      if (!result) continue;
      await idbPut(db, "datasets", result.dataset);
      await idbPut(db, "versions", result.version);
      await idbBulkPut(db, "trees", result.assets);
      const versionAsset = upsertAsset(
        {
          id: result.version.id,
          type: "datasetVersion",
          name: `${asset.name}, v${result.version.versionNumber}`,
          module: "dataHub",
          status: "ready",
          metadata: { datasetId: result.dataset.id, versionNumber: result.version.versionNumber },
        },
        projectId,
      );
      if (versionAsset) recordLineage([asset.id], versionAsset.id, projectId);
      allDatasets.push(result.dataset);
      currentVersions.push(result.version);
      continue;
    }

    if (existing.sourceAssetVersion === undefined || existing.sourceAssetVersion === asset.version) {
      // Either a natively-created dataset (addDataset also writes a "dataSource"-typed
      // ProjectAsset, so it lands in `legacyAssets` too, but was never migrated and has no
      // sourceAssetVersion to compare) or an already-migrated dataset that's unchanged since
      // — either way, carry the existing row through as-is.
      const version = await idbGet<DatasetVersion>(db, "versions", existing.currentVersionId);
      allDatasets.push(existing);
      if (version) currentVersions.push(version);
      continue;
    }

    // The underlying legacy asset's content changed since it was last migrated (e.g. the
    // same file re-imported, which keeps the same ProjectAsset.id but a new blob) — detected
    // via ProjectAsset.version, project-store.ts's own monotonic per-write counter. Re-migrate
    // as a genuinely new DatasetVersion rather than silently treating "already has a Dataset
    // row" as "nothing to do," which would otherwise make re-imports invisible to this model.
    const fresh = migrateLegacyAsset(projectId, asset);
    if (!fresh) {
      const version = await idbGet<DatasetVersion>(db, "versions", existing.currentVersionId);
      allDatasets.push(existing);
      if (version) currentVersions.push(version);
      continue;
    }

    const versionNumber = existing.versionCount + 1;
    const newVersion: DatasetVersion = {
      ...fresh.version,
      id: `dsv_${asset.id}_v${versionNumber}`,
      versionNumber,
      parentVersionId: existing.currentVersionId,
    };
    const updatedDataset: Dataset = {
      ...existing,
      name: asset.name,
      updatedAt: asset.updatedAt,
      currentVersionId: newVersion.id,
      versionCount: versionNumber,
      sourceAssetVersion: asset.version,
    };

    await idbPut(db, "versions", newVersion);
    await idbBulkPut(db, "trees", fresh.assets);
    await idbPut(db, "datasets", updatedDataset);

    const versionAsset = upsertAsset(
      {
        id: newVersion.id,
        type: "datasetVersion",
        name: `${asset.name}, v${versionNumber}`,
        module: "dataHub",
        status: "ready",
        metadata: { datasetId: existing.id, versionNumber },
      },
      projectId,
    );
    if (versionAsset) recordLineage([existing.currentVersionId], versionAsset.id, projectId);

    allDatasets.push(updatedDataset);
    currentVersions.push(newVersion);
  }

  const datasets: Record<string, Dataset> = {};
  const versions: Record<string, DatasetVersion> = {};
  const versionIdsByDataset: Record<string, string[]> = {};
  for (const d of allDatasets) {
    datasets[d.id] = d;
    versionIdsByDataset[d.id] = [d.currentVersionId];
  }
  for (const v of currentVersions) versions[v.id] = v;

  const datasetOrder = allDatasets
    .slice()
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .map((d) => d.id);

  return { datasets, datasetOrder, versions, versionIdsByDataset };
}

export const useDatasetStore = create<DatasetStoreState>((set, get) => ({
  ready: false,
  projectId: null,
  datasets: {},
  datasetOrder: [],
  versions: {},
  versionIdsByDataset: {},
  activeDatasetId: null,
  activeVersionIdByDataset: {},

  async load(projectId: string) {
    const generation = ++loadGeneration;
    // Same project: keep serving the current data while it reloads. Clearing it here is what left
    // other code (e.g. addVersion) looking at an empty store on every project change.
    if (get().projectId === projectId) {
      set({ ready: false });
    } else {
      set({
        ready: false,
        projectId,
        datasets: {},
        datasetOrder: [],
        versions: {},
        versionIdsByDataset: {},
        activeDatasetId: null,
        activeVersionIdByDataset: {},
      });
    }

    const run = (async () => {
      for (let attempt = 1; ; attempt++) {
        const mutationsAtStart = mutationCount;
        const snapshot = await readSnapshot(projectId);
        if (generation !== loadGeneration) {
          // A newer load is in flight and will commit instead — wait for it, so this call resolves
          // with the store populated rather than in the empty state that load started from.
          await newestLoad.catch(() => {});
          return;
        }
        if (mutationCount !== mutationsAtStart && attempt < MAX_LOAD_ATTEMPTS) continue; // a write landed mid-read
        set({ ready: true, ...snapshot });
        return;
      }
    })();
    newestLoad = run;
    return run;
  },

  async addDataset(input: NewDatasetInput) {
    const { projectId } = get();
    if (!projectId) throw new Error("datasetStore.addDataset: no project loaded, call load() first");
    const db = await openStudioDb();

    const datasetId = input.id ?? newId("dataset");
    const versionId = newId("dsv");
    const now = Date.now();
    const initial = input.initialVersion;
    const treeId = computeTreeId(assetTreeEntries(initial?.assets ?? []));

    const version: DatasetVersion = {
      id: versionId,
      datasetId,
      projectId,
      versionNumber: 1,
      createdAt: now,
      createdBy: initial?.createdBy ?? "import",
      parentVersionId: null,
      treeId,
      stats: initial?.stats ?? { fileCount: 0, totalBytes: 0, rowCount: null, columnCount: null },
      primaryAssetPath: initial?.primaryAssetPath ?? null,
      schema: initial?.schema,
      recipeRef: initial?.recipeRef,
      columnFormats: initial?.columnFormats,
      label: initial?.label,
      // Where the content came from, and what it was prepared for (PrepFlow's chosen target): the same as addVersion keeps.
      ...(initial?.carryOver ?? {}),
      status: "ready",
    };

    const dataset: Dataset = {
      id: datasetId,
      projectId,
      name: input.name,
      kind: input.kind,
      createdAt: now,
      updatedAt: now,
      currentVersionId: versionId,
      versionCount: 1,
      folderPath: input.folderPath,
      origin: input.origin,
      tags: input.tags,
      mlSchema: input.mlSchema,
    };

    // IndexedDB first: the asset writes below fire project-change events, and the reloads those
    // start must find this dataset.
    const tx = db.transaction(["datasets", "versions", "trees"], "readwrite");
    const committed = txDone(tx);
    try {
      tx.objectStore("datasets").add(dataset);
      tx.objectStore("versions").add(version);
      for (const asset of initial?.assets ?? []) tx.objectStore("trees").put({ ...asset, treeId });
      await committed;
    } catch (error) {
      // A synchronous DataError/DataCloneError does not abort an IndexedDB transaction itself.
      // Explicitly abort so queued dataset/version writes cannot become an incomplete import.
      try { tx.abort(); } catch { /* already aborted or finished */ }
      await committed.catch(() => {});
      throw error;
    }
    mutationCount++;

    // The project this dataset was stamped with — never whatever project happens to be active by
    // the time an await resolves.
    upsertAsset(
      {
        id: datasetId,
        type: "dataSource",
        name: input.name,
        module: "dataHub",
        status: "ready",
        metadata: { storeVersion: 2, currentVersionId: versionId, versionCount: 1, kind: input.kind },
      },
      projectId,
    );
    const versionAsset = upsertAsset(
      {
        id: versionId,
        type: "datasetVersion",
        name: `${input.name}, v1`,
        module: "dataHub",
        status: "ready",
        metadata: { datasetId, versionNumber: 1 },
      },
      projectId,
    );
    if (versionAsset) recordLineage([datasetId], versionAsset.id, projectId);

    if (get().projectId === projectId) {
      set((state) => ({
        datasets: { ...state.datasets, [datasetId]: dataset },
        datasetOrder: [datasetId, ...state.datasetOrder.filter((id) => id !== datasetId)],
        versions: { ...state.versions, [versionId]: version },
        versionIdsByDataset: { ...state.versionIdsByDataset, [datasetId]: [versionId] },
      }));
    }

    track("dataset_added", { source: input.origin });
    return dataset;
  },

  async addVersion(datasetId: string, input: NewVersionInput) {
    const { projectId } = get();
    if (!projectId) throw new Error("datasetStore.addVersion: no project loaded, call load() first");

    const db = await openStudioDb();
    const versionId = newId("dsv");
    const now = Date.now();
    // A remote (query-in-place) asset has no blob; its remote key stands in so two different
    // remote datasets with the same file name never share a tree.
    const treeId = computeTreeId(assetTreeEntries(input.assets));
    const assetsWithTree = input.assets.map((a) => ({ ...a, treeId }));

    // The dataset row is read from IndexedDB inside the same transaction that writes the new
    // version — not from the in-memory store, which is cleared or replaced by every overlapping
    // reload and can lag a just-committed write (a stale versionCount would reuse a version
    // number). The row must belong to the project the store is bound to.
    const outcome: { created: { version: DatasetVersion; updatedDataset: Dataset } | null; error: Error | null } = {
      created: null,
      error: null,
    };
    const tx = db.transaction(["datasets", "versions", "trees"], "readwrite");
    const datasetsStore = tx.objectStore("datasets");
    const datasetReq = datasetsStore.get(datasetId);
    datasetReq.onsuccess = () => {
      const existing = datasetReq.result as Dataset | undefined;
      if (!existing || existing.projectId !== projectId) {
        outcome.error = new Error(`datasetStore.addVersion: unknown dataset "${datasetId}"`);
        tx.abort();
        return;
      }
      const versionNumber = existing.versionCount + 1;
      const parentVersionId = input.parentVersionId ?? existing.currentVersionId;
      const version: DatasetVersion = {
        id: versionId,
        datasetId,
        projectId,
        versionNumber,
        label: input.label,
        createdAt: now,
        createdBy: input.createdBy,
        parentVersionId,
        treeId,
        stats: input.stats,
        primaryAssetPath: input.primaryAssetPath,
        schema: input.schema,
        recipeRef: input.recipeRef,
        ...(input.columnFormats && Object.keys(input.columnFormats).length > 0 ? { columnFormats: input.columnFormats } : {}),
        ...(input.restoredFromVersionId ? { restoredFromVersionId: input.restoredFromVersionId } : {}),
        ...(input.carryOver ?? {}),
        status: "ready",
      };
      const updatedDataset: Dataset = {
        ...existing,
        updatedAt: now,
        currentVersionId: versionId,
        versionCount: versionNumber,
      };
      tx.objectStore("versions").put(version);
      const treesStore = tx.objectStore("trees");
      for (const asset of assetsWithTree) treesStore.put(asset);
      datasetsStore.put(updatedDataset);
      outcome.created = { version, updatedDataset };
    };
    try {
      await txDone(tx);
    } catch (err) {
      throw outcome.error ?? err;
    }
    if (!outcome.created) throw outcome.error ?? new Error(`datasetStore.addVersion: could not add a version to "${datasetId}"`);
    const { version, updatedDataset } = outcome.created;
    const { parentVersionId, versionNumber } = version;
    mutationCount++;

    const versionAsset = upsertAsset(
      {
        id: versionId,
        type: "datasetVersion",
        name: `${updatedDataset.name}, v${versionNumber}`,
        module: "dataHub",
        status: "ready",
        metadata: { datasetId, versionNumber },
      },
      projectId,
    );
    if (versionAsset) {
      // The plan's lineage table has a transform-created version depend on both its parent
      // version and the recipe that produced it — only ever adds a second input when a caller
      // (currently only applyRecipe) actually supplied one; every other creation path (import,
      // prepflow, sync, manual) is unaffected.
      const lineageInputs = input.recipeRef && parentVersionId ? [parentVersionId, input.recipeRef.assetId] : parentVersionId ? [parentVersionId] : [];
      recordLineage(lineageInputs, versionAsset.id, projectId);
    }

    if (get().projectId === projectId) {
      set((state) => ({
        datasets: { ...state.datasets, [datasetId]: updatedDataset },
        datasetOrder: [datasetId, ...state.datasetOrder.filter((id) => id !== datasetId)],
        versions: { ...state.versions, [versionId]: version },
        versionIdsByDataset: {
          ...state.versionIdsByDataset,
          [datasetId]: [versionId, ...(state.versionIdsByDataset[datasetId] ?? [])],
        },
      }));
    }

    return version;
  },

  async renameDataset(id: string, name: string) {
    const { datasets } = get();
    const existing = datasets[id];
    if (!existing) return;
    const db = await openStudioDb();
    const updated: Dataset = { ...existing, name, updatedAt: Date.now() };
    await idbPut(db, "datasets", updated);
    // metadata: {} is a no-op merge (upsertAsset spreads existing metadata under new keys) —
    // this only updates the top-level ProjectAsset.name, which dataSourceFromAsset's legacy
    // reconstruction also reads directly, so a rename here is visible on the old read path too.
    upsertAsset({ id, type: "dataSource", name, module: "dataHub", status: "ready", metadata: {} }, existing.projectId);
    for (const asset of getProjectAssets(existing.projectId)) {
      if (asset.type === "datasetVersion" && asset.metadata.datasetId === id) {
        upsertAsset({ id: asset.id, type: asset.type, name: `${name}, v${asset.metadata.versionNumber}`, module: asset.module, status: asset.status, metadata: {} }, existing.projectId);
      }
    }
    set((state) => ({ datasets: { ...state.datasets, [id]: updated } }));
  },

  async setDatasetKaggleOrigin(id: string, kaggleRef: NonNullable<DatasetVersion["kaggleRef"]>) {
    const { datasets, versions } = get();
    const existing = datasets[id];
    if (!existing) return;
    const version = versions[existing.currentVersionId];
    const db = await openStudioDb();

    const updatedDataset: Dataset = { ...existing, origin: "kaggle_import", updatedAt: Date.now() };
    await idbPut(db, "datasets", updatedDataset);

    let updatedVersion: DatasetVersion | undefined;
    if (version) {
      updatedVersion = { ...version, kaggleRef };
      await idbPut(db, "versions", updatedVersion);
    }

    set((state) => ({
      datasets: { ...state.datasets, [id]: updatedDataset },
      versions: updatedVersion ? { ...state.versions, [updatedVersion!.id]: updatedVersion! } : state.versions,
    }));
  },

  async setDatasetHuggingFaceOrigin(id: string, hfRef: NonNullable<DatasetVersion["hfRef"]>) {
    const { datasets, versions } = get();
    const existing = datasets[id];
    if (!existing) return;
    const version = versions[existing.currentVersionId];
    const db = await openStudioDb();

    const updatedDataset: Dataset = { ...existing, origin: "huggingface", updatedAt: Date.now() };
    await idbPut(db, "datasets", updatedDataset);

    let updatedVersion: DatasetVersion | undefined;
    if (version) {
      updatedVersion = { ...version, hfRef };
      await idbPut(db, "versions", updatedVersion);
    }

    set((state) => ({
      datasets: { ...state.datasets, [id]: updatedDataset },
      versions: updatedVersion ? { ...state.versions, [updatedVersion!.id]: updatedVersion! } : state.versions,
    }));
  },

  async setDatasetBucketOrigin(id: string, bucketRef: NonNullable<DatasetVersion["bucketRef"]>) {
    const { datasets, versions } = get();
    const existing = datasets[id];
    if (!existing) return;
    const version = versions[existing.currentVersionId];
    const db = await openStudioDb();

    const updatedDataset: Dataset = { ...existing, origin: "cloud_storage", updatedAt: Date.now() };
    await idbPut(db, "datasets", updatedDataset);

    let updatedVersion: DatasetVersion | undefined;
    if (version) {
      updatedVersion = { ...version, bucketRef };
      await idbPut(db, "versions", updatedVersion);
    }

    set((state) => ({
      datasets: { ...state.datasets, [id]: updatedDataset },
      versions: updatedVersion ? { ...state.versions, [updatedVersion!.id]: updatedVersion! } : state.versions,
    }));
  },

  async setDatasetDriveOrigin(id: string, driveRef: NonNullable<DatasetVersion["driveRef"]>) {
    const { datasets, versions } = get();
    const existing = datasets[id];
    if (!existing) return;
    const version = versions[existing.currentVersionId];
    const db = await openStudioDb();

    const updatedDataset: Dataset = { ...existing, origin: "cloud_drive", updatedAt: Date.now() };
    await idbPut(db, "datasets", updatedDataset);

    let updatedVersion: DatasetVersion | undefined;
    if (version) {
      updatedVersion = { ...version, driveRef };
      await idbPut(db, "versions", updatedVersion);
    }

    set((state) => ({
      datasets: { ...state.datasets, [id]: updatedDataset },
      versions: updatedVersion ? { ...state.versions, [updatedVersion!.id]: updatedVersion! } : state.versions,
    }));
  },

  async importDatasetRecords(entry) {
    const { projectId } = get();
    if (!projectId) throw new Error("datasetStore.importDatasetRecords: no project loaded, call load() first");
    const db = await openStudioDb();
    const { dataset } = entry;
    const versions = [...entry.versions].sort((a, b) => a.versionNumber - b.versionNumber);

    await idbBulkPut(db, "trees", entry.assets);
    await idbBulkPut(db, "versions", versions);
    await idbPut(db, "datasets", dataset);

    upsertAsset({
      id: dataset.id,
      type: "dataSource",
      name: dataset.name,
      module: "dataHub",
      status: "ready",
      metadata: { storeVersion: 2, currentVersionId: dataset.currentVersionId, versionCount: dataset.versionCount, kind: dataset.kind },
    });
    for (const v of versions) {
      const versionAsset = upsertAsset({
        id: v.id,
        type: "datasetVersion",
        name: `${dataset.name}, v${v.versionNumber}`,
        module: "dataHub",
        status: "ready",
        metadata: { datasetId: dataset.id, versionNumber: v.versionNumber },
      });
      if (!versionAsset) continue;
      const inputs = [v.parentVersionId ?? dataset.id, ...(v.recipeRef ? [v.recipeRef.assetId] : [])];
      recordLineage(inputs, versionAsset.id);
    }

    set((state) => ({
      datasets: { ...state.datasets, [dataset.id]: dataset },
      datasetOrder: [dataset.id, ...state.datasetOrder.filter((id) => id !== dataset.id)],
      versions: { ...state.versions, ...Object.fromEntries(versions.map((v) => [v.id, v])) },
      versionIdsByDataset: { ...state.versionIdsByDataset, [dataset.id]: [...versions].reverse().map((v) => v.id) },
    }));
  },

  async putDatasetRecord(dataset) {
    const db = await openStudioDb();
    await idbPut(db, "datasets", dataset);
    set((state) => ({ datasets: { ...state.datasets, [dataset.id]: dataset } }));
  },

  async setArchiveState(id, patch) {
    const existing = get().datasets[id];
    if (!existing) return;
    const updated: Dataset = { ...existing, archivedAt: patch?.archivedAt, archive: patch?.archive };
    const db = await openStudioDb();
    await idbPut(db, "datasets", updated);
    set((state) => ({ datasets: { ...state.datasets, [id]: updated } }));
  },

  async addDatasetsToCollection(ids: string[], collection: string) {
    const name = collection.trim();
    if (!name) return;
    const db = await openStudioDb();
    const updates: Record<string, Dataset> = {};
    for (const id of ids) {
      const existing = get().datasets[id];
      if (!existing || existing.tags?.includes(name)) continue;
      const updated: Dataset = { ...existing, tags: [...(existing.tags ?? []), name], updatedAt: Date.now() };
      await idbPut(db, "datasets", updated);
      updates[id] = updated;
    }
    if (Object.keys(updates).length === 0) return;
    set((state) => ({ datasets: { ...state.datasets, ...updates } }));
  },

  async removeDatasetFromCollection(id: string, collection: string) {
    const existing = get().datasets[id];
    if (!existing?.tags?.includes(collection)) return;
    const db = await openStudioDb();
    const updated: Dataset = { ...existing, tags: existing.tags.filter((t) => t !== collection), updatedAt: Date.now() };
    await idbPut(db, "datasets", updated);
    set((state) => ({ datasets: { ...state.datasets, [id]: updated } }));
  },

  async setStructureMapping(id: string, mapping: StructureMapping) {
    const existing = get().datasets[id];
    if (!existing) return;
    const db = await openStudioDb();
    const updated: Dataset = { ...existing, structureMapping: mapping, updatedAt: Date.now() };
    await idbPut(db, "datasets", updated);
    set((state) => ({ datasets: { ...state.datasets, [id]: updated } }));
  },

  async setMLSchema(id: string, schema: DatasetMLSchema) {
    const existing = get().datasets[id];
    if (!existing) return;
    const db = await openStudioDb();
    const updated: Dataset = { ...existing, mlSchema: schema, updatedAt: Date.now() };
    await idbPut(db, "datasets", updated);
    set((state) => ({ datasets: { ...state.datasets, [id]: updated } }));
  },

  async setMeasures(id: string, measures: DatasetMeasure[]) {
    const existing = get().datasets[id];
    if (!existing) return;
    const db = await openStudioDb();
    const updated: Dataset = { ...existing, measures, updatedAt: Date.now() };
    await idbPut(db, "datasets", updated);
    set((state) => ({ datasets: { ...state.datasets, [id]: updated } }));
  },

  async setColumnFormat(datasetId: string, column: string, format: ColumnFormatSpec | null) {
    const { datasets, versions } = get();
    const dataset = datasets[datasetId];
    const version = dataset ? versions[dataset.currentVersionId] : undefined;
    if (!dataset || !version) return;
    const formats = { ...(version.columnFormats ?? {}) };
    if (format) formats[column] = format;
    else delete formats[column];
    const updated: DatasetVersion = { ...version, ...(Object.keys(formats).length > 0 ? { columnFormats: formats } : { columnFormats: undefined }) };
    const db = await openStudioDb();
    await idbPut(db, "versions", updated);
    set((state) => ({ versions: { ...state.versions, [updated.id]: updated } }));
  },

  async setFields(id: string, fields: DatasetField[]) {
    const existing = get().datasets[id];
    if (!existing) return;
    const db = await openStudioDb();
    const updated: Dataset = { ...existing, fields, updatedAt: Date.now() };
    await idbPut(db, "datasets", updated);
    set((state) => ({ datasets: { ...state.datasets, [id]: updated } }));
  },

  async setValueOrders(id: string, orders: Record<string, string[]>) {
    const existing = get().datasets[id];
    if (!existing) return;
    const db = await openStudioDb();
    const updated: Dataset = { ...existing, valueOrders: orders, updatedAt: Date.now() };
    await idbPut(db, "datasets", updated);
    set((state) => ({ datasets: { ...state.datasets, [id]: updated } }));
  },

  async setConstraints(id: string, constraints: DatasetConstraints) {
    const existing = get().datasets[id];
    if (!existing) return;
    const db = await openStudioDb();
    const updated: Dataset = { ...existing, constraints, updatedAt: Date.now() };
    await idbPut(db, "datasets", updated);
    set((state) => ({ datasets: { ...state.datasets, [id]: updated } }));
  },

  async promoteVersion(datasetId: string, version: DatasetVersion) {
    if (version.datasetId !== datasetId) {
      throw new Error(`datasetStore.promoteVersion: version "${version.id}" belongs to a different dataset.`);
    }
    const { datasets } = get();
    const dataset = datasets[datasetId];
    if (!dataset) throw new Error(`datasetStore.promoteVersion: unknown dataset "${datasetId}"`);
    if (dataset.currentVersionId === version.id) return; // already current — a real no-op, not an error

    const db = await openStudioDb();
    const updated: Dataset = { ...dataset, currentVersionId: version.id, updatedAt: Date.now() };
    await idbPut(db, "datasets", updated);
    set((state) => ({
      datasets: { ...state.datasets, [datasetId]: updated },
      versions: { ...state.versions, [version.id]: version },
    }));
    // Moving the pointer changed which rows every other screen should read, but only a change to a project asset tells them to look
    // again (the data registry behind dashboards, PrepFlow and Model Builder refreshes on that notice). Without it they kept showing
    // the old version's rows. The version's own asset is touched, not the dataset's, whose version counter decides whether an
    // imported file counts as changed.
    upsertAsset(
      { id: version.id, type: "datasetVersion", name: `${dataset.name}, v${version.versionNumber}`, module: "dataHub", status: "ready", metadata: { datasetId, versionNumber: version.versionNumber } },
      dataset.projectId,
    );
  },

  async restoreVersionAsNew(datasetId: string, version: DatasetVersion) {
    if (version.datasetId !== datasetId) {
      throw new Error(`datasetStore.restoreVersionAsNew: version "${version.id}" belongs to a different dataset.`);
    }
    const dataset = get().datasets[datasetId];
    if (!dataset) throw new Error(`datasetStore.restoreVersionAsNew: unknown dataset "${datasetId}"`);
    // The same files, so the new version lands on the same file tree: nothing is copied.
    const assets = await get().listAllAssets(version.treeId);
    const restored = await get().addVersion(datasetId, {
      createdBy: "manual",
      assets,
      primaryAssetPath: version.primaryAssetPath,
      schema: version.schema,
      stats: version.stats,
      label: `restored from v${version.versionNumber}`,
      columnFormats: version.columnFormats,
      restoredFromVersionId: version.id,
      carryOver: { modelMeta: version.modelMeta, kaggleRef: version.kaggleRef, databaseRef: version.databaseRef, hfRef: version.hfRef, bucketRef: version.bucketRef },
    });
    // The restored content is what the earlier version was made from, as well as the version it replaced.
    recordLineage([version.id], restored.id, dataset.projectId);
    return restored;
  },

  async setPinnedVersion(datasetId: string, versionId: string | null) {
    const { datasets } = get();
    const dataset = datasets[datasetId];
    if (!dataset) return;
    const db = await openStudioDb();
    const updated: Dataset = { ...dataset, pinnedVersionId: versionId, updatedAt: Date.now() };
    await idbPut(db, "datasets", updated);
    set((state) => ({ datasets: { ...state.datasets, [datasetId]: updated } }));
  },

  async addDirectory(datasetId: string, parentPath: string, name: string) {
    const { datasets, versions } = get();
    const dataset = datasets[datasetId];
    if (!dataset) throw new Error(`datasetStore.addDirectory: unknown dataset "${datasetId}"`);
    const version = versions[dataset.currentVersionId];
    if (!version) throw new Error(`datasetStore.addDirectory: no current version for "${datasetId}"`);
    const existing = await get().listAllAssets(version.treeId);
    const path = parentPath ? `${parentPath}/${name}` : name;
    if (existing.some((a) => a.path === path)) {
      throw new Error(`"${path}" already exists.`);
    }
    const dirAsset: DatasetAsset = {
      treeId: "", // addVersion recomputes this from the full asset list, once
      path,
      parentPath,
      name,
      nameLower: name.toLowerCase(),
      kind: "dir",
      role: "primary",
      formatId: "",
      blob: null,
      addedAt: Date.now(),
    };
    const nextAssets = [...existing, dirAsset];
    await get().addVersion(datasetId, {
      createdBy: "manual",
      assets: nextAssets,
      primaryAssetPath: version.primaryAssetPath,
      stats: manifestStats(nextAssets),
    });
  },

  async moveAsset(datasetId: string, fromPath: string, toParentPath: string) {
    const { datasets, versions } = get();
    const dataset = datasets[datasetId];
    if (!dataset) throw new Error(`datasetStore.moveAsset: unknown dataset "${datasetId}"`);
    const version = versions[dataset.currentVersionId];
    if (!version) throw new Error(`datasetStore.moveAsset: no current version for "${datasetId}"`);
    const existing = await get().listAllAssets(version.treeId);
    const asset = existing.find((a) => a.path === fromPath);
    if (!asset) throw new Error(`datasetStore.moveAsset: "${fromPath}" not found.`);
    // Scoped to moving a single file per drop — moving a whole directory would need rewriting
    // every one of its descendants' paths too, a real, larger extension left for later (drag-to-
    // reorganize's own disclosed scope cut, matching this arc's usual "smallest coherent slice"
    // pattern rather than attempting the harder recursive case speculatively).
    if (asset.kind !== "file") throw new Error("Only files can be moved, not directories, in this pass.");
    const toPath = toParentPath ? `${toParentPath}/${asset.name}` : asset.name;
    if (toPath === fromPath) return;
    if (existing.some((a) => a.path === toPath)) {
      throw new Error(`"${toPath}" already exists.`);
    }
    const nextAssets = existing.map((a) => (a.path === fromPath ? { ...a, path: toPath, parentPath: toParentPath } : a));
    await get().addVersion(datasetId, {
      createdBy: "manual",
      assets: nextAssets,
      primaryAssetPath: version.primaryAssetPath === fromPath ? toPath : version.primaryAssetPath,
      stats: manifestStats(nextAssets),
    });
  },

  async trashDataset(id: string, reason?: Dataset["deletedReason"]) {
    await get().trashDatasets([id], reason);
  },

  async trashDatasets(ids: readonly string[], reason?: Dataset["deletedReason"]) {
    const { datasets, projectId } = get();
    const targets = [...new Set(ids)].map((id) => datasets[id]).filter((dataset): dataset is Dataset => !!dataset && !dataset.deletedAt);
    if (targets.length === 0) return;
    const db = await openStudioDb();
    const deletedAt = Date.now();
    const updated: Dataset[] = targets.map((dataset) => ({ ...dataset, deletedAt, deletedReason: reason }));
    await idbBulkPut(db, "datasets", updated);
    // Also archives the underlying ProjectAsset — the *same*, already-established mechanism
    // legacyDataRegistryFromProject already filters out (`status !== "archived"`), so trashing
    // a dataset here also hides it from DataHub.tsx's main file list for free, with no changes
    // needed on that read path.
    setAssetsStatus(updated.map((dataset) => dataset.id), "archived", projectId ?? undefined);
    set((state) => ({ datasets: { ...state.datasets, ...Object.fromEntries(updated.map((dataset) => [dataset.id, dataset])) } }));
  },

  async restoreDataset(id: string) {
    await get().restoreDatasets([id]);
  },

  async restoreDatasets(ids: readonly string[]) {
    const { datasets, projectId } = get();
    const targets = [...new Set(ids)].map((id) => datasets[id]).filter((dataset): dataset is Dataset => !!dataset && !!dataset.deletedAt);
    if (targets.length === 0) return;
    const db = await openStudioDb();
    // A dataset restored after its source file went missing is kept as the copy it now is: its
    // link is dropped so the next check doesn't put it straight back in Trash.
    if (projectId) for (const dataset of targets) if (dataset.deletedReason === "source-missing") await unlinkDatasetSource(projectId, dataset.id).catch(() => {});
    const updated: Dataset[] = targets.map((dataset) => ({ ...dataset, deletedAt: undefined, deletedReason: undefined }));
    await idbBulkPut(db, "datasets", updated);
    setAssetsStatus(updated.map((dataset) => dataset.id), "ready", projectId ?? undefined);
    set((state) => ({ datasets: { ...state.datasets, ...Object.fromEntries(updated.map((dataset) => [dataset.id, dataset])) } }));
  },

  async removeDataset(id: string) {
    const { freedBytes } = await get().removeDatasets([id]);
    return { freedBytes };
  },

  async removeDatasets(ids: readonly string[], options: { onProgress?: (done: number, total: number) => void; signal?: AbortSignal } = {}) {
    const { datasets, projectId } = get();
    const targets = [...new Set(ids)].filter((id) => datasets[id]);
    if (targets.length === 0) return { freedBytes: 0, removed: 0 };
    const db = await openStudioDb();

    const removedIds: string[] = [];
    const removedVersionIds: string[] = [];
    // The files only these datasets held, per project; freed once at the end (each look at what is still named, and each sweep of the file store, is a pass over everything).
    const goneByProject = new Map<string, Set<string>>();
    let freedBytes = 0;
    try {
      for (const id of targets) {
        if (options.signal?.aborted) break;
        const dataset = datasets[id];
        if (projectId) await unlinkDatasetSource(projectId, id).catch(() => {});

        const allVersions = await getAllByIndex<DatasetVersion>(db, "versions", "by_dataset", allForId(id));
        const versionIds = allVersions.map((v) => v.id);
        await idbBulkDelete(db, "versions", versionIds);
        await idbDel(db, "datasets", id);
        // After the versions: a file list another dataset's version still has stays, and so do its bytes.
        const goneHashes = await dropUnusedTrees(db, allVersions.map((v) => v.treeId));
        removedIds.push(id);
        removedVersionIds.push(...versionIds);

        const blobProjectId = dataset.projectId || projectId;
        if (blobProjectId) {
          const held = goneByProject.get(blobProjectId) ?? new Set<string>();
          for (const hash of goneHashes) held.add(hash);
          goneByProject.set(blobProjectId, held);
        }
        options.onProgress?.(removedIds.length, targets.length);
      }
    } finally {
      // What was removed is announced once, even when something failed part-way, so the screen never lists a dataset whose records are gone.
      if (removedIds.length > 0) {
        // Also removes the underlying ProjectAsset(s) — keeps the old dataRegistry view in sync
        // (a dataset removed here also disappears from components/studio/StudioShell.tsx's reconstruction).
        removeProjectAssets([...removedIds, ...removedVersionIds]);
        const gone = new Set(removedIds);
        const goneVersions = new Set(removedVersionIds);
        set((state) => {
          const nextDatasets = { ...state.datasets };
          const nextVersionIdsByDataset = { ...state.versionIdsByDataset };
          const nextActiveVersionIdByDataset = { ...state.activeVersionIdByDataset };
          for (const id of gone) {
            delete nextDatasets[id];
            delete nextVersionIdsByDataset[id];
            delete nextActiveVersionIdByDataset[id];
          }
          const nextVersions = { ...state.versions };
          for (const versionId of goneVersions) delete nextVersions[versionId];
          return {
            datasets: nextDatasets,
            datasetOrder: state.datasetOrder.filter((id) => !gone.has(id)),
            versions: nextVersions,
            versionIdsByDataset: nextVersionIdsByDataset,
            activeVersionIdByDataset: nextActiveVersionIdByDataset,
            activeDatasetId: state.activeDatasetId && gone.has(state.activeDatasetId) ? null : state.activeDatasetId,
          };
        });
      }
      // The files go with them, unless another dataset's file list still names them.
      for (const [blobProjectId, hashes] of goneByProject) freedBytes += await freeUnusedBlobs(db, blobProjectId, hashes);
    }
    return { freedBytes, removed: removedIds.length };
  },

  async removeVersions(datasetId: string, versionIds: string[]) {
    const { projectId } = get();
    if (!projectId) throw new Error("datasetStore.removeVersions: no project loaded, call load() first");
    const db = await openStudioDb();
    const dataset = await idbGet<Dataset>(db, "datasets", datasetId);
    if (!dataset || dataset.projectId !== projectId) throw new Error(`datasetStore.removeVersions: unknown dataset "${datasetId}"`);

    const ofDataset = await getAllByIndex<DatasetVersion>(db, "versions", "by_dataset", allForId(datasetId));
    const byId = new Map(ofDataset.map((v) => [v.id, v]));
    const removed: string[] = [];
    const skipped: string[] = [];
    for (const id of new Set(versionIds)) {
      if (!byId.has(id) || id === dataset.currentVersionId || id === dataset.pinnedVersionId) skipped.push(id);
      else removed.push(id);
    }
    if (removed.length === 0) return { removed, skipped, freedBytes: 0 };
    const doomed = new Set(removed);

    // Versions that pointed at a removed one as their parent now point at its nearest surviving ancestor, so the history stays a chain.
    const survivingAncestor = (start: string | null): string | null => {
      let id = start;
      while (id && doomed.has(id)) id = byId.get(id)?.parentVersionId ?? null;
      return id;
    };
    const reparented: DatasetVersion[] = [];
    for (const v of ofDataset) {
      if (doomed.has(v.id) || !v.parentVersionId || !doomed.has(v.parentVersionId)) continue;
      reparented.push({ ...v, parentVersionId: survivingAncestor(v.parentVersionId) });
    }
    if (reparented.length > 0) await idbBulkPut(db, "versions", reparented);
    await idbBulkDelete(db, "versions", removed);

    const goneHashes = await dropUnusedTrees(db, removed.map((id) => byId.get(id)!.treeId));

    removeProjectAssets(removed);
    // The lineage graph keeps the same chain the version records do.
    for (const v of reparented) if (v.parentVersionId) recordLineage([v.parentVersionId], v.id, projectId);

    // Bytes go only when no remaining file list points at them.
    const freedBytes = await freeUnusedBlobs(db, projectId, goneHashes);
    mutationCount++;

    set((state) => {
      const nextVersions = { ...state.versions };
      for (const id of removed) delete nextVersions[id];
      for (const v of reparented) nextVersions[v.id] = v;
      const activeId = state.activeVersionIdByDataset[datasetId];
      const nextActive = { ...state.activeVersionIdByDataset };
      if (activeId && doomed.has(activeId)) delete nextActive[datasetId];
      return {
        versions: nextVersions,
        versionIdsByDataset: { ...state.versionIdsByDataset, [datasetId]: (state.versionIdsByDataset[datasetId] ?? []).filter((id) => !doomed.has(id)) },
        activeVersionIdByDataset: nextActive,
      };
    });
    return { removed, skipped, freedBytes };
  },

  setActive(datasetId: string | null) {
    set({ activeDatasetId: datasetId });
  },

  setActiveVersion(datasetId: string, versionId: string) {
    set((state) => ({
      activeVersionIdByDataset: { ...state.activeVersionIdByDataset, [datasetId]: versionId },
    }));
  },

  async loadVersionHistory(datasetId: string) {
    const { projectId } = get();
    if (!projectId) return [];
    const db = await openStudioDb();
    const rows = await getAllByIndex<DatasetVersion>(db, "versions", "by_dataset", allForId(datasetId));
    const sorted = rows.slice().sort((a, b) => b.versionNumber - a.versionNumber);

    set((state) => ({
      versions: { ...state.versions, ...Object.fromEntries(sorted.map((v) => [v.id, v])) },
      versionIdsByDataset: { ...state.versionIdsByDataset, [datasetId]: sorted.map((v) => v.id) },
    }));

    return sorted;
  },

  async listChildren(treeId: string, parentPath: string) {
    const db = await openStudioDb();
    return getAllByIndex<DatasetAsset>(db, "trees", "by_parent", [treeId, parentPath]);
  },

  /** Every asset row for one tree, regardless of depth — one primary-key range query (same
   *  technique removeDataset already uses to sweep a tree's rows), not a per-directory walk.
   *  Exists for the Structure Manager's rules engine, which genuinely needs every path at once to
   *  compute match counts — a different, legitimate access pattern from listChildren's "one
   *  directory at a time" (which stays the right choice for rendering a huge tree's UI lazily;
   *  this method is for a flat summary, not a render). Disclosed cost: for a very large tree
   *  (tens of thousands of files+), this loads everything into memory at once — acceptable for a
   *  first pass, revisit if it's ever actually slow in practice. */
  async listAllAssets(treeId: string) {
    const db = await openStudioDb();
    return idbGetAll<DatasetAsset>(db, "trees", IDBKeyRange.bound([treeId, ""], [treeId, "￿"]));
  },

  async getAsset(treeId: string, path: string) {
    const db = await openStudioDb();
    const row = await idbGet<DatasetAsset>(db, "trees", [treeId, path]);
    return row ?? null;
  },
}));
