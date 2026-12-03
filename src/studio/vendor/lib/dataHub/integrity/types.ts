// The dataset integrity report (M8): what was checked on a dataset and its split before anything is trained, what was found, how much it matters, and what to do.
//
// A finding is about one check on one subject. Its severity says what it means for the results of a run:
//   blocking  results from this split cannot be trusted (test rows are in training; a feature is the answer; a patient is in both parts)
//   warning   results may be optimistic or noisy
//   info      worth looking at; nothing is wrong that the numbers would hide

export type Severity = "blocking" | "warning" | "info";
export type Category = "split" | "leakage" | "labels" | "quality";

export const CHECK_IDS = ["S1", "S2", "S3", "S4", "S5", "S6", "S7", "T1", "T2", "T3", "T4", "L1", "L2", "L3", "L4", "Q1", "Q2"] as const;
export type CheckId = (typeof CHECK_IDS)[number];

/** Which part of the data a row is in. A row with no part (a split column that does not say) belongs to none. */
export type Part = "train" | "validation" | "test";

export type SplitSource = "column" | "simulated" | "none";

export type IntegrityFix =
  | { kind: "resplit"; label: string; mode: "grouped" | "time" | "stratified" | "random"; column?: string }
  | { kind: "role"; label: string; column: string; role: "ignore" | "id" | "group" | "timestamp" }
  | { kind: "remove-rows"; label: string; part: Part; rows: number[] }
  | { kind: "review"; label: string };

export interface IntegrityFinding {
  /** The check and its subject: the same on every scan of the same data, so a finding can be tracked. */
  id: string;
  check: CheckId;
  category: Category;
  severity: Severity;
  /** "312 test rows are also in training". */
  title: string;
  /** One sentence on why it matters. */
  why: string;
  measure: { affectedRows: number; share: number; score?: number };
  evidence: { rows?: number[]; pairs?: [number, number][]; columns?: string[]; values?: string[]; limit: number };
  fixes: IntegrityFix[];
  /** What it cost the score. */
  points: number;
}

export interface CheckNote {
  check: CheckId;
  /** A check that did not run, or ran on part of the data, and why. */
  note: string;
}

export interface IntegrityReport {
  /** Bumped when a check or the score changes, so a stored report is rescanned. */
  revision: number;
  score: number;
  band: "trusted" | "usable" | "optimistic" | "untrusted";
  headline: string;
  subscores: Record<Category, number>;
  findings: IntegrityFinding[];
  /** Checks that ran, and what each one covered. */
  checked: CheckId[];
  notes: CheckNote[];
  context: {
    rows: number;
    parts: Record<Part, number> & { unassigned: number };
    splitSource: SplitSource;
    target: string | null;
    task: "classification" | "regression" | null;
    features: string[];
    groups: { column: string; declared: boolean }[];
    timeColumn: string | null;
  };
  /** Whether the deep checks (near duplicates, shift, neighbours) ran. */
  deep: boolean;
}

export const SCAN_REVISION = 1;

/** What the scan reads. Row positions in `records` are the row ids in every finding. */
export interface IntegrityInput {
  headers: string[];
  records: Record<string, unknown>[];
  target: string | null;
  /** Left out, the task is read from the target (few distinct values: classification). */
  task?: "classification" | "regression" | null;
  /** Columns the model reads. Left out: every column but the target, the split column and the roles below. */
  features?: string[];
  idColumns?: string[];
  groupColumns?: string[];
  timeColumn?: string | null;
  /** The data is ordered in time and must be split by time (a time series), so a test row before a training row is blocking. */
  timeOrdered?: boolean;
  ignoreColumns?: string[];
  /** The column that says which part each row is in. Left out: a column named split, fold, set or partition if it holds train/val/test values. */
  splitColumn?: string | null;
  /** Without a split column: the split the Builder would make, with this seed (its own default is 42). */
  simulate?: { seed: number; fraction?: number };
}

export interface IntegrityOptions {
  /** The deep checks (S2, S7, L2). */
  deep?: boolean;
  /** For a test. */
  limits?: Partial<IntegrityLimits>;
}

export interface IntegrityLimits {
  /** Features T1 looks at, and the rows it samples. */
  leakageFeatures: number;
  leakageRows: number;
  /** Rows L2 looks at. */
  neighbourRows: number;
  /** Evidence rows or pairs kept for a finding. */
  evidence: number;
}

export const DEFAULT_LIMITS: IntegrityLimits = { leakageFeatures: 200, leakageRows: 200_000, neighbourRows: 5_000, evidence: 50 };
