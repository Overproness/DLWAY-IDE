// A project's records in its folder, so it opens with its data, preparation, model, runs and dashboards in the other
// Studio (Web or Desktop), or on another computer.
//
// The files of a project already travel with its folder. The records that name them live in each app's own database,
// so they are written to `.dlway/records.json`, and the dataset files they point to to `.dlway/store/projects/<id>/blobs/`
// (where the Desktop keeps them already). Whoever opens the folder next loads them, once: each write has a revision, and
// an app remembers the last one it wrote or loaded. A file it has not seen is never overwritten.
import { openStudioDb } from "@/lib/idb/schema";
import { decode, encode, hash, Unstorable } from "./codec";
import { describeNeutralized, neutralizeForeignRow, nothingNeutralized } from "./foreign";
import { PROJECT_STORES, keyOf, projectRows, type Row, type StoreReader } from "./scope";

const FOLDER = ".dlway";
const FILE = "records.json";
const FORMAT = "dlway-records";
const FORMAT_VERSION = 1;

export type RecordsWriter = "web" | "desktop";

export interface RecordsFile {
  format: typeof FORMAT;
  version: number;
  projectId: string;
  projectName: string;
  revision: string;
  writer: RecordsWriter;
  writtenAt: string;
  rows: { store: string; value: string }[];
}

/** What this app last wrote to, or loaded from, a project's folder. */
export interface Seen {
  revision: string;
  /** A hash of this app's own rows at that moment: differs once something here has changed since. */
  digest: string;
}

export interface SeenStore {
  get(projectId: string): Seen | null;
  set(projectId: string, seen: Seen): void;
}

const SEEN_KEY = "dlway:folderRecords:";

export const rememberedSeen: SeenStore = {
  get(projectId) {
    try {
      return JSON.parse(localStorage.getItem(SEEN_KEY + projectId) ?? "null") as Seen | null;
    } catch {
      return null;
    }
  },
  set(projectId, seen) {
    try {
      localStorage.setItem(SEEN_KEY + projectId, JSON.stringify(seen));
    } catch {
      // Without storage the next write reports a change it cannot explain, and nothing is overwritten.
    }
  },
};

export interface Options {
  /** Where this app keeps a project's dataset files, when they are not already in the folder. Null: they are. */
  appBlobs: ((projectId: string, create: boolean) => Promise<FileSystemDirectoryHandle>) | null;
  seen?: SeenStore;
}

/** The browser's own storage, laid out as lib/dataHub/storage/opfs.ts lays it out. */
export async function browserBlobs(projectId: string, create: boolean): Promise<FileSystemDirectoryHandle> {
  let dir = await navigator.storage.getDirectory();
  for (const name of ["dlway", "projects", projectId, "blobs"]) dir = await dir.getDirectoryHandle(name, { create });
  return dir;
}

const missing = (error: unknown) => (error as { name?: string })?.name === "NotFoundError";

/** A name that stays inside its folder: ids and file names come from a file anyone could have written. */
const safeName = (name: unknown): name is string => typeof name === "string" && /^[\w][\w.-]*$/.test(name);

export async function readRecords(root: FileSystemDirectoryHandle): Promise<RecordsFile | null> {
  let text: string;
  try {
    text = await (await (await (await root.getDirectoryHandle(FOLDER)).getFileHandle(FILE)).getFile()).text();
  } catch (error) {
    if (missing(error)) return null;
    throw error;
  }
  const file = JSON.parse(text) as RecordsFile;
  if (file.format !== FORMAT || !safeName(file.projectId) || !Array.isArray(file.rows)) throw new Error("This folder's .dlway/records.json is not a DLWAY records file.");
  if (file.version > FORMAT_VERSION) throw new Error("This folder's records were written by a newer DLWAY. Update this one to open them.");
  return file;
}

async function database(): Promise<{ db: IDBDatabase; reader: StoreReader }> {
  const db = await openStudioDb();
  const reader: StoreReader = {
    stores: () => Array.from(db.objectStoreNames),
    keyPath: (store) => db.transaction(store).objectStore(store).keyPath as string | string[],
    getAll: (store) =>
      new Promise((resolve, reject) => {
        const request = db.transaction(store).objectStore(store).getAll();
        request.onsuccess = () => resolve(request.result as Row[]);
        request.onerror = () => reject(request.error);
      }),
  };
  return { db, reader };
}

interface Encoded {
  store: string;
  value: string;
  row: Row;
}

/** The project's rows as they would be written, in a fixed order. */
async function localRows(projectId: string): Promise<Encoded[]> {
  const { reader } = await database();
  const out: Encoded[] = [];
  for (const [store, rows] of await projectRows(reader, projectId)) {
    for (const row of rows) {
      try {
        out.push({ store, value: await encode(row), row });
      } catch (error) {
        if (!(error instanceof Unstorable)) throw error; // e.g. a link to a file this page was handed
      }
    }
  }
  return out.sort((a, b) => (a.store === b.store ? a.value.localeCompare(b.value) : a.store.localeCompare(b.store)));
}

