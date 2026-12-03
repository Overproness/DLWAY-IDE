import type { ColumnMeta, DatabaseRowsResult } from "../../database/types";
import { inferColumnType, cellToStudioValue } from "../../database/rows";

// ── Column types ─────────────────────────────────────────────────────────────

export type ColumnType =
  | "float64"   // numeric (includes integers stored as floats)
  | "int64"     // integer subtype; stored as float64 in JS
  | "string"
  | "boolean"
  | "datetime"  // stored as ISO 8601 string in Column.values
  | "text"      // long-form free text (documents); string-typed, non-aggregatable
  | "mediaRef"  // OPFS or archive:// reference to an image/audio/video blob
  | "geometry"  // GeoJSON geometry, stored as a JSON string
  | "json"      // arbitrary nested JSON, stored as a JSON string
  | "unknown";

export type CellValue = number | string | boolean | null;

// ── Columnar DataFrame ────────────────────────────────────────────────────────
// Column-oriented storage: each column is an array of values.
// This enables O(n) column scans without row iteration and matches Apache Arrow layout.

export interface Column {
  name: string;
  type: ColumnType;
  values: CellValue[];
}

export interface DataFrame {
  columns: Column[];
  rowCount: number;
  metadata?: Record<string, unknown>;
}

// ── Transform categories ──────────────────────────────────────────────────────

export type TransformCategory =
  | "structural"
  | "cleaning"
  | "encoding"
  | "scaling"
  | "text"
  | "datetime"
  | "timeseries"
  | "signal"
  | "imbalance"
  | "validation"
  | "mlprep"
  | "featureEngineering"
  | "imaging"
  | "audio"
  | "specialized"
  | "combine"
  | "row"
  | "aggregate"
  | "derive"
  | "code"
  /** A step a person wrote themselves (lib/ml/preprocessing/customSteps). */
  | "custom";

// ── Params schema (for dynamic UI form generation) ────────────────────────────

export interface ParamsFieldSchema {
  type:
    | "string"
    | "number"
    | "boolean"
    | "select"
    | "multiselect"
    | "columns"
    // Row-filter condition builder — {column, operator, value}[] (see transforms/row/filterRows.ts).
    | "conditions"
    // Join key column pairs — {left, right}[].
    | "keyPairs"
    // Sort keys — {column, direction}[] (sort_rows).
    | "sortKeys"
    // Standardize-values from→to groups — {fromValues, toValue}[].
    | "mappings"
    // Column rename pairs — {oldName, newName}[] (rename_column).
    | "renames"
    // Single-line expression input with column-name autocomplete (derive_column).
    | "formula"
    // Multi-line code editor (custom_code step).
    | "code"
    // Group-by aggregation specs — {column, function, outputName}[] (aggregate_group_by).
    | "aggregations"
    // Numbers written with commas or spaces between them — number[] (cut points, channel means). `undefined` when the box is empty.
    | "numberList"
    // A column and what it is to be given, one row each — Record<column, value> (the types to force). The value is picked from `options` when there are some.
    | "columnPairs"
    // Every column in the order wanted, as a list to drag — string[] (reorder_columns).
    | "orderedColumns"
    // A saved recipe kept inside the step (its steps, its parameters and the values given to them) — RecipeRef (apply-per-group, use-recipe).
    | "recipe";
  label: string;
  description?: string;
  /** For a "code" box: the example shown while it is empty (the box's own, for Python, when left out). */
  placeholder?: string;
  default?: unknown;
  enum?: (string | number)[];   // for "select" / "multiselect"
  minimum?: number;             // for "number"
  maximum?: number;             // for "number"
  required?: boolean;
  /** Describes how column params bind to the input schema. */
  columnRole?: "input" | "target" | "output" | "passthrough";
  /** Restricts schema-aware column pickers and validation to compatible types. */
  acceptedColumnTypes?: ColumnType[];
  /** Which table the columns are taken from in a step that reads two: the second ("right"), or the one so far (the default). */
  columnSource?: "right";
  minColumns?: number;
  maxColumns?: number;
  /** Allows transforms that create or rename columns to accept non-existing names. */
  allowNewColumn?: boolean;
  /** Choices for a "select" with a plain name and an example each. `enum` still lists the raw values the transform reads;
   *  when `options` is given the form shows these labels instead of the raw ids. */
  options?: { value: string | number; label: string; hint?: string }[];
  /** Common values for a text field: offered in a list, and the field still accepts anything typed. */
  suggestions?: { value: string; label: string }[];
  /** Show this field only while another field holds one of these values. */
  visibleWhen?: { field: string; in: (string | number | boolean)[] };
  /** Tucked away under "More options" until the person opens it. */
  advanced?: boolean;
  /** For a "multiselect" whose values are names the person types (the columns a split will create), not columns picked from the data. */
  typedNames?: boolean;
}

