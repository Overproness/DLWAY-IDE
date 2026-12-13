// SQL generation AND live engine-aware folding for join/union — the two multiInput transforms
// compileSql.ts's own FOLDERS registry deliberately excludes, since folding them needs a live
// engine (to resolve the secondary dataset and probe both sides' real column names for correct
// conflict-suffix resolution), which that file has no access to by design ("heavy-import-free").
//
// Two layers, matching compileSql.ts's own split between a folder function and compileSteps's
// orchestration loop:
//  - compileJoinSql/compileUnionSql: pure, sync, unit-testable SQL-string generators — given
//    explicit column-name lists (not looked up here), they replicate join.ts's resolveColumnName
//    and union.ts's schema-mismatch check exactly.
//  - compileStepsWithMultiInput: the async orchestration that probes those column lists via a live
//    EngineHandle and a real secondary dataset (loadDatasetSource), then folds every OTHER step in
//    the pipeline too via compileSql.ts's own foldStep — a strict superset of compileSteps() for
//    any pipeline, foldable steps around a join/union included, not just the join/union itself.

import { quoteIdent } from "../engine/sql";
import { foldStep, type FoldResult } from "./compileSql";
import { foldTypedStep } from "./compileTypedSql";
import { loadDatasetSource } from "./loadDatasetSource";
import { MULTI_REPORT_STEPS, foldMultiReport } from "./foldReport";
import { columnFromDuckType } from "../../formula/sql";
import { getTransform } from "../../ml/preprocessing/registry";
import { joinManualRenames, unionColumnMappings } from "../../ml/preprocessing/recordParam";
import type { PipelineStep } from "../../ml/preprocessing/types";
import type { EngineHandle } from "../engine/types";
import type { CompileStepsResult } from "./compileSql";

export type JoinType = "inner" | "left" | "right" | "outer" | "anti_left" | "anti_right";
export type ConflictStrategy = "suffix_both" | "prefer_left" | "prefer_right" | "manual";

// Mirrors join.ts's own KeyPair shape ({left, right} column names) without importing it directly
// — that file isn't a shared types module, and depending on a specific transform's internal
// export would be a more fragile coupling than just repeating this two-field shape here.
export interface JoinKeyPair {
  left: string;
  right: string;
}

export interface JoinSqlOptions {
  leftSql: string;
  rightSql: string;
  keyPairs: JoinKeyPair[];
  /** Whether each key pair's columns hold text (same order as keyPairs). Text keys also never match on an empty text, as an empty cell never matches in the in-memory join;
   *  a number or true/false column has no empty text to exclude. Missing means text, the safe side. */
  keyIsText?: boolean[];
  joinType: JoinType;
  /** Every left/right output column name, in source order — needed to detect collisions and
   *  produce the same combined output schema join.ts's own transformMulti always emits (right
   *  columns null-valued for an unmatched anti_left row, and vice versa for anti_right — not just
   *  "whichever side matched", which is what this file's SQL generated before this fix). */
  leftColumns: string[];
  rightColumns: string[];
  columnConflictResolution: ConflictStrategy;
  /** Only consulted when columnConflictResolution === "manual" — keyed "{originalName}_{side}",
   *  the exact key join.ts's own resolveColumnName generates. */
  manualRenames: Record<string, string>;
}

// Mirrors join.ts's resolveColumnName exactly: null means "drop this column from the output"
// (prefer_left drops the colliding right column, prefer_right drops the colliding left one).
function resolveColumnName(
  name: string,
  side: "left" | "right",
  leftNames: Set<string>,
  rightNames: Set<string>,
  strategy: ConflictStrategy,
  manualRenames: Record<string, string>,
): string | null {
  const collides = leftNames.has(name) && rightNames.has(name);
  if (!collides) return name;
  if (strategy === "prefer_left") return side === "left" ? name : null;
  if (strategy === "prefer_right") return side === "right" ? name : null;
  const suffixed = `${name}_${side}`;
  if (strategy === "manual") return manualRenames[suffixed] || suffixed;
  return suffixed; // suffix_both
}

