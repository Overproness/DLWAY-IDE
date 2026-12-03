import type { ColumnMeta, DatabaseRowsResult } from "./types";

/** Text a database driver hands over for a number column: plain digits with an optional sign and decimal point. Not exponent notation, hex, "Infinity" or
 *  anything else JavaScript's Number() would also accept — a MongoDB ObjectId like 65000000000000000000e10 is text, and must stay text. */
export function looksNumeric(value: string): boolean {
  return /^[+-]?(\d+(\.\d*)?|\.\d+)$/.test(value.trim());
}

/** A whole number too large for a JavaScript number to hold exactly (a BIGINT id): 9007199254740993 would come back as ...992. Such a value stays text. */
export function isUnsafeIntegerText(value: string): boolean {
  const text = value.trim();
  return /^[+-]?\d{16,}$/.test(text) && !Number.isSafeInteger(Number(text));
}

export function cellToStudioValue(value: unknown): string | number {
  if (typeof value === "number") return Number.isFinite(value) ? value : "";
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "string") {
    if (isUnsafeIntegerText(value) || !looksNumeric(value)) return value;
    const numeric = Number(value);
    return Number.isFinite(numeric) ? numeric : value;
  }
  if (typeof value === "boolean") return value ? "true" : "false";
  if (value instanceof Date) return value.toISOString();
  if (value == null) return "";
  return JSON.stringify(value);
}

export function inferColumnType(values: unknown[]): string {
  const nonEmpty = values.filter((value) => value !== null && value !== undefined && value !== "");
  if (nonEmpty.length === 0) return "unknown";
  // An integer too big to be held exactly is an identifier, not a quantity: it stays text rather than being rounded.
  if (nonEmpty.some((value) => (typeof value === "string" && isUnsafeIntegerText(value)) || (typeof value === "bigint" && (value > BigInt(Number.MAX_SAFE_INTEGER) || value < BigInt(Number.MIN_SAFE_INTEGER))))) return "string";
  if (nonEmpty.every((value) => typeof value === "number" || (typeof value === "string" ? looksNumeric(value) : !Number.isNaN(Number(value)) && String(value).trim() !== ""))) {
    return "float64";
  }
  if (nonEmpty.every((value) => value instanceof Date || !Number.isNaN(Date.parse(String(value))))) {
    return "datetime";
  }
  if (nonEmpty.every((value) => typeof value === "boolean")) return "boolean";
  return "string";
}

export function rowsFromRecords(
  records: Record<string, unknown>[],
  columns?: ColumnMeta[],
  rowCountEstimate?: number | null,
  offset = 0,
  limit = records.length,
): DatabaseRowsResult {
  const headers = columns?.length
    ? columns.map((column) => column.name)
    : Array.from(new Set(records.flatMap((record) => Object.keys(record))));
  const normalizedRows = records.map((record) => headers.map((header) => cellToStudioValue(record[header])));
  const normalizedRecords = normalizedRows.map((row) => {
    const normalized: Record<string, string | number> = {};
    headers.forEach((header, index) => {
      normalized[header] = row[index];
    });
    return normalized;
  });
  const inferredColumns = headers.map((header, index): ColumnMeta => {
    const provided = columns?.find((column) => column.name === header);
    return {
      name: header,
      type: provided?.type || inferColumnType(records.map((record) => record[header])),
      nullable: provided?.nullable,
      ordinal: provided?.ordinal ?? index + 1,
    };
  });
  const nextOffset = records.length >= limit ? offset + records.length : null;
  return {
    headers,
    rows: normalizedRows,
    records: normalizedRecords,
    columns: inferredColumns,
    rowCountEstimate,
    nextOffset,
  };
}