export interface ParamsSchema {
  properties: Record<string, ParamsFieldSchema>;
  required?: string[];
}

// ── Transform surfaces ────────────────────────────────────────────────────────
// Tool ownership is resolved in surfaces.ts: Power Query-style table shaping
// belongs to Data Hub's Transform; other preprocessing belongs to PrepFlow.
// Explicit surfaces can assign a single home or hide a tool with []. This does
// not affect execution of already saved steps on either surface.

export type TransformSurface = "prepflow" | "dataHub";

// ── Transform interface ───────────────────────────────────────────────────────
// P = user-configured params (JSON-serializable)
// S = fitted state (computed statistics; JSON-serializable)
//
// Transforms are plain objects (not class instances) so they serialize trivially.
// Every method is pure — no hidden state, no closures capturing training data.

export interface TransformResult {
  df: DataFrame;
  /** Human-readable notes from this step (e.g. "3 rows dropped", "5 categories → Other"). */
  diagnostics: string[];
  /** For validation transforms: false means the assertion failed (data is NOT modified). */
  assertionPassed?: boolean;
}

export interface Transform<
  P extends object = object,
  S extends object = object,
> {
  /** Stable identifier used in serialized pipeline JSON. Never rename after release. */
  readonly id: string;
  readonly name: string;
  readonly category: TransformCategory;
  /** 1–10 from the specification. Higher = more fundamental. */
  readonly priority: number;
  readonly description?: string;
  readonly paramsSchema: ParamsSchema;
  /** true = must run in preprocessing-worker.js (uses TF.js or heavy compute). */
  readonly workerRequired: boolean;
  /** true = transform() is a no-op at inference time (SMOTE, splitting, etc.). */
  readonly trainingOnly: boolean;
  /**
   * true = fit() learns something from the rows (a mean, a median, the categories of a column), so when the table has a "split" column it is fitted on the
   * "train" rows only and then applied to every row (see trainRows.ts). Left out for transforms whose fit learns nothing from values.
   */
  readonly fitsOnTrainRows?: boolean;
  /**
   * true = this transform adds or removes rows to even out the classes (SMOTE, over- and under-sampling). When the table has a "split" column it works on the "train" rows only,
   * and the validation and test rows follow it as they were: a synthetic row built from a validation row, or a test row thrown away, would make the score on them meaningless.
   */
  readonly resamplesRows?: boolean;
  /**
   * true = this transform talks to a sandbox (Pyodide/JS) that lives in its own dedicated
   * Web Worker and cannot be reached from inside preprocessing-worker.ts. PipelineRunner still
   * executes it the same way; the caller (PrepFlowPanel) must run the whole pipeline on the
   * main thread instead of dispatching to usePreprocessingWorker when any step sets this.
   */
  readonly mainThreadOnly?: boolean;
  /**
   * Override the default ownership in surfaces.ts. [] hides a tool from palettes;
   * ["dataHub"] or ["prepflow"] assigns its home. Tools never appear in both.
   */
  readonly surfaces?: readonly TransformSurface[];

  /**
   * Computes statistics from training data.
   * Returns a JSON-serializable state object for inference-time re-use.
   * Must be a pure function (no side effects).
   */
  fit(df: DataFrame, params: P): S;

  /**
   * Applies the transform using pre-fitted state.
   * Must be a pure function.
   * When trainingOnly=true and called without fit state, returns df unchanged.
   */
  transform(df: DataFrame, params: P, state: S): TransformResult;

  /** Convenience method: fit then transform in one call. */
  fitTransform(df: DataFrame, params: P): { result: TransformResult; state: S };

  /**
   * Async counterparts of fit/transform — implemented ONLY by mainThreadOnly transforms
   * (e.g. custom_code) that must await a sandbox worker (Pyodide/JS) reachable only from the
   * main thread. When present, PipelineRunner prefers these over fit/transform/fitTransform.
   * Kept as separate optional methods (rather than widening fit/transform to return
   * `S | Promise<S>`) so the ~50 existing synchronous transforms — whose fitTransform bodies
   * chain `this.fit`/`this.transform` — don't need to change at all.
   */
  fitAsync?(df: DataFrame, params: P): Promise<{ result: TransformResult; state: S }>;
  transformAsync?(df: DataFrame, params: P, state: S): Promise<TransformResult>;

  /**
   * true = this transform takes multiple input DataFrames (join, union, split-dataset-as-input-
   * consumer) rather than one. Implemented via fitMulti/transformMulti instead of widening
   * fit/transform to accept `DataFrame[]`, for the same reason fitAsync/transformAsync are
   * separate methods: the ~60 existing single-input transforms' fitTransform bodies chain
   * `this.fit`/`this.transform` and must not need to change. The graph runner
   * (lib/ml/preprocessing/graph/graphRunner.ts) checks this flag and calls fitMulti/
   * transformMulti instead, passing inputs in the connected edges' target-handle order (e.g.
   * join's ["left", "right"], union's [primary, ...secondary]).
   */
  readonly multiInput?: boolean;
  fitMulti?(inputs: DataFrame[], params: P): S;
  transformMulti?(inputs: DataFrame[], params: P, state: S): TransformResult;
  fitTransformMulti?(inputs: DataFrame[], params: P): { result: TransformResult; state: S };
  /** The same for a multi-input step that must await a sandbox (a step a person wrote in Python or JavaScript). Preferred over the synchronous ones when present. */
  fitMultiAsync?(inputs: DataFrame[], params: P): Promise<{ result: TransformResult; state: S }>;
  transformMultiAsync?(inputs: DataFrame[], params: P, state: S): Promise<TransformResult>;

  /** Set only on a step a person wrote: the code and settings it was made from, so the export can write the same step into the Python script. */
  readonly customStep?: { language: "python" | "javascript"; code: string; learns: boolean; twoInputs: boolean; trainingOnly: boolean; params: { key: string; type: string; default?: unknown }[] };

  /** Human-readable summary of what was fitted (shown in StepCard tooltip). */
  describeFit?(state: S): string;

  /** Validates params before fitting. Returns null if valid, error message if not. */
  validateParams?(params: P): string | null;
}

