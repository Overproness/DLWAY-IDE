// Steps that turn the table into a REPORT (a table of statistics, a test, a fit, a forecast, an optimum, the paths through a log) from the few columns they read, as a fold that keeps the rest of
// the flow in the engine. They are NOT written again in SQL: the numbers (a t quantile, an iterative fit, a seeded resample, a solver, a community search) could be held to the step's own to the
// last digit only by running the step's own code. So the fold asks the engine for just the columns the step reads (the table's own order, its own row order), runs the step's OWN `fit` and
// `transform` on that table of columns in the page, and writes the report into the query as a table of values; what comes out of the engine is those columns, what goes back in is the
// (small) report, and the steps after it go on in the engine. The report is the step's table cell for cell, and the note it writes is the step's.
//
// That is a different thing from the folds that run in the engine, and it has the page's limits: the columns are read into the page, so a table of more than MAX_READ_ROWS rows (the most the page
// reads for a step that is not SQL, WHOLE_READ_MAX_ROWS of lib/dataHub/cursor.ts) or of more than MAX_READ_CELLS values in the columns read stays in memory, which stops with the reason as it did.
// A step that would refuse or fail on its columns stays in memory too, and says why there. What the fold gains is that only the columns the step names are read (a wide table is not read whole),
// the steps before it are one query, and the steps after it fold on its report.
//
// A step is here only when what it writes is a function of the columns it reads, and the fold knows which those are: the columns its settings name, the ones it takes up by their usual name when
// they name none (a recording's `session` and `t`), or every column for a step whose formula, or whose "every column" setting, may use any of them (`allColumns`: the whole table is read, to the same
// limits). It is the same on every run (a seeded resample is: the seed is a setting). It keeps no state, except a step that learns a model or a reference from its columns (`learns`: Drift detection, the
// clusterings, PCA), which hands the state back, and given a state applies it to the table instead of learning again. A step that fits on the train rows only (`fitsOnTrainRows`) is here only when it
// learns: the fold reads the table's `split` column too, fits on the rows marked train and applies to all of them, as the flow in memory does (pipeline.ts). A step that needs a worker, or whose
// resampler makes up rows from the train split, is not here. A step that takes the whole table (`allColumns`) and changes its shape (Promote header, Merge duplicates, Parse JSON / XML, Resample to a
// fixed rate) is a REPORT step of every column, and one that writes long texts (Build JSON / XML, waveforms) is held to MAX_REPORT_CHARS as well as to the cell limits. A step that reads another table
// (Compare tables, Consolidate, Blend data, Update a slowly changing dimension, Record linkage, Geocode from a table of places) is `foldMultiReport` below: each input table is read whole, to the same limits,
// the step's own code runs on them, and its result is the query.
//
// Two kinds of step are here. A REPORT step replaces the table with a report (the query is just the report's values). A COLUMN step (`keepsRows`) keeps every row of the table and writes columns
// into it, new ones beside their source or at the end, or a column of the table over again (a filter, a smoothed channel, a series decomposed, a fill): the query is the table itself, numbered by its own
// row order, joined on that number to the values the step wrote, which are only the columns that the step added or changed. A column the step left as it was, and every column it did not read, come
// out of the engine untouched; so do the other columns of a wide table. Both are held to the step on a real DuckDB in __tests__/live/reportFold.live.test.ts and writeColumnsFold.live.test.ts: the table
// and the note equal the step's in memory, with other columns in the table that the step must not read, and the refusals stay in memory.

import { quoteIdent } from "../engine/sql";
import { getTransform } from "../../ml/preprocessing/registry";
import { computeStepBinding, validateStepAgainstSchema } from "../../ml/preprocessing/columnBindingEngine";
import type { Column, ColumnType, DataFrame, PipelineStep, TransformResult } from "../../ml/preprocessing/types";
import { SPLIT_COLUMN, appendRowsByName, resampledNote, trainRowsOf } from "../../ml/preprocessing/trainRows";
import type { EngineHandle } from "../engine/types";
import type { FoldResult } from "./compileSql";
import { firstName, names as namesOf, numberOf, numbered, text, type Folder, type Params } from "./foldWrangle";
import { arrowTypeToColumnType, engineResultToDataFrame } from "./loadDatasetSource";
import { valueLiteral } from "./foldBuild";
import { MAX_TABLE_CELLS, datetimeLiteral, reportType, storeColumns, unsafeText } from "./foldStore";
import { fitRecorded, holdAll, transformRecorded, type Ran, type Reads } from "../../ml/preprocessing/heldRuns";
import { placeColumns, type Placement } from "../../ml/preprocessing/placement";

/** The most rows the fold takes out of the engine: the most the page reads for a step that is not SQL (WHOLE_READ_MAX_ROWS of lib/dataHub/cursor.ts, which a test holds this to), because the step's own code runs on them in the page. */
export const MAX_READ_ROWS = 200_000;
/** The most values (rows times columns read) the fold takes out of the engine. */
export const MAX_READ_CELLS = 2_000_000;
/** The most values of a result the fold writes into the query itself, as values. A result of more is written into a table of the engine (foldStore.ts, up to MAX_TABLE_CELLS), which the query reads. */
export const MAX_REPORT_CELLS = 200_000;
/** The most characters of the values the fold writes into the query itself (a long text in each cell, a waveform or a document, would make a query the engine cannot take in one statement); a result of more is written into a table. */
export const MAX_REPORT_CHARS = 16_000_000;

