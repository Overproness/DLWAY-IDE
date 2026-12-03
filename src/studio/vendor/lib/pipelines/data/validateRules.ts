// The checks a Validate data step runs over a dataset's rows, as pure functions. Range / unique /
// not-null rules are Data Hub's own constraints (lib/dataHub/schema/constraints.ts) — the same
// definitions the Schema Editor saves on a dataset — so a rule written there is enforced here with
// the same meaning. Step-level checks are added: required columns, a minimum row count, how recent the newest date is, and how the row count compares with earlier runs.
// Every check has a severity: an error stops the run, a warning lets it finish with a note, information only raises a flag.

import { checkConstraintsJs, describeConstraint, type Constraint, type Severity } from "@/lib/dataHub/schema/constraints";
import type { DataHubCell } from "@/lib/dataHub/types";

export interface FreshnessRule {
  /** The date column. */
  column: string;
  /** The newest date may be at most this many days before `asOf`. */
  maxAgeDays: number;
  /** The day to measure from (YYYY-MM-DD); today when empty. */
  asOf?: string;
  severity?: Severity;
}

export interface VolumeRule {
  /** The row counts of earlier runs, oldest first. */
  previous: number[];
  /** How far from their average this run's count may be, as a share: 0.2 is ±20%. */
  tolerance: number;
  /** Fewer earlier runs than this and there is nothing to compare with: the check passes and says so. */
  minHistory?: number;
  severity?: Severity;
}

export interface RuleSet {
  requiredColumns: string[];
  minRows?: number;
  constraints: Constraint[];
  /** What a missing required column, and too few rows, mean. Errors unless set. */
  requiredSeverity?: Severity;
  minRowsSeverity?: Severity;
  /** The newest date in a column is recent enough. */
  freshness?: FreshnessRule;
  /** This run has about as many rows as the recent runs had. */
  volume?: VolumeRule;
}

export type CheckKind = "required-column" | "min-rows" | "freshness" | "volume" | Constraint["kind"];

export interface CheckResult {
  kind: CheckKind;
  /** A short name, e.g. "age in 0–120" or "has column \"id\"". */
  name: string;
  passed: boolean;
  /** How much a failure matters: an error stops the run, a warning lets it finish with a note, information only raises a flag. */
  severity: Severity;
  /** The column the check is about, when it is about one. */
  column?: string;
  /** Rows that broke the rule (0 when it passed); for a missing column or too few rows, 1. */
  violations: number;
  detail: string;
}

export interface ValidationOutcome {
  /** No check of severity error failed (warnings and information do not fail a run). */
  passed: boolean;
  checks: CheckResult[];
  /** The failed checks that are errors. */
  failed: CheckResult[];
  /** The failed checks that are warnings. */
  warnings: CheckResult[];
  /** The failed checks that are information only. */
  notes: CheckResult[];
  rows: number;
}

const DAY = 86_400_000;

function newestDay(headers: string[], rows: DataHubCell[][], column: string): number | null {
  const at = headers.indexOf(column);
  if (at < 0) return null;
  let newest: number | null = null;
  for (const row of rows) {
    const v = row[at];
    if (v === null || v === undefined || v === "") continue;
    const t = typeof v === "number" ? v : Date.parse(String(v).length === 10 ? `${String(v)}T00:00:00Z` : String(v));
    if (Number.isFinite(t) && (newest === null || t > newest)) newest = t;
  }
  return newest === null ? null : Math.floor(newest / DAY);
}

/** A range or uniqueness rule on a column the data doesn't have can't be checked: that is a failure
 *  in its own right, never a silent pass. */
