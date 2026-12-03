import { XMLParser } from "fast-xml-parser";
import type { DataHubCell } from "../types";

export interface ParsedTable {
  headers: string[];
  rows: DataHubCell[][];
  recordPath?: string;
}

function coerceValue(value: unknown): DataHubCell {
  if (typeof value === "number") return value;
  if (typeof value === "string") {
    const n = Number(value);
    return value.trim() !== "" && !Number.isNaN(n) ? n : value;
  }
  if (typeof value === "boolean") return value ? "true" : "false";
  if (value == null) return "";
  return JSON.stringify(value);
}

interface RecordCandidate {
  path: string[];
  records: Record<string, unknown>[];
}

/** Finds the array of plain objects with the most elements anywhere in the parsed tree — the record set for tabular flattening. */
function findRecordArray(node: unknown, path: string[] = []): RecordCandidate | null {
  if (Array.isArray(node)) {
    const objectItems = node.filter(
      (item) => item && typeof item === "object" && !Array.isArray(item),
    ) as Record<string, unknown>[];
    if (objectItems.length === node.length && objectItems.length > 0) {
      return { path, records: objectItems };
    }
    return null;
  }
  if (node && typeof node === "object") {
    let best: RecordCandidate | null = null;
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      const candidate = findRecordArray(value, [...path, key]);
      if (candidate && (!best || candidate.records.length > best.records.length)) {
        best = candidate;
      }
    }
    return best;
  }
  return null;
}

function flattenRecord(record: Record<string, unknown>, prefix = ""): Record<string, DataHubCell> {
  const flat: Record<string, DataHubCell> = {};
  for (const [key, value] of Object.entries(record)) {
    const name = prefix ? `${prefix}.${key}` : key;
    if (value && typeof value === "object" && !Array.isArray(value)) {
      Object.assign(flat, flattenRecord(value as Record<string, unknown>, name));
    } else if (Array.isArray(value)) {
      flat[name] = JSON.stringify(value);
    } else {
      flat[name] = coerceValue(value);
    }
  }
  return flat;
}

function resolvePath(root: unknown, path: string): unknown {
  return path
    .split(".")
    .filter(Boolean)
    .reduce<unknown>(
      (acc, key) => (acc && typeof acc === "object" ? (acc as Record<string, unknown>)[key] : undefined),
      root,
    );
}

/**
 * Parses an XML document into a flat table. Auto-detects the "record path" — the
 * most array-like repeated element — unless one is given explicitly. Attributes are
 * exposed as `@name` keys; nested elements are flattened with dot-joined names.
 */
export function parseXMLTable(text: string, recordPath?: string): ParsedTable {
  const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: "@" });
  const parsed: unknown = parser.parse(text);

  let records: Record<string, unknown>[];
  let usedPath: string | undefined;
  if (recordPath) {
    const target = resolvePath(parsed, recordPath);
    records = Array.isArray(target) ? (target as Record<string, unknown>[]) : [];
    usedPath = recordPath;
  } else {
    const found = findRecordArray(parsed);
    records = found?.records ?? [];
    usedPath = found?.path.join(".");
  }

  const flatRecords = records.map((r) => flattenRecord(r));
  const headers = Array.from(new Set(flatRecords.flatMap((r) => Object.keys(r))));
  const rows = flatRecords.map((r) => headers.map((h) => r[h] ?? ""));
  return { headers, rows, recordPath: usedPath };
}
