export interface ParsedTable {
  headers: string[];
  rows: (string | number)[][];
}

export function parseJSONTable(text: string): ParsedTable {
  const parsed = JSON.parse(text);
  const source = Array.isArray(parsed)
    ? parsed
    : Object.values(parsed || {}).find((value) => Array.isArray(value)) || [parsed];
  const records = (source as unknown[]).filter(
    (value) => value && typeof value === "object" && !Array.isArray(value),
  ) as Record<string, unknown>[];
  const headers = Array.from(new Set(records.flatMap((record) => Object.keys(record))));
  const rows = records.map((record) =>
    headers.map((header) => {
      const value = record[header];
      if (typeof value === "number") return value;
      if (typeof value === "string") {
        const n = Number(value);
        return Number.isNaN(n) || value.trim() === "" ? value : n;
      }
      if (typeof value === "boolean") return value ? "true" : "false";
      if (value == null) return "";
      return JSON.stringify(value);
    }),
  );
  return { headers, rows };
}
