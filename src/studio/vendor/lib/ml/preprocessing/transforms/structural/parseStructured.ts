// Parse JSON or XML kept in a text column (Power Query's Parse > JSON / XML, KNIME's JSON to Table / XML to Table): the nested fields become columns, an array becomes rows or numbered columns, and a JSONPath or XPath picks the part to read.

import type { CellValue, Column, ColumnType, DataFrame, Transform, TransformResult } from "../../types";
import { registerTransform } from "../../registry";
import { expandRecords, jsonPath, parseXml, xpath } from "../../../../dataHub/import/semiStructured";

type Params = Record<string, unknown>;
type State = Record<string, never>;

const text = (v: unknown, fallback = ""): string => (typeof v === "string" ? v : v === undefined || v === null ? fallback : String(v));
const first = (v: unknown): string => (Array.isArray(v) ? text(v[0]) : text(v));

const parseStructured: Transform<Params, State> = {
  id: "parse-structured",
  name: "Parse JSON / XML",
  category: "structural",
  priority: 9,
  description: "Read the JSON or XML in a text column into columns: nested fields side by side, an array as rows or numbered columns, a JSONPath or XPath to pick the part to read.",
  workerRequired: false,
  trainingOnly: false,
  paramsSchema: {
    properties: {
      column: { type: "columns", label: "Column that holds the text", columnRole: "input", minColumns: 1, maxColumns: 1 },
      format: { type: "select", label: "It is", enum: ["auto", "json", "xml"], default: "auto", options: [{ value: "auto", label: "Work it out" }, { value: "json", label: "JSON" }, { value: "xml", label: "XML" }] },
      path: { type: "string", label: "Only this part (a path such as $.lines[?(@.qty>2)] or //line; empty for all of it)", default: "" },
      arrays: { type: "select", label: "An array becomes", enum: ["rows", "columns", "json"], default: "rows", options: [{ value: "rows", label: "A row for each element" }, { value: "columns", label: "Numbered columns (items.0, items.1)" }, { value: "json", label: "Text, as it is" }] },
      keepEmpty: { type: "boolean", label: "A record with an empty array still gives a row", default: true },
      depth: { type: "number", label: "Open objects this many levels (0 = all)", default: 0 },
      separator: { type: "string", label: "Joins the names of nested fields", default: "." },
      keepOriginal: { type: "boolean", label: "Keep the text column", default: false },
      onFailure: { type: "select", label: "Text that cannot be read", enum: ["null", "error"], default: "null", options: [{ value: "null", label: "Gives empty columns" }, { value: "error", label: "Stops the run" }] },
    },
    required: ["column"],
  },
  validateParams: (p) => (first(p.column) ? null : "Pick the column that holds the JSON or XML."),
  fit: () => ({}) as State,
  transform(df: DataFrame, p: Params): TransformResult {
    const source = df.columns.find((c) => c.name === first(p.column));
    if (!source) throw new Error(`There is no column "${first(p.column)}".`);
    const format = text(p.format, "auto");
    const diagnostics: string[] = [];
    let failed = 0;
    // Each row's records, expanded on their own, then lined up under the union of the columns they make.
    const expanded: { row: number; frame: DataFrame }[] = [];
    source.values.forEach((cell, row) => {
      if (cell === null || cell === undefined || String(cell).trim() === "") {
        expanded.push({ row, frame: { rowCount: 0, columns: [] } });
        return;
      }
      const raw = String(cell).trim();
      const kind = format === "auto" ? (raw.startsWith("<") ? "xml" : "json") : format;
      try {
        let records: unknown[];
        if (kind === "xml") {
          const doc = parseXml(raw);
          // The root element is the record; with an XPath, every element it selects is one.
          const rootKeys = typeof doc === "object" && doc !== null ? Object.keys(doc) : [];
          records = text(p.path) ? xpath(doc, text(p.path)) : rootKeys.length === 1 ? [(doc as Record<string, unknown>)[rootKeys[0]]] : [doc];
        } else {
          const doc = JSON.parse(raw);
          // An array is its records; an object is one record. A JSONPath picks parts out of either.
          records = text(p.path) ? jsonPath(doc, text(p.path)) : Array.isArray(doc) ? doc : [doc];
        }
        expanded.push({ row, frame: expandRecords(records, { arrays: text(p.arrays, "rows") as "rows" | "columns" | "json", keepEmptyArrays: p.keepEmpty !== false, depth: Number(p.depth) > 0 ? Number(p.depth) : undefined, separator: text(p.separator, ".") || "." }) });
      } catch (e) {
        failed++;
        if (text(p.onFailure, "null") === "error") throw new Error(`Row ${row + 1}: ${(e as Error).message}`);
        expanded.push({ row, frame: { rowCount: 0, columns: [] } });
      }
    });
    const names: string[] = [];
    for (const e of expanded) for (const c of e.frame.columns) if (!names.includes(c.name)) names.push(c.name);
    // A row whose text gave nothing still has a row, with the new columns empty.
    const sourceIndex: number[] = [];
    const rowsOf: { part: (typeof expanded)[number]; at: number | null }[] = [];
    for (const e of expanded) {
      if (e.frame.rowCount === 0) {
        sourceIndex.push(e.row);
        rowsOf.push({ part: e, at: null });
      } else
        for (let k = 0; k < e.frame.rowCount; k++) {
          sourceIndex.push(e.row);
          rowsOf.push({ part: e, at: k });
        }
    }
    const prefix = first(p.column);
    const newColumns: Column[] = names.map((n) => {
      const values: CellValue[] = rowsOf.map(({ part, at }) => (at === null ? null : (part.frame.columns.find((c) => c.name === n)?.values[at] ?? null)));
      const present = values.filter((v) => v !== null);
      const type: ColumnType = present.length && present.every((v) => typeof v === "number") ? (present.every((v) => Number.isInteger(v)) ? "int64" : "float64") : present.length && present.every((v) => typeof v === "boolean") ? "boolean" : "string";
      return { name: `${prefix}.${n}`, type, values };
    });
    const kept = df.columns.filter((c) => c.name !== prefix || p.keepOriginal === true).map((c) => ({ ...c, values: sourceIndex.map((i) => c.values[i]) }));
    if (failed > 0) diagnostics.push(`${failed} value${failed === 1 ? "" : "s"} could not be read (left empty)`);
    diagnostics.push(`${newColumns.length} new column${newColumns.length === 1 ? "" : "s"}, ${rowsOf.length} row${rowsOf.length === 1 ? "" : "s"}`);
    return { df: { rowCount: rowsOf.length, columns: [...kept, ...newColumns] }, diagnostics, assertionPassed: failed === 0 || text(p.onFailure, "null") !== "error" };
  },
  fitTransform(df, params) {
    return { result: this.transform(df, params, {} as State), state: {} as State };
  },
  describeFit: () => "Reads JSON or XML in a text column into columns",
};

registerTransform(parseStructured);
export { parseStructured };
