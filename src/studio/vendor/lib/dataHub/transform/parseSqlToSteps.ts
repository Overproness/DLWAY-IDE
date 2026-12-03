// The "code → steps" half of the design's "two-way: edit code ⇄ steps update" (artboard 11a).
//
// This is NOT a general SQL parser and deliberately not the inverse of compileSql.ts's own
// generated output (which is semantics-preserving-ugly — `TRY_CAST(CAST("x" AS VARCHAR) AS
// DOUBLE) > ...` — and no fun to hand-edit). It parses a *clean, simple* SELECT a user typed
// into the code drawer into a small set of pipeline steps: column projection, row filters,
// sorting, and (given a dataset-name resolver — see JoinDatasetResolver below) a join against a
// second dataset. Anything outside that narrow grammar (GROUP BY's own HAVING / subquery / UNION /
// window functions / a multi-condition JOIN ON / LIMIT / most function calls / …) returns an
// `error` rather than a wrong guess — the drawer then keeps the visual steps untouched and the
// user runs the SQL as a preview instead.
//
// A JOIN needs to resolve "the other table's name" into a real dataset id, which this otherwise
// pure, synchronous, engine-free function has no way to do on its own — the same architectural
// reason compileSql.ts itself keeps join/union folding in a separate, engine-aware sibling module
// rather than its own synchronous folder. `resolveDatasetId` is an optional second parameter for
// exactly that: omit it (every pre-existing call site) and a JOIN is rejected with a clear,
// honest error instead of silently failing to resolve; supply it (CodeDrawer's real callers,
// backed by the live dataset store) and a JOIN becomes a real `join` step.
//
// Grammar accepted (case-insensitive keywords):
//   SELECT [DISTINCT] (*| item[, item]*)
//          FROM primary [[INNER|LEFT|RIGHT|FULL[ OUTER]] JOIN secondary ON a.col = b.col]
//          [WHERE cond [AND|OR cond]*] [GROUP BY col[, col]*] [ORDER BY col [ASC|DESC][, ...]]
//   item := ident | ident AS alias        (an alias → a rename-column step; in a GROUP BY query,
//         | AGG(ident|expr) [AS alias]      an AGG(...) → one aggregation in the group-by step —
//         | CAST(ident AS type) [AS alias]  a *simple arithmetic* expr argument, e.g. `price*qty`,
//                                            first becomes a derive-column step feeding a synthetic
//                                            column the aggregation then reads (see
//                                            isSimpleArithmeticExpr below); anything fancier —
//                                            CASE, string literals, nested function calls — still
//                                            has no visual-step equivalent and is rejected)
//   AGG  := COUNT | COUNT DISTINCT | SUM | AVG | MIN | MAX | MEDIAN | STDDEV[_SAMP]
//   cond := ident <op> <value>            (op: = != <> > < >= <=)
//         | ident [NOT] LIKE 'pattern'    ('%x%'->contains, 'x%'->starts_with, '%x'->ends_with, 'x'->contains)
//         | ident IS [NOT] NULL
// A join (when present) is always the FIRST step of either branch below — matching real SQL
// evaluation order, where FROM/JOIN happens before WHERE/SELECT/ORDER BY — so every other clause
// can already see the joined columns (including a suffix_both-conflict-resolved right-side name).
// Non-GROUP-BY produced step order: [join →] filter → sort → cast-type → column-select →
// deduplicate-rows (DISTINCT) → rename-column. GROUP BY produced step order:
// [join →] filter → derive-column (one per expression-argument aggregate, if any) →
// aggregate-group-by → sort. CAST inside a GROUP BY's own SELECT list isn't supported — same
// "no visual-step equivalent" treatment as any other unrecognized function call there.
// A CAST always casts its column *in place* (matching cast-type.ts's own semantics) — `CAST(amount
// AS DOUBLE) AS amount_num` is a cast plus a *separate* rename layered on top, exactly like a plain
// `amount AS amount_num` alias would be, not a special "cast and rename in one step" concept.

