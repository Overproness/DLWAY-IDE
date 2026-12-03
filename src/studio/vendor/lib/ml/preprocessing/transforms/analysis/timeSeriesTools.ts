// Time-series tools as Transform steps: Resample (aggregate to a period and fill the periods that have no rows), Difference, Autocorrelation, Decompose (STL, or classical), Detect Change Points, and Event Paths (the page
// paths of a session as transitions, the data of a Sankey diagram). KNIME's Timestamp Alignment / Lag Column / Seasonality / Time Series Analysis nodes, Tableau's densification, Power BI's anomaly detection, Alteryx's TS tools.

import type { CellValue, Column, ColumnType, DataFrame, Transform, TransformResult } from "../../types";
import { registerTransform } from "../../registry";
import { computeAggregation, aggregationType } from "../aggregate/aggregateGroupBy";
import { readDate } from "../datetime/extractDateParts";
import { acf, binarySegmentation, classicalDecompose, difference, pacf, pelt, stl } from "../../../timeSeries";

type Params = Record<string, unknown>;

const DAY = 86_400_000;
const names = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x !== "") : typeof v === "string" && v !== "" ? [v] : []);
const text = (v: unknown, fallback = ""): string => (typeof v === "string" ? v : v === undefined || v === null ? fallback : String(v));
const numberOr = (v: unknown, fallback: number): number => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : fallback);
const first = (v: unknown): string => (Array.isArray(v) ? text(v[0]) : text(v));

function find(df: DataFrame, name: string, what: string): Column {
  const c = df.columns.find((x) => x.name === name);
  if (!c) throw new Error(name === "" ? `Pick the ${what} column.` : `There is no column "${name}".`);
  return c;
}

function stateless(def: { id: string; name: string; description: string; paramsSchema: Transform["paramsSchema"]; validateParams?: (p: Params) => string | null; transform: (df: DataFrame, p: Params) => TransformResult }): void {
  const tool: Transform<Params, Record<string, never>> = {
    id: def.id,
    name: def.name,
    category: "timeseries",
    priority: 8,
    description: def.description,
    workerRequired: false,
    trainingOnly: false,
    paramsSchema: def.paramsSchema,
    ...(def.validateParams ? { validateParams: def.validateParams } : {}),
    fit: () => ({}),
    transform: (df, params) => def.transform(df, params),
    fitTransform(df, params) {
      return { result: this.transform(df, params, {}), state: {} };
    },
  };
  registerTransform(tool);
}

const iso = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/** The start (UTC midnight) of the period a moment falls in. */
function periodStart(ms: number, period: string, weekStartsOn: number): number {
  const d = new Date(ms);
  const day = Math.floor(ms / DAY) * DAY;
  switch (period) {
    case "week": {
      const wd = new Date(day).getUTCDay();
      return day - ((wd - weekStartsOn + 7) % 7) * DAY;
    }
    case "month":
      return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
    case "quarter":
      return Date.UTC(d.getUTCFullYear(), Math.floor(d.getUTCMonth() / 3) * 3, 1);
    case "year":
      return Date.UTC(d.getUTCFullYear(), 0, 1);
    default:
      return day;
  }
}

function nextPeriod(ms: number, period: string): number {
  const d = new Date(ms);
  switch (period) {
    case "week":
      return ms + 7 * DAY;
    case "month":
      return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
    case "quarter":
      return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 3, 1);
    case "year":
      return Date.UTC(d.getUTCFullYear() + 1, 0, 1);
    default:
      return ms + DAY;
  }
}

// ---- Resample -------------------------------------------------------------------------------------------------------------------------------------

