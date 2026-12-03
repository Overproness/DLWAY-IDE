// Safekeeping for a recording in progress. A recording lives in memory, so a closed tab or a crash would lose it; every couple of
// seconds the new samples are copied into IndexedDB as a chunk, and the next time Studio opens the recording can be recovered.
// The store is an interface so the tests use a plain in-memory one; the IndexedDB one has its own small database, apart from the
// project's, so it never touches the project schema.

import { bulkDelete, canUseIndexedDb, getAll, openDatabase, put } from "@/lib/idb/db";
import { Recording, type RecordingChunk, type RecordingMeta } from "./recording";
import type { PiecesState } from "./recordingPieces";

export interface StagedRecordingInfo {
  id: string;
  projectId: string;
  datasetName: string;
  /** When the recording began (milliseconds since 1970). */
  startedAt: number;
  updatedAt: number;
  meta: RecordingMeta;
  rows: number;
  /** The dataset to add the session to, when it was started as "add to an existing dataset". */
  datasetId?: string;
  /** A long recording written in pieces: where it is going and how far it got, so a recording cut short carries on in the same dataset. */
  sink?: PiecesState;
}

interface StoredChunk {
  id: string;
  recordingId: string;
  chunk: RecordingChunk;
}

export interface StagingStore {
  saveInfo(info: StagedRecordingInfo): Promise<void>;
  saveChunk(recordingId: string, index: number, chunk: RecordingChunk): Promise<void>;
  listInfos(projectId?: string): Promise<StagedRecordingInfo[]>;
  loadChunks(recordingId: string): Promise<RecordingChunk[]>;
  /** Lets go of the staged chunks that end at or before this sample: they are in the dataset now. */
  removeChunksThrough(recordingId: string, row: number): Promise<void>;
  remove(recordingId: string): Promise<void>;
}

export class MemoryStagingStore implements StagingStore {
  infos = new Map<string, StagedRecordingInfo>();
  chunks = new Map<string, StoredChunk>();
  async saveInfo(info: StagedRecordingInfo): Promise<void> {
    this.infos.set(info.id, structuredClone(info));
  }
  async saveChunk(recordingId: string, index: number, chunk: RecordingChunk): Promise<void> {
    this.chunks.set(`${recordingId}:${index}`, { id: `${recordingId}:${index}`, recordingId, chunk: structuredClone(chunk) });
  }
  async listInfos(projectId?: string): Promise<StagedRecordingInfo[]> {
    return [...this.infos.values()].filter((i) => !projectId || i.projectId === projectId).map((i) => structuredClone(i));
  }
  async loadChunks(recordingId: string): Promise<RecordingChunk[]> {
    return [...this.chunks.values()].filter((c) => c.recordingId === recordingId).map((c) => structuredClone(c.chunk));
  }
  async removeChunksThrough(recordingId: string, row: number): Promise<void> {
    for (const [key, c] of this.chunks) if (c.recordingId === recordingId && c.chunk.toRow <= row) this.chunks.delete(key);
  }
  async remove(recordingId: string): Promise<void> {
    this.infos.delete(recordingId);
    for (const [key, c] of this.chunks) if (c.recordingId === recordingId) this.chunks.delete(key);
  }
}

const DB_NAME = "dlway-recorder";
let dbPromise: Promise<IDBDatabase> | null = null;
const database = (): Promise<IDBDatabase> =>
  (dbPromise ??= openDatabase(DB_NAME, 1, [
    { name: "infos", keyPath: "id" },
    { name: "chunks", keyPath: "id", indexes: [{ name: "recordingId", keyPath: "recordingId" }] },
  ]).catch((error) => {
    dbPromise = null;
    throw error;
  }));

