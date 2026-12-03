// lib/assist/fixes.ts
// Suggestions to fix a formula that has an error: the formula as it would read corrected, for the mistakes that have one obvious correction — a function or column name one slip away from a real one,
// a bracket or a quote left open, a bracket too many, a stray comma, a value too many for the function. Each suggestion is checked: it is offered only if the corrected formula has no error.
import { FORMULA_FUNCTIONS, arityOf, getFormulaFunction, signatureOf } from "@/lib/formula/catalog";
import { isKnownFunction, parseExpression, type ExprNode } from "@/lib/formula/engine";
import { validateFormula } from "@/lib/formula/validate";
import { nearestName as closestName } from "./text";

export interface FormulaFix {
  /** What is wrong, in a few words. */
  problem: string;
  /** What the fix does. */
  change: string;
  /** The corrected formula. */
  formula: string;
}

const errors = (formula: string, columns: string[]): string[] => validateFormula(formula, columns).filter((i) => i.level === "error").map((i) => i.message);

function calls(node: ExprNode, out: Extract<ExprNode, { t: "call" }>[] = []): Extract<ExprNode, { t: "call" }>[] {
  switch (node.t) {
    case "call": out.push(node); node.args.forEach((a) => calls(a, out)); break;
    case "unary": calls(node.a, out); break;
    case "bin": calls(node.a, out); calls(node.b, out); break;
    case "if": node.branches.forEach((b) => { calls(b.cond, out); calls(b.then, out); }); if (node.else) calls(node.else, out); break;
    case "over": calls(node.call, out); break;
    case "lod": calls(node.body, out); break;
    default:
  }
  return out;
}

function fieldNames(node: ExprNode, out = new Set<string>()): Set<string> {
  switch (node.t) {
    case "field": out.add(node.name); break;
    case "call": node.args.forEach((a) => fieldNames(a, out)); break;
    case "unary": fieldNames(node.a, out); break;
    case "bin": fieldNames(node.a, out); fieldNames(node.b, out); break;
    case "if": node.branches.forEach((b) => { fieldNames(b.cond, out); fieldNames(b.then, out); }); if (node.else) fieldNames(node.else, out); break;
    case "over": fieldNames(node.call, out); node.by.forEach((b) => out.add(b)); break;
    case "lod": fieldNames(node.body, out); node.dims.forEach((d) => out.add(d)); break;
    default:
  }
  return out;
}

/** Splits the text of a call's arguments at the commas that are not inside brackets or quotes. */
function splitArgs(inner: string): string[] {
  const parts: string[] = [];
  let depth = 0, quote = false, bracket = false, start = 0;
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i];
    if (c === '"') quote = !quote;
    else if (quote) continue;
    else if (c === "[") bracket = true;
    else if (c === "]") bracket = false;
    else if (bracket) continue;
    else if (c === "(") depth++;
    else if (c === ")") depth--;
    else if (c === "," && depth === 0) { parts.push(inner.slice(start, i)); start = i + 1; }
  }
  parts.push(inner.slice(start));
  return parts;
}

