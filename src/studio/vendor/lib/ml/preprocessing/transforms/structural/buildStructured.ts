// The other way from Parse JSON / XML: write the rows of a table as JSON or XML text. One record for each row ({"id":1,"name":"Ann"} or <row><id>1</id>…</row>), or
// one document for the whole table (an array, or a root element holding a row element for each). With a group-by, each group's rows become one list inside one cell:
// a nested table, held as text, that Parse JSON / XML opens again. This is how a table is handed to a service that expects JSON, or a list is kept in a cell.

import type { CellValue, Column, DataFrame, TransformResult } from "../../types";
import { statelessTool } from "../wrangle/wrangleTools";

type Params = Record<string, unknown>;

const text = (v: unknown, fallback = ""): string => (typeof v === "string" ? v : v === undefined || v === null ? fallback : String(v));
const names = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x !== "") : []);

const escapeXml = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
/** A column name as an XML element name: letters, digits, dots, hyphens and underscores, not starting with a digit. */
export const xmlName = (name: string): string => {
  const cleaned = name.trim().replace(/[^\p{L}\p{N}._-]+/gu, "_").replace(/^[^\p{L}_]+/u, "_");
  return cleaned === "" ? "_" : cleaned;
};

/** A cell as JSON: a number or a true/false as itself, an empty cell as null, anything else as text. JSON text in a "json" column is kept as JSON, not quoted again. */
function jsonCell(value: CellValue, column: Column): unknown {
  if (value === null || value === undefined) return null;
  if (column.type === "json" && typeof value === "string") {
    try {
      return JSON.parse(value);
    } catch {
      return value;
    }
  }
  return value;
}

const xmlRow = (rowName: string, cols: Column[], row: number, indent: string): string =>
  `${indent}<${xmlName(rowName)}>${cols.map((c) => `<${xmlName(c.name)}>${c.values[row] === null || c.values[row] === undefined ? "" : escapeXml(String(c.values[row]))}</${xmlName(c.name)}>`).join("")}</${xmlName(rowName)}>`;

export const buildStructured = statelessTool({
  id: "build-structured",
  name: "Build JSON / XML from columns",
  category: "structural",
  description: "Write the rows of a table as JSON or XML text: a record in a new column for every row, one document for the whole table, or one list per group kept in a cell.",
  paramsSchema: {
    properties: {
      format: {
        type: "select",
        label: "Write",
        enum: ["json", "xml"],
        options: [{ value: "json", label: "JSON" }, { value: "xml", label: "XML" }],
        default: "json",
      },
      columns: { type: "multiselect", label: "Columns to write (empty = all)", default: [], columnRole: "input" },
      scope: {
        type: "select",
        label: "Make",
        enum: ["row", "table", "group"],
        options: [
          { value: "row", label: "A record for every row", hint: "A new column; the table keeps its rows" },
          { value: "table", label: "One document for the whole table", hint: "A single cell holding every row" },
          { value: "group", label: "One list for each group", hint: "One row for each group; the list of its rows is in a cell" },
        ],
        default: "row",
      },
      groupBy: { type: "multiselect", label: "Group by", default: [], columnRole: "input", visibleWhen: { field: "scope", in: ["group"] } },
      outputName: { type: "string", label: "New column name", default: "json", allowNewColumn: true },
      rootName: { type: "string", label: "XML root element", default: "rows", advanced: true, visibleWhen: { field: "format", in: ["xml"] } },
      rowName: { type: "string", label: "XML element for a row", default: "row", advanced: true, visibleWhen: { field: "format", in: ["xml"] } },
      pretty: { type: "boolean", label: "Indent the document", default: false, advanced: true },
    },
    required: ["format"],
  },
  validateParams: (p: { outputName?: unknown; scope?: unknown; groupBy?: unknown }) => {
    if (text(p.outputName).trim() === "") return "Name the new column.";
    if (text(p.scope) === "group" && names(p.groupBy).length === 0) return "Pick the columns that say which rows go together.";
    return null;
  },
  transform: (df: DataFrame, p: Params): TransformResult => {
    const format = text(p.format, "json") === "xml" ? "xml" : "json";
    const scope = text(p.scope, "row");
    const chosen = names(p.columns);
    const cols = (chosen.length ? chosen.map((n) => df.columns.find((c) => c.name === n)) : df.columns).filter((c): c is Column => !!c);
    const outputName = text(p.outputName, format === "xml" ? "xml" : "json").trim() || (format === "xml" ? "xml" : "json");
    const rootName = text(p.rootName, "rows") || "rows";
    const rowName = text(p.rowName, "row") || "row";
    const pretty = p.pretty === true;
    const record = (row: number): Record<string, unknown> => Object.fromEntries(cols.map((c) => [c.name, jsonCell(c.values[row] ?? null, c)]));
    const document = (rows: number[]): string => {
      if (format === "json") return JSON.stringify(rows.map(record), null, pretty ? 2 : undefined);
      const inner = rows.map((r) => xmlRow(rowName, cols, r, pretty ? "  " : "")).join(pretty ? "\n" : "");
      return `<${xmlName(rootName)}>${pretty ? "\n" : ""}${inner}${pretty ? "\n" : ""}</${xmlName(rootName)}>`;
    };
    const textColumn = (values: CellValue[]): Column => ({ name: outputName, type: format === "json" ? "json" : "string", values });
    if (scope === "table") {
      return { df: { columns: [textColumn([document(Array.from({ length: df.rowCount }, (_, i) => i))])], rowCount: 1 }, diagnostics: [`Wrote ${df.rowCount} rows as one ${format.toUpperCase()} document`] };
    }
    if (scope === "group") {
      const keys = names(p.groupBy).map((n) => df.columns.find((c) => c.name === n)).filter((c): c is Column => !!c);
      const groups = new Map<string, number[]>();
      for (let i = 0; i < df.rowCount; i++) {
        const key = JSON.stringify(keys.map((c) => c.values[i] ?? null));
        const bucket = groups.get(key);
        if (bucket) bucket.push(i);
        else groups.set(key, [i]);
      }
      const members = [...groups.values()];
      const keyOut: Column[] = keys.map((c) => ({ name: c.name, type: c.type, values: members.map((rows) => c.values[rows[0]] ?? null) }));
      // The columns that are the key are not repeated inside the list unless they were asked for by name.
      const inner = chosen.length ? cols : cols.filter((c) => !keys.includes(c));
      const innerCols = inner;
      const listOf = (rows: number[]): string => {
        if (format === "json") return JSON.stringify(rows.map((r) => Object.fromEntries(innerCols.map((c) => [c.name, jsonCell(c.values[r] ?? null, c)]))), null, pretty ? 2 : undefined);
        return `<${xmlName(rootName)}>${rows.map((r) => xmlRow(rowName, innerCols, r, "")).join("")}</${xmlName(rootName)}>`;
      };
      return { df: { columns: [...keyOut, textColumn(members.map(listOf))], rowCount: members.length }, diagnostics: [`Wrote ${members.length} group${members.length === 1 ? "" : "s"} of rows as ${format.toUpperCase()} lists`] };
    }
    const values: CellValue[] = Array.from({ length: df.rowCount }, (_, r) =>
      format === "json" ? JSON.stringify(record(r), null, pretty ? 2 : undefined) : xmlRow(rowName, cols, r, ""),
    );
    return { df: { ...df, columns: [...df.columns.filter((c) => c.name !== outputName), textColumn(values)] }, diagnostics: [`Wrote ${df.rowCount} ${format.toUpperCase()} record${df.rowCount === 1 ? "" : "s"} into "${outputName}"`] };
  },
});
