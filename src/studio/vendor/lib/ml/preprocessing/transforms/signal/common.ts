// What every signal step shares. A sensor table has a `session` column (one value per recording), a `t` column (seconds) and one
// numeric column per channel. A step reads the sessions one at a time, in time order, so a filter never runs across two recordings;
// it takes the sample rate from the time column unless told one; and it writes its result next to the original channel (or over it).
// Missing values are bridged while the filter runs and put back afterwards, so nothing is invented.

import { estimateRate, fillGaps } from "@/lib/signal/resample";
import type { CellValue, Column, ColumnType, DataFrame, ParamsFieldSchema, ParamsSchema, Transform, TransformResult } from "../../types";
import { registerTransform } from "../../registry";

export type Params = Record<string, unknown>;

export const names = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x !== "") : typeof v === "string" && v !== "" ? [v] : []);
export const text = (v: unknown, fallback = ""): string => (typeof v === "string" ? v : v === undefined || v === null ? fallback : String(v));
export const numberOr = (v: unknown, fallback: number): number => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : fallback);
export const first = (v: unknown): string => (Array.isArray(v) ? text(v[0]) : text(v));
export const flag = (v: unknown, fallback = false): boolean => (typeof v === "boolean" ? v : fallback);

export const NUMERIC: ColumnType[] = ["float64", "int64"];

export interface SessionData {
  /** The session's name ("" when the table has no session column). */
  key: string;
  /** Row numbers of the session in the table, in time order. */
  rows: number[];
  /** Seconds since the session began, one per row above. */
  t: Float64Array;
  /** The time column's own value at the first row (0 for a recording), so a result can keep the original time axis. */
  t0: number;
  /** Samples per second: the given rate, or measured from `t`. null when it could not be worked out. */
  fs: number | null;
  /** Measured relative spread of the sample interval (0 = perfectly regular). */
  jitter: number;
}

export interface Prepared {
  sessions: SessionData[];
  /** The columns it chose, for the diagnostics. */
  sessionColumn: string | null;
  timeColumn: string | null;
  /** Sessions it could not use, with the reason. */
  skipped: string[];
}

function findColumn(df: DataFrame, name: string): Column | undefined {
  return df.columns.find((c) => c.name === name);
}

/** The numeric values of a column, missing as NaN. */
export function numericValues(column: Column): Float64Array {
  const out = new Float64Array(column.values.length);
  for (let i = 0; i < out.length; i++) {
    const v = column.values[i];
    out[i] = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : NaN;
  }
  return out;
}

function timeSeconds(column: Column): Float64Array {
  if (column.type !== "datetime") return numericValues(column);
  const out = new Float64Array(column.values.length);
  for (let i = 0; i < out.length; i++) {
    const v = column.values[i];
    const ms = typeof v === "number" ? v : typeof v === "string" ? Date.parse(v) : NaN;
    out[i] = ms / 1000;
  }
  return out;
}

export function describeRate(hz: number): string {
  return `${hz >= 100 ? hz.toFixed(0) : hz >= 10 ? hz.toFixed(1) : hz.toFixed(2)} Hz`;
}

