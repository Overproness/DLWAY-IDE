import * as XLSX from "xlsx";
import type { DataHubCell } from "../types";

export interface ParsedWorkbookSheet {
  headers: string[];
  rows: DataHubCell[][];
  sheetNames: string[];
  activeSheet: string;
}

function coerceCell(value: unknown): DataHubCell {
  if (typeof value === "number") return value;
  if (typeof value === "boolean") return value ? "true" : "false";
  if (value instanceof Date) return value.toISOString();
  if (value == null) return "";
  return String(value);
}

/** Parses one sheet of an Excel workbook (.xlsx/.xls/.xlsm). Defaults to the first sheet. */
export function parseXlsx(buffer: ArrayBuffer, sheetName?: string): ParsedWorkbookSheet {
  const workbook = XLSX.read(buffer, { type: "array", cellDates: true });
  const activeSheet =
    sheetName && workbook.SheetNames.includes(sheetName) ? sheetName : workbook.SheetNames[0];
  if (!activeSheet) {
    return { headers: [], rows: [], sheetNames: workbook.SheetNames, activeSheet: "" };
  }
  const sheet = workbook.Sheets[activeSheet];
  const grid = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, raw: true, defval: "" });
  const [headerRow, ...dataRows] = grid;
  const headers = (headerRow ?? []).map((h) => String(h ?? "").trim() || "column");
  const rows = dataRows.map((row) => headers.map((_, i) => coerceCell(row[i])));
  return { headers, rows, sheetNames: workbook.SheetNames, activeSheet };
}