import type { Aggregation, AggregationFunction, FilterCondition, FilterOperator, SortKey } from "@/lib/ml/preprocessing/types";
import type { CastOnFailure, CastTargetType } from "@/lib/ml/preprocessing/transforms/structural/castType";

export interface ParsedStepSpec {
  transformId: string;
  params: Record<string, unknown>;
  label: string;
}

export type ParseSqlResult = { steps: ParsedStepSpec[] } | { error: string };

const BLOCKED = /\b(HAVING|UNION|INTERSECT|EXCEPT|LIMIT|OFFSET|WITH|EXCLUDE|RENAME|WINDOW|QUALIFY|PIVOT|UNPIVOT|USING|LATERAL)\b|\bOVER\s*\(|\(\s*SELECT\b/i;

/** Resolves a table name referenced in a JOIN clause to a real dataset id — supplied by a real
 *  caller (CodeDrawer, backed by the live dataset store); omitted, a JOIN is a clear, honest
 *  rejection rather than a silent no-op. Returns null when no dataset by that name is found. */
export type JoinDatasetResolver = (tableName: string) => string | null;

const AGG_FN: Record<string, AggregationFunction> = {
  SUM: "sum",
  AVG: "avg",
  MEAN: "avg",
  MIN: "min",
  MAX: "max",
  MEDIAN: "median",
  STDDEV: "std_dev",
  STDDEV_SAMP: "std_dev",
};

/** A character-class allowlist for the ONE arithmetic shape this file will turn into a
 *  derive-column formula: bare identifiers, quoted identifiers, numeric literals, whitespace,
 *  parens, and `+ - * /` — nothing else (no string literals, no CASE, no nested function calls).
 *  Requires at least one operator so a lone identifier that merely failed `unquoteIdent` (an
 *  actual syntax mistake) isn't silently treated as a one-term "expression". */
function isSimpleArithmeticExpr(expr: string): boolean {
  return /^[A-Za-z0-9_"\s+\-*/().]+$/.test(expr) && /[+\-*/]/.test(expr);
}

/** derive-column's own formula language (components/studio/dashboard/calculatedFields.ts) shares
 *  SQL's arithmetic operators and bare-identifier syntax exactly, but quotes a name with spaces
 *  via `[Field Name]` brackets, not SQL's `"double quotes"` — the only translation needed. */
function sqlExprToFormula(expr: string): string {
  return expr.replace(/"([^"]+)"/g, "[$1]");
}

interface ParsedAggregateItem {
  aggregation: Aggregation;
  /** A derive-column step that must run before the aggregate-group-by step, when the aggregate's
   *  argument was a simple arithmetic expression rather than a bare column. */
  deriveStep?: ParsedStepSpec;
}

/** Resolves an aggregate function's argument to a column name — either the bare column it already
 *  is, or (for a simple arithmetic expression only) a synthetic derived column fed by a new
 *  derive-column step. `index` makes the synthetic name unique across a SELECT list with several
 *  expression-argument aggregates. */
function resolveAggregateArg(inner: string, index: number): { column: string; deriveStep?: ParsedStepSpec } | { error: string } {
  const col = unquoteIdent(inner);
  if (col) return { column: col };
  if (!isSimpleArithmeticExpr(inner)) return { error: `Couldn't parse "${inner.slice(0, 60)}" as a column or a simple arithmetic expression.` };
  const derivedName = `_calc_${index}`;
  return {
    column: derivedName,
    deriveStep: {
      transformId: "derive-column",
      params: { outputName: derivedName, formulaExpression: sqlExprToFormula(inner) },
      label: `Derive: ${inner.slice(0, 40)}`,
    },
  };
}

/** `AGG(col|expr)` / `COUNT(*)` / `COUNT(DISTINCT col|expr)` [`AS alias`] → one aggregation (plus
 *  an optional derive-column step when the argument was an expression, not a bare column), an
 *  error string, or null if this isn't an aggregate expression at all. */
function parseAggregate(item: string, index: number): ParsedAggregateItem | { error: string } | null {
  const aliasM = item.match(/^(.+?)\s+AS\s+(.+)$/i);
  const expr = (aliasM ? aliasM[1] : item).trim();
  const alias = aliasM ? unquoteIdent(aliasM[2]) : null;
  if (aliasM && !alias) return { error: `Couldn't parse the alias in "${item.slice(0, 60)}"` };

  const m = expr.match(/^([A-Za-z_]+)\s*\(\s*(.*?)\s*\)$/);
  if (!m) return null;
  const fnRaw = m[1].toUpperCase();
  const inner = m[2].trim();

  if (fnRaw === "COUNT") {
    const distinctM = inner.match(/^DISTINCT\s+(.+)$/i);
    if (distinctM) {
      const resolved = resolveAggregateArg(distinctM[1], index);
      if ("error" in resolved) return { error: `Couldn't parse "${item.slice(0, 60)}": ${resolved.error}` };
      return {
        aggregation: { column: resolved.column, function: "count_distinct", outputName: alias ?? `count_distinct_${resolved.column}` },
        deriveStep: resolved.deriveStep,
      };
    }
    if (inner === "*") return { error: "COUNT(*) has no column to count, use COUNT(<column>) instead." };
    const resolved = resolveAggregateArg(inner, index);
    if ("error" in resolved) return { error: `Couldn't parse "${item.slice(0, 60)}": ${resolved.error}` };
    return {
      aggregation: { column: resolved.column, function: "count", outputName: alias ?? `count_${resolved.column}` },
      deriveStep: resolved.deriveStep,
    };
  }

  const fn = AGG_FN[fnRaw];
  if (!fn) return { error: `Unsupported aggregate "${fnRaw}(...)", no visual-step equivalent.` };
  const resolved = resolveAggregateArg(inner, index);
  if ("error" in resolved) return { error: `Couldn't parse the column in "${item.slice(0, 60)}": ${resolved.error}` };
  return {
    aggregation: { column: resolved.column, function: fn, outputName: alias ?? `${fn}_${resolved.column}` },
    deriveStep: resolved.deriveStep,
  };
}

const CAST_TYPE_MAP: Record<string, CastTargetType> = {
  DOUBLE: "float64",
  FLOAT: "float64",
  REAL: "float64",
  NUMERIC: "float64",
  DECIMAL: "float64",
  INT: "int64",
  INTEGER: "int64",
  BIGINT: "int64",
  SMALLINT: "int64",
  BOOLEAN: "boolean",
  BOOL: "boolean",
  VARCHAR: "string",
  TEXT: "string",
  STRING: "string",
  CHAR: "string",
  DATE: "datetime",
  TIMESTAMP: "datetime",
  DATETIME: "datetime",
};

interface ParsedCastItem {
  column: string;
  targetType: CastTargetType;
  /** The output alias if `AS alias` follows the closing paren, else null (same column name). */
  alias: string | null;
}

/** `CAST(ident AS type) [AS alias]` → a parsed cast, an error, or null if this isn't a CAST
 *  expression at all (falls through to the generic function-call rejection below it). */
function parseCastItem(item: string): ParsedCastItem | { error: string } | null {
  const m = item.match(/^CAST\s*\(\s*(.+?)\s+AS\s+([A-Za-z]+)\s*\)\s*(?:AS\s+(.+))?$/i);
  if (!m) return null;
  const column = unquoteIdent(m[1]);
  if (!column) return { error: `Couldn't parse the column in "${item.slice(0, 60)}"` };
  const targetType = CAST_TYPE_MAP[m[2].toUpperCase()];
  if (!targetType) return { error: `Unsupported CAST target type "${m[2]}", no visual-step equivalent.` };
  const alias = m[3] ? unquoteIdent(m[3]) : null;
  if (m[3] && !alias) return { error: `Couldn't parse the alias in "${item.slice(0, 60)}"` };
  return { column, targetType, alias };
}

/** Splits on a separator regex while ignoring occurrences inside single-quoted string literals OR
 *  inside parens — needed so a nested multi-argument function call in a SELECT/GROUP BY/ORDER BY
 *  list (e.g. `ROUND(price, 2)`) doesn't get torn apart on its own inner comma. WHERE-clause
 *  AND/OR splitting also goes through this function, but this grammar's conditions never contain
 *  parens at all, so paren-depth tracking is a no-op there — safe to share one implementation. */
function splitTopLevel(input: string, sepRe: RegExp): string[] {
  const parts: string[] = [];
  let buf = "";
  let inStr = false;
  let parenDepth = 0;
  const re = new RegExp(sepRe.source, "gi" + (sepRe.flags.includes("s") ? "s" : ""));
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (ch === "'") {
      // '' inside a string is an escaped quote — stay in-string.
      if (inStr && input[i + 1] === "'") {
        buf += "''";
        i++;
        continue;
      }
      inStr = !inStr;
      buf += ch;
      continue;
    }
    if (!inStr) {
      if (ch === "(") parenDepth++;
      else if (ch === ")") parenDepth = Math.max(0, parenDepth - 1);
      if (parenDepth === 0) {
        re.lastIndex = i;
        const m = re.exec(input);
        if (m && m.index === i) {
          parts.push(buf);
          buf = "";
          i += m[0].length - 1;
          continue;
        }
      }
    }
    buf += ch;
  }
  parts.push(buf);
  return parts.map((p) => p.trim()).filter((p) => p.length > 0);
}

function unquoteIdent(raw: string): string | null {
  const t = raw.trim();
  if (/^"[^"]+"$/.test(t)) return t.slice(1, -1);
  if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(t)) return t;
  return null;
}