interface ResolvedProjection {
  /** `_l."col" AS "out"` / `_r."col" AS "out"`, or `NULL AS "out"` for the anti-join's non-real side. */
  exprs: string[];
}

function projectSide(
  columns: string[],
  side: "left" | "right",
  leftNames: Set<string>,
  rightNames: Set<string>,
  strategy: ConflictStrategy,
  manualRenames: Record<string, string>,
  alias: string | null, // null means "this side has no real row here" (the anti-join's other side)
): ResolvedProjection {
  const exprs: string[] = [];
  for (const name of columns) {
    const outName = resolveColumnName(name, side, leftNames, rightNames, strategy, manualRenames);
    if (outName == null) continue;
    exprs.push(alias == null ? `NULL AS ${quoteIdent(outName)}` : `${alias}.${quoteIdent(name)} AS ${quoteIdent(outName)}`);
  }
  return { exprs };
}

/** `leftSql`/`rightSql` must already be complete SELECT statements (e.g. compileSteps() output),
 *  not bare table-function references — same convention as compileSql.ts throughout. Returns null
 *  only for an unconfigured join (no key pairs) — fuzzy matching has no SQL equivalent and must be
 *  checked by the caller before ever calling this (see compileStepsWithMultiInput below). */
export function compileJoinSql(options: JoinSqlOptions): string | null {
  if (options.keyPairs.length === 0) return null;
  // A blank key (an empty cell, or an empty text) never matches another one: NULL = NULL is not true in SQL, and the in-memory join agrees.
  const onClause = options.keyPairs
    .map((kp, i) => `_l.${quoteIdent(kp.left)} = _r.${quoteIdent(kp.right)}${options.keyIsText?.[i] === false ? "" : ` AND _l.${quoteIdent(kp.left)} <> ''`}`)
    .join(" AND ");

  const leftNames = new Set(options.leftColumns);
  const rightNames = new Set(options.rightColumns);
  const { columnConflictResolution: strategy, manualRenames } = options;

  if (options.joinType === "anti_left" || options.joinType === "anti_right") {
    const isLeft = options.joinType === "anti_left";
    const leftProj = projectSide(options.leftColumns, "left", leftNames, rightNames, strategy, manualRenames, isLeft ? "_l" : null);
    const rightProj = projectSide(options.rightColumns, "right", leftNames, rightNames, strategy, manualRenames, isLeft ? null : "_r");
    const selectList = [...leftProj.exprs, ...rightProj.exprs].join(", ");
    return isLeft
      ? `SELECT ${selectList} FROM (${options.leftSql}) AS _l WHERE NOT EXISTS (SELECT 1 FROM (${options.rightSql}) AS _r WHERE ${onClause})`
      : `SELECT ${selectList} FROM (${options.rightSql}) AS _r WHERE NOT EXISTS (SELECT 1 FROM (${options.leftSql}) AS _l WHERE ${onClause})`;
  }

  const leftProj = projectSide(options.leftColumns, "left", leftNames, rightNames, strategy, manualRenames, "_l");
  const rightProj = projectSide(options.rightColumns, "right", leftNames, rightNames, strategy, manualRenames, "_r");
  const selectList = [...leftProj.exprs, ...rightProj.exprs].join(", ");

  const joinKeyword: Record<Exclude<JoinType, "anti_left" | "anti_right">, string> = {
    inner: "INNER JOIN",
    left: "LEFT JOIN",
    right: "RIGHT JOIN",
    outer: "FULL OUTER JOIN",
  };
  const kw = joinKeyword[options.joinType as "inner" | "left" | "right" | "outer"];
  return `SELECT ${selectList} FROM (${options.leftSql}) AS _l ${kw} (${options.rightSql}) AS _r ON ${onClause}`;
}

export type ColumnAlignment = "by_name" | "by_position";
export type SchemaMismatchStrategy = "fill_null" | "error" | "coerce_type";