/** Groups the rows into sessions in time order and settles each session's sample rate. Throws a plain message when the table has no usable time. */
export function prepare(df: DataFrame, p: Params, options: { needRate?: boolean } = {}): Prepared {
  const needRate = options.needRate ?? true;
  const sessionName = first(p.sessionColumn) || (findColumn(df, "session") ? "session" : "");
  const timeName = first(p.timeColumn) || (findColumn(df, "t") ? "t" : "");
  const sessionCol = sessionName ? findColumn(df, sessionName) : undefined;
  if (sessionName && !sessionCol) throw new Error(`There is no column "${sessionName}" for the sessions.`);
  const timeCol = timeName ? findColumn(df, timeName) : undefined;
  if (timeName && !timeCol) throw new Error(`There is no column "${timeName}" for the time.`);
  const givenRate = numberOr(p.sampleRateHz, 0);
  if (!timeCol && !(givenRate > 0)) throw new Error("There is no time column. Choose the column that holds the time in seconds, or give the sample rate in Hz.");
  const times = timeCol ? timeSeconds(timeCol) : null;

  const groups = new Map<string, number[]>();
  for (let i = 0; i < df.rowCount; i++) {
    if (times && !Number.isFinite(times[i])) continue;
    const key = sessionCol ? text(sessionCol.values[i]) : "";
    const list = groups.get(key);
    if (list) list.push(i);
    else groups.set(key, [i]);
  }
  const sessions: SessionData[] = [];
  const skipped: string[] = [];
  for (const [key, rows] of groups) {
    if (times) rows.sort((a, b) => times[a] - times[b] || a - b);
    const t = new Float64Array(rows.length);
    for (let k = 0; k < rows.length; k++) t[k] = times ? times[rows[k]] - times[rows[0]] : k / givenRate;
    let fs: number | null = givenRate > 0 ? givenRate : null;
    let jitter = 0;
    const est = rows.length >= 3 ? estimateRate(t) : null;
    if (est) jitter = est.jitter;
    // 49.99999999999996 Hz is 50 Hz: a rate worked out from timestamps carries rounding noise that would show in messages and cutoffs.
    if (fs === null && est) fs = Number(est.sampleRateHz.toPrecision(10));
    if (needRate && fs === null) {
      skipped.push(`${key || "the data"} (only ${rows.length} sample${rows.length === 1 ? "" : "s"}, too few to measure a rate)`);
      continue;
    }
    sessions.push({ key, rows, t, t0: times ? times[rows[0]] : 0, fs, jitter });
  }
  return { sessions, sessionColumn: sessionCol ? sessionName : null, timeColumn: timeCol ? timeName : null, skipped };
}

export function sessionNames(prepared: Prepared): string {
  const n = prepared.sessions.length;
  return n === 1 ? (prepared.sessions[0].key ? `session "${prepared.sessions[0].key}"` : "the recording") : `${n} sessions`;
}

/** The rate of the sessions for a sentence: "100 Hz", or "100–102 Hz" when they differ. */
export function rateSummary(prepared: Prepared): string {
  const rates = prepared.sessions.map((s) => s.fs).filter((v): v is number => v !== null);
  if (rates.length === 0) return "";
  const lo = Math.min(...rates);
  const hi = Math.max(...rates);
  return Math.abs(hi - lo) / hi < 0.005 ? describeRate(lo) : `${describeRate(lo)} to ${describeRate(hi)}`;
}

/** What one channel looks like inside one session, gaps bridged, plus which samples were missing. */
export interface ChannelSlice {
  x: Float64Array;
  missing: Uint8Array;
  /** How many samples were bridged. */
  bridged: number;
}

export function sliceChannel(values: Float64Array, session: SessionData): ChannelSlice {
  const raw = new Float64Array(session.rows.length);
  const missing = new Uint8Array(raw.length);
  for (let k = 0; k < raw.length; k++) {
    const v = values[session.rows[k]];
    raw[k] = v;
    if (!Number.isFinite(v)) missing[k] = 1;
  }
  const nan = Float64Array.from(raw, (v) => (Number.isFinite(v) ? v : NaN));
  // A channel with nothing in it stays all missing: there is nothing to bridge from.
  const { y, filled } = fillGaps(nan);
  return { x: y, missing, bridged: filled };
}

const asValue = (v: number): CellValue => (Number.isFinite(v) ? v : null);

export interface OutputPlan {
  replace: boolean;
  suffix: string;
}

export function outputPlan(p: Params, defaultSuffix: string): OutputPlan {
  return { replace: text(p.output, "new") === "replace", suffix: text(p.suffix, defaultSuffix) || defaultSuffix };
}

