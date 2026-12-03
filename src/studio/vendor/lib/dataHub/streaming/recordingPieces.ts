// A long recording, written in pieces. A recording that lives in memory is capped, and a dataset that is written once at the end is not there for anyone until the end. Here the samples
// are written out as the recording goes: every so many samples one more PIECE (a Parquet file) is added to the recording's table, the table being kept as partitions
// (lib/dataHub/partitions/manifest.ts), and the recording then lets go of the samples it has written, keeping only the latest for the live view. Making what is written the dataset's
// newest version ("publishing") is separate and cheap, because a version only lists the files: the pieces already written are the very same blobs in every version. So a pipeline or
// PrepFlow can read the recording while it is still going, and the recording is not limited by memory.
//
// The recording is one session, and its samples keep their number (`seq`) across pieces. A piece written but not yet published is not part of any version; if the page closes, the
// safekeeping copy (staging.ts) still has those samples, and recovering continues the same session in the same dataset from what was last published.

import "@/lib/dataHub/formats";
import { createEngine } from "@/lib/dataHub/engine";
import { dataFrameToParquet } from "@/lib/dataHub/engine/dataFrameToParquet";
import type { EngineHandle } from "@/lib/dataHub/engine/types";
import { isPartitionManifestAsset, manifestBytes, manifestRowCount, MANIFEST_KIND, partitionedAssets, partitionFilePath, serializeManifest, type PartitionEntry, type PartitionManifest } from "@/lib/dataHub/partitions/manifest";
import { dropPartitions, readManifest, registerPartitions } from "@/lib/dataHub/partitions/read";
import { putBlob } from "@/lib/dataHub/storage/opfs";
import { useDatasetStore } from "@/lib/dataHub/store/datasetStore";
import type { DataFrame } from "@/lib/ml/preprocessing/types";
import { ensureDatasetStoreLoaded } from "@/lib/pipelines/assets/ensureDatasetStoreLoaded";
import { loadVersionFrame } from "@/lib/pipelines/assets/loadVersionFrame";
import { publishPartitionedVersion } from "@/lib/pipelines/assets/publishPartitionedVersion";
import { MAX_APPEND_ROWS, describeRecording, type SavedRecording } from "./recordingSave";
import type { Recording } from "./recording";
import { SENSOR_DATASET_TAG, SESSION_COLUMN, recordingToDataFrame, uniqueSessionName } from "./recordingFrame";

/** Samples in one piece. */
export const PIECE_ROWS = 50_000;
/** How many of the latest samples a recording keeps in memory once the earlier ones are written: enough for the live view and for a model reading the latest window. */
export const KEEP_ROWS = 30_000;
/** The most samples a long recording may hold in all. */
export const LONG_MAX_ROWS = 20_000_000;

export interface PiecesTarget {
  projectId: string;
  /** The name of a new dataset. Ignored when adding to an existing one. */
  datasetName: string;
  /** Add the recording as a session to this dataset. */
  appendToDatasetId?: string;
  session: string;
}

/** What is kept with the safekeeping copy, so a recording that was cut short can carry on in the same dataset. */
export interface PiecesState {
  datasetId: string;
  session: string;
  /** Samples (counting from the first) that are in a published version. */
  publishedRows: number;
}

export interface PiecesProgress {
  /** Samples written out as pieces. */
  writtenRows: number;
  /** Samples in the dataset's newest version. */
  publishedRows: number;
  /** Pieces written by this recording. */
  pieces: number;
  datasetId: string | null;
  /** A piece or a version is being written now. */
  busy: boolean;
}

const SQL_TYPE: Record<string, string> = { float64: "DOUBLE", int64: "BIGINT", string: "VARCHAR", boolean: "BOOLEAN", datetime: "TIMESTAMP", date: "DATE" };

export class RecordingPieces {
  private engine: EngineHandle | null;
  private readonly ownsEngine: boolean;
  private datasetId: string | null = null;
  private datasetName: string;
  private session: string;
  private appended = false;
  private opened = false;
  private partitions: PartitionEntry[] = [];
  private columns = new Map<string, string>();
  /** Samples of THIS recording written, counted from its first sample; and of those, published. */
  private written = 0;
  private published = 0;
  private piecesWritten = 0;
  private queue: Promise<unknown> = Promise.resolve();
  private working = 0;
  private lastVersionId: string | null = null;

