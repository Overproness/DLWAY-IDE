// Fit and Apply preprocessing over a table the page cannot hold (more than ML_MAX_ROWS rows), in the data engine: plan 19 P step 4b and the fitted states of steps that ran there
// (lib/dataHub/transform/fitOnEngine.ts). The rows never come into the page: each partition of the split table is a query, the steps are written onto it (learning from the train rows
// alone, then applying what they learned to validation and test), and the result is one query that the engine writes out as the new version (publishQueryAsVersion).
//
// It answers as the in-memory run does (fitPreprocessingAdapter.ts, applyPreprocessingAdapter.ts), with the same messages where there is one, and refuses a pipeline with a step that
// does not run in SQL, naming it.
import type { EngineHandle } from "@/lib/dataHub/engine/types";
import { quoteIdent, quoteLiteral } from "@/lib/dataHub/engine/sql";
import { applyStepsOnEngine, fitStepsOnEngine } from "@/lib/dataHub/transform/fitOnEngine";
import { engineResultToDataFrame } from "@/lib/dataHub/transform/loadDatasetSource";
import type { ColumnType, FittedStepState, PipelineStep } from "@/lib/ml/preprocessing/types";

/** The most rows one of these runs writes out (the file's bytes come into the page once, to be stored). */
export const ENGINE_PREPROCESSING_MAX_ROWS = 20_000_000;

type Part = "train" | "val" | "test";

export interface EnginePartitions {
  train: string;
  val: string | null;
  test: string | null;
  counts: Record<Part, number>;
}

const names = async (engine: EngineHandle, sql: string): Promise<string[]> => (await engine.query(`SELECT * FROM (${sql}) AS part_schema LIMIT 0`)).columns.map((c) => c.name);

/** The table cut into its train, validation and test rows by its `split` column (a text column that holds only those words), each without the column. A message when it cannot be. */
export async function splitPartitions(engine: EngineHandle, tableSql: string): Promise<{ ok: true; parts: EnginePartitions } | { ok: false; message: string }> {
  const described = await engine.query(`DESCRIBE SELECT * FROM ${tableSql}`);
  const split = described.rows.find((r) => String(r[0]) === "split");
  if (!split) return { ok: false, message: 'The data has no "split" column, connect this step to a Split Dataset step.' };
  const counted = await engine.query(
    `SELECT count(*) FILTER (WHERE split = 'train'), count(*) FILTER (WHERE split = 'val'), count(*) FILTER (WHERE split = 'test'), count(*) FROM ${tableSql}`,
  );
  const [train, val, test, all] = (counted.rows[0] ?? []).map(Number);
  // A split column that is not text holds no word at all: every row is another value.
  const isText = /^(VARCHAR|TEXT|STRING)/i.test(String(split[1]));
  const other = isText ? all - train - val - test : all;
  if (other > 0) return { ok: false, message: `${other} row(s) have a "split" value other than train, val or test.` };
  if (train === 0) return { ok: false, message: 'The "split" column has no "train" rows to fit on.' };
  const of = (word: Part): string => `SELECT * EXCLUDE (split) FROM ${tableSql} WHERE split = ${quoteLiteral(word)}`;
  return { ok: true, parts: { train: of("train"), val: val > 0 ? of("val") : null, test: test > 0 ? of("test") : null, counts: { train, val, test } } };
}

/** Why a pipeline cannot run on a table this big, for a person. */
export const tooBigReason = (rows: number, limit: number, step: { label: string; reason: string }): string =>
  `The data has ${rows.toLocaleString()} rows, more than the ${limit.toLocaleString()} preprocessing in the browser holds, so every step must run in the data engine (SQL), and "${step.label}" ${step.reason}. Put a step that keeps fewer rows before it, or take a sample of the data first.`;

export interface EngineFitOutput {
  /** The result's rows: train, then validation, then test, each with its `split` word as the last column. */
  sql: string;
  fittedStates: Record<string, FittedStepState>;
  inputColumns: { name: string; type: ColumnType }[];
  outputColumns: string[];
}

/** Fits `steps` on the train rows and applies them to the validation and test rows, all in the engine. */
export async function fitSplitOnEngine(
  engine: EngineHandle,
  steps: PipelineStep[],
  parts: EnginePartitions,
): Promise<{ ok: true; output: EngineFitOutput } | { ok: false; failure: { label: string; reason: string; part?: Part }; message?: string }> {
  const fitted = await fitStepsOnEngine(engine, steps, parts.train);
  if (!fitted.ok) return { ok: false, failure: fitted.failure };
  const outputs: { part: Part; sql: string }[] = [{ part: "train", sql: fitted.sql }];
  for (const part of ["val", "test"] as const) {
    if (!parts[part]) continue;
    const applied = await applyStepsOnEngine(engine, steps, fitted.fittedStates, parts[part]!);
    if (!applied.ok) return { ok: false, failure: { ...applied.failure, part } };
    outputs.push({ part, sql: applied.sql });
  }
  const trainNames = await names(engine, outputs[0].sql);
  for (const out of outputs.slice(1)) {
    const other = await names(engine, out.sql);
    if (other.length !== trainNames.length || other.some((n, i) => n !== trainNames[i])) {
      return { ok: false, failure: { label: "", reason: "" }, message: `The steps produced different columns for different partitions (${trainNames.join(", ")} vs ${other.join(", ")}), so they can't be stacked.` };
    }
  }
  const input = engineResultToDataFrame(await engine.query(`SELECT * FROM (${parts.train}) AS fit_input LIMIT 0`));
  const select = (o: { part: Part; sql: string }): string => `SELECT *, ${quoteLiteral(o.part)} AS ${quoteIdent("split")} FROM (${o.sql})`;
  return {
    ok: true,
    output: {
      sql: outputs.map(select).join(" UNION ALL "),
      fittedStates: fitted.fittedStates,
      inputColumns: input.columns.map((c) => ({ name: c.name, type: c.type })),
      outputColumns: trainNames,
    },
  };
}

/** A fitted pipeline's steps written onto a table with what they learned. */
export async function applyOnEngine(engine: EngineHandle, steps: PipelineStep[], fittedStates: Record<string, FittedStepState>, tableSql: string) {
  return applyStepsOnEngine(engine, steps, fittedStates, `SELECT * FROM ${tableSql}`);
}
