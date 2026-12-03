// Splitting a table dataset's rows, from the Data Hub screen: open the dataset's current version in DuckDB, read just the columns the split needs, work out
// each row's part (lib/dataHub/transform/rowSplit.ts) to show the result before anything is saved, and on Save apply the same split as a recipe step, which
// adds a "split" column as a new dataset version. Model Builder and Pipelines already read that column.

import { createEngine } from "../engine";
import { withScopedFiles } from "../engine/scopedFiles";
import type { EngineColumn, EngineHandle } from "../engine/types";
import type { DataFrame } from "../../ml/preprocessing/types";
import type { PipelineStep, PreprocessingPipeline } from "../../ml/preprocessing/types";
import { useDatasetStore } from "../store/datasetStore";
import { applyRecipe, TRANSFORM_JS_MAX_ROWS, type ApplyRecipeResult } from "./apply";
import { engineResultToDataFrame, loadDatasetSource } from "./loadDatasetSource";
import { assignRowSplit, summariseSplit, type RowSplitConfig, type RowSplitResult, type SplitPart } from "./rowSplit";
import { foldRowSplit } from "./foldRowSplit";
import type { DatasetMLSchema } from "../schema/mlSchema";

export interface RowSplitSource {
  engine: EngineHandle;
  tableSql: string;
  columns: EngineColumn[];
  rowCount: number;
  /** Frees DuckDB. Call it when the screen closes. */
  close: () => Promise<void>;
}

/** Opens a table dataset's current version for splitting; null when its format has no table reader. */
export async function openRowSplitSource(projectId: string, datasetId: string): Promise<RowSplitSource | null> {
  const engine = withScopedFiles(await createEngine());
  try {
    const resolved = await loadDatasetSource(projectId, datasetId, engine, 1);
    if (!resolved) {
      await engine.close().catch(() => {});
      return null;
    }
    const count = await engine.query(`SELECT COUNT(*) FROM ${resolved.tableSql}`);
    return { engine, tableSql: resolved.tableSql, columns: resolved.columns, rowCount: Number(count.rows[0]?.[0] ?? 0), close: () => engine.close().catch(() => {}) };
  } catch (err) {
    await engine.close().catch(() => {});
    throw err;
  }
}

const q = (name: string): string => `"${name.replace(/"/g, '""')}"`;

/** The columns a split needs, as a table: the key, the column of the mode, the balance column and an existing split column. */
export function columnsNeeded(config: RowSplitConfig, balanceColumn: string | undefined, available: readonly string[]): string[] {
  const wanted = [config.keyColumn, config.column, ...(config.identicalOn ?? []), balanceColumn, "split"].filter((c): c is string => !!c && available.includes(c));
  return [...new Set(wanted)];
}

export async function readSplitColumns(source: RowSplitSource, names: string[]): Promise<DataFrame> {
  if (names.length === 0) return { rowCount: source.rowCount, columns: [] };
  const result = await source.engine.query(`SELECT ${names.map(q).join(", ")} FROM ${source.tableSql}`);
  return engineResultToDataFrame(result);
}

export interface RowSplitPreview {
  result: RowSplitResult;
  summary: ReturnType<typeof summariseSplit>;
  /** The column the bars show the mix of, when there is one. */
  balanceColumn?: string;
}

/** The split and its summary, computed on the whole table. */
export async function previewRowSplit(source: RowSplitSource, config: RowSplitConfig, balanceColumn?: string): Promise<RowSplitPreview> {
  if (source.rowCount > TRANSFORM_JS_MAX_ROWS) return previewRowSplitInSql(source, config, balanceColumn);
  const needed = columnsNeeded(config, balanceColumn, source.columns.map((c) => c.name));
  const df = await readSplitColumns(source, needed);
  const col = (name?: string) => (name ? df.columns.find((c) => c.name === name) : undefined);
  const key = col(config.keyColumn);
  const value = col(config.column);
  const existing = col("split");
  const identical = config.mode === "grouped" ? (config.identicalOn ?? []).map((name) => col(name)).filter((c): c is NonNullable<typeof c> => !!c) : [];
  const result = assignRowSplit(
    { rowCount: source.rowCount, key: (i) => (key ? String(key.values[i] ?? i) : String(i)), value: identical.length ? (i) => JSON.stringify(identical.map((c) => c.values[i] ?? null)) : value ? (i) => value.values[i] : undefined, existing: existing ? (i) => existing.values[i] : undefined },
    config,
  );
  const balance = col(balanceColumn);
  return { result, summary: summariseSplit(result.parts as SplitPart[], balance?.values), ...(balance ? { balanceColumn } : {}) };
}

/** The balance of a column is drawn only when it has this many different values or fewer: a bar per value of a column with thousands of them says nothing. */
const MAX_BALANCE_VALUES = 20;

/** The split of a table too big for memory, worked out and summarised by DuckDB: the same parts as the in-memory step (lib/dataHub/transform/foldRowSplit.ts), counted per part and per value of the balance
 *  column, so only a handful of numbers leave the engine. A split SQL cannot give the same parts for (a decimal key, a text time column) is still refused with the table's size as the reason. */
