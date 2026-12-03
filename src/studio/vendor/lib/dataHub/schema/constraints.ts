// Milestone 4, schema editor slice 2 — constraints (design artboard 9a: "age in 0–120 ✓ 0
// violations · unique(patient_id) ⚠ 4 dupes"). Same JS/SQL dual-path shape as qualityIssues.ts /
// correlations.ts: one query per constraint kind across every constraint of that kind, not one
// query per constraint. Persisted per-dataset alongside mlSchema (lib/dataHub/store/datasetStore
// .ts's setConstraints) — a constraint describes an expectation about the data, which is worth
// re-checking against every new version, not a one-time fact about a specific version.
//
// Three kinds, matching the artboard's own two examples plus the third the mockup's "Constraints"
// section implies (a range check needs a not-null sibling to be meaningful — "0 violations" on an
// all-null column would be a lie of omission otherwise, so not-null is its own real check here
// rather than folded silently into range).

import { quoteIdent } from "../engine/sql";
import type { DataHubCell } from "../types";
import type { EngineHandle } from "../engine/types";
import type { ProfileSource } from "../profile";

/** What a broken rule means: an error stops the run, a warning lets it finish with a note, info only raises a flag. An unset severity is an error. */
export type Severity = "error" | "warn" | "info";

export interface RangeConstraint {
  id: string;
  severity?: Severity;
  kind: "range";
  column: string;
  min?: number;
  max?: number;
}
export interface UniqueConstraint {
  id: string;
  severity?: Severity;
  kind: "unique";
  column: string;
}
export interface NotNullConstraint {
  id: string;
  severity?: Severity;
  kind: "not-null";
  column: string;
}
/** Every value is one of a list (a dropdown's choices). A value that is not in it breaks the rule; an empty cell does not. */
export interface ListConstraint {
  id: string;
  severity?: Severity;
  kind: "in-list";
  column: string;
  values: string[];
  /** Compare without regard to capitals. */
  ignoreCase?: boolean;
}
/** The text has between min and max characters (Excel's text length validation). */
export interface LengthConstraint {
  id: string;
  severity?: Severity;
  kind: "length";
  column: string;
  min?: number;
  max?: number;
}
export type Constraint = RangeConstraint | UniqueConstraint | NotNullConstraint | ListConstraint | LengthConstraint;

export function newConstraintId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return `cons-${crypto.randomUUID()}`;
  return `cons-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export interface DatasetConstraints {
  list: Constraint[];
  updatedAt: number;
}

export interface ConstraintViolation {
  constraint: Constraint;
  /** Number of rows (or, for "unique", number of duplicate rows beyond the first of each value)
   *  that violate the constraint. */
  count: number;
}

export function describeConstraint(c: Constraint): string {
  switch (c.kind) {
    case "range":
      if (c.min != null && c.max != null) return `${c.column} in ${c.min}-${c.max}`;
      if (c.min != null) return `${c.column} ≥ ${c.min}`;
      if (c.max != null) return `${c.column} ≤ ${c.max}`;
      return `${c.column} (unbounded range, add a min or max)`;
    case "unique":
      return `unique(${c.column})`;
    case "not-null":
      return `not null(${c.column})`;
    case "in-list":
      return `${c.column} in (${c.values.slice(0, 4).join(", ")}${c.values.length > 4 ? ", …" : ""})`;
    case "length":
      if (c.min != null && c.max != null) return `length(${c.column}) in ${c.min}-${c.max}`;
      return c.min != null ? `length(${c.column}) ≥ ${c.min}` : c.max != null ? `length(${c.column}) ≤ ${c.max}` : `length(${c.column}) (add a min or max)`;
  }
}

const sqlText = (s: string): string => `'${s.replace(/'/g, "''")}'`;

