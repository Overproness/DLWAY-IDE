// Project persistence and asset registry for DLWAY Studio.
//
// Editor sessions remain intentionally separate: CodeEditor owns live file
// buffers and this module owns the durable, serializable project manifest used
// by every Studio surface. The manifest is stored in browser storage for now
// and is mirrored to .dlway/project.json by CodeEditor for disk-backed folders.

import type { FileItem } from "@/components/studio/explorer/files";
import { deleteBlob, listBlobs } from "@/lib/dataHub/storage";
import {
  canUseIndexedDb,
  get as idbGet,
  put as idbPut,
  bulkPut as idbBulkPut,
  del as idbDel,
  bulkDelete as idbBulkDelete,
  getAll as idbGetAll,
  getAllByIndex as idbGetAllByIndex,
  txDone as idbTxDone,
} from "@/lib/idb/db";
import { openStudioDb } from "@/lib/idb/schema";
import { migrateProjectsFromLocalStorage } from "@/lib/idb/migrateProjectsFromLocalStorage";
import { acquireProjectLock, type ProjectLockHandle, type ProjectLockState } from "@/lib/tabLock";
import { deleteDiskHandle } from "@/lib/idb/diskHandles";
import { unlinkAllDatasetSources } from "@/lib/dataHub/sourceLinks";
import { dismissRun, portableRunIdOf } from "@/lib/portable/dismissed";

export interface SavedSession {
  id?: string;
  projectName: string;
  fileTree: FileItem[];
  fileContents: Record<string, string>;
  openTabs: string[];
  activeFile: string;
  expandedFolders: string[];
  updatedAt?: number;
  sourceKey?: string;
  /** Set when the folder this project was opened from or saved to has been deleted from the
   *  person's computer. The project is closed and listed as such until it is opened (as a
   *  browser-only copy) or deleted. */
  folderMissing?: boolean;
}

export interface RecentProject {
  key: string;
  name: string;
  timestamp: number;
  projectId?: string;
}

export type ProjectAssetType =
  | "sourceFile"
  | "researchSession"
  | "researchDocument"
  | "researchSpec"
  | "researchGeneration"
  | "researchFigure"
  | "dataSource"
  | "dataset"
  | "prepFlow"
  | "semanticModel"
  | "visualReport"
  | "visualPage"
  | "visualTile"
  | "modelGraph"
  | "generatedCode"
  | "trainingRun"
  | "modelArtifact"
  | "evaluationRun"
  | "predictionDataset"
  | "deploymentConfig"
  // Dataset -> DatasetVersion -> DatasetAsset model (lib/dataHub/model/types.ts). A `Dataset`
  // wrapper itself keeps using the existing "dataSource" type tag (its metadata is a pointer —
  // {storeVersion: 2, currentVersionId, ...} — distinguishing it from the pre-migration
  // {dataset: {...full legacy DataSource...}} shape some "dataSource"-typed assets still carry
  // for one release; see migrate.ts). Every immutable DatasetVersion gets its own asset of type
  // "datasetVersion" so lineage can point at a specific version, not just a mutable dataset id.
  | "datasetVersion"
  | "transformRecipe"
  // Preprocessing steps fitted on a training partition (the fitted statistics, kept in browser
  // storage) — see lib/ml/fittedPreprocessing.ts. Produced by pipelines, reused to score new data.
  | "fittedPreprocessing"
  // A quality gate's approve/reject decision over an evaluation, with the per-condition results
  // (lib/ml/qualityGate.ts). Produced by pipelines; a deployment step reads it before packaging.
  | "gateDecision"
  // The reusable settings of a fine-tuning run (epochs, learning rate, trainable layers) — see lib/ml/fineTuneRecipes.ts.
  | "fineTuneRecipe"
  // Files a pipeline generated for use outside DLWAY (a fine-tuning script and its dataset) — see lib/ml/exportBundles.ts.
  | "exportBundle"
  // A dashboard refreshed by a pipeline: which dataset version fed it, which fields were checked, and
  // the layout it was refreshed under — see lib/pipelines/adapters/refreshDashboardAdapter.ts.
  | "reportSnapshot"
  // The outcome of a Validate data step: each rule checked and how many rows broke it — see lib/pipelines/data/validateRules.ts.
  | "validationReport"
  // What drives a model's predictions: SHAP values or permutation importance for a model on a set of rows — see lib/ml/explain/.
  | "explanation"
  // A search over a model's settings: the ranges, the method, and every trial with its score — see lib/ml/tune/.
  | "tuningStudy"
  // The comments and notes people left on cells, visuals and pages, with who is mentioned — see lib/collab/comments.ts.
  | "commentThreads"
  // The people who may certify content, and the other settings of a project's governance — see lib/governance/assets.ts.
  | "projectGovernance";

export type ProjectAssetModule =
  | "explorer"
  | "research"
  | "dataHub"
  | "prepFlow"
  | "visuals"
  | "modelBuilder"
  | "code"
  | "deployment"
  | "git"
  | "fineTune";

export type ProjectAssetStatus =
  | "draft"
  | "ready"
  | "running"
  | "failed"
  | "stale"
  | "archived";

export interface ProjectAsset {
  id: string;
  type: ProjectAssetType;
  name: string;
  createdAt: number;
  updatedAt: number;
  version: number;
  status: ProjectAssetStatus;
  module: ProjectAssetModule;
  /** Assets that this asset was derived from. */
  inputs: string[];
  /** Assets derived from this asset. Maintained together with inputs. */
  outputs: string[];
  metadata: Record<string, unknown>;
}

export type ActiveAssetKind =
  | "datasetId"
  | "prepFlowId"
  | "semanticModelId"
  | "visualReportId"
  | "modelGraphId"
  | "trainingRunId"
  | "modelArtifactId"
  | "evaluationRunId"
  | "deploymentId";

export interface ProjectActivity {
  id: string;
  at: number;
  action: string;
  message: string;
  assetId?: string;
}

export interface StudioProject {
  id: string;
  name: string;
  schemaVersion: number;
  createdAt: number;
  updatedAt: number;
  assets: Record<string, ProjectAsset>;
  active: Partial<Record<ActiveAssetKind, string>>;
  layout: Record<string, unknown>;
  settings: Record<string, unknown>;
  git: Record<string, unknown>;
  activity: ProjectActivity[];
}

