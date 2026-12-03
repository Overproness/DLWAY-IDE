// Shared workspace state — a tiny module-level pub/sub store.
//
// CodeEditorView owns the canonical file state (Monaco models, tabs, the
// File System Access handles). It mirrors that state into this store so other
// studio modules (Source Control, command palette quick-open, Deployment,
// Account usage stats) can read and subscribe without lifting 2,500 lines of
// editor state into Studio.tsx.
//
// Mutations flow the other way through custom window events handled by the
// editor, so there is exactly one writer for file content:
//   studio:applyFileChanges  detail: { files: Record<string,string>, deletions?: string[] }

export interface WorkspaceSnapshot {
  projectId?: string | null;
  projectName: string;
  projectOpened: boolean;
  /** path -> current content (editor buffer) */
  files: Record<string, string>;
  /** path -> last-saved content (disk / template state) */
  originals: Record<string, string>;
  /** true when the project is backed by a real directory handle (writable) */
  hasDiskAccess: boolean;
}

type Listener = (snap: WorkspaceSnapshot) => void;

let snapshot: WorkspaceSnapshot = {
  projectName: "my-project",
  projectOpened: false,
  files: {},
  originals: {},
  hasDiskAccess: false,
};

const listeners = new Set<Listener>();

export function getWorkspace(): WorkspaceSnapshot {
  return snapshot;
}

export function publishWorkspace(next: Partial<WorkspaceSnapshot>) {
  snapshot = { ...snapshot, ...next };
  listeners.forEach(l => l(snapshot));
}

