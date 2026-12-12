// Writing into the project's folder on disk (File System Access API) from a pipeline step or the folder
// mirror — an ACKNOWLEDGED service: it says whether each file really landed, and the caller reports that.
// It deliberately does not use the Code editor's fire-and-forget window events, which can't say whether a
// write worked. The folder handle is the one the editor persisted when the folder was opened
// (lib/idb/diskHandles.ts); the permission for it is not persisted, so a step that runs later, unattended,
// may find it needs granting again — that is reported as a reason, never worked around.

import { getDiskHandle, type PermissionedDirectoryHandle } from "@/lib/idb/diskHandles";
import { numberedName } from "./folderPath";

export type FolderAccess = { ok: true; root: FileSystemDirectoryHandle } | { ok: false; reason: string };

export const NO_FOLDER_SUPPORT = "This browser can't write to folders on disk. Use Chrome, Edge, Brave, Arc or Opera.";
export const NO_FOLDER_OPEN = "No project folder is connected. Open the project's folder in the Code view (Open Folder), then run this again.";
export const FOLDER_NEEDS_PERMISSION = "The browser needs your permission to write to the project folder again. Reconnect the folder in the Code view, or choose “Save to project folder” in the pipeline library, then run this again.";

type DirectoryPickerWindow = Window & { showDirectoryPicker?: unknown };

let accessOverrideForTests: ((projectId: string) => Promise<FolderAccess>) | null = null;

/** Test-only seam: Node has no File System Access API, so a test hands in an in-memory folder. */
export function setProjectFolderAccessForTests(provider: ((projectId: string) => Promise<FolderAccess>) | null): void {
  accessOverrideForTests = provider;
}

/** The project folder with read-write access, or the reason there isn't one. With `prompt`, asks the person for permission —
 *  only pass that from a click handler, because a browser refuses to ask any other time. */
export async function accessProjectFolder(projectId: string, opts: { prompt: boolean }): Promise<FolderAccess> {
  if (accessOverrideForTests) return accessOverrideForTests(projectId);
  if (typeof window === "undefined" || typeof (window as DirectoryPickerWindow).showDirectoryPicker !== "function") return { ok: false, reason: NO_FOLDER_SUPPORT };
  const stored = (await getDiskHandle(projectId).catch(() => null)) as PermissionedDirectoryHandle | null;
  if (!stored) return { ok: false, reason: NO_FOLDER_OPEN };
  const state = (await stored.queryPermission?.({ mode: "readwrite" }).catch(() => "denied")) ?? "granted";
  if (state === "granted") return { ok: true, root: stored };
  if (!opts.prompt) return { ok: false, reason: FOLDER_NEEDS_PERMISSION };
  return (await stored.requestPermission?.({ mode: "readwrite" }).catch(() => "denied")) === "granted"
    ? { ok: true, root: stored }
    : { ok: false, reason: "Permission to write to the project folder was not given." };
}

export interface WrittenFile {
  /** Relative to the project folder, "/"-separated — what was really written, after any renaming. */
  path: string;
  bytes: number;
  /** An existing file of that name was overwritten. */
  replaced: boolean;
  /** The name was changed ("report (2).csv") so an existing file was kept. */
  renamed: boolean;
}

async function directoryAt(root: FileSystemDirectoryHandle, segments: string[], create: boolean): Promise<FileSystemDirectoryHandle> {
  let dir = root;
  for (const segment of segments) dir = await dir.getDirectoryHandle(segment, { create });
  return dir;
}

async function exists(dir: FileSystemDirectoryHandle, name: string): Promise<boolean> {
  try {
    await dir.getFileHandle(name);
    return true;
  } catch (err) {
    if (err instanceof DOMException && err.name === "NotFoundError") return false;
    if (err instanceof DOMException && err.name === "TypeMismatchError") return true; // a folder has that name
    throw err;
  }
}

export type FileData = Blob | string | Uint8Array;
const sizeOf = (data: FileData): number => (typeof data === "string" ? new TextEncoder().encode(data).length : data instanceof Uint8Array ? data.byteLength : data.size);

/** Writes one file and reads its size back before saying it worked. `onExisting: "rename"` keeps whatever is there
 *  and writes "name (2).ext"; `"replace"` overwrites it. Throws with a plain reason when the write fails. */
export async function writeFileInto(root: FileSystemDirectoryHandle, segments: string[], fileName: string, data: FileData, onExisting: "rename" | "replace" | "fail"): Promise<WrittenFile> {
  const dir = await directoryAt(root, segments, true);
  let name = fileName;
  let renamed = false;
  let replaced = false;
  if (await exists(dir, name)) {
    if (onExisting === "fail") {
      throw new Error(`${[...segments, name].join("/")} already exists, and this step is set to stop rather than replace or rename it.`);
    }
    if (onExisting === "replace") {
      replaced = true;
    } else {
      let n = 2;
      while (await exists(dir, numberedName(fileName, n))) n++;
      name = numberedName(fileName, n);
      renamed = true;
    }
  }
  const handle = await dir.getFileHandle(name, { create: true });
  const writable = await handle.createWritable();
  try {
    await writable.write(data instanceof Uint8Array ? (data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer) : data);
    await writable.close();
  } catch (err) {
    await writable.abort?.().catch(() => {});
    throw err;
  }
  const bytes = sizeOf(data);
  const landed = (await handle.getFile()).size;
  if (landed !== bytes) throw new Error(`${[...segments, name].join("/")} was written incompletely (${landed} of ${bytes} bytes).`);
  return { path: [...segments, name].join("/"), bytes, replaced, renamed };
}

