// lib/assist/explain.ts
// A formula, a DAX measure or a workflow said in plain words. The reading is by rules over the parsed formula, so it is the same every time and it never says anything the formula does not do:
// each piece is named for what it is (the total of a column, a condition, a rounding) and the functions without a phrase of their own are described from the formula catalogue.
import { parseExpression, type ExprNode } from "@/lib/formula/engine";
import { getFormulaFunction } from "@/lib/formula/catalog";
import { parseExpression as parseDax } from "@/lib/model/dax/parser";
import type { Node as DaxNode } from "@/lib/model/dax/ast";
import { operationLabel } from "@/lib/pipelines/operations/operationInfo";
import type { PipelineEdge, PipelineNode } from "@/lib/pipelines/types";

const OPS: Record<string, string> = {
  "+": "plus", "-": "minus", "*": "times", "/": "divided by", "^": "to the power of", "%": "remainder after dividing by", "&": "joined with",
  "=": "is", "==": "is", "<>": "is not", "!=": "is not", "<": "is less than", ">": "is more than", "<=": "is at most", ">=": "is at least",
  and: "and", or: "or", "&&": "and", "||": "or",
};

const PRECEDENCE: Record<string, number> = { "^": 4, "*": 3, "/": 3, "%": 3, "+": 2, "-": 2, "&": 2, "=": 1, "==": 1, "<>": 1, "!=": 1, "<": 1, ">": 1, "<=": 1, ">=": 1, and: 0, or: 0, "&&": 0, "||": 0 };
const precedenceOf = (op: string): number => PRECEDENCE[op.toLowerCase()] ?? 2;

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? "" : "s"}`;
/** A phrase put in brackets when it holds an operation of its own, so that "a plus b times c" is never read two ways. */
const wrap = (text: string): string => (/ (?:plus|minus|times|divided by|to the power of|joined with|is|is not|is less than|is more than|is at most|is at least|and|or|remainder after dividing by) |^(?:if|minus|not) /.test(text) ? `(${text})` : text);

function sayArgs(args: string[]): string {
  return args.length <= 1 ? (args[0] ?? "") : `${args.slice(0, -1).join(", ")} and ${args[args.length - 1]}`;
}

/** What a function of the formula language does, in a phrase that takes its arguments (already said). */
const FORMULA_PHRASES: Record<string, (a: string[]) => string> = {
  SUM: (a) => `the total of ${a[0]}`,
  AVG: (a) => `the average of ${a[0]}`,
  MEAN: (a) => `the average of ${a[0]}`,
  MEDIAN: (a) => `the median of ${a[0]}`,
  COUNT: (a) => `how many values there are in ${a[0]}`,
  MIN: (a) => (a.length === 1 ? `the smallest value of ${a[0]}` : `the smallest of ${sayArgs(a)}`),
  MAX: (a) => (a.length === 1 ? `the largest value of ${a[0]}` : `the largest of ${sayArgs(a)}`),
  STDEV: (a) => `the standard deviation of ${a[0]}`,
  ABS: (a) => `${a[0]} without its sign`,
  ROUND: (a) => (a[1] ? `${a[0]} rounded to ${a[1]} decimal places` : `${a[0]} rounded to a whole number`),
  FLOOR: (a) => `${a[0]} rounded down`,
  CEIL: (a) => `${a[0]} rounded up`,
  SQRT: (a) => `the square root of ${a[0]}`,
  UPPER: (a) => `${a[0]} in capitals`,
  LOWER: (a) => `${a[0]} in small letters`,
  TRIM: (a) => `${a[0]} without spaces at the ends`,
  LEN: (a) => `the number of characters in ${a[0]}`,
  CONCAT: (a) => `${sayArgs(a)} joined together`,
  LEFT: (a) => `the first ${a[1] ?? "1"} characters of ${a[0]}`,
  RIGHT: (a) => `the last ${a[1] ?? "1"} characters of ${a[0]}`,
  IF: (a) => `if ${a[0]}, then ${a[1]}${a[2] ? `; otherwise ${a[2]}` : "; otherwise nothing (empty)"}`,
  IFNULL: (a) => `${a[0]}, or ${a[1]} when it is empty`,
  COALESCE: (a) => `the first of ${sayArgs(a)} that is not empty`,
  ISBLANK: (a) => `whether ${a[0]} is empty`,
  YEAR: (a) => `the year of ${a[0]}`,
  MONTH: (a) => `the month of ${a[0]}`,
  DAY: (a) => `the day of ${a[0]}`,
  DATEDIFF: (a) => `the number of ${(a[2] ?? '"days"').replace(/"/g, "")}${/s$/.test(a[2]?.replace(/"/g, "") ?? "") ? "" : "s"} between ${a[0]} and ${a[1]}`,
  RANK: (a) => `the rank of ${a[0]} (1 is the largest)`,
  RUNNING_SUM: (a) => `the running total of ${a[0]}`,
};

function sayFormula(node: ExprNode): string {
  switch (node.t) {
    case "num": return String(node.v);
    case "str": return `"${node.v}"`;
    case "bool": return node.v ? "true" : "false";
    case "field": return node.name;
    case "unary": return node.op === "-" ? `minus ${node.a.t === "bin" ? `(${sayFormula(node.a)})` : sayFormula(node.a)}` : `not ${node.a.t === "bin" ? `(${sayFormula(node.a)})` : sayFormula(node.a)}`;
    case "bin": {
      const side = (child: ExprNode, left: boolean): string => {
        const text = sayFormula(child);
        if (child.t === "bin") return precedenceOf(child.op) > precedenceOf(node.op) || (left && precedenceOf(child.op) === precedenceOf(node.op)) ? text : `(${text})`;
        return child.t === "if" || child.t === "over" ? `(${text})` : text;
      };
      return `${side(node.a, true)} ${OPS[node.op.toLowerCase()] ?? node.op} ${side(node.b, false)}`;
    }
    case "if": {
      const parts = node.branches.map((b, i) => `${i === 0 ? "if" : "otherwise, if"} ${sayFormula(b.cond)}, then ${sayFormula(b.then)}`);
      return `${parts.join("; ")}${node.else ? `; otherwise ${sayFormula(node.else)}` : "; otherwise nothing (empty)"}`;
    }
    case "over": return `${sayFormula(node.call)}, worked out separately for each ${node.by.join(" and ")}`;
    case "lod":
      return node.kind === "table"
        ? `${sayFormula(node.body)}, over the whole table whatever the chart shows`
        : node.kind === "fixed"
          ? `${sayFormula(node.body)}, worked out for each ${node.dims.join(" and ")} on its own, whatever the chart shows`
          : node.kind === "include"
            ? `${sayFormula(node.body)}, worked out for each ${node.dims.join(" and ")} within every part of the chart, and then summarised`
            : `${sayFormula(node.body)}, worked out without the chart's split by ${node.dims.join(" and ")}`;
    case "call": {
      const args = node.args.map((a) => (a.t === "if" || a.t === "over" || (a.t === "bin" && precedenceOf(a.op) >= 2) ? `(${sayFormula(a)})` : sayFormula(a)));
      const name = node.name.toUpperCase();
      const phrase = FORMULA_PHRASES[name];
      if (phrase) return phrase(args);
      const fn = getFormulaFunction(node.name);
      return fn ? `${name}(${args.join(", ")}) — ${fn.summary.replace(/\.$/, "").replace(/^./, (c) => c.toLowerCase())}` : `${name.toLowerCase()} of ${sayArgs(args)}`;
    }
  }
}