export interface Table {
  name: string;
  type: ColumnType;
}

interface Spec {
  /** The columns the step reads. Null when the settings do not say, which keeps the step in memory. `declared` are the columns its settings name as columns. */
  reads?: (p: Params, declared: string[], table: Table[]) => string[] | null;
  /**
   * The step keeps every row and writes columns into the table (see the header). "after": a column it adds goes right after the column before it in the step's result, so beside its source, and a column of
   * the table it writes over again stays where it is; "end": the columns it adds are the last ones of the table. A function of the settings for a step that does so for one result only (the others are reports).
   */
  keepsRows?: Placement | ((p: Params) => Placement | undefined);
  /**
   * The step learns something from the columns it reads (a reference to compare later tables with) and keeps it as its state. The fold hands the state back, and given a state (a fitted flow
   * applied to another table) it applies that state instead of learning again; `appliedReads` is the columns of the table that state is applied to which the step then reads.
   */
  learns?: boolean;
  /** The step may take columns it read out of the table (a projection that replaces its columns, a selection that removes some): they are left out of the query's columns. */
  mayDrop?: boolean;
  /** The columns of the table a state is applied to that the step then reads: from the state, or (`p`, `declared`) from the settings when the state does not name them. */
  appliedReads?: (state: Record<string, unknown>, p: Params, declared: string[], table: Table[]) => string[];
  /**
   * A step marked `workerRequired` is plain synchronous code (the page runs it on the main thread when there is no worker, as Transform's window always does), only heavy: the graph hands it to a worker.
   * It folds only with this, which says whether the table it is given is small enough to run in the page without freezing it (`applying`: a state is applied, which is cheaper than learning). Above that
   * the step stays in memory, where the graph still hands it to a worker. The bounds are the ones measured in `docs/native-port/04-prepflow-transform-formula.md` (D-62).
   */
  inPage?: (p: Params, frame: DataFrame, applying: boolean) => boolean;
  /** The step makes up rows from, or drops rows of, the train rows (SMOTE and its hybrids, NearMiss): it is run on them alone and the other rows follow as they were (trainRows.ts), as the flow in memory does. */
  resamples?: boolean;
  /**
   * The step's own code waits on something the page has (a sandbox that runs the person's code, the browser's pictures, a language model): the runner awaits its `fitAsync` / `transformAsync`, as
   * pipeline.ts does. These steps run on the main thread in the page whatever `workerRequired` says (the flag is a hint, as for `inPage`), so it does not keep them out; what they do for each row
   * is the step's, and the fold only writes what they made into the query.
   */
  async?: boolean;
}

const aggregated = (p: Params): string[] => (Array.isArray(p.aggregations) ? (p.aggregations as { column?: unknown }[]).map((a) => (typeof a?.column === "string" ? a.column : "")) : []);

/** The columns a step takes up by their usual name when its setting for them is empty (a recording's `session`, `t` and `label`), if the table has them. */
const usual = (p: Params, table: Table[], ...pairs: [setting: string, name: string][]): string[] => pairs.flatMap(([setting, name]) => (firstName(p[setting]) === "" && table.some((c) => c.name === name) ? [name] : []));
/** Every column that is not a date when none is named: the step picks the number ones (a text of numbers counts as one) and leaves the dates out. */
const everyColumn = (p: Params, declared: string[], table: Table[]): string[] => (namesOf(p.columns).length > 0 ? declared : table.filter((c) => c.type !== "datetime").map((c) => c.name));

/** A signal step that works on the channels it names, the time and session columns (by their usual names, `t` and `session`, when its settings do not name any). */
const CHANNEL: Spec = { keepsRows: "after", reads: (p, declared, table) => [...declared, ...usual(p, table, ["sessionColumn", "session"], ["timeColumn", "t"])] };

/** Every column: a step whose formula (or whose "every column" setting) can name any of them reads the whole table, which is then read like any other: in the table's own order, up to the same limits. */
const allColumns = (_p: Params, _declared: string[], table: Table[]): string[] => table.map((c) => c.name);
/** The columns named, or every number column when none is. */
const namedOrNumbers = (p: Params, declared: string[], table: Table[]): string[] => (namesOf(p.columns).length > 0 ? declared : numberNames(table));

const numberNames = (table: Table[]): string[] => table.filter((c) => c.type === "float64" || c.type === "int64").map((c) => c.name);
/** The column names in a saved state's list (what the step learned from, or is to take out). */
const stringList = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : []);

/** The values of a column of text, without the empty cells, in the table's own order and once each: what a clustering of spellings is run on. */
const spellings = (frame: DataFrame, names: string[]): number[] =>
  frame.columns.filter((c) => names.includes(c.name)).map((c) => new Set(c.values.filter((v) => v !== null && v !== undefined && v !== "").map(String)).size);