function unquoteValue(raw: string): string | null {
  const t = raw.trim();
  if (/^'.*'$/.test(t)) return t.slice(1, -1).replace(/''/g, "'");
  if (/^-?\d+(\.\d+)?$/.test(t)) return t;
  if (/^(true|false)$/i.test(t)) return t.toLowerCase();
  return null;
}

const OP_MAP: Record<string, FilterOperator> = {
  "=": "eq",
  "==": "eq",
  "!=": "neq",
  "<>": "neq",
  ">": "gt",
  "<": "lt",
  ">=": "gte",
  "<=": "lte",
};

function parseCondition(clause: string): FilterCondition | null {
  const t = clause.trim();

  const nullM = t.match(/^(.+?)\s+IS\s+(NOT\s+)?NULL$/i);
  if (nullM) {
    const col = unquoteIdent(nullM[1]);
    if (!col) return null;
    return { column: col, operator: nullM[2] ? "is_not_null" : "is_null" };
  }

  const likeM = t.match(/^(.+?)\s+(NOT\s+)?LIKE\s+('.*')$/i);
  if (likeM) {
    if (likeM[2]) return null; // NOT LIKE has no single-operator equivalent here
    const col = unquoteIdent(likeM[1]);
    const pat = unquoteValue(likeM[3]);
    if (!col || pat === null) return null;
    const starts = pat.endsWith("%") && !pat.startsWith("%");
    const ends = pat.startsWith("%") && !pat.endsWith("%");
    const bare = pat.replace(/^%|%$/g, "");
    if (starts) return { column: col, operator: "starts_with", value: bare };
    if (ends) return { column: col, operator: "ends_with", value: bare };
    return { column: col, operator: "contains", value: bare };
  }

  const opM = t.match(/^(.+?)\s*(!=|<>|>=|<=|==|=|>|<)\s*(.+)$/);
  if (opM) {
    const col = unquoteIdent(opM[1]);
    const op = OP_MAP[opM[2]];
    const val = unquoteValue(opM[3]);
    if (!col || !op || val === null) return null;
    return { column: col, operator: op, value: val };
  }

  return null;
}