stateless({
  id: "resample-series",
  name: "Resample (to a period)",
  description: "Aggregate rows to a day, week, month, quarter or year, and add the periods that have no rows (with nothing, 0, the previous value, the next, or a straight line between), so the series has no gaps.",
  paramsSchema: {
    properties: {
      dateColumn: { type: "columns", label: "Date column", columnRole: "input", minColumns: 1, maxColumns: 1 },
      period: { type: "select", label: "To", enum: ["day", "week", "month", "quarter", "year"], default: "month", options: [{ value: "day", label: "Day" }, { value: "week", label: "Week" }, { value: "month", label: "Month" }, { value: "quarter", label: "Quarter" }, { value: "year", label: "Year" }] },
      weekStartsOn: { type: "select", label: "A week starts on", enum: ["1", "0"], default: "1", options: [{ value: "1", label: "Monday" }, { value: "0", label: "Sunday" }], visibleWhen: { field: "period", in: ["week"] } },
      aggregations: { type: "aggregations", label: "Aggregations", default: [], required: true },
      groupByColumns: { type: "multiselect", label: "Resample each of these separately (optional)", default: [], columnRole: "input" },
      fill: { type: "select", label: "A period with no rows gets", enum: ["none", "zero", "previous", "next", "linear"], default: "none", options: [{ value: "none", label: "Empty (the period is added)" }, { value: "zero", label: "0" }, { value: "previous", label: "The previous period's value" }, { value: "next", label: "The next period's value" }, { value: "linear", label: "A straight line between its neighbours" }, ] },
      periodColumn: { type: "string", label: "Name of the period column", default: "period", allowNewColumn: true },
    },
    required: ["dateColumn", "aggregations"],
  },
  validateParams: (p) => (first(p.dateColumn) ? (Array.isArray(p.aggregations) && p.aggregations.length ? null : "Add at least one aggregation.") : "Pick the date column."),
  transform(df, p) {
    const dateCol = find(df, first(p.dateColumn), "date");
    const period = text(p.period, "month");
    const weekStart = Number(text(p.weekStartsOn, "1"));
    const aggs = (p.aggregations as { column: string; function: Parameters<typeof computeAggregation>[1]; outputName: string; arg?: number | string }[]) ?? [];
    const groupNames = names(p.groupByColumns);
    const groupCols = groupNames.map((n) => find(df, n, "group"));
    const aggCols = aggs.map((a) => find(df, a.column, "value"));
    const fill = text(p.fill, "none");
    const periodName = text(p.periodColumn, "period") || "period";

    const groups = new Map<string, { key: CellValue[]; rows: Map<number, number[]> }>();
    let unread = 0;
    for (let i = 0; i < df.rowCount; i++) {
      const ms = readDate(dateCol.values[i], dateCol.type === "datetime");
      if (ms === null) {
        unread++;
        continue;
      }
      const key = groupCols.map((c) => c.values[i]);
      const id = JSON.stringify(key);
      let g = groups.get(id);
      if (!g) groups.set(id, (g = { key, rows: new Map() }));
      const start = periodStart(ms, period, weekStart);
      g.rows.set(start, [...(g.rows.get(start) ?? []), i]);
    }
    const outRows: { key: CellValue[]; start: number; values: (CellValue | undefined)[] }[] = [];
    let added = 0;
    for (const g of groups.values()) {
      const starts = [...g.rows.keys()].sort((a, b) => a - b);
      if (starts.length === 0) continue;
      const all: number[] = [];
      for (let s = starts[0]; s <= starts[starts.length - 1]; s = nextPeriod(s, period)) all.push(s);
      const rowsOf: (CellValue[] | null)[] = all.map((s) => {
        const idx = g.rows.get(s);
        return idx ? aggs.map((a, k) => computeAggregation(idx.map((i) => aggCols[k].values[i]), a.function, a.arg)) : null;
      });
      // Fill the periods with no rows, for each aggregate that is a number, from the periods that have rows.
      const observed = all.map((s) => g.rows.has(s));
      const filled = rowsOf.map((r) => r ?? (aggs.map(() => null) as CellValue[]));
      aggs.forEach((a, k) => {
        const numeric = aggregationType(a.function, aggCols[k].type) !== "string";
        if (!numeric || fill === "none") return;
        all.forEach((_, m) => {
          if (observed[m]) return;
          let before = -1;
          let after = -1;
          for (let q = m - 1; q >= 0; q--) if (observed[q]) { before = q; break; }
          for (let q = m + 1; q < all.length; q++) if (observed[q]) { after = q; break; }
          if (fill === "zero") filled[m][k] = 0;
          else if (fill === "previous") filled[m][k] = before >= 0 ? (rowsOf[before] as CellValue[])[k] : null;
          else if (fill === "next") filled[m][k] = after >= 0 ? (rowsOf[after] as CellValue[])[k] : null;
          else if (fill === "linear" && before >= 0 && after >= 0) {
            const lo = (rowsOf[before] as CellValue[])[k];
            const hi = (rowsOf[after] as CellValue[])[k];
            if (typeof lo === "number" && typeof hi === "number") filled[m][k] = lo + ((hi - lo) * (m - before)) / (after - before);
          }
        });
      });
      all.forEach((s, m) => {
        if (!g.rows.has(s)) added++;
        outRows.push({ key: g.key, start: s, values: filled[m] });
      });
    }
    outRows.sort((a, b) => (JSON.stringify(a.key) < JSON.stringify(b.key) ? -1 : JSON.stringify(a.key) > JSON.stringify(b.key) ? 1 : a.start - b.start));
    const columns: Column[] = [
      ...groupCols.map((c, k) => ({ name: c.name, type: c.type, values: outRows.map((r) => r.key[k]) })),
      { name: periodName, type: "string" as ColumnType, values: outRows.map((r) => iso(r.start)) },
      ...aggs.map((a, k) => ({ name: a.outputName, type: aggregationType(a.function, aggCols[k].type), values: outRows.map((r) => (r.values[k] === undefined ? null : r.values[k])) as CellValue[] })),
    ];
    return { df: { rowCount: outRows.length, columns }, diagnostics: [`${df.rowCount - unread} rows in ${outRows.length - added} ${period}${outRows.length - added === 1 ? "" : "s"}${added ? `, ${added} empty ${period}${added === 1 ? "" : "s"} added` : ""}`, ...(unread ? [`${unread} row${unread === 1 ? "" : "s"} with no readable date left out`] : [])] };
  },
});

