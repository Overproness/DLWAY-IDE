// The Experiments table (M5, §4.4): which columns, how the rows are grouped and sorted, a seed group shown as one row with its mean and interval, and what the table exports as CSV or LaTeX.
// Pure: rows in, a table out, so the screen only draws it.

import { compareRuns } from "./compare";
import { groupStat, isUnitMetric, type GroupStat } from "./groups";
import { varyingParams } from "./query";
import type { RunRow } from "./index";

export type GroupBy = "none" | "design" | "data" | "tag" | `param:${string}`;

/** One line of the table: a run, or a seed group that stands for its runs. */
export interface TableItem {
  /** A run's id, or `group:<id>`. */
  id: string;
  rows: RunRow[];
  /** The group's runs when this line is a seed group of two or more. */
  isGroup: boolean;
  name: string;
  /** The line stands for the trials of one hyperparameter search: they differ in their settings, so it shows the best trial, not a mean. */
  isStudy?: boolean;
}

export interface TableSection {
  key: string;
  label: string;
  items: TableItem[];
}

/** The best trial of a search's rows: the highest score, or the lowest for a score that should be small. Null when none has a score. */
export function bestTrial(rows: readonly RunRow[]): RunRow | null {
  let best: RunRow | null = null;
  for (const row of rows) {
    const study = row.study;
    const value = study ? row.metrics[study.metric] : undefined;
    if (value === undefined) continue;
    const held = best ? best.metrics[best.study!.metric] : null;
    if (held === null || (study!.direction === "maximize" ? value > held : value < held)) best = row;
  }
  return best;
}