/** What the in-page work of each step that the graph would hand to a worker may be, measured on this machine's Node (D-62): about a second at the bound, never more than a few. */
const PAGE_ROWS = { smote: 5_000, "smote-enn": 1_200, "smote-tomek": 1_500, "near-miss": 5_000, "data-valuation": 2_000 } as const;
/** Pairs of spellings the edit-distance clustering compares in a run (about 4 µs each), and "units" of the naive Fourier transform of the spectrogram (about 60 million a second). */
const MAX_SPELLING_PAIRS = 400_000;
const MAX_SPECTROGRAM_UNITS = 60_000_000;
/** Rows times the vocabulary TF-IDF may make (5,000,000: 5,000 rows at the default 1,000 terms), the arrays it builds before the report's own limit can refuse them. (K-means needs no bound of its own: its report, a distance for each cluster and a label, holds at most 20,000 rows at 8 clusters, which it runs in 0.1 s.) */
const MAX_VECTOR_CELLS = 5_000_000;

/** The work of the mel spectrogram of the column's waveforms: for each, the frames it has times what the step does for a frame (the Fourier transform written out, then the mel bands). */
function spectrogramUnits(p: Params, frame: DataFrame): number {
  const column = frame.columns.find((c) => c.name === firstName(p.column));
  if (!column) return 0;
  const length = Math.max(1, numberOf(p.frameLength, 512));
  const hop = Math.max(1, numberOf(p.hopLength, 160));
  const bins = Math.floor(length / 2) + 1;
  let units = 0;
  for (const v of column.values) {
    if (typeof v !== "string") continue;
    // the number of samples of a JSON array: its commas, plus one
    let samples = 1;
    for (let i = v.indexOf(","); i !== -1; i = v.indexOf(",", i + 1)) samples++;
    if (samples >= length) units += (Math.floor((samples - length) / hop) + 1) * (bins * length + Math.max(1, numberOf(p.numMels, 80)) * bins);
  }
  return units;
}

/** The picture steps that read a column of pictures and write columns beside it (or over it): no state of their own to hand back, the rows kept. */
const PICTURES: Spec = { async: true, keepsRows: "after" };

