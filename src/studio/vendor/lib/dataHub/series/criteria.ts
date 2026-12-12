// lib/dataHub/series/criteria.ts
// A condition written the way a spreadsheet's criteria are: a value to equal (text without regard to capitals, with * and ? as wildcards), or an operator in front of it — >100, <=2024-01-31,
// <>Cancelled, =Express — and = alone for an empty cell and <> alone for one that is not.
import type { CellValue } from "@/lib/ml/preprocessing/types";
import { hasWildcard, wildcardRegex } from "@/lib/ml/preprocessing/wildcard";

export type CellTest = (cell: CellValue | undefined) => boolean;

const isEmpty = (v: CellValue | undefined): boolean => v === null || v === undefined || v === "";
const OPERATORS = ["<>", ">=", "<=", "=", ">", "<"] as const;

function comparable(v: CellValue | undefined): number | string {
  if (typeof v === "number") return v;
  const s = String(v ?? "").trim();
  if (s !== "" && Number.isFinite(Number(s))) return Number(s);
  return s.toLowerCase();
}

export type Operator = (typeof OPERATORS)[number];

/** A criterion taken apart: its operator, what it is compared with, and which kind of test that makes. `want` is a number when the rest reads as one (`Number()` takes it), else the rest in lower case. */
export interface Criterion {
  op: Operator;
  rest: string;
  /** `empty`: "=" alone, `not-empty`: "<>" alone, otherwise a comparison with `want`. */
  kind: "empty" | "not-empty" | "compare";
  want: number | string;
  /** The rest has * or ? (or ~) in it, so a text cell is matched against a pattern. */
  wildcard: boolean;
}

export function parseCriterion(criterion: string): Criterion {
  const text = criterion.trim();
  const op = OPERATORS.find((o) => text.startsWith(o)) ?? "=";
  const rest = text.startsWith(op) ? text.slice(op.length).trim() : text;
  const want = comparable(rest);
  const kind = op === "=" && rest === "" && text.startsWith("=") ? "empty" : op === "<>" && rest === "" ? "not-empty" : "compare";
  return { op, rest, kind, want, wildcard: typeof want === "string" && hasWildcard(rest) };
}

/** A test for a cell from a criterion. */
export function criterionTest(criterion: string): CellTest {
  const { op, rest, kind, want, wildcard } = parseCriterion(criterion);
  if (kind === "empty") return (c) => isEmpty(c);
  if (kind === "not-empty") return (c) => !isEmpty(c);
  const matches = wildcard ? wildcardRegex(rest, { whole: true }) : null;
  const equal: CellTest = (c) => (matches ? matches.test(String(c ?? "")) : !isEmpty(c) && comparable(c) === want);
  switch (op) {
    case "=": return equal;
    case "<>": return (c) => !equal(c);
    default:
      return (c) => {
        if (isEmpty(c)) return false;
        const have = comparable(c);
        if (typeof have !== typeof want) return false;
        const cmp = have < want ? -1 : have > want ? 1 : 0;
        return op === ">" ? cmp > 0 : op === ">=" ? cmp >= 0 : op === "<" ? cmp < 0 : cmp <= 0;
      };
  }
}

export interface CriteriaGroup {
  /** Every condition of a group must hold (AND). `criterion` is the operator and the value as written, for `parseCriterion`. */
  conditions: { column: string; test: CellTest; text: string; criterion: string }[];
}

/** The criteria as lines: each line is one group (the lines are alternatives, OR), each group is conditions joined by ; (all must hold): "region = East; sales > 1000". */
export function parseCriteria(text: string, columns: readonly string[]): { groups: CriteriaGroup[]; errors: string[] } {
  const errors: string[] = [];
  const groups: CriteriaGroup[] = [];
  const byLower = new Map(columns.map((c) => [c.toLowerCase(), c]));
  for (const line of text.split(/\r?\n/)) {
    if (line.trim() === "") continue;
    const conditions: CriteriaGroup["conditions"] = [];
    for (const part of line.split(";")) {
      if (part.trim() === "") continue;
      const m = /^\s*(.+?)\s*(<>|>=|<=|=|>|<)\s*(.*)$/.exec(part);
      if (!m) { errors.push(`“${part.trim()}” is not a condition: write a column, an operator and a value, like sales > 1000.`); continue; }
      const column = byLower.get(m[1].toLowerCase());
      if (!column) { errors.push(`There is no column called “${m[1]}”.`); continue; }
      conditions.push({ column, test: criterionTest(`${m[2]}${m[3]}`), text: part.trim(), criterion: `${m[2]}${m[3]}` });
    }
    if (conditions.length > 0) groups.push({ conditions });
  }
  return { groups, errors };
}
