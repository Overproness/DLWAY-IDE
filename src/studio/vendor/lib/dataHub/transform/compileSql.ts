// Greedy SQL folder: translates a prefix of PreprocessingPipeline.steps into a single SQL
// expression, stopping at the first step it can't fold (an unregistered transformId, or one
// whose specific params fall outside what's folded — see each folder's own comment). Heavy-
// import-free — only depends on lib/dataHub/engine/sql.ts and the plain PipelineStep type.
//
// Every identifier/literal goes through quoteIdent/quoteLiteral — this file is untrusted-input-
// shaped (step params originate from user-editable UI state) even though today's only caller
// passes in-app-generated params.

import { quoteIdent, quoteLiteral } from "../engine/sql";
import { castSpecsOf } from "../../ml/preprocessing/castSpecs";
import { castRulesOf } from "../../ml/preprocessing/castRules";
import { parseFilterLogic, renderLogic } from "../../ml/preprocessing/transforms/row/filterLogic";
import { booleanCastSql } from "./castSql";
import type { Aggregation, FilterCondition, PipelineStep, SortKey, ValueMapping } from "../../ml/preprocessing/types";

export interface FoldResult {
  sql: string;
  /** What the step learned from the rows, as its own `fit()` returns it (lib/ml/preprocessing/transforms): kept in a pipeline's `fittedStates` to apply the step again without learning. Only the folders of steps that learn give one. */
  state?: Record<string, unknown>;
  /** What the step says about the run, as the step in memory words it (a check's PASS and FAIL lines), shown in the step's log. */
  notes?: string[];
  /** For a step that checks the table: whether the check held. The rows are the same either way. */
  assertionPassed?: boolean;
  /** What the step writes into the table's `metadata` (the picture shape Resize sets for the model builder): a query cannot carry it, so the caller adds it to what the table already carried. */
  metadata?: Record<string, unknown>;
}

type StepFolder = (fromSql: string, step: PipelineStep) => FoldResult | null;

function foldColumnSelect(fromSql: string, step: PipelineStep): FoldResult | null {
  const params = step.params as { action?: "keep" | "remove"; columns?: string[]; by?: string };
  // Columns chosen by kind or by a name pattern depend on the table in hand, not on a list written down: that runs in JavaScript.
  if (params.by && params.by !== "names") return null;
  const columns = params.columns ?? [];
  if (columns.length === 0) return null;
  const list = columns.map(quoteIdent).join(", ");
  if (params.action === "keep") return { sql: `SELECT ${list} FROM (${fromSql})` };
  if (params.action === "remove") return { sql: `SELECT * EXCLUDE (${list}) FROM (${fromSql})` };
  return null;
}

function foldRenameColumn(fromSql: string, step: PipelineStep): FoldResult | null {
  const params = step.params as { renames?: { oldName: string; newName: string }[] };
  const renames = (params.renames ?? []).filter((r) => r.oldName && r.newName);
  if (renames.length === 0) return null;
  const list = renames.map((r) => `${quoteIdent(r.oldName)} AS ${quoteIdent(r.newName)}`).join(", ");
  return { sql: `SELECT * RENAME (${list}) FROM (${fromSql})` };
}