export type ProjectAssetDraft = Omit<
  ProjectAsset,
  "id" | "createdAt" | "updatedAt" | "version" | "inputs" | "outputs"
> & {
  id?: string;
  createdAt?: number;
  updatedAt?: number;
  version?: number;
  inputs?: string[];
  outputs?: string[];
};

const PROJECTS_KEY = "studio:projects";
const ACTIVE_PROJECT_KEY = "studio:activeProjectId";
const RECENTS_KEY = "studio:recentProjects";
const SESSION_KEY = "studio:lastSession";
const SCHEMA_VERSION = 1;
const MAX_ACTIVITY = 100;

// Deliberately not `typeof window !== "undefined"`: this module is reachable from the
// preprocessing Web Worker's bundle too (imaging transforms -> mediaStore.ts -> getActiveProject
// here), and Next.js/Turbopack's dev-mode dead-code elimination for "[app-client]"-target modules
// statically folds that exact idiom to a hardcoded `true` (it assumes every app-client module
// always runs on the main thread) — so the guard below it would silently always pass and run
// `window.addEventListener` unconditionally, crashing the worker with a real ReferenceError before
// it ever posts "ready". `"window" in globalThis` isn't the pattern that optimization recognizes,
// so it's evaluated for real at runtime — true on the main thread, false inside a Worker.
const canUseStorage = () => typeof globalThis !== "undefined" && "window" in globalThis;

// ─── In-memory read cache for the saved-projects list ──────────────────────
// Every debounced autosave (CodeEditor's persistSession -> upsertProject)
// used to re-parse the ENTIRE saved-projects list — including every
// project's full fileContents, easily several MB combined — just to filter
// one entry out and prepend the updated one, all on the main thread while
// the user is typing. Caching the parsed list turns repeat reads within a
// tab into an O(1) lookup. saveProjectList keeps the cache in sync with
// this tab's own writes; a `storage` event (which only fires for changes
// made by a *different* tab/window — same-tab writes never trigger it)
// invalidates it so another tab's changes aren't missed.
let projectsListCache: SavedSession[] | null = null;
const durableSessions = new Map<string, SavedSession>();
// Every project's session (its file tree and buffers) is also kept in IndexedDB. The list in
// localStorage holds only the 20 most recent and is subject to the browser's small localStorage quota
// (about 5 MB in Firefox), so a project that falls off it, or whose save was refused, is still found here.
const browserSessions = new Map<string, SavedSession>();
const BROWSER_SESSION_KEY_PREFIX = "session:";
if (canUseStorage()) {
  window.addEventListener("storage", (event) => {
    if (event.key === PROJECTS_KEY || event.key === null) projectsListCache = null;
  });
  // The IndexedDB write is debounced; if the page is hidden or put away inside that window, write it now.
  const flushNow = () => void flushPendingProjectWrites().catch(() => {});
  window.addEventListener("pagehide", flushNow);
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") flushNow();
    });
  }
}

function notifyProjectsChanged() {
  if (canUseStorage()) {
    window.dispatchEvent(new CustomEvent("studio:projectsChanged"));
  }
}

function notifyProjectChanged(project: StudioProject) {
  if (canUseStorage()) {
    window.dispatchEvent(
      new CustomEvent("studio:projectChanged", { detail: { project } }),
    );
    // CodeEditor is the only component that owns a File System Access handle.
    // It listens for this event and mirrors the canonical manifest to disk.
    window.dispatchEvent(
      new CustomEvent("studio:writeProjectManifest", { detail: { project } }),
    );
  }
  notifyProjectsChanged();
}

// ─── Single-tab lock ─────────────────────────────────────────────────────────
// Guards the in-memory projectCache above from the data-loss race where two tabs
// each hold a stale snapshot of the same project and the second tab's write
// clobbers the first tab's edits. See lib/tabLock.ts for the acquisition mechanics
// (Web Locks API + BroadcastChannel voluntary release). Scoped to "whichever
// project is currently active" — switchProjectLock is the only call site and runs
// inside setActiveProjectId, so opening a different project releases the old lock
// and acquires a new one for the new project; closing (id === null) just releases.
let currentLock: ProjectLockHandle | null = null;
let currentLockProjectId: string | null = null;
const lockStateListeners = new Set<(state: ProjectLockState) => void>();

function notifyLockStateChanged() {
  const state = getProjectLockState();
  lockStateListeners.forEach((listener) => listener(state));
  if (canUseStorage()) {
    window.dispatchEvent(new CustomEvent("studio:projectLockChanged", { detail: { state } }));
  }
}

function switchProjectLock(id: string | null) {
  if (id === currentLockProjectId) return;
  currentLock?.release();
  currentLock = null;
  currentLockProjectId = id;
  if (id && canUseStorage()) {
    const lock = acquireProjectLock(id);
    currentLock = lock;
    lock.subscribe(() => notifyLockStateChanged());
  }
  notifyLockStateChanged();
}

/** "leader" when no project is active (nothing to contend for) or the lock API isn't
 *  available — matches the previously-unguarded behavior rather than blocking by default. */
export function getProjectLockState(): ProjectLockState {
  return currentLock?.getState() ?? "leader";
}

export function subscribeProjectLock(listener: (state: ProjectLockState) => void): () => void {
  lockStateListeners.add(listener);
  return () => lockStateListeners.delete(listener);
}

/** Asks whichever tab currently holds the active project's lock to release it, then
 *  claims it for this tab. No-op if this tab is already the leader or no project is active. */
export function requestProjectLockTakeover(): void {
  currentLock?.requestTakeover();
}

function unique(ids: string[]) {
  return Array.from(new Set(ids.filter(Boolean)));
}

function createEmptyProject(id: string, name: string): StudioProject {
  const now = Date.now();
  return {
    id,
    name: name || "Untitled project",
    schemaVersion: SCHEMA_VERSION,
    createdAt: now,
    updatedAt: now,
    assets: {},
    active: {},
    layout: {},
    settings: {},
    git: {},
    activity: [],
  };
}

