// Data type changes that are made by a rule instead of column by column: "every column named *_date becomes a date", "every text column that holds only numbers becomes a number".
// A rule is evaluated when the step runs, so a column that arrives later is changed by it too. Dependency-free: the SQL and pandas views use it to see that a step has rules.

import type { ColumnType } from "./types";
import { namePattern, kindOfType, type ColumnKind, type PatternMode } from "./columnChoice";
import type { CastOnFailure, CastTargetType } from "./transforms/structural/castType";

export interface CastRule {
  by: "pattern" | "type";
  pattern?: string;
  patternMode?: PatternMode | string;
  types?: ColumnKind[] | string[];
  targetType: CastTargetType;
  onFailure?: CastOnFailure;
}

/** The rules of a step's `rules` setting: a list, or the text of one (as the form stores it). Entries that are not rules are left out. */
export function castRulesOf(raw: unknown): CastRule[] {
  let value = raw;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(value)) return [];
  return value.filter((r): r is CastRule => !!r && typeof r === "object" && typeof (r as CastRule).targetType === "string" && ((r as CastRule).by === "pattern" || (r as CastRule).by === "type"));
}

/** The columns a rule changes, in table order. */
export function columnsOfRule(table: { columns: readonly { name: string; type: ColumnType }[] }, rule: CastRule): string[] {
  if (rule.by === "type") {
    const kinds = new Set((rule.types ?? []) as string[]);
    return table.columns.filter((c) => {
      const kind = kindOfType(c.type);
      return kind !== null && kinds.has(kind);
    }).map((c) => c.name);
  }
  const test = namePattern(rule.pattern ?? "", (rule.patternMode as PatternMode) ?? "wildcard");
  return test ? table.columns.filter((c) => test(c.name)).map((c) => c.name) : [];
}