// ---- Difference -----------------------------------------------------------------------------------------------------------------------------------

stateless({
  id: "difference-series",
  name: "Difference",
  description: "Subtract the previous value (or the value one season earlier) from each value, once or several times: what a series changed by, with its trend and its seasonal pattern taken out.",
  paramsSchema: {
    properties: {
      columns: { type: "multiselect", label: "Columns (empty = all numeric)", default: [], columnRole: "input", acceptedColumnTypes: ["float64", "int64"] },
      order: { type: "number", label: "Times to difference", minimum: 1, maximum: 3, default: 1 },
      seasonalPeriod: { type: "number", label: "Also take away the value one season earlier (rows per season; 0 = no)", minimum: 0, default: 0 },
      suffix: { type: "string", label: "Name ending", default: "_diff", allowNewColumn: true },
    },
  },
  transform(df, p) {
    const cols = names(p.columns).length ? names(p.columns).map((n) => find(df, n, "numeric")) : df.columns.filter((c) => c.type === "float64" || c.type === "int64");
    const order = Math.max(1, Math.min(3, Math.trunc(numberOr(p.order, 1))));
    const seasonal = Math.max(0, Math.trunc(numberOr(p.seasonalPeriod, 0)));
    const suffix = text(p.suffix, "_diff");
    const added = cols.map((c) => ({ name: `${c.name}${suffix}`, type: "float64" as ColumnType, values: difference(c.values.map((v) => (typeof v === "number" ? v : null)), order, seasonal) as CellValue[] }));
    const taken = new Set(added.map((a) => a.name));
    return { df: { ...df, columns: [...df.columns.filter((c) => !taken.has(c.name)), ...added] }, diagnostics: [`Differenced ${cols.length} column${cols.length === 1 ? "" : "s"} ${order} time${order === 1 ? "" : "s"}${seasonal ? ` and by season (${seasonal})` : ""}: the first ${order + seasonal} values are empty (rows must be in time order)`] };
  },
});

// ---- Autocorrelation ----------------------------------------------------------------------------------------------------------------------------

stateless({
  id: "autocorrelation",
  name: "Autocorrelation (ACF and PACF)",
  description: "How much each value of a series says about the values some steps later: the autocorrelation and partial autocorrelation at each lag, with the band outside which a correlation is more than chance. Replaces the table with those.",
  paramsSchema: {
    properties: {
      column: { type: "columns", label: "Series (rows in time order)", columnRole: "input", minColumns: 1, maxColumns: 1, acceptedColumnTypes: ["float64", "int64"] },
      lags: { type: "number", label: "Number of lags", minimum: 1, default: 20 },
    },
    required: ["column"],
  },
  validateParams: (p) => (first(p.column) ? null : "Pick the column with the series."),
  transform(df, p) {
    const col = find(df, first(p.column), "series");
    const x = col.values.filter((v): v is number => typeof v === "number" && !Number.isNaN(v));
    if (x.length < 4) throw new Error("A series needs at least 4 values.");
    const nlags = Math.min(Math.max(1, Math.trunc(numberOr(p.lags, 20))), Math.floor(x.length / 2) - 1, x.length - 2);
    const a = acf(x, nlags);
    const pa = pacf(x, nlags);
    const band = 1.96 / Math.sqrt(x.length);
    return {
      df: {
        rowCount: nlags + 1,
        columns: [
          { name: "lag", type: "int64", values: a.map((_, k) => k) },
          { name: "acf", type: "float64", values: a },
          { name: "pacf", type: "float64", values: pa },
          { name: "band", type: "float64", values: a.map(() => band) },
          { name: "acf_significant", type: "boolean", values: a.map((v, k) => k > 0 && Math.abs(v) > band) },
          { name: "pacf_significant", type: "boolean", values: pa.map((v, k) => k > 0 && Math.abs(v) > band) },
        ],
      },
      diagnostics: [`${x.length} values, ${nlags} lags, band ±${band.toFixed(4)} (1.96/√n)`],
    };
  },
});