// Mirrors filterRows.ts's matchesCondition() exactly, including its numeric-aware eq/neq (compare
// as numbers when BOTH sides parse as one, else fall back to string equality) and its
// null/undefined -> "" coercion before the string comparison.
export function translateCondition(cond: FilterCondition, fromSql: string): string | null {
  const ident = quoteIdent(cond.column);
  const asText = `COALESCE(CAST(${ident} AS VARCHAR), '')`;
  const litText = quoteLiteral(cond.value ?? "");
  // A cell as the number the conditions read it as (NaN, infinity and anything else that is not a number leave it out).
  const asNumber = `TRY_CAST(CAST(${ident} AS VARCHAR) AS DOUBLE)`;
  const finiteNumbers = `SELECT x FROM (SELECT ${asNumber} AS x FROM (${fromSql})) WHERE isfinite(x)`;

  switch (cond.operator) {
    case "eq":
    case "neq": {
      const op = cond.operator === "eq" ? "=" : "!=";
      return (
        `(CASE WHEN TRY_CAST(CAST(${ident} AS VARCHAR) AS DOUBLE) IS NOT NULL ` +
        `AND TRY_CAST(${litText} AS DOUBLE) IS NOT NULL ` +
        `THEN CAST(${ident} AS DOUBLE) ${op} TRY_CAST(${litText} AS DOUBLE) ` +
        `ELSE ${asText} ${op} ${litText} END)`
      );
    }
    case "gt":
      return `TRY_CAST(CAST(${ident} AS VARCHAR) AS DOUBLE) > TRY_CAST(${litText} AS DOUBLE)`;
    case "lt":
      return `TRY_CAST(CAST(${ident} AS VARCHAR) AS DOUBLE) < TRY_CAST(${litText} AS DOUBLE)`;
    case "gte":
      return `TRY_CAST(CAST(${ident} AS VARCHAR) AS DOUBLE) >= TRY_CAST(${litText} AS DOUBLE)`;
    case "lte":
      return `TRY_CAST(CAST(${ident} AS VARCHAR) AS DOUBLE) <= TRY_CAST(${litText} AS DOUBLE)`;
    // contains / starts_with / ends_with, not LIKE: a % or _ typed into the value is the text it is, not a wildcard.
    case "contains":
      return `contains(LOWER(${asText}), LOWER(${litText}))`;
    case "not_contains":
      return `NOT contains(LOWER(${asText}), LOWER(${litText}))`;
    case "starts_with":
      return `starts_with(LOWER(${asText}), LOWER(${litText}))`;
    case "ends_with":
      return `ends_with(LOWER(${asText}), LOWER(${litText}))`;
    case "top_n":
    case "bottom_n": {
      // The n-th largest (smallest) number is the edge: every cell at or beyond it is kept, so ties are kept and a column with fewer than n numbers keeps them all.
      const raw = (cond.value ?? "").trim();
      const n = raw === "" ? Number.NaN : Math.floor(Number(raw));
      if (!(n >= 1)) return "FALSE";
      if (!Number.isSafeInteger(n)) return null;
      const top = cond.operator === "top_n";
      const edge = `(SELECT ${top ? "MIN" : "MAX"}(x) FROM (${finiteNumbers} ORDER BY x ${top ? "DESC" : "ASC"} LIMIT ${n}))`;
      return `(isfinite(${asNumber}) AND ${asNumber} ${top ? ">=" : "<="} ${edge})`;
    }
    case "above_average":
    case "below_average": {
      // The same hair of margin as filterRows.ts's AVERAGE_TOLERANCE.
      const above = cond.operator === "above_average";
      const mean = `(SELECT AVG(x) ${above ? "+" : "-"} 1e-9 * GREATEST(1.0, ABS(AVG(x))) FROM (${finiteNumbers}))`;
      return `(isfinite(${asNumber}) AND ${asNumber} ${above ? ">" : "<"} ${mean})`;
    }
    case "is_null":
      return `(${ident} IS NULL OR CAST(${ident} AS VARCHAR) = '')`;
    case "is_not_null":
      return `NOT (${ident} IS NULL OR CAST(${ident} AS VARCHAR) = '')`;
    case "in_list":
    case "not_in_list": {
      if (cond.values) {
        // The same two ways of matching as filterRows.ts's inValueList: the text as written, or — in a number column — the same number.
        const texts = cond.values.map((v) => quoteLiteral(v));
        const numbers = cond.values.filter((v) => v.trim() !== "" && Number.isFinite(Number(v))).map((v) => String(Number(v)));
        const byText = texts.length > 0 ? `CAST(${ident} AS VARCHAR) IN (${texts.join(", ")})` : "FALSE";
        const byNumber = numbers.length > 0 ? `(typeof(${ident}) <> 'VARCHAR' AND TRY_CAST(${ident} AS DOUBLE) IN (${numbers.join(", ")}))` : "FALSE";
        const matches = `(${byText} OR ${byNumber})`;
        const blank = `(${ident} IS NULL OR CAST(${ident} AS VARCHAR) = '')`;
        return cond.operator === "in_list" ? (cond.includeBlank ? `(${blank} OR COALESCE(${matches}, FALSE))` : `(NOT ${blank} AND COALESCE(${matches}, FALSE))`) : `(${blank} OR NOT COALESCE(${matches}, FALSE))`;
      }
      if (cond.operator === "not_in_list") return null;
      const items = (cond.value ?? "")
        .split(",")
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);
      if (items.length === 0) return "FALSE";
      const list = items.map((s) => quoteLiteral(s)).join(", ");
      return `LOWER(${asText}) IN (${list})`;
    }
    case "between": {
      if (cond.valueTo === undefined) return null;
      return (
        `TRY_CAST(CAST(${ident} AS VARCHAR) AS DOUBLE) BETWEEN TRY_CAST(${litText} AS DOUBLE) ` +
        `AND TRY_CAST(${quoteLiteral(cond.valueTo)} AS DOUBLE)`
      );
    }
    default:
      return null;
  }
}

