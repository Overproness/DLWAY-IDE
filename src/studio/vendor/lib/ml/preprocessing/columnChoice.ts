// Choosing columns by what they are, not by listing them: every number column, every column whose name starts with "amt_". The tools that take a list of columns
// (Choose columns, Data type, Group by) can take this instead, so a recipe keeps working when the table gets a new column of the same kind. Dependency-free: the
// SQL and pandas views use the same rules to say what they will pick.

import type { ColumnType } from "./types";

/** The kinds a person thinks in: a column is a number, text, a date, or true / false. */
export type ColumnKind = "number" | "text" | "date" | "boolean";

export const COLUMN_KINDS: readonly ColumnKind[] = ["number", "text", "date", "boolean"];
export const COLUMN_KIND_LABELS: Record<ColumnKind, string> = { number: "Numbers", text: "Text", date: "Dates", boolean: "True / false" };

export function kindOfType(type: ColumnType): ColumnKind | null {
  switch (type) {
    case "float64":
    case "int64":
      return "number";
    case "string":
    case "text":
      return "text";
    case "datetime":
      return "date";
    case "boolean":
      return "boolean";
    default:
      return null;
  }
}

export type PatternMode = "wildcard" | "regex";

/** `*` stands for any run of characters and `?` for one; the whole name has to match, in any case. */
export function wildcardToRegExp(pattern: string): RegExp {
  const body = pattern
    .trim()
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, ".*")
    .replace(/\?/g, ".");
  return new RegExp(`^${body}$`, "i");
}

/** A pattern as a test on a name, or null when it is empty or not a valid expression. */
export function namePattern(pattern: string, mode: PatternMode = "wildcard"): ((name: string) => boolean) | null {
  if (pattern.trim() === "") return null;
  try {
    const re = mode === "regex" ? new RegExp(pattern, "i") : wildcardToRegExp(pattern);
    return (name) => re.test(name);
  } catch {
    return null;
  }
}

export interface ColumnChoice {
  by?: "names" | "type" | "pattern" | string;
  columns?: string[];
  types?: string[];
  pattern?: string;
  patternMode?: PatternMode | string;
}

/** The columns a choice names, in table order. `by` "names" (or none) is the listed columns that exist; "type" is the columns of the kinds ticked; "pattern" is those whose name matches. */
export function resolveColumnChoice(table: { columns: readonly { name: string; type: ColumnType }[] }, choice: ColumnChoice): string[] {
  const by = choice.by ?? "names";
  if (by === "type") {
    const kinds = new Set(choice.types ?? []);
    return table.columns.filter((c) => {
      const kind = kindOfType(c.type);
      return kind !== null && kinds.has(kind);
    }).map((c) => c.name);
  }
  if (by === "pattern") {
    const test = namePattern(choice.pattern ?? "", (choice.patternMode as PatternMode) ?? "wildcard");
    return test ? table.columns.filter((c) => test(c.name)).map((c) => c.name) : [];
  }
  const listed = new Set(choice.columns ?? []);
  return table.columns.filter((c) => listed.has(c.name)).map((c) => c.name);
}

/** What is wrong with the way columns are chosen, or null. */
export function choiceProblem(choice: ColumnChoice): string | null {
  const by = choice.by ?? "names";
  if (by === "type") return (choice.types ?? []).length === 0 ? "Tick at least one kind of column." : null;
  if (by === "pattern") {
    if ((choice.pattern ?? "").trim() === "") return "Type a name pattern, such as amt_* or ^amt_.";
    return namePattern(choice.pattern ?? "", (choice.patternMode as PatternMode) ?? "wildcard") ? null : "That name pattern is not a valid regular expression.";
  }
  return (choice.columns ?? []).length === 0 ? "Select at least one column." : null;
}
