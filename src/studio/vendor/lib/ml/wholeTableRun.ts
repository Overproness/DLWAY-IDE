// Training the Model Builder's graph on a table the data engine holds, over every row, in the browser: the table is too big for the page (more rows than it holds as objects), so the
// page never holds it. What the page does instead:
//
//   1. The engine writes a table of what the model reads (the feature columns, the targets) with a `split` column: 80% "train", 20% "val", drawn at random, or from every class of a
//      classification target (lib/pipelines/data/splitSql.ts; the same hold-out the generated code takes from rows it holds, 0.2, though not the same rows). The table is written
//      shuffled, so each page is a fair sample of it. A table that already has a "split" column keeps it.
//   2. The engine counts what training needs to know (the classes of each target, the rows of each part, whether the features are numbers: lib/pipelines/ml/pagedRows.ts).
//   3. The training code is the Builder's own (generateTFJSCode with `paged`): it asks for each page of rows with `dlway.pull`, and `pull` here answers from the engine, so only
//      a page of 20,000 rows is ever held, here or in the worker.
//
// What is not the same as a run on rows the page holds, and is said in the run's console: the hold-out is drawn by the engine (a seeded hash of each row's position), not by the
// page's random-number stream, so it is not the rows a small table with the same seed would hold out; the rows of a page are shuffled by `fit`, and the pages in a different order
// each epoch, rather than every row of the table; and a model that is not a neural network (the classical algorithms) is fitted on rows in memory, so it is not trained this way.

import { quoteIdent } from "@/lib/dataHub/engine/sql";
import type { DatasetMLSchema } from "@/lib/dataHub/schema/mlSchema";
import type { WholeTable } from "@/lib/portable/data/exportFromEngine";
import { splitInEngine } from "@/lib/pipelines/data/splitSql";
import { gatherPagedFacts, PAGE_ROWS, PAGED_TRAIN_MAX_ROWS, readTrainingPage, type PagedHead } from "@/lib/pipelines/ml/pagedRows";
import { collectOutputHeads, generateTFJSCode, resolveFeatureHeaders, type GenerateTFJSCodeOptions } from "@/components/studio/builder/tfCodeGenerator";
import { isClassicalGraph } from "@/components/studio/builder/classicalCodeGenerator";
import type { BuilderNodeData, Connection } from "@/components/studio/builder/BuilderCanvas";

/** The share of the rows held out for validation: what the generated code holds out of rows it has (its FALLBACK_VALIDATION_SPLIT). */
export const WHOLE_TABLE_VALIDATION = 0.2;

export interface WholeTableRunInput {
  table: WholeTable;
  name: string;
  headers: string[];
  mlSchema?: DatasetMLSchema;
  nodes: BuilderNodeData[];
  connections: Connection[];
  /** The Builder's codegen options (epochs, batch size, seed, early stopping…); `paged` is added here. */
  options: GenerateTFJSCodeOptions;
  /** Picks the rows held out; the run's seed, or the group's shared split seed. 42 when unset. */
  splitSeed?: number;
  onStage?: (label: string) => void;
}

export interface WholeTableRun {
  ok: true;
  code: string;
  filename: string;
  /** What the run is handed in place of rows: nothing to read, since the code asks the engine for its pages. */
  dataset: { name: string; headers: string[]; records: [] };
  /** Answers the generated code's `dlway.pull` with one page of a part of the table. */
  pull: (request: unknown) => Promise<{ value: unknown; transfer: Transferable[] }>;
  counts: { train: number; val: number; test: number };
  usableRows: number;
  totalRows: number;
  featureNames: string[];
  /** What to tell the person before and while it runs. */
  notes: string[];
  warnings: string[];
  /** Drops the tables the engine wrote for the run. Call it when the run ends. */
  cleanup: () => Promise<void>;
}

export type WholeTableRunResult = WholeTableRun | { ok: false; error: string };