export function subscribeWorkspace(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Ask the editor (single writer) to apply file changes to its state + disk. */
export function applyFileChanges(files: Record<string, string>, deletions: string[] = []) {
  window.dispatchEvent(new CustomEvent("studio:applyFileChanges", { detail: { files, deletions } }));
}

/** Ask the editor to open a file in a tab. */
export function openWorkspaceFile(path: string) {
  window.dispatchEvent(new CustomEvent("studio:openFile", { detail: { path } }));
}

// ── Monaco instance sharing (for the extension system) ──────────────────────
// The monaco namespace is captured in the editor's onMount and exposed here so
// extensions (themes, formatters, tokenizers) can register against it.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let monacoInstance: any = null;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const monacoListeners = new Set<(m: any) => void>();

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function setMonacoInstance(m: any) {
  monacoInstance = m;
  monacoListeners.forEach(l => l(m));
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function getMonacoInstance(): any {
  return monacoInstance;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function onMonacoReady(fn: (m: any) => void): () => void {
  if (monacoInstance) fn(monacoInstance);
  monacoListeners.add(fn);
  return () => monacoListeners.delete(fn);
}

// ── Saved-model registry sharing (Deployment gating, BuilderCanvas resume) ──
// CodeEditor is the sole owner of the real FileSystemDirectoryHandle
// (rootDirHandleRef) needed to read <project>/models and <project>/checkpoints
// off disk. Other modules can't read the filesystem directly, so this mirrors
// applyFileChanges' request/response shape: a module asks via a window event,
// CodeEditor answers by listing the disk and publishing the result here.
import type { ModelRegistryEntry } from "./ml/modelRegistry";
import { isBrowserModelPath, listBrowserModels, readBrowserModelArtifact } from "./ml/browserModels";
import { getActiveProjectId, subscribeProject } from "./project-store";
import { requestRunner } from "./studio/runConsole";

// The registry every model picker (Deployment, Fine-Tune) reads is the models saved on disk (published
// by the editor) plus the ones kept in browser storage (read from the project's assets, which this
// module can do itself — no folder handle is needed).
let diskModelsSnapshot: ModelRegistryEntry[] = [];
let browserModelsSnapshot: ModelRegistryEntry[] = [];
let savedModelsSnapshot: ModelRegistryEntry[] = [];
const savedModelsListeners = new Set<(models: ModelRegistryEntry[]) => void>();

function mergeSavedModels() {
  const next = [...browserModelsSnapshot, ...diskModelsSnapshot].sort((a, b) => b.savedAt.localeCompare(a.savedAt));
  // Project events fire on every asset write; only tell listeners when the list actually changed.
  const key = (models: ModelRegistryEntry[]) => models.map((m) => `${m.path}@${m.savedAt}@${m.sizeBytes}@${m.name}`).join("|");
  if (key(next) === key(savedModelsSnapshot)) return;
  savedModelsSnapshot = next;
  savedModelsListeners.forEach((l) => l(savedModelsSnapshot));
}

function refreshBrowserModels() {
  browserModelsSnapshot = listBrowserModels(getActiveProjectId());
  mergeSavedModels();
}

export function getSavedModels(): ModelRegistryEntry[] {
  return savedModelsSnapshot;
}

// Some things only the Code editor can answer: it alone holds the project folder. A view that asks
// for them (Fine-Tune, Deployment) may be on screen before the editor is — the editor mounts on
// first need — so each request is remembered here until the editor has taken it, and asking also
// has the editor mounted (lib/studio/runConsole.ts).
const pendingEditorRequests = { models: false, handles: false, artifacts: new Set<string>() };

export interface PendingEditorRequests {
  models: boolean;
  handles: boolean;
  artifacts: string[];
}

/** The requests made while the editor was not listening, handed over once. */
export function takePendingEditorRequests(): PendingEditorRequests {
  const taken = { models: pendingEditorRequests.models, handles: pendingEditorRequests.handles, artifacts: [...pendingEditorRequests.artifacts] };
  pendingEditorRequests.models = false;
  pendingEditorRequests.handles = false;
  pendingEditorRequests.artifacts.clear();
  return taken;
}

/** Whether anything is showing the saved-models list: the editor republishes it when its folder
 *  connects after the first answer. */
export function savedModelsWatched(): boolean {
  return savedModelsListeners.size > 0;
}

export function publishSavedModels(models: ModelRegistryEntry[]) {
  diskModelsSnapshot = models;
  mergeSavedModels();
}

let stopWatchingProject: (() => void) | null = null;

export function subscribeSavedModels(
  fn: (models: ModelRegistryEntry[]) => void,
): () => void {
  savedModelsListeners.add(fn);
  if (!stopWatchingProject) {
    // A model trained by a pipeline (or fine-tuned in the browser) appears in the pickers as soon as
    // its asset is registered, without the view being reopened.
    stopWatchingProject = subscribeProject(() => refreshBrowserModels());
    refreshBrowserModels();
  }
  // A new listener is told what the list is now. Without this, a view that asked for a rescan before
  // it subscribed (requestSavedModels updates the snapshot, and nobody was listening) never heard.
  fn(savedModelsSnapshot);
  return () => {
    savedModelsListeners.delete(fn);
    if (savedModelsListeners.size === 0) {
      stopWatchingProject?.();
      stopWatchingProject = null;
    }
  };
}

/** Ask the editor (sole disk-access owner) to rescan the project's models/checkpoints on disk. */
export function requestSavedModels() {
  refreshBrowserModels();
  pendingEditorRequests.models = true;
  requestRunner();
  window.dispatchEvent(new CustomEvent("studio:requestSavedModels"));
}

// ── Full model artifact fetch (Deployment needs the actual weights to run it) ──
// listSavedModels/ModelRegistryEntry intentionally omit weight data (cheap to
// list many models). Loading one for real inference needs the full artifact,
// fetched on demand through the same request/response shape.
import type { ModelArtifactFile } from "./ml/modelArtifact";

export interface ModelArtifactSnapshot {
  path: string;
  file: ModelArtifactFile | null;
}

let modelArtifactSnapshot: ModelArtifactSnapshot | null = null;
const modelArtifactListeners = new Set<(snap: ModelArtifactSnapshot | null) => void>();

export function getModelArtifact(): ModelArtifactSnapshot | null {
  return modelArtifactSnapshot;
}

export function publishModelArtifact(path: string, file: ModelArtifactFile | null) {
  modelArtifactSnapshot = { path, file };
  modelArtifactListeners.forEach((l) => l(modelArtifactSnapshot));
}

export function subscribeModelArtifact(
  fn: (snap: ModelArtifactSnapshot | null) => void,
): () => void {
  modelArtifactListeners.add(fn);
  return () => modelArtifactListeners.delete(fn);
}

/** Ask for a specific model artifact: a project-relative path is read off disk by the editor, a
 *  `browser:<assetId>` path is loaded from browser storage right here. */
export function requestModelArtifact(path: string) {
  if (isBrowserModelPath(path)) {
    void readBrowserModelArtifact(getActiveProjectId(), path)
      .catch(() => null)
      .then((file) => publishModelArtifact(path, file));
    return;
  }
  pendingEditorRequests.artifacts.add(path);
  requestRunner();
  window.dispatchEvent(new CustomEvent("studio:requestModelArtifact", { detail: { path } }));
}
// ── Disk handles for a second, independent TF.js run (Fine-Tune view) ──────
// Fine-Tune owns its own useTFJS() worker instance (so it can wire its own
// onMetrics callback into a live chart independent of whichever tab is
// active) but — like every other module — has no access to the real
// FileSystemDirectoryHandle, which only CodeEditor holds. Request/response
// via a same-realm CustomEvent works here (unlike a cross-worker postMessage,
// a CustomEvent's `detail` is just a plain object reference, so the real
// handle object passes through untouched) and mirrors requestModelArtifact's
// shape above.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export interface WorkspaceDiskHandles { modelsDirHandle: any; checkpointsDirHandle: any }

let diskHandlesSnapshot: WorkspaceDiskHandles | null = null;
const diskHandlesListeners = new Set<(handles: WorkspaceDiskHandles | null) => void>();

export function publishDiskHandles(handles: WorkspaceDiskHandles | null) {
  diskHandlesSnapshot = handles;
  diskHandlesListeners.forEach((l) => l(diskHandlesSnapshot));
}

export function subscribeDiskHandles(
  fn: (handles: WorkspaceDiskHandles | null) => void,
): () => void {
  diskHandlesListeners.add(fn);
  return () => diskHandlesListeners.delete(fn);
}

/** Ask the editor (sole disk-access owner) for the project's models/checkpoints directory handles. */
export function requestDiskHandles() {
  pendingEditorRequests.handles = true;
  requestRunner();
  window.dispatchEvent(new CustomEvent("studio:requestDiskHandles"));
}