/** The WHERE of a Filter rows step from its conditions. Removing the rows that match keeps every row that does not: a condition that is unknown for a row (a missing value
 *  compared with something) is not a match, as in the in-memory step. */
export function filterWhere(clauses: string[], logic: "AND" | "OR" | undefined, action: "keep" | "remove" | undefined): string {
  const joined = clauses.join(logic === "OR" ? " OR " : " AND ");
  return action === "remove" ? `NOT COALESCE((${joined}), FALSE)` : joined;
}

function foldFilterRows(fromSql: string, step: PipelineStep): FoldResult | null {
  const params = step.params as { conditions?: FilterCondition[]; logic?: "AND" | "OR"; action?: "keep" | "remove"; logicExpression?: string };
  const conditions = params.conditions ?? [];
  if (conditions.length === 0) return null;
  const clauses = conditions.map((c) => translateCondition(c, fromSql));
  if (clauses.some((c) => c === null)) return null;
  if ((params.logicExpression ?? "").trim() !== "") {
    const parsed = parseFilterLogic(params.logicExpression!, conditions.length);
    if (!parsed.ok) return null;
    // Each condition is a plain true or false (an empty cell does not meet it), so NOT of one keeps the rows the JavaScript twin keeps.
    const combined = renderLogic(parsed.tree, (clauses as string[]).map((c) => `COALESCE((${c}), FALSE)`));
    return { sql: `SELECT * FROM (${fromSql}) WHERE ${params.action === "remove" ? `NOT ${combined}` : combined}` };
  }
  return { sql: `SELECT * FROM (${fromSql}) WHERE ${filterWhere(clauses as string[], params.logic, params.action)}` };
}

function foldSortRows(fromSql: string, step: PipelineStep): FoldResult | null {
  const params = step.params as { columns?: SortKey[] };
  const keys = params.columns ?? [];
  if (keys.length === 0) return null;
  if (keys.some((k) => (k.order ?? []).length > 0)) return null; // a custom order of values is worked out in JavaScript
  // Mirrors sortRows.ts's compareValues + its caller: compareValues(null, x) always returns -1,
  // but the caller negates the comparator for "desc" keys — so a null sorts *first* for asc and
  // *last* for desc, not first unconditionally (found live: only a null row's position differed
  // between the JS and SQL results, everything else matched exactly).
  // Text goes ignoring case and accents first and then exactly (lib/text/compareText.ts, docs/native-port/19 D1): `strip_accents(lower(col))` and then `col`, whose bytes are in code-point order.
  // A column that is not text keeps its own order: typeof() is the same for every row of a column, so the first key is a constant there and costs nothing.
  const list = keys
    .map((k) => {
      const column = quoteIdent(k.column);
      const direction = k.direction === "desc" ? "DESC NULLS LAST" : "ASC NULLS FIRST";
      return `(CASE WHEN typeof(${column}) = 'VARCHAR' THEN strip_accents(lower(CAST(${column} AS VARCHAR))) END) ${direction}, ${column} ${direction}`;
    })
    .join(", ");
  return { sql: `SELECT * FROM (${fromSql}) ORDER BY ${list}` };
}