/** Seed groups (runs with the same group id) and the trials of one search folded into one line each; a verification repeat is its own line. */
export function itemsOf(rows: readonly RunRow[]): TableItem[] {
  const keyOf = (row: RunRow) => (row.verifies ? null : row.group ? `group:${row.group}` : row.study ? `study:${row.study.id}` : null);
  const groups = new Map<string, RunRow[]>();
  for (const row of rows) {
    const key = keyOf(row);
    if (key) groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  const seen = new Set<string>();
  const out: TableItem[] = [];
  for (const row of rows) {
    const key = keyOf(row);
    const members = key ? groups.get(key)! : null;
    if (members && members.length > 1) {
      if (seen.has(key!)) continue;
      seen.add(key!);
      const isStudy = key!.startsWith("study:");
      // The best trial first, so a group-by and a sort read the line by it.
      const best = isStudy ? bestTrial(members) : null;
      const ordered = best ? [best, ...members.filter((r) => r !== best)] : members;
      out.push({ id: key!, rows: ordered, isGroup: true, name: isStudy ? members[0].study!.name : members[0].name, ...(isStudy ? { isStudy: true } : {}) });
    } else out.push({ id: row.id, rows: [row], isGroup: false, name: row.name });
  }
  return out;
}

const sectionKeys = (row: RunRow, by: GroupBy): string[] => {
  if (by === "design") return [row.design.name ?? row.design.id ?? "no design"];
  if (by === "data") return [row.data.name ? `${row.data.name}${row.data.versionNumber ? ` v${row.data.versionNumber}` : ""}` : "no data recorded"];
  if (by === "tag") return row.tags.length ? row.tags : ["untagged"];
  if (by.startsWith("param:")) {
    const key = by.slice(6);
    return [row.params[key] === undefined ? `${key} not set` : `${key} = ${String(row.params[key])}`];
  }
  return ["all"];
};

export function sectionsOf(items: readonly TableItem[], by: GroupBy): TableSection[] {
  if (by === "none") return [{ key: "all", label: "", items: [...items] }];
  const out = new Map<string, TableItem[]>();
  // A group takes the section of its first run: its members share the design, the data and the settings but the seed.
  for (const item of items) for (const key of sectionKeys(item.rows[0], by)) out.set(key, [...(out.get(key) ?? []), item]);
  return [...out].sort((a, b) => a[0].localeCompare(b[0])).map(([key, list]) => ({ key, label: key, items: list }));
}

export type Column =
  | { id: "name" | "kind" | "status" | "design" | "data" | "seed" | "tags" | "duration" | "runtime" | "verified" | "finished"; label: string }
  | { id: `metric:${string}`; label: string }
  | { id: `param:${string}`; label: string };

const METRIC_ORDER = ["valAccuracy", "testAccuracy", "testR2", "testRmse", "valLoss", "accuracy", "loss"];

/** The metrics and settings the rows have, the ones worth showing first. */
export function availableColumns(rows: readonly RunRow[]): { metrics: string[]; params: string[] } {
  const metrics = new Set(rows.flatMap((row) => Object.keys(row.metrics)));
  const ordered = [...METRIC_ORDER.filter((m) => metrics.has(m)), ...[...metrics].filter((m) => !METRIC_ORDER.includes(m)).sort()];
  const varying = varyingParams(rows);
  const rest = [...new Set(rows.flatMap((row) => Object.keys(row.params)))].filter((key) => !varying.includes(key)).sort();
  return { metrics: ordered, params: [...varying, ...rest] };
}

export function defaultColumns(rows: readonly RunRow[]): Column[] {
  const { metrics, params } = availableColumns(rows);
  const varying = varyingParams(rows).filter((key) => !/^(seed|runSeed)$/.test(key)).slice(0, 3);
  return [
    { id: "name", label: "Run" },
    { id: "status", label: "Status" },
    { id: "data", label: "Data" },
    { id: "seed", label: "Seed" },
    ...(varying.length ? varying : params.slice(0, 0)).map((key): Column => ({ id: `param:${key}`, label: key })),
    ...metrics.slice(0, 3).map((key): Column => ({ id: `metric:${key}`, label: key })),
    { id: "tags", label: "Tags" },
    { id: "finished", label: "Finished" },
  ];
}

export function statOf(item: TableItem, metric: string): GroupStat | null {
  const read = (rows: readonly RunRow[]) => rows.map((row) => row.metrics[metric]).filter((v): v is number => typeof v === "number");
  // A search's line is its best trial: there is no mean over different settings to speak of.
  if (item.isStudy) return groupStat(read(item.rows.slice(0, 1)), { unit: isUnitMetric(metric) });
  return groupStat(read(item.rows), { unit: isUnitMetric(metric) });
}

export const formatNumber = (value: number) => (Math.abs(value) >= 1000 ? value.toFixed(0) : Math.abs(value) >= 10 ? value.toFixed(2) : value.toFixed(4));

const formatDuration = (ms: number | null) => (ms === null ? "" : ms < 60_000 ? `${Math.round(ms / 1000)} s` : `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`);

const same = <T,>(item: TableItem, read: (row: RunRow) => T, join: (value: T) => string): string => {
  const values = [...new Set(item.rows.map((row) => join(read(row))))];
  return values.length === 1 ? values[0] : "varies";
};

/** The words of one cell. A group shows what its runs share, "varies" where they do not, and the mean ± half-interval for a metric. */
export function cellText(item: TableItem, column: Column): string {
  const first = item.rows[0];
  // A search's line shows its best trial's settings, as it does its score.
  if (item.isStudy && column.id.startsWith("param:")) {
    const value = first.params[column.id.slice(6)];
    return value === undefined ? "" : String(value);
  }
  if (column.id.startsWith("metric:")) {
    const metric = column.id.slice(7);
    const stat = statOf(item, metric);
    if (!stat) return "";
    if (!item.isGroup || stat.low === null) return formatNumber(stat.mean);
    return `${formatNumber(stat.mean)} ± ${formatNumber((stat.high! - stat.low) / 2)}`;
  }
  if (column.id.startsWith("param:")) {
    const key = column.id.slice(6);
    return same(item, (row) => row.params[key], (v) => (v === undefined ? "" : String(v)));
  }
  switch (column.id) {
    case "name": return item.isStudy ? `${item.name} (best of ${item.rows.length} trials)` : item.isGroup ? `${item.name} (${item.rows.length} runs)` : first.name;
    case "kind": return first.kind;
    case "status": return same(item, (row) => row.status, String);
    case "design": return first.design.name ?? first.design.id ?? "";
    case "data": return same(item, (row) => (row.data.name ? `${row.data.name}${row.data.versionNumber ? ` v${row.data.versionNumber}` : ""}` : ""), String);
    case "seed": return item.isStudy ? (first.seed === null ? "" : String(first.seed)) : item.isGroup ? item.rows.map((row) => row.seed).filter((s) => s !== null).sort((a, b) => a! - b!).join(", ") : first.seed === null ? "" : String(first.seed);
    case "tags": return [...new Set(item.rows.flatMap((row) => row.tags))].join(", ");
    case "duration": return item.isGroup ? "" : formatDuration(first.durationMs);
    case "runtime": return same(item, (row) => [row.runtime?.backend, row.runtime?.device].filter(Boolean).join(" · "), String);
    case "verified": return same(item, (row) => row.verified ?? "", String);
    case "finished": {
      const latest = Math.max(...item.rows.map((row) => row.finishedAt ?? 0));
      return latest ? new Date(latest).toISOString().slice(0, 16).replace("T", " ") : "";
    }
  }
  return "";
}

/** The value a column sorts by: a number where it is one, else its words. */
function sortValue(item: TableItem, column: Column): number | string {
  if (column.id.startsWith("metric:")) return statOf(item, column.id.slice(7))?.mean ?? Number.NEGATIVE_INFINITY;
  if (column.id.startsWith("param:")) {
    const value = item.rows[0].params[column.id.slice(6)];
    return typeof value === "number" ? value : String(value ?? "");
  }
  if (column.id === "finished") return Math.max(...item.rows.map((row) => row.finishedAt ?? 0));
  if (column.id === "duration") return item.rows[0].durationMs ?? 0;
  if (column.id === "seed") return item.rows[0].seed ?? 0;
  return cellText(item, column).toLowerCase();
}

export function sortItems(items: readonly TableItem[], column: Column, direction: "asc" | "desc"): TableItem[] {
  const sign = direction === "asc" ? 1 : -1;
  return [...items].sort((a, b) => {
    const x = sortValue(a, column);
    const y = sortValue(b, column);
    return sign * (typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y)));
  });
}