export interface UnionSqlOptions {
  /** First input is the primary/left branch, matching union.ts's own inputs[0] convention. */
  inputSql: string[];
  columnAlignment: ColumnAlignment;
  schemaMismatchStrategy: SchemaMismatchStrategy;
  /** Per-input column name lists, same order/length as inputSql — used only to pre-check
   *  schemaMismatchStrategy: "error" (DuckDB's own UNION ALL BY NAME already null-fills/coerces
   *  for fill_null and coerce_type natively, matching union.ts's own semantics for those two without
   *  needing to re-derive them here). */
  inputColumns: string[][];
}

/** DuckDB's native UNION ALL BY NAME already does column-name alignment with NULL-filling for
 *  missing columns per input — the same semantics union.ts's own by_name mode implements by
 *  hand, so this defers to the engine instead of re-deriving it. by_position uses plain UNION
 *  ALL, which requires every input to have the same column count (DuckDB errors otherwise, same
 *  as union.ts's own schemaMismatchStrategy:"error" would reject with a mismatch diagnostic). */
export function compileUnionSql(options: UnionSqlOptions): string | null {
  if (options.inputSql.length < 2) return null;
  if (options.schemaMismatchStrategy === "error") {
    if (options.columnAlignment === "by_position") {
      const width = options.inputColumns[0]?.length ?? 0;
      if (options.inputColumns.some((cols) => cols.length !== width)) return null;
    } else {
      // Mirrors union.ts's own "error" check exactly: allNames is the union of every input's
      // columns, and a mismatch is any input missing at least one name from that union.
      const allNames = new Set(options.inputColumns.flat());
      const mismatched = options.inputColumns.some((cols) => cols.length !== allNames.size);
      if (mismatched) return null;
    }
  }
  const joiner = options.columnAlignment === "by_position" ? " UNION ALL " : " UNION ALL BY NAME ";
  return options.inputSql.map((sql) => `(${sql})`).join(joiner);
}

interface MultiInputContext {
  projectId: string;
  engine: EngineHandle;
}

/** The columns of a SELECT and their types, as DuckDB names them. */
async function describeSql(engine: EngineHandle, sql: string): Promise<{ names: string[]; types: Map<string, string> }> {
  const described = await engine.query(`DESCRIBE ${sql}`);
  const types = new Map<string, string>(described.rows.map((row) => [String(row[0]), String(row[1])]));
  return { names: [...types.keys()], types };
}

/** What a column holds, for deciding whether two columns can be compared in SQL as the in-memory step compares them (by the text they show). Null for kinds with no safe reading. */
function kindOfType(type: string): "number" | "text" | "boolean" | null {
  const column = columnFromDuckType(type);
  if (!column) return null;
  return column.kind === "integer" || column.kind === "number" ? "number" : column.kind;
}

/** Two columns that SQL compares and appends the way the in-memory steps do: the same type, or both numbers, both text, or both true/false. Anything else (a number against text,
 *  a date against text) is decided by JavaScript's rules for converting one to the other, which SQL does not share. */
function sameKind(a: string, b: string): boolean {
  if (a === b) return true;
  const [ka, kb] = [kindOfType(a), kindOfType(b)];
  return ka !== null && ka === kb;
}

/** Two columns that each hold a moment (a date, or a timestamp of seconds, milliseconds or microseconds): the in-memory table holds either as a number of milliseconds, so a union of
 *  the two puts the same numbers in one column as SQL does when it widens the date to a timestamp. (A timestamp with a time zone is not: SQL would read the other column in the session's
 *  zone, and nanoseconds are not milliseconds to the page.) A join on two of them is SQL's own equality: it widens a date or a coarser timestamp to the finer one, so a date meets a
 *  timestamp at its midnight, and two timestamps are one key when they agree to the microsecond, which is what the page's numbers (milliseconds, with the microseconds as a fraction) do. */
const isMoment = (type: string): boolean => /^(DATE|TIMESTAMP|TIMESTAMP_S|TIMESTAMP_MS)$/i.test(type.trim());

