// Scores a table too big to hold as rows: it is read a CHUNK at a time through the engine, each chunk goes to the model in ONE TF.js worker that stays up for the whole table, and
// each chunk's output (the chunk's own columns, exactly as the engine holds them, plus the predictions) is written as one Parquet file. The files are the PARTITIONS of the result
// (lib/dataHub/partitions/manifest.ts), so nothing ever holds more than a chunk: not as JavaScript rows, not as a combined file.
//
// The chunk's rows are joined to their predictions by position inside the engine (a chunk is read into a small temporary table once, so both sides see the same rows in the
// same order). The worker asks for work with dlway.pull and hands back each chunk's predictions with the next ask (TfjsClient's onPull), so a cancel — which terminates the
// worker — leaves nothing half-written that a version points at: the version is only published after the last chunk.
//
// The rules are the batch step's own: a row whose feature values are missing or not numbers is kept, left without a prediction, and marked in `prediction_status` (or the run
// fails, by choice); every input row appears in the output in its original order, with a `row_id`.

import type { EngineHandle } from "@/lib/dataHub/engine/types";
import { quoteIdent, quoteLiteral } from "@/lib/dataHub/engine/sql";
import { dataFrameToParquet } from "@/lib/dataHub/engine/dataFrameToParquet";
import { MANIFEST_KIND, partitionFilePath, partitionReaderSql, registeredPartitionName, type PartitionEntry, type PartitionManifest } from "@/lib/dataHub/partitions/manifest";
import { putBlob, getBlobByHash } from "@/lib/dataHub/storage/opfs";
import type { ModelArtifactFile } from "@/lib/ml/modelArtifact";
import { decodeClassification, decodeRegression, rowMatchesClasses } from "@/lib/ml/predictions";
import type { Column, DataFrame } from "@/lib/ml/preprocessing/types";
import type { TfjsWorkerLike } from "@/lib/runtime/tfjsClient";
import { streamPredictions } from "./streamPredictions";
import { isTransientTfjsFailure, TfjsRunCancelled } from "./tfjsRun";

export const DEFAULT_CHUNK_ROWS = 20_000;
export const STATUS_OK = "ok";
export const STATUS_BAD_FEATURES = "missing_or_invalid_features";

export interface PredictInChunksInput {
  projectId: string;
  engine: EngineHandle;
  /** SQL that reads the whole input table (registerDatasetVersionTable's answer). */
  tableSql: string;
  totalRows: number;
  /** The table's columns, in order, with the engine's own type names. */
  columns: { name: string; type: string }[];
  featureNames: string[];
  artifact: ModelArtifactFile;
  head: { index: number; name: string | null; taskType: string; classNames: string[]; multi: boolean };
  includeProbabilities: boolean;
  onBadRows: "mark" | "fail";
  chunkRows?: number;
  batchSize?: number;
  signal?: AbortSignal;
  workerFactory?: () => TfjsWorkerLike;
  label?: string;
  onWaiting?: (message: string) => void;
  onProgress?: (done: number, total: number) => void;
  onOutput?: (text: string, level?: string) => void;
}

export type PredictInChunksResult =
  | {
      ok: true;
      manifest: PartitionManifest;
      scored: number;
      unscored: number;
      names: { rowId: string | null; prediction: string; confidence: string | null; probabilities: string[]; status: string };
    }
  | { ok: false; message: string; transient?: boolean; cancelled?: boolean };

/** `wanted` if no column has that name yet, else `wanted_2`, `wanted_3`, … */
function freeName(taken: Set<string>, wanted: string): string {
  let name = wanted;
  for (let n = 2; taken.has(name); n++) name = `${wanted}_${n}`;
  taken.add(name);
  return name;
}

/** The engine's reading of a column as a number for the model: a boolean or text that is not a number is "no value" (the row is not scored), as the batch step reads it. */
function featureSql(name: string): string {
  const id = quoteIdent(name);
  return `CASE WHEN typeof(${id}) = 'BOOLEAN' THEN NULL ELSE TRY_CAST(${id} AS DOUBLE) END`;
}

