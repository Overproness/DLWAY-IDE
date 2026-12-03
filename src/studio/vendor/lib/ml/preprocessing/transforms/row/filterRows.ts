import type { Transform, DataFrame, TransformResult, CellValue, FilterCondition } from "../../types";
import { dfFilterRows } from "../../types";
import { registerTransform } from "../../registry";
import { dayInPrefixes, dayOfCell, dayOfIso } from "./filterDates";
import { evalLogic, parseFilterLogic } from "./filterLogic";

interface Params {
  conditions: FilterCondition[];
  logic: "AND" | "OR";
  /** Keep the rows that match (the default), or remove them. */
  action?: "keep" | "remove";
  /** How the conditions combine when all or any is not enough: `(1 AND 2) OR 3`, the numbers being the conditions in the order listed. Empty: use the setting above. */
  logicExpression?: string;
}
type State = object;

function isNumericValue(v: CellValue | undefined): boolean {
  return typeof v === "number" || (typeof v === "string" && v.trim() !== "" && !Number.isNaN(Number(v)));
}

const isBlank = (v: CellValue | undefined): boolean => v == null || v === "";

/** A number from a cell or a typed value; NaN for an empty one. Number("") is 0 in JavaScript, which made an empty cell pass "greater than -1" in the preview
 *  while the saved result (SQL) dropped it: an empty cell is neither greater nor smaller than anything. */
function numeric(v: CellValue | string | undefined): number {
  if (v == null || (typeof v === "string" && v.trim() === "")) return Number.NaN;
  return Number(v);
}

/** Whether `value` is one of the exact `values`: the same text, or — for a number column — the same number, so 1 matches "1.0". */
function inValueList(value: CellValue, values: string[]): boolean {
  if (values.includes(String(value))) return true;
  if (typeof value !== "number") return false;
  return values.some((v) => v.trim() !== "" && Number(v) === value);
}

/** How far from the average a number has to be to count as above or below it: a hair, in proportion to the average, so a column of equal numbers has no cell above its own
 *  average because of the last digit of a sum. The SQL and pandas twins use the same. */
export const AVERAGE_TOLERANCE = 1e-9;

/** The finite numbers of a column, as the conditions read them. */
function finiteNumbers(values: readonly CellValue[]): number[] {
  const out: number[] = [];
  for (const v of values) {
    const n = numeric(v);
    if (Number.isFinite(n)) out.push(n);
  }
  return out;
}

/** Whether a condition looks at the whole column rather than one cell at a time. */
export function isColumnCondition(cond: FilterCondition): boolean {
  return cond.operator === "top_n" || cond.operator === "bottom_n" || cond.operator === "above_average" || cond.operator === "below_average";
}

/** A condition as a test on one cell. The ones that compare a cell with the rest of its column (top 10, above average) are worked out from `values`, the column as the step
 *  receives it, once; the others look at the cell alone. */
export function resolveCondition(cond: FilterCondition, values: readonly CellValue[], columnIsDateTime = false): (value: CellValue) => boolean {
  if (cond.operator === "top_n" || cond.operator === "bottom_n") {
    const n = Math.floor(numeric(cond.value));
    const population = finiteNumbers(values).sort((a, b) => a - b);
    if (!(n >= 1) || population.length === 0) return () => false;
    const k = Math.min(n, population.length);
    if (cond.operator === "top_n") {
      const threshold = population[population.length - k];
      return (v) => {
        const x = numeric(v);
        return Number.isFinite(x) && x >= threshold;
      };
    }
    const threshold = population[k - 1];
    return (v) => {
      const x = numeric(v);
      return Number.isFinite(x) && x <= threshold;
    };
  }
  if (cond.operator === "above_average" || cond.operator === "below_average") {
    const population = finiteNumbers(values);
    if (population.length === 0) return () => false;
    let sum = 0;
    for (const x of population) sum += x;
    const mean = sum / population.length;
    const margin = AVERAGE_TOLERANCE * Math.max(1, Math.abs(mean));
    const above = cond.operator === "above_average";
    return (v) => {
      const x = numeric(v);
      return Number.isFinite(x) && (above ? x > mean + margin : x < mean - margin);
    };
  }
  return (v) => matchesCondition(v, cond, columnIsDateTime);
}

/** One cell against one condition. A date condition needs to know whether the column is a date column (its numbers are then moments); the ones that compare with the rest of
 *  the column are answered by `resolveCondition`, not here. */