export async function previewRowSplitInSql(source: RowSplitSource, config: RowSplitConfig, balanceColumn?: string): Promise<RowSplitPreview> {
  const folded = await foldRowSplit(rowSplitStep(config), `SELECT * FROM ${source.tableSql}`, source.engine);
  if (!folded) throw new Error(`The table has ${source.rowCount.toLocaleString()} rows, more than fit in memory (${TRANSFORM_JS_MAX_ROWS.toLocaleString()}), and this way of splitting cannot be worked out in DuckDB for it. Choose a key or column that is text or a whole number, or a smaller table.`);
  const available = source.columns.map((c) => c.name);
  const balance = balanceColumn && available.includes(balanceColumn) ? q(balanceColumn) : null;
  let stratum = `'all rows'`;
  if (balance) {
    const distinct = await source.engine.query(`SELECT count(DISTINCT ${balance}) FROM ${source.tableSql}`);
    if (Number(distinct.rows[0]?.[0] ?? 0) <= MAX_BALANCE_VALUES) stratum = `COALESCE(CAST(${balance} AS VARCHAR), '(empty)')`;
  }
  const counted = await source.engine.query(`SELECT "split", ${stratum} AS s, count(*) AS n FROM (${folded.sql}) GROUP BY 1, 2`);
  const names = [...new Set(counted.rows.map((r) => String(r[1])))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const parts = (["train", "val", "test"] as const).map((part) => {
    const rows = counted.rows.filter((r) => String(r[0]) === part);
    const total = rows.reduce((n, r) => n + Number(r[2]), 0);
    return { part, rows: total, balance: names.map((name) => { const n = Number(rows.find((r) => String(r[1]) === name)?.[2] ?? 0); return { stratum: name, rows: n, share: total === 0 ? 0 : n / total }; }) };
  });
  // What the notes say: rows with nothing in the column the split reads, and the rows kept in test.
  const column = config.column && available.includes(config.column) ? q(config.column) : null;
  const isBlank = column ? `(${column} IS NULL OR trim(CAST(${column} AS VARCHAR)) = '')` : "FALSE";
  const lockedTest = config.lockTest && available.includes("split") ? `COALESCE(lower(trim(CAST("split" AS VARCHAR))), '') = 'test'` : "FALSE";
  const notes = await source.engine.query(`SELECT count(*) FILTER (WHERE ${config.mode === "random" ? "FALSE" : isBlank}), count(*) FILTER (WHERE ${lockedTest}) FROM ${source.tableSql}`);
  const result: RowSplitResult = { parts: [], notes: { emptyValues: Number(notes.rows[0]?.[0] ?? 0), lockedTest: Number(notes.rows[0]?.[1] ?? 0) } };
  return { result, summary: { parts, strata: names }, ...(stratum !== `'all rows'` && balanceColumn ? { balanceColumn } : {}) };
}

export const percentOf = (fraction: number): number => Math.round(fraction * 1000) / 10;

/** The recipe step that makes the split, with the shares as the percentages the transform reads. */
export function rowSplitStep(config: RowSplitConfig): PipelineStep {
  return {
    id: `row-split-${Date.now().toString(36)}`,
    transformId: "row-split",
    enabled: true,
    label: "Split rows into train, validation and test",
    params: {
      mode: config.mode,
      trainPercent: percentOf(config.train),
      valPercent: percentOf(config.val),
      testPercent: percentOf(config.test),
      seed: config.seed,
      ...(config.column ? { column: config.column } : {}),
      ...(config.identicalOn?.length ? { identicalOn: config.identicalOn } : {}),
      ...(config.keyColumn ? { keyColumn: config.keyColumn } : {}),
      lockTest: !!config.lockTest,
    },
  };
}

/** Saves the split as a new version of the dataset: its rows with a "split" column. */
export async function saveRowSplit(projectId: string, datasetId: string, source: RowSplitSource, config: RowSplitConfig): Promise<ApplyRecipeResult> {
  const dataset = useDatasetStore.getState().datasets[datasetId];
  if (!dataset) throw new Error("The dataset is gone.");
  const now = Date.now();
  const pipeline: PreprocessingPipeline = { id: `split-${datasetId}-${now}`, name: "Split rows", steps: [rowSplitStep(config)], fittedStates: {}, version: 1, createdAt: now, updatedAt: now };
  return applyRecipe({
    projectId,
    datasetId,
    pipeline,
    engine: source.engine,
    baseTableSql: source.tableSql,
    loadBaseDataFrame: async () => engineResultToDataFrame(await source.engine.query(`SELECT * FROM ${source.tableSql}`)),
    label: `Split rows (${config.mode})`,
    baseVersionId: dataset.currentVersionId,
  });
}

/** What the screen offers to start from, read from the Schema editor's roles: the target to balance, a group column, a date column, an id. */
export function defaultsFromSchema(schema: DatasetMLSchema | undefined, columns: readonly string[]): { target?: string; group?: string; time?: string; key?: string } {
  const pick = (role: string) => schema?.roles.find((r) => r.role === role && columns.includes(r.name))?.name;
  return { target: pick("target"), group: pick("group"), time: pick("timestamp"), key: pick("id") };
}