/** Suggested corrections for a formula with an error, most likely first. `columns` are the names of the dataset's columns. Nothing is suggested for a formula that is fine. */
export function suggestFormulaFixes(formula: string, columns: string[]): FormulaFix[] {
  const initial = errors(formula, columns);
  if (initial.length === 0) return [];
  const out: FormulaFix[] = [];
  const parses = (text: string): boolean => {
    try { parseExpression(text); return true; } catch { return false; }
  };
  const brokenSyntax = !parses(formula);
  // a fix is offered if it leaves fewer errors — or, when the formula could not be read at all, if it can be read now (the errors it then shows were hidden behind the syntax one)
  const offer = (problem: string, change: string, fixed: string) => {
    if (fixed === formula || out.some((f) => f.formula === fixed)) return;
    const left = errors(fixed, columns).length;
    if (left === 0 || left < initial.length || (brokenSyntax && parses(fixed))) out.push({ problem, change, formula: fixed });
  };

  // a quote or a bracket left open
  if ((formula.match(/"/g) ?? []).length % 2 === 1) {
    // the quote goes before the brackets that close the call, not after them: "single) becomes "single")
    const open = formula.lastIndexOf('"');
    const tail = /[\s)]*$/.exec(formula)![0];
    const body = formula.slice(0, formula.length - tail.length);
    offer("A piece of text is missing its closing quote.", "Close the text with a quote.", open >= 0 && body.length > open ? `${body}"${tail}` : `${formula}"`);
  }
  const lastOpen = formula.lastIndexOf("[");
  if (lastOpen > formula.lastIndexOf("]")) {
    const tail = /^\[[\w .#%-]*/.exec(formula.slice(lastOpen))?.[0] ?? "[";
    offer("A [column] is missing its closing ].", "Close the column name with a ].", `${formula.slice(0, lastOpen + tail.length)}]${formula.slice(lastOpen + tail.length)}`);
  }
  const opens = (formula.match(/\(/g) ?? []).length, closes = (formula.match(/\)/g) ?? []).length;
  if (opens > closes) offer("A bracket ( is not closed.", `Add ${opens - closes === 1 ? "a ) at the end" : `${opens - closes} ) at the end`}.`, formula + ")".repeat(opens - closes));
  if (closes > opens) {
    let fixed = formula.trimEnd();
    for (let n = closes - opens; n > 0 && fixed.endsWith(")"); n--) fixed = fixed.slice(0, -1).trimEnd();
    offer("There is a ) with no ( to match.", "Take the extra ) away.", fixed);
  }
  // a comma with nothing after it
  offer("A comma has no value after it.", "Take the stray comma away.", formula.replace(/,\s*\)/g, ")").replace(/\(\s*,/g, "("));

  let ast: ExprNode | null = null;
  try { ast = parseExpression(formula); } catch { ast = null; }
  if (ast) {
    // a function name one slip from a real one
    const names = FORMULA_FUNCTIONS.map((f) => f.name);
    for (const call of calls(ast)) {
      if (isKnownFunction(call.name)) continue;
      const near = closestName(call.name, names);
      if (near) offer(`There is no function called ${call.name}.`, `Use ${near}, which is the function with the closest name.`, formula.replace(new RegExp(`\\b${call.name}\\s*\\(`, "i"), `${near}(`));
    }
    // a column name one slip from a real one
    if (columns.length > 0) {
      for (const name of fieldNames(ast)) {
        if (columns.includes(name)) continue;
        const near = closestName(name, columns);
        if (near) offer(`There is no column called [${name}].`, `Use [${near}], the column with the closest name.`, formula.split(`[${name}]`).join(`[${near}]`));
      }
    }
    // a value too many for a function: the rest are left out
    for (const call of calls(ast)) {
      const fn = getFormulaFunction(call.name);
      if (!fn) continue;
      const { max } = arityOf(fn);
      if (call.args.length <= max || max === Infinity) continue;
      const at = new RegExp(`\\b${call.name}\\s*\\(`, "i").exec(formula);
      if (!at) continue;
      const open = at.index + at[0].length;
      let depth = 1, i = open;
      for (; i < formula.length && depth > 0; i++) {
        if (formula[i] === "(") depth++;
        else if (formula[i] === ")") depth--;
      }
      const inner = formula.slice(open, i - 1);
      const kept = splitArgs(inner).slice(0, max).join(",");
      offer(`${fn.name} takes at most ${max} value${max === 1 ? "" : "s"}, but has ${call.args.length}.`, `Keep the first ${max}: ${signatureOf(fn)}.`, `${formula.slice(0, open)}${kept}${formula.slice(i - 1)}`);
    }
  }
  return out;
}

/** The formula with fixes applied one after the other until it has no error (at most five), and the steps taken; null when it still has one after that, or had none. */
export function repairFormula(formula: string, columns: string[]): { formula: string; steps: string[] } | null {
  if (errors(formula, columns).length === 0) return null;
  let current = formula;
  const steps: string[] = [];
  for (let round = 0; round < 5; round++) {
    const next = suggestFormulaFixes(current, columns)[0];
    if (!next) return null;
    steps.push(next.change);
    current = next.formula;
    if (errors(current, columns).length === 0) return { formula: current, steps };
  }
  return null;
}