// ── Pipeline types ────────────────────────────────────────────────────────────

export interface PipelineStep {
  /** nanoid — unique within pipeline, stable across renames. */
  id: string;
  /** References a key in the transform registry. */
  transformId: string;
  params: Record<string, unknown>;
  enabled: boolean;
  /** User-supplied display name override. */
  label?: string;
  /** When the step was added or its settings last changed (milliseconds since 1970), for the list of changes. */
  changedAt?: number;
  columnBinding?: StepColumnBinding;
  validationErrors?: StepValidationIssue[];
}

export interface StepColumnBinding {
  inputColumns: string[];
  targetColumns: string[];
  outputColumns: string[];
}

export interface StepValidationIssue {
  severity: "error" | "warning";
  message: string;
  column?: string;
  param?: string;
}

export interface StepValidationResult {
  stepId: string;
  binding: StepColumnBinding;
  errors: StepValidationIssue[];
}

export interface FittedStepState {
  stepId: string;
  transformId: string;
  /** JSON-serializable fitted statistics. */
  state: Record<string, unknown>;
  fittedAt: number;   // Unix timestamp ms
  diagnostics: string[];
}

export interface PreprocessingPipeline {
  id: string;
  name: string;
  steps: PipelineStep[];
  /** stepId → fitted state. Populated by PipelineRunner.fitTransform(). */
  fittedStates: Record<string, FittedStepState>;
  version: number;
  createdAt: number;
  updatedAt: number;
  /** Required by supervised transforms (target encoding, SMOTE, WoE, dataset splitting).
   *  Multiple entries are supported by Model Builder's per-target Output heads; transforms here
   *  that only understand a single target (stratified split, SMOTE, target/WoE encoding) use the
   *  first entry — see graphRunner.ts's `_targetColumn` injection. */
  targetColumns?: string[];
  inputDatasetId?: string;
  /** Named values step params can reference as `{{name}}` — see lib/dataHub/transform/parameters.ts.
   *  Absent on every pipeline created before parameters existed. */
  parameters?: RecipeParameter[];
}

