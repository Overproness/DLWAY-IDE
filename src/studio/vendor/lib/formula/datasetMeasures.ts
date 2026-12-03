// Measures saved on a dataset, and the starting points offered when writing one.
//
// A measure on a dataset is a formula like `Churn Rate = DIVIDE(COUNTIF([Churn] = "Yes"), COUNTROWS())`. Dashboards read the dataset's measures as calculated
// fields (so every chart machinery that already works for a dashboard's own measures works for them), under an id that says where they live.

import { calculatedFieldColumnId, compileMeasures, expressionFieldNames, isMeasureExpression, parseExpression } from "@/lib/formula/engine";
import type { CalculatedField } from "@/components/studio/dashboard/types";
import type { Dataset, DatasetMeasure } from "@/lib/dataHub/model/types";
import type { ColumnFormatSpec } from "@/lib/ml/preprocessing/columnFormat";
import { validateFormula } from "./validate";

const PREFIX = "dataset-measure:";

export const datasetMeasureFieldId = (measureId: string): string => `${PREFIX}${measureId}`;
export const isDatasetMeasureFieldId = (id: string): boolean => id.startsWith(PREFIX);
export const measureIdOf = (fieldId: string): string => fieldId.slice(PREFIX.length);

export const createMeasureId = (): string => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `measure-${Date.now()}-${Math.random().toString(36).slice(2)}`);

/** The dataset's measures as the dashboard's calculated fields, scoped to the dataset. */
export function measuresAsFields(datasetId: string, measures: readonly DatasetMeasure[] | undefined): CalculatedField[] {
  return (measures ?? []).map((m) => ({ id: datasetMeasureFieldId(m.id), name: m.name, expression: m.expression, resultType: "measure", datasetId }));
}

/** What a right-click on one field offers: the measures worth writing for it, already written. `column` ones give a value for each row (a running total, a rank), so they are
 *  made as a calculated field on the dashboard; the others summarise rows and are measures that can be kept on the dataset. */
export interface FieldQuickMeasure {
  id: string;
  label: string;
  name: string;
  expression: string;
  /** A formula over whole columns (a measure) or a value for each row (a calculated field). */
  shape: "measure" | "column";
}

export function quickMeasuresForField(field: { name: string; type: "dimension" | "measure" }): FieldQuickMeasure[] {
  const f = ref(field.name);
  if (field.type === "dimension") {
    return [{ id: "distinct", label: "Count of different values", name: `Distinct ${field.name}`, expression: `DISTINCTCOUNT(${f})`, shape: "measure" }];
  }
  return [
    { id: "percent-of-total", label: "Percent of total", name: `${field.name} % of total`, expression: `DIVIDE(SUM(${f}), CALCULATE(SUM(${f}), ALL()))`, shape: "measure" },
    { id: "average", label: "Average per category", name: `Average ${field.name}`, expression: `AVG(${f})`, shape: "measure" },
    { id: "total", label: "Total", name: `Total ${field.name}`, expression: `SUM(${f})`, shape: "measure" },
    { id: "above-average", label: "Rows above the average", name: `${field.name} above average`, expression: `CALCULATE(COUNTROWS(), ${f} > CALCULATE(AVG(${f}), ALL()))`, shape: "measure" },
    { id: "running-total", label: "Running total", name: `${field.name} running total`, expression: `RUNNINGTOTAL(${f})`, shape: "column" },
    { id: "difference-from-previous", label: "Difference from previous", name: `${field.name} change`, expression: `${f} - PREVIOUS(${f})`, shape: "column" },
    { id: "rank", label: "Rank", name: `${field.name} rank`, expression: `RANK(${f})`, shape: "column" },
  ];
}

export type MeasureCheck = { ok: true } | { ok: false; message: string };

/** Whether `expression` can be saved as a measure named `name` on a dataset with these columns and these other measures. */
export function checkMeasure(name: string, expression: string, columns: readonly string[], others: readonly Pick<DatasetMeasure, "id" | "name" | "expression">[] = [], ownId?: string): MeasureCheck {
  const trimmed = name.trim();
  if (trimmed === "") return { ok: false, message: "Name the measure." };
  if (columns.includes(trimmed)) return { ok: false, message: `The dataset already has a column called ${trimmed}. Choose another name.` };
  if (others.some((m) => m.id !== ownId && m.name.trim().toLowerCase() === trimmed.toLowerCase())) return { ok: false, message: `There is already a measure called ${trimmed}.` };
  if (expression.trim() === "") return { ok: false, message: "Write the formula." };
  // Other measures may be named in the formula, so they count as columns for the check.
  const known = [...columns, ...others.filter((m) => m.id !== ownId).map((m) => m.name)];
  const problems = validateFormula(expression, known).filter((i) => i.level === "error");
  if (problems.length > 0) return { ok: false, message: problems[0].message };
  let ast;
  try {
    ast = parseExpression(expression);
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : String(e) };
  }
  const names = new Set(others.filter((m) => m.id !== ownId).map((m) => m.name));
  if (!isMeasureExpression(ast, names)) return { ok: false, message: "This formula gives a value for each row, so it is a calculated column, not a measure. A measure summarises rows: SUM([x]), COUNTIF([y] = \"z\"), or other measures." };
  const own = ownId ?? "new";
  const everyone: CalculatedField[] = [...others.filter((m) => m.id !== ownId), { id: own, name: trimmed, expression }].map((m) => ({ id: m.id, name: m.name, expression: m.expression, resultType: "measure" as const, datasetId: "" }));
  if (!compileMeasures(everyone).byId.has(calculatedFieldColumnId(own))) return { ok: false, message: "This measure refers to itself, directly or through another measure." };
  return { ok: true };
}