const csvCell = (value: string) => (/[",\n\r]/.test(value) || /^[=+\-@]/.test(value) ? `"${(/^[=+\-@]/.test(value) ? `'${value}` : value).replace(/"/g, '""')}"` : value);

export function toCsv(items: readonly TableItem[], columns: readonly Column[]): string {
  return [columns.map((c) => csvCell(c.label)).join(","), ...items.map((item) => columns.map((c) => csvCell(cellText(item, c))).join(","))].join("\r\n") + "\r\n";
}

const texEscape = (value: string) => value.replace(/\\/g, "\\textbackslash{}").replace(/([&%$#_{}])/g, "\\$1").replace(/\^/g, "\\^{}").replace(/~/g, "\\textasciitilde{}");

/** Whether a smaller figure of this name is the better one. */
export const lowerIsBetter = (metric: string) => /loss|error|mse|mae|rmse/i.test(metric);

/**
 * A LaTeX table of the chosen lines: mean and 95% interval for a group. A figure is set in bold only when the comparison says that line is better than every other, not merely higher (§4.4):
 * with one run on a side there is no variation to say so, and nothing is bold.
 */
export function toLatex(items: readonly TableItem[], metrics: readonly string[], caption = "Results over repeated runs."): string {
  const best = new Map<string, string>();
  for (const metric of metrics) {
    const direction = lowerIsBetter(metric) ? ("lower" as const) : ("higher" as const);
    const withValues = items.map((item) => ({ item, values: item.rows.map((row) => row.metrics[metric]).filter((v): v is number => typeof v === "number") })).filter((x) => x.values.length > 0);
    if (withValues.length < 2) continue;
    const winner = withValues.find((candidate) =>
      candidate.values.length > 1 &&
      withValues.every((other) => other === candidate || compareRuns({ a: { name: "a", values: candidate.values }, b: { name: "b", values: other.values }, metric: { name: metric, direction }, sameSplit: false, comparisons: withValues.length - 1 }).verdict === "a-better"),
    );
    if (winner) best.set(metric, winner.item.id);
  }
  const lines = [
    "\\begin{table}[h]",
    "\\centering",
    `\\begin{tabular}{l${"c".repeat(metrics.length)}r}`,
    "\\hline",
    `Experiment & ${metrics.map(texEscape).join(" & ")} & Runs \\\\`,
    "\\hline",
    ...items.map((item) => {
      const cells = metrics.map((metric) => {
        const stat = statOf(item, metric);
        if (!stat) return "--";
        const text = stat.low === null ? formatNumber(stat.mean) : `$${formatNumber(stat.mean)} \\pm ${formatNumber((stat.high! - stat.low) / 2)}$`;
        return best.get(metric) === item.id ? `\\textbf{${text}}` : text;
      });
      return `${texEscape(item.name)} & ${cells.join(" & ")} & ${item.rows.length} \\\\`;
    }),
    "\\hline",
    "\\end{tabular}",
    `\\caption{${texEscape(caption)} Intervals are 95\\% t-intervals of the mean; bold marks a result that is reliably better than every other.}`,
    "\\end{table}",
  ];
  return `${lines.join("\n")}\n`;
}