/** The name an output column gets, never the name of a column that is already there. */
export function outputName(df: DataFrame, source: string, plan: OutputPlan, taken: Set<string>): string {
  if (plan.replace) return source;
  let name = `${source}${plan.suffix}`;
  for (let i = 2; df.columns.some((c) => c.name === name) || taken.has(name); i++) name = `${source}${plan.suffix}_${i}`;
  taken.add(name);
  return name;
}

/** The table with a column added after its source (or replacing it). Rows outside any session get nothing. */
export function withColumn(df: DataFrame, source: string, name: string, values: CellValue[], type: ColumnType = "float64"): DataFrame {
  const columns = [...df.columns];
  const existing = columns.findIndex((c) => c.name === name);
  const column: Column = { name, type, values };
  if (existing >= 0) columns[existing] = column;
  else {
    const at = columns.findIndex((c) => c.name === source);
    columns.splice(at >= 0 ? at + 1 : columns.length, 0, column);
  }
  return { ...df, columns };
}

export const COMMON_PARAMS: Record<string, ParamsFieldSchema> = {
  columns: { type: "multiselect", label: "Channels", columnRole: "input", acceptedColumnTypes: NUMERIC, minColumns: 1, default: [], description: "The number columns to process, one for each thing the sensor measured (for example ax, ay and az). Each is processed on its own, one session at a time." },
  timeColumn: { type: "columns", label: "Time column (seconds)", columnRole: "input", acceptedColumnTypes: ["float64", "int64", "datetime"], maxColumns: 1, description: "The column that holds when each sample was taken, in seconds. A recording from the recorder has one called t, which is used when this is left empty." },
  sessionColumn: { type: "columns", label: "Session column", columnRole: "input", maxColumns: 1, advanced: true, description: "Rows with the same value here are one recording and are processed apart from the others. The recorder's session column is used when this is left empty." },
  sampleRateHz: { type: "number", label: "Sample rate (Hz, 0 = measure it)", minimum: 0, default: 0, advanced: true, description: "Samples per second. Leave at 0 to measure it from the time column, which is right for a recording; set it when the time column is missing or untrustworthy." },
};

export const OUTPUT_PARAMS = (defaultSuffix: string): Record<string, ParamsFieldSchema> => ({
  output: { type: "select", label: "Result", enum: ["new", "replace"], default: "new", options: [{ value: "new", label: "Add new columns (keep the original)" }, { value: "replace", label: "Replace the original columns" }], description: "Add the processed signal beside the original so you can compare them, or replace the original column." },
  suffix: { type: "string", label: "Added column ending", default: defaultSuffix, allowNewColumn: true, visibleWhen: { field: "output", in: ["new"] }, description: "Text added to each channel's name for the new column, such as ax_filtered." },
});

export interface ChannelStepDefinition {
  id: string;
  name: string;
  description: string;
  /** Settings of this step, after the common ones. */
  params: Record<string, ParamsFieldSchema>;
  required?: string[];
  defaultSuffix: string;
  /** What the step needs from the sample rate; false for steps that do not use it. */
  needsRate?: boolean;
  /** The step also marks samples (spikes, peaks) in a true / false column named channel + this ending. */
  flagSuffix?: string;
  /** The step makes no processed channel, only the marks (peaks). */
  flagsOnly?: boolean;
  validateParams?: (p: Params) => string | null;
  /** Checks the settings against the rate before any work is done; return a message to stop. */
  checkRate?: (p: Params, fs: number) => string | null;
  /** The processed channel (same length as the input) and/or the marks. Return `skip` to leave this session out, saying why. */
  process: (x: Float64Array, ctx: { fs: number; p: Params; session: SessionData }) => { y?: Float64Array; flags?: Uint8Array; skip?: string } | null;
  /** One sentence about what was done, without the channel and session counts. */
  summary: (p: Params) => string;
}