/** The columns and measures a measure's formula reads that are not in the dataset any more. */
export function missingFor(measure: Pick<DatasetMeasure, "expression">, columns: readonly string[], measureNames: readonly string[]): string[] {
  const known = new Set([...columns, ...measureNames]);
  return expressionFieldNames(measure.expression).filter((n) => !known.has(n));
}

const DRAWN_KINDS = new Set(["number", "currency", "percentage", "scientific"]);

/** The format a chart uses for its numbers when it names none, from where a format can come: the measure's own, else the column's on the dataset. The first
 *  number field of the chart decides, since one chart has one number format. Null when nothing sets one. (A format set on the chart itself comes before
 *  both, and is applied by the chart.) */
export function defaultFormatFor(
  fields: readonly { id: string; name: string; type: string; format?: ColumnFormatSpec }[],
  dataset: Pick<Dataset, "measures"> | undefined,
  columnFormats: Record<string, ColumnFormatSpec> | undefined,
): ColumnFormatSpec | null {
  const first = fields.find((f) => f.type === "measure");
  if (!first) return null;
  // A format set on the field itself, in the Values well, comes before the measure's and the column's.
  if (first.format && DRAWN_KINDS.has(first.format.kind)) return first.format;
  const calcPrefix = "__calc_";
  const fieldId = first.id.startsWith(calcPrefix) ? first.id.slice(calcPrefix.length) : first.id;
  if (isDatasetMeasureFieldId(fieldId)) {
    const own = dataset?.measures?.find((m) => m.id === measureIdOf(fieldId))?.format;
    return own && DRAWN_KINDS.has(own.kind) ? own : null;
  }
  const column = columnFormats?.[first.name];
  return column && DRAWN_KINDS.has(column.kind) ? column : null;
}

export interface QuickMeasure {
  id: string;
  label: string;
  /** What it gives, in a sentence. */
  summary: string;
  /** The fields it needs, by kind. */
  needs: ("number" | "any" | "text")[];
  /** The name to start from and the formula, written from the fields chosen. */
  build: (fields: string[]) => { name: string; expression: string };
}

const ref = (name: string): string => `[${name}]`;

/** Starting points for the measures people write most. They write the formula for you; you can change it before saving. */
export const QUICK_MEASURES: readonly QuickMeasure[] = [
  { id: "count", label: "Number of rows", summary: "How many rows there are in each bar.", needs: [], build: () => ({ name: "Number of rows", expression: "COUNTROWS()" }) },
  { id: "distinct", label: "Different values of a field", summary: "How many different values a field has, such as customers counted once.", needs: ["any"], build: ([f]) => ({ name: `Distinct ${f}`, expression: `DISTINCTCOUNT(${ref(f)})` }) },
  { id: "average", label: "Average of a number", summary: "The average of a number field in each bar.", needs: ["number"], build: ([f]) => ({ name: `Average ${f}`, expression: `AVG(${ref(f)})` }) },
  { id: "total", label: "Total of a number", summary: "The total of a number field in each bar.", needs: ["number"], build: ([f]) => ({ name: `Total ${f}`, expression: `SUM(${ref(f)})` }) },
  { id: "percent-of-total", label: "Percent of total", summary: "Each bar's total as a share of the total of the whole table.", needs: ["number"], build: ([f]) => ({ name: `${f} % of total`, expression: `DIVIDE(SUM(${ref(f)}), CALCULATE(SUM(${ref(f)}), ALL()))` }) },
  { id: "rate", label: "Share of rows that are one value", summary: "How many rows have a field equal to a value, out of all rows: a churn rate.", needs: ["any"], build: ([f]) => ({ name: `${f} rate`, expression: `DIVIDE(COUNTIF(${ref(f)} = "Yes"), COUNTROWS())` }) },
  { id: "ratio", label: "One total divided by another", summary: "The total of one number field divided by the total of another.", needs: ["number", "number"], build: ([a, b]) => ({ name: `${a} per ${b}`, expression: `DIVIDE(SUM(${ref(a)}), SUM(${ref(b)}))` }) },
  { id: "difference", label: "Difference between two totals", summary: "The total of one number field minus the total of another.", needs: ["number", "number"], build: ([a, b]) => ({ name: `${a} minus ${b}`, expression: `SUM(${ref(a)}) - SUM(${ref(b)})` }) },
  { id: "above-average", label: "Rows above the average", summary: "How many rows have a number above the average of the whole table.", needs: ["number"], build: ([f]) => ({ name: `${f} above average`, expression: `CALCULATE(COUNTROWS(), ${ref(f)} > CALCULATE(AVG(${ref(f)}), ALL()))` }) },
];