const baseType = (type: string) => type.replace(/\(.*$/, "").trim().toUpperCase();
/** Types `TRY_CAST(x AS DOUBLE)` reads as a number or as nothing. A date, a list or a struct has no such reading. */
const READABLE = new Set(["TINYINT", "SMALLINT", "INTEGER", "BIGINT", "HUGEINT", "UTINYINT", "USMALLINT", "UINTEGER", "UBIGINT", "UHUGEINT", "FLOAT", "DOUBLE", "REAL", "DECIMAL", "BOOLEAN", "VARCHAR"]);

const PAGE_REQUEST = "page";

/** What the engine page asks for, as `dlway.pull` sends it. */
function asPageRequest(request: unknown): { split: string; offset: number; limit: number } {
  const ask = request as { kind?: string; split?: string; offset?: number; limit?: number } | null;
  if (!ask || ask.kind !== PAGE_REQUEST || typeof ask.split !== "string") throw new Error("The training script asked for something the table cannot give.");
  return { split: ask.split, offset: Number(ask.offset ?? 0), limit: Math.min(Number(ask.limit ?? PAGE_ROWS), PAGE_ROWS) };
}

export async function prepareWholeTableRun(input: WholeTableRunInput): Promise<WholeTableRunResult> {
  const { table, nodes, connections } = input;
  const { engine, reader } = table;
  const stage = (label: string) => input.onStage?.(label);
  const fail = (error: string): WholeTableRunResult => ({ ok: false, error });

  if (isClassicalGraph(nodes)) return fail("A classical model (linear or logistic regression, trees…) is fitted on rows held in memory, so it cannot be trained on a table this big. Use a sample of it, or a neural network.");
  const heads = collectOutputHeads(nodes);
  if (heads.length === 0) return fail("Choose the target column in the Output layer: the table's rows are read for it.");
  if (input.headers.includes("media_ref") && input.headers.includes("sample_id")) return fail("A table of pictures is trained from the picture files, not a page of numbers at a time. Only tabular data is trained on a table this big.");

  stage("Reading the table's columns");
  let types: Map<string, string>;
  let total: number;
  try {
    types = new Map((await engine.query(`DESCRIBE SELECT * FROM ${reader}`)).rows.map((row) => [String(row[0]), String(row[1])]));
    total = Number((await engine.query(`SELECT count(*) FROM ${reader}`)).rows[0]?.[0] ?? 0);
  } catch (error) {
    return fail(`The table cannot be read: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (total === 0) return fail(`${input.name} has no rows.`);
  if (total > PAGED_TRAIN_MAX_ROWS) return fail(`${input.name} has ${total.toLocaleString("en-US")} rows; training a page at a time is limited to ${PAGED_TRAIN_MAX_ROWS.toLocaleString("en-US")}. Keep fewer rows (a filter or a sample in PrepFlow).`);
  for (const head of heads) if (!types.has(head.targetColumn)) return fail(`${input.name} has no column “${head.targetColumn}”, which the Output layer predicts.`);

  const dataset = { name: input.name, headers: input.headers, rows: [], records: [], mlSchema: input.mlSchema };
  const featureNames = resolveFeatureHeaders(dataset, heads);
  if (featureNames.length === 0) return fail("There are no feature columns left once the targets are set aside.");
  for (const name of featureNames) {
    const type = types.get(name);
    if (!type) return fail(`${input.name} has no column “${name}”, which the model reads.`);
    if (!READABLE.has(baseType(type))) return fail(`“${name}” is a ${type} column. A model reads numbers: convert it in PrepFlow (a date to a number of days, a list to its columns) or leave it out in the Schema Editor.`);
  }

  const columns = [...featureNames, ...heads.map((head) => head.targetColumn)].filter((name, index, all) => all.indexOf(name) === index);
  const tag = Math.random().toString(36).slice(2, 8);
  const made = `__dlway_train_${tag}`;
  const cleanups: Array<() => Promise<void>> = [];
  const cleanup = async () => {
    await engine.query(`DROP TABLE IF EXISTS ${quoteIdent(made)}`).catch(() => {});
    for (const undo of cleanups) await undo().catch(() => {});
  };
  const seed = input.splitSeed !== undefined && Number.isFinite(input.splitSeed) ? Math.trunc(input.splitSeed) : 42;
  const notes: string[] = [];
  try {
    const own = types.has("split");
    if (own) {
      // The table's own partitions are kept; it is written shuffled so that each page is a fair sample.
      stage("Writing the rows shuffled");
      const keep = [...columns, "split"].map(quoteIdent).join(", ");
      await engine.query(
        `CREATE TEMP TABLE ${quoteIdent(made)} AS SELECT ${keep} FROM (SELECT *, hash(CAST(__n AS BIGINT) + ${seed * 1_000_003}) AS __k FROM (SELECT row_number() OVER () AS __n, * FROM ${reader})) ORDER BY __k`,
      );
      notes.push("The table's own “split” column decides which rows train, validate and test.");
    } else {
      stage("Holding out the validation rows in the engine");
      const regression = heads.length === 1 && heads[0].taskType === "regression";
      const stratify = heads.find((head) => head.taskType !== "regression");
      const split = await splitInEngine({
        engine,
        tableSql: reader,
        trainFraction: 1 - WHOLE_TABLE_VALIDATION,
        valFraction: WHOLE_TABLE_VALIDATION,
        mode: regression || !stratify ? "random" : "stratified",
        seed,
        ...(stratify && !regression ? { stratifyColumn: stratify.targetColumn } : {}),
      });
      if (!split.ok) return fail(split.message);
      cleanups.push(split.cleanup);
      stage("Writing the rows shuffled");
      await engine.query(`CREATE TEMP TABLE ${quoteIdent(made)} AS SELECT ${[...columns, "split"].map(quoteIdent).join(", ")} FROM (${split.selectSql})`);
      notes.push(
        `${Math.round(WHOLE_TABLE_VALIDATION * 100)}% of the rows are held out for validation${stratify && !regression ? ", from every class of " + stratify.targetColumn : ""}, drawn by the data engine (the same rows every run for this seed).`,
      );
    }

    stage("Counting the classes and the rows of each part");
    const pagedHeads: PagedHead[] = heads.map((head) => ({ name: head.name, targetColumn: head.targetColumn, taskType: head.taskType }));
    const tableSql = quoteIdent(made);
    const gathered = await gatherPagedFacts({ engine, tableSql, heads: pagedHeads, featureNames });
    if (!gathered.ok) {
      await cleanup();
      return fail(gathered.message);
    }
    const { facts } = gathered;
    if (facts.counts.train === 0) {
      await cleanup();
      return fail("The “split” column has no “train” rows to train on.");
    }
    const dropped = facts.totalRows - facts.usableRows;
    const warnings = [...facts.warnings];
    if (dropped > 0) warnings.push(`${dropped.toLocaleString("en-US")} row(s) have no value for ${heads.length > 1 ? "one of the targets" : `“${heads[0].targetColumn}”`} and are left out.`);

    let code: string;
    try {
      code = generateTFJSCode(nodes, connections, dataset, {
        ...input.options,
        paged: { labelValues: facts.labelValues, pageRows: PAGE_ROWS, trainRows: facts.counts.train, valRows: facts.counts.val, testRows: facts.counts.test },
      });
    } catch (error) {
      await cleanup();
      return fail(error instanceof Error ? error.message : String(error));
    }
    notes.push(`The table is read ${PAGE_ROWS.toLocaleString("en-US")} rows at a time from the data engine (${total.toLocaleString("en-US")} rows in all); the rows of a page are shuffled each epoch, and the pages in a different order.`);
    return {
      ok: true,
      code,
      filename: "generated_model.js",
      dataset: { name: input.name, headers: input.headers, records: [] },
      pull: async (request) => {
        const ask = asPageRequest(request);
        const page = await readTrainingPage({ engine, tableSql, heads: pagedHeads, labelValues: facts.labelValues, featureNames, ...ask });
        return { value: page, transfer: [page.features.buffer, ...page.targets.map((target) => target.buffer)] };
      },
      counts: { train: facts.counts.train, val: facts.counts.val, test: facts.counts.test },
      usableRows: facts.usableRows,
      totalRows: facts.totalRows,
      featureNames,
      notes,
      warnings,
      cleanup,
    };
  } catch (error) {
    await cleanup();
    return fail(error instanceof Error ? error.message : String(error));
  }
}
