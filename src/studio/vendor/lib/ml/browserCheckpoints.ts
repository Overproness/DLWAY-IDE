// Checkpoints in this browser (module plan M14 §3.2, decision D1). A training run saves its weights after each epoch so that a power cut, a closed tab or a crashed browser
// costs one epoch, not the evening. With a project folder open they go to the folder's `checkpoints/`, as before. With none (a project kept in this browser only) they go here:
// the browser's private file storage (OPFS), one slot per model name under the project, each slot the same `latest.json` a folder would hold, so the worker's existing
// save and resume code is used unchanged and only the directory it is handed differs.
//
// It is explicit, not quiet: the setting is shown in the Training dialog with what is kept, the slots are listed, and Discard deletes one. What a slot holds is the model's
// weights and its epoch. TensorFlow.js cannot restore the optimizer's state, so a resumed run starts with fresh optimizer moments (it says so).

/** The directory in the origin-private file system that every project's checkpoint slots are kept under. */
export const BROWSER_CHECKPOINT_DIR = "dlway-checkpoints";
const ROOT_DIR = BROWSER_CHECKPOINT_DIR;
export const BROWSER_CHECKPOINTS_KEY = "dlway:browser-checkpoints";
/** A slot larger than this is listed by its size alone; its epoch is not read (the whole file would have to be parsed). */
const MAX_PARSE_BYTES = 128 * 1024 * 1024;

/** The part of a directory handle this uses; the browser's FileSystemDirectoryHandle has it, and a test can fake it. */
export interface DirectoryLike {
  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<DirectoryLike>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<{ getFile(): Promise<{ size: number; lastModified: number; text(): Promise<string> }> }>;
  removeEntry(name: string, options?: { recursive?: boolean }): Promise<void>;
  entries?(): AsyncIterable<[string, { kind: "file" | "directory" }]>;
}

export interface SettingStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}
function browserStorage(): SettingStorage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/** Whether a run with no project folder saves its checkpoints in this browser. On unless the person turned it off. */
export function browserCheckpointsEnabled(storage: SettingStorage | null = browserStorage()): boolean {
  try {
    return storage?.getItem(BROWSER_CHECKPOINTS_KEY) !== "off";
  } catch {
    return true;
  }
}

export function setBrowserCheckpoints(on: boolean, storage: SettingStorage | null = browserStorage()): boolean {
  if (!storage) return false;
  try {
    storage.setItem(BROWSER_CHECKPOINTS_KEY, on ? "on" : "off");
    return true;
  } catch {
    return false;
  }
}

type Root = () => Promise<DirectoryLike>;
const opfsRoot: Root = async () => {
  if (typeof navigator === "undefined" || !navigator.storage?.getDirectory) throw new Error("This browser has no private file storage.");
  return (await navigator.storage.getDirectory()) as unknown as DirectoryLike;
};

/** The directory a project's checkpoint slots live in, made when asked for. Null when this browser cannot provide one. */
export async function browserCheckpointDir(projectId: string, root: Root = opfsRoot): Promise<DirectoryLike | null> {
  try {
    const base = await (await root()).getDirectoryHandle(ROOT_DIR, { create: true });
    return await base.getDirectoryHandle(safeName(projectId), { create: true });
  } catch {
    return null;
  }
}

/** A name that is one safe directory entry. */
function safeName(name: string): string {
  return name.replace(/[^\w.-]+/g, "_").slice(0, 120) || "_";
}

export interface CheckpointSlot {
  /** The model's name, as the run saved it. */
  name: string;
  epoch: number;
  totalEpochs: number;
  bytes: number;
  /** Milliseconds since 1970. */
  savedAt: number;
  /** The run reached its last epoch: nothing to resume. */
  finished: boolean;
}

/** The slots a project has, newest first. */
export async function listBrowserCheckpoints(projectId: string, root: Root = opfsRoot): Promise<CheckpointSlot[]> {
  const dir = await browserCheckpointDir(projectId, root);
  if (!dir) return [];
  const slots: CheckpointSlot[] = [];
  try {
    // A directory handle is async-iterable as [name, handle] pairs (entries() is the same); either is taken.
    const entries = typeof dir.entries === "function" ? dir.entries() : (dir as unknown as AsyncIterable<[string, { kind: "file" | "directory" }]>);
    for await (const [name, handle] of entries) {
      if (handle.kind !== "directory") continue;
      try {
        const slot = await (await dir.getDirectoryHandle(name)).getFileHandle("latest.json");
        const file = await slot.getFile();
        let epoch = 0;
        let totalEpochs = 0;
        if (file.size <= MAX_PARSE_BYTES) {
          const state = (JSON.parse(await file.text()) as { trainingState?: { epoch?: unknown; totalEpochs?: unknown } }).trainingState;
          epoch = typeof state?.epoch === "number" ? state.epoch : 0;
          totalEpochs = typeof state?.totalEpochs === "number" ? state.totalEpochs : 0;
        }
        slots.push({ name, epoch, totalEpochs, bytes: file.size, savedAt: file.lastModified, finished: totalEpochs > 0 && epoch >= totalEpochs });
      } catch {
        // A directory with no readable latest.json (a save that was cut off) is not a slot.
      }
    }
  } catch {
    return [];
  }
  return slots.sort((a, b) => b.savedAt - a.savedAt);
}

export async function deleteBrowserCheckpoint(projectId: string, name: string, root: Root = opfsRoot): Promise<boolean> {
  const dir = await browserCheckpointDir(projectId, root);
  if (!dir) return false;
  try {
    await dir.removeEntry(name, { recursive: true });
    return true;
  } catch {
    return false;
  }
}

/** Removes every slot of a project (the project was deleted). */
export async function deleteProjectCheckpoints(projectId: string, root: Root = opfsRoot): Promise<void> {
  try {
    const base = await (await root()).getDirectoryHandle(ROOT_DIR, { create: false });
    await base.removeEntry(safeName(projectId), { recursive: true });
  } catch {
    // Nothing kept for this project.
  }
}

/** The slot of `modelName` that stopped before its last epoch: what "Resume" offers. */
export function resumableSlot(slots: readonly CheckpointSlot[], modelName: string): CheckpointSlot | null {
  const slot = slots.find((s) => s.name === modelName);
  return slot && !slot.finished && slot.epoch > 0 && slot.totalEpochs > slot.epoch ? slot : null;
}

export function describeSlot(slot: CheckpointSlot, now = Date.now()): string {
  const ago = Math.max(0, Math.round((now - slot.savedAt) / 60000));
  const when = ago < 1 ? "just now" : ago < 60 ? `${ago} min ago` : ago < 1440 ? `${Math.round(ago / 60)} h ago` : `${Math.round(ago / 1440)} d ago`;
  const size = slot.bytes < 1024 * 1024 ? `${Math.max(1, Math.round(slot.bytes / 1024))} KB` : `${(slot.bytes / 1024 / 1024).toFixed(1)} MB`;
  return `epoch ${slot.epoch} of ${slot.totalEpochs} · ${size} · ${when}`;
}
