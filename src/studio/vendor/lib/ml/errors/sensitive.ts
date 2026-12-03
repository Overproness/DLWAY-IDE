// Columns that describe people in ways that need care (module plan M13 §3.4, decision D6): they appear in failure slices only when the project's setting allows it, are worded
// "the error rate differs for …" and never as a verdict, and a comparison of groups (the fairness report) is made only when the person asks for one.
//
// A column is taken as sensitive when:
//   • its name is that of a protected characteristic (gender, sex, race, ethnicity, religion, disability, nationality, marital status, pregnancy, sexual orientation, age, …), or
//   • the governance classifier (lib/governance/classify.ts) finds personal data in it (a date of birth, a postal code, a name…), or
//   • the dataset's schema gives it the role "group".
// The setting is the project's, kept in this browser (off until someone turns it on). Turning it off again leaves the columns out of the next analysis.

import { classifyColumns, PII_CLASSES } from "@/lib/governance/classify";
import { kvRead, kvWrite } from "@/lib/governance/kv";
import type { DataFrame } from "@/lib/ml/preprocessing/types";
import type { FeatureColumn } from "./types";

const PROTECTED: readonly [RegExp, string][] = [
  [/^(gender|sex)$|(^|_)(gender|sex)(_|$)/i, "gender or sex"],
  [/(^|_)(race|racial|ethnicity|ethnic|ethnic_group)(_|$)/i, "race or ethnicity"],
  [/(^|_)(religion|religious|faith)(_|$)/i, "religion"],
  [/(^|_)(disability|disabled|handicap)(_|$)/i, "disability"],
  [/(^|_)(nationality|citizenship|country_of_birth|native_country)(_|$)/i, "nationality"],
  [/(^|_)(marital|marital_status|married)(_|$)/i, "marital status"],
  [/(^|_)(pregnant|pregnancy|maternity)(_|$)/i, "pregnancy"],
  [/(^|_)(sexual_orientation|orientation|lgbt)(_|$)/i, "sexual orientation"],
  [/^age$|(^|_)(age|age_group|age_band|agegroup)(_|$)/i, "age"],
  [/(^|_)(caste|tribe|veteran)(_|$)/i, "a protected group"],
];

export interface SensitiveColumn {
  name: string;
  /** "gender or sex", "personal data: Date of birth", "the schema's group role". */
  why: string;
}

const normal = (name: string) => name.trim().replace(/[\s-]+/g, "_");

/** The sensitive columns among a model's input columns. `groupRoles` are the dataset's columns with the role "group". */
export function sensitiveColumns(columns: readonly FeatureColumn[], groupRoles: readonly string[] = []): SensitiveColumn[] {
  const out = new Map<string, string>();
  for (const column of columns) {
    const hit = PROTECTED.find(([pattern]) => pattern.test(normal(column.name)));
    if (hit) out.set(column.name, hit[1]);
  }
  const frame = { columns: columns.map((c) => ({ name: c.name, type: c.kind === "numeric" ? "float64" : "string", values: c.values })), rowCount: columns[0]?.values.length ?? 0 } as unknown as DataFrame;
  for (const finding of classifyColumns(frame, { sample: 500 })) {
    if (!out.has(finding.column)) out.set(finding.column, `personal data: ${PII_CLASSES.find((c) => c.id === finding.class)?.label ?? finding.class}`);
  }
  for (const name of groupRoles) if (columns.some((c) => c.name === name) && !out.has(name)) out.set(name, "the schema's group role");
  return [...out].map(([name, why]) => ({ name, why }));
}

export interface ErrorsPolicy {
  /** Sensitive columns are looked through for failure slices. Off unless someone turned it on. */
  sensitiveInSlices: boolean;
}

const policyKey = (projectId: string) => `errors-policy:${projectId}`;

export async function readErrorsPolicy(projectId: string): Promise<ErrorsPolicy> {
  const stored = await kvRead<Partial<ErrorsPolicy> | null>(policyKey(projectId), null);
  return { sensitiveInSlices: stored?.sensitiveInSlices === true };
}

export async function writeErrorsPolicy(projectId: string, policy: ErrorsPolicy): Promise<void> {
  await kvWrite(policyKey(projectId), policy);
}

/** A slice's wording when one of its conditions is on a sensitive column: where the model's error rate differs, never a verdict. */
export function sensitiveSliceLabel(label: string): string {
  return `The error rate differs for ${label}`;
}