export class IndexedDbStagingStore implements StagingStore {
  async saveInfo(info: StagedRecordingInfo): Promise<void> {
    await put(await database(), "infos", info);
  }
  async saveChunk(recordingId: string, index: number, chunk: RecordingChunk): Promise<void> {
    const stored: StoredChunk = { id: `${recordingId}:${String(index).padStart(6, "0")}`, recordingId, chunk };
    await put(await database(), "chunks", stored);
  }
  async listInfos(projectId?: string): Promise<StagedRecordingInfo[]> {
    const all = await getAll<StagedRecordingInfo>(await database(), "infos");
    return projectId ? all.filter((i) => i.projectId === projectId) : all;
  }
  async loadChunks(recordingId: string): Promise<RecordingChunk[]> {
    const db = await database();
    const tx = db.transaction("chunks", "readonly");
    const request = tx.objectStore("chunks").index("recordingId").getAll(recordingId);
    const stored = await new Promise<StoredChunk[]>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result as StoredChunk[]);
      request.onerror = () => reject(request.error);
    });
    return stored.map((s) => s.chunk);
  }
  async removeChunksThrough(recordingId: string, row: number): Promise<void> {
    const db = await database();
    const tx = db.transaction("chunks", "readonly");
    const request = tx.objectStore("chunks").index("recordingId").getAll(recordingId);
    const stored = await new Promise<StoredChunk[]>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result as StoredChunk[]);
      request.onerror = () => reject(request.error);
    });
    await bulkDelete(db, "chunks", stored.filter((s) => s.chunk.toRow <= row).map((s) => s.id));
  }
  async remove(recordingId: string): Promise<void> {
    const db = await database();
    const tx = db.transaction("chunks", "readonly");
    const request = tx.objectStore("chunks").index("recordingId").getAllKeys(recordingId);
    const keys = await new Promise<IDBValidKey[]>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    await bulkDelete(db, "chunks", keys);
    await bulkDelete(db, "infos", [recordingId]);
  }
}

export function defaultStagingStore(): StagingStore | null {
  return canUseIndexedDb() ? new IndexedDbStagingStore() : null;
}

/** Writes new samples (and the recording's description) to the store. Call every couple of seconds and once more at the end. */
export class Stager {
  private index = 0;
  private queue: Promise<void> = Promise.resolve();
  private sink: PiecesState | undefined;
  failed: Error | null = null;

  constructor(
    private readonly store: StagingStore,
    private readonly id: string,
    private readonly describe: Omit<StagedRecordingInfo, "id" | "updatedAt" | "meta" | "rows">,
  ) {}

  /** Stages what is new. Never throws: a failure is kept in `failed` so a full disk cannot stop the recording itself. */
  flush(recording: Recording): Promise<void> {
    const chunk = recording.takeChunk();
    if (!chunk) return this.queue;
    const index = this.index++;
    const info: StagedRecordingInfo = { id: this.id, ...this.describe, updatedAt: Date.now(), meta: recording.meta(), rows: chunk.toRow, ...(this.sink ? { sink: this.sink } : {}) };
    this.queue = this.queue
      .then(async () => {
        await this.store.saveChunk(this.id, index, chunk);
        await this.store.saveInfo(info);
      })
      .catch((error) => {
        this.failed = error instanceof Error ? error : new Error(String(error));
      });
    return this.queue;
  }

  /** A long recording has published through `state.publishedRows`: note it for recovery, and let go of the staged chunks the dataset now holds. Never throws. */
  published(recording: Recording, state: PiecesState): Promise<void> {
    this.sink = state;
    this.queue = this.queue
      .then(async () => {
        const info: StagedRecordingInfo = { id: this.id, ...this.describe, updatedAt: Date.now(), meta: recording.meta(), rows: recording.rowCount, sink: state };
        await this.store.saveInfo(info);
        await this.store.removeChunksThrough(this.id, state.publishedRows);
      })
      .catch((error) => {
        this.failed = error instanceof Error ? error : new Error(String(error));
      });
    return this.queue;
  }

  /** The recording was saved as a dataset (or thrown away on purpose): its staged copy is no longer needed. */
  async clear(): Promise<void> {
    await this.queue;
    await this.store.remove(this.id).catch(() => {});
  }
}

/** Recordings left behind by a closed tab or a crash. */
export async function findRecoverable(store: StagingStore, projectId: string): Promise<StagedRecordingInfo[]> {
  const infos = await store.listInfos(projectId).catch(() => []);
  return infos.filter((i) => i.rows > 0).sort((a, b) => b.updatedAt - a.updatedAt);
}

/** The recording as it stood at the last chunk written. */
export async function recoverRecording(store: StagingStore, info: StagedRecordingInfo): Promise<Recording> {
  const chunks = await store.loadChunks(info.id);
  // A long recording that was published to its end has no staged samples left, and nothing more to write.
  if (chunks.length === 0 && info.sink) return Recording.restore(info.meta, [], { firstRow: info.sink.publishedRows });
  if (chunks.length === 0) throw new Error("The saved copy of this recording is empty.");
  return Recording.restore(info.meta, chunks);
}