export type RecipeParameterType = "number" | "string" | "boolean" | "column" | "enum";

export interface RecipeParameter {
  /** Lower-case identifier, /^[a-z_][a-z0-9_]*$/. */
  name: string;
  type: RecipeParameterType;
  default?: unknown;
  label?: string;
  description?: string;
  /** Allowed values for an enum parameter. */
  options?: string[];
  min?: number;
  max?: number;
}

// ── Worker transfer format ────────────────────────────────────────────────────
// Numeric columns use Float64Array as Transferable (zero-copy postMessage).
// String/boolean/datetime columns use (string|null)[].

export interface SerializedDataFrame {
  columnNames: string[];
  columnTypes: ColumnType[];
  /** Float64Array per float64/int64 column (Transferable). */
  numericColumns: Record<string, Float64Array>;
  /** Per string/boolean/datetime column. */
  stringColumns: Record<string, (string | null)[]>;
  /** Uint8Array null mask for numeric columns: 1 = the value at this index is null. */
  nullMasks: Record<string, Uint8Array>;
  rowCount: number;
}

// ── DataFrame utilities ───────────────────────────────────────────────────────

/** Converts rows-of-records to columnar DataFrame, inferring types. */
export function dfFromRecords(records: Record<string, unknown>[]): DataFrame {
  if (records.length === 0) return { columns: [], rowCount: 0 };
  const keys = Array.from(new Set(records.flatMap(r => Object.keys(r))));
  const columns: Column[] = keys.map(key => {
    const rawValues = records.map(r => r[key] ?? null);
    const type = inferColumnType(rawValues) as ColumnType;
    const values: CellValue[] = rawValues.map(v => {
      if (v == null) return null;
      const s = cellToStudioValue(v);
      if (type === "float64" || type === "int64") return typeof s === "number" ? s : Number(s);
      return String(s);
    });
    return { name: key, type, values };
  });
  return { columns, rowCount: records.length };
}

/** Converts columnar DataFrame back to rows-of-records. */
export function dfToRecords(df: DataFrame): Record<string, unknown>[] {
  const result: Record<string, unknown>[] = [];
  for (let i = 0; i < df.rowCount; i++) {
    const row: Record<string, unknown> = {};
    for (const col of df.columns) row[col.name] = col.values[i];
    result.push(row);
  }
  return result;
}

/** Builds a DataFrame from the DatabaseRowsResult format from lib/database/rows.ts. */
export function dfFromDatabaseRowsResult(result: DatabaseRowsResult): DataFrame {
  if (!result.records.length) {
    return {
      columns: result.columns.map(c => ({ name: c.name, type: c.type as ColumnType, values: [] })),
      rowCount: 0,
    };
  }
  const columns: Column[] = result.columns.map(meta => {
    const values = result.records.map(r => {
      const v = r[meta.name];
      if (v == null || v === "") return null;
      if (meta.type === "float64") return typeof v === "number" ? v : Number(v);
      if (meta.type === "boolean") return v === "true" || v === 1;
      return String(v);
    }) as CellValue[];
    return { name: meta.name, type: meta.type as ColumnType, values };
  });
  return { columns, rowCount: result.records.length };
}