function foldDropMissingRows(fromSql: string, step: PipelineStep): FoldResult | null {
  const params = step.params as { how?: "any" | "all"; columns?: string[] };
  const columns = params.columns;
  // Column list is empty *at compile time* only when explicitly opted into (no columns picked
  // means "all columns" in the JS transform, but that requires knowing the live schema, which
  // this string-only folder doesn't have) — refuse rather than silently fold the wrong columns.
  if (!columns || columns.length === 0) return null;
  const isMissing = (c: string) => `(${quoteIdent(c)} IS NULL OR CAST(${quoteIdent(c)} AS VARCHAR) = '')`;
  const isPresent = (c: string) => `NOT ${isMissing(c)}`;
  const where =
    params.how === "all"
      ? `NOT (${columns.map(isMissing).join(" AND ")})`
      : columns.map(isPresent).join(" AND ");
  return { sql: `SELECT * FROM (${fromSql}) WHERE ${where}` };
}

function foldTrimWhitespace(fromSql: string, step: PipelineStep): FoldResult | null {
  const params = step.params as { columns?: string[]; mode?: "both" | "left" | "right" };
  const columns = params.columns;
  // Same reasoning as drop-missing-rows: "all string columns" needs a live schema this folder
  // doesn't have.
  if (!columns || columns.length === 0) return null;
  const trimFn = params.mode === "left" ? "LTRIM" : params.mode === "right" ? "RTRIM" : "TRIM";
  const exprs = columns.map((c) => {
    const ident = quoteIdent(c);
    // chr(160) = non-breaking space, replaced with a regular space before trimming, matching
    // trimWhitespace.ts's own pre-pass.
    return `${trimFn}(REPLACE(${ident}, chr(160), ' ')) AS ${ident}`;
  });
  return { sql: `SELECT * REPLACE (${exprs.join(", ")}) FROM (${fromSql})` };
}

function foldNormalizeCase(fromSql: string, step: PipelineStep): FoldResult | null {
  const params = step.params as { columns?: string[]; to?: "lowercase" | "uppercase" | "titlecase" };
  const columns = params.columns;
  if (!columns || columns.length === 0) return null;
  // titlecase: not folded. normalizeCase.ts's exact regex (capitalize the first character after
  // start-of-string, whitespace, or a hyphen) has no clean SQL equivalent — checked live: this
  // DuckDB build doesn't even have initcap() at all ("Catalog Error: Scalar Function with name
  // initcap does not exist"), and building the equivalent from regexp_replace would need a
  // per-match uppercase callback SQL's regexp_replace doesn't support. Confirmed absent rather
  // than assumed.
  if (params.to !== "lowercase" && params.to !== "uppercase") return null;
  const fn = params.to === "lowercase" ? "LOWER" : "UPPER";
  const exprs = columns.map((c) => `${fn}(${quoteIdent(c)}) AS ${quoteIdent(c)}`);
  return { sql: `SELECT * REPLACE (${exprs.join(", ")}) FROM (${fromSql})` };
}

// Scoped to onFailure:"null" and target types {float64,int64,string,boolean} — matches
// castType.ts's own transform() logic exactly for those. Not folded, disclosed rather than
// risked: "keep_original" (per-value fallback between the cast result and the original — SQL's
// CASE branches need one common type, and this needs two different ones depending on the row),
// "error" (a side-channel assertionPassed flag with no SQL equivalent), and "datetime" (JS
// produces `new Date(v).toISOString()` exactly — replicating that precise format in SQL wasn't
// verified and getting it subtly wrong would be worse than not folding).
function foldCastType(fromSql: string, step: PipelineStep): FoldResult | null {
  const specs = Object.entries(castSpecsOf((step.params as { columns?: unknown }).columns));
  if (specs.length === 0) return null;
  if (specs.some(([, spec]) => spec.onFailure !== "null")) return null;
  // A rule picks its columns from the table in hand, which this string-only folder does not see.
  if (castRulesOf((step.params as { rules?: unknown }).rules).length > 0) return null;

  const exprs: string[] = [];
  for (const [colName, spec] of specs) {
    const ident = quoteIdent(colName);
    const asText = `CAST(${ident} AS VARCHAR)`;
    switch (spec.targetType) {
      case "float64":
        // castType.ts strips thousands-separator commas before parsing.
        exprs.push(`TRY_CAST(REPLACE(${asText}, ',', '') AS DOUBLE) AS ${ident}`);
        break;
      case "int64":
        // Math.trunc, not round — TRUNC matches truncation-toward-zero semantics.
        exprs.push(`CAST(TRUNC(TRY_CAST(REPLACE(${asText}, ',', '') AS DOUBLE)) AS BIGINT) AS ${ident}`);
        break;
      case "boolean":
        // The same words as castType.ts (yes/no, y/n, t/f, 1/0, on/off, true/false); anything else becomes NULL.
        exprs.push(`${booleanCastSql(ident)} AS ${ident}`);
        break;
      case "string":
        exprs.push(`${asText} AS ${ident}`);
        break;
      default:
        return null; // datetime, or an unrecognized target — don't fold this step
    }
  }
  return { sql: `SELECT * REPLACE (${exprs.join(", ")}) FROM (${fromSql})` };
}