const REPORT_STEPS: Record<string, Spec> = {
  // every number column when none is named (a column of a date is left out by the step)
  "describe-statistics": { reads: everyColumn },
  "statistical-test": {},
  // "predictions" adds the fitted columns to the table (the last ones); every other result is a report
  "regression-analysis": { keepsRows: (p) => (text(p.output, "coefficients") === "predictions" ? "end" : undefined) },
  "fit-distribution": {},
  "bootstrap-interval": {},
  autocorrelation: {},
  "forecast-series": {},
  "linear-solver": {},
  // the columns the aggregations use are inside the setting, not named as columns of it
  "resample-series": { reads: (p, declared) => [...declared, ...aggregated(p)] },
  // the ties of a graph, the baskets or cases of a table, the events of a log, the rows of a recording: reports made from the columns they name
  "graph-analysis": {},
  "shortest-paths": {},
  "association-rules": {},
  "cluster-quality": { reads: everyColumn },
  "event-paths": {},
  "event-windows": {},
  // "documents" adds the topic of each text to the table (the last columns); "terms" is the words of each topic
  "topic-model": { keepsRows: (p) => (text(p.output, "documents") === "terms" ? undefined : "end") },
  // a recording is cut by the columns `session` and `t` (and `label`) when the settings do not name others
  "signal-spectrum": { reads: (p, declared, table) => [...declared, ...usual(p, table, ["sessionColumn", "session"], ["timeColumn", "t"])] },
  "signal-spectrogram": { reads: (p, declared, table) => [...declared, ...usual(p, table, ["sessionColumn", "session"], ["timeColumn", "t"])] },
  "signal-window-features": { reads: (p, declared, table) => [...declared, ...usual(p, table, ["sessionColumn", "session"], ["timeColumn", "t"], ["labelColumn", "label"])] },

  // COLUMN steps: a channel of a recording, in each session in time order, becomes another channel (beside it, or over it) and perhaps a column of marks
  "signal-detrend": CHANNEL,
  "signal-calibrate": CHANNEL,
  "signal-filter": CHANNEL,
  "signal-notch": CHANNEL,
  "signal-smooth": CHANNEL,
  "signal-despike": CHANNEL,
  "signal-envelope": CHANNEL,
  "signal-peaks": CHANNEL,
  // a series in the table's row order gets its trend, season and remainder, or its segment, the mean of the segment and a mark at each change, as the last columns
  "decompose-series": { keepsRows: "end" },
  "detect-changepoints": { keepsRows: "end" },
  // the nearest texts of each text, and the group of near-duplicates, as the last columns (the step itself takes no more than 5,000 rows)
  "text-similarity": { keepsRows: "end" },
  // empty cells filled from the other columns of the row, in place; "every column" when the settings do not name the ones to fill and the ones to learn from
  "impute-model": { keepsRows: "after", reads: (p, declared, table) => (namesOf(p.columns).length > 0 && namesOf(p.predictors).length > 0 ? declared : allColumns(p, declared, table)) },
  // a formula over the table, which may use any column by its name
  "goal-seek": { reads: allColumns },
  "what-if-table": { reads: allColumns },
  // a reference learned from the columns, kept as the step's state, that later tables are compared with: the table itself comes out as it went in, with the verdict as the step's note
  "drift-detection": { keepsRows: "end", learns: true, reads: namedOrNumbers, appliedReads: (state) => (Array.isArray(state.columns) ? state.columns.filter((c): c is string => typeof c === "string") : []) },
  // steps that learn from the train rows (the rows marked train in the table's `split` column, else every row) and are applied to all of them; the model is the step's state, handed back
  "cluster-rows": { keepsRows: (p) => (text(p.output, "rows") === "rows" ? "end" : undefined), learns: true, reads: namedOrNumbers, appliedReads: (state) => stringList(state.columns) },
  "detect-anomalies": { keepsRows: "end", learns: true, reads: namedOrNumbers, appliedReads: (state) => stringList(state.columns) },
  "project-rows": { keepsRows: "end", learns: true, mayDrop: true, reads: (p, declared, table) => (namesOf(p.columns).length > 0 ? declared : [...declared, ...numberNames(table)]), appliedReads: (state) => stringList(state.columns) },
  "pca": { keepsRows: "end", learns: true, mayDrop: true, reads: namedOrNumbers, appliedReads: (state) => stringList(state.columnNames) },
  "learn-rules": { keepsRows: (p) => (text(p.output, "rules") === "predictions" ? "end" : undefined), learns: true, reads: (p, declared, table) => (namesOf(p.columns).length > 0 ? declared : allColumns(p, declared, table)), appliedReads: (state) => stringList(state.columns) },
  "select-features": { keepsRows: "end", learns: true, mayDrop: true, reads: (p, declared, table) => (namesOf(p.columns).length > 0 ? declared : allColumns(p, declared, table)), appliedReads: (state) => stringList(state.drop) },
  // steps whose input and result are the whole table (a row promoted to the header and the rows above it taken out, one record for each group of duplicates, a recording on a regular grid with every other column
  // taken from the nearest sample, a text read into columns with a row for each element of an array, a recipe run for each group): every column is read and the result, whatever its rows, is the report
  "promote-header": { reads: allColumns, learns: true, appliedReads: (_state, _p, _declared, table) => table.map((c) => c.name) },
  "merge-duplicates": { reads: allColumns },
  "signal-resample": { reads: allColumns },
  "parse-structured": { reads: allColumns },
  // "stack" gives the runs' tables one under the other; "value" adds the value of each run to its rows, as the last column
  "apply-per-group": { keepsRows: (p) => (text(p.output, "stack") === "value" ? "end" : undefined), reads: allColumns },
  // a record on each row is a new last column; the whole table as one document, or a list for each group, replaces the table. The columns it writes are the ones named (every column when none is)
  "build-structured": { keepsRows: (p) => (text(p.scope, "row") === "row" ? "end" : undefined), reads: (p, declared, table) => (namesOf(p.columns).length > 0 ? declared : allColumns(p, declared, table)) },
  // the path, the depth, a column for each level and a mark for the leaves, as the last columns, from the id, the parent and the name it shows
  "flatten-hierarchy": { keepsRows: "end" },
  // each waveform, a long text of numbers, written over by the one at the new rate
  "resample-waveform": { keepsRows: "after", learns: true, appliedReads: (_state, _p, declared) => declared },
  // what the true labels and the probabilities of each class say of each row, as two last columns; the thresholds it worked out are its state (the columns it reads are the ones its settings name)
  "label-noise-diagnostics": { keepsRows: "end", learns: true, appliedReads: (_state, _p, declared) => declared },
  // what a reference table says of each row by its key (counts, sums, ... of the rows that share it) as the last columns; the lookups it made are the step's state, handed back (the reference table is in the step's settings)
  "relational-features": { keepsRows: "end", learns: true, appliedReads: (state) => [state.joinKey].flat().filter((n): n is string => typeof n === "string") },
  // text read as numbers or as dates in the way it was written, in place or beside the column (a date is written as the moment it is: foldStore.ts)
  "parse-values": { keepsRows: "after", reads: (p, declared) => (["number", "date"].includes(text(p.kind, "number")) ? declared : null) },
  // a column filled down from its first cells, in place
  "fill-series": { keepsRows: "after", reads: (p) => (text(p.column).trim() === "" ? null : [text(p.column)]) },
  // D-62: steps the graph hands to a worker, plain code that the page can run on a table of a size that does not freeze it (`inPage`). K-means on the columns, a distance and a label for each cluster as the last columns,
  // learned from the train rows and kept as the state; the rows it is run on are those a report of that many columns can hold (checked before it runs: the step would be run for nothing)
  "cluster-features": { keepsRows: "end", learns: true, reads: namedOrNumbers, appliedReads: (state) => stringList(state.columnNames), inPage: (p, f, applying) => applying || f.rowCount * (Math.max(1, numberOf(p.k, 8)) + 2) <= MAX_REPORT_CELLS },
  // the text column is taken out and a column for each term of the vocabulary (learned from the train rows, the step's state) is added as the last columns
  "tfidf-vectorize": { keepsRows: "end", learns: true, mayDrop: true, appliedReads: (_state, _p, declared) => declared, inPage: (p, f) => f.rowCount * Math.max(1, numberOf(p.maxFeatures, 1000)) <= MAX_VECTOR_CELLS },
  // the spellings of a value written over by the one used most (the clusters are the state); the columns are the text ones named, or every text one
  "fuzzy-cluster": {
    keepsRows: "after",
    learns: true,
    reads: (p, declared, table) => (namesOf(p.columns).length > 0 ? declared : table.filter((c) => c.type === "string").map((c) => c.name)),
    appliedReads: (state) => Object.keys((state.clusterMaps ?? {}) as Record<string, unknown>),
    inPage: (p, f, applying) => {
      if (applying) return true;
      const most = Math.max(1, numberOf(p.maxUniqueValues, 500));
      return spellings(f, namesOf(p.columns).length > 0 ? namesOf(p.columns) : f.columns.filter((c) => c.type === "string").map((c) => c.name)).reduce((sum, n) => sum + (Math.min(n, most) ** 2) / 2, 0) <= MAX_SPELLING_PAIRS;
    },
  },
  // each waveform written over by its log-mel spectrogram (a long text); the window and the filterbank are the state
  "mel-spectrogram": { keepsRows: "after", learns: true, appliedReads: (_state, _p, declared) => declared, inPage: (p, f) => spectrogramUnits(p, f) <= MAX_SPECTROGRAM_UNITS },
  // the resamplers make up rows (SMOTE and its hybrids) or drop them (NearMiss) from the train rows and the result is the whole table, as a report: the table and its synthetic rows must be within a report's size.
  // The state is kept; the flow applied to another table leaves these steps out, as they are training-only
  smote: { reads: allColumns, learns: true, resamples: true, inPage: (_p, f) => f.rowCount <= PAGE_ROWS.smote },
  "smote-enn": { reads: allColumns, learns: true, resamples: true, inPage: (_p, f) => f.rowCount <= PAGE_ROWS["smote-enn"] },
  "smote-tomek": { reads: allColumns, learns: true, resamples: true, inPage: (_p, f) => f.rowCount <= PAGE_ROWS["smote-tomek"] },
  "near-miss": { reads: allColumns, learns: true, resamples: true, inPage: (_p, f) => f.rowCount <= PAGE_ROWS["near-miss"] },
  // a value of each row from the neighbours of its features (and its label), as the last column; training-only too
  "data-valuation": { keepsRows: "end", learns: true, reads: allColumns, inPage: (_p, f) => f.rowCount <= PAGE_ROWS["data-valuation"] },

  // D-63: the steps that wait on something the page has (`async`). The person's own code (a sandbox runs it on every column of the table, and what it returns is the table); a language model that
  // reads a text column into a column for each number of the embedding (the text column is taken out, the numbers are the last columns; the model and the settings are the state)
  "custom-code": { async: true, reads: allColumns },
  "sentence-embed": { async: true, keepsRows: "end", learns: true, mayDrop: true, appliedReads: (_state, _p, declared) => declared },
  // the pictures of one column, read through the browser: a new picture column beside it (or the column written over) and the numbers measured on the pictures after that
  "image-blur": PICTURES,
  "image-edges": PICTURES,
  "image-threshold": PICTURES,
  "image-morphology": PICTURES,
  "image-contrast": PICTURES,
  "image-texture": PICTURES,
  "image-shapes": PICTURES,
  "image-color-mask": PICTURES,
  "image-measure": PICTURES,
  // the picture column written over by the picture after flips, a turn, a crop and a change of brightness (seeded by the row), by a tensor of the colour channels, or by one at a size; the settings are the state
  "image-augment": { ...PICTURES, learns: true, appliedReads: (_state, _p, declared) => declared },
  "image-normalize": { ...PICTURES, learns: true, appliedReads: (_state, _p, declared) => declared },
  "image-resize": { ...PICTURES, learns: true, appliedReads: (_state, _p, declared) => declared },
  // a column that says which pictures are blurred as the last column; "remove" takes those pictures' rows out of the table, which makes the result a report of every column
  "image-quality-check": {
    async: true,
    learns: true,
    keepsRows: (p) => (text(p.mode, "flag") === "remove" ? undefined : "end"),
    reads: (p, declared, table) => (text(p.mode, "flag") === "remove" ? allColumns(p, declared, table) : declared),
    appliedReads: (state, _p, declared, table) => (text(state.mode, "flag") === "remove" ? table.map((c) => c.name) : declared),
  },
};