export function dfSelectColumns(df: DataFrame, names: string[]): DataFrame {
  const nameSet = new Set(names);
  const columns = df.columns.filter(c => nameSet.has(c.name));
  return { columns, rowCount: df.rowCount, metadata: df.metadata };
}

export function dfDropColumns(df: DataFrame, names: string[]): DataFrame {
  const nameSet = new Set(names);
  const columns = df.columns.filter(c => !nameSet.has(c.name));
  return { columns, rowCount: df.rowCount, metadata: df.metadata };
}

export function dfAddColumn(df: DataFrame, col: Column): DataFrame {
  const existing = df.columns.findIndex(c => c.name === col.name);
  if (existing >= 0) {
    const columns = [...df.columns];
    columns[existing] = col;
    return { columns, rowCount: df.rowCount, metadata: df.metadata };
  }
  return { columns: [...df.columns, col], rowCount: df.rowCount, metadata: df.metadata };
}

export function dfReplaceColumn(df: DataFrame, col: Column): DataFrame {
  return dfAddColumn(df, col);  // same behavior: replaces if exists, appends if not
}

export function dfFilterRows(df: DataFrame, mask: boolean[]): DataFrame {
  const columns = df.columns.map(c => ({
    ...c,
    values: c.values.filter((_, i) => mask[i]),
  }));
  const rowCount = mask.filter(Boolean).length;
  return { columns, rowCount, metadata: df.metadata };
}

export function dfSliceRows(df: DataFrame, start: number, end: number): DataFrame {
  const columns = df.columns.map(c => ({ ...c, values: c.values.slice(start, end) }));
  return { columns, rowCount: end - start, metadata: df.metadata };
}

export function dfColumnByName(df: DataFrame, name: string): Column | undefined {
  return df.columns.find(c => c.name === name);
}

/** Extracts numeric values from a float64/int64 column (preserving nulls as null). */
export function dfGetNumericValues(col: Column): (number | null)[] {
  return col.values.map(v => (v == null ? null : Number(v)));
}

/** Returns only the non-null numeric values. */
export function dfGetNumericNonNull(col: Column): number[] {
  return col.values.filter((v): v is number => v != null && typeof v === "number");
}

/** Returns all column names in the DataFrame. */
export function dfColumnNames(df: DataFrame): string[] {
  return df.columns.map(c => c.name);
}

/** Appends rows from another DataFrame (must have same columns). */
export function dfAppendRows(df: DataFrame, other: DataFrame): DataFrame {
  const columns = df.columns.map((col, i) => ({
    ...col,
    values: [...col.values, ...(other.columns[i]?.values ?? [])],
  }));
  return { columns, rowCount: df.rowCount + other.rowCount, metadata: df.metadata };
}

// ── Worker serialization helpers ──────────────────────────────────────────────

export function serializeDataFrame(df: DataFrame): SerializedDataFrame {
  const numericColumns: Record<string, Float64Array> = {};
  const stringColumns: Record<string, (string | null)[]> = {};
  const nullMasks: Record<string, Uint8Array> = {};

  for (const col of df.columns) {
    if (col.type === "float64" || col.type === "int64") {
      const arr = new Float64Array(df.rowCount);
      const mask = new Uint8Array(df.rowCount);
      for (let i = 0; i < df.rowCount; i++) {
        const v = col.values[i];
        if (v == null) { mask[i] = 1; arr[i] = 0; }
        else arr[i] = Number(v);
      }
      numericColumns[col.name] = arr;
      nullMasks[col.name] = mask;
    } else {
      stringColumns[col.name] = col.values.map(v => (v == null ? null : String(v)));
    }
  }

  return {
    columnNames: df.columns.map(c => c.name),
    columnTypes: df.columns.map(c => c.type),
    numericColumns,
    stringColumns,
    nullMasks,
    rowCount: df.rowCount,
  };
}