// Exact-match only — fuzzy (Levenshtein) matching has no SQL equivalent. Partitions by the
// dedup-key columns and keeps one row per group via QUALIFY + ROW_NUMBER, ordered by a synthetic
// row-ordinal so "keep first" / "keep last" map onto ASC / DESC exactly as deduplicateRows.ts's
// own `indices` array order (source row order) would.
function foldDeduplicateRows(fromSql: string, step: PipelineStep): FoldResult | null {
  const params = step.params as { columns?: string[]; keepFirst?: boolean; fuzzy?: boolean; keepBy?: string; orderColumn?: string | string[] };
  if (params.fuzzy) return null;
  const columns = params.columns;
  const by = params.keepBy ?? "position";
  if (by === "most-filled") return null; // counts the filled cells of every column: needs the table's columns, which this string-only folder does not have
  const decider = Array.isArray(params.orderColumn) ? params.orderColumn[0] : params.orderColumn;
  if ((by === "largest" || by === "smallest") && !decider) return null;
  // Empty columns means "all columns" in deduplicateRows.ts, which needs the live schema this
  // string-only folder doesn't have (PARTITION BY doesn't accept a bare `*`) — refuse rather than
  // guess.
  if (!columns || columns.length === 0) return null;
  const partitionList = columns.map(quoteIdent).join(", ");
  const dir = params.keepFirst === false ? "DESC" : "ASC";
  // The row with the largest (or smallest) value of a column stays, an empty value never wins, and a tie keeps the earlier row.
  const order = by === "largest" || by === "smallest" ? `${quoteIdent(decider!)} ${by === "largest" ? "DESC" : "ASC"} NULLS LAST, _rn ASC` : `_rn ${dir}`;
  return {
    sql:
      `WITH _numbered AS (SELECT *, row_number() OVER () AS _rn FROM (${fromSql})) ` +
      `SELECT * EXCLUDE (_rn) FROM _numbered ` +
      `QUALIFY row_number() OVER (PARTITION BY ${partitionList} ORDER BY ${order}) = 1 ORDER BY _rn`,
  };
}

const AGG_FUNCTIONS: Record<string, (colSql: string, arg?: number | string) => string | null> = {
  count: (c) => `count(${c})`,
  count_all: () => "count(*)",
  count_null: (c) => `count(*) - count(${c})`,
  count_distinct: (c) => `count(DISTINCT ${c})`,
  // A group whose values are all empty adds up to 0, as aggregateGroupBy.ts and pandas give (docs/native-port/19 D2); SQL's own answer is NULL.
  sum: (c) => `COALESCE(sum(${c}), 0)`,
  avg: (c) => `avg(${c})`,
  min: (c) => `min(${c})`,
  max: (c) => `max(${c})`,
  median: (c) => `median(${c})`,
  // aggregateGroupBy.ts's std_dev divides by (n-1) — sample, not population — matching
  // stddev_samp, not stddev_pop (the opposite convention from chunk 6's ColumnProfile.numeric.std
  // — different transform, different JS implementation, deliberately not assumed to match).
  // aggregateGroupBy.ts also returns 0 (not null) for fewer than 2 values; stddev_samp returns
  // NULL for that case, hence the COALESCE.
  std_dev: (c) => `COALESCE(stddev_samp(${c}), 0)`,
  std_dev_pop: (c) => `stddev_pop(${c})`,
  var: (c) => `var_samp(${c})`,
  var_pop: (c) => `var_pop(${c})`,
  product: (c) => `product(${c})`,
  range: (c) => `(max(${c}) - min(${c}))`,
  // interpolated between the two nearest values, like the step's own percentile
  percentile: (c, arg) => (typeof arg === "number" && Number.isFinite(arg) && arg >= 0 && arg <= 1 ? `quantile_cont(${c}, ${arg})` : null),
  first: (c) => `first(${c}) FILTER (WHERE ${c} IS NOT NULL)`,
  last: (c) => `last(${c}) FILTER (WHERE ${c} IS NOT NULL)`,
  // mode, skewness, kurtosis, geometric and harmonic mean and joining text have no database function that gives the step's answer (a tie, a sample correction, the row order), so they run in memory.
};