/** A formula of the calculated fields, said in words. Throws the formula's own error when it cannot be read. */
export function explainFormula(source: string): string {
  const text = sayFormula(parseExpression(source));
  return `It works out ${/^[A-Z_]{2,}\(/.test(text) ? text : text.charAt(0).toLowerCase() + text.slice(1)}.`;
}

// ── DAX ─────────────────────────────────────────────────────────────────────────────────────

const colText = (n: Extract<DaxNode, { t: "col" }>): string => (n.table ? `${n.name} of ${n.table}` : n.name);

const DAX_PHRASES: Record<string, (a: string[], raw: DaxNode[]) => string> = {
  SUM: (a) => `the total of ${a[0]}`,
  AVERAGE: (a) => `the average of ${a[0]}`,
  MIN: (a) => `the smallest ${a[0]}`,
  MAX: (a) => `the largest ${a[0]}`,
  COUNT: (a) => `how many values ${a[0]} has`,
  COUNTROWS: (a) => `the number of rows of ${a[0]}`,
  DISTINCTCOUNT: (a) => `the number of different ${a[0]}`,
  SUMX: (a) => `the total, over each row of ${a[0]}, of ${a[1]}`,
  AVERAGEX: (a) => `the average, over each row of ${a[0]}, of ${a[1]}`,
  MAXX: (a) => `the largest, over each row of ${a[0]}, of ${a[1]}`,
  MINX: (a) => `the smallest, over each row of ${a[0]}, of ${a[1]}`,
  COUNTX: (a) => `the number of rows of ${a[0]} where ${a[1]} has a value`,
  DIVIDE: (a) => `${wrap(a[0])} divided by ${wrap(a[1])}${a[2] ? `, or ${a[2]} when the divisor is 0` : ", or nothing when the divisor is 0"}`,
  CALCULATE: (a) => `${a[0]}, but with ${a.length > 2 ? "these filters" : "this filter"} applied: ${a.slice(1).join("; ")}`,
  FILTER: (a) => `the rows of ${a[0]} where ${a[1]}`,
  ALL: (a) => `every value of ${sayArgs(a)}, ignoring the filters on ${a.length > 1 ? "them" : "it"}`,
  ALLEXCEPT: (a) => `every row of ${a[0]}, ignoring its filters except those on ${sayArgs(a.slice(1))}`,
  VALUES: (a) => `the different values of ${a[0]}`,
  DISTINCT: (a) => `the different values of ${a[0]}`,
  RELATED: (a) => `the matching ${a[0]} from the related table`,
  IF: (a) => `if ${a[0]}, then ${a[1]}${a[2] ? `; otherwise ${a[2]}` : ""}`,
  SWITCH: (a) => `${a[0]}: ${a.slice(1).join("; ")}`,
  TOTALYTD: (a) => `${a[0]}, adding up from the start of the year to each date`,
  TOTALQTD: (a) => `${a[0]}, adding up from the start of the quarter to each date`,
  TOTALMTD: (a) => `${a[0]}, adding up from the start of the month to each date`,
  SAMEPERIODLASTYEAR: (a) => `the same dates one year earlier (${a[0]})`,
  PREVIOUSMONTH: (a) => `the month before (${a[0]})`,
  PREVIOUSQUARTER: (a) => `the quarter before (${a[0]})`,
  USERELATIONSHIP: (a) => `using the relationship between ${a[0]} and ${a[1]} instead of the active one`,
  USERPRINCIPALNAME: () => "the email of the person looking",
  LOOKUPVALUE: (a) => `${a[0]} where ${a.slice(1).reduce<string[]>((acc, v, i, all) => (i % 2 === 0 && all[i + 1] !== undefined ? [...acc, `${v} is ${all[i + 1]}`] : acc), []).join(" and ")}`,
  LOWER: (a) => `${a[0]} in small letters`,
  UPPER: (a) => `${a[0]} in capitals`,
  YEAR: (a) => `the year of ${a[0]}`,
  MONTH: (a) => `the month of ${a[0]}`,
  RANKX: (a) => `the rank of ${a[1]} among the rows of ${a[0]}`,
  FORMAT: (a) => `${a[0]} written as ${a[1]}`,
  BLANK: () => "nothing (empty)",
};