// ---- Decompose ----------------------------------------------------------------------------------------------------------------------------------

stateless({
  id: "decompose-series",
  name: "Decompose (trend, season, remainder)",
  description: "Split a series into its trend, its repeating seasonal pattern and what is left: STL (robust to outliers, any season length) or the classical moving-average method (additive or multiplicative).",
  paramsSchema: {
    properties: {
      column: { type: "columns", label: "Series (rows in time order)", columnRole: "input", minColumns: 1, maxColumns: 1, acceptedColumnTypes: ["float64", "int64"] },
      method: { type: "select", label: "Method", enum: ["stl", "classical", "classical-multiplicative"], default: "stl", options: [{ value: "stl", label: "STL (LOESS)" }, { value: "classical", label: "Classical, additive" }, { value: "classical-multiplicative", label: "Classical, multiplicative" }] },
      period: { type: "number", label: "Rows in one season (7 for daily data with a weekly pattern, 12 for monthly with a yearly one)", minimum: 2, default: 7 },
      robust: { type: "boolean", label: "Down-weight outliers (STL)", default: false, visibleWhen: { field: "method", in: ["stl"] } },
      seasonalWindow: { type: "number", label: "How fast the seasonal pattern may change (odd number of seasons, STL; larger = steadier)", minimum: 3, default: 7, visibleWhen: { field: "method", in: ["stl"] } },
    },
    required: ["column", "period"],
  },
  validateParams: (p) => (first(p.column) ? (numberOr(p.period, 7) >= 2 ? null : "A season is at least 2 rows.") : "Pick the column with the series."),
  transform(df, p) {
    const col = find(df, first(p.column), "series");
    const y = col.values.map((v) => (typeof v === "number" && !Number.isNaN(v) ? v : null));
    if (y.some((v) => v === null)) throw new Error("The series has empty values: fill them first (interpolate or resample).");
    const values = y as number[];
    const period = Math.trunc(numberOr(p.period, 7));
    const method = text(p.method, "stl");
    let trend: (number | null)[];
    let seasonal: number[];
    let remainder: (number | null)[];
    if (method === "stl") {
      const r = stl(values, { period, robust: p.robust === true, seasonal: Math.trunc(numberOr(p.seasonalWindow, 7)) });
      trend = r.trend;
      seasonal = r.seasonal;
      remainder = r.remainder;
    } else {
      const r = classicalDecompose(values, period, method === "classical-multiplicative");
      trend = r.trend;
      seasonal = r.seasonal;
      remainder = r.remainder;
    }
    const base = col.name;
    const added: Column[] = [
      { name: `${base}_trend`, type: "float64", values: trend },
      { name: `${base}_seasonal`, type: "float64", values: seasonal },
      { name: `${base}_remainder`, type: "float64", values: remainder },
    ];
    const names3 = new Set(added.map((a) => a.name));
    const rem = remainder.filter((v): v is number => v !== null);
    const sd = Math.sqrt(rem.reduce((s, v) => s + v * v, 0) / Math.max(1, rem.length));
    return { df: { ...df, columns: [...df.columns.filter((c) => !names3.has(c.name)), ...added] }, diagnostics: [`${method === "stl" ? "STL" : "Classical"} decomposition, season of ${period}: remainder typical size ${sd.toFixed(3)}`] };
  },
});

// ---- Change points ---------------------------------------------------------------------------------------------------------------------------------