export async function predictInChunks(input: PredictInChunksInput): Promise<PredictInChunksResult> {
  const { engine, projectId, head } = input;
  const chunkRows = Math.max(1, input.chunkRows ?? DEFAULT_CHUNK_ROWS);
  const isRegression = head.taskType === "regression";
  const classNames = head.classNames;
  const suffix = head.multi ? `_${head.name}` : "";

  const columnNames = input.columns.map((c) => c.name);
  const missing = input.featureNames.filter((f) => !columnNames.includes(f));
  if (missing.length > 0) return { ok: false, message: `The data is missing the model's feature column(s): ${missing.join(", ")}.` };

  // The names of what is added, never colliding with a column the table has.
  const taken = new Set(columnNames);
  const rowIdName = columnNames.includes("row_id") ? null : freeName(taken, "row_id");
  const names = {
    rowId: rowIdName,
    prediction: freeName(taken, `prediction${suffix}`),
    confidence: isRegression ? null : freeName(taken, `prediction_confidence${suffix}`),
    probabilities: !isRegression && input.includeProbabilities ? classNames.map((c) => freeName(taken, `prob${suffix}_${c}`)) : ([] as string[]),
    status: freeName(taken, "prediction_status"),
  };

  const tag = Math.random().toString(36).slice(2, 8);
  const chunkTable = `__chunk_${tag}`;
  const partitions: PartitionEntry[] = [];
  let scoredTotal = 0;
  let unscoredTotal = 0;
  let next = 0;
  let done = 0;

  interface Chunk {
    index: number;
    rows: number;
    /** Which rows of the chunk are scored, in order; the rest are left without a prediction. */
    scored: number[];
    features: Float32Array;
  }

  /** Reads the next chunk into the temporary table and its scorable rows' features. Null when the table is finished. */
  const readChunk = async (): Promise<Chunk | null> => {
    const offset = next * chunkRows;
    if (offset >= input.totalRows) return null;
    const index = next++;
    await engine.query(`DROP TABLE IF EXISTS ${quoteIdent(chunkTable)}`);
    const rowId = rowIdName ? `CAST(${offset} + row_number() OVER () - 1 AS BIGINT) AS ${quoteIdent(rowIdName)}, ` : "";
    await engine.query(`CREATE TEMP TABLE ${quoteIdent(chunkTable)} AS SELECT ${rowId}* FROM (SELECT * FROM ${input.tableSql} LIMIT ${chunkRows} OFFSET ${offset}) AS src`);
    const result = await engine.query(`SELECT ${input.featureNames.map(featureSql).join(", ")} FROM ${quoteIdent(chunkTable)}`);
    const width = input.featureNames.length;
    const scored: number[] = [];
    const flat = new Float32Array(result.rows.length * width);
    let at = 0;
    result.rows.forEach((row, r) => {
      let usable = true;
      for (let c = 0; c < width; c++) {
        const v = row[c];
        if (v === null || v === undefined || typeof v !== "number" || Number.isNaN(v)) {
          usable = false;
          break;
        }
      }
      if (!usable) return;
      scored.push(r);
      for (let c = 0; c < width; c++) flat[at++] = row[c] as number;
    });
    return { index, rows: result.rows.length, scored, features: flat.subarray(0, at) };
  };

  /** Writes a chunk's rows with their predictions as one partition. `predictions` is one output row per scored row, or null when none was scored. */
  const writeChunk = async (chunk: Chunk, predictions: Float32Array | null, outputWidth: number): Promise<void> => {
    const n = chunk.rows;
    const prediction: Column = { name: names.prediction, type: isRegression ? "float64" : "string", values: new Array(n).fill(null) };
    const confidence: Column | null = names.confidence ? { name: names.confidence, type: "float64", values: new Array(n).fill(null) } : null;
    const probabilities: Column[] = names.probabilities.map((name) => ({ name, type: "float64", values: new Array(n).fill(null) }));
    const status: Column = { name: names.status, type: "string", values: new Array(n).fill(STATUS_BAD_FEATURES) };
    chunk.scored.forEach((rowIndex, k) => {
      const row = predictions ? Array.from(predictions.subarray(k * outputWidth, (k + 1) * outputWidth)) : [];
      status.values[rowIndex] = STATUS_OK;
      if (isRegression) {
        prediction.values[rowIndex] = decodeRegression(row);
        return;
      }
      const decoded = decodeClassification(row, classNames);
      prediction.values[rowIndex] = decoded.label;
      if (confidence) confidence.values[rowIndex] = decoded.confidence;
      probabilities.forEach((column, c) => (column.values[rowIndex] = decoded.probabilities[c]));
    });
    const frame: DataFrame = { rowCount: n, columns: [prediction, ...(confidence ? [confidence] : []), ...probabilities, status] };
    // A file name is never reused for other bytes: the engine keeps what it learned about a name (a Parquet file's footer) after the file is gone.
    const predFile = `__preds_${tag}_${chunk.index}.parquet`;
    const outFile = `__out_${tag}_${chunk.index}.parquet`;
    const predsParquet = await dataFrameToParquet(engine, frame);
    await engine.registerFile(predFile, new File([new Uint8Array(predsParquet.bytes)], predFile));
    try {
      await engine.query(
        `COPY (SELECT ${quoteIdent(chunkTable)}.*, p.* FROM ${quoteIdent(chunkTable)} POSITIONAL JOIN read_parquet(${quoteLiteral(predFile)}) AS p) TO ${quoteLiteral(outFile)} (FORMAT PARQUET, COMPRESSION ZSTD)`,
      );
      const bytes = await engine.readFile(outFile);
      const stored = await putBlob(projectId, new File([new Uint8Array(bytes)], "chunk.parquet", { type: "application/vnd.apache.parquet" }));
      const key = String(chunk.index + 1).padStart(6, "0");
      partitions.push({ key, path: partitionFilePath(key), rowCount: n, bytes: stored.size, hash: stored.hash });
    } finally {
      await engine.dropFile(predFile).catch(() => {});
      await engine.dropFile(outFile).catch(() => {});
    }
    scoredTotal += chunk.scored.length;
    unscoredTotal += n - chunk.scored.length;
    done += n;
    input.onProgress?.(done, input.totalRows);
  };

  /** The next chunk with something to score, writing any chunk with nothing to score as it passes. */
  const nextScorable = async (): Promise<Chunk | null> => {
    for (;;) {
      const chunk = await readChunk();
      if (!chunk) return null;
      if (input.onBadRows === "fail" && chunk.scored.length < chunk.rows) {
        throw new Error(`${(chunk.rows - chunk.scored.length).toLocaleString()} row(s) in rows ${(chunk.index * chunkRows + 1).toLocaleString()}–${(chunk.index * chunkRows + chunk.rows).toLocaleString()} have a missing or non-numeric feature value; this step is set to fail rather than skip them.`);
      }
      if (chunk.scored.length > 0) return chunk;
      await writeChunk(chunk, null, 0);
    }
  };

  try {
    await streamPredictions<Chunk>({
      artifact: input.artifact,
      headIndex: head.index,
      batchSize: input.batchSize,
      signal: input.signal,
      workerFactory: input.workerFactory,
      label: input.label,
      onWaiting: input.onWaiting,
      onOutput: input.onOutput,
      nextPage: async () => {
        const chunk = await nextScorable();
        return chunk ? { rows: chunk.scored.length, width: input.featureNames.length, features: chunk.features, meta: chunk } : null;
      },
      onPredictions: async (page, predictions, width) => {
        const chunk = page.meta!;
        const first = Array.from(predictions.subarray(0, width));
        if (!isRegression && !rowMatchesClasses(first, classNames)) throw new Error(`The model returned ${width} output value(s) per row, but it records ${classNames.length} classes.`);
        await writeChunk(chunk, predictions, width);
      },
    });
  } catch (err) {
    if (err instanceof TfjsRunCancelled) return { ok: false, message: "Cancelled.", cancelled: true };
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, message: `Prediction failed: ${message}`, transient: isTransientTfjsFailure(err) };
  } finally {
    await engine.query(`DROP TABLE IF EXISTS ${quoteIdent(chunkTable)}`).catch(() => {});
  }
  if (partitions.length === 0) return { ok: false, message: "The data has no rows to predict." };
  if (scoredTotal === 0) return { ok: false, message: "No row has a numeric value for every feature the model needs, so nothing could be predicted." };

  // The partitions' own column types (what the engine reads them as), for the manifest.
  const registered: string[] = [];
  let columns: { name: string; type: string }[] = [];
  try {
    for (let i = 0; i < partitions.length; i++) {
      const file = await getBlobByHash(projectId, partitions[i].hash);
      if (!file) throw new Error(`Chunk ${partitions[i].key} was written but cannot be read back.`);
      const name = registeredPartitionName(`__describe_${tag}`, i);
      await engine.registerFile(name, file);
      registered.push(name);
    }
    const described = await engine.query(`DESCRIBE SELECT * FROM ${partitionReaderSql(registered)}`);
    columns = described.rows.map((r) => ({ name: String(r[0]), type: String(r[1]) }));
  } finally {
    for (const name of registered) await engine.dropFile(name).catch(() => {});
  }
  return { ok: true, manifest: { kind: MANIFEST_KIND, version: 1, partitionColumn: null, columns, partitions }, scored: scoredTotal, unscored: unscoredTotal, names };
}
