// Milestone 4, schema editor slice 3 — the type-change conflict panel (design artboard 9a:
// "Type change · age → int8 · 1,199,988 convert cleanly · 12 out of range — on conflict: set
// null / error / keep as int64"). A live preview of what casting a column to a new target type
// would do, BEFORE anything is actually applied — applying is still "Fix in Transform" seeding a
// real cast-type step (lib/dataHub/profile/quickFix.ts's own pattern), not a silent schema edit,
// since only Transform can actually change the data; the schema editor's "type" column always
// reflects the real, current type.
//
// SQL path reuses the EXACT expressions compileSql.ts's own foldCastType already emits (verified
// against the real castType.ts transform back in chunk 9's foldingParity work) — not re-derived a
// second, possibly-drifting way. JS path goes one step further and calls the real castType
// transform directly on a synthetic single-column DataFrame, rather than reimplementing its
// float64/int64/boolean/string logic a second time — zero drift risk, by construction.
//
// datetime is NOT previewable, matching foldCastType's own identical refusal: castType.ts's real
// datetime conversion is `new Date(String(v)).toISOString()`, and replicating that exactly in SQL
// was never verified — showing a count that might not match what actually happens would be worse
// than being honest that this target type has no preview.

import { quoteIdent } from "../engine/sql";
import { booleanCastSql } from "../transform/castSql";
import type { DataHubCell } from "../types";
import type { EngineHandle } from "../engine/types";
import type { ProfileSource } from "../profile";
import { castType } from "@/lib/ml/preprocessing/transforms/structural/castType";
import type { CastTargetType, CastOnFailure } from "@/lib/ml/preprocessing/transforms/structural/castType";
import type { DataFrame } from "@/lib/ml/preprocessing/types";

export type { CastTargetType, CastOnFailure };

export const CAST_TARGET_TYPES: readonly CastTargetType[] = ["float64", "int64", "string", "boolean", "datetime"] as const;

export interface TypeConversionPreview {
  column: string;
  targetType: CastTargetType;
  totalNonNull: number;
  cleanCount: number;
  failCount: number;
  /** true when this target type can't be safely previewed (datetime — see header comment). */
  unavailable: boolean;
}

function toNumberOrZero(value: unknown): number {
  if (value === null || value === undefined) return 0;
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

/** The value-conversion SQL expression for a target type, and whether that expression can ever
 *  fail (return NULL for a non-null input) — float64/int64 share the identical failure condition
 *  (a value that doesn't numeric-parse), matching castType.ts's own shared code path for both. */
function conversionExpr(identSql: string, targetType: CastTargetType): { valueExpr: string; alwaysSucceeds: boolean } | null {
  const asText = `CAST(${identSql} AS VARCHAR)`;
  switch (targetType) {
    case "float64":
    case "int64":
      return { valueExpr: `TRY_CAST(REPLACE(${asText}, ',', '') AS DOUBLE)`, alwaysSucceeds: false };
    case "boolean":
      // Yes/No, Y/N, T/F, 1/0, on/off and true/false convert; a value that is none of those can't (see transform/castSql.ts).
      return { valueExpr: booleanCastSql(identSql), alwaysSucceeds: false };
    case "string":
      return { valueExpr: asText, alwaysSucceeds: true };
    default:
      return null; // datetime, and the types written as people write them: converted in JavaScript, not previewed in SQL
  }
}

export async function previewTypeConversionSql(
  engine: EngineHandle,
  tableSql: string,
  column: string,
  targetType: CastTargetType,
): Promise<TypeConversionPreview> {
  const ident = quoteIdent(column);
  const expr = conversionExpr(ident, targetType);
  if (!expr) return { column, targetType, totalNonNull: 0, cleanCount: 0, failCount: 0, unavailable: true };

  if (expr.alwaysSucceeds) {
    const result = await engine.query(`SELECT COUNT(${ident}) FROM ${tableSql}`);
    const total = toNumberOrZero(result.rows[0]?.[0]);
    return { column, targetType, totalNonNull: total, cleanCount: total, failCount: 0, unavailable: false };
  }

  const result = await engine.query(
    `SELECT COUNT(${ident}), SUM(CASE WHEN ${ident} IS NOT NULL AND ${expr.valueExpr} IS NULL THEN 1 ELSE 0 END) FROM ${tableSql}`,
  );
  const total = toNumberOrZero(result.rows[0]?.[0]);
  const fail = toNumberOrZero(result.rows[0]?.[1]);
  return { column, targetType, totalNonNull: total, cleanCount: Math.max(0, total - fail), failCount: fail, unavailable: false };
}

/** Calls the real castType transform on a synthetic single-column DataFrame — the exact code
 *  that would run on Apply, not a second reimplementation of its rules. A value that was already
 *  null stays null either way; only a NEWLY-null result (present source value -> null result)
 *  counts as a conversion failure. */
export function previewTypeConversionJs(headers: string[], rows: DataHubCell[][], column: string, targetType: CastTargetType): TypeConversionPreview {
  if (targetType === "datetime") return { column, targetType, totalNonNull: 0, cleanCount: 0, failCount: 0, unavailable: true };
  const colIdx = headers.indexOf(column);
  if (colIdx === -1) return { column, targetType, totalNonNull: 0, cleanCount: 0, failCount: 0, unavailable: false };

  const values = rows.map((r) => r[colIdx]);
  const nonNullCount = values.filter((v) => v !== null && v !== undefined).length;
  const df: DataFrame = { rowCount: values.length, columns: [{ name: column, type: "string", values: values as DataFrame["columns"][number]["values"] }] };
  const { result } = castType.fitTransform(df, { columns: { [column]: { targetType, onFailure: "null" } } });
  const newNullCount = result.df.columns[0].values.filter((v) => v === null).length;
  const originalNullCount = values.length - nonNullCount;
  const failCount = Math.max(0, newNullCount - originalNullCount);
  return { column, targetType, totalNonNull: nonNullCount, cleanCount: nonNullCount - failCount, failCount, unavailable: false };
}

export async function previewTypeConversion(source: ProfileSource, column: string, targetType: CastTargetType): Promise<TypeConversionPreview> {
  if (source.kind === "duckdb") return previewTypeConversionSql(source.engine, source.tableSql, column, targetType);
  return previewTypeConversionJs(source.headers, source.rows as DataHubCell[][], column, targetType);
}