/** The report as a query of values; null when a cell of it is not what its column's type holds, or the report is not a table SQL can say. */
export function reportSql(df: DataFrame): string | null {
  const { columns, rowCount } = df;
  if (columns.length === 0 || rowCount * columns.length > MAX_REPORT_CELLS || new Set(columns.map((c) => c.name)).size !== columns.length) return null;
  const types = columns.map(reportType);
  if (types.some((t) => t === undefined) || columns.some((c) => c.values.length !== rowCount || unsafeText(c.name))) return null;
  if (rowCount === 0) return `SELECT ${columns.map((c, i) => `CAST(NULL AS ${types[i]}) AS ${quoteIdent(c.name)}`).join(", ")} WHERE false`;
  const rows: string[] = [];
  let size = 0;
  for (let r = 0; r < rowCount; r++) {
    const cells = columns.map((c, i) => {
      const v = c.values[r];
      if (c.type === "datetime") return datetimeLiteral(v, types[i] as "DATE" | "TIMESTAMP");
      return typeof v === "string" && unsafeText(v) ? undefined : valueLiteral(v, c.type);
    });
    if (cells.some((c) => c === undefined)) return null;
    const row = `(${cells.join(", ")})`;
    size += row.length;
    if (size > MAX_REPORT_CHARS) return null;
    rows.push(row);
  }
  const cast = columns.map((c, i) => `CAST(c${i} AS ${types[i]}) AS ${quoteIdent(c.name)}`);
  return `SELECT ${cast.join(", ")} FROM (VALUES ${rows.join(", ")}) AS t(${columns.map((_, i) => `c${i}`).join(", ")})`;
}

