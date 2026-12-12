// lib/dataHub/cursor.ts

import { parseDelimitedRows } from "./parse/csv";
import { parseJSONLRows } from "./parse/jsonl";
import { getBlob } from "./storage";
import { getBlobByHash } from "./storage/opfs";
import { getActiveProject } from "@/lib/project-store";
import type { CursorDataSource, DataHubCell, RowIndex } from "./types";
import { dataRowIndex, delimiterForFormat } from "./lineCursorFormat";

export interface DatasetCursor {
  totalRows: number;
  headers: string[];
  /** Reads rows [start, end) without loading anything outside that window. */
  getRows(start: number, end: number): Promise<DataHubCell[][]>;
  /** Cheap, already-computed at index time. */
  getSampleRows(n: number): Promise<DataHubCell[][]>;
  /**
   * `n` rows drawn at random from the whole table, the same ones for the same seed (what a person wants of a sample to train on: the first rows of a sorted file are not
   * representative). Only a cursor the data engine reads has it; the others page through a file and have only their first rows (`getSampleRows`).
   */
  getRandomSample?(n: number, seed: number): Promise<DataHubCell[][]>;
}

export async function openCursor(
  blobKey: string,
  headers: string[],
  index: RowIndex,
  parseRows: (text: string) => DataHubCell[][],
): Promise<DatasetCursor> {
  // blobKey holds either a real, chunk-3 per-project content hash (or a "legacy-<opfsKey>"
  // placeholder) for a dataset ingested since the cursor-mode wiring below, or — for anything
  // ingested before it — a literal flat OPFS key from the old, un-namespaced storage. Try the
  // per-project resolver first (it transparently handles both a real hash and a legacy-prefixed
  // one); a raw flat key doesn't match either shape there and resolves to null, so this falls
  // through to the old direct lookup with zero behavior change for any dataset created before
  // this. No new parameter needed — getActiveProject() is a plain, non-hook accessor already
  // used this way from other non-component lib files (toLegacyDataSource.ts, migrate.ts).
  const projectId = getActiveProject()?.id;
  const file = (projectId ? await getBlobByHash(projectId, blobKey) : null) ?? (await getBlob(blobKey));

  if (!file) throw new Error(`Dataset blob missing: ${blobKey}`);
  const normalized = dataRowIndex(index, "csv");

  const getRows = async (start: number, end: number) => {
    const from = Math.max(0, Math.floor(start));
    const to = Math.min(normalized.totalRows, Math.floor(end));
    if (to <= from) return [];
    const byteStart = normalized.offsets[from + normalized.headerRows!];
    if (byteStart === undefined) throw new Error("The row index is incomplete. Re-import this dataset.");
    const byteEnd = normalized.offsets[to + normalized.headerRows!] ?? file.size;
    const slice = file.slice(byteStart, byteEnd);
    const text = await slice.text();
    return parseRows(text);
    // const result = Papa.parse<string[]>(text, { skipEmptyLines: true });
    // return result.data.map((row) =>
    //   row.map((cell) => {
    //     const n = Number(cell);
    //     return isNaN(n) || cell === "" ? cell : n;
    //   }),
    // );
  };

  return {
    totalRows: normalized.totalRows,
    headers,
    getRows,
    getSampleRows: (n: number) => getRows(0, Math.min(n, normalized.totalRows)),
  };
}

/** The engine the cursors read through (one per page, opened on first use), and each dataset version's table in it, registered once. */
let cursorEngine: Promise<import("./engine/types").EngineHandle> | null = null;
const cursorTables = new Map<string, Promise<string>>();

/**
 * A dataset too large to hold in the page that has no line index, read through the data engine: the dataset version's file registered once, and a window of rows asked
 * for with LIMIT and OFFSET (the engine keeps a file's rows in their order). Cells are what the page's own read of the file gives (toLegacyDataSource.ts).
 */