function foldAggregateGroupBy(fromSql: string, step: PipelineStep): FoldResult | null {
  const params = step.params as { groupByColumns?: string[]; aggregations?: Aggregation[]; everyColumn?: string; totals?: string };
  // Calculations on every column of a kind, and subtotals, depend on the table in hand: they run in JavaScript.
  if ((params.everyColumn ?? "").trim() !== "" || (params.totals && params.totals !== "none")) return null;
  const groupBy = params.groupByColumns ?? [];
  const aggregations = params.aggregations ?? [];
  if (aggregations.length === 0) return null;
  if (aggregations.some((a) => !(a.function in AGG_FUNCTIONS) || !a.column || !a.outputName)) return null;

  const exprs = aggregations.map((a) => AGG_FUNCTIONS[a.function](quoteIdent(a.column), a.arg));
  if (exprs.some((e) => e === null)) return null;
  const aggExprs = aggregations.map((a, i) => `${exprs[i]} AS ${quoteIdent(a.outputName)}`);
  // no group-by column: the whole table is one group, and its one row is there even when the table has no rows
  if (groupBy.length === 0) return { sql: `SELECT ${aggExprs.join(", ")} FROM (${fromSql})` };
  const groupList = groupBy.map(quoteIdent).join(", ");
  return {
    sql: `SELECT ${groupList}, ${aggExprs.join(", ")} FROM (${fromSql}) GROUP BY ${groupList}`,
  };
}

// orderedColumns first (in the given order), then every other column in its original order —
// DuckDB's `* EXCLUDE (...)` preserves source column order for "everything else", so this needs
// no knowledge of the full column list at all, unlike column-select/trim-whitespace's "empty
// means all columns" cases.
function foldReorderColumns(fromSql: string, step: PipelineStep): FoldResult | null {
  const params = step.params as { orderedColumns?: string[] };
  const order = params.orderedColumns ?? [];
  if (order.length === 0) return null;
  const list = order.map(quoteIdent).join(", ");
  return { sql: `SELECT ${list}, * EXCLUDE (${list}) FROM (${fromSql})` };
}

// A dictionary lookup with an unmapped fallback — CASE's simple form (CASE <expr> WHEN ...) is
// exactly a dictionary switch, and SQL's NULL-never-matches-WHEN semantics naturally reproduce
// standardizeValues.ts's own "null values are never remapped" rule without a special-cased arm:
// CAST(NULL AS VARCHAR) as the switch subject falls through to ELSE either way, and ELSE is
// either the original (still-NULL) column or a NULL literal — both correctly stay NULL.
function foldStandardizeValues(fromSql: string, step: PipelineStep): FoldResult | null {
  const params = step.params as { column?: string; mappings?: ValueMapping[]; unmappedBehavior?: string };
  const column = params.column;
  const mappings = params.mappings ?? [];
  if (!column || mappings.length === 0) return null;
  const ident = quoteIdent(column);
  const whens = mappings.flatMap((m) => m.fromValues.map((from) => `WHEN ${quoteLiteral(from)} THEN ${quoteLiteral(m.toValue)}`));
  const elseExpr = params.unmappedBehavior === "set_null" ? "NULL" : `CAST(${ident} AS VARCHAR)`;
  return {
    sql: `SELECT * REPLACE ((CASE CAST(${ident} AS VARCHAR) ${whens.join(" ")} ELSE ${elseExpr} END) AS ${ident}) FROM (${fromSql})`,
  };
}