function normalizeAsset(raw: Partial<ProjectAsset>): ProjectAsset | null {
  if (!raw.id || !raw.type || !raw.name) return null;
  const now = Date.now();
  return {
    id: raw.id,
    type: raw.type,
    name: raw.name,
    createdAt: raw.createdAt || now,
    updatedAt: raw.updatedAt || now,
    version: raw.version || 1,
    status: raw.status || "draft",
    module: raw.module || "explorer",
    inputs: unique(raw.inputs || []),
    outputs: unique(raw.outputs || []),
    metadata:
      raw.metadata && typeof raw.metadata === "object" ? raw.metadata : {},
  };
}

function normalizeProject(
  raw: Partial<StudioProject>,
  fallbackId: string,
  fallbackName: string,
): StudioProject {
  const base = createEmptyProject(raw.id || fallbackId, raw.name || fallbackName);
  const assets: Record<string, ProjectAsset> = {};
  Object.values(raw.assets || {}).forEach((asset) => {
    const normalized = normalizeAsset(asset);
    if (normalized) assets[normalized.id] = normalized;
  });

  // Older manifests may only have `inputs`. Rebuild the reverse edges to make
  // stale propagation and the lineage viewer deterministic.
  Object.values(assets).forEach((asset) => {
    asset.outputs = asset.outputs.filter((outputId) => !!assets[outputId]);
    asset.inputs = asset.inputs.filter((inputId) => !!assets[inputId]);
  });
  Object.values(assets).forEach((asset) => {
    asset.inputs.forEach((inputId) => {
      const input = assets[inputId];
      if (input) input.outputs = unique([...input.outputs, asset.id]);
    });
  });

  return {
    ...base,
    ...raw,
    id: raw.id || fallbackId,
    name: raw.name || fallbackName || base.name,
    schemaVersion: SCHEMA_VERSION,
    assets,
    active: raw.active || {},
    layout: raw.layout || {},
    settings: raw.settings || {},
    git: raw.git || {},
    activity: Array.isArray(raw.activity)
      ? raw.activity.slice(0, MAX_ACTIVITY)
      : [],
  };
}

// ─── Synchronous in-memory cache over async IndexedDB ───────────────────────
// Every exported function in this module used to be synchronous (reading and
// writing localStorage directly). ~60 call sites across the app depend on
// that — converting them all to async for IndexedDB's sake would be a
// multi-week refactor with no user-visible payoff. Instead the manifest lives
// in this in-memory Map, mutated and read synchronously exactly as before;
// IndexedDB is a debounced, best-effort persistence layer underneath it that
// the synchronous API never waits on. initProjectStore() hydrates the cache
// once at boot; callers before that resolves see an empty cache (the same
// "nothing yet" behavior SSR/no-storage callers already got).
const projectCache = new Map<string, StudioProject>();
let storeReady = false;
let initPromise: Promise<void> | null = null;

const WRITE_DEBOUNCE_MS = 250;
let pendingWrites = new Map<string, StudioProject>();
let flushTimer: ReturnType<typeof setTimeout> | null = null;
// Every IDB write (including deletes) is chained through this promise so
// writes for the same project can never land out of order, and a delete
// issued right after a debounced write is still guaranteed to run after it.
let writeChain: Promise<void> = Promise.resolve();

async function flushProjectWrites(batch: Map<string, StudioProject>): Promise<void> {
  if (!canUseIndexedDb() || batch.size === 0) return;
  const db = await openStudioDb();
  for (const project of batch.values()) {
    await idbPut(db, "projects", project);
    // Reconcile the `assets` mirror against ground truth (the project's own
    // .assets map) rather than tracking per-write deltas — correct regardless
    // of how many writes for this project got coalesced into one flush.
    const existingRows = await idbGetAllByIndex<{ id: string }>(db, "assets", "by_project", project.id);
    const nextIds = new Set(Object.keys(project.assets));
    const staleIds = existingRows.map((r) => r.id).filter((id) => !nextIds.has(id));
    if (staleIds.length) await idbBulkDelete(db, "assets", staleIds);
    const assetRows = Object.values(project.assets).map((asset) => ({ ...asset, projectId: project.id }));
    if (assetRows.length) await idbBulkPut(db, "assets", assetRows);
  }
}

function triggerFlush() {
  flushTimer = null;
  // Restoring the editor can create a temporary empty cache entry before boot
  // hydration completes. Keep writes queued until hydration can discard that
  // placeholder; a slow IDB read must never let it overwrite the saved assets.
  if (!storeReady) {
    void initProjectStore().then(() => {
      if (pendingWrites.size) triggerFlush();
    });
    return;
  }
  const batch = pendingWrites;
  pendingWrites = new Map();
  writeChain = writeChain
    .then(() => flushProjectWrites(batch))
    .catch((err) => console.warn("IndexedDB project write failed:", err));
}

function scheduleIdbWrite(project: StudioProject) {
  if (!canUseIndexedDb()) return;
  pendingWrites.set(project.id, project);
  if (flushTimer != null) return;
  flushTimer = setTimeout(triggerFlush, WRITE_DEBOUNCE_MS);
}

/**
 * Forces any pending debounced IndexedDB write to run immediately instead of waiting out the
 * remaining debounce delay, and resolves once it has landed. Useful on `beforeunload` (so the
 * last ~250ms of edits aren't lost to a tab close) and in tests that want a deterministic point
 * to assert against IndexedDB without a real sleep.
 */
export async function flushPendingProjectWrites(): Promise<void> {
  if (!storeReady) await initProjectStore();
  if (flushTimer != null) {
    clearTimeout(flushTimer);
    triggerFlush();
  }
  await writeChain;
}

async function deleteProjectFromIdb(id: string): Promise<void> {
  if (!canUseIndexedDb()) return;
  const db = await openStudioDb();
  const assetRows = await idbGetAllByIndex<{ id: string }>(db, "assets", "by_project", id);
  if (assetRows.length) await idbBulkDelete(db, "assets", assetRows.map((r) => r.id));
  await idbDel(db, "projects", id);
  await idbDel(db, "kv", `${BROWSER_SESSION_KEY_PREFIX}${id}`);
}

