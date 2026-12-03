// Saving a recording into the project: a new dataset, or a new session added under the ones a dataset already holds. The table is
// written as typed Parquet through the data engine, so channels stay numbers and `t` stays a time axis.

import { createEngine } from "@/lib/dataHub/engine";
import type { EngineHandle } from "@/lib/dataHub/engine/types";
import { useDatasetStore } from "@/lib/dataHub/store/datasetStore";
import { ensureDatasetStoreLoaded } from "@/lib/pipelines/assets/ensureDatasetStoreLoaded";
import { buildDataFrameVersionInput } from "@/lib/pipelines/assets/publishDataFrameAsVersion";
import { loadVersionFrame } from "@/lib/pipelines/assets/loadVersionFrame";
import type { Recording } from "./recording";
import { SENSOR_DATASET_TAG, appendFrames, recordingToDataFrame, uniqueSessionName } from "./recordingFrame";

/** The most rows a dataset may hold when a session is added to it: the table is rebuilt in memory to write the next version. */
export const MAX_APPEND_ROWS = 2_000_000;

export interface SavedRecording {
  datasetId: string;
  versionId: string;
  datasetName: string;
  /** The session name actually used (made unique when adding to a dataset). */
  session: string;
  rows: number;
  totalRows: number;
  appended: boolean;
  /** How many sessions were saved, when more than one board went into the table. */
  sessionCount?: number;
  /** Further datasets written by the same recording (a long recording of several boards writes one for each). */
  otherDatasets?: string[];
}

/** The note a version of a recording carries: its name, how many samples, the rate and the lines left out. */
export function describeRecording(recording: Recording, session: string, rows: number): string {
  const stats = recording.stats();
  const rate = stats.sampleRateHz ? ` at ${Number(stats.sampleRateHz.toPrecision(4))} Hz` : "";
  const bad = recording.parseErrors > 0 ? ` · ${recording.parseErrors} unreadable line${recording.parseErrors === 1 ? "" : "s"} left out` : "";
  return `Recording "${session}" · ${rows.toLocaleString()} samples${rate}${bad}`;
}

export async function saveRecordingAsDataset(input: {
  projectId: string;
  recording: Recording;
  /** The name of a new dataset. Ignored when adding to an existing one. */
  datasetName: string;
  /** Add the recording as a new session to this dataset instead of making a new one. */
  appendToDatasetId?: string;
  /** The recordings of other boards made at the same time: each is one more session in the same table. */
  others?: Recording[];
}): Promise<SavedRecording> {
  const { projectId, recording } = input;
  const all = [recording, ...(input.others ?? [])];
  const totalNew = all.reduce((sum, r) => sum + r.snapshot().rows, 0);
  const label = (session: string, rows: number) => (all.length > 1 ? `Recording of ${all.length} boards · ${rows.toLocaleString()} samples` : describeRecording(recording, session, rows));
  if (recording.rowCount === 0) throw new Error("Nothing was recorded, so there is nothing to save.");
  await ensureDatasetStoreLoaded(projectId);
  const store = useDatasetStore.getState();
  let engine: EngineHandle | undefined;
  try {
    engine = await createEngine();
  } catch {
    engine = undefined; // the table is then written as CSV and its types guessed on reading
  }
  try {
    if (input.appendToDatasetId) {
      const dataset = store.datasets[input.appendToDatasetId];
      if (!dataset) throw new Error("The dataset to add to is no longer in this project.");
      const current = store.versions[dataset.currentVersionId];
      const rowsBefore = current?.stats.rowCount ?? 0;
      if (rowsBefore + totalNew > MAX_APPEND_ROWS) throw new Error(`The dataset would hold more than ${MAX_APPEND_ROWS.toLocaleString()} samples. Save this recording as a new dataset instead.`);
      if (!engine) throw new Error("The data engine could not start, so the earlier sessions cannot be read. Save this recording as a new dataset instead.");
      const loaded = await loadVersionFrame({
        projectId,
        ref: { kind: "Dataset", projectId, assetId: dataset.id, versionId: dataset.currentVersionId },
        engine,
        tableName: `recording-append-${Date.now()}`,
        label: `The dataset "${dataset.name}"`,
      });
      if (!loaded.ok) throw new Error(loaded.message);
      let merged = loaded.df;
      const sessions: string[] = [];
      for (const one of all) {
        const session = uniqueSessionName(merged, one.session);
        sessions.push(session);
        merged = appendFrames(merged, recordingToDataFrame(one.snapshot(), session));
      }
      const versionInput = await buildDataFrameVersionInput({ projectId, df: merged, createdBy: "import", label: label(sessions[0], totalNew), engine });
      const version = await store.addVersion(dataset.id, versionInput);
      return { datasetId: dataset.id, versionId: version.id, datasetName: dataset.name, session: sessions.join(", "), rows: totalNew, totalRows: merged.rowCount, appended: true, ...(sessions.length > 1 ? { sessionCount: sessions.length } : {}) };
    }
    let df = recordingToDataFrame(recording.snapshot(), recording.session);
    const sessions = [recording.session];
    for (const one of input.others ?? []) {
      const session = uniqueSessionName(df, one.session);
      sessions.push(session);
      df = appendFrames(df, recordingToDataFrame(one.snapshot(), session));
    }
    const versionInput = await buildDataFrameVersionInput({ projectId, df, createdBy: "import", label: label(recording.session, totalNew), engine });
    const name = input.datasetName.trim() || "Sensor recording";
    const dataset = await store.addDataset({ name, kind: "tabular", origin: "data_hub", tags: [SENSOR_DATASET_TAG], initialVersion: versionInput });
    return { datasetId: dataset.id, versionId: dataset.currentVersionId, datasetName: name, session: sessions.join(", "), rows: totalNew, totalRows: totalNew, appended: false, ...(sessions.length > 1 ? { sessionCount: sessions.length } : {}) };
  } finally {
    await engine?.close().catch(() => {});
  }
}