/** The bytes of a file inside the folder, or null when it isn't there. */
export async function readBytesFrom(root: FileSystemDirectoryHandle, segments: string[], fileName: string): Promise<Uint8Array | null> {
  try {
    const dir = await directoryAt(root, segments, false);
    return new Uint8Array(await (await (await dir.getFileHandle(fileName)).getFile()).arrayBuffer());
  } catch (err) {
    if (err instanceof DOMException && (err.name === "NotFoundError" || err.name === "TypeMismatchError")) return null;
    throw err;
  }
}

/** A file inside the folder as a File (read from disk as needed, not all at once), or null when it isn't there. */
export async function readFileFrom(root: FileSystemDirectoryHandle, segments: string[], fileName: string): Promise<File | null> {
  try {
    const dir = await directoryAt(root, segments, false);
    return await (await dir.getFileHandle(fileName)).getFile();
  } catch (err) {
    if (err instanceof DOMException && (err.name === "NotFoundError" || err.name === "TypeMismatchError")) return null;
    throw err;
  }
}

/** The text of a file inside the folder, or null when it isn't there. */
export async function readTextFrom(root: FileSystemDirectoryHandle, segments: string[], fileName: string): Promise<string | null> {
  try {
    const dir = await directoryAt(root, segments, false);
    return await (await (await dir.getFileHandle(fileName)).getFile()).text();
  } catch (err) {
    if (err instanceof DOMException && (err.name === "NotFoundError" || err.name === "TypeMismatchError")) return null;
    throw err;
  }
}

/** The names of the folders directly inside a folder — empty when it doesn't exist. */
export async function listFolders(root: FileSystemDirectoryHandle, segments: string[]): Promise<string[]> {
  let dir: FileSystemDirectoryHandle;
  try {
    dir = await directoryAt(root, segments, false);
  } catch (err) {
    if (err instanceof DOMException && (err.name === "NotFoundError" || err.name === "TypeMismatchError")) return [];
    throw err;
  }
  const names: string[] = [];
  for await (const [name, handle] of (dir as unknown as { entries(): AsyncIterable<[string, FileSystemHandle]> }).entries()) {
    if (handle.kind === "directory") names.push(name);
  }
  return names.sort();
}

/** The names of the files directly inside a folder — empty when it doesn't exist. */
export async function listFilesIn(root: FileSystemDirectoryHandle, segments: string[]): Promise<string[]> {
  let dir: FileSystemDirectoryHandle;
  try {
    dir = await directoryAt(root, segments, false);
  } catch (err) {
    if (err instanceof DOMException && (err.name === "NotFoundError" || err.name === "TypeMismatchError")) return [];
    throw err;
  }
  const names: string[] = [];
  for await (const [name, handle] of (dir as unknown as { entries(): AsyncIterable<[string, FileSystemHandle]> }).entries()) {
    if (handle.kind === "file") names.push(name);
  }
  return names.sort();
}

/** When a file in the folder was last written, in milliseconds since 1970, or null when it isn't there. */
export async function modifiedAtIn(root: FileSystemDirectoryHandle, segments: string[], fileName: string): Promise<number | null> {
  try {
    const dir = await directoryAt(root, segments, false);
    return (await (await dir.getFileHandle(fileName)).getFile()).lastModified;
  } catch (err) {
    if (err instanceof DOMException && (err.name === "NotFoundError" || err.name === "TypeMismatchError")) return null;
    throw err;
  }
}

/** Removes a folder and what is in it. A folder that isn't there is already gone, which is fine. */
export async function removeFolderIn(root: FileSystemDirectoryHandle, parentSegments: string[], name: string): Promise<void> {
  try {
    const parent = await directoryAt(root, parentSegments, false);
    await parent.removeEntry(name, { recursive: true });
  } catch (err) {
    if (err instanceof DOMException && (err.name === "NotFoundError" || err.name === "TypeMismatchError")) return;
    throw err;
  }
}

/** Turns a thrown error from a folder operation into something a person can act on. */
export function describeFolderError(err: unknown): string {
  if (err instanceof DOMException) {
    if (err.name === "NotAllowedError" || err.name === "SecurityError") return FOLDER_NEEDS_PERMISSION;
    if (err.name === "NotFoundError") return "The project folder can't be found any more. It may have been moved or deleted. Reopen it in the Code view.";
    if (err.name === "QuotaExceededError") return "The disk is full.";
    if (err.name === "InvalidStateError") return "The file is in use by another program.";
  }
  return err instanceof Error ? err.message : String(err);
}
