// Cells that cannot be read as what their column is meant to hold: "abc" in a column of numbers, "30 February" in a column of dates, "maybe" in a yes/no column. Power Query calls these
// errors and gives Remove errors and Replace errors; here a cell is an error when it has something in it that does not read as the kind of value the step is told to expect. An
// empty cell is not an error (it is empty, and Remove empty / Fill deal with it).

import type { CellValue, Column, DataFrame, Transform, TransformResult } from "../../types";
import { registerTransform } from "../../registry";
import { dfFilterRows } from "../../types";
import { parseBooleanLike } from "../../booleanWords";
import { readsAs, type ErrorKind } from "../../readsAs";

export { readsAs, type ErrorKind };

const KIND_OPTIONS = [
  { value: "number", label: "A number", hint: "1,200 or 3.5 read as numbers; text such as abc does not" },
  { value: "date", label: "A date", hint: "2021-03-05, 3/5/2021 or March 5, 2021; 30 February does not" },
  { value: "boolean", label: "True or false", hint: "Yes/No, Y/N, true/false, on/off, 1/0" },
];

const names = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === "string" && v !== "") : []);

const kindOf = (value: unknown): ErrorKind => (value === "date" || value === "boolean" ? value : "number");

/** The rows (by position) that have an error in any of these columns, and how many cells are errors. */
function findErrors(df: DataFrame, columns: string[], kind: ErrorKind): { rowHasError: boolean[]; cells: number; found: Column[] } {
  const found = columns.map((n) => df.columns.find((c) => c.name === n)).filter((c): c is Column => !!c);
  const rowHasError = new Array<boolean>(df.rowCount).fill(false);
  let cells = 0;
  for (const column of found) {
    for (let i = 0; i < df.rowCount; i++) {
      if (!readsAs(column.values[i], kind, column.type === "datetime")) {
        rowHasError[i] = true;
        cells++;
      }
    }
  }
  return { rowHasError, cells, found };
}

const SHARED: Transform["paramsSchema"]["properties"] = {
  columns: { type: "multiselect", label: "Columns to check", default: [], columnRole: "input", required: true },
  as: { type: "select", label: "Each cell should be", enum: ["number", "date", "boolean"], options: KIND_OPTIONS, default: "number" },
};

function stateless(def: { id: string; name: string; category: Transform["category"]; description: string; properties: Transform["paramsSchema"]["properties"]; required: string[]; validate?: (p: Record<string, unknown>) => string | null; run: (df: DataFrame, p: Record<string, unknown>) => TransformResult }): Transform<Record<string, unknown>, Record<string, never>> {
  const t: Transform<Record<string, unknown>, Record<string, never>> = {
    id: def.id,
    name: def.name,
    category: def.category,
    priority: 6,
    description: def.description,
    workerRequired: false,
    trainingOnly: false,
    paramsSchema: { properties: def.properties, required: def.required },
    validateParams: (params) => (names(params.columns).length === 0 ? "Pick the columns to check." : (def.validate?.(params) ?? null)),
    fit: () => ({}) as Record<string, never>,
    transform: (df, params) => def.run(df, params),
    fitTransform(df, params) {
      return { result: this.transform(df, params, {} as Record<string, never>), state: {} as Record<string, never> };
    },
  };
  registerTransform(t);
  return t;
}

export const removeErrors = stateless({
  id: "remove-errors",
  name: "Remove errors",
  category: "cleaning",
  description: "Remove the rows that have, in the columns you choose, a cell that does not read as a number, a date or a true/false (such as abc in a column of numbers). Empty cells are not errors.",
  properties: SHARED,
  required: ["columns"],
  run: (df, p) => {
    const { rowHasError, cells, found } = findErrors(df, names(p.columns), kindOf(p.as));
    const out = dfFilterRows(df, rowHasError.map((bad) => !bad));
    const removed = df.rowCount - out.rowCount;
    const missing = names(p.columns).filter((n) => !found.some((c) => c.name === n));
    return { df: out, diagnostics: [`Removed ${removed} row${removed === 1 ? "" : "s"} with ${cells} error cell${cells === 1 ? "" : "s"}`, ...(missing.length > 0 ? [`Not found, left out: ${missing.join(", ")}`] : [])] };
  },
});

export const replaceErrors = stateless({
  id: "replace-errors",
  name: "Replace errors",
  category: "cleaning",
  description: "Put a value in place of every cell, in the columns you choose, that does not read as a number, a date or a true/false (such as abc in a column of numbers). Leave the value empty to empty those cells.",
  properties: { ...SHARED, replaceWith: { type: "string", label: "Replace with", default: "", description: "Leave empty to leave the cell empty." } },
  required: ["columns"],
  run: (df, p) => {
    const kind = kindOf(p.as);
    const wanted = new Set(names(p.columns));
    const replacement = typeof p.replaceWith === "string" ? p.replaceWith : p.replaceWith === undefined || p.replaceWith === null ? "" : String(p.replaceWith);
    // A number typed for a column of numbers is kept as a number.
    const value: CellValue = replacement === "" ? null : kind === "number" && Number.isFinite(Number(replacement)) ? Number(replacement) : kind === "boolean" && parseBooleanLike(replacement) !== null && /^(true|false)$/i.test(replacement.trim()) ? replacement.trim().toLowerCase() === "true" : replacement;
    let cells = 0;
    const columns = df.columns.map((column) => {
      if (!wanted.has(column.name)) return column;
      const values = column.values.map((v) => {
        if (readsAs(v, kind, column.type === "datetime")) return v;
        cells++;
        return value;
      });
      return { ...column, values };
    });
    return { df: { ...df, columns }, diagnostics: [`Replaced ${cells} error cell${cells === 1 ? "" : "s"}`] };
  },
});