/** Registers a step that turns each channel of each session into a processed channel of the same length. */
export function registerChannelStep(def: ChannelStepDefinition): void {
  const tool: Transform<Params, Record<string, never>> = {
    id: def.id,
    name: def.name,
    category: "signal",
    priority: 8,
    description: def.description,
    workerRequired: false,
    trainingOnly: false,
    paramsSchema: { properties: { columns: COMMON_PARAMS.columns, ...def.params, ...(def.flagsOnly ? {} : OUTPUT_PARAMS(def.defaultSuffix)), timeColumn: COMMON_PARAMS.timeColumn, sessionColumn: COMMON_PARAMS.sessionColumn, sampleRateHz: COMMON_PARAMS.sampleRateHz }, required: ["columns", ...(def.required ?? [])] },
    validateParams: (p) => (names(p.columns).length === 0 ? "Pick at least one channel." : def.validateParams?.(p) ?? null),
    fit: () => ({}),
    transform(df, p): TransformResult {
      const channels = names(p.columns);
      const problem = this.validateParams?.(p);
      if (problem) throw new Error(problem);
      for (const name of channels) {
        const c = findColumn(df, name);
        if (!c) throw new Error(`There is no column "${name}".`);
      }
      const prepared = prepare(df, p, { needRate: def.needsRate !== false });
      if (prepared.sessions.length === 0) throw new Error(prepared.skipped.length ? `No session has enough samples: ${prepared.skipped.join("; ")}.` : "There are no rows with a time to process.");
      for (const s of prepared.sessions) {
        const bad = s.fs === null ? null : def.checkRate?.(p, s.fs);
        if (bad) throw new Error(bad);
      }
      const plan = outputPlan(p, def.defaultSuffix);
      const taken = new Set<string>();
      let out = df;
      const notes: string[] = [];
      let bridgedTotal = 0;
      let done = 0;
      for (const channel of channels) {
        const values = numericValues(findColumn(df, channel)!);
        const result: CellValue[] = plan.replace ? [...findColumn(df, channel)!.values] : new Array<CellValue>(df.rowCount).fill(null);
        const marks: CellValue[] = new Array<CellValue>(df.rowCount).fill(null);
        for (const session of prepared.sessions) {
          const slice = sliceChannel(values, session);
          if (slice.x.every((v) => Number.isNaN(v))) {
            notes.push(`${channel} has no values in ${session.key ? `session "${session.key}"` : "the recording"}`);
            continue;
          }
          const processed = def.process(slice.x, { fs: session.fs ?? 0, p, session });
          if (!processed || processed.skip) {
            if (processed?.skip) notes.push(`${session.key ? `Session "${session.key}"` : "The recording"}: ${processed.skip}`);
            continue;
          }
          bridgedTotal += slice.bridged;
          done++;
          for (let k = 0; k < session.rows.length; k++) {
            if (processed.y) result[session.rows[k]] = slice.missing[k] ? null : asValue(processed.y[k]);
            if (processed.flags) marks[session.rows[k]] = slice.missing[k] ? null : processed.flags[k] === 1;
          }
        }
        if (!def.flagsOnly) out = withColumn(out, channel, outputName(df, channel, plan, taken), result);
        if (def.flagSuffix) {
          const flagName = outputName(out, channel, { replace: false, suffix: def.flagSuffix }, taken);
          out = withColumn(out, channel, flagName, marks, "boolean");
        }
      }
      const diagnostics = [
        `${def.summary(p)}: ${channels.length} channel${channels.length === 1 ? "" : "s"}, ${sessionNames(prepared)}${rateSummary(prepared) ? ` at ${rateSummary(prepared)}` : ""}.`,
        ...(bridgedTotal > 0 ? [`${bridgedTotal} missing sample${bridgedTotal === 1 ? "" : "s"} were bridged while processing and left empty in the result.`] : []),
        ...(prepared.skipped.length ? [`Left out: ${prepared.skipped.join("; ")}.`] : []),
        ...notes,
      ];
      if (done === 0) diagnostics.push("Nothing could be processed. See the notes above.");
      return { df: out, diagnostics };
    },
    fitTransform(df, p) {
      return { result: this.transform(df, p, {}), state: {} };
    },
  };
  registerTransform(tool);
}

export type { ParamsSchema };