/** WHERE clause → a filter-rows step spec, an error, or null (nothing to filter). */
function buildFilterStep(whereClause: string): ParsedStepSpec | { error: string } | null {
  if (!whereClause) return null;
  const orParts = splitTopLevel(whereClause, /\s+OR\s+/);
  const andParts = splitTopLevel(whereClause, /\s+AND\s+/);
  if (orParts.length > 1 && andParts.length > 1) {
    return { error: "A mixed AND/OR filter can't be represented as one step, split it or run as a preview." };
  }
  const useOr = orParts.length > 1 && andParts.length === 1;
  const rawConds = useOr ? orParts : andParts;
  const conditions: FilterCondition[] = [];
  for (const raw of rawConds) {
    const cond = parseCondition(raw);
    if (!cond) return { error: `Couldn't parse this filter condition into a step: "${raw.slice(0, 60)}"` };
    conditions.push(cond);
  }
  if (conditions.length === 0) return null;
  return {
    transformId: "filter-rows",
    params: { conditions, logic: useOr ? "OR" : "AND" },
    label: conditions.length === 1 ? `Filter: ${conditions[0].column}` : `Filter (${conditions.length})`,
  };
}

/** ORDER BY clause → a sort-rows step spec, an error, or null. */
function buildSortStep(orderClause: string): ParsedStepSpec | { error: string } | null {
  if (!orderClause) return null;
  const keys: SortKey[] = [];
  for (const raw of splitTopLevel(orderClause, /,/)) {
    const m = raw.trim().match(/^(.+?)(?:\s+(ASC|DESC))?$/i);
    if (!m) return { error: `Couldn't parse this ORDER BY term: "${raw.slice(0, 60)}"` };
    const col = unquoteIdent(m[1]);
    if (!col) return { error: `Couldn't parse this ORDER BY column: "${m[1].slice(0, 60)}"` };
    keys.push({ column: col, direction: /desc/i.test(m[2] ?? "") ? "desc" : "asc" });
  }
  if (keys.length === 0) return null;
  return {
    transformId: "sort-rows",
    params: { columns: keys },
    label: keys.length === 1 ? `Sort: ${keys[0].column}` : `Sort (${keys.length})`,
  };
}