function toNumberOrZero(value: unknown): number {
  if (value === null || value === undefined) return 0;
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

export async function checkConstraintsSql(engine: EngineHandle, tableSql: string, constraints: Constraint[]): Promise<ConstraintViolation[]> {
  const rangeAndNotNull = constraints.filter((c): c is RangeConstraint | NotNullConstraint => c.kind === "range" || c.kind === "not-null");
  const uniques = constraints.filter((c): c is UniqueConstraint => c.kind === "unique");
  const violations: ConstraintViolation[] = [];

  const valueRules = constraints.filter((c): c is ListConstraint | LengthConstraint => c.kind === "in-list" || c.kind === "length");
  if (valueRules.length > 0) {
    const exprs = valueRules.map((c, i) => {
      const text = `CAST(${quoteIdent(c.column)} AS VARCHAR)`;
      if (c.kind === "in-list") {
        const list = c.values.length ? c.values.map((v) => sqlText(c.ignoreCase ? v.toLowerCase() : v)).join(", ") : "NULL";
        return `SUM(CASE WHEN ${quoteIdent(c.column)} IS NOT NULL AND ${c.ignoreCase ? `lower(${text})` : text} NOT IN (${list}) THEN 1 ELSE 0 END) AS "v${i}"`;
      }
      const bounds: string[] = [];
      if (c.min != null) bounds.push(`length(${text}) < ${c.min}`);
      if (c.max != null) bounds.push(`length(${text}) > ${c.max}`);
      return `SUM(CASE WHEN ${quoteIdent(c.column)} IS NOT NULL AND (${bounds.length ? bounds.join(" OR ") : "FALSE"}) THEN 1 ELSE 0 END) AS "v${i}"`;
    });
    const result = await engine.query(`SELECT ${exprs.join(", ")} FROM ${tableSql}`);
    const row = result.rows[0] ?? [];
    valueRules.forEach((c, i) => violations.push({ constraint: c, count: toNumberOrZero(row[i]) }));
  }

  if (rangeAndNotNull.length > 0) {
    const exprs = rangeAndNotNull.map((c, i) => {
      const ident = quoteIdent(c.column);
      if (c.kind === "not-null") return `SUM(CASE WHEN ${ident} IS NULL THEN 1 ELSE 0 END) AS "v${i}"`;
      const bounds: string[] = [];
      if (c.min != null) bounds.push(`CAST(${ident} AS DOUBLE) < ${c.min}`);
      if (c.max != null) bounds.push(`CAST(${ident} AS DOUBLE) > ${c.max}`);
      const cond = bounds.length > 0 ? bounds.join(" OR ") : "FALSE";
      return `SUM(CASE WHEN ${ident} IS NOT NULL AND (${cond}) THEN 1 ELSE 0 END) AS "v${i}"`;
    });
    const result = await engine.query(`SELECT ${exprs.join(", ")} FROM ${tableSql}`);
    const row = result.rows[0] ?? [];
    rangeAndNotNull.forEach((c, i) => violations.push({ constraint: c, count: toNumberOrZero(row[i]) }));
  }

  for (const c of uniques) {
    const ident = quoteIdent(c.column);
    const result = await engine.query(
      `SELECT (SELECT COUNT(*) FROM ${tableSql} WHERE ${ident} IS NOT NULL) - (SELECT COUNT(DISTINCT ${ident}) FROM ${tableSql}) AS dup`,
    );
    violations.push({ constraint: c, count: toNumberOrZero(result.rows[0]?.[0]) });
  }

  return violations;
}

export function checkConstraintsJs(headers: string[], rows: DataHubCell[][], constraints: Constraint[]): ConstraintViolation[] {
  return constraints.map((c) => {
    const colIdx = headers.indexOf(c.column);
    if (colIdx === -1) return { constraint: c, count: 0 };

    if (c.kind === "not-null") {
      let count = 0;
      for (const row of rows) if (row[colIdx] === null || row[colIdx] === undefined) count++;
      return { constraint: c, count };
    }
    if (c.kind === "in-list") {
      const allowed = new Set(c.values.map((v) => (c.ignoreCase ? v.toLowerCase() : v)));
      let count = 0;
      for (const row of rows) {
        const v = row[colIdx];
        if (v === null || v === undefined) continue;
        const text = String(v);
        if (!allowed.has(c.ignoreCase ? text.toLowerCase() : text)) count++;
      }
      return { constraint: c, count };
    }
    if (c.kind === "length") {
      let count = 0;
      for (const row of rows) {
        const v = row[colIdx];
        if (v === null || v === undefined) continue;
        const length = String(v).length;
        if ((c.min != null && length < c.min) || (c.max != null && length > c.max)) count++;
      }
      return { constraint: c, count };
    }
    if (c.kind === "range") {
      let count = 0;
      for (const row of rows) {
        const v = row[colIdx];
        if (v === null || v === undefined) continue;
        const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
        if (!Number.isFinite(n)) continue;
        if ((c.min != null && n < c.min) || (c.max != null && n > c.max)) count++;
      }
      return { constraint: c, count };
    }
    // unique
    const seen = new Map<string, number>();
    for (const row of rows) {
      const v = row[colIdx];
      if (v === null || v === undefined) continue;
      const key = String(v);
      seen.set(key, (seen.get(key) ?? 0) + 1);
    }
    let dup = 0;
    for (const n of seen.values()) if (n > 1) dup += n - 1;
    return { constraint: c, count: dup };
  });
}

export async function checkConstraints(source: ProfileSource, constraints: Constraint[]): Promise<ConstraintViolation[]> {
  if (constraints.length === 0) return [];
  if (source.kind === "duckdb") return checkConstraintsSql(source.engine, source.tableSql, constraints);
  return checkConstraintsJs(source.headers, source.rows as DataHubCell[][], constraints);
}