function sayDax(node: DaxNode): string {
  switch (node.t) {
    case "num": return String(node.v);
    case "str": return `"${node.v}"`;
    case "bool": return node.v ? "true" : "false";
    case "empty": return "";
    case "col": return node.table ? colText(node) : `the measure ${node.name}`;
    case "ident": return node.name;
    case "unary": return `${node.op === "not" ? "not " : node.op === "-" ? "minus " : ""}${node.a.t === "bin" ? `(${sayDax(node.a)})` : sayDax(node.a)}`;
    case "bin": {
      const side = (child: DaxNode, left: boolean): string => {
        const text = sayDax(child);
        if (child.t === "bin") return precedenceOf(child.op) > precedenceOf(node.op) || (left && precedenceOf(child.op) === precedenceOf(node.op)) ? text : `(${text})`;
        return child.t === "in" ? `(${text})` : text;
      };
      return `${side(node.a, true)} ${OPS[node.op] ?? node.op} ${side(node.b, false)}`;
    }
    case "in": return `${sayDax(node.a)} is one of ${sayDax(node.b)}`;
    case "ctor": return `{${node.rows.map((r) => r.map(sayDax).join(", ")).join("; ")}}`;
    case "let": return `${node.decls.map((d) => `let ${d.name} be ${sayDax(d.value)}`).join(", ")}, then ${sayDax(node.body)}`;
    case "call": {
      const args = node.args.map((a) => (a.t === "bin" && precedenceOf(a.op) >= 2 ? `(${sayDax(a)})` : sayDax(a)));
      const name = node.name.toUpperCase();
      const phrase = DAX_PHRASES[name];
      return phrase ? phrase(args, node.args) : `${name.toLowerCase()} of ${sayArgs(args.filter(Boolean))}`;
    }
  }
}