export function deserializeDataFrame(sdf: SerializedDataFrame): DataFrame {
  const columns: Column[] = sdf.columnNames.map((name, i) => {
    const type = sdf.columnTypes[i];
    if (type === "float64" || type === "int64") {
      const arr = sdf.numericColumns[name];
      const mask = sdf.nullMasks[name];
      const values: CellValue[] = Array.from(arr).map((v, j) => (mask?.[j] ? null : v));
      return { name, type, values };
    }
    const values = sdf.stringColumns[name] as CellValue[];
    return { name, type, values };
  });
  return { columns, rowCount: sdf.rowCount };
}

// ── Row-filter condition (shared by filter_rows and the column-header Filter dropdown) ────────

export type FilterOperator =
  | "eq" | "neq" | "gt" | "lt" | "gte" | "lte"
  | "contains" | "not_contains" | "starts_with" | "ends_with"
  | "is_null" | "is_not_null" | "in_list" | "not_in_list" | "between"
  // Counted over the whole column: `value` is how many for top_n / bottom_n (ties are kept, so there can be more); above / below average leave out a cell equal to the average.
  | "top_n" | "bottom_n" | "above_average" | "below_average"
  // By calendar day (UTC): `value` / `valueTo` are 2024-03-05; for date_in `values` are the ticked years, months and days ("2024", "2024-03", "2024-03-05").
  | "date_before" | "date_after" | "date_between" | "date_in";

export interface FilterCondition {
  column: string;
  operator: FilterOperator;
  value?: string;
  /** Second bound for "between". */
  valueTo?: string;
  /** For "in_list" / "not_in_list": the exact values, as a real list. Preferred over `value`, the old comma-separated form, which
   *  can't hold a value that contains a comma. Compared as written (case matters); a number column also matches by number. */
  values?: string[];
  /** For "in_list" and "date_in": blank cells are kept too. ("not_in_list" always keeps them.) */
  includeBlank?: boolean;
}

// ── Standardize-values mapping (shared by standardize_values and the column-header dropdown) ──

export interface ValueMapping {
  fromValues: string[];
  toValue: string;
}

// ── Column rename pair (shared by rename_column and its ParamsForm field) ─────────────────────

export interface ColumnRename {
  oldName: string;
  newName: string;
}

// ── Sort key (shared by sort_rows and its ParamsForm field) ───────────────────────────────────

export interface SortKey {
  column: string;
  direction: "asc" | "desc";
  /** A list that says what comes first: Jan, Feb, Mar… or High, Medium, Low. A value that is not in it comes after the ones that are, in the usual order. Compared without regard to case or spaces round it. */
  order?: string[];
}

// ── Group-by aggregation spec (shared by aggregate_group_by and its ParamsForm field) ─────────

export type AggregationFunction =
  | "sum" | "avg" | "min" | "max" | "count" | "count_distinct"
  | "median" | "std_dev" | "first" | "last"
  // Added to match what a pivot table, Power Query's Group By and KNIME's GroupBy offer.
  | "count_all" | "count_null" | "mode" | "var" | "var_pop" | "std_dev_pop" | "product" | "range" | "percentile"
  | "skewness" | "kurtosis" | "geo_mean" | "harmonic_mean" | "concat" | "concat_distinct"
  // The values of a group kept together as a list, written as JSON text ([1,2,3] or ["a","b"]); Parse JSON / XML turns one back into rows.
  | "list" | "list_distinct";

export interface Aggregation {
  column: string;
  function: AggregationFunction;
  outputName: string;
  /** The extra value some calculations take: the fraction (0 to 1) of "percentile", the separator of "concat" and "concat_distinct". */
  arg?: number | string;
}

export function getTransferables(sdf: SerializedDataFrame): Transferable[] {
  const result: Transferable[] = [];
  for (const arr of Object.values(sdf.numericColumns)) result.push(arr.buffer);
  for (const arr of Object.values(sdf.nullMasks)) result.push(arr.buffer);
  return result;
}

// ── ColumnMeta conversion ─────────────────────────────────────────────────────

export function dfToColumnMeta(df: DataFrame): ColumnMeta[] {
  return df.columns.map((c, i) => ({
    name: c.name,
    type: c.type,
    nullable: c.values.some(v => v == null),
    ordinal: i + 1,
  }));
}
