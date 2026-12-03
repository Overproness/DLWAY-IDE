// Remember where each row came from: the file it was read from and its line in that file, as columns, so a value that looks wrong later can be traced to its place in the source.
// Put it first in a recipe: the row numbers are those of the table as the step receives it (the first data row is row 2 of a file with a header, the way a spreadsheet counts), and
// every step after it that keeps rows keeps these columns with them.

import type { DataFrame, TransformResult } from "../../types";
import { statelessTool } from "../wrangle/wrangleTools";

type Params = Record<string, unknown>;
const text = (v: unknown, fallback = ""): string => (typeof v === "string" ? v : v === undefined || v === null ? fallback : String(v));

export const addRowOrigin = statelessTool({
  id: "add-row-origin",
  name: "Add the source file and line of each row",
  category: "row",
  description: "Add columns that say which file each row was read from and which line of it, so a value can be traced back to its place in the source. Put it first in a recipe.",
  paramsSchema: {
    properties: {
      source: { type: "string", label: "File (or source) name to write in every row", default: "" },
      fileColumn: { type: "string", label: "Column for the file", default: "_source_file", allowNewColumn: true },
      lineColumn: { type: "string", label: "Column for the line", default: "_source_line", allowNewColumn: true },
      firstLine: { type: "number", label: "Line number of the first row", default: 2, minimum: 0, description: "2 for a file with a header line, the way a spreadsheet numbers it; 1 for a file without one." },
    },
    required: [],
  },
  validateParams: (p: { fileColumn?: unknown; lineColumn?: unknown }) => (text(p.fileColumn).trim() === "" && text(p.lineColumn).trim() === "" ? "Name at least one of the two new columns." : null),
  transform: (df: DataFrame, p: Params): TransformResult => {
    const fileName = text(p.fileColumn, "_source_file").trim();
    const lineName = text(p.lineColumn, "_source_line").trim();
    const source = text(p.source).trim();
    const first = typeof p.firstLine === "number" ? p.firstLine : 2;
    const kept = df.columns.filter((c) => c.name !== fileName && c.name !== lineName);
    const added = [
      ...(fileName ? [{ name: fileName, type: "string" as const, values: Array.from({ length: df.rowCount }, () => (source === "" ? null : source)) }] : []),
      ...(lineName ? [{ name: lineName, type: "int64" as const, values: Array.from({ length: df.rowCount }, (_, i) => first + i) }] : []),
    ];
    return { df: { ...df, columns: [...kept, ...added] }, diagnostics: [`Added ${added.map((c) => c.name).join(" and ")}`] };
  },
});
