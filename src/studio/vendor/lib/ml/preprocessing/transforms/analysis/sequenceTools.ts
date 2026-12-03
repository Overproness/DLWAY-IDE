// Tools that read a table in order: the Lorenz curve and Gini coefficient of an amount (how unequally it is spread), the Kaplan–Meier survival curve of time to an event, and sessionization (a gap in time
// between a user's events starts a new session).

import type { CellValue, DataFrame } from "../../types";
import { toMs } from "../../../../formula/textDate";
import { toNumber } from "../../../../formula/values";
import { kaplanMeier, lorenz, medianSurvival } from "../../../../stats/survival";
import { column, find, isNumeric, names, num, numbers, present, stateless, table, text } from "./analysisTools";

const truthy = (v: CellValue): boolean | null => {
  if (v === null || v === "") return null;
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return v !== 0;
  const t = v.trim().toLowerCase();
  if (["true", "yes", "y", "1", "event", "died", "churned"].includes(t)) return true;
  if (["false", "no", "n", "0", "censored", "alive", "active"].includes(t)) return false;
  return null;
};

stateless({
  id: "lorenz-curve",
  name: "Lorenz Curve",
  description: "How unequally an amount is spread: the share held by the smallest 10%, 20%… of the rows (the Lorenz curve) and the Gini coefficient (0 is equal, near 1 is one row holds it all). Customers by sales, incomes, costs.",
  paramsSchema: {
    properties: {
      valueColumn: { type: "columns", label: "Amount", columnRole: "input", minColumns: 1, maxColumns: 1, acceptedColumnTypes: ["float64", "int64"] },
      output: { type: "select", label: "Result", enum: ["curve", "summary"], default: "curve", options: [{ value: "curve", label: "The curve", hint: "One row per row of the table, smallest first" }, { value: "summary", label: "Summary", hint: "One row: the Gini coefficient, the share of the top 10% and the bottom 50%" }] },
    },
  },
  validateParams: (p) => (names(p.valueColumn).length || text(p.valueColumn) ? null : "Pick the column that holds the amount."),
  transform(df, p) {
    const name = Array.isArray(p.valueColumn) ? text(p.valueColumn[0]) : text(p.valueColumn);
    const col = find(df, name);
    const xs = present(numbers(col));
    if (xs.some((x) => x < 0)) throw new Error("The Lorenz curve needs amounts that are not negative.");
    if (xs.length === 0) throw new Error("There are no numbers in the column.");
    const l = lorenz(xs);
    if (text(p.output, "curve") === "summary") {
      const sorted = [...xs].sort((a, b) => a - b);
      const total = sorted.reduce((a, b) => a + b, 0);
      const shareOf = (from: number, to: number): number => (total === 0 ? 0 : sorted.slice(Math.round(from * sorted.length), Math.round(to * sorted.length)).reduce((a, b) => a + b, 0) / total);
      return { df: table([column("rows", "int64", [xs.length]), column("total", "float64", [total]), column("gini", "float64", [l.gini]), column("top_10_share", "float64", [shareOf(0.9, 1)]), column("bottom_50_share", "float64", [shareOf(0, 0.5)])]), diagnostics: [`Gini ${l.gini.toFixed(4)}`] };
    }
    const sorted = [...xs].sort((a, b) => a - b);
    return {
      df: table([
        column("rank", "int64", sorted.map((_, i) => i + 1)),
        column("amount", "float64", sorted),
        column("cumulative_population", "float64", l.points.slice(1).map((q) => q.population)),
        column("cumulative_share", "float64", l.points.slice(1).map((q) => q.share)),
        column("equality_line", "float64", l.points.slice(1).map((q) => q.population)),
      ]),
      diagnostics: [`Gini ${l.gini.toFixed(4)}`],
    };
  },
});