const SQL_JOIN_TYPE_MAP: Record<string, "inner" | "left" | "right" | "outer"> = {
  INNER: "inner",
  LEFT: "left",
  RIGHT: "right",
  FULL: "outer",
};

interface ParsedJoinClause {
  secondaryTableName: string;
  joinType: "inner" | "left" | "right" | "outer";
  primaryColumn: string;
  secondaryColumn: string;
}

/** `primary [INNER|LEFT|RIGHT|FULL[ OUTER]] JOIN secondary ON a.col = b.col` — the whole FROM
 *  clause's text (the primary table name itself is discarded, matching this file's existing
 *  convention: the "current dataset" is implicit, supplied by the caller's own session, never
 *  derived from the query text). Only ever called when the caller has already confirmed the text
 *  contains a `JOIN` keyword, so a non-match here means a real, disclosed rejection — multiple
 *  joins, `JOIN ... USING`, a non-equality `ON` — not "no join at all". */
function parseJoinClause(fromClause: string): ParsedJoinClause | { error: string } {
  const m = fromClause.match(/^(\S+)\s+(?:(?:INNER|LEFT|RIGHT|FULL)\s+(?:OUTER\s+)?)?JOIN\s+(\S+)\s+ON\s+(.+)$/i);
  if (!m) {
    return { error: `This JOIN isn't in a recognized "FROM a [INNER|LEFT|RIGHT|FULL] JOIN b ON a.col = b.col" shape (multiple joins, JOIN...USING, and a non-equality ON all have no visual-step equivalent): "${fromClause.slice(0, 80)}"` };
  }
  const primaryTableName = unquoteIdent(m[1]) ?? m[1];
  const secondaryTableName = unquoteIdent(m[2]) ?? m[2];
  const joinTypeKeyword = fromClause.match(/\b(INNER|LEFT|RIGHT|FULL)\s+(?:OUTER\s+)?JOIN\b/i)?.[1]?.toUpperCase() ?? "";
  const joinType = SQL_JOIN_TYPE_MAP[joinTypeKeyword] ?? "inner";

  const onClause = m[3].trim();
  const eqParts = splitTopLevel(onClause, /\s*=\s*/);
  if (eqParts.length !== 2) {
    return { error: `A JOIN's ON clause must be a single "a.col = b.col" equality, couldn't parse "${onClause.slice(0, 60)}"` };
  }

  const parseSide = (side: string): { table: string | null; column: string } | null => {
    const dotM = side.trim().match(/^(?:([A-Za-z_][A-Za-z0-9_]*)\.)?("[^"]+"|[A-Za-z_][A-Za-z0-9_]*)$/);
    if (!dotM) return null;
    const col = unquoteIdent(dotM[2]);
    if (!col) return null;
    return { table: dotM[1] ?? null, column: col };
  };
  const left = parseSide(eqParts[0]);
  const right = parseSide(eqParts[1]);
  if (!left || !right) return { error: `Couldn't parse the JOIN's ON clause: "${onClause.slice(0, 60)}"` };

  // Orient by an explicit table qualifier when one's present; otherwise assume the left side of
  // `=` names the primary table's column and the right side names the secondary's — how a JOIN's
  // ON clause is almost always written (`primary.key = secondary.key`).
  let primaryColumn = left.column;
  let secondaryColumn = right.column;
  const leftIsSecondary = left.table && left.table.toLowerCase() === secondaryTableName.toLowerCase();
  const rightIsPrimary = right.table && right.table.toLowerCase() === primaryTableName.toLowerCase();
  if (leftIsSecondary || rightIsPrimary) {
    primaryColumn = right.column;
    secondaryColumn = left.column;
  }

  return { secondaryTableName, joinType, primaryColumn, secondaryColumn };
}

/** A parsed join → a `join` step spec, resolving the secondary table's name through the caller's
 *  own dataset store — or an error naming exactly why (no resolver supplied, or no such dataset). */
function buildJoinStep(join: ParsedJoinClause, resolveDatasetId?: JoinDatasetResolver): ParsedStepSpec | { error: string } {
  if (!resolveDatasetId) {
    return { error: `This query joins "${join.secondaryTableName}", but this context has no dataset lookup available, run it as a preview instead.` };
  }
  const secondaryDatasetId = resolveDatasetId(join.secondaryTableName);
  if (!secondaryDatasetId) {
    return { error: `Couldn't find a dataset named "${join.secondaryTableName}" to join against.` };
  }
  return {
    transformId: "join",
    params: {
      secondaryDatasetId,
      keyPairs: [{ left: join.primaryColumn, right: join.secondaryColumn }],
      joinType: join.joinType,
      fuzzyMatch: false,
      fuzzyMethod: "levenshtein",
      fuzzyThreshold: 2,
      columnConflictResolution: "suffix_both",
      manualRenames: {},
    },
    label: `Join: ${join.secondaryTableName}`,
  };
}

export function parseSqlToSteps(sql: string, resolveDatasetId?: JoinDatasetResolver): ParseSqlResult {
  const cleaned = sql.trim().replace(/;\s*$/, "").replace(/\s+/g, " ").trim();
  if (!cleaned) return { error: "Nothing to convert." };
  if (!/^SELECT\b/i.test(cleaned)) return { error: "Only a plain SELECT can be converted to steps." };
  if (BLOCKED.test(cleaned)) {
    return { error: "This query uses SQL (HAVING, UNION, subqueries, window functions, …) that has no visual-step equivalent, run it as a preview instead." };
  }

  const distinct = /^SELECT\s+DISTINCT\b/i.test(cleaned);
  const selectStart = distinct ? cleaned.search(/\bDISTINCT\b/i) + "DISTINCT".length : "SELECT".length;

  // Locate the top-level clause keywords (no parens survive the BLOCKED check for subqueries, and
  // function calls are rejected/handled below, so a bare keyword search is safe enough).
  const fromIdx = cleaned.search(/\bFROM\b/i);
  const whereIdx = cleaned.search(/\bWHERE\b/i);
  const groupIdx = cleaned.search(/\bGROUP\s+BY\b/i);
  const orderIdx = cleaned.search(/\bORDER\s+BY\b/i);

  const end = (...idxs: number[]) => {
    const valid = idxs.filter((i) => i >= 0);
    return valid.length ? Math.min(...valid) : cleaned.length;
  };

  const selectList = cleaned.slice(selectStart, end(fromIdx, whereIdx, groupIdx, orderIdx)).trim();
  const fromClauseText = fromIdx >= 0 ? cleaned.slice(fromIdx + "FROM".length, end(whereIdx, groupIdx, orderIdx)).trim() : "";
  const whereClause = whereIdx >= 0 ? cleaned.slice(whereIdx + 5, end(groupIdx, orderIdx)).trim() : "";
  const groupClause = groupIdx >= 0 ? cleaned.slice(groupIdx, end(orderIdx)).replace(/^GROUP\s+BY\s+/i, "").trim() : "";
  const orderClause = orderIdx >= 0 ? cleaned.slice(orderIdx).replace(/^ORDER\s+BY\s+/i, "").trim() : "";

  let joinStep: ParsedStepSpec | null = null;
  if (/\bJOIN\b/i.test(fromClauseText)) {
    const parsedJoin = parseJoinClause(fromClauseText);
    if ("error" in parsedJoin) return parsedJoin;
    const built = buildJoinStep(parsedJoin, resolveDatasetId);
    if ("error" in built) return built;
    joinStep = built;
  }

  const filterStep = buildFilterStep(whereClause);
  if (filterStep && "error" in filterStep) return filterStep;
  const sortStep = buildSortStep(orderClause);
  if (sortStep && "error" in sortStep) return sortStep;

  // ── GROUP BY branch: filter → aggregate-group-by → sort. Its own SELECT list *is* the grouped
  //    output (group cols + AGG(...) exprs), so no column-select / rename / DISTINCT here. ──
  if (groupClause) {
    if (distinct) return { error: "SELECT DISTINCT combined with GROUP BY has no single-step equivalent, run it as a preview." };
    const groupByColumns: string[] = [];
    for (const raw of splitTopLevel(groupClause, /,/)) {
      const col = unquoteIdent(raw);
      if (!col) return { error: `Couldn't parse this GROUP BY column: "${raw.slice(0, 60)}"` };
      groupByColumns.push(col);
    }
    const aggregations: Aggregation[] = [];
    const deriveSteps: ParsedStepSpec[] = [];
    let itemIndex = 0;
    for (const raw of splitTopLevel(selectList, /,/)) {
      const agg = parseAggregate(raw, itemIndex);
      itemIndex++;
      if (agg && "error" in agg) return agg;
      if (agg) {
        aggregations.push(agg.aggregation);
        if (agg.deriveStep) deriveSteps.push(agg.deriveStep);
        continue;
      }
      // Not an aggregate → must be one of the group-by columns (bare or aliased-to-itself).
      const plain = unquoteIdent(raw.replace(/\s+AS\s+.+$/i, "").trim());
      if (!plain || !groupByColumns.includes(plain)) {
        return { error: `"${raw.slice(0, 60)}" is neither an aggregate nor a GROUP BY column. SQL wouldn't allow it either.` };
      }
    }
    if (aggregations.length === 0) {
      return { error: "A GROUP BY with no aggregate (SUM/AVG/COUNT/…) is just a de-duplication, use SELECT DISTINCT instead." };
    }
    const steps: ParsedStepSpec[] = [];
    if (joinStep) steps.push(joinStep);
    if (filterStep) steps.push(filterStep);
    steps.push(...deriveSteps);
    steps.push({
      transformId: "aggregate-group-by",
      params: { groupByColumns, aggregations },
      label: `Group by ${groupByColumns.join(", ")}`,
    });
    if (sortStep) steps.push(sortStep);
    return { steps };
  }

  const steps: ParsedStepSpec[] = [];
  if (joinStep) steps.push(joinStep);
  if (filterStep) steps.push(filterStep);
  if (sortStep) steps.push(sortStep);

  // ── SELECT list → cast-type (for CAST(...) items) + column-select (skipped for `*`) +
  //    rename-column for any `AS` aliases ──
  const renames: { oldName: string; newName: string }[] = [];
  const castColumns: Record<string, { targetType: CastTargetType; onFailure: CastOnFailure }> = {};
  if (selectList && selectList !== "*") {
    const cols: string[] = [];
    for (const raw of splitTopLevel(selectList, /,/)) {
      const cast = parseCastItem(raw);
      if (cast && "error" in cast) return cast;
      if (cast) {
        castColumns[cast.column] = { targetType: cast.targetType, onFailure: "null" };
        cols.push(cast.column);
        if (cast.alias && cast.alias !== cast.column) renames.push({ oldName: cast.column, newName: cast.alias });
        continue;
      }
      if (raw.includes("(")) {
        return { error: "A function-call expression in SELECT has no visual-step equivalent, run as a preview instead." };
      }
      const aliasM = raw.match(/^(.+?)\s+AS\s+(.+)$/i);
      if (aliasM) {
        const oldName = unquoteIdent(aliasM[1]);
        const newName = unquoteIdent(aliasM[2]);
        if (!oldName || !newName) return { error: `Couldn't parse this SELECT alias: "${raw.slice(0, 60)}"` };
        cols.push(oldName);
        renames.push({ oldName, newName });
      } else {
        const col = unquoteIdent(raw);
        if (!col) return { error: `Couldn't parse this SELECT column: "${raw.slice(0, 60)}"` };
        cols.push(col);
      }
    }
    if (Object.keys(castColumns).length > 0) {
      const names = Object.keys(castColumns);
      steps.push({
        transformId: "cast-type",
        params: { columns: castColumns },
        label: names.length === 1 ? `Cast: ${names[0]}` : `Cast (${names.length})`,
      });
    }
    if (cols.length > 0) {
      steps.push({
        transformId: "column-select",
        params: { action: "keep", columns: cols },
        label: `Keep ${cols.length} column${cols.length === 1 ? "" : "s"}`,
      });
    }
  }

  // ── DISTINCT → deduplicate-rows (empty column list = "all columns", which after the column-
  //    select above is exactly the projected set — the JS transform handles this even though the
  //    SQL folder can't) ──
  if (distinct) {
    steps.push({
      transformId: "deduplicate-rows",
      params: { columns: [], keepFirst: true },
      label: "Deduplicate rows",
    });
  }

  // ── `col AS alias` → rename-column (one step for all aliases) ──
  if (renames.length > 0) {
    steps.push({
      transformId: "rename-column",
      params: { renames },
      label: renames.length === 1 ? `Rename: ${renames[0].oldName}` : `Rename (${renames.length})`,
    });
  }

  if (steps.length === 0) {
    return { error: "This query has nothing to convert. No join, filter, sort, column selection, DISTINCT, or rename." };
  }
  return { steps };
}