/**
 * The report as a query: the values themselves when they are few (`reportSql`), else a table of the engine that has them (foldStore.ts). Null when a cell of it is not what its column's type holds,
 * the report is not a table SQL can say, there are more than MAX_TABLE_CELLS values, or the engine could not write the table.
 */
export async function reportQuery(df: DataFrame, engine: EngineHandle): Promise<string | null> {
  const inline = reportSql(df);
  if (inline !== null) return inline;
  const { columns, rowCount } = df;
  if (columns.length === 0 || rowCount === 0 || rowCount * columns.length > MAX_TABLE_CELLS) return null;
  const name = await storeColumns(engine, columns.map((c) => ({ name: c.name, type: c.type, values: c.values })), rowCount);
  return name === null ? null : `SELECT * FROM ${quoteIdent(name)}`;
}

/** What a COLUMN step's result is, worked out from the table and the rows read, before the values are put into a query: the columns it changed, and the table's columns as the query selects them. */
export interface ColumnsPlan {
  rowCount: number;
  /** The columns the step added or changed, which the query takes from the values (named c0, c1 ... there). */
  changed: Column[];
  /** What the engine holds each of them as (a column of dates is a DATE or a TIMESTAMP by its values). */
  types: string[];
  /** The select list: the step's own columns from `r`, the others from the table `b`. */
  select: string[];
}

function planColumns(result: DataFrame, read: DataFrame, table: Table[], placement: Placement, mayDrop: boolean): ColumnsPlan | null {
  const { columns, rowCount } = result;
  if (rowCount === 0 || rowCount !== read.rowCount || new Set(columns.map((c) => c.name)).size !== columns.length) return null;
  if (columns.some((c) => c.values.length !== rowCount || unsafeText(c.name))) return null;
  // where the columns the step wrote go among the table's (placement.ts: the same rule puts them there when the step in memory takes the run this fold hands it)
  const placed = placeColumns(columns, read.columns, table.map((c) => c.name), placement, mayDrop);
  if (!placed) return null;
  const { order, changed } = placed;
  const types = changed.map(reportType);
  if (types.some((t) => t === undefined) || rowCount * (changed.length + 1) > MAX_TABLE_CELLS) return null;

  const own = new Map(changed.map((c, i) => [c.name, { slot: `c${i}`, type: types[i] as string }]));
  const select = order.map((name) => {
    const made = own.get(name);
    return made ? `CAST(r.${made.slot} AS ${made.type}) AS ${quoteIdent(name)}` : `b.${quoteIdent(name)}`;
  });
  return { rowCount, changed, types: types as string[], select };
}

/** The table joined, on the number of its rows, to the values the step wrote (the query that holds them: `values`, with the columns `_rn, c0, c1 ...`). */
function joinedSql(plan: ColumnsPlan, fromSql: string, values: string | null): string {
  if (values === null) return `SELECT ${plan.select.join(", ")} FROM (${numbered(fromSql)}) AS b ORDER BY b._rn`;
  return `SELECT ${plan.select.join(", ")} FROM (${numbered(fromSql)}) AS b LEFT JOIN (${values}) AS r(_rn, ${plan.changed.map((_, i) => `c${i}`).join(", ")}) ON r._rn = b._rn ORDER BY b._rn`;
}

/** The values the step wrote as a VALUES list, row numbers first; null when a cell is not what its column's type holds or there are more than MAX_REPORT_CHARS characters of them. */
function valuesList(plan: ColumnsPlan): string | null {
  const rows: string[] = [];
  let size = 0;
  for (let r = 0; r < plan.rowCount; r++) {
    const cells = plan.changed.map((c, i) => {
      const v = c.values[r];
      if (c.type === "datetime") return datetimeLiteral(v, plan.types[i] as "DATE" | "TIMESTAMP");
      return typeof v === "string" && unsafeText(v) ? undefined : valueLiteral(v, c.type);
    });
    if (cells.some((c) => c === undefined)) return null;
    const row = `(${r + 1}, ${cells.join(", ")})`;
    size += row.length;
    if (size > MAX_REPORT_CHARS) return null;
    rows.push(row);
  }
  return `VALUES ${rows.join(", ")}`;
}

/**
 * The table with the columns the step wrote: the table itself (its rows numbered by their own order) joined on that number to the values of just the columns the step added or changed, in the
 * order the step's result gives the table. Null when the result is not the table's rows with those columns (a column the step read is gone or moved, a new column has the name of a column the table
 * has, the rows are not as many, a cell is not what its column's type holds), or has more values than MAX_REPORT_CELLS (`columnsQuery` writes those into a table of the engine).
 */
export function columnsSql(result: DataFrame, read: DataFrame, table: Table[], fromSql: string, placement: Placement, mayDrop = false): string | null {
  const plan = planColumns(result, read, table, placement, mayDrop);
  if (!plan) return null;
  if (plan.changed.length === 0) return joinedSql(plan, fromSql, null);
  if (plan.rowCount * (plan.changed.length + 1) > MAX_REPORT_CELLS) return null;
  const values = valuesList(plan);
  return values === null ? null : joinedSql(plan, fromSql, values);
}