// DuckDB's own sha256() scalar (confirmed live: sha256('hello') matches the standard test
// vector), matching exactly what hashColumn.ts's fitAsync/transformAsync compute via
// crypto.subtle.digest — same algorithm, same hex encoding. NULL is defensively guarded rather
// than trusted to propagate on its own, matching the real transform's own "nulls stay null" rule.
function foldHashColumn(fromSql: string, step: PipelineStep): FoldResult | null {
  const params = step.params as { columns?: string[] };
  const columns = params.columns ?? [];
  if (columns.length === 0) return null;
  const exprs = columns.map((col) => {
    const ident = quoteIdent(col);
    return `(CASE WHEN ${ident} IS NULL THEN NULL ELSE sha256(CAST(${ident} AS VARCHAR)) END) AS ${ident}`;
  });
  return { sql: `SELECT * REPLACE (${exprs.join(", ")}) FROM (${fromSql})` };
}

// Format changes how a column is SHOWN, never its values, so in SQL it passes every row through untouched. Folding it
// matters: without a translation, adding a format forced the whole recipe off the fast path into the in-memory one. The
// format itself is saved with the new version by lib/dataHub/transform/columnFormats.ts.
function foldFormatColumn(fromSql: string): FoldResult {
  return { sql: `SELECT * FROM (${fromSql})` };
}

const FOLDERS: Record<string, StepFolder> = {
  "format-column": foldFormatColumn,
  "column-select": foldColumnSelect,
  "rename-column": foldRenameColumn,
  "filter-rows": foldFilterRows,
  "sort-rows": foldSortRows,
  "drop-missing-rows": foldDropMissingRows,
  "trim-whitespace": foldTrimWhitespace,
  "normalize-case": foldNormalizeCase,
  "cast-type": foldCastType,
  "deduplicate-rows": foldDeduplicateRows,
  "aggregate-group-by": foldAggregateGroupBy,
  "reorder-columns": foldReorderColumns,
  "standardize-values": foldStandardizeValues,
  "hash-column": foldHashColumn,
};

export function isTransformFoldable(transformId: string): boolean {
  return transformId in FOLDERS;
}

/** Folds one single-input step against an already-built `fromSql`, or null if it can't be folded
 *  (unregistered transformId, or params outside what's folded). Exported so compileMultiInputSql's
 *  engine-aware compileStepsWithMultiInput can reuse every single-input folder above without
 *  duplicating this dispatch — join/union themselves are never in FOLDERS (they need a live engine
 *  to resolve a second input, which this file deliberately has no access to). */
export function foldStep(fromSql: string, step: PipelineStep): FoldResult | null {
  const folder = FOLDERS[step.transformId];
  return folder ? folder(fromSql, step) : null;
}

export interface CompileStepsResult {
  /** null when nothing folded (foldedCount === 0) — callers should run the whole pipeline in JS. */
  sql: string | null;
  foldedCount: number;
  /** First step id the folder gave up at, or null if every enabled step folded. */
  blockedAtStepId: string | null;
}

/** Folds steps greedily from the top, stopping at the first one that can't fold (its transformId
 *  isn't registered here, or its specific params fall outside what's folded — e.g. titlecase, or
 *  drop-missing-rows/trim-whitespace with an empty column list meaning "all columns"). Disabled
 *  steps are skipped entirely (matching PipelineRunner) and never block folding.
 *
 *  `baseTableSql` is a bare table-function reference (a FormatDescriptor.duckdbReader() result,
 *  e.g. `read_csv_auto('f')`) — valid directly in a FROM clause, but NOT valid re-wrapped in
 *  parens as a derived table (`FROM (read_csv_auto('f'))` is a syntax error; parenthesized FROM
 *  expects a SELECT). Every folder below parenthesizes its input, so the base is first turned
 *  into a real SELECT statement here, once, and everything folded after that nests correctly. */
export function compileSteps(steps: PipelineStep[], baseTableSql: string): CompileStepsResult {
  let sql = `SELECT * FROM ${baseTableSql}`;
  let foldedCount = 0;
  let blockedAtStepId: string | null = null;

  for (const step of steps) {
    if (!step.enabled) continue;
    const result = foldStep(sql, step);
    if (!result) {
      blockedAtStepId = step.id;
      break;
    }
    sql = result.sql;
    foldedCount++;
  }

  return { sql: foldedCount > 0 ? sql : null, foldedCount, blockedAtStepId };
}