const digestOf = (rows: Encoded[]) => hash(rows.map((r) => `${r.store}\u0001${r.value}`).join("\u0002"));

async function sizeOf(dir: FileSystemDirectoryHandle, name: string): Promise<number | null> {
  try {
    return (await (await dir.getFileHandle(name)).getFile()).size;
  } catch (error) {
    if (missing(error)) return null;
    throw error;
  }
}

async function copyFile(from: FileSystemDirectoryHandle, to: FileSystemDirectoryHandle, name: string): Promise<void> {
  const file = await (await from.getFileHandle(name)).getFile();
  const writable = await (await to.getFileHandle(name, { create: true })).createWritable();
  await writable.write(file);
  await writable.close();
}

async function folderBlobs(root: FileSystemDirectoryHandle, projectId: string, create: boolean): Promise<FileSystemDirectoryHandle> {
  let dir = root;
  for (const name of [FOLDER, "store", "projects", projectId, "blobs"]) dir = await dir.getDirectoryHandle(name, { create });
  return dir;
}

/** Dataset copies and records stay out of Git, here as on the Desktop. Only missing lines are added. */
async function keepOutOfGit(root: FileSystemDirectoryHandle): Promise<void> {
  const dir = await root.getDirectoryHandle(FOLDER, { create: true });
  let existing = "";
  try {
    existing = await (await (await dir.getFileHandle(".gitignore")).getFile()).text();
  } catch (error) {
    if (!missing(error)) throw error;
  }
  const have = new Set(existing.split(/\r?\n/).map((line) => line.trim()));
  const lines = ["store/", FILE].filter((line) => !have.has(line));
  if (!lines.length) return;
  const before = existing ? existing.replace(/\n*$/, "\n") : "# DLWAY keeps dataset copies and records here.\n";
  const writable = await (await dir.getFileHandle(".gitignore", { create: true })).createWritable();
  await writable.write(`${before}${lines.join("\n")}\n`);
  await writable.close();
}

interface BlobRow extends Row {
  opfsKey?: unknown;
  size?: unknown;
  legacy?: unknown;
}

export type WriteResult = { status: "written" | "unchanged" | "no-project" | "changed-elsewhere" };

/** Writes the project's records, and the dataset files they name, into its folder. */
export async function writeFolderRecords(root: FileSystemDirectoryHandle, projectId: string, writer: RecordsWriter, options: Options): Promise<WriteResult> {
  const seenStore = options.seen ?? rememberedSeen;
  const seen = seenStore.get(projectId);
  const existing = await readRecords(root);
  if (existing && (existing.projectId !== projectId || existing.revision !== seen?.revision)) return { status: "changed-elsewhere" };

  const rows = await localRows(projectId);
  const project = rows.find((r) => r.store === "projects");
  if (!project) return { status: "no-project" };
  const digest = digestOf(rows);
  if (existing && digest === seen?.digest) return { status: "unchanged" };

  // Before anything private is written.
  await keepOutOfGit(root);

  if (options.appBlobs) {
    const target = await folderBlobs(root, projectId, true);
    for (const { store, row } of rows) {
      const blob = row as BlobRow;
      if (store !== "blobs" || !safeName(blob.opfsKey)) continue;
      if ((await sizeOf(target, blob.opfsKey)) === blob.size) continue;
      let source = await options.appBlobs(projectId, false).catch(() => null);
      if (!source || (await sizeOf(source, blob.opfsKey)) === null) {
        // A file stored before projects had their own folder in browser storage.
        source = blob.legacy ? await (await navigator.storage.getDirectory()).getDirectoryHandle("dlway-datasets").catch(() => null) : null;
      }
      if (source && (await sizeOf(source, blob.opfsKey)) !== null) await copyFile(source, target, blob.opfsKey);
    }
  }

  const file: RecordsFile = {
    format: FORMAT,
    version: FORMAT_VERSION,
    projectId,
    projectName: String((project.row as { name?: unknown }).name ?? ""),
    revision: crypto.randomUUID(),
    writer,
    writtenAt: new Date().toISOString(),
    // In the folder every dataset file is in the project's own blobs directory.
    rows: await Promise.all(rows.map(async (r) => ({ store: r.store, value: r.store === "blobs" && (r.row as BlobRow).legacy ? await encode({ ...r.row, legacy: false }) : r.value }))),
  };
  const writable = await (await (await root.getDirectoryHandle(FOLDER, { create: true })).getFileHandle(FILE, { create: true })).createWritable();
  await writable.write(JSON.stringify(file));
  await writable.close();
  seenStore.set(projectId, { revision: file.revision, digest });
  return { status: "written" };
}