/**
 * Hydrates the in-memory project cache from IndexedDB (migrating from the old
 * localStorage manifest scheme on first run). Idempotent — safe to call more
 * than once; every call after the first returns the same in-flight/resolved
 * promise. `components/studio/StudioShell.tsx` calls this once at boot and folds readiness
 * into its existing `mounted` state. Any consumer that read the cache before
 * this resolves gets a follow-up `studio:projectsChanged` notification once
 * hydration completes, so an early empty read self-corrects the same way a
 * cross-tab `storage` event already does.
 */
export function initProjectStore(): Promise<void> {
  if (initPromise) return initPromise;
  initPromise = (async () => {
    if (!canUseStorage() || !canUseIndexedDb()) {
      storeReady = true;
      return;
    }
    try {
      await migrateProjectsFromLocalStorage();
      const db = await openStudioDb();
      const rows = await idbGetAll<Partial<StudioProject>>(db, "projects");
      const savedSessions = await idbGetAll<{ key: string; value: SavedSession }>(db, "kv");
      for (const row of savedSessions) {
        if (row.key.startsWith("research:editor:") && row.value?.id) durableSessions.set(row.value.id, row.value);
        else if (row.key.startsWith(BROWSER_SESSION_KEY_PREFIX) && row.value?.id && row.value.fileContents) browserSessions.set(row.value.id, row.value);
      }
      // Projects saved before sessions were also kept in IndexedDB exist only in the localStorage list. Give each its
      // IndexedDB copy now, so none of them depends on staying among that list's 20 or within localStorage's quota.
      for (const session of loadSavedProjects()) {
        if (session.id && session.fileContents && !durableSessions.has(session.id) && !browserSessions.has(session.id)) persistBrowserSession(session);
      }
      for (const raw of rows) {
        if (!raw.id) continue;
        const normalized = normalizeProject(raw, raw.id, raw.name || "Untitled project");
        projectCache.set(normalized.id, normalized);
        // ensureProject() on a not-yet-hydrated cache (Studio's editor restores its session at
        // mount) queues a blank manifest for this id; flushing it would overwrite the stored row.
        pendingWrites.delete(normalized.id);
      }
    } catch (err) {
      console.warn("Failed to hydrate project store from IndexedDB:", err);
    } finally {
      storeReady = true;
      notifyProjectsChanged();
    }
  })();
  return initPromise;
}

export function isProjectStoreReady(): boolean {
  return storeReady;
}

/** Reads one project again from IndexedDB, after something else replaced its rows (lib/projectFolder). */
export async function reloadProjectFromDb(id: string): Promise<void> {
  await initProjectStore();
  const raw = await idbGet<Partial<StudioProject>>(await openStudioDb(), "projects", id);
  if (!raw?.id) return;
  pendingWrites.delete(id);
  projectCache.set(id, normalizeProject(raw, id, raw.name || "Untitled project"));
  notifyProjectsChanged();
}

function readManifest(projectId: string): StudioProject | null {
  if (!projectId) return null;
  return projectCache.get(projectId) ?? null;
}

function writeManifest(project: StudioProject, notify = true): StudioProject {
  const next = normalizeProject(
    { ...project, updatedAt: Math.max(Date.now(), project.updatedAt + 1) },
    project.id,
    project.name,
  );
  projectCache.set(next.id, next);
  scheduleIdbWrite(next);
  if (notify) notifyProjectChanged(next);
  return next;
}

function sessionName(projectId: string): string {
  return (
    loadSavedProjects().find((project) => project.id === projectId)
      ?.projectName || "Untitled project"
  );
}

