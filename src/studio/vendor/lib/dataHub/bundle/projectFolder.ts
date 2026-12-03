"use client";

// Access to the project's folder on disk (File System Access API) for bundles and archives. The
// handle itself is persisted per project by lib/idb/diskHandles.ts; permission is not, so any call
// that may prompt must run inside a user gesture (a click handler).
//
// Chromium browsers (Chrome, Edge, Brave, Arc, Opera) implement this API. Firefox and Safari
// don't, which is why archive-to-disk tells people to use a Chromium browser.

import { getDiskHandle, putDiskHandle, type PermissionedDirectoryHandle } from "@/lib/idb/diskHandles";

type DirectoryPickerWindow = Window & {
  showDirectoryPicker?: (opts?: { mode?: "read" | "readwrite"; id?: string }) => Promise<FileSystemDirectoryHandle>;
};

export function canUseFolderAccess(): boolean {
  return typeof window !== "undefined" && typeof (window as DirectoryPickerWindow).showDirectoryPicker === "function";
}

export const CHROMIUM_NOTICE = "Moving files to disk needs a Chromium browser (Chrome, Edge, Brave, Arc or Opera). In this browser you can still hide datasets by archiving them.";

/** The project folder with read-write access, or null. With `prompt`, asks for permission or a
 *  folder when needed — only call that from a click handler. */
export async function getProjectFolder(projectId: string, opts: { prompt: boolean }): Promise<FileSystemDirectoryHandle | null> {
  if (!canUseFolderAccess()) return null;
  const stored = (await getDiskHandle(projectId).catch(() => null)) as PermissionedDirectoryHandle | null;
  if (stored) {
    const state = (await stored.queryPermission?.({ mode: "readwrite" })) ?? "granted";
    if (state === "granted") return stored;
    if (!opts.prompt) return null;
    if ((await stored.requestPermission?.({ mode: "readwrite" })) === "granted") return stored;
    return null;
  }
  if (!opts.prompt) return null;
  try {
    const picked = await (window as DirectoryPickerWindow).showDirectoryPicker!({ mode: "readwrite", id: "dlway-project" });
    await putDiskHandle(projectId, picked);
    return picked;
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") return null;
    throw err;
  }
}

export async function ensureSubdirectory(root: FileSystemDirectoryHandle, path: string[]): Promise<FileSystemDirectoryHandle> {
  let dir = root;
  for (const segment of path) dir = await dir.getDirectoryHandle(segment, { create: true });
  return dir;
}

/** Resolves a "/"-separated path inside the folder to a file handle, or null when it's gone. */
export async function findFile(root: FileSystemDirectoryHandle, path: string): Promise<FileSystemFileHandle | null> {
  const parts = path.split("/").filter(Boolean);
  const name = parts.pop();
  if (!name) return null;
  try {
    let dir = root;
    for (const segment of parts) dir = await dir.getDirectoryHandle(segment);
    return await dir.getFileHandle(name);
  } catch {
    return null;
  }
}
