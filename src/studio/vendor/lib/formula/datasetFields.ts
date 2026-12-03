// Bins and groups saved on a dataset, beside its measures: a field defined once from a column ("tenure (bins)", "Plan type" = Basic / Premium / Other) that every dashboard
// on the dataset and Profile can use. A bin or a group is written as an ordinary formula (BIN(...), SWITCH(...)), so the dashboard's whole machinery for calculated fields
// (field list, charts, filters, the engine, the SQL translation) works on them unchanged; this file turns a definition into that formula and checks it. The order a column's
// values are listed in (Low, Medium, High) is saved with them. Dependency-light; see lib/formula/datasetMeasures.ts for the measures it sits beside.

import { binLabelFor, sequenceKeys, type BinLabelStyle } from "@/lib/formula/binning";
import { toNumber } from "@/lib/formula/values";
import type { CalculatedField } from "@/components/studio/dashboard/types";
import type { DatasetBinField, DatasetField, DatasetGroupField } from "@/lib/dataHub/model/types";

const PREFIX = "dataset-field:";

export const datasetFieldId = (fieldId: string): string => `${PREFIX}${fieldId}`;
export const isDatasetFieldId = (id: string): boolean => id.startsWith(PREFIX);
export const fieldIdOf = (calculatedId: string): string => calculatedId.slice(PREFIX.length);

export const createFieldId = (): string => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `field-${Date.now()}-${Math.random().toString(36).slice(2)}`);

/** Text as a formula writes it: in double quotes, with a backslash before a quote or a backslash. */
const quoted = (text: string): string => `"${text.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

/** The bin as a formula: BIN([tenure], 6), with a start and a label style only when they differ from the defaults, and the largest value when the bins were made by number of bins. */
export function binExpression(column: string, size: number, start: number | null, style: BinLabelStyle, last: number | null = null): string {
  const parts = [`[${column}]`, String(size)];
  if (start !== null || style !== "auto" || last !== null) parts.push(String(start ?? 0));
  if (style !== "auto" || last !== null) parts.push(`"${style}"`);
  if (last !== null) parts.push(String(last));
  return `BIN(${parts.join(", ")})`;
}

/** The group as a formula: SWITCH on the column, each picked value giving its group's label, and the rest left as they are or put under one label. An empty cell stays empty
 *  either way. */
export function groupExpression(field: Pick<DatasetGroupField, "source" | "groups" | "rest" | "otherLabel">): string {
  const pairs = field.groups.flatMap((g) => g.values.map((value) => `${quoted(value)}, ${quoted(g.label)}`));
  const column = `[${field.source}]`;
  if (pairs.length === 0) return field.rest === "other" ? quoted(field.otherLabel || "Other") : column;
  const otherwise = field.rest === "other" ? quoted(field.otherLabel || "Other") : column;
  const switched = `SWITCH(${column}, ${pairs.join(", ")}, ${otherwise})`;
  return field.rest === "other" ? `IF(ISBLANK(${column}), BLANK(), ${switched})` : switched;
}

export function fieldExpression(field: DatasetField): string {
  return field.kind === "bin" ? binExpression(field.source, field.size, field.start, field.style, field.last ?? null) : groupExpression(field);
}

/** Bins by number of bins: equal widths between the column's smallest and largest value (read from the whole column, not from the rows in view, so they do not move
 *  with a slicer). `last` is the largest value, which belongs in the last bin instead of one of its own. */
export function binsByCount(min: number, max: number, count: number): { size: number; start: number; last: number } | null {
  if (!Number.isFinite(min) || !Number.isFinite(max) || !(count >= 1) || !(max > min)) return null;
  return { size: Number(((max - min) / Math.floor(count)).toPrecision(12)), start: min, last: max };
}

/** The dataset's fields as the dashboard's calculated fields: dimensions, scoped to the dataset, under an id that says where they live. */
export function fieldsAsCalculated(datasetId: string, fields: readonly DatasetField[] | undefined): CalculatedField[] {
  return (fields ?? []).map((f) => ({ id: datasetFieldId(f.id), name: f.name, expression: fieldExpression(f), resultType: "dimension", datasetId }));
}

export type FieldCheck = { ok: true } | { ok: false; message: string };

/** Whether `field` can be saved on a dataset with these columns and these other names (its other fields and its measures). */
export function checkField(field: DatasetField, columns: readonly string[], otherNames: readonly string[]): FieldCheck {
  const name = field.name.trim();
  if (name === "") return { ok: false, message: "Name the field." };
  if (columns.includes(name)) return { ok: false, message: `The dataset already has a column called ${name}. Choose another name.` };
  if (otherNames.some((n) => n.trim().toLowerCase() === name.toLowerCase())) return { ok: false, message: `There is already a field or measure called ${name}.` };
  if (!columns.includes(field.source)) return { ok: false, message: `The dataset has no column called ${field.source}.` };
  if (field.kind === "bin") {
    if (!(field.size > 0) || !Number.isFinite(field.size)) return { ok: false, message: "The size of a bin has to be a number above 0." };
    if (field.start !== null && !Number.isFinite(field.start)) return { ok: false, message: "The start has to be a number." };
    return { ok: true };
  }
  const labels = field.groups.map((g) => g.label.trim());
  if (field.groups.length === 0) return { ok: false, message: "Add at least one group." };
  if (labels.some((l) => l === "")) return { ok: false, message: "Every group needs a name." };
  if (new Set(labels.map((l) => l.toLowerCase())).size !== labels.length) return { ok: false, message: "Two groups have the same name." };
  if (field.groups.some((g) => g.values.length === 0)) return { ok: false, message: "Every group needs at least one value." };
  const seen = new Set<string>();
  for (const g of field.groups) {
    for (const v of g.values) {
      if (seen.has(v)) return { ok: false, message: `“${v}” is in more than one group.` };
      seen.add(v);
    }
  }
  return { ok: true };
}

/** What a bin would give for some values: each bin with how many fall in it, in order, and how many values are empty. For the histogram in the dialog. */
export function binPreview(values: readonly unknown[], size: number, start: number | null, style: BinLabelStyle): { bins: { label: string; count: number }[]; blanks: number } {
  const numbers: number[] = [];
  let blanks = 0;
  for (const v of values) {
    const n = toNumber(v);
    if (n === null) blanks++;
    else numbers.push(n);
  }
  if (!(size > 0) || numbers.length === 0) return { bins: [], blanks };
  // Bins begin at 0 and run in steps of the size in both directions unless a start is given (as the BIN formula does), so negative values are covered.
  const origin = start ?? 0;
  const counts = new Map<string, number>();
  for (const n of numbers) {
    const label = binLabelFor(n, size, origin, style);
    if (label !== null) counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  const labels = [...counts.keys()];
  const keys = sequenceKeys(labels);
  const ordered = keys ? labels.map((label, i) => ({ label, key: keys[i] })).sort((a, b) => a.key - b.key).map((e) => e.label) : labels;
  return { bins: ordered.map((label) => ({ label, count: counts.get(label) ?? 0 })), blanks };
}

/** The values of a column in the order saved for it, any the list does not name after them in their own order. */
export function inSavedOrder(values: readonly string[], order: readonly string[] | undefined): string[] {
  if (!order || order.length === 0) return [...values];
  const rank = new Map(order.map((v, i) => [v, i]));
  return [...values].sort((a, b) => (rank.has(a) ? rank.get(a)! : Number.MAX_SAFE_INTEGER) - (rank.has(b) ? rank.get(b)! : Number.MAX_SAFE_INTEGER));
}

export type { DatasetBinField, DatasetGroupField };
