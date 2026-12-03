// Watching the folders and files DLWAY keeps pointing at on the person's computer (a project's
// folder, a dataset's source file, an archive bundle) so Studio can notice when one is deleted
// outside the browser.
//
// Chromium has FileSystemObserver, which reports changes as they happen. Firefox and Safari don't,
// so every check here is also a plain "probe": ask the handle whether what it points at is still
// there. Studio probes on every module switch (and when the tab regains focus) whether or not an
// observer is running, so the two paths agree and the probe covers an observer that missed a
// change, or was never started because permission to the folder was not granted yet.
//
// A probe never prompts. Permission to a stored handle usually has to be re-granted by a click after
// the browser restarts; until then the answer is "unknown", never "missing" — a folder that can't
// be read is not the same as a folder that is gone.

export type PathState = "present" | "missing" | "unknown";

/** Fired on `window` when a project's folder is found deleted from disk: detail `{ projectId }`. The
 *  editor resets exactly as it does for a deleted project. */
export const PROJECT_FOLDER_MISSING_EVENT = "studio:projectFolderMissing";

type ObserverRecord = { type?: string };
interface FileSystemObserverLike {
  observe(handle: FileSystemHandle, options?: { recursive?: boolean }): Promise<void>;
  disconnect(): void;
}
type FileSystemObserverCtor = new (callback: (records: ObserverRecord[], observer: FileSystemObserverLike) => void) => FileSystemObserverLike;

/** TypeScript's DOM lib doesn't declare directory iteration, though every browser with the API has it. */
interface IterableDirectory {
  values(): AsyncIterableIterator<FileSystemHandle>;
}

interface QueryablePermission {
  queryPermission?(descriptor?: { mode?: "read" | "readwrite" }): Promise<"granted" | "denied" | "prompt">;
}

export function supportsFolderObserver(): boolean {
  return typeof window !== "undefined" && typeof (window as unknown as { FileSystemObserver?: unknown }).FileSystemObserver === "function";
}

/** The browser's error for a path that no longer resolves to anything. */
function isGoneError(error: unknown): boolean {
  return error instanceof DOMException && error.name === "NotFoundError";
}

async function canRead(handle: FileSystemHandle): Promise<boolean> {
  try {
    const state = await (handle as unknown as QueryablePermission).queryPermission?.({ mode: "read" });
    // A browser without queryPermission (Safari's origin-private handles) has no prompt to wait on.
    return state === undefined || state === "granted";
  } catch {
    return false;
  }
}

/** Whether the folder a handle points at still exists. Never prompts. */
export async function probeDirectory(handle: FileSystemDirectoryHandle): Promise<PathState> {
  if (!(await canRead(handle))) return "unknown";
  try {
    // Listing is what makes a removed folder fail: the handle itself keeps resolving to a name.
    await (handle as unknown as IterableDirectory).values().next();
    return "present";
  } catch (error) {
    return isGoneError(error) ? "missing" : "unknown";
  }
}

/** Whether the file a handle points at still exists. Never prompts. */
export async function probeFile(handle: FileSystemFileHandle): Promise<PathState> {
  if (!(await canRead(handle))) return "unknown";
  try {
    await handle.getFile();
    return "present";
  } catch (error) {
    return isGoneError(error) ? "missing" : "unknown";
  }
}

/** Whether `path` ("a/b/c.ext") exists under `root`. Folders along the way that are missing mean the file is. */
export async function probePath(root: FileSystemDirectoryHandle, path: string): Promise<PathState> {
  const parts = path.split("/").filter(Boolean);
  const name = parts.pop();
  if (!name) return "unknown";
  if (!(await canRead(root))) return "unknown";
  try {
    let dir = root;
    for (const segment of parts) dir = await dir.getDirectoryHandle(segment);
    await dir.getFileHandle(name);
    return "present";
  } catch (error) {
    return isGoneError(error) || (error instanceof DOMException && error.name === "TypeMismatchError") ? "missing" : "unknown";
  }
}

export interface FolderWatch {
  /** How changes reach the callback: pushed by the browser, or only when somebody probes. */
  mode: "observer" | "probe-only";
  stop(): void;
}

/**
 * Calls `onChange` (debounced) whenever the browser reports a change at or under `handle`. In a
 * browser without FileSystemObserver, or when it refuses the handle, nothing is pushed and the
 * returned watch says so; callers keep probing on navigation either way.
 */
export async function watchHandle(
  handle: FileSystemHandle,
  onChange: () => void,
  options: { recursive?: boolean; debounceMs?: number } = {},
): Promise<FolderWatch> {
  const idle: FolderWatch = { mode: "probe-only", stop() {} };
  if (!supportsFolderObserver() || !(await canRead(handle))) return idle;

  let timer: ReturnType<typeof setTimeout> | null = null;
  const schedule = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      onChange();
    }, options.debounceMs ?? 250);
  };

  try {
    const Observer = (window as unknown as { FileSystemObserver: FileSystemObserverCtor }).FileSystemObserver;
    // "errored" arrives when the watched folder itself is deleted: the observer can't keep watching
    // it. That is the change worth reacting to, so every record type triggers a re-check.
    const observer = new Observer(() => schedule());
    await observer.observe(handle, { recursive: options.recursive ?? false });
    return {
      mode: "observer",
      stop() {
        if (timer) clearTimeout(timer);
        try {
          observer.disconnect();
        } catch {
          /* already disconnected */
        }
      },
    };
  } catch {
    // Not every handle can be observed (a network drive, a file the browser can't watch).
    return idle;
  }
}