/** A DAX measure or expression said in words. Throws the parser's error when it cannot be read. */
export function explainDax(source: string): string {
  const text = sayDax(parseDax(source));
  return `It works out ${/^[A-Z_]{2,}\(/.test(text) ? text : text.charAt(0).toLowerCase() + text.slice(1)}.`;
}

// ── workflows ───────────────────────────────────────────────────────────────────────────────

const shorten = (s: string, n = 60): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** The settings of a step worth saying: short text, numbers and yes/no, by their names. */
function sayConfig(config: unknown): string {
  if (!config || typeof config !== "object") return "";
  const parts: string[] = [];
  for (const [key, value] of Object.entries(config as Record<string, unknown>)) {
    if (value === null || value === undefined || value === "" || parts.length >= 3) continue;
    const label = key.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
    if (typeof value === "string") parts.push(`${label} “${shorten(value)}”`);
    else if (typeof value === "number") parts.push(`${label} ${value}`);
    else if (typeof value === "boolean") parts.push(value ? label : `not ${label}`);
    else if (Array.isArray(value) && value.length > 0 && value.every((v) => typeof v === "string")) parts.push(`${label} ${shorten((value as string[]).join(", "))}`);
  }
  return parts.join(", ");
}

/** The steps of a workflow in the order they run, each with what it does and where its input comes from. */
export function explainPipeline(pipeline: { name?: string; nodes: readonly PipelineNode[]; edges: readonly PipelineEdge[] }): string {
  const nodes = pipeline.nodes;
  const incoming = new Map<string, string[]>();
  for (const n of nodes) incoming.set(n.id, []);
  for (const e of pipeline.edges) if (e.kind === "data" && incoming.has(e.targetNodeId)) incoming.get(e.targetNodeId)!.push(e.sourceNodeId);
  // topological order, keeping the order the steps were added in where it makes no difference
  const order: PipelineNode[] = [];
  const done = new Set<string>();
  const pending = [...nodes];
  while (pending.length > 0) {
    const at = pending.findIndex((n) => (incoming.get(n.id) ?? []).every((id) => done.has(id) || !incoming.has(id)));
    const next = pending.splice(at === -1 ? 0 : at, 1)[0];
    order.push(next);
    done.add(next.id);
  }
  const numberOf = new Map(order.map((n, i) => [n.id, i + 1]));
  const lines = order.map((n, i) => {
    const from = (incoming.get(n.id) ?? []).map((id) => numberOf.get(id)).filter((x): x is number => !!x);
    const detail = sayConfig(n.config);
    return `${i + 1}. ${operationLabel(n.operationId)}${detail ? ` (${detail})` : ""}${from.length > 0 ? ` — takes what step ${from.join(" and ")} made` : " — starts the workflow"}.`;
  });
  const head = `${pipeline.name ? `${pipeline.name} ` : "This workflow "}has ${plural(nodes.length, "step")}${order.length > 0 ? `, run in this order:` : "."}`;
  return [head, ...lines].join("\n");
}
