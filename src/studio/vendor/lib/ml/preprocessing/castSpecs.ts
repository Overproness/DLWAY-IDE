// Reads the Data type tool's per-column settings out of a step's params. A step made before the tool had a form of its own, or
// by "add a step" with the default, holds the TEXT "{}" here rather than an object, and Object.entries("{}") is [["0", "{"], ["1", "}"]]:
// two "columns" that don't exist. Dependency-free, so the SQL folder can use it without loading the transform itself.

import type { ColumnCastSpec } from "./transforms/structural/castType";

export function castSpecsOf(raw: unknown): Record<string, ColumnCastSpec> {
  let value = raw;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return {};
    }
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).filter(([, spec]) => !!spec && typeof spec === "object" && typeof (spec as ColumnCastSpec).targetType === "string")) as Record<string, ColumnCastSpec>;
}