/** `columnsSql`, with the values of a result that is too big for the query written into a table of the engine (foldStore.ts), up to MAX_TABLE_CELLS. */
export async function columnsQuery(result: DataFrame, read: DataFrame, table: Table[], fromSql: string, placement: Placement, engine: EngineHandle, mayDrop = false): Promise<string | null> {
  const plan = planColumns(result, read, table, placement, mayDrop);
  return plan ? writePlan(plan, fromSql, engine) : null;
}

/** The table joined to the values of the columns a plan says were written: the values in the query when they are few, else in a table of the engine. Null when a cell is not what its column's type holds or the engine could not write the table. */
export async function writePlan(plan: ColumnsPlan, fromSql: string, engine: EngineHandle): Promise<string | null> {
  if (plan.changed.length === 0) return joinedSql(plan, fromSql, null);
  if (plan.rowCount * (plan.changed.length + 1) <= MAX_REPORT_CELLS) {
    const values = valuesList(plan);
    if (values !== null) return joinedSql(plan, fromSql, values);
  }
  const name = await storeColumns(engine, plan.changed.map((c) => ({ name: `c${plan.changed.indexOf(c)}`, type: c.type, values: c.values })), plan.rowCount, { numbered: true });
  return name === null ? null : joinedSql(plan, fromSql, `SELECT * FROM ${quoteIdent(name)}`);
}

/** The table's columns with the types the page reads them as (the engine's own names for them, as foldRecipe.ts does); null when the engine cannot bind the query. */
export async function tableOf(engine: EngineHandle, sql: string): Promise<Table[] | null> {
  try {
    return (await engine.query(`SELECT * FROM (${sql}) AS report_step LIMIT 0`)).columns.map((c) => ({ name: c.name, type: arrowTypeToColumnType(c.type) }));
  } catch {
    return null;
  }
}

function folderFor(id: string, spec: Spec): Folder {
  return async (step: PipelineStep, fromSql: string, engine: EngineHandle, given?: Record<string, unknown>) => {
    const t = getTransform(id);
    if (!t || t.multiInput || ((t.fitAsync || t.mainThreadOnly) && !spec.async) || (t.workerRequired && !spec.inPage && !spec.async) || (t.fitsOnTrainRows && !spec.learns) || (t.resamplesRows && !spec.resamples)) return null;
    const p = step.params as Params;
    if (t.validateParams?.(p as never)) return null;
    const placement = typeof spec.keepsRows === "function" ? spec.keepsRows(p) : spec.keepsRows;
    const table = await tableOf(engine, fromSql);
    // the rows are numbered under the name `_rn`, and a column cannot also be called that
    if (!table || table.some((c) => c.name === "_rn")) return null;
    // what the page checks of the columns a step names (they exist, how many, of what type) before it runs the step
    if (validateStepAgainstSchema(step, { columns: table } as never).errors.some((e) => e.severity === "error")) return null;
    const binding = computeStepBinding(step, t);
    const declared = [...binding.inputColumns, ...binding.targetColumns];
    const applying = spec.learns && given !== undefined ? given : undefined;
    const named = applying ? (spec.appliedReads?.(applying, p, declared, table) ?? []) : spec.reads ? spec.reads(p, declared, table) : declared;
    if (!named) return null;
    // a step that learns from the train rows only is told which rows those are by the table's `split` column
    const asked = (t.fitsOnTrainRows || t.resamplesRows) && !applying && table.some((c) => c.name === SPLIT_COLUMN) ? [...named, SPLIT_COLUMN] : named;
    const known = new Set(table.map((c) => c.name));
    if (asked.some((n) => !known.has(n))) return null;
    // the columns come in the table's own order, each once
    const wanted = new Set(asked);
    const read = table.filter((c) => wanted.has(c.name)).map((c) => c.name);
    if (read.length === 0) return null;

    // a table of more rows than the page reads for a step, or more values than MAX_READ_CELLS, stays in memory: one scan that stops as soon as there are more rows than that
    const most = Math.min(MAX_READ_ROWS, Math.floor(MAX_READ_CELLS / read.length));
    const size = await engine.query(`SELECT count(*) FROM (SELECT 1 FROM (${fromSql}) LIMIT ${most + 1})`);
    if (Number(size.rows[0]?.[0] ?? 0) > most) return null;
    const frame = engineResultToDataFrame(await engine.query(`SELECT ${read.map(quoteIdent).join(", ")} FROM (${numbered(fromSql)}) ORDER BY _rn`));
    if (frame.rowCount > most) return null;
    // a step the graph hands to a worker runs in the page only on a table small enough for that
    if (spec.inPage && !spec.inPage(p, frame, applying !== undefined)) return null;

    // the step's own code, on the columns it reads; a step that would refuse or fail is left to the step in memory, which says why
    // as the runner runs it (pipeline.ts): a state given is applied; a step that learns from the train rows learns from them when the table has been split, and is applied to all of the rows; the rest fit and transform
    // A run of a step that waits on the page (the sandbox, the pictures, a model) that ends in a refusal is handed to the step in memory (heldRuns.ts), which must not run the same code on the same table again.
    const ran: Ran[] = [];
    // a run on only some of the table's columns (the columns the step reads) is handed over with which they are and where the step puts what it writes, so that the step in memory, which is given the whole table, can take it
    const reads: Reads | undefined = placement && !t.resamplesRows && read.length < table.length ? { names: read, placement, mayDrop: spec.mayDrop === true } : undefined;
    const refuse = (): null => {
      holdAll(ran, reads);
      return null;
    };
    let report: TransformResult;
    let state: unknown;
    try {
      if (applying) {
        state = applying;
        report = t.transformAsync ? await transformRecorded(t, frame, p, state, ran) : t.transform(frame, p as never, state as never);
      } else if (t.resamplesRows && trainRowsOf(frame)) {
        // a resampling step works on the train rows alone, and the other rows follow as they were
        const rows = trainRowsOf(frame)!;
        const made = t.fitAsync ? await fitRecorded(t, rows.train, p, ran) : t.fitTransform(rows.train, p as never);
        state = made.state;
        report = { ...made.result, df: appendRowsByName(made.result.df, rows.rest), diagnostics: [resampledNote(rows), ...made.result.diagnostics] };
      } else {
        // as pipeline.ts runs it: a step with its own asynchronous fit is run whole, not on the train rows
        const rows = t.fitsOnTrainRows && !t.fitAsync ? trainRowsOf(frame) : null;
        if (rows) {
          state = t.fit(rows.train, p as never);
          const applied = t.transform(frame, p as never, state as never);
          report = { ...applied, diagnostics: [`Fitted on the ${rows.trainCount.toLocaleString()} train rows (of ${rows.totalCount.toLocaleString()}), applied to all of them`, ...applied.diagnostics] };
        } else {
          const made = t.fitAsync ? await fitRecorded(t, frame, p, ran) : t.fitTransform(frame, p as never);
          state = made.state;
          report = made.result;
        }
      }
      if (!spec.learns && state !== null && typeof state === "object" && Object.keys(state).length > 0) return refuse();
    } catch {
      return refuse();
    }
    const sql = placement ? await columnsQuery(report.df, frame, table, fromSql, placement, engine, spec.mayDrop === true) : await reportQuery(report.df, engine);
    if (sql === null) return refuse();
    // what the step writes into the table's metadata (a resize's picture shape): a query cannot hold it, so it goes back beside the query
    const metadata = report.df.metadata && Object.keys(report.df.metadata).length > 0 ? report.df.metadata : undefined;
    return { sql, notes: report.diagnostics, ...(spec.learns ? { state: state as Record<string, unknown> } : {}), ...(report.assertionPassed === false ? { assertionPassed: false } : {}), ...(metadata ? { metadata } : {}) };
  };
}