export function matchesCondition(value: CellValue, cond: FilterCondition, columnIsDateTime = false): boolean {
  const raw = cond.value;
  switch (cond.operator) {
    case "eq":
      return isNumericValue(value) && isNumericValue(raw) ? Number(value) === Number(raw) : String(value ?? "") === (raw ?? "");
    case "neq":
      return isNumericValue(value) && isNumericValue(raw) ? Number(value) !== Number(raw) : String(value ?? "") !== (raw ?? "");
    case "gt":
      return numeric(value) > numeric(raw);
    case "lt":
      return numeric(value) < numeric(raw);
    case "gte":
      return numeric(value) >= numeric(raw);
    case "lte":
      return numeric(value) <= numeric(raw);
    case "contains":
      return String(value ?? "").toLowerCase().includes(String(raw ?? "").toLowerCase());
    case "not_contains":
      return !String(value ?? "").toLowerCase().includes(String(raw ?? "").toLowerCase());
    case "starts_with":
      return String(value ?? "").toLowerCase().startsWith(String(raw ?? "").toLowerCase());
    case "ends_with":
      return String(value ?? "").toLowerCase().endsWith(String(raw ?? "").toLowerCase());
    case "is_null":
      return value == null || value === "";
    case "is_not_null":
      return value != null && value !== "";
    case "in_list": {
      if (cond.values) return isBlank(value) ? !!cond.includeBlank : inValueList(value, cond.values);
      const list = (raw ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
      return list.includes(String(value ?? "").toLowerCase());
    }
    case "not_in_list": {
      // Blank cells are not "one of" anything, so they stay.
      if (cond.values) return isBlank(value) || !inValueList(value, cond.values);
      // Written as a comma-separated text, like "in list": the same words, so the two are each other's opposite.
      const list = (raw ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
      return isBlank(value) || !list.includes(String(value ?? "").toLowerCase());
    }
    case "between": {
      const n = numeric(value);
      return n >= numeric(raw) && n <= numeric(cond.valueTo);
    }
    case "date_before":
    case "date_after": {
      const day = dayOfCell(value, columnIsDateTime);
      const bound = dayOfIso(raw);
      if (day === null || bound === null) return false;
      return cond.operator === "date_before" ? day < bound : day > bound;
    }
    case "date_between": {
      const day = dayOfCell(value, columnIsDateTime);
      const from = dayOfIso(raw);
      const to = dayOfIso(cond.valueTo);
      return day !== null && from !== null && to !== null && day >= from && day <= to;
    }
    case "date_in": {
      if (isBlank(value)) return !!cond.includeBlank;
      const day = dayOfCell(value, columnIsDateTime);
      return day !== null && dayInPrefixes(day, cond.values ?? []);
    }
    case "top_n":
    case "bottom_n":
    case "above_average":
    case "below_average":
      return false; // needs the whole column: see resolveCondition
    default:
      return true;
  }
}

const filterRows: Transform<Params, State> = {
  id: "filter-rows",
  name: "Filter Rows",
  category: "row",
  priority: 9,
  description: "Keep or remove rows matching one or more conditions.",
  workerRequired: false,
  trainingOnly: false,
  paramsSchema: {
    properties: {
      conditions: { type: "conditions", label: "Conditions", default: [], required: true },
      logic: {
        type: "select",
        label: "Combine conditions",
        enum: ["AND", "OR"],
        options: [
          { value: "AND", label: "Match all of them", hint: "A row must meet every condition" },
          { value: "OR", label: "Match any of them", hint: "A row needs to meet one condition" },
        ],
        default: "AND",
      },
      logicExpression: { type: "string", label: "Or combine them like this (1 AND (2 OR 3), NOT 4)", default: "", advanced: true, description: "The numbers are the conditions in the order listed. Empty uses the choice above." },
      action: {
        type: "select",
        label: "Rows that match",
        enum: ["keep", "remove"],
        options: [
          { value: "keep", label: "Keep them" },
          { value: "remove", label: "Remove them" },
        ],
        default: "keep",
      },
    },
    required: ["conditions"],
  },

  validateParams(params: Params): string | null {
    if (!params.conditions?.length) return "Add at least one condition.";
    if (params.conditions.some((c) => !c.column)) return "Every condition needs a column.";
    if ((params.logicExpression ?? "").trim() !== "") {
      const parsed = parseFilterLogic(params.logicExpression!, params.conditions.length);
      if (!parsed.ok) return parsed.error;
    }
    return null;
  },

  fit(): State {
    return {};
  },

  transform(df: DataFrame, params: Params): TransformResult {
    const conditions = params.conditions ?? [];
    if (conditions.length === 0) return { df, diagnostics: ["No conditions, no rows filtered"] };
    const colByName = new Map(df.columns.map((c) => [c.name, c]));
    // Each condition becomes a test on one cell; the ones about the whole column (top 10, above average) are worked out once, over the rows the step receives.
    const tests = conditions.map((cond) => {
      const column = colByName.get(cond.column);
      return resolveCondition(cond, column?.values ?? [], column?.type === "datetime");
    });
    const logic = (params.logicExpression ?? "").trim() !== "" ? parseFilterLogic(params.logicExpression!, conditions.length) : null;
    if (logic && !logic.ok) return { df, diagnostics: [logic.error], assertionPassed: false };
    const mask: boolean[] = [];
    for (let i = 0; i < df.rowCount; i++) {
      const results = conditions.map((cond, k) => tests[k](colByName.get(cond.column)?.values[i] ?? null));
      const matched = logic?.ok ? evalLogic(logic.tree, results) : params.logic === "OR" ? results.some(Boolean) : results.every(Boolean);
      mask.push(params.action === "remove" ? !matched : matched);
    }
    const out = dfFilterRows(df, mask);
    return { df: out, diagnostics: [params.action === "remove" ? `Removed ${df.rowCount - out.rowCount} of ${df.rowCount} rows` : `Kept ${out.rowCount} of ${df.rowCount} rows`] };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },
};

registerTransform(filterRows);
export { filterRows };
