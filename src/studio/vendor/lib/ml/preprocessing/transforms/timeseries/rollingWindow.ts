import type { Transform, DataFrame, TransformResult } from "../../types";
import { registerTransform } from "../../registry";
import { readDate } from "../datetime/extractDateParts";

type RollFn = "mean" | "sum" | "std" | "min" | "max" | "count" | "median";

interface Params {
  columns?: string[];
  window: number;
  fn: RollFn;
  minPeriods: number;
  /** "rows": the last `window` rows. "time": every row in the last `span` of time before this row's date (this row included), however many rows that is. */
  windowBy?: "rows" | "time";
  timeColumn?: string;
  span?: number;
  spanUnit?: "minutes" | "hours" | "days" | "weeks";
}
interface State { columns: string[]; window: number; fn: RollFn; minPeriods: number; windowBy: "rows" | "time"; timeColumn: string; span: number; spanUnit: "minutes" | "hours" | "days" | "weeks"; }

const UNIT_MS = { minutes: 60_000, hours: 3_600_000, days: 86_400_000, weeks: 604_800_000 };
const UNIT_LETTER = { minutes: "m", hours: "h", days: "d", weeks: "w" };

function summarize(buf: number[], fn: RollFn): number {
  if (fn === "sum") return buf.reduce((a, b) => a + b, 0);
  if (fn === "mean") return buf.reduce((a, b) => a + b, 0) / buf.length;
  if (fn === "min") return Math.min(...buf);
  if (fn === "max") return Math.max(...buf);
  if (fn === "count") return buf.length;
  if (fn === "median") {
    const sorted = [...buf].sort((a, b) => a - b);
    const mid = sorted.length >> 1;
    return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
  }
  const m = buf.reduce((a, b) => a + b, 0) / buf.length;
  return Math.sqrt(buf.reduce((a, b) => a + (b - m) ** 2, 0) / (buf.length - 1 || 1));
}

/** The window is the rows within `spanMs` before a row's time (the row itself counts, a row exactly `spanMs` earlier does not), as pandas' rolling("7D"). The rows are taken in time order whatever their order in the table. */
function rollingByTime(values: (number | string | boolean | null)[], times: (number | null)[], spanMs: number, fn: RollFn, minPeriods: number): (number | null)[] {
  const n = values.length;
  const out: (number | null)[] = new Array(n).fill(null);
  const order = times.map((t, i) => [t, i] as const).filter((x): x is readonly [number, number] => x[0] !== null).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let start = 0;
  for (let k = 0; k < order.length; k++) {
    const [t, i] = order[k];
    while (order[start][0] <= t - spanMs) start++;
    const buf: number[] = [];
    for (let m = start; m <= k; m++) {
      const v = values[order[m][1]];
      if (v !== null && typeof v === "number" && !Number.isNaN(v)) buf.push(v);
    }
    out[i] = buf.length < (minPeriods ?? 1) ? null : summarize(buf, fn);
  }
  return out;
}

function rollingAgg(values: (number | string | boolean | null)[], window: number, fn: RollFn, minPeriods: number): (number | null)[] {
  const n = values.length;
  const out: (number | null)[] = new Array(n).fill(null);
  const buf: number[] = [];

  for (let i = 0; i < n; i++) {
    const v = values[i];
    if (v != null && typeof v === "number" && !isNaN(v)) buf.push(v);
    if (buf.length > window) buf.shift();
    if (buf.length < (minPeriods ?? 1)) { out[i] = null; continue; }
    out[i] = summarize(buf, fn);
  }
  return out;
}

