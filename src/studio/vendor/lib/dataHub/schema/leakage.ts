// Milestone 4, schema editor slice 4 — the leakage check (design artboard 9a: "⚠ Predicts the
// target with 0.98 accuracy — likely derived from outcome after the fact. Training on it would
// leak."). No model is trained — a real, cheap, honest proxy computed directly in SQL/JS:
//
//  - A categorical-ish target (few distinct values): for each candidate feature, "if you always
//    guessed the target's majority class within each feature-value group, how often would you be
//    right" — a real decision-stump accuracy, the same number a one-level tree would report, and
//    a close match to the artboard's own "0.98 accuracy" framing.
//  - A continuous numeric target: Pearson |r| against each numeric feature, reusing
//    correlations.ts directly rather than a second pairwise-correlation implementation.
//
// A near-unique feature is skipped outright before ever running the majority-accuracy check
// against it — a decision stump that "predicts" via one row per group is memorization, not a
// real signal. id-role columns are already excluded from "feature" by the role heuristic; this is
// a defensive floor for a user who overrides that, or a group/timestamp-role column marked
// feature by hand. This guard is deliberately NOT applied to the correlation check: a genuinely
// continuous numeric feature that's a noisy near-copy of the target (the textbook numeric leak,
// e.g. "amount_usd" next to "amount_local_currency") is real leakage regardless of how many
// distinct values it has — uniqueness only signals memorization for the groupby check, which
// relies on repeated feature values to form groups at all.

import { quoteIdent } from "../engine/sql";
import type { DataHubCell } from "../types";
import type { EngineHandle } from "../engine/types";
import type { ProfileSource } from "../profile";
import type { ColumnProfile } from "../eda";
import { computeCorrelationsSql, computeCorrelationsJs, MAX_CORRELATION_COLUMNS } from "../profile/correlations";

export interface LeakageFinding {
  column: string;
  method: "majority-accuracy" | "correlation";
  /** 0..1 — decision-stump accuracy for "majority-accuracy", |Pearson r| for "correlation". */
  score: number;
}

export interface LeakageCandidate {
  name: string;
  uniqueRatio: number;
  isNumeric: boolean;
}

const ACCURACY_THRESHOLD = 0.95;
const CORRELATION_THRESHOLD = 0.97;
const MAX_FEATURE_UNIQUE_RATIO = 0.9;
/** Caps the number of one-query-per-feature checks for a categorical target, the same "past this
 *  many, marginal value drops off fast" reasoning correlations.ts's own column cap already uses. */
export const MAX_LEAKAGE_FEATURES = 40;