export const REPORT_FOLDERS: Record<string, Folder> = Object.fromEntries(Object.entries(REPORT_STEPS).map(([id, spec]) => [id, folderFor(id, spec)]));

/**
 * The steps that read two or more tables and write a table of their own (what changed between two tables, tables added up, a table blended with another, a change merged into a history, the rows
 * two tables describe in common, places found in a gazetteer): the same kind of fold, a report. Each table is read whole (the same limits: MAX_READ_ROWS rows and MAX_READ_CELLS values for each),
 * the step's own `fitMulti` and `transformMulti` run on them in the page, as PrepFlow's graph runs a step of two tables, and the result goes into the query as values.
 */
export const MULTI_REPORT_STEPS: ReadonlySet<string> = new Set(["compare-tables", "consolidate", "blend-data", "scd-merge", "record-linkage", "geocode-places"]);

/** A table a multi-input step reads: the query the engine holds it as, or the rows the page already holds. */
export type MultiInput = { sql: string } | { df: DataFrame };

export async function foldMultiReport(step: PipelineStep, inputs: MultiInput[], engine: EngineHandle): Promise<FoldResult | null> {
  const t = getTransform(step.transformId);
  if (!t || !MULTI_REPORT_STEPS.has(step.transformId) || !t.multiInput || !t.transformMulti || t.fitAsync || t.fitMultiAsync || t.transformMultiAsync || t.mainThreadOnly || t.workerRequired) return null;
  if (inputs.length < 2) return null;
  const p = step.params as Params;
  if (t.validateParams?.(p as never)) return null;
  const frames: DataFrame[] = [];
  for (const input of inputs) {
    if ("df" in input) {
      frames.push(input.df);
      continue;
    }
    const table = await tableOf(engine, input.sql);
    if (!table || table.length === 0 || table.some((c) => c.name === "_rn")) return null;
    // a table of more rows than the page reads for a step, or more values than MAX_READ_CELLS, stays in memory: one scan that stops as soon as there are more rows than that
    const most = Math.min(MAX_READ_ROWS, Math.floor(MAX_READ_CELLS / table.length));
    const size = await engine.query(`SELECT count(*) FROM (SELECT 1 FROM (${input.sql}) LIMIT ${most + 1})`);
    if (Number(size.rows[0]?.[0] ?? 0) > most) return null;
    const frame = engineResultToDataFrame(await engine.query(`SELECT ${table.map((c) => quoteIdent(c.name)).join(", ")} FROM (${numbered(input.sql)}) ORDER BY _rn`));
    if (frame.rowCount > most) return null;
    frames.push(frame);
  }
  let made: TransformResult;
  try {
    const state = t.fitMulti ? t.fitMulti(frames, p as never) : undefined;
    made = t.transformMulti(frames, p as never, state as never);
  } catch {
    return null;
  }
  const sql = await reportQuery(made.df, engine);
  if (sql === null) return null;
  return { sql, notes: made.diagnostics, ...(made.assertionPassed === false ? { assertionPassed: false } : {}) };
}
