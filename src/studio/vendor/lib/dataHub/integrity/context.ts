// What a scan is about (M8, §4.1): the columns by name, the target and its task, the features, which part each row is in, the groups and the time. Resolved once, from the rows and what is
// known about them, and handed to every check, so the checks agree on what a "feature" or a "test row" is.

import { assignSplit, HOLD_OUT_FRACTION } from "@/lib/portable/data/split";
import type { IntegrityInput, Part, SplitSource } from "./types";

export type ColumnKind = "numeric" | "categorical" | "text" | "empty";

export interface ScanContext {
  n: number;
  columns: Map<string, unknown[]>;
  part: (Part | null)[];
  splitSource: SplitSource;
  splitColumn: string | null;
  target: string | null;
  task: "classification" | "regression" | null;
  features: string[];
  /** The features that say what a row is: the features without the ones that are a different value in every row (an id), which would make every row unique and hide a copy. */
  keyFeatures: string[];
  kinds: Map<string, ColumnKind>;
  groups: { column: string; declared: boolean }[];
  idColumns: string[];
  timeColumn: string | null;
  timeOrdered: boolean;
}

const SPLIT_NAME = /^(split|fold|set|partition|subset|__split|data_split|dataset_split)$/i;
const ID_NAME = /(^|_)(id|uuid|guid|key|index|idx)$|^id(_|$)/i;
const GROUP_NAME = /(^|_)(patient|customer|user|subject|person|member|account|client|session|device|group|household|case|order|store|site|visit|encounter|participant)(_?id)?$/i;

/** A column name that looks like it names a group (a person, a customer) or is an id: one whose repeated values are a group. */
export const isGroupLikeName = (name: string) => GROUP_NAME.test(name) || ID_NAME.test(name);

/** A value the way a split column writes a part, or null when it is none of the three. */
export function partOf(value: unknown): Part | null {
  const text = String(value ?? "").trim().toLowerCase();
  if (["train", "training", "trn"].includes(text)) return "train";
  if (["val", "valid", "validation", "dev", "eval", "evaluation"].includes(text)) return "validation";
  if (["test", "testing", "holdout", "hold-out", "held-out"].includes(text)) return "test";
  return null;
}

const isMissing = (value: unknown) => value === null || value === undefined || value === "" || (typeof value === "number" && Number.isNaN(value));

function kindOf(values: unknown[]): ColumnKind {
  let seen = 0;
  let numbers = 0;
  let longest = 0;
  const distinct = new Set<string>();
  for (const value of values) {
    if (isMissing(value)) continue;
    seen++;
    if (typeof value === "number" || (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value)))) numbers++;
    else longest = Math.max(longest, String(value).length);
    if (distinct.size <= 1000) distinct.add(String(value));
  }
  if (seen === 0) return "empty";
  if (numbers / seen >= 0.95) return "numeric";
  // A column of sentences is text: long values that rarely repeat.
  if (longest >= 40 && distinct.size / seen > 0.5) return "text";
  return "categorical";
}

/** A column whose values are mostly the same few strings, not a number, is a category; a column of whole numbers with few values is one too. */
function lowCardinality(values: unknown[]): boolean {
  const distinct = new Set<string>();
  for (const value of values) if (!isMissing(value)) if (distinct.add(String(value)).size > 20) return false;
  return distinct.size >= 2;
}

export function resolveContext(input: IntegrityInput): ScanContext {
  const { headers, records } = input;
  const n = records.length;
  const columns = new Map<string, unknown[]>();
  for (const header of headers) columns.set(header, records.map((record) => record[header]));

  // Which part each row is in.
  let splitColumn = input.splitColumn && headers.includes(input.splitColumn) ? input.splitColumn : null;
  if (!splitColumn && input.splitColumn !== null) {
    splitColumn = headers.find((header) => SPLIT_NAME.test(header) && (columns.get(header) ?? []).filter((value) => partOf(value) !== null).length >= Math.max(1, 0.5 * n)) ?? null;
  }
  let part: (Part | null)[];
  let splitSource: SplitSource;
  if (splitColumn) {
    part = columns.get(splitColumn)!.map(partOf);
    splitSource = "column";
  } else if (input.simulate) {
    const target = input.target;
    const labels = assignSplit({ records, headers: headers.filter((h) => h !== "split"), holdOutColumn: input.task === "regression" ? null : target, image: false, fraction: input.simulate.fraction ?? HOLD_OUT_FRACTION, seed: input.simulate.seed });
    part = labels.map((label) => (label === "excluded" ? null : label));
    splitSource = "simulated";
  } else {
    part = new Array(n).fill(null);
    splitSource = "none";
  }

  const target = input.target && headers.includes(input.target) ? input.target : null;
  const kinds = new Map<string, ColumnKind>();
  for (const [name, values] of columns) kinds.set(name, kindOf(values));

  let task = input.task ?? null;
  if (target && !task) {
    const kind = kinds.get(target);
    const values = columns.get(target)!;
    task = kind === "numeric" && !lowCardinality(values) ? "regression" : "classification";
  }

  const ignored = new Set([...(input.ignoreColumns ?? []), ...(input.idColumns ?? [])]);
  const features =
    input.features?.filter((name) => headers.includes(name)) ??
    headers.filter((name) => name !== target && name !== splitColumn && !ignored.has(name) && kinds.get(name) !== "empty");

  // A column named like an id and different in (nearly) every row says nothing about what the row is: two copies of one row get two ids.
  const idLike = (name: string) => {
    if (idColumnsGiven.has(name)) return true;
    if (!ID_NAME.test(name)) return false;
    const values = columns.get(name)!.filter((v) => !isMissing(v)).map(String);
    return values.length > 0 && new Set(values).size >= values.length * 0.98;
  };
  const idColumnsGiven = new Set(input.idColumns ?? []);
  const keyFeatures = features.filter((name) => !idLike(name));

  // Groups: the ones declared, and the ones that look like one (an id-like column whose values repeat).
  const groups: ScanContext["groups"] = (input.groupColumns ?? []).filter((c) => headers.includes(c)).map((column) => ({ column, declared: true }));
  const declared = new Set(groups.map((g) => g.column));
  const idColumns = (input.idColumns ?? []).filter((c) => headers.includes(c));
  for (const name of headers) {
    if (declared.has(name) || name === target || name === splitColumn) continue;
    if (!(GROUP_NAME.test(name) || ID_NAME.test(name))) continue;
    const values = columns.get(name)!.filter((v) => !isMissing(v)).map(String);
    if (values.length === 0) continue;
    const distinct = new Set(values).size;
    // Repeated values: an id with one row each is a row id, not a group.
    if (distinct < values.length * 0.9 && distinct > 1) groups.push({ column: name, declared: false });
  }

  return {
    n,
    columns,
    part,
    splitSource,
    splitColumn,
    target,
    task: target ? task : null,
    features,
    keyFeatures,
    kinds,
    groups,
    idColumns,
    timeColumn: input.timeColumn && headers.includes(input.timeColumn) ? input.timeColumn : null,
    timeOrdered: input.timeOrdered === true,
  };
}

export { isMissing };

/** Row ids in each part. */
export function rowsOf(context: ScanContext, ...parts: Part[]): number[] {
  const wanted = new Set<Part>(parts);
  const out: number[] = [];
  context.part.forEach((p, i) => p && wanted.has(p) && out.push(i));
  return out;
}

/** A cell as a key: the same cell in two rows gives the same text, and an empty cell is one thing whatever it was written as. */
export function keyOf(value: unknown): string {
  if (isMissing(value)) return "∅";
  return typeof value === "number" ? String(value) : String(value);
}
