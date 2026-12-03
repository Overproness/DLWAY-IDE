// lib/dataHub/storage.ts
const ROOT_DIR = "dlway-datasets";

async function getRoot(): Promise<FileSystemDirectoryHandle> {
  const opfsRoot = await navigator.storage.getDirectory();
  return opfsRoot.getDirectoryHandle(ROOT_DIR, { create: true });
}

export async function isOPFSAvailable(): Promise<boolean> {
  try {
    return typeof navigator !== "undefined" && "storage" in navigator && "getDirectory" in navigator.storage;
  } catch {
    return false;
  }
}

/** Streams a File into OPFS under a stable key, without buffering it in memory. */
export async function storeBlob(key: string, file: File | Blob): Promise<void> {
  const dir = await getRoot();
  const handle = await dir.getFileHandle(key, { create: true });
  const writable = await handle.createWritable();
  // file.stream() avoids loading the whole blob into a single ArrayBuffer
  await file.stream().pipeTo(writable);
}

export async function getBlob(key: string): Promise<File | null> {
  try {
    const dir = await getRoot();
    const handle = await dir.getFileHandle(key);
    return await handle.getFile();
  } catch {
    return null;
  }
}

export async function deleteBlob(key: string): Promise<void> {
  try {
    const dir = await getRoot();
    await dir.removeEntry(key);
  } catch { /* already gone */ }
}

export async function blobSize(key: string): Promise<number> {
  const file = await getBlob(key);
  return file?.size ?? 0;
}

export interface BlobEntry {
  key: string;
  size: number;
}

/** Lists every blob stored under the DataHub OPFS root, with sizes — used by the storage manager. */
export async function listBlobs(): Promise<BlobEntry[]> {
  const dir = await getRoot();
  const entries: BlobEntry[] = [];
  for await (const [key, handle] of (dir as unknown as AsyncIterable<[string, FileSystemHandle]>)) {
    if (handle.kind !== "file") continue;
    const file = await (handle as FileSystemFileHandle).getFile();
    entries.push({ key, size: file.size });
  }
  return entries;
}