function toNumberOrZero(value: unknown): number {
  if (value === null || value === undefined) return 0;
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function capFeatureCount(features: LeakageCandidate[]): LeakageCandidate[] {
  return features.slice(0, MAX_LEAKAGE_FEATURES);
}

/** The memorization guard — categorical/majority-accuracy check only, see header comment. */
function notNearUnique(f: LeakageCandidate): boolean {
  return f.uniqueRatio < MAX_FEATURE_UNIQUE_RATIO;
}

/** correlations.ts's own computeCorrelations caps at MAX_CORRELATION_COLUMNS total columns,
 *  keeping the highest-variance ones when there are more — with the target profile itself always
 *  included first, so it can never be the one dropped, only features beyond the remaining budget
 *  are. Without this cap here, a wide numeric dataset could pass more columns than that budget
 *  and — depending on the target's own variance rank among them — risk the target itself being
 *  trimmed out, silently returning zero pairs instead of the real ones. */
function capNumericFeaturesForCorrelation<T>(features: T[]): T[] {
  return features.slice(0, MAX_CORRELATION_COLUMNS - 1);
}

export async function checkLeakageSql(
  engine: EngineHandle,
  tableSql: string,
  targetColumn: string,
  targetIsCategorical: boolean,
  features: LeakageCandidate[],
  profiles: ColumnProfile[],
): Promise<LeakageFinding[]> {
  const findings: LeakageFinding[] = [];
  const candidates = capFeatureCount(features);

  if (targetIsCategorical) {
    const ty = quoteIdent(targetColumn);
    for (const f of candidates.filter(notNearUnique)) {
      const fx = quoteIdent(f.name);
      const result = await engine.query(
        `WITH counts AS (SELECT ${fx} AS fx, ${ty} AS ty, COUNT(*) AS n FROM ${tableSql} WHERE ${fx} IS NOT NULL AND ${ty} IS NOT NULL GROUP BY ${fx}, ${ty}), grp AS (SELECT fx, MAX(n) AS best, SUM(n) AS total FROM counts GROUP BY fx) SELECT SUM(best), SUM(total) FROM grp`,
      );
      const best = toNumberOrZero(result.rows[0]?.[0]);
      const total = toNumberOrZero(result.rows[0]?.[1]);
      if (total > 0) {
        const accuracy = best / total;
        if (accuracy >= ACCURACY_THRESHOLD) findings.push({ column: f.name, method: "majority-accuracy", score: accuracy });
      }
    }
  } else {
    const targetProfile = profiles.find((p) => p.header === targetColumn);
    if (targetProfile?.numeric) {
      const numericFeatureProfiles = capNumericFeaturesForCorrelation(
        candidates
          .filter((f) => f.isNumeric)
          .map((f) => profiles.find((p) => p.header === f.name))
          .filter((p): p is ColumnProfile => !!p && !!p.numeric),
      );
      if (numericFeatureProfiles.length > 0) {
        const pairs = await computeCorrelationsSql(engine, tableSql, [targetProfile, ...numericFeatureProfiles]);
        for (const p of pairs) {
          if (p.a !== targetColumn && p.b !== targetColumn) continue;
          const other = p.a === targetColumn ? p.b : p.a;
          if (Math.abs(p.r) >= CORRELATION_THRESHOLD) findings.push({ column: other, method: "correlation", score: Math.abs(p.r) });
        }
      }
    }
  }

  return findings.sort((a, b) => b.score - a.score);
}

export function checkLeakageJs(
  headers: string[],
  rows: DataHubCell[][],
  targetColumn: string,
  targetIsCategorical: boolean,
  features: LeakageCandidate[],
  profiles: ColumnProfile[],
): LeakageFinding[] {
  const findings: LeakageFinding[] = [];
  const candidates = capFeatureCount(features);
  const targetIdx = headers.indexOf(targetColumn);
  if (targetIdx === -1) return [];

  if (targetIsCategorical) {
    for (const f of candidates.filter(notNearUnique)) {
      const featureIdx = headers.indexOf(f.name);
      if (featureIdx === -1) continue;
      const groups = new Map<string, Map<string, number>>();
      let total = 0;
      for (const row of rows) {
        const fv = row[featureIdx];
        const tv = row[targetIdx];
        if (fv === null || fv === undefined || tv === null || tv === undefined) continue;
        total++;
        const fk = String(fv);
        const tk = String(tv);
        let group = groups.get(fk);
        if (!group) {
          group = new Map();
          groups.set(fk, group);
        }
        group.set(tk, (group.get(tk) ?? 0) + 1);
      }
      if (total === 0) continue;
      let best = 0;
      for (const group of groups.values()) {
        let groupBest = 0;
        for (const n of group.values()) groupBest = Math.max(groupBest, n);
        best += groupBest;
      }
      const accuracy = best / total;
      if (accuracy >= ACCURACY_THRESHOLD) findings.push({ column: f.name, method: "majority-accuracy", score: accuracy });
    }
  } else {
    const targetProfile = profiles.find((p) => p.header === targetColumn);
    if (targetProfile?.numeric) {
      const numericFeatureProfiles = capNumericFeaturesForCorrelation(
        candidates
          .filter((f) => f.isNumeric)
          .map((f) => profiles.find((p) => p.header === f.name))
          .filter((p): p is ColumnProfile => !!p && !!p.numeric),
      );
      if (numericFeatureProfiles.length > 0) {
        const pairs = computeCorrelationsJs(headers, rows, [targetProfile, ...numericFeatureProfiles]);
        for (const p of pairs) {
          if (p.a !== targetColumn && p.b !== targetColumn) continue;
          const other = p.a === targetColumn ? p.b : p.a;
          if (Math.abs(p.r) >= CORRELATION_THRESHOLD) findings.push({ column: other, method: "correlation", score: Math.abs(p.r) });
        }
      }
    }
  }

  return findings.sort((a, b) => b.score - a.score);
}

export async function checkLeakage(
  source: ProfileSource,
  targetColumn: string,
  targetIsCategorical: boolean,
  features: LeakageCandidate[],
  profiles: ColumnProfile[],
): Promise<LeakageFinding[]> {
  if (source.kind === "duckdb") return checkLeakageSql(source.engine, source.tableSql, targetColumn, targetIsCategorical, features, profiles);
  return checkLeakageJs(source.headers, source.rows as DataHubCell[][], targetColumn, targetIsCategorical, features, profiles);
}
