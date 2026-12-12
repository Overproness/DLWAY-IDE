// A step that does not fold to SQL, run over a table the data engine holds, a slice at a time (plan 19 D, docs/native-port/19). The page cannot hold the table, so the step is run on
// slices of it: the table is kept once in the engine, `chunkRows` rows at a time are read into the page as a DataFrame, the step runs on them exactly as it does on a whole table in
// the page, and each slice's result is written back to the engine as a file; the next step reads all the files as one table. Only a step whose result for a row depends on that row alone
// may run this way (`isRowWise`, rowWise.ts): for any other the slices would not give the whole table's result, so the run stops with the reason, as before.
import type { EngineHandle } from "@/lib/dataHub/engine/types";
import { dataFrameToParquet } from "@/lib/dataHub/engine/dataFrameToParquet";
import { quoteIdent, quoteLiteral } from "@/lib/dataHub/engine/sql";
import { engineResultToDataFrame } from "@/lib/dataHub/transform/loadDatasetSource";
import type { DataFrame } from "../types";
import type { EngineFrame } from "./engineSteps";

/** How many rows of the table the page holds at a time. Mutable so a test can use a small slice. */
export const chunking = { rows: 50_000 };

/** The files each node's last chunked run left in the engine, dropped when the node runs again. */
const filesByNode = new Map<string, { engine: EngineHandle; names: string[] }>();

/** Drops the files a node's earlier chunked run wrote into the engine. */
export async function dropChunkFiles(nodeId: string): Promise<void> {
  const held = filesByNode.get(nodeId);
  if (!held) return;
  filesByNode.delete(nodeId);
  await Promise.all(held.names.map((name) => held.engine.dropFile(name).catch(() => {})));
}

export interface ChunkedRun {
  /** A complete SELECT that reads every slice's result, in order. */
  sql: string;
  /** What the step said about the first slice (the others would only repeat it with other counts). */
  notes: string[];
  chunks: number;
  /** false when a check of the step failed on any slice (a step that says nothing about it leaves this undefined). */
  assertionPassed?: boolean;
}

/** What the step gave on one slice (graphRunner.ts `runStepOnMainThread`, which this file does not import: that file imports this one). */
export type RunSlice = (slice: DataFrame) => Promise<{ df: DataFrame; log: string[]; assertionPassed?: boolean } | null>;

export async function runStepInChunks(engine: EngineHandle, nodeId: string, stepName: string, run: RunSlice, input: EngineFrame): Promise<ChunkedRun> {
  await dropChunkFiles(nodeId);
  const rows = Math.max(1, Math.floor(chunking.rows));
  const tag = crypto.randomUUID().slice(0, 8);
  const held = quoteIdent(`__pf_chunks_${tag}`);
  const written: string[] = [];
  const notes: string[] = [];
  let assertionPassed: boolean | undefined;
  // The input is kept once, in the order the query gives it, so every slice is a stretch of the same table (a query asked for again at an offset need not give the same order,
  // and an upstream step would be worked out again for each slice).
  await engine.query(`CREATE TEMP TABLE ${held} AS SELECT * FROM (${input.sql}) AS pf_input`);
  try {
    for (let offset = 0; offset < Math.max(1, input.totalRows); offset += rows) {
      const slice = engineResultToDataFrame(await engine.query(`SELECT * FROM ${held} LIMIT ${rows} OFFSET ${offset}`));
      const result = await run(slice);
      if (!result) throw new Error(`${stepName} could not run on a slice of the table.`);
      if (offset === 0) notes.push(...result.log);
      if (result.assertionPassed === false) {
        assertionPassed = false;
        if (offset !== 0) notes.push(...result.log);
      } else if (result.assertionPassed === true && assertionPassed === undefined) assertionPassed = true;
      const parquet = await dataFrameToParquet(engine, result.df);
      // A file name is never reused for other bytes: the engine keeps what it learned about a name (a Parquet file's footer) after the file is gone.
      const name = `pf-chunk-${tag}-${String(written.length).padStart(6, "0")}.parquet`;
      await engine.registerFile(name, new File([new Uint8Array(parquet.bytes)], name));
      written.push(name);
    }
  } catch (error) {
    await Promise.all(written.map((name) => engine.dropFile(name).catch(() => {})));
    throw error;
  } finally {
    await engine.query(`DROP TABLE IF EXISTS ${held}`).catch(() => {});
  }
  filesByNode.set(nodeId, { engine, names: written });
  return {
    sql: `SELECT * FROM read_parquet([${written.map(quoteLiteral).join(", ")}], union_by_name = true)`,
    notes,
    chunks: written.length,
    ...(assertionPassed === undefined ? {} : { assertionPassed }),
  };
}