stateless({
  id: "kaplan-meier",
  name: "Survival Curve",
  description: "Kaplan–Meier: the chance of getting past each time without the event (a second order, a failure, a cancellation), when some of the rows have not had the event by the time they were last seen. One row per time with the survivors, the standard error and a 95% interval.",
  paramsSchema: {
    properties: {
      durationColumn: { type: "columns", label: "Time until the event (or until last seen)", columnRole: "input", minColumns: 1, maxColumns: 1, acceptedColumnTypes: ["float64", "int64"] },
      eventColumn: { type: "columns", label: "Event happened (true / 1) or not seen yet (false / 0)", columnRole: "input", minColumns: 1, maxColumns: 1 },
      groupColumn: { type: "columns", label: "A curve for each (optional)", columnRole: "input", minColumns: 0, maxColumns: 1 },
    },
  },
  validateParams: (p) => (names(p.durationColumn).length && names(p.eventColumn).length ? null : "Pick the time column and the event column."),
  transform(df, p) {
    const dur = numbers(find(df, names(p.durationColumn)[0]));
    const ev = find(df, names(p.eventColumn)[0]).values.map(truthy);
    const groupName = names(p.groupColumn)[0];
    const groupValues = groupName ? find(df, groupName).values : df.columns[0].values.map(() => null);
    const groups = [...new Set(groupValues.map((v) => (v === null ? "(blank)" : String(v))))];
    const rows: { group: string; time: number; atRisk: number; events: number; censored: number; survival: number; se: number; lower: number; upper: number }[] = [];
    const diagnostics: string[] = [];
    for (const g of groups) {
      const idx = dur.map((_, i) => i).filter((i) => (groupName ? (groupValues[i] === null ? "(blank)" : String(groupValues[i])) === g : true) && dur[i] !== null && ev[i] !== null);
      if (idx.length === 0) continue;
      const curve = kaplanMeier(idx.map((i) => dur[i] as number), idx.map((i) => ev[i] as boolean));
      for (const q of curve) rows.push({ group: g, time: q.time, atRisk: q.atRisk, events: q.events, censored: q.censored, survival: q.survival, se: q.standardError, lower: q.lower, upper: q.upper });
      const med = medianSurvival(curve);
      diagnostics.push(`${groupName ? `${g}: ` : ""}${idx.length} rows, median survival ${med === null ? "not reached" : med}`);
    }
    const cols = [
      ...(groupName ? [column(groupName, "string", rows.map((r) => r.group))] : []),
      column("time", "float64", rows.map((r) => r.time)),
      column("at_risk", "int64", rows.map((r) => r.atRisk)),
      column("events", "int64", rows.map((r) => r.events)),
      column("censored", "int64", rows.map((r) => r.censored)),
      column("survival", "float64", rows.map((r) => r.survival)),
      column("std_error", "float64", rows.map((r) => r.se)),
      column("ci_lower", "float64", rows.map((r) => r.lower)),
      column("ci_upper", "float64", rows.map((r) => r.upper)),
    ];
    return { df: table(cols), diagnostics };
  },
});