stateless({
  id: "detect-changepoints",
  name: "Detect Change Points",
  description: "Find where the level of a series shifts. Adds the segment each row is in, the mean of that segment, and a flag on the first row after each change.",
  paramsSchema: {
    properties: {
      column: { type: "columns", label: "Series (rows in time order)", columnRole: "input", minColumns: 1, maxColumns: 1, acceptedColumnTypes: ["float64", "int64"] },
      method: { type: "select", label: "Method", enum: ["pelt", "binary"], default: "pelt", options: [{ value: "pelt", label: "PELT (exact; a shift must be worth the penalty)" }, { value: "binary", label: "Binary segmentation (a number of changes, or while a split is worth the penalty)" }] },
      penalty: { type: "number", label: "Penalty for each change (empty: 2·ln(n)·variance of the noise)", minimum: 0 },
      changes: { type: "number", label: "Number of changes to find (binary segmentation; 0 = by penalty)", minimum: 0, default: 0, visibleWhen: { field: "method", in: ["binary"] } },
      minSize: { type: "number", label: "Fewest rows in a segment", minimum: 2, default: 5 },
    },
    required: ["column"],
  },
  validateParams: (p) => (first(p.column) ? null : "Pick the column with the series."),
  transform(df, p) {
    const col = find(df, first(p.column), "series");
    const raw = col.values.map((v) => (typeof v === "number" && !Number.isNaN(v) ? v : null));
    if (raw.some((v) => v === null)) throw new Error("The series has empty values: fill them first (interpolate or resample).");
    const x = raw as number[];
    const n = x.length;
    const minSize = Math.max(2, Math.trunc(numberOr(p.minSize, 5)));
    // The noise level: the median absolute successive difference, scaled to a standard deviation (steps in the level hardly move it).
    const diffs = x.slice(1).map((v, i) => Math.abs(v - x[i])).sort((a, b) => a - b);
    const sigma = n > 2 ? (diffs[Math.floor(diffs.length / 2)] / 0.6745) / Math.SQRT2 : 0;
    const automatic = 2 * Math.log(n) * sigma * sigma;
    const penalty = p.penalty === undefined || p.penalty === null || p.penalty === "" ? automatic : numberOr(p.penalty, automatic);
    const method = text(p.method, "pelt");
    const changes = Math.trunc(numberOr(p.changes, 0));
    const ends = method === "pelt" ? pelt(x, penalty, minSize) : binarySegmentation(x, { changes: changes > 0 ? changes : undefined, penalty: changes > 0 ? undefined : penalty, minSize });
    const segment: number[] = [];
    const means: number[] = [];
    let start = 0;
    ends.forEach((end, k) => {
      const part = x.slice(start, end);
      const m = part.reduce((s, v) => s + v, 0) / (part.length || 1);
      for (let i = start; i < end; i++) {
        segment.push(k + 1);
        means.push(m);
      }
      start = end;
    });
    const flag = segment.map((s, i) => i > 0 && s !== segment[i - 1]);
    const base = col.name;
    const added: Column[] = [
      { name: `${base}_segment`, type: "int64", values: segment },
      { name: `${base}_segment_mean`, type: "float64", values: means },
      { name: `${base}_change_point`, type: "boolean", values: flag },
    ];
    const taken = new Set(added.map((a) => a.name));
    const at = flag.map((f, i) => (f ? i + 1 : 0)).filter(Boolean);
    return { df: { ...df, columns: [...df.columns.filter((c) => !taken.has(c.name)), ...added] }, diagnostics: [`${ends.length - 1} change${ends.length === 2 ? "" : "s"} found${at.length ? ` at rows ${at.join(", ")}` : ""} (penalty ${penalty.toFixed(3)})`] };
  },
});

// ---- Event paths ---------------------------------------------------------------------------------------------------------------------------------

