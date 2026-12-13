// PrepFlow over a table too big for the page (plan 19 P step 4b, docs/native-port/19). A dataset the data engine reads (`engineRead`, more rows than the page holds) is not
// read into a DataFrame: its Source node is the engine's table, and each step after it that folds to SQL (the same folders Transform and the pipelines use,
// lib/dataHub/transform/compileSql.ts and compileTypedSql.ts, proven equal to the JavaScript steps by the parity harness) is written onto that SQL. The rows stay in
// the engine (native DuckDB on the desktop, DuckDB-WASM on the website); only the first rows of each step come back to be shown, with the step's row count. A step
// that does not fold says so: it would need every row in the page. Saving the result writes the query's rows straight from the engine (saveFlowResult.ts).
import { createEngine, inlineFlowEngineMinRows } from "@/lib/dataHub/engine";
import { WHOLE_READ_MAX_ROWS } from "@/lib/dataHub/cursor";
import type { EngineHandle } from "@/lib/dataHub/engine/types";
import { foldStep, type FoldResult } from "@/lib/dataHub/transform/compileSql";
import { foldJoin, foldUnion } from "@/lib/dataHub/transform/compileMultiInputSql";
import { MULTI_REPORT_STEPS, foldMultiReport } from "@/lib/dataHub/transform/foldReport";
import { dataFrameToParquet } from "@/lib/dataHub/engine/dataFrameToParquet";
import { quoteLiteral } from "@/lib/dataHub/engine/sql";
import { foldTypedStep } from "@/lib/dataHub/transform/compileTypedSql";
import { engineResultToDataFrame } from "@/lib/dataHub/transform/loadDatasetSource";
import { getActiveProject } from "@/lib/project-store";
import { useDatasetStore } from "@/lib/dataHub/store/datasetStore";
import type { DataSource } from "@/lib/dataHub/types";
import type { DataFrame, PipelineStep } from "../types";

/** The rows of a step's result that come back to the page to be shown. */
export const ENGINE_PREVIEW_ROWS = 5000;

/** A step's whole result, kept in the engine as the query that makes it. */
export interface EngineFrame {
  /** A complete SELECT over the tables registered with `prepFlowEngine()`. */
  sql: string;
  totalRows: number;
  /** What the steps that made the table wrote into its metadata (the picture shape of a resize), which the query itself cannot hold. */
  metadata?: Record<string, unknown>;
}

let shared: Promise<EngineHandle> | null = null;

/** The engine PrepFlow's large tables are read and folded in (one connection for the page, opened when first needed). */
export function prepFlowEngine(): Promise<EngineHandle> {
  if (!shared) {
    shared = createEngine();
    shared.catch(() => {
      shared = null;
    });
  }
  return shared;
}

/** What a table carried in its metadata and what the step that made it from that table adds (the later setting wins): undefined when neither has anything. */
export function mergedMetadata(before: Record<string, unknown> | undefined, added: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  const merged = { ...before, ...added };
  return Object.keys(merged).length > 0 ? merged : undefined;
}

/** The first rows of a query and how many it has, as a step's result shows them. */
export async function previewOf(engine: EngineHandle, sql: string): Promise<{ df: DataFrame; frame: EngineFrame }> {
  const counted = await engine.query(`SELECT count(*) AS n FROM (${sql}) AS prepflow_count`);
  const totalRows = Number(counted.rows[0]?.[0] ?? 0);
  const df = engineResultToDataFrame(await engine.query(`SELECT * FROM (${sql}) AS prepflow_preview LIMIT ${ENGINE_PREVIEW_ROWS}`));
  return { df, frame: { sql, totalRows } };
}

/** Whether PrepFlow reads a dataset in the engine instead of into the page: one too big for the page (toLegacyDataSource.ts `engineRead`). */
export function readsInEngine(source: DataSource): boolean {
  return source.access === "cursor" && !!source.engineRead;
}

/**
 * Whether PrepFlow reads a dataset in the engine although the page holds its rows: an inline dataset of a Data Hub version that has at least `inlineFlowEngineMinRows()` rows (null: never).
 * One that only previews a larger table, or is a live database query, is not the engine's: the version it would read is not the rows the page has (the Dashboard's rule, D-46).
 */
export function readsInlineInEngine(source: DataSource, minRows: number | null = inlineFlowEngineMinRows()): boolean {
  return (
    minRows !== null &&
    source.access === "inline" &&
    !!source.versionId &&
    !source.queryBacked &&
    !source.databaseToken &&
    source.sourceKind !== "databaseQuery" &&
    !source.inlineSpillKey &&
    source.rows.length >= minRows
  );
}