  constructor(private readonly target: PiecesTarget, private readonly options: { engine?: EngineHandle; resume?: PiecesState } = {}) {
    this.engine = options.engine ?? null;
    this.ownsEngine = !options.engine;
    this.datasetName = target.datasetName.trim() || "Sensor recording";
    this.session = options.resume?.session ?? target.session;
    // A recording picked up after a crash begins with what was already published counted as written.
    this.written = this.published = options.resume?.publishedRows ?? 0;
  }

  get progress(): PiecesProgress {
    return { writtenRows: this.written, publishedRows: this.published, pieces: this.piecesWritten, datasetId: this.datasetId, busy: this.working > 0 };
  }

  /** What to keep with the safekeeping copy after a publish, or null before there is a dataset. */
  get state(): PiecesState | null {
    return this.datasetId ? { datasetId: this.datasetId, session: this.session, publishedRows: this.published } : null;
  }

  /** Runs one thing at a time: a timer's piece and a person's Publish never overlap. */
  private serial<T>(work: () => Promise<T>): Promise<T> {
    this.working++;
    const run = this.queue.then(work, work);
    this.queue = run.catch(() => {}).finally(() => void this.working--);
    return run;
  }

  private async open(): Promise<void> {
    if (this.opened) return;
    const { projectId } = this.target;
    await ensureDatasetStoreLoaded(projectId);
    if (!this.engine) {
      try {
        this.engine = await createEngine();
      } catch (error) {
        throw new Error(`The data engine could not start, and a long recording is written through it. ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    const store = useDatasetStore.getState();
    const resume = this.options.resume;
    const existingId = resume?.datasetId ?? this.target.appendToDatasetId;
    if (existingId) {
      const dataset = store.datasets[existingId];
      if (!dataset || dataset.deletedAt) throw new Error(resume ? "The dataset this recording was being written into is no longer in the project, so it cannot be continued." : "The dataset to add to is no longer in this project.");
      this.datasetId = dataset.id;
      this.datasetName = dataset.name;
      this.appended = true;
      if (resume) this.lastVersionId = dataset.currentVersionId;
      const version = store.versions[dataset.currentVersionId];
      const asset = version?.primaryAssetPath ? await store.getAsset(version.treeId, version.primaryAssetPath) : undefined;
      if (asset && isPartitionManifestAsset(asset)) {
        const manifest = await readManifest(projectId, asset);
        this.partitions = [...manifest.partitions];
        for (const c of manifest.columns) this.columns.set(c.name, c.type);
        if (!resume) this.session = await this.freeSession(manifest);
      } else if (version && (version.stats.rowCount ?? 0) > 0) {
        // A table written whole becomes the first piece, once, so that pieces can be added to it.
        if ((version.stats.rowCount ?? 0) + 1 > MAX_APPEND_ROWS) throw new Error(`The dataset already holds ${(version.stats.rowCount ?? 0).toLocaleString()} samples. Save this recording as a new dataset instead.`);
        const loaded = await loadVersionFrame({
          projectId,
          ref: { kind: "Dataset", projectId, assetId: dataset.id, versionId: dataset.currentVersionId },
          engine: this.engine,
          tableName: `pieces-existing-${Date.now()}`,
          label: `The dataset "${dataset.name}"`,
        });
        if (!loaded.ok) throw new Error(loaded.message);
        this.session = uniqueSessionName(loaded.df, this.session);
        await this.addPiece(loaded.df);
        this.piecesWritten = 0;
      }
    }
    this.opened = true;
  }

  /** A session name not already in a partitioned table. */
  private async freeSession(manifest: PartitionManifest): Promise<string> {
    if (manifest.partitions.length === 0 || !this.engine) return this.session;
    const name = `pieces-sessions-${Date.now()}`;
    try {
      const sql = await registerPartitions(this.target.projectId, manifest, this.engine, name);
      const result = await this.engine.query(`SELECT DISTINCT "${SESSION_COLUMN}" FROM ${sql}`);
      const used = new Set(result.rows.map((r) => String(r[0])));
      if (!used.has(this.session)) return this.session;
      for (let i = 2; ; i++) if (!used.has(`${this.session} (${i})`)) return `${this.session} (${i})`;
    } catch {
      return this.session;
    } finally {
      await dropPartitions(this.engine, name, manifest.partitions.length);
    }
  }

  private async addPiece(df: DataFrame): Promise<void> {
    const engine = this.engine!;
    const parquet = await dataFrameToParquet(engine, df);
    const stored = await putBlob(this.target.projectId, new File([new Uint8Array(parquet.bytes)], "piece.parquet", { type: "application/vnd.apache.parquet" }));
    const key = String(this.partitions.length + 1).padStart(6, "0");
    this.partitions.push({ key, path: partitionFilePath(key), rowCount: df.rowCount, bytes: stored.size, hash: stored.hash });
    for (const c of df.columns) if (!this.columns.has(c.name)) this.columns.set(c.name, SQL_TYPE[c.type] ?? "VARCHAR");
    this.piecesWritten++;
  }

  /** Writes the samples held and not yet written as one more piece. Returns how many. */
  private async writeHeld(recording: Recording): Promise<number> {
    const snap = recording.snapshot();
    const first = snap.firstRow ?? 0;
    // Samples before the first one held are gone: they were written before they were let go.
    const from = Math.max(this.written, first);
    const startIndex = from - first;
    const rows = snap.rows - startIndex;
    if (rows <= 0) return 0;
    await this.addPiece(
      recordingToDataFrame(
        {
          ...snap,
          rows,
          firstRow: from,
          t: snap.t.subarray(startIndex),
          received: snap.received.subarray(startIndex),
          labelIdx: snap.labelIdx.subarray(startIndex),
          markerIdx: snap.markerIdx.subarray(startIndex),
          channels: snap.channels.map((c) => ({ name: c.name, data: c.data.subarray(startIndex) })),
        },
        this.session,
      ),
    );
    this.written = from + rows;
    return rows;
  }

  /** Writes the samples held and not yet written as one more piece (not yet part of any version). Returns how many. */
  writePiece(recording: Recording): Promise<number> {
    return this.serial(async () => {
      await this.open();
      return this.writeHeld(recording);
    });
  }

  /**
   * Makes what is written the dataset's newest version, writing what is waiting first. Null when there is nothing new to publish. The first version of a new recording makes the dataset.
   * `final` also keeps a profile of the table with the version, so Data Hub opens it without computing one.
   */
  publish(recording: Recording, options: { final?: boolean } = {}): Promise<SavedRecording | null> {
    return this.serial(async () => {
      await this.open();
      await this.writeHeld(recording);
      if (this.partitions.length === 0) return null;
      if (this.lastVersionId && this.written === this.published) return options.final ? this.result() : null;
      const manifest: PartitionManifest = {
        kind: MANIFEST_KIND,
        version: 1,
        partitionColumn: null,
        columns: [...this.columns].map(([name, type]) => ({ name, type })),
        partitions: [...this.partitions],
      };
      const label = describeRecording(recording, this.session, this.written);
      if (!this.datasetId) {
        const stored = await putBlob(this.target.projectId, new File([serializeManifest(manifest)], "manifest.json", { type: "application/json" }));
        const assets = partitionedAssets(manifest, stored);
        const dataset = await useDatasetStore.getState().addDataset({
          name: this.datasetName,
          kind: "tabular",
          origin: "data_hub",
          tags: [SENSOR_DATASET_TAG],
          initialVersion: {
            createdBy: "import",
            assets,
            primaryAssetPath: assets[0].path,
            stats: { fileCount: assets.length, totalBytes: manifestBytes(manifest) + stored.size, rowCount: manifestRowCount(manifest), columnCount: manifest.columns.length },
            label,
          },
        });
        this.datasetId = dataset.id;
        this.lastVersionId = dataset.currentVersionId;
      } else {
        const version = await publishPartitionedVersion({ projectId: this.target.projectId, datasetId: this.datasetId, manifest, createdBy: "import", label, engine: options.final ? this.engine ?? undefined : undefined });
        this.lastVersionId = version.id;
      }
      this.published = this.written;
      return this.result();
    });
  }

  private result(): SavedRecording {
    return {
      datasetId: this.datasetId!,
      versionId: this.lastVersionId!,
      datasetName: this.datasetName,
      session: this.session,
      rows: this.written,
      totalRows: this.partitions.reduce((sum, p) => sum + p.rowCount, 0),
      appended: this.appended,
    };
  }

  /** The end of the recording: the last samples are written and the final version published. */
  async finish(recording: Recording): Promise<SavedRecording> {
    const saved = await this.publish(recording, { final: true });
    await this.close();
    if (!saved) throw new Error("Nothing was recorded, so there is nothing to save.");
    return saved;
  }

  /** Lets go of the engine, if this made it. Pieces already written are not touched. */
  async close(): Promise<void> {
    await this.queue.catch(() => {});
    if (this.ownsEngine && this.engine) await this.engine.close().catch(() => {});
    this.engine = this.ownsEngine ? null : this.engine;
  }
}