stateless({
  id: "event-paths",
  name: "Event Paths (Sankey data)",
  description: "From a table of events (a session, a time, a page or action) to the paths people take: each step to the next with how many, or the most common whole paths. Replaces the table.",
  paramsSchema: {
    properties: {
      sessionColumn: { type: "columns", label: "Session or person", columnRole: "input", minColumns: 1, maxColumns: 1 },
      timeColumn: { type: "columns", label: "Time (or order)", columnRole: "input", minColumns: 1, maxColumns: 1 },
      eventColumn: { type: "columns", label: "Page or action", columnRole: "input", minColumns: 1, maxColumns: 1 },
      output: { type: "select", label: "Result", enum: ["transitions", "paths"], default: "transitions", options: [{ value: "transitions", label: "Each step to the next (step, from, to, count)" }, { value: "paths", label: "The most common whole paths" }] },
      maxSteps: { type: "number", label: "Follow up to this many steps", minimum: 2, default: 6 },
      collapseRepeats: { type: "boolean", label: "A page repeated straight after itself counts once", default: true },
      top: { type: "number", label: "Most common paths to keep", minimum: 1, default: 20, visibleWhen: { field: "output", in: ["paths"] } },
    },
    required: ["sessionColumn", "timeColumn", "eventColumn"],
  },
  validateParams: (p) => (first(p.sessionColumn) && first(p.timeColumn) && first(p.eventColumn) ? null : "Pick the session, time and page columns."),
  transform(df, p) {
    const session = find(df, first(p.sessionColumn), "session");
    const time = find(df, first(p.timeColumn), "time");
    const event = find(df, first(p.eventColumn), "page");
    const maxSteps = Math.max(2, Math.trunc(numberOr(p.maxSteps, 6)));
    const collapse = p.collapseRepeats !== false;
    const key = (v: CellValue, ms: number | null): number => (ms !== null ? ms : typeof v === "number" ? v : Number.NaN);
    const bySession = new Map<string, { t: number; i: number; e: string }[]>();
    for (let i = 0; i < df.rowCount; i++) {
      const s = session.values[i];
      const e = event.values[i];
      if (s === null || s === undefined || s === "" || e === null || e === undefined || e === "") continue;
      const t = key(time.values[i], readDate(time.values[i], time.type === "datetime"));
      const list = bySession.get(String(s)) ?? [];
      list.push({ t: Number.isNaN(t) ? i : t, i, e: String(e) });
      bySession.set(String(s), list);
    }
    const paths: string[][] = [];
    for (const list of bySession.values()) {
      list.sort((a, b) => a.t - b.t || a.i - b.i);
      const seq: string[] = [];
      for (const { e } of list) if (!collapse || seq[seq.length - 1] !== e) seq.push(e);
      paths.push(seq.slice(0, maxSteps));
    }
    if (text(p.output, "transitions") === "paths") {
      const counts = new Map<string, { path: string[]; n: number }>();
      for (const path of paths) {
        const k = path.join(" > ");
        const c = counts.get(k);
        if (c) c.n++;
        else counts.set(k, { path, n: 1 });
      }
      const top = [...counts.values()].sort((a, b) => b.n - a.n || (a.path.join() < b.path.join() ? -1 : 1)).slice(0, Math.max(1, Math.trunc(numberOr(p.top, 20))));
      return {
        df: {
          rowCount: top.length,
          columns: [
            { name: "path", type: "string", values: top.map((t) => t.path.join(" > ")) },
            { name: "steps", type: "int64", values: top.map((t) => t.path.length) },
            { name: "sessions", type: "int64", values: top.map((t) => t.n) },
            { name: "share", type: "float64", values: top.map((t) => t.n / paths.length) },
          ],
        },
        diagnostics: [`${paths.length} sessions, ${counts.size} different paths`],
      };
    }
    const moves = new Map<string, { step: number; from: string; to: string; n: number }>();
    const leaving = new Map<string, number>();
    for (const path of paths) {
      for (let k = 0; k < path.length - 1; k++) {
        const id = `${k + 1}\u0001${path[k]}\u0001${path[k + 1]}`;
        const m = moves.get(id);
        if (m) m.n++;
        else moves.set(id, { step: k + 1, from: path[k], to: path[k + 1], n: 1 });
        leaving.set(`${k + 1}\u0001${path[k]}`, (leaving.get(`${k + 1}\u0001${path[k]}`) ?? 0) + 1);
      }
    }
    const rows = [...moves.values()].sort((a, b) => a.step - b.step || b.n - a.n || (a.from + a.to < b.from + b.to ? -1 : 1));
    return {
      df: {
        rowCount: rows.length,
        columns: [
          { name: "step", type: "int64", values: rows.map((r) => r.step) },
          { name: "from", type: "string", values: rows.map((r) => r.from) },
          { name: "to", type: "string", values: rows.map((r) => r.to) },
          { name: "count", type: "int64", values: rows.map((r) => r.n) },
          { name: "share_of_from", type: "float64", values: rows.map((r) => r.n / (leaving.get(`${r.step}\u0001${r.from}`) as number)) },
        ],
      },
      diagnostics: [`${paths.length} sessions, ${rows.length} transitions`],
    };
  },
});

void registerTransform;
