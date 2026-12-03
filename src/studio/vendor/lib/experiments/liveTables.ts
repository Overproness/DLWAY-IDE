// The run index as tables a dashboard can draw (M5 §4.6): "Experiment runs", one row per run with its figures and settings, and "Experiment curves", one row per run, epoch and figure. Like the
// model tables they are live and read-only, rebuilt from the records; "Save a copy to Data Hub" freezes one as an ordinary dataset, which SQL can then query.

import type { DataHubCell, InlineDataSource } from "@/lib/dataHub/types";
import { asSource, type LiveTable } from "@/lib/ml/modelTables";
import type { RunRow } from "./index";
import { varyingParams } from "./query";
import { availableColumns } from "./table";

export const LIVE_EXPERIMENT_RUNS_ID = "live:experiment-runs";
export const LIVE_EXPERIMENT_CURVES_ID = "live:experiment-curves";

/** Most rows the curves table holds: the newest runs' epochs. */
const CURVE_ROWS = 20_000;
/** Settings that vary between runs, most varying first, that get a column. */
const PARAM_COLUMNS = 12;

const iso = (ms: number | null): string => (ms ? new Date(ms).toISOString().slice(0, 19).replace("T", " ") : "");

/** The name a run's experiment goes by: runs of one seed group share the group's, a search's trials the search's, any other run its own. */
export function experimentNames(rows: readonly RunRow[]): Map<string, string> {
  const out = new Map<string, string>();
  const groups = new Map<string, string>();
  const taken = new Map<string, number>();
  // Oldest first, so a name keeps meaning the same experiment as more runs arrive.
  for (const row of [...rows].sort((a, b) => (a.finishedAt ?? 0) - (b.finishedAt ?? 0))) {
    const key = row.study ? `study:${row.study.id}` : row.group ? `group:${row.group}` : `run:${row.id}`;
    let name = groups.get(key);
    if (!name) {
      const base = row.study?.name ?? row.name;
      const count = (taken.get(base) ?? 0) + 1;
      taken.set(base, count);
      name = count > 1 ? `${base} (${count})` : base;
      groups.set(key, name);
    }
    out.set(row.id, name);
  }
  return out;
}

export function experimentRunsTable(rows: readonly RunRow[]): LiveTable {
  const names = experimentNames(rows);
  const metrics = availableColumns(rows).metrics;
  const params = varyingParams(rows).filter((p) => !/^(seed|runSeed)$/.test(p)).slice(0, PARAM_COLUMNS);
  const taken = new Set(["experiment", "run", "from", "status", "design", "data", "seed", "tags", "starred", "finished", ...metrics]);
  const paramColumn = (key: string) => (taken.has(key) ? `setting ${key}` : key);
  const headers = ["experiment", "run", "from", "status", "design", "data", "seed", "tags", "starred", "finished", ...metrics, ...params.map(paramColumn)];
  const records: Record<string, DataHubCell>[] = rows.map((row) => ({
    experiment: names.get(row.id)!,
    run: `${row.name}${row.seed !== null ? ` (seed ${row.seed})` : ""}`,
    from: row.kind,
    status: row.status,
    design: row.design.name ?? "",
    data: row.data.name ? `${row.data.name}${row.data.versionNumber ? ` v${row.data.versionNumber}` : ""}` : "",
    seed: row.seed,
    tags: row.tags.join(", "),
    starred: row.starred ? "yes" : "no",
    finished: iso(row.finishedAt),
    ...Object.fromEntries(metrics.map((key) => [key, row.metrics[key] ?? null])),
    ...Object.fromEntries(params.map((key) => [paramColumn(key), row.params[key] ?? null])),
  }));
  return { id: LIVE_EXPERIMENT_RUNS_ID, name: "Experiment runs", headers, records };
}

export function experimentCurvesTable(rows: readonly RunRow[]): LiveTable {
  const names = experimentNames(rows);
  const records: Record<string, DataHubCell>[] = [];
  for (const row of [...rows].sort((a, b) => (b.finishedAt ?? 0) - (a.finishedAt ?? 0))) {
    for (const point of row.history) {
      for (const [metric, value] of Object.entries(point)) {
        if (metric !== "epoch" && records.length < CURVE_ROWS) records.push({ experiment: names.get(row.id)!, run: row.id, epoch: point.epoch, metric, value });
      }
    }
    if (records.length >= CURVE_ROWS) break;
  }
  return { id: LIVE_EXPERIMENT_CURVES_ID, name: "Experiment curves", headers: ["experiment", "run", "epoch", "metric", "value"], records };
}

/** The two tables as dashboard data sources; none while the project has no runs. */
export function experimentSources(rows: readonly RunRow[]): InlineDataSource[] {
  if (rows.length === 0) return [];
  const curves = experimentCurvesTable(rows);
  return [experimentRunsTable(rows), ...(curves.records.length ? [curves] : [])].map(asSource);
}
