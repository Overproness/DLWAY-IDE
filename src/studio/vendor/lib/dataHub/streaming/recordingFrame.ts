// A recording as a table: the columns a sensor dataset has, and how a new session is added under the sessions already there.
//
//   session   which recording a row belongs to (every signal step works inside one session, so a filter never runs across two)
//   seq       the sample's number within its session
//   t         seconds since the session began: the axis signal processing uses
//   received_at  the computer's clock when the line arrived
//   <channels>   one column of numbers per thing the board printed
//   label     what the student said was happening (only when labels were used)
//   marker    a note dropped at a moment (only when markers were used)

import type { CellValue, Column, DataFrame } from "@/lib/ml/preprocessing/types";
import type { RecordingColumns } from "./recording";

export const SENSOR_DATASET_TAG = "sensor-recording";
export const SESSION_COLUMN = "session";
export const TIME_COLUMN = "t";
export const LABEL_COLUMN = "label";

/** Names the recorder adds itself; everything else in the table is a channel. */
export const RECORDER_COLUMNS: readonly string[] = [SESSION_COLUMN, "seq", TIME_COLUMN, "received_at", LABEL_COLUMN, "marker"];

export function recordingToDataFrame(recording: RecordingColumns, session: string): DataFrame {
  const n = recording.rows;
  // A piece of a long recording starts partway: its samples keep their number in the whole session.
  const first = recording.firstRow ?? 0;
  const columns: Column[] = [];
  columns.push({ name: SESSION_COLUMN, type: "string", values: new Array<CellValue>(n).fill(session) });
  columns.push({ name: "seq", type: "int64", values: Array.from({ length: n }, (_, i) => first + i) });
  columns.push({ name: TIME_COLUMN, type: "float64", values: Array.from(recording.t, (v) => (Number.isFinite(v) ? v : null)) });
  const stamps = new Map<number, string>();
  columns.push({
    name: "received_at",
    type: "datetime",
    values: Array.from(recording.received, (ms) => {
      const key = Math.round(ms);
      let iso = stamps.get(key);
      if (iso === undefined) {
        iso = new Date(key).toISOString();
        stamps.set(key, iso);
      }
      return iso;
    }),
  });
  for (const channel of recording.channels) {
    columns.push({ name: channel.name, type: "float64", values: Array.from(channel.data, (v) => (Number.isFinite(v) ? v : null)) });
  }
  if (recording.labels.length > 1) {
    columns.push({ name: LABEL_COLUMN, type: "string", values: Array.from(recording.labelIdx, (i) => (i === 0 ? null : recording.labels[i])) });
  }
  if (recording.markers.length > 1) {
    columns.push({ name: "marker", type: "string", values: Array.from(recording.markerIdx, (i) => (i === 0 ? null : recording.markers[i])) });
  }
  return { columns, rowCount: n };
}

/** `later` added below `earlier`: the union of their columns, a column one of them lacks left empty for its rows. */
export function appendFrames(earlier: DataFrame, later: DataFrame): DataFrame {
  const names: string[] = [];
  for (const df of [earlier, later]) for (const c of df.columns) if (!names.includes(c.name)) names.push(c.name);
  const columns = names.map((name): Column => {
    const a = earlier.columns.find((c) => c.name === name);
    const b = later.columns.find((c) => c.name === name);
    const values: CellValue[] = [...(a ? a.values : new Array<CellValue>(earlier.rowCount).fill(null)), ...(b ? b.values : new Array<CellValue>(later.rowCount).fill(null))];
    return { name, type: a?.type ?? b!.type, values };
  });
  return { columns, rowCount: earlier.rowCount + later.rowCount };
}

/** A session name that is not already used in the table. */
export function uniqueSessionName(existing: DataFrame | null, wanted: string): string {
  const column = existing?.columns.find((c) => c.name === SESSION_COLUMN);
  if (!column) return wanted;
  const used = new Set(column.values.map((v) => String(v)));
  if (!used.has(wanted)) return wanted;
  for (let i = 2; ; i++) if (!used.has(`${wanted} (${i})`)) return `${wanted} (${i})`;
}

/** A default session name from the time, such as "2026-11-25 14:03". */
export function defaultSessionName(at: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${pad(at.getHours())}:${pad(at.getMinutes())}`;
}

/** The sessions in a table, in order, with their row counts. */
export function sessionsOf(df: DataFrame): { name: string; rows: number }[] {
  const column = df.columns.find((c) => c.name === SESSION_COLUMN);
  if (!column) return [];
  const order: string[] = [];
  const counts = new Map<string, number>();
  for (const v of column.values) {
    const key = v === null ? "" : String(v);
    if (!counts.has(key)) order.push(key);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return order.map((name) => ({ name, rows: counts.get(name)! }));
}