export function evaluateRules(headers: string[], rows: DataHubCell[][], rules: RuleSet): ValidationOutcome {
  const checks: CheckResult[] = [];

  for (const column of rules.requiredColumns) {
    const present = headers.includes(column);
    checks.push({
      kind: "required-column",
      name: `has column "${column}"`,
      passed: present,
      severity: rules.requiredSeverity ?? "error",
      column,
      violations: present ? 0 : 1,
      detail: present ? `Column "${column}" is present.` : `Column "${column}" is missing (the data has: ${headers.slice(0, 8).join(", ")}${headers.length > 8 ? ", …" : ""}).`,
    });
  }

  if (rules.minRows !== undefined) {
    const enough = rows.length >= rules.minRows;
    checks.push({
      kind: "min-rows",
      name: `at least ${rules.minRows.toLocaleString()} row${rules.minRows === 1 ? "" : "s"}`,
      passed: enough,
      severity: rules.minRowsSeverity ?? "error",
      violations: enough ? 0 : 1,
      detail: enough ? `${rows.length.toLocaleString()} rows.` : `Only ${rows.length.toLocaleString()} row${rows.length === 1 ? "" : "s"}; at least ${rules.minRows.toLocaleString()} needed.`,
    });
  }

  if (rules.freshness) {
    const { column, maxAgeDays } = rules.freshness;
    const asOf = rules.freshness.asOf?.trim() ? Math.floor(Date.parse(`${rules.freshness.asOf.trim().slice(0, 10)}T00:00:00Z`) / DAY) : Math.floor(Date.now() / DAY);
    const newest = newestDay(headers, rows, column);
    const name = `newest ${column} within ${maxAgeDays} day${maxAgeDays === 1 ? "" : "s"}`;
    if (!headers.includes(column)) checks.push({ kind: "freshness", name, passed: false, severity: rules.freshness.severity ?? "error", column, violations: 1, detail: `Column "${column}" isn't in the data, so its freshness can't be checked.` });
    else if (newest === null) checks.push({ kind: "freshness", name, passed: false, severity: rules.freshness.severity ?? "error", column, violations: 1, detail: `"${column}" holds no dates.` });
    else {
      const age = asOf - newest;
      const fresh = age <= maxAgeDays;
      checks.push({ kind: "freshness", name, passed: fresh, severity: rules.freshness.severity ?? "error", column, violations: fresh ? 0 : 1, detail: `The newest ${column} is ${new Date(newest * DAY).toISOString().slice(0, 10)}, ${age} day${age === 1 ? "" : "s"} before ${new Date(asOf * DAY).toISOString().slice(0, 10)}${fresh ? "." : `; at most ${maxAgeDays} allowed.`}` });
    }
  }

  if (rules.volume) {
    const { previous, tolerance } = rules.volume;
    const need = rules.volume.minHistory ?? 3;
    const severity = rules.volume.severity ?? "error";
    const name = `row count within ±${Math.round(tolerance * 100)}% of the recent runs`;
    if (previous.length < need) checks.push({ kind: "volume", name, passed: true, severity, violations: 0, detail: `Only ${previous.length} earlier run${previous.length === 1 ? "" : "s"} to compare with; ${need} needed.` });
    else {
      const average = previous.reduce((a, b) => a + b, 0) / previous.length;
      const off = average === 0 ? (rows.length === 0 ? 0 : Infinity) : Math.abs(rows.length - average) / average;
      const within = off <= tolerance;
      checks.push({ kind: "volume", name, passed: within, severity, violations: within ? 0 : 1, detail: `${rows.length.toLocaleString()} rows against an average of ${Math.round(average).toLocaleString()} over ${previous.length} runs (${rows.length >= average ? "+" : "−"}${Number.isFinite(off) ? (off * 100).toFixed(1) : "∞"}%)${within ? "." : `; more than ${Math.round(tolerance * 100)}% away.`}` });
    }
  }

  const checkable = rules.constraints.filter((c) => headers.includes(c.column));
  for (const constraint of rules.constraints.filter((c) => !headers.includes(c.column))) {
    checks.push({ kind: constraint.kind, name: describeConstraint(constraint), passed: false, severity: constraint.severity ?? "error", column: constraint.column, violations: 1, detail: `Column "${constraint.column}" isn't in the data, so this rule can't be checked.` });
  }
  for (const violation of checkConstraintsJs(headers, rows, checkable)) {
    const passed = violation.count === 0;
    checks.push({
      kind: violation.constraint.kind,
      name: describeConstraint(violation.constraint),
      passed,
      severity: violation.constraint.severity ?? "error",
      column: violation.constraint.column,
      violations: violation.count,
      detail: passed ? "No violations." : violation.constraint.kind === "unique" ? `${violation.count.toLocaleString()} duplicate value${violation.count === 1 ? "" : "s"}.` : `${violation.count.toLocaleString()} row${violation.count === 1 ? "" : "s"} break${violation.count === 1 ? "s" : ""} this rule.`,
    });
  }

  const failed = checks.filter((c) => !c.passed && c.severity === "error");
  const warnings = checks.filter((c) => !c.passed && c.severity === "warn");
  const notes = checks.filter((c) => !c.passed && c.severity === "info");
  return { passed: failed.length === 0, checks, failed, warnings, notes, rows: rows.length };
}