const rollingWindow: Transform<Params, State> = {
  id: "rolling-window",
  name: "Rolling Window Aggregations",
  category: "timeseries",
  priority: 9,
  description: "Apply mean, sum, min, max, median, count or std over a sliding window: the last N rows, or all the rows in the last 7 days (or any span of time) before each row.",
  workerRequired: false,
  trainingOnly: false,
  paramsSchema: {
    properties: {
      columns: { type: "multiselect", label: "Columns (empty = all numeric)", default: [], columnRole: "input", acceptedColumnTypes: ["float64", "int64"] },
      windowBy: { type: "select", label: "Window is", enum: ["rows", "time"], default: "rows", options: [{ value: "rows", label: "The last N rows" }, { value: "time", label: "A span of time (all the rows in it)" }] },
      window: { type: "number", label: "Window size (rows)", minimum: 2, default: 3, visibleWhen: { field: "windowBy", in: ["rows"] } },
      timeColumn: { type: "string", label: "Date column", default: "", visibleWhen: { field: "windowBy", in: ["time"] } },
      span: { type: "number", label: "Span", minimum: 0, default: 7, visibleWhen: { field: "windowBy", in: ["time"] } },
      spanUnit: { type: "select", label: "Span unit", enum: ["minutes", "hours", "days", "weeks"], default: "days", options: [{ value: "minutes", label: "Minutes" }, { value: "hours", label: "Hours" }, { value: "days", label: "Days" }, { value: "weeks", label: "Weeks" }], visibleWhen: { field: "windowBy", in: ["time"] } },
      fn: { type: "select", label: "Aggregation function", enum: ["mean","sum","std","min","max","median","count"], default: "mean" },
      minPeriods: { type: "number", label: "Min observations in window", minimum: 1, default: 1 },
    },
    required: ["fn"],
  },

  fit(df: DataFrame, params: Params): State {
    const targets = params.columns?.length
      ? params.columns
      : df.columns.filter(c => c.type === "float64" || c.type === "int64").map(c => c.name);
    return { columns: targets, window: params.window ?? 3, fn: params.fn ?? "mean", minPeriods: params.minPeriods ?? 1, windowBy: params.windowBy === "time" ? "time" : "rows", timeColumn: params.timeColumn ?? "", span: params.span ?? 7, spanUnit: params.spanUnit ?? "days" };
  },

  transform(df: DataFrame, _params: Params, state: State): TransformResult {
    if (df.rowCount <= 1) {
      return { df, diagnostics: ["rolling-window is a no-op at inference for single-row input"] };
    }
    const { window, fn, minPeriods, columns } = state;
    const colSet = new Set(columns);
    const newCols = [...df.columns];

    if (state.windowBy === "time") {
      const timeCol = df.columns.find((c) => c.name === state.timeColumn);
      if (!timeCol) throw new Error(state.timeColumn ? `There is no column "${state.timeColumn}".` : "Pick the date column.");
      const times = timeCol.values.map((v) => readDate(v, timeCol.type === "datetime"));
      const unread = times.filter((t) => t === null).length;
      const spanMs = state.span * UNIT_MS[state.spanUnit];
      for (const col of df.columns) {
        if (!colSet.has(col.name) || col.name === state.timeColumn) continue;
        newCols.push({ name: `${col.name}_rolling_${state.span}${UNIT_LETTER[state.spanUnit]}_${fn}`, type: "float64", values: rollingByTime(col.values, times, spanMs, fn, minPeriods) });
      }
      return { df: { ...df, columns: newCols }, diagnostics: [`Rolling ${fn} over ${state.span} ${state.spanUnit} before each row`, ...(unread > 0 ? [`${unread} row${unread === 1 ? "" : "s"} with no readable date got nothing`] : [])] };
    }

    for (const col of df.columns) {
      if (!colSet.has(col.name)) continue;
      const rolled = rollingAgg(col.values, window, fn, minPeriods);
      newCols.push({ name: `${col.name}_rolling_${window}_${fn}`, type: "float64", values: rolled });
    }

    return { df: { ...df, columns: newCols }, diagnostics: [`Rolling ${fn} window=${window} for ${columns.length} column(s)`] };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },
};

registerTransform(rollingWindow);
export { rollingWindow };