/** The steps that fold a join or a union of two tables (what the folders below take): the inventory of native steps counts them. */
export const isMultiInputFoldable = (transformId: string): boolean => transformId === "join" || transformId === "union" || MULTI_REPORT_STEPS.has(transformId);

const sameUnionKind = (a: string, b: string): boolean => sameKind(a, b) || (isMoment(a) && isMoment(b));

/** Folds one join step against already-built left and right SELECTs, or null when it cannot be folded: no key pairs, fuzzy matching (no SQL equivalent), a key pair whose two
 *  columns are of kinds SQL would compare differently (a date against text), or a probe that throws. */
export async function foldJoin(params: Record<string, unknown>, leftSql: string, rightSql: string, engine: EngineHandle): Promise<FoldResult | null> {
  const p = params as { keyPairs?: JoinKeyPair[]; joinType?: JoinType; fuzzyMatch?: boolean; columnConflictResolution?: ConflictStrategy; manualRenames?: Record<string, string> };
  if (p.fuzzyMatch) return null;
  const keyPairs = p.keyPairs ?? [];
  if (keyPairs.length === 0) return null;
  try {
    const [left, right] = await Promise.all([describeSql(engine, leftSql), describeSql(engine, rightSql)]);
    const keyIsText: boolean[] = [];
    for (const pair of keyPairs) {
      const [lt, rt] = [left.types.get(pair.left), right.types.get(pair.right)];
      if (lt === undefined || rt === undefined) return null; // a key column that is not there
      const moments = isMoment(lt) && isMoment(rt);
      if (!moments && !sameKind(lt, rt)) return null; // a kind SQL would compare differently
      keyIsText.push(!moments && (kindOfType(lt) === "text" || kindOfType(lt) === null));
    }
    const sql = compileJoinSql({
      leftSql,
      rightSql,
      keyPairs,
      keyIsText,
      joinType: p.joinType ?? "inner",
      leftColumns: left.names,
      rightColumns: right.names,
      columnConflictResolution: p.columnConflictResolution ?? "suffix_both",
      manualRenames: joinManualRenames(p.manualRenames),
    });
    return sql ? { sql } : null;
  } catch {
    return null;
  }
}

/** Folds one union step against already-built SELECTs, or null when it cannot be folded: a per-input column mapping (needs a per-input rename pass this does not build), columns
 *  that line up by name or position but hold different kinds of value (the in-memory step converts them by JavaScript's rules), a different number of columns by position, or a
 *  mismatch the step is set to refuse. */
export async function foldUnion(params: Record<string, unknown>, leftSql: string, rightSql: string, engine: EngineHandle): Promise<FoldResult | null> {
  const p = params as { columnAlignment?: ColumnAlignment; schemaMismatchStrategy?: SchemaMismatchStrategy; columnMappings?: Record<number, Record<string, string | null>> };
  const hasMapping = Object.values(unionColumnMappings(p.columnMappings)).some((m) => Object.keys(m).length > 0);
  if (hasMapping) return null;
  try {
    const [left, right] = await Promise.all([describeSql(engine, leftSql), describeSql(engine, rightSql)]);
    const alignment = p.columnAlignment ?? "by_name";
    if (alignment === "by_position") {
      if (left.names.length !== right.names.length) return null;
      if (left.names.some((name, i) => !sameUnionKind(left.types.get(name)!, right.types.get(right.names[i])!))) return null;
    } else {
      for (const name of left.names) {
        const other = right.types.get(name);
        if (other !== undefined && !sameUnionKind(left.types.get(name)!, other)) return null;
      }
    }
    const sql = compileUnionSql({
      inputSql: [leftSql, rightSql],
      columnAlignment: alignment,
      schemaMismatchStrategy: p.schemaMismatchStrategy ?? "fill_null",
      inputColumns: [left.names, right.names],
    });
    return sql ? { sql } : null;
  } catch {
    return null;
  }
}

interface MultiInputContext {
  projectId: string;
  engine: EngineHandle;
}