async function openEngineCursor(source: CursorDataSource): Promise<DatasetCursor> {
  const { engine, reader } = await engineTableFor(source);
  const cell = (value: unknown): DataHubCell => (value === null || value === undefined ? null : typeof value === "number" || typeof value === "string" || typeof value === "boolean" ? value : String(value));
  const getRows = async (start: number, end: number): Promise<DataHubCell[][]> => {
    const from = Math.max(0, Math.floor(start));
    const to = Math.min(source.totalRows, Math.floor(end));
    if (to <= from) return [];
    const result = await engine.query(`SELECT * FROM ${reader} LIMIT ${to - from} OFFSET ${from}`);
    return result.rows.map((row) => row.map(cell));
  };
  const getRandomSample = async (n: number, seed: number): Promise<DataHubCell[][]> => {
    const count = Math.max(0, Math.floor(n));
    if (count === 0) return [];
    const result = await engine.query(randomSampleSql(reader, count, seed));
    return result.rows.map((row) => row.map(cell));
  };
  return { totalRows: source.totalRows, headers: source.headers, getRows, getSampleRows: (n: number) => getRows(0, n), getRandomSample };
}

/** The engine a dataset too large for the page is read through and the query (a `FROM` operand) that reads all of its rows in their order. The same table for every caller: the version's file is registered once. */
export async function engineTableFor(source: CursorDataSource): Promise<{ engine: import("./engine/types").EngineHandle; reader: string }> {
  const projectId = getActiveProject()?.id;
  const { useDatasetStore } = await import("./store/datasetStore");
  const version = source.versionId ? useDatasetStore.getState().versions[source.versionId] : undefined;
  if (!projectId || !version) throw new Error(`"${source.name}" is not in this project's library, so the data engine cannot read it.`);
  cursorEngine ??= import("./engine").then((m) => m.createEngine());
  let engine: import("./engine/types").EngineHandle;
  try {
    engine = await cursorEngine;
  } catch (error) {
    cursorEngine = null;
    throw error;
  }
  const key = `${projectId}:${version.id}`;
  let table = cursorTables.get(key);
  if (!table) {
    table = import("@/lib/pipelines/assets/registerDatasetVersionTable").then((m) => m.registerDatasetVersionTable(projectId, version, engine, `cursor-${version.id}`));
    cursorTables.set(key, table);
    table.catch(() => cursorTables.delete(key));
  }
  return { engine, reader: await table };
}

/**
 * The query that draws `rows` rows at random from a table the engine reads, the same ones for the same seed: reservoir sampling, so every row has the same chance and
 * the engine reads the table once.
 */
export function randomSampleSql(reader: string, rows: number, seed: number): string {
  return `SELECT * FROM ${reader} USING SAMPLE reservoir(${Math.max(1, Math.floor(rows))} ROWS) REPEATABLE (${Math.abs(Math.floor(seed)) % 2_147_483_647})`;
}

/**
 * The most rows a reader that needs every row in the page (a script's `hubData`, a PrepFlow step that is not SQL) reads from a dataset the data engine holds, while it runs.
 * The page's registry holds far fewer (`LEGACY_INLINE_MAX_ROWS`, toLegacyDataSource.ts): a table between the two is read from the engine when it is needed and let go afterwards,
 * which is the heap a person pays only while the run is going. About 80 MB for 200,000 rows (docs/mvs/spikes.md, "The page's heap for an inline dataset").
 */
export const WHOLE_READ_MAX_ROWS = 200_000;

/** A dataset the data engine reads (`engineRead`) with more rows than a reader can take into the page at once is not read whole: the reader is told so, by name, instead of running the page out of memory. */
export function assertWholeReadable(source: CursorDataSource, reader: string): void {
  if (!source.engineRead || source.totalRows <= WHOLE_READ_MAX_ROWS) return;
  throw new Error(
    `"${source.name}" has ${source.totalRows.toLocaleString("en-US")} rows, more than the ${WHOLE_READ_MAX_ROWS.toLocaleString("en-US")} ${reader} can read into the page. Use a smaller version of it (a sample or a filter in Transform), or work on it where the data engine reads it (Dashboard, Transform).`,
  );
}

export async function openCursorForSource(
  source: CursorDataSource,
): Promise<DatasetCursor> {
  if (source.engineRead) return openEngineCursor(source);
  const formatId = source.formatId ?? source.format ?? "csv";
  const index = dataRowIndex(source.rowIndex, formatId);
  if (formatId === "jsonl") {
    return openCursor(source.blobKey, source.headers, index, (text) =>
      parseJSONLRows(text, source.headers),
    );
  }
  const delimiter = index.delimiter ?? delimiterForFormat(formatId) ?? ",";
  return openCursor(source.blobKey, source.headers, index, (text) =>
    parseDelimitedRows(text, delimiter),
  );
}
