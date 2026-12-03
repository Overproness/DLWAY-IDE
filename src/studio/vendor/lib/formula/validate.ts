// Checks a formula before it is run, so the editor can say what is wrong in plain words instead of
// the column quietly filling up with empty cells.

import { parseExpression, isKnownFunction, canBeOver, readsColumns, type ExprNode } from "@/lib/formula/engine";
import { FORMULA_FUNCTIONS, WHOLE_COLUMN_NAMES, arityOf, getFormulaFunction, signatureOf } from "./catalog";

export interface FormulaIssue {
  level: "error" | "warning";
  message: string;
}

function editDistance(a: string, b: string): number {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...new Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
  }
  return dp[a.length][b.length];
}

/** The closest of `candidates` to `word`, or null when nothing is close. */
export function closestName(word: string, candidates: string[]): string | null {
  const lower = word.toLowerCase();
  let best: { name: string; d: number } | null = null;
  for (const name of candidates) {
    const d = editDistance(lower, name.toLowerCase());
    if (!best || d < best.d) best = { name, d };
  }
  return best && best.d <= Math.max(1, Math.floor(lower.length / 3)) ? best.name : null;
}

function walk(node: ExprNode, visit: (node: ExprNode) => void): void {
  visit(node);
  switch (node.t) {
    case "unary":
      return walk(node.a, visit);
    case "bin":
      walk(node.a, visit);
      return walk(node.b, visit);
    case "if":
      for (const branch of node.branches) {
        walk(branch.cond, visit);
        walk(branch.then, visit);
      }
      if (node.else) walk(node.else, visit);
      return;
    case "call":
      return node.args.forEach((arg) => walk(arg, visit));
    case "over":
      return walk(node.call, visit);
    case "lod":
      return walk(node.body, visit);
    default:
  }
}

const SYNTAX_HINTS: [RegExp, string][] = [
  [/Unterminated field reference/i, "A [column] is missing its closing ]."],
  [/Unterminated string/i, "A piece of text is missing its closing quote."],
  [/Unexpected token "\)"/i, "A value is missing: a ) comes where one was expected. Look for an empty pair of brackets, or a comma with nothing after it."],
];

function friendlySyntax(message: string): string {
  for (const [pattern, text] of SYNTAX_HINTS) if (pattern.test(message)) return text;
  if (message === 'Expected ")"') return "A bracket ( is not closed. Add a ) at the end.";
  return message;
}

/** Everything wrong with the formula. Empty when it is fine. `columns` are the dataset's column names;
 *  pass none to skip the check that columns exist. */
export function validateFormula(text: string, columns: string[]): FormulaIssue[] {
  if (!text.trim()) return [];
  let ast: ExprNode;
  try {
    ast = parseExpression(text);
  } catch (e) {
    return [{ level: "error", message: friendlySyntax(e instanceof Error ? e.message : String(e)) }];
  }

  const issues: FormulaIssue[] = [];
  const seen = new Set<string>();
  const add = (level: FormulaIssue["level"], message: string) => {
    if (seen.has(message)) return;
    seen.add(message);
    issues.push({ level, message });
  };
  const functionNames = FORMULA_FUNCTIONS.map((fn) => fn.name);

  walk(ast, (node) => {
    if (node.t === "over") {
      if (!canBeOver(node.call.name)) add("error", `OVER goes after a summary such as SUM([x]) or a row function such as RANK([x]), not ${node.call.name}.`);
      if (columns.length > 0) {
        for (const name of node.by) {
          if (columns.includes(name)) continue;
          const near = closestName(name, columns);
          add("error", `There is no column called [${name}] to group by.${near ? ` Did you mean [${near}]?` : ""}`);
        }
      }
      return;
    }
    if (node.t === "call") {
      if (!isKnownFunction(node.name)) {
        const near = closestName(node.name, functionNames);
        add("error", `There is no function called ${node.name}.${near ? ` Did you mean ${near}?` : " Open Formulas to see what is available."}`);
        return;
      }
      const fn = getFormulaFunction(node.name);
      if (!fn) return;
      // MIN([x]) and MAX([x]) mean the whole column's smallest and largest value; with several values they are per-row.
      if (WHOLE_COLUMN_NAMES.has(fn.name) && fn.category !== "column" && node.args.length === 1 && node.args[0].t === "field") return;
      if (fn.category === "column" && fn.args.length === 1 && fn.args[0].kind === "column") {
        // a column, or an expression over columns (SUM([sales] - [cost])), which is worked out for every row first
        if (node.args.length !== 1 || !(node.args[0]?.t === "field" || (node.args[0] && readsColumns(node.args[0])))) add("error", `${fn.name} takes one column, like ${fn.name}([Column]).`);
        return;
      }
      const { min, max } = arityOf(fn);
      if (node.args.length < min || node.args.length > max) {
        const wanted = min === max ? `${min}` : max === Infinity ? `at least ${min}` : `${min} to ${max}`;
        // Every function says where it went wrong (which one, how many values it has against how many it needs) and the way out: how it is written and a working example.
        add("error", `${fn.name} needs ${wanted} value${max === 1 ? "" : "s"}, but has ${node.args.length}. It is written ${signatureOf(fn)}. For example: ${fn.example}.`);
        return;
      }
      fn.args.forEach((arg, i) => {
        if (arg.kind === "column" && node.args[i] && node.args[i].t !== "field" && !readsColumns(node.args[i])) add("error", `${fn.name} needs a column for ${arg.name}, like ${fn.name}([Column]...). It cannot be worked out from a formula.`);
      });
    } else if (node.t === "field" && columns.length > 0 && !columns.includes(node.name)) {
      const near = closestName(node.name, columns);
      add("error", `There is no column called [${node.name}].${near ? ` Did you mean [${near}]?` : ""}`);
    }
  });
  return issues;
}