/** The rows that go on and the rows put aside, with the rules each put-aside row broke. A row breaks a rule when its own cell does: an empty cell where one is needed, a number
 *  outside its range, a value not on its list, text too long or too short, or a value that already appeared above it in a column that must be unique (the first one stays). Rules
 *  about the whole table — required columns, row counts, freshness — have no row to put aside. */
export interface RoutedRows {
  /** Row numbers (0-based) that go on. */
  passing: number[];
  quarantined: { row: number; broke: string[] }[];
}

export function routeRows(headers: string[], rows: DataHubCell[][], rules: Pick<RuleSet, "constraints">, options: { severities?: Severity[] } = {}): RoutedRows {
  const severities = new Set<Severity>(options.severities ?? ["error"]);
  const active = rules.constraints.filter((c) => headers.includes(c.column) && severities.has(c.severity ?? "error"));
  const broke: string[][] = rows.map(() => []);
  for (const c of active) {
    const at = headers.indexOf(c.column);
    const name = describeConstraint(c);
    if (c.kind === "unique") {
      const seen = new Set<string>();
      rows.forEach((row, i) => {
        const v = row[at];
        if (v === null || v === undefined) return;
        const key = String(v);
        if (seen.has(key)) broke[i].push(name);
        else seen.add(key);
      });
      continue;
    }
    rows.forEach((row, i) => {
      const v = row[at];
      let bad = false;
      if (c.kind === "not-null") bad = v === null || v === undefined;
      else if (v === null || v === undefined) bad = false;
      else if (c.kind === "range") {
        const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
        bad = Number.isFinite(n) && ((c.min != null && n < c.min) || (c.max != null && n > c.max));
      } else if (c.kind === "in-list") {
        const text = String(v);
        const allowed = new Set(c.values.map((x) => (c.ignoreCase ? x.toLowerCase() : x)));
        bad = !allowed.has(c.ignoreCase ? text.toLowerCase() : text);
      } else if (c.kind === "length") {
        const length = String(v).length;
        bad = (c.min != null && length < c.min) || (c.max != null && length > c.max);
      }
      if (bad) broke[i].push(name);
    });
  }
  const passing: number[] = [];
  const quarantined: RoutedRows["quarantined"] = [];
  broke.forEach((b, i) => (b.length ? quarantined.push({ row: i, broke: b }) : passing.push(i)));
  return { passing, quarantined };
}

export function summarizeOutcome(outcome: ValidationOutcome): string {
  if (outcome.checks.length === 0) return "No rules to check.";
  const extra = [outcome.warnings.length ? `${outcome.warnings.length} warning${outcome.warnings.length === 1 ? "" : "s"}` : "", outcome.notes.length ? `${outcome.notes.length} flagged` : ""].filter(Boolean).join(", ");
  if (outcome.passed && extra === "") return `All ${outcome.checks.length} check${outcome.checks.length === 1 ? "" : "s"} passed on ${outcome.rows.toLocaleString()} rows.`;
  if (outcome.passed) return `No error in ${outcome.checks.length} check${outcome.checks.length === 1 ? "" : "s"} on ${outcome.rows.toLocaleString()} rows; ${extra}: ${(outcome.warnings[0] ?? outcome.notes[0]).name}: ${(outcome.warnings[0] ?? outcome.notes[0]).detail}`;
  return `${outcome.failed.length} of ${outcome.checks.length} check${outcome.checks.length === 1 ? "" : "s"} failed: ${outcome.failed[0].name}: ${outcome.failed[0].detail}${extra ? ` (and ${extra})` : ""}`;
}