/** A dataset's version registered with PrepFlow's engine, as a Source node's result: its first rows and the query that reads it all. */
export async function engineSource(source: DataSource): Promise<{ df: DataFrame; frame: EngineFrame }> {
  const projectId = getActiveProject()?.id;
  const version = source.versionId ? useDatasetStore.getState().versions[source.versionId] : undefined;
  if (!projectId || !version) throw new Error(`"${source.name}" is not in this project's library, so the data engine cannot read it.`);
  const engine = await prepFlowEngine();
  const key = `${projectId}:${version.id}`;
  let reader = readers.get(key);
  if (!reader) {
    reader = import("@/lib/pipelines/assets/registerDatasetVersionTable").then((m) => m.registerDatasetVersionTable(projectId, version, engine, `prepflow-${version.id}`));
    readers.set(key, reader);
    reader.catch(() => readers.delete(key));
  }
  return previewOf(engine, `SELECT * FROM ${await reader}`);
}

/** Each version's file is registered once (by project and version). */
const readers = new Map<string, Promise<string>>();

/** The step written onto the input's query, or null when it does not fold (the step needs the rows in the page). What it says about the run (a check's lines and verdict) comes with it. */
export async function foldOnEngine(engine: EngineHandle, step: PipelineStep, input: EngineFrame): Promise<FoldResult | null> {
  const typed = await foldTypedStep(step, input.sql, engine);
  return typed !== undefined ? typed : foldStep(input.sql, step);
}

/** A table the page holds, written into the engine so a step that reads two tables can read it next to one the engine holds: the query that reads it. */
async function frameSql(engine: EngineHandle, df: DataFrame): Promise<string> {
  const parquet = await dataFrameToParquet(engine, df);
  const name = `prepflow-frame-${crypto.randomUUID()}.parquet`;
  await engine.registerFile(name, new File([new Uint8Array(parquet.bytes)], name));
  return `SELECT * FROM read_parquet(${quoteLiteral(name)})`;
}

/** A join or a union of two tables, one or both held by the engine (the other, if the page holds it, is written into the engine first), as one query. Null when it does not fold. */
export async function foldMultiOnEngine(engine: EngineHandle, step: PipelineStep, inputs: { df: DataFrame; engine?: EngineFrame }[]): Promise<FoldResult | null> {
  // a step that reads two or more tables and writes a table of its own: each table the engine holds is read whole and the step's own code runs on them (foldReport.ts)
  if (MULTI_REPORT_STEPS.has(step.transformId)) return foldMultiReport(step, inputs.map((i) => (i.engine ? { sql: i.engine.sql } : { df: i.df })), engine);
  if (inputs.length !== 2 || (step.transformId !== "join" && step.transformId !== "union")) return null;
  const [left, right] = await Promise.all(inputs.map((i) => (i.engine ? i.engine.sql : frameSql(engine, i.df))));
  return step.transformId === "join" ? foldJoin(step.params as Record<string, unknown>, left, right, engine) : foldUnion(step.params as Record<string, unknown>, left, right, engine);
}

/** The tables a step that is not SQL is run on, in the page: each input the engine holds is read whole (up to `WHOLE_READ_MAX_ROWS`), the others are the page's own. Null when one is too big. */
export async function wholeInputs(engine: EngineHandle, inputs: { df: DataFrame; engine?: EngineFrame }[]): Promise<DataFrame[] | null> {
  if (inputs.some((i) => i.engine && i.engine.totalRows > WHOLE_READ_MAX_ROWS)) return null;
  return Promise.all(inputs.map(async (i) => {
    if (!i.engine) return i.df;
    const read = engineResultToDataFrame(await engine.query(`SELECT * FROM (${i.engine.sql}) AS prepflow_whole`));
    return i.engine.metadata ? { ...read, metadata: { ...read.metadata, ...i.engine.metadata } } : read;
  }));
}

/** Why a step cannot run on a table the engine holds. */
export function notFoldedMessage(stepName: string, totalRows: number): string {
  return `${stepName} runs in the page, and this table has ${totalRows.toLocaleString("en-US")} rows, more than the ${WHOLE_READ_MAX_ROWS.toLocaleString("en-US")} a step in the page reads. The steps before it ran in the data engine. Put a step that keeps fewer rows (a filter or a sample) before it, or use a step that runs in SQL.`;
}

/** The note a step that ran in the engine shows. */
export function engineRunNote(totalRows: number): string {
  return `Ran in the data engine over ${totalRows.toLocaleString("en-US")} row(s); the first ${Math.min(totalRows, ENGINE_PREVIEW_ROWS).toLocaleString("en-US")} are shown here.`;
}