export type LoadResult =
  | { status: "none" }
  | { status: "current" | "local-changes" | "other-writer"; projectId: string }
  | { status: "loaded"; projectId: string; writer: RecordsWriter; notice: string | null; missingFiles: number };

export interface LoadOptions extends Options {
  /** Keep this app's copy when it has changed since it last saw the folder (a reconnect, as against opening it). */
  keepLocalChanges?: boolean;
  /** Load only what these wrote. The Desktop keeps its own writes in .dlway/project.db. */
  from?: RecordsWriter[];
  /** Load only this project's records (a reconnect: the folder may meanwhile hold something else). */
  only?: string;
}

/** Brings this app's records for the folder's project in line with the folder, if someone else has written it since. */
export async function loadFolderRecords(root: FileSystemDirectoryHandle, options: LoadOptions): Promise<LoadResult> {
  const file = await readRecords(root);
  if (!file || (options.only && file.projectId !== options.only)) return { status: "none" };
  const projectId = file.projectId;
  const seenStore = options.seen ?? rememberedSeen;
  const seen = seenStore.get(projectId);
  // Seen before, and still here (a project deleted from this app is loaded again).
  if (seen?.revision === file.revision && (await (await database()).reader.getAll("projects")).some((row) => row.id === projectId)) return { status: "current", projectId };
  if (options.from && !options.from.includes(file.writer)) {
    // Not ours to load, but now seen, so this app's next write may replace it.
    seenStore.set(projectId, { revision: file.revision, digest: "" });
    return { status: "other-writer", projectId };
  }
  if (options.keepLocalChanges) {
    // A copy this app cannot show to be unchanged (it changed, or never saw the folder) is kept.
    const local = await localRows(projectId);
    if (local.some((r) => r.store === "projects") && (!seen || digestOf(local) !== seen.digest)) return { status: "local-changes", projectId };
  }

  const { db, reader } = await database();
  const stores = new Set(reader.stores());
  const incoming = new Map<string, Row[]>();
  const neutralized = nothingNeutralized();
  for (const { store, value } of file.rows) {
    if (!PROJECT_STORES.includes(store) || !stores.has(store)) continue;
    const row = decode(value) as Row;
    neutralizeForeignRow(store, row, neutralized);
    if (!incoming.has(store)) incoming.set(store, []);
    incoming.get(store)!.push(row);
  }

  // Only rows that are this project's by the same rule that wrote them, and never over another project's row.
  const owned = await projectRows({ stores: () => [...stores], keyPath: reader.keyPath, getAll: async (store) => incoming.get(store) ?? [] }, projectId);
  const mine = await projectRows(reader, projectId);
  const remove = new Map<string, IDBValidKey[]>();
  const put = new Map<string, Row[]>();
  for (const store of PROJECT_STORES) {
    if (!stores.has(store)) continue;
    const keyPath = reader.keyPath(store);
    const id = (row: Row) => JSON.stringify(keyOf(row, keyPath));
    const ownKeys = (mine.get(store) ?? []).map((row) => keyOf(row, keyPath) as IDBValidKey);
    const own = new Set((mine.get(store) ?? []).map(id));
    const others = new Set((await reader.getAll(store)).map(id).filter((key) => !own.has(key)));
    const rows = (owned.get(store) ?? []).filter((row) => !others.has(id(row)));
    if (ownKeys.length) remove.set(store, ownKeys);
    if (rows.length) put.set(store, rows);
  }
  if (!put.get("projects")?.length) throw new Error("This folder's records do not describe its project, so nothing was loaded.");

  // The dataset files first: records that name files which are not there would be worse than no records.
  let missingFiles = 0;
  if (options.appBlobs) {
    const source = await folderBlobs(root, projectId, false).catch(() => null);
    const target = await options.appBlobs(projectId, true);
    for (const row of (put.get("blobs") ?? []) as BlobRow[]) {
      if (!safeName(row.opfsKey)) continue;
      if ((await sizeOf(target, row.opfsKey)) === row.size) continue;
      if (source && (await sizeOf(source, row.opfsKey)) !== null) await copyFile(source, target, row.opfsKey);
      else missingFiles += 1;
    }
  }

  const names = [...new Set([...remove.keys(), ...put.keys()])];
  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(names, "readwrite");
    for (const [store, keys] of remove) for (const key of keys) transaction.objectStore(store).delete(key);
    for (const [store, rows] of put) for (const row of rows) transaction.objectStore(store).put(row);
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error);
    transaction.onerror = () => reject(transaction.error);
  });
  seenStore.set(projectId, { revision: file.revision, digest: digestOf(await localRows(projectId)) });
  return { status: "loaded", projectId, writer: file.writer, notice: describeNeutralized(neutralized), missingFiles };
}