function appendActivity(
  project: StudioProject,
  action: string,
  message: string,
  assetId?: string,
) {
  project.activity = [
    {
      id: `activity_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      at: Date.now(),
      action,
      message,
      assetId,
    },
    ...project.activity,
  ].slice(0, MAX_ACTIVITY);
}

/** A line in the project's activity for something that left the project, such as an export. */
export function noteActivity(projectId: string | null | undefined, action: string, message: string, assetId?: string) {
  mutateProject(projectId, (project) => appendActivity(project, action, message.slice(0, 200), assetId));
}

function mutateProject(
  projectId: string | null | undefined,
  mutate: (project: StudioProject) => void,
) {
  const id = projectId || getActiveProjectId();
  if (!id) return null;
  // Read-only lookup on purpose: a stale/deleted active project id must not
  // resurrect a phantom manifest just because something tried to write to it.
  const project = readManifest(id);
  if (!project) return null;
  mutate(project);
  return writeManifest(project);
}

export function createProjectId(name: string): string {
  const slug =
    name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "project";
  const suffix =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID().slice(0, 8)
      : String(Date.now()).slice(-8);
  return `${slug}-${suffix}`;
}

export function createAssetId(type: ProjectAssetType): string {
  const prefix = type.replace(/[A-Z]/g, (match) => `-${match.toLowerCase()}`);
  const suffix =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID().slice(0, 8)
      : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  return `${prefix}-${suffix}`;
}

export function getActiveProjectId(): string | null {
  if (!canUseStorage()) return null;
  try {
    return localStorage.getItem(ACTIVE_PROJECT_KEY);
  } catch {
    return null;
  }
}

export function setActiveProjectId(id: string | null) {
  if (!canUseStorage()) return;
  try {
    if (id) {
      localStorage.setItem(ACTIVE_PROJECT_KEY, id);
      ensureProject(id, sessionName(id));
    } else {
      localStorage.removeItem(ACTIVE_PROJECT_KEY);
    }
  } catch {
    /* ignore */
  }
  switchProjectLock(id);
  // Leaving a project: what it last changed is written now, not 250 ms from now.
  if (storeReady && flushTimer != null) {
    clearTimeout(flushTimer);
    triggerFlush();
  }
  notifyProjectsChanged();
}

/** Ensures a project manifest exists without replacing its existing assets. */
export function ensureProject(projectId: string, name: string): StudioProject {
  const current = readManifest(projectId);
  if (current) {
    if (name && current.name !== name) {
      return writeManifest({ ...current, name }, false);
    }
    return current;
  }
  return writeManifest(createEmptyProject(projectId, name), false);
}

/** Loads (and migrates/creates) a manifest for a saved project. */
export function loadProject(projectId: string): StudioProject | null {
  if (!projectId) return null;
  return readManifest(projectId) || ensureProject(projectId, sessionName(projectId));
}

/**
 * Reads the currently active project *without* creating one. Intentionally
 * does not fall back to `loadProject`'s get-or-create behavior: the Studio
 * shell's project-gating (see UNGATED_VIEWS in components/studio/StudioShell.tsx) relies on
 * this returning null when the active project id points at a manifest that
 * no longer exists (deleted project, corrupted/cleared storage, or a
 * disk-backed project whose folder was never actually opened this session) —
 * otherwise every gated view would silently unlock against a fabricated,
 * empty, unsaved project.
 */
export function getActiveProject(): StudioProject | null {
  const id = getActiveProjectId();
  return id ? readManifest(id) : null;
}

/** A project's manifest as it is, without creating one for an id that has none (unlike loadProject).
 *  For a writer that must not bring back a project that was deleted while it was waiting to save. */
export function peekProject(projectId: string): StudioProject | null {
  return readManifest(projectId);
}

export function saveProject(project: StudioProject): StudioProject {
  return writeManifest(project);
}

/** Research publication acknowledges one transaction spanning the manifest, assets and files. */
export async function commitProjectBatch(projectId: string, expectedUpdatedAt: number, drafts: ProjectAssetDraft[], session?: SavedSession, generation?: unknown, active?: StudioProject['active'], restore?: { replacements: ProjectAsset[]; removeIds: string[] }): Promise<StudioProject> {
  await flushPendingProjectWrites();
  const current = readManifest(projectId);
  if (!current || current.updatedAt !== expectedUpdatedAt || (canUseStorage() && (getActiveProjectId() !== projectId || getProjectLockState() !== "leader"))) throw new Error("FILE_CONFLICT: project changed or write ownership was lost.");
  const next = structuredClone(current); next.updatedAt = Math.max(Date.now(), current.updatedAt + 1);
  if (active) next.active = { ...next.active, ...active };
  for (const draft of drafts) {
    const assetId = draft.id ?? createAssetId(draft.type), old = next.assets[assetId];
    next.assets[assetId] = { ...old, ...draft, id: assetId, createdAt: old?.createdAt ?? Date.now(), updatedAt: Date.now(), version: (old?.version ?? 0) + 1, inputs: draft.inputs ?? old?.inputs ?? [], outputs: draft.outputs ?? old?.outputs ?? [], metadata: { ...old?.metadata, ...draft.metadata } };
  }
  if (restore) {
    for (const asset of restore.replacements) next.assets[asset.id] = { ...structuredClone(asset), updatedAt: Date.now(), version: (next.assets[asset.id]?.version ?? 0) + 1 };
    for (const id of restore.removeIds) {
      delete next.assets[id];
      for (const [kind, activeId] of Object.entries(next.active)) if (activeId === id) delete next.active[kind as ActiveAssetKind];
      for (const asset of Object.values(next.assets)) { asset.inputs = asset.inputs.filter(input => input !== id); asset.outputs = asset.outputs.filter(output => output !== id); }
    }
  }
  for (const asset of Object.values(next.assets)) for (const input of asset.inputs) if (next.assets[input]) next.assets[input].outputs = unique([...next.assets[input].outputs, asset.id]);
  const task = writeChain.then(async () => {
    const db = await openStudioDb(); const tx = db.transaction(["projects", "assets", "kv", "researchGenerations"], "readwrite"), done = idbTxDone(tx);
    const request = tx.objectStore("projects").get(projectId);
    request.onsuccess = () => {
      if (request.result && request.result.updatedAt !== expectedUpdatedAt) { tx.abort(); return; }
      tx.objectStore("projects").put(next);
      for (const asset of Object.values(next.assets)) tx.objectStore("assets").put({ ...asset, projectId });
      for (const id of restore?.removeIds ?? []) tx.objectStore("assets").delete(id);
      if (session) tx.objectStore("kv").put({ key: `research:editor:${projectId}`, projectId, value: session });
      if (generation) tx.objectStore("researchGenerations").put(generation);
    };
    await done;
  });
  writeChain = task.catch(() => {}); await task;
  projectCache.set(projectId, next);
  if (session) { durableSessions.set(projectId, session); saveProjectList([session, ...loadSavedProjects().filter(s => s.id !== projectId)]); }
  notifyProjectChanged(next); return next;
}

export function subscribeProject(
  listener: (project: StudioProject | null) => void,
) {
  if (!canUseStorage()) return () => undefined;
  const handler = (event: Event) => {
    const changed = (
      event as CustomEvent<{ project?: StudioProject }>
    ).detail?.project;
    const activeId = getActiveProjectId();
    if (changed && changed.id === activeId) {
      listener(changed);
      return;
    }
    listener(getActiveProject());
  };
  window.addEventListener("studio:projectChanged", handler);
  window.addEventListener("studio:projectsChanged", handler);
  return () => {
    window.removeEventListener("studio:projectChanged", handler);
    window.removeEventListener("studio:projectsChanged", handler);
  };
}

export function getAsset(
  assetId: string,
  projectId?: string,
): ProjectAsset | null {
  return (
    (projectId ? readManifest(projectId) : getActiveProject())?.assets[assetId] ||
    null
  );
}

export function getAssetsByType(
  type: ProjectAssetType,
  projectId?: string,
): ProjectAsset[] {
  const project = projectId ? readManifest(projectId) : getActiveProject();
  return Object.values(project?.assets || {})
    .filter((asset) => asset.type === type)
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

export function getProjectAssets(projectId?: string): ProjectAsset[] {
  const project = projectId ? readManifest(projectId) : getActiveProject();
  return Object.values(project?.assets || {}).sort(
    (a, b) => b.updatedAt - a.updatedAt,
  );
}

export function upsertAsset(
  draft: ProjectAssetDraft | ProjectAsset,
  projectId?: string,
): ProjectAsset | null {
  let result: ProjectAsset | null = null;
  mutateProject(projectId, (project) => {
    const existing = draft.id ? project.assets[draft.id] : undefined;
    const now = Date.now();
    const asset: ProjectAsset = {
      id: draft.id || createAssetId(draft.type),
      type: draft.type,
      name: draft.name,
      createdAt: existing?.createdAt || draft.createdAt || now,
      updatedAt: now,
      version: existing ? existing.version + 1 : draft.version || 1,
      status: draft.status || existing?.status || "draft",
      module: draft.module || existing?.module || "explorer",
      inputs: unique(draft.inputs || existing?.inputs || []),
      outputs: unique(draft.outputs || existing?.outputs || []),
      metadata: { ...(existing?.metadata || {}), ...(draft.metadata || {}) },
    };
    project.assets[asset.id] = asset;
    // Keep bidirectional lineage valid when a caller provides inputs directly.
    asset.inputs.forEach((inputId) => {
      if (project.assets[inputId]) {
        project.assets[inputId].outputs = unique([
          ...project.assets[inputId].outputs,
          asset.id,
        ]);
      }
    });
    appendActivity(
      project,
      existing ? "asset.updated" : "asset.created",
      `${existing ? "Updated" : "Added"} ${asset.type} “${asset.name}”`,
      asset.id,
    );
    result = asset;
  });
  return result;
}

/** Takes one asset out of a project's graph (its links, its place as the active one). The caller writes the project and notes it in the activity. */
function dropAsset(project: StudioProject, assetId: string): ProjectAsset | null {
  const asset = project.assets[assetId];
  if (!asset) return null;
  // A run that came from the project folder would be imported again by the next look at the folder; remember that it was removed.
  const fromFolder = asset.type === "trainingRun" ? portableRunIdOf(asset.metadata) : null;
  if (fromFolder) dismissRun(project.id, fromFolder);
  Object.values(project.assets).forEach((candidate) => {
    candidate.inputs = candidate.inputs.filter((id) => id !== assetId);
    candidate.outputs = candidate.outputs.filter((id) => id !== assetId);
  });
  Object.entries(project.active).forEach(([kind, id]) => {
    if (id === assetId) delete project.active[kind as ActiveAssetKind];
  });
  delete project.assets[assetId];
  return asset;
}

export function removeAsset(assetId: string, projectId?: string): boolean {
  let removed = false;
  mutateProject(projectId, (project) => {
    const asset = dropAsset(project, assetId);
    if (!asset) return;
    appendActivity(
      project,
      "asset.removed",
      `Removed ${asset.type} “${asset.name}”`,
      assetId,
    );
    removed = true;
  });
  return removed;
}

/**
 * Removes many assets with ONE write of the project and one notice to the screens that listen, where calling `removeAsset` for each writes and announces each time (a
 * screen showing hundreds of datasets redrew once per dataset). The activity log gets one line for the lot. Returns how many were there to remove.
 */
export function removeAssets(assetIds: readonly string[], projectId?: string): number {
  let count = 0;
  mutateProject(projectId, (project) => {
    for (const id of new Set(assetIds)) if (dropAsset(project, id)) count++;
    if (count > 0) appendActivity(project, "asset.removed", `Removed ${count} asset${count === 1 ? "" : "s"}`);
  });
  return count;
}

/** Sets the status of many assets with one write (what `archiveAsset` and `upsertAsset({ ...asset, status })` do one at a time). Returns how many changed. */
export function setAssetsStatus(assetIds: readonly string[], status: ProjectAsset["status"], projectId?: string): number {
  let count = 0;
  mutateProject(projectId, (project) => {
    const now = Date.now();
    for (const id of new Set(assetIds)) {
      const asset = project.assets[id];
      if (!asset || asset.status === status) continue;
      project.assets[id] = { ...asset, status, updatedAt: now, version: asset.version + 1 };
      count++;
    }
    if (count > 0) appendActivity(project, "asset.updated", `Marked ${count} asset${count === 1 ? "" : "s"} ${status}`);
  });
  return count;
}

export function archiveAsset(
  assetId: string,
  projectId?: string,
): ProjectAsset | null {
  const asset = getAsset(assetId, projectId);
  if (!asset) return null;
  return upsertAsset({ ...asset, status: "archived" }, projectId);
}

export function setActiveAsset(
  kind: ActiveAssetKind,
  assetId: string | null,
  projectId?: string,
) {
  mutateProject(projectId, (project) => {
    if (assetId && project.assets[assetId]) project.active[kind] = assetId;
    else delete project.active[kind];
  });
}

export function recordLineage(
  inputIds: string[],
  outputId: string,
  projectId?: string,
) {
  mutateProject(projectId, (project) => {
    const output = project.assets[outputId];
    if (!output) return;
    const validInputs = unique(
      inputIds.filter((id) => !!project.assets[id] && id !== outputId),
    );
    output.inputs = unique([...output.inputs, ...validInputs]);
    validInputs.forEach((inputId) => {
      project.assets[inputId].outputs = unique([
        ...project.assets[inputId].outputs,
        outputId,
      ]);
    });
    appendActivity(
      project,
      "lineage.recorded",
      `Linked ${validInputs.length} input${validInputs.length === 1 ? "" : "s"} to “${output.name}”`,
      outputId,
    );
  });
}

/** Marks every downstream, non-archived asset stale and returns their IDs. */
export function markDependentsStale(
  assetId: string,
  projectId?: string,
): string[] {
  const stale: string[] = [];
  mutateProject(projectId, (project) => {
    const visited = new Set<string>();
    const visit = (id: string) => {
      const asset = project.assets[id];
      if (!asset) return;
      asset.outputs.forEach((outputId) => {
        if (visited.has(outputId)) return;
        visited.add(outputId);
        const dependent = project.assets[outputId];
        if (dependent && dependent.status !== "archived") {
          dependent.status = "stale";
          dependent.updatedAt = Date.now();
          stale.push(outputId);
        }
        visit(outputId);
      });
    };
    visit(assetId);
    if (stale.length) {
      appendActivity(
        project,
        "asset.stale",
        `Marked ${stale.length} dependent asset${stale.length === 1 ? "" : "s"} stale`,
        assetId,
      );
    }
  });
  return stale;
}

export function exportProjectManifest(projectId?: string): string | null {
  const project = projectId ? readManifest(projectId) : getActiveProject();
  return project ? JSON.stringify(project, null, 2) : null;
}

export function importProjectManifest(
  manifest: string | StudioProject,
): StudioProject | null {
  try {
    const parsed =
      typeof manifest === "string"
        ? (JSON.parse(manifest) as Partial<StudioProject>)
        : manifest;
    if (!parsed?.id) return null;
    const existing = readManifest(parsed.id);
    const project = normalizeProject(
      {
        ...existing,
        ...parsed,
        assets: { ...(existing?.assets || {}), ...(parsed.assets || {}) },
      },
      parsed.id,
      parsed.name || existing?.name || "Imported project",
    );
    appendActivity(project, "project.imported", "Imported project manifest");
    return writeManifest(project);
  } catch {
    return null;
  }
}

export function loadSavedProjects(): SavedSession[] {
  if (!canUseStorage()) return [];
  if (projectsListCache) return mergeSavedSessions(projectsListCache);
  try {
    const projects = JSON.parse(
      localStorage.getItem(PROJECTS_KEY) || "[]",
    ) as SavedSession[];
    projectsListCache = Array.isArray(projects)
      ? projects
          .filter((project) => project.id && project.fileContents)
          .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
      : [];
    return mergeSavedSessions(projectsListCache);
  } catch {
    return mergeSavedSessions([]);
  }
}

function mergeSavedSessions(local: SavedSession[]): SavedSession[] {
  const merged = new Map<string | undefined, SavedSession>();
  // The newest copy of a project wins; on a tie the later one here does. The IndexedDB copy comes first so
  // the localStorage list (the working copy) beats it on a tie, and research's own durable copy beats both.
  for (const session of [...browserSessions.values(), ...local, ...durableSessions.values()]) {
    const previous = merged.get(session.id);
    if (!previous || (session.updatedAt ?? 0) >= (previous.updatedAt ?? 0)) merged.set(session.id, session);
  }
  return [...merged.values()].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
}

export function saveProjectList(projects: SavedSession[]) {
  if (!canUseStorage()) return;
  const trimmed = projects.slice(0, 20);
  projectsListCache = trimmed;
  try {
    // Research buffers are durable in IndexedDB. Keep only the project index here.
    const index = trimmed.map(session => session.id && durableSessions.has(session.id)
      ? { ...session, fileContents: {}, fileTree: [], openTabs: [] }
      : session);
    localStorage.setItem(PROJECTS_KEY, JSON.stringify(index));
    // Keep the cache in sync with what we just wrote instead of waiting for
    // the next loadSavedProjects() to re-parse it back out of storage.
    projectsListCache = trimmed;
  } catch {
    /* quota */
  }
}

/** Records that a project's folder is gone from disk (or, with `false`, that it is not any more). */
export function setProjectFolderMissing(id: string, missing: boolean) {
  const projects = loadSavedProjects();
  const current = projects.find((project) => project.id === id);
  if (!current || !!current.folderMissing === missing) return;
  saveProjectList(projects.map((project) => (project.id === id ? { ...project, folderMissing: missing || undefined } : project)));
  if (!durableSessions.has(id)) persistBrowserSession({ ...current, folderMissing: missing || undefined });
  notifyProjectsChanged();
}

/** Keeps a copy of a project's session in IndexedDB, in order with every other write. */
function persistBrowserSession(session: SavedSession) {
  const id = session.id;
  if (!id) return;
  browserSessions.set(id, session);
  if (!canUseIndexedDb()) return;
  writeChain = writeChain
    .then(async () => {
      await idbPut(await openStudioDb(), "kv", { key: `${BROWSER_SESSION_KEY_PREFIX}${id}`, projectId: id, value: session });
    })
    .catch((error) => console.warn("Project session save failed:", error));
}

export function upsertProject(session: SavedSession) {
  const id = session.id || createProjectId(session.projectName);
  const projects = loadSavedProjects();
  const saved = { ...session, id, updatedAt: session.updatedAt || Date.now() };
  if (durableSessions.has(id)) {
    durableSessions.set(id, saved);
    writeChain = writeChain.then(async () => { await idbPut(await openStudioDb(), "kv", { key: `research:editor:${id}`, projectId: id, value: saved }); }).catch(error => console.warn("Research editor save failed:", error));
  } else {
    persistBrowserSession(saved);
  }
  saveProjectList([saved, ...projects.filter((project) => project.id !== id)]);
  ensureProject(id, saved.projectName);
  notifyProjectsChanged();
}

// The metadata fields any asset can carry an OPFS blob key under — shared by deleteProject and
// sweepOrphanedBlobs so the two "what blobs does this project actually reference" scans can't
// silently drift apart and re-open the same leak from a different angle.
const DATASET_BLOB_METADATA_FIELDS = ["blobKey", "rowIndexKey", "inlineSpillKey"] as const;

function collectBlobKeys(project: StudioProject): Set<string> {
  const keys = new Set<string>();
  for (const asset of Object.values(project.assets)) {
    for (const field of DATASET_BLOB_METADATA_FIELDS) {
      const value = asset.metadata[field];
      if (typeof value === "string") keys.add(value);
    }
  }
  return keys;
}

/** Remove a saved project, its manifest, recents/active references, and every OPFS blob any of
 *  its assets ever wrote (`dataset-<id>`, materialize's `inline-spill-<id>`, query-backed row
 *  indexes, …). Without this, deleting a project only dropped its metadata — the underlying blobs
 *  DataHub/materialize.ts wrote via storeBlob() were never referenced again but stayed in OPFS
 *  forever, since nothing else in the app enumerates a project's assets to clean them up (compare
 *  DataHub.tsx's own removeFile, which does the equivalent for a single dataset). */
export async function deleteProject(id: string) {
  durableSessions.delete(id);
  browserSessions.delete(id);
  const { deleteResearchProject } = await import("@/lib/research/repository");
  await deleteResearchProject(id);
  const project = readManifest(id);
  if (project) {
    await Promise.allSettled([...collectBlobKeys(project)].map((key) => deleteBlob(key)));
  }
  await deleteDiskHandle(id).catch(() => {});
  // Progress saved in this browser by training runs (lib/ml/browserCheckpoints.ts).
  await import("@/lib/ml/browserCheckpoints").then((m) => m.deleteProjectCheckpoints(id)).catch(() => {});
  await unlinkAllDatasetSources(id).catch(() => {});
  // The project's rows in the dataset, file, recipe, job and pipeline stores: small, and never reclaimed otherwise.
  await import("@/lib/storage/projectRecords")
    .then((records) => records.deleteProjectRecords(id))
    .catch((err) => console.warn(`Could not remove the records of project ${id}:`, err));
  saveProjectList(loadSavedProjects().filter((p) => p.id !== id));
  projectCache.delete(id);
  pendingWrites.delete(id);
  writeChain = writeChain
    .then(() => deleteProjectFromIdb(id))
    .catch((err) => console.warn(`IndexedDB delete failed for project ${id}:`, err));
  await writeChain;
  if (canUseStorage()) {
    try {
      const recents: RecentProject[] = JSON.parse(
        localStorage.getItem(RECENTS_KEY) || "[]",
      );
      localStorage.setItem(
        RECENTS_KEY,
        JSON.stringify(recents.filter((recent) => recent.projectId !== id)),
      );
      const raw = localStorage.getItem(SESSION_KEY);
      if (raw && (JSON.parse(raw) as SavedSession).id === id) {
        localStorage.removeItem(SESSION_KEY);
      }
    } catch {
      /* ignore */
    }
  }
  if (getActiveProjectId() === id) setActiveProjectId(null);
  notifyProjectsChanged();
}

export interface OrphanedBlobsResult {
  deletedKeys: string[];
  freedBytes: number;
  failedKeys: string[];
}

/** Deletes every OPFS blob that isn't referenced by ANY saved project's assets — the actual
 *  guarantee behind "no leakages," independent of which bug produced the orphan. removeFile()
 *  (DataHub.tsx) and deleteProject() above both clean up prospectively at the moment of deletion,
 *  by construction they can only clean up blob keys the app itself still correctly remembers at
 *  that moment. A key that was ever silently dropped from a reconstructed asset's metadata (the
 *  exact class of bug this project has hit more than once — see DataSource.inlineSpillKey's
 *  history in components/studio/StudioShell.tsx's dataSourceFromAsset) leaks *permanently*, and no future,
 *  correctly-written deletion path can retroactively find a reference that was already lost. This
 *  sweep works from the other direction: read every blob that actually exists, read every blob
 *  key every saved project's assets actually reference (across ALL projects, not just the active
 *  one — OPFS is one shared "dlway-datasets" namespace, not scoped per project), and remove
 *  anything in the first set that isn't in the second. Deliberately does NOT attempt to also
 *  reconcile per-row `media_ref` blobs (manifest/image-audio-video datasets) — that would require
 *  reading every inline dataset's full row data just to sweep, which defeats the point; those are
 *  cleaned up correctly at delete time already (DataHub.tsx's removeFile) and aren't the leak class
 *  this exists for. */
export async function sweepOrphanedBlobs(): Promise<OrphanedBlobsResult> {
  // Ensures projectCache is fully hydrated before scanning it below — calling this before
  // initProjectStore() has resolved could otherwise see a partial (empty) cache and
  // misidentify a legitimately-referenced blob as orphaned. Idempotent/cheap after the first
  // real call, since initProjectStore() caches and returns its own in-flight/resolved promise.
  await initProjectStore();

  const [blobs, referenced] = await Promise.all([
    listBlobs(),
    (async () => {
      const keys = new Set<string>();
      // Iterates the hydrated in-memory cache directly rather than loadSavedProjects()'s
      // PROJECTS_KEY index — a project only ever gets a PROJECTS_KEY entry via upsertProject()
      // (CodeEditor's session save), but setActiveProjectId()/ensureProject() alone (e.g.
      // CodeEditor's openFolder for a disk-backed folder) creates a real manifest without ever
      // touching PROJECTS_KEY. Trusting that index here would have made this "safe" cleanup
      // delete blobs a currently-open, legitimately-referenced project was still using — caught
      // by a test that opens a project exactly that way and asserts its blob survives the sweep.
      // projectCache holds every project that's ever had writeManifest() called on it (the same
      // universal-write guarantee the old direct localStorage scan relied on), across ALL
      // projects, not just the active one — OPFS is one shared "dlway-datasets" namespace, not
      // scoped per project.
      for (const project of projectCache.values()) {
        for (const key of collectBlobKeys(project)) keys.add(key);
      }
      return keys;
    })(),
  ]);

  const orphans = blobs.filter((b) => !referenced.has(b.key));
  const results = await Promise.allSettled(orphans.map((b) => deleteBlob(b.key)));

  const deletedKeys: string[] = [];
  const failedKeys: string[] = [];
  let freedBytes = 0;
  results.forEach((result, i) => {
    if (result.status === "fulfilled") {
      deletedKeys.push(orphans[i].key);
      freedBytes += orphans[i].size;
    } else {
      failedKeys.push(orphans[i].key);
    }
  });

  return { deletedKeys, freedBytes, failedKeys };
}

export function renameProject(id: string, name: string): SavedSession | null {
  const projects = loadSavedProjects();
  const target = projects.find((project) => project.id === id);
  if (!target) return null;
  const updated: SavedSession = {
    ...target,
    projectName: name,
    updatedAt: Date.now(),
  };
  saveProjectList([updated, ...projects.filter((project) => project.id !== id)]);
  if (!durableSessions.has(id)) persistBrowserSession(updated);
  const project = readManifest(id);
  if (project) writeManifest({ ...project, name });
  notifyProjectsChanged();
  return updated;
}

export function saveRecentProject(
  key: string,
  name: string,
  projectId?: string,
) {
  if (!canUseStorage()) return;
  try {
    const previous: RecentProject[] = JSON.parse(
      localStorage.getItem(RECENTS_KEY) || "[]",
    );
    const filtered = previous.filter((recent) =>
      projectId ? recent.projectId !== projectId : recent.key !== key,
    );
    localStorage.setItem(
      RECENTS_KEY,
      JSON.stringify(
        [{ key, name, projectId, timestamp: Date.now() }, ...filtered].slice(
          0,
          8,
        ),
      ),
    );
  } catch {
    /* ignore */
  }
}

export function loadRecentProjects(): RecentProject[] {
  if (!canUseStorage()) return [];
  try {
    return JSON.parse(localStorage.getItem(RECENTS_KEY) || "[]");
  } catch {
    return [];
  }
}

export function formatTimeAgo(ts: number): string {
  const seconds = Math.floor((Date.now() - ts) / 1000);
  if (seconds < 60) return "just now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  return `${Math.floor(seconds / 86400)}d ago`;
}