stateless({
  id: "sessionize",
  name: "Sessionize",
  description: "Group events into sessions: when the gap since the same user's previous event is longer than the limit, a new session starts. Adds the session number, the event's place in it and the gap.",
  paramsSchema: {
    properties: {
      userColumns: { type: "columns", label: "Who (a session belongs to one of these)", columnRole: "input", minColumns: 0, maxColumns: 4 },
      timeColumn: { type: "columns", label: "When", columnRole: "input", minColumns: 1, maxColumns: 1 },
      gap: { type: "number", label: "A gap longer than this starts a new session", default: 30 },
      unit: { type: "select", label: "Gap and numeric times are in", enum: ["seconds", "minutes", "hours"], default: "minutes", options: [{ value: "seconds", label: "Seconds" }, { value: "minutes", label: "Minutes" }, { value: "hours", label: "Hours" }] },
      sessionColumn: { type: "string", label: "Session column name", default: "session_id", allowNewColumn: true },
    },
  },
  validateParams: (p) => (names(p.timeColumn).length ? (num(p.gap, 30) > 0 ? null : "The gap has to be above 0.") : "Pick the column that says when."),
  transform(df, p) {
    const unit = text(p.unit, "minutes");
    const perUnit = unit === "seconds" ? 1 : unit === "hours" ? 3600 : 60;
    const gapSeconds = num(p.gap, 30) * perUnit;
    const timeCol = find(df, names(p.timeColumn)[0]);
    // A time is seconds: a date or date-time as the calendar says; a plain number is in the unit chosen (milliseconds for a database date column).
    const seconds: (number | null)[] = timeCol.values.map((v) => {
      if (v === null || v === "") return null;
      if (typeof v === "number") return timeCol.type === "datetime" ? v / 1000 : v * perUnit;
      const ms = toMs(v);
      if (ms !== null) return ms / 1000;
      const n = toNumber(v);
      return n === null ? null : n * perUnit;
    });
    const users = names(p.userColumns).map((n) => find(df, n));
    const keyOf = (i: number): string => JSON.stringify(users.map((u) => u.values[i]));
    const byUser = new Map<string, number[]>();
    seconds.forEach((s, i) => {
      if (s === null) return;
      const k = keyOf(i);
      const list = byUser.get(k);
      if (list) list.push(i);
      else byUser.set(k, [i]);
    });
    const session: (number | null)[] = df.columns[0] ? df.columns[0].values.map(() => null) : [];
    const position: (number | null)[] = session.slice();
    const sinceLast: (number | null)[] = session.slice();
    const sessionStart: (string | null)[] = session.map(() => null);
    for (const idx of byUser.values()) {
      idx.sort((a, b) => (seconds[a] as number) - (seconds[b] as number) || a - b);
      let current = 0;
      let inSession = 0;
      let startedAt = 0;
      idx.forEach((row, k) => {
        const gap = k === 0 ? null : (seconds[row] as number) - (seconds[idx[k - 1]] as number);
        if (k === 0 || (gap as number) > gapSeconds) {
          current++;
          inSession = 0;
          startedAt = seconds[row] as number;
        }
        inSession++;
        session[row] = current;
        position[row] = inSession;
        sinceLast[row] = gap === null ? null : gap / perUnit;
        sessionStart[row] = new Date(startedAt * 1000).toISOString().replace("T", " ").slice(0, 19);
      });
    }
    const name = text(p.sessionColumn, "session_id") || "session_id";
    const total = [...byUser.values()].reduce((n, idx) => n + new Set(idx.map((i) => session[i])).size, 0);
    const out: DataFrame = {
      rowCount: df.rowCount,
      columns: [
        ...df.columns,
        column(name, "int64", session),
        column("event_in_session", "int64", position),
        column(`${unit}_since_previous`, "float64", sinceLast),
      ],
    };
    return { df: out, diagnostics: [`${total} session${total === 1 ? "" : "s"} for ${byUser.size} ${users.length ? "user" : "stream"}${byUser.size === 1 ? "" : "s"}`] };
  },
});
stateless({
  id: "event-windows",
  name: "Time Windows",
  description: "Count and total events in windows of time. A tumbling window is the next bucket after the last (every 10 minutes); a hopping window is longer than its step (the last 10 minutes, every 5), so an event falls in more than one window. One row per window, per key if keys are given.",
  paramsSchema: {
    properties: {
      timeColumn: { type: "columns", label: "When", columnRole: "input", minColumns: 1, maxColumns: 1 },
      keyColumns: { type: "columns", label: "Windows for each (optional)", columnRole: "input", minColumns: 0, maxColumns: 4 },
      kind: { type: "select", label: "Windows", enum: ["tumbling", "hopping"], default: "tumbling", options: [{ value: "tumbling", label: "Tumbling", hint: "Each event is in one window" }, { value: "hopping", label: "Hopping", hint: "Windows overlap: each event is in size ÷ step of them" }] },
      size: { type: "number", label: "Window length", default: 10 },
      hop: { type: "number", label: "A new window starts every", default: 5, visibleWhen: { field: "kind", in: ["hopping"] } },
      unit: { type: "select", label: "Lengths and numeric times are in", enum: ["seconds", "minutes", "hours", "days"], default: "minutes", options: [{ value: "seconds", label: "Seconds" }, { value: "minutes", label: "Minutes" }, { value: "hours", label: "Hours" }, { value: "days", label: "Days" }] },
      valueColumns: { type: "columns", label: "Also total these (optional)", columnRole: "input", minColumns: 0, acceptedColumnTypes: ["float64", "int64"] },
      functions: { type: "multiselect", label: "Of each, give", enum: ["sum", "avg", "min", "max"], default: ["sum"] },
      empty: { type: "select", label: "Windows with no events", enum: ["omit", "zero"], default: "omit", options: [{ value: "omit", label: "Leave out" }, { value: "zero", label: "Show with a count of 0" }] },
    },
  },
  validateParams: (p) => {
    if (!names(p.timeColumn).length) return "Pick the column that says when.";
    if (!(num(p.size, 10) > 0)) return "The window length has to be above 0.";
    if (text(p.kind, "tumbling") === "hopping" && !(num(p.hop, 5) > 0)) return "The step has to be above 0.";
    return null;
  },
  transform(df, p) {
    const unit = text(p.unit, "minutes");
    const perUnit = unit === "seconds" ? 1 : unit === "hours" ? 3600 : unit === "days" ? 86400 : 60;
    const hopping = text(p.kind, "tumbling") === "hopping";
    const size = num(p.size, 10) * perUnit;
    const hop = hopping ? num(p.hop, 5) * perUnit : size;
    if (!(size > 0) || !(hop > 0)) throw new Error("The window length and the step have to be above 0.");
    if (size / hop > 5000) throw new Error("The window is more than 5,000 times longer than its step: an event would fall in too many windows. Use a longer step.");
    const timeCol = find(df, names(p.timeColumn)[0]);
    // seconds for a date or date-time; a plain number is in the unit chosen (milliseconds for a database date column)
    let calendar = timeCol.type === "datetime";
    const seconds: (number | null)[] = timeCol.values.map((v) => {
      if (v === null || v === "") return null;
      if (typeof v === "number") return timeCol.type === "datetime" ? v / 1000 : v * perUnit;
      const ms = toMs(v);
      if (ms !== null) {
        calendar = true;
        return ms / 1000;
      }
      const n = toNumber(v);
      return n === null ? null : n * perUnit;
    });
    const keys = names(p.keyColumns).map((n) => find(df, n));
    const valueCols = names(p.valueColumns).map((n) => find(df, n));
    const fns = (Array.isArray(p.functions) ? (p.functions as string[]) : ["sum"]).filter((f) => ["sum", "avg", "min", "max"].includes(f));
    // each window is kept by its start, in whole steps from the origin of time (so windows of different keys line up)
    interface Acc { key: CellValue[]; start: number; count: number; sum: number[]; n: number[]; min: number[]; max: number[] }
    const windows = new Map<string, Acc>();
    const fresh = (key: CellValue[], start: number): Acc => ({ key, start, count: 0, sum: valueCols.map(() => 0), n: valueCols.map(() => 0), min: valueCols.map(() => Infinity), max: valueCols.map(() => -Infinity) });
    const keyText = (key: CellValue[], start: number): string => `${JSON.stringify(key)}|${start}`;
    let first = Infinity;
    let last = -Infinity;
    const keyRows = new Map<string, CellValue[]>();
    for (let i = 0; i < df.rowCount; i++) {
      const t = seconds[i];
      if (t === null) continue;
      const key = keys.map((k) => k.values[i]);
      keyRows.set(JSON.stringify(key), key);
      first = Math.min(first, t);
      last = Math.max(last, t);
      // the windows [k·hop, k·hop + size) that hold t
      for (let k = Math.floor((t - size) / hop) + 1; k <= Math.floor(t / hop); k++) {
        const start = k * hop;
        if (!(start <= t && t < start + size)) continue;
        const id = keyText(key, start);
        let acc = windows.get(id);
        if (!acc) {
          acc = fresh(key, start);
          windows.set(id, acc);
        }
        acc.count++;
        valueCols.forEach((c, vi) => {
          const v = c.values[i];
          const x = typeof v === "number" ? v : v === null || v === "" ? null : toNumber(v);
          if (x === null || x === undefined || Number.isNaN(x)) return;
          acc!.sum[vi] += x;
          acc!.n[vi]++;
          acc!.min[vi] = Math.min(acc!.min[vi], x);
          acc!.max[vi] = Math.max(acc!.max[vi], x);
        });
      }
    }
    if (text(p.empty, "omit") === "zero" && windows.size > 0) {
      for (const key of keyRows.values()) {
        for (let k = Math.floor((first - size) / hop) + 1; k <= Math.floor(last / hop); k++) {
          const start = k * hop;
          const id = keyText(key, start);
          if (!windows.has(id)) windows.set(id, fresh(key, start));
        }
      }
    }
    const rows = [...windows.values()].sort((a, b) => {
      for (let i = 0; i < keys.length; i++) {
        const x = a.key[i];
        const y = b.key[i];
        if (x !== y) return String(x ?? "") < String(y ?? "") ? -1 : 1;
      }
      return a.start - b.start;
    });
    const label = (s: number): CellValue => (calendar ? new Date(s * 1000).toISOString().replace("T", " ").slice(0, 19) : Math.round((s / perUnit) * 1e9) / 1e9);
    const out = [
      ...keys.map((k, ki) => column(k.name, k.type, rows.map((r) => r.key[ki]))),
      column("window_start", calendar ? "string" : "float64", rows.map((r) => label(r.start))),
      column("window_end", calendar ? "string" : "float64", rows.map((r) => label(r.start + size))),
      column("events", "int64", rows.map((r) => r.count)),
    ];
    valueCols.forEach((c, vi) => {
      for (const fn of fns) {
        out.push(
          column(
            `${c.name}_${fn}`,
            "float64",
            rows.map((r) => (r.n[vi] === 0 ? null : fn === "sum" ? r.sum[vi] : fn === "avg" ? r.sum[vi] / r.n[vi] : fn === "min" ? r.min[vi] : r.max[vi])),
          ),
        );
      }
    });
    return { df: table(out), diagnostics: [`${rows.length} window${rows.length === 1 ? "" : "s"} of ${num(p.size, 10)} ${unit}${hopping ? `, a new one every ${num(p.hop, 5)}` : ""}`] };
  },
});

void isNumeric;