/** Folds one join/union step against the already-folded `leftSql`, or null when it can't be folded: no secondary dataset picked yet, the secondary fails to resolve, or the step's
 *  settings fall outside what foldJoin / foldUnion write exactly. Never throws: every failure mode just means "don't fold this step," matching every other folder's contract. */
async function foldMultiInputStep(step: PipelineStep, leftSql: string, ctx: MultiInputContext): Promise<FoldResult | null> {
  const secondaryDatasetId = (step.params as { secondaryDatasetId?: string }).secondaryDatasetId;
  if (!secondaryDatasetId) return null;
  const report = MULTI_REPORT_STEPS.has(step.transformId);
  if (step.transformId !== "join" && step.transformId !== "union" && !report) return null;
  // What can be told from the settings alone is decided before the other table is even opened.
  const params = step.params as { fuzzyMatch?: boolean; keyPairs?: unknown[]; columnMappings?: unknown; matchMode?: string; sourceColumnName?: string };
  // A union that adds a column naming the table each row came from is worked out in memory.
  if (step.transformId === "union" && typeof params.sourceColumnName === "string" && params.sourceColumnName.trim() !== "") return null;
  // A join by a range or by the nearest value is worked out in memory.
  if (step.transformId === "join" && (params.matchMode === "range" || params.matchMode === "asof" || params.matchMode === "position" || params.matchMode === "spatial")) return null;
  if (step.transformId === "join" && (params.fuzzyMatch || (params.keyPairs ?? []).length === 0)) return null;
  try {
    const secondary = await loadDatasetSource(ctx.projectId, secondaryDatasetId, ctx.engine, 0);
    if (!secondary) return null;
    const rightSql = `SELECT * FROM ${secondary.tableSql}`;
    // a step that reads the other table whole and writes a table of its own (foldReport.ts)
    if (report) return await foldMultiReport(step, [{ sql: leftSql }, { sql: rightSql }], ctx.engine);
    return step.transformId === "join" ? await foldJoin(step.params, leftSql, rightSql, ctx.engine) : await foldUnion(step.params, leftSql, rightSql, ctx.engine);
  } catch {
    return null; // a probe/registration failure just means "don't fold this step"
  }
}

/** compileSql.ts's compileSteps(), extended to actually fold past a join/union step instead of
 *  always stopping there, and to fold the steps that need the column types of the table (a Custom column) — a strict superset for any pipeline: every single-input step folds
 *  exactly as compileSteps() already does (via its own foldStep), and a join/union step now folds
 *  too whenever its secondary dataset is picked and its params fall inside the scope documented on
 *  foldMultiInputStep above, letting folding continue into whatever comes after it. Async only
 *  because a join/union fold needs a live engine round-trip (loadDatasetSource + two schema
 *  probes) that compileSteps() itself has no access to and must stay synchronous for (its other
 *  caller, useTransformSession's live indicator, calls it directly in a render body). */
export async function compileStepsWithMultiInput(
  steps: PipelineStep[],
  baseTableSql: string,
  ctx: MultiInputContext,
): Promise<CompileStepsResult> {
  let sql = `SELECT * FROM ${baseTableSql}`;
  let foldedCount = 0;
  let blockedAtStepId: string | null = null;

  for (const step of steps) {
    if (!step.enabled) continue;
    const isMultiInput = getTransform(step.transformId)?.multiInput === true;
    let result: FoldResult | null;
    if (isMultiInput) result = await foldMultiInputStep(step, sql, ctx);
    else {
      // A step that needs the table's column types (a Custom column) asks the engine; every other step folds from its parameters alone.
      const typed = await foldTypedStep(step, sql, ctx.engine);
      result = typed !== undefined ? typed : foldStep(sql, step);
    }
    if (!result) {
      blockedAtStepId = step.id;
      break;
    }
    sql = result.sql;
    foldedCount++;
  }

  return { sql: foldedCount > 0 ? sql : null, foldedCount, blockedAtStepId };
}
