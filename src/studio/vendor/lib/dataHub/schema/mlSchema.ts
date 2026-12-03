// Milestone 4, slice 1 — the schema editor's core (design artboard 9a: "types + semantics + ML
// roles feed training & AutoML directly"). The one genuinely new piece of data over what
// profiling / inferSchema already produce: a per-column ML role. Types and semantic types come
// from the existing inferSchema (lib/ml/preprocessing/schemaInference.ts) and are read-only here
// — editing a column's storage type with 9a's "Type change · age → int8 · 12 out of range"
// conflict panel is a separate, larger piece deferred to a follow-on, as are constraints, the
// leakage check, and PII actions.
//
// Persisted on Dataset.mlSchema (like structureMapping / tags) — per-dataset, not per-version:
// a column's role describes intent, which is stable as content changes across versions.

import type { ColumnType, CellValue } from "@/lib/ml/preprocessing/types";
import type { SemanticType } from "@/lib/ml/preprocessing/columnSchema";

type RawCell = CellValue | undefined;

export type MLRole = "target" | "feature" | "ignore" | "id" | "group" | "timestamp" | "split" | "unresolved";

export const ML_ROLES: readonly MLRole[] = ["target", "feature", "ignore", "id", "group", "timestamp", "split", "unresolved"] as const;

export const ML_ROLE_LABEL: Record<MLRole, string> = {
  target: "target",
  feature: "feature",
  ignore: "ignore",
  id: "id",
  group: "group",
  timestamp: "timestamp",
  split: "split (train/val/test)",
  unresolved: "unresolved",
};

export interface ColumnRole {
  name: string;
  role: MLRole;
}

/** See Dataset.mlSchema's own doc comment. */
export interface DatasetMLSchema {
  roles: ColumnRole[];
  updatedAt: number;
}

/** Input a caller assembles from inferSchema's ColumnMeta[] plus the profile's missing counts. */
export interface ColumnRoleHint {
  name: string;
  type: ColumnType;
  /** distinct non-null values / non-null count, 0..1. */
  uniqueRatio: number;
  semanticType?: SemanticType;
  /** null fraction, 0..1. */
  missingRatio: number;
  /** The column holds personal data that the project's policy keeps out of model features (lib/governance/classify.ts). */
  personal?: boolean;
}

const ID_NAME_RE = /(^|_)(id|uuid|guid|key)$/i;
const TIMESTAMP_NAME_RE = /(_at$|_date$|^date$|^time$|timestamp|_ts$|datetime)/i;
const TARGET_NAME_RE = /^(target|label|outcome|class|y|churn|converted|is_fraud|fraud)$/i;
/** A column that records which part (train, validation, test) a row is in: never a feature, and never a group to keep together. */
const SPLIT_NAME_RE = /^_*(split|data_split|dataset_split)$/i;
const GROUP_NAME_RE = /(^|_)(group|cohort|batch|fold|split|cluster)(_id)?$/i;

/** Heuristic starting roles — the mockup's "41 of 48 types auto-inferred / Accept all". Nothing
 *  here is authoritative; every one is a one-click override in the editor. A column that doesn't
 *  clearly fit a role is left "unresolved" rather than force-fit to "feature", so the role
 *  summary's own "N unresolved ⚠" is honest. */
export function deriveInitialRoles(hints: ColumnRoleHint[]): ColumnRole[] {
  return hints.map((h) => ({ name: h.name, role: roleFor(h) }));
}

function roleFor(h: ColumnRoleHint): MLRole {
  if (h.missingRatio > 0.6) return "unresolved";
  if (h.semanticType === "email" || h.semanticType === "phone" || h.personal) return "ignore"; // PII — never a feature by default
  if (TARGET_NAME_RE.test(h.name)) return "target";
  if (SPLIT_NAME_RE.test(h.name)) return "split";
  if (TIMESTAMP_NAME_RE.test(h.name) || h.type === "datetime") return "timestamp";
  if (GROUP_NAME_RE.test(h.name)) return "group";
  if (ID_NAME_RE.test(h.name) || (h.uniqueRatio >= 0.98 && h.type !== "float64")) return "id";
  if (h.type === "unknown" || h.type === "json" || h.type === "geometry" || h.type === "mediaRef") return "unresolved";
  return "feature";
}

/** Reconciles a stored role list against the current column set — keeps every still-present
 *  column's saved role, drops columns that no longer exist, and seeds a newly-appeared column
 *  from the heuristic. Order follows the current columns. */
export function reconcileRoles(stored: ColumnRole[], hints: ColumnRoleHint[]): ColumnRole[] {
  const savedByName = new Map(stored.map((r) => [r.name, r.role]));
  return hints.map((h) => ({ name: h.name, role: savedByName.get(h.name) ?? roleFor(h) }));
}

export interface RoleSummary {
  counts: Record<MLRole, number>;
  /** true when nothing is marked "target" — training needs one. */
  noTarget: boolean;
  /** more than one column marked "target". */
  multipleTargets: boolean;
  unresolved: number;
}

export function summarizeRoles(roles: ColumnRole[]): RoleSummary {
  const counts = Object.fromEntries(ML_ROLES.map((r) => [r, 0])) as Record<MLRole, number>;
  for (const r of roles) counts[r.role]++;
  return {
    counts,
    noTarget: counts.target === 0,
    multipleTargets: counts.target > 1,
    unresolved: counts.unresolved,
  };
}

/** Column names this schema says aren't real, meaningful training features on their own —
 *  everything except role "feature" (target/id/timestamp/group/ignore/unresolved). Used by Model
 *  Builder's codegen (components/studio/builder/{tfCodeGenerator,classicalCodeGenerator}.ts) to
 *  exclude these from the feature set it auto-computes, closing the "nothing downstream resolves
 *  against this yet" gap DatasetMLSchema's own doc comment names. A configured target column is
 *  already excluded separately by its own selection — including it here too is harmless, not
 *  double-counted (a column is excluded or not, never "more excluded"). Absent mlSchema (or a
 *  schema where every column is "feature") returns an empty list, so a caller's own fallback
 *  behavior for "no schema" is unaffected. */
export function nonFeatureColumnNames(mlSchema: DatasetMLSchema | undefined): string[] {
  if (!mlSchema) return [];
  return mlSchema.roles.filter((r) => r.role !== "feature").map((r) => r.name);
}

/** The uniqueRatio a ColumnRoleHint wants, computed the same way inferSemanticType's caller does
 *  (distinct non-null / non-null), from a sample column's raw values. */
export function uniqueRatioOf(values: RawCell[]): number {
  const nonNull = values.filter((v) => v !== null && v !== undefined && v !== "" && !(typeof v === "number" && Number.isNaN(v)));
  if (nonNull.length === 0) return 0;
  return new Set(nonNull.map((v) => String(v))).size / nonNull.length;
}
