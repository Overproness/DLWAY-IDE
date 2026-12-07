// A formula as a pandas expression, for the code view in the Transform window and for PrepFlow's Python export. The expression is a short chain of `_f_...` calls
// (see lib/formula/pythonRuntime.ts for what each does and why), over `df`, the table at that step. It carries no data-dependent decisions of its own: whether "+" adds or
// joins, whether a cell reads as a number or a Yes/No word, are made by the helpers value by value, exactly as the formula engine makes them. So unlike the SQL
// translation (lib/formula/sql.ts) this needs no column types. It refuses only what the Python runtime does not implement: a regular expression or a count that is not
// written in the formula itself (the pattern is turned into Python's dialect while the code is made), and a few uses of CALCULATE.
//
// The helpers come in four parts a script includes as it needs them: the runtime (rules for empty cells, numbers and text, and the everyday functions), the dates
// (pythonDates.ts), the text functions (pythonText.ts) and the functions of the rows around a row (pythonRows.ts).

import { ACROSS_ARITY, ENGINE_ONLY_ACROSS, canBeOver, canonicalFunctionName, parseExpression, type ExprNode } from "./engine";
import { jsRegexToPython } from "./regexPython";

/** `dates`, `text` and `rows` say which of the optional parts of the Python runtime the expression calls, which a script must then include. */
export type FormulaPandasOutcome = { ok: true; expression: string; dates: boolean; text: boolean; rows: boolean } | { ok: false; reason: string };

class Refusal extends Error {}
const refuse = (why: string): never => {
  throw new Refusal(why);
};

const py = (text: string): string => JSON.stringify(text);

/** [fewest, most] values each function takes; a call with another count is left to the formula engine, which has its own ideas about the missing ones. */
const ARITY: Record<string, [number, number]> = {
  ABS: [1, 1], SIGN: [1, 1], FLOOR: [1, 1], INT: [1, 1], CEIL: [1, 1], SQRT: [1, 1], PI: [0, 0],
  ROUND: [1, 2], ROUNDUP: [1, 2], ROUNDDOWN: [1, 2], TRUNC: [1, 2], MROUND: [2, 2], POWER: [2, 2], MOD: [2, 2], QUOTIENT: [2, 2], ADD: [2, 2], SUBTRACT: [2, 2], MULTIPLY: [2, 2],
  EXP: [1, 1], LN: [1, 1], LOG10: [1, 1], LOG2: [1, 1], LOG: [1, 2], SIN: [1, 1], COS: [1, 1], TAN: [1, 1], DIVIDE: [2, 3], CLAMP: [3, 3], MIN: [1, 99], MAX: [1, 99], BIN: [2, 5],
  LEN: [1, 1], UPPER: [1, 1], LOWER: [1, 1], TRIM: [1, 2], LEFT: [2, 2], RIGHT: [2, 2], SUBSTRING: [2, 3], REPLACE: [3, 3], CONCAT: [0, 99],
  CONTAINS: [2, 2], STARTSWITH: [2, 2], ENDSWITH: [2, 2],
  PROPER: [1, 1], CLEAN: [1, 1], TEXT: [1, 2], VALUE: [1, 1], FIND: [2, 3], SEARCH: [2, 3], TEXTBEFORE: [2, 3], TEXTAFTER: [2, 3], TEXTBETWEEN: [3, 3], SPLIT: [2, 3], TEXTJOIN: [2, 99],
  REPT: [2, 2], PADLEFT: [2, 3], PADRIGHT: [2, 3], EXACT: [2, 2],
  TODAY: [0, 0], NOW: [0, 0], DATE: [3, 3], DATEVALUE: [1, 1], YEAR: [1, 1], QUARTER: [1, 1], MONTH: [1, 1], MONTHNAME: [1, 1], DAY: [1, 1], HOUR: [1, 1], MINUTE: [1, 1], SECOND: [1, 1],
  WEEKNUM: [1, 1], WEEKDAY: [1, 2], DAYNAME: [1, 1], DATEADD: [2, 3], DATEDIFF: [2, 3], EOMONTH: [1, 2], DATETRUNC: [1, 2],
  ISNULL: [1, 1], IFNULL: [2, 2], COALESCE: [0, 99], AND: [0, 99], OR: [0, 99], XOR: [0, 99], ISNUMBER: [1, 1], ISTEXT: [1, 1], IN: [1, 99], BETWEEN: [3, 3],
};

const DATE_FUNCTIONS = new Set(["TODAY", "NOW", "DATE", "DATEVALUE", "YEAR", "QUARTER", "MONTH", "MONTHNAME", "DAY", "HOUR", "MINUTE", "SECOND", "WEEKNUM", "WEEKDAY", "DAYNAME", "DATEADD", "DATEDIFF", "EOMONTH", "DATETRUNC"]);
const TEXT_FUNCTIONS = new Set(["PROPER", "CLEAN", "TEXT", "VALUE", "FIND", "SEARCH", "TEXTBEFORE", "TEXTAFTER", "TEXTBETWEEN", "SPLIT", "TEXTJOIN", "REPT", "PADLEFT", "PADRIGHT", "EXACT"]);
const ROW_FUNCTIONS = new Set(["BIN"]);

const SUMMARIES = new Set(["SUM", "AVG", "COUNT", "COUNTBLANK", "DISTINCTCOUNT", "MEDIAN", "MODE", "STDEV", "STDEVP", "VAR", "VARP", "PRODUCT", "PERCENTILE", "MIN", "MAX"]);
const CONDITIONAL: Record<string, string> = { COUNTIF: "COUNTROWS", SUMIF: "SUM", AVERAGEIF: "AVG", MINIF: "MIN", MAXIF: "MAX", DISTINCTCOUNTIF: "DISTINCTCOUNT" };

class Translator {
  usesDates = false;
  usesText = false;
  usesRows = false;
  /** The table the summaries read: `df`, or the rows a CALCULATE kept. */
  private rows = "df";
  /** The True/False mask of those rows over `df`, inside a CALCULATE. */
  private keep: string | null = null;
  private depth = 0;
  private inOver = false;
  /** Inside a recurrence: PREVIOUS_VALUE is the variable that holds the result for the row before. */
  private previous = false;

  expr(node: ExprNode): string {
    switch (node.t) {
      case "num":
        return Number.isFinite(node.v) ? JSON.stringify(node.v) : refuse("a number too large to write down");
      case "str":
        return py(node.v);
      case "bool":
        return node.v ? "True" : "False";
      case "field":
        return `_f_col(df, ${py(node.name)})`;
      case "unary":
        return node.op === "-" ? `_f_neg(${this.expr(node.a)})` : `_f_not(${this.expr(node.a)})`;
      case "bin":
        return this.binary(node.op, this.expr(node.a), this.expr(node.b));
      case "if":
        return this.choose(node.branches.map((b) => ({ cond: this.expr(b.cond), value: this.expr(b.then) })), node.else ? this.expr(node.else) : "None");
      case "call":
        return this.call(node);
      case "over":
        return this.over(node);
      case "lod":
        return refuse("a level of detail ({FIXED …}, {INCLUDE …}, {EXCLUDE …}); use a Window or Group step in Python");
    }
  }

  private choose(branches: { cond: string; value: string }[], otherwise: string): string {
    return `_f_choose([${branches.map((b) => `_f_truthy(${b.cond})`).join(", ")}], [${branches.map((b) => b.value).join(", ")}], ${otherwise})`;
  }

  private binary(op: string, a: string, b: string): string {
    switch (op) {
      case "and":
        return `_f_and(${a}, ${b})`;
      case "or":
        return `_f_or(${a}, ${b})`;
      case "+":
        return `_f_plus(${a}, ${b})`;
      case "-":
      case "*":
      case "/":
      case "%":
        return `_f_arith(${py(op)}, ${a}, ${b})`;
      case "==":
        return `_f_equal(${a}, ${b})`;
      case "!=":
        return `_f_not(_f_equal(${a}, ${b}))`;
      case ">":
      case ">=":
      case "<":
      case "<=":
        return `_f_order(${py(op)}, ${a}, ${b})`;
      default:
        return refuse(`the operator ${op}`);
    }
  }

  private column(node: ExprNode, name: string): string {
    if (node?.t !== "field") return refuse(`${name} of something other than one column`);
    return py(node.name);
  }

  /** A value that depends on which rows a CALCULATE kept: a column of True/False over `df` is cut down to those rows. */
  private within(mask: string): string {
    return this.keep ? `_f_sub(${mask}, ${this.keep})` : mask;
  }

  /** AVG([price]) OVER ([region]): the call worked out on each group of rows that share a value in the columns named, with `df` standing for the group. */
  private over(node: Extract<ExprNode, { t: "over" }>): string {
    if (this.inOver) return refuse("OVER inside OVER");
    if (this.keep !== null) return refuse("OVER inside CALCULATE");
    if (!canBeOver(node.call.name)) return refuse(`OVER after ${node.call.name}`);
    this.usesRows = true;
    this.inOver = true;
    try {
      return `_f_over(df, [${node.by.map(py).join(", ")}], lambda df: ${this.call(node.call)})`;
    } finally {
      this.inOver = false;
    }
  }

  /** CALCULATE(measure, filter, ...): the measure worked out with its summaries on the rows that meet every filter. ALL() goes back to the rows in view before it. */
  private calculate(node: Extract<ExprNode, { t: "call" }>): string {
    if (node.args.length < 1) return refuse("CALCULATE with no measure");
    const conditions = node.args.slice(1).map((filter) => {
      const named = filter.t === "call" ? canonicalFunctionName(filter.name) : "";
      if (named === "ALL") return filter.t === "call" && filter.args.length > 0 ? refuse("ALL with columns") : "None";
      // In a calculated column ALLEXCEPT keeps the rows that share the row's own value in the columns named (the engine's context transition), so the answer differs from row to row: SQL writes
      // that as a window over those columns (lib/formula/sql.ts); this view does not write it, and says so rather than show the answer for every row.
      if (named === "ALLEXCEPT") return refuse("ALLEXCEPT, which keeps the rows that share a row's own value in the columns named");
      return this.expr(filter);
    });
    const [outerRows, outerKeep] = [this.rows, this.keep];
    this.usesRows = true;
    this.depth++;
    const [rows, keep] = [`rows${this.depth}`, `keep${this.depth}`];
    this.rows = rows;
    this.keep = keep;
    try {
      return `_f_calc(df, ${outerKeep ?? "None"}, [${conditions.join(", ")}], lambda ${rows}, ${keep}: ${this.expr(node.args[0])})`;
    } finally {
      this.rows = outerRows;
      this.keep = outerKeep;
      this.depth--;
    }
  }

  /** A formula that reads its own result for the row before: worked out one row at a time, in order, by _f_recurrence. The formula itself must be about the one row (no summary, no function of the other rows). */
  recurrence(ast: ExprNode): string {
    const calls = previousValueCalls(ast);
    const firsts = new Set(calls.map((c) => JSON.stringify(c.args)));
    if (calls.some((c) => c.args.length !== 1) || firsts.size > 1) return refuse("PREVIOUS_VALUE with different values for the first row");
    const unsafe = (n: ExprNode): boolean => {
      switch (n.t) {
        case "call": {
          const name = canonicalFunctionName(n.name);
          return SUMMARIES.has(name) && (name !== "MIN" && name !== "MAX" ? true : n.args.length === 1 && n.args[0].t === "field") || name === "COUNTROWS" || name in CONDITIONAL || name in ACROSS_ARITY || name === "CALCULATE" || n.args.some(unsafe);
        }
        case "unary":
          return unsafe(n.a);
        case "bin":
          return unsafe(n.a) || unsafe(n.b);
        case "if":
          return n.branches.some((b) => unsafe(b.cond) || unsafe(b.then)) || (n.else ? unsafe(n.else) : false);
        case "over":
        case "lod":
          return true;
        default:
          return false;
      }
    };
    if (unsafe(ast)) return refuse("PREVIOUS_VALUE next to a summary or a function of the other rows");
    this.usesRows = true;
    this.previous = true;
    const first = this.expr(calls[0].args[0]);
    this.previous = true;
    const body = this.expr(ast);
    this.previous = false;
    return `_f_recurrence(df, lambda df, _prev: ${body}, lambda df: ${first})`;
  }

  /** ROWNUMBER, RANK, RUNNINGTOTAL and the rest of the functions of the rows around a row. */
  private across(name: string, node: Extract<ExprNode, { t: "call" }>): string {
    if (this.keep !== null) return refuse("a row function inside CALCULATE");
    const [min, max] = ACROSS_ARITY[name];
    const n = node.args.length;
    if (ENGINE_ONLY_ACROSS.has(name)) return refuse(`the function ${name}`);
    if (n < min || n > max) return refuse(`${name} with ${n} values`);
    this.usesRows = true;
    if (name === "ROWNUMBER") return '_f_across("ROWNUMBER", df)';
    const extra = node.args[1] ? this.expr(node.args[1]) : name === "RANK" ? "True" : name === "PREVIOUS" || name === "NEXT" ? "1" : "None";
    return `_f_across(${py(name)}, df, ${this.column(node.args[0], name)}, ${extra})`;
  }

  private call(node: Extract<ExprNode, { t: "call" }>): string {
    const name = canonicalFunctionName(node.name);
    const n = node.args.length;
    const a = (i: number) => this.expr(node.args[i]);
    const all = () => node.args.map((_, i) => a(i));

    if (SUMMARIES.has(name) && (name !== "MIN" && name !== "MAX" ? true : n === 1 && node.args[0].t === "field")) {
      if (n !== (name === "PERCENTILE" ? 2 : 1)) return refuse(`${name} with ${n} values`);
      return `_f_agg(${py(name)}, ${this.rows}, ${this.column(node.args[0], name)}${name === "PERCENTILE" ? `, ${a(1)}` : ""})`;
    }
    if (name === "COUNTROWS") return n === 0 ? `_f_agg("COUNTROWS", ${this.rows}, "")` : refuse(`COUNTROWS with ${n} values`);
    if (name in CONDITIONAL) {
      const counting = CONDITIONAL[name] === "COUNTROWS";
      if (n !== (counting ? 1 : 2)) return refuse(`${name} with ${n} values`);
      const column = counting ? '""' : this.column(node.args[0], name);
      return `_f_agg(${py(CONDITIONAL[name])}, ${this.rows}, ${column}, None, ${this.within(`_f_truthy(${a(n - 1)})`)})`;
    }
    if (name === "PREVIOUS_VALUE") return this.previous ? "_prev" : refuse("PREVIOUS_VALUE outside a formula that is worked out row by row");
    if (name in ACROSS_ARITY) return this.across(name, node);
    if (name === "CALCULATE") return this.calculate(node);

    switch (name) {
      case "IF":
      case "IIF":
        if (n < 2 || n > 3) return refuse(`${name} with ${n} values`);
        return this.choose([{ cond: a(0), value: a(1) }], n > 2 ? a(2) : "None");
      case "IFS": {
        const branches: { cond: string; value: string }[] = [];
        for (let i = 0; i + 1 < n; i += 2) branches.push({ cond: a(i), value: a(i + 1) });
        return this.choose(branches, "None");
      }
      case "SWITCH": {
        if (n < 1) return refuse("SWITCH with nothing to switch on");
        const value = a(0);
        const branches: { cond: string; value: string }[] = [];
        let i = 1;
        for (; i + 1 < n; i += 2) branches.push({ cond: `_f_equal(${value}, ${a(i)})`, value: a(i + 1) });
        return this.choose(branches, i < n ? a(i) : "None");
      }
      case "IFERROR":
        return n === 2 ? `_f_fn_IFNULL(${a(0)}, ${a(1)})` : refuse(`IFERROR with ${n} values`);
      case "BLANK":
        return "None";
      case "FIRST":
      case "LAST":
        if (n !== 1) return refuse(`${name} with ${n} values`);
        this.usesRows = true;
        return `_f_first_last(${py(name)}, ${this.rows}, ${this.column(node.args[0], name)})`;
      case "CORREL":
        if (n !== 2) return refuse(`CORREL with ${n} values`);
        this.usesRows = true;
        return `_f_correl(${this.rows}, ${this.column(node.args[0], name)}, ${this.column(node.args[1], name)})`;
      case "RAND":
      case "RANDBETWEEN":
        if (n !== (name === "RAND" ? 0 : 2)) return refuse(`${name} with ${n} values`);
        if (this.keep !== null) return refuse(`${name} inside CALCULATE`);
        this.usesRows = true;
        return name === "RAND" ? `_f_rand(df, ${node.slot ?? 0})` : `_f_randbetween(df, ${node.slot ?? 0}, ${a(0)}, ${a(1)})`;
      case "REGEXMATCH":
      case "REGEXEXTRACT":
      case "REGEXREPLACE": {
        if (n !== (name === "REGEXREPLACE" ? 3 : 2)) return refuse(`${name} with ${n} values`);
        const pattern = node.args[1];
        if (pattern.t !== "str") return refuse(`${name} with a pattern that is not written in the formula`);
        const converted = jsRegexToPython(pattern.v);
        if (converted === null) return refuse(`${name} with a pattern that Python reads differently (a lookbehind, a letter escape, a backreference to a missing group)`);
        this.usesText = true;
        const helper = { REGEXMATCH: "_f_regexmatch", REGEXEXTRACT: "_f_regexextract", REGEXREPLACE: "_f_regexreplace" }[name];
        return `${helper}(${a(0)}, ${py(converted)}${name === "REGEXREPLACE" ? `, ${a(2)}` : ""})`;
      }
      default:
    }

    const arity = ARITY[name];
    if (!arity) return refuse(`the function ${name}`);
    if (n < arity[0] || n > arity[1]) return refuse(`${name} with ${n} values`);
    if (DATE_FUNCTIONS.has(name)) this.usesDates = true;
    if (TEXT_FUNCTIONS.has(name)) this.usesText = true;
    if (ROW_FUNCTIONS.has(name)) this.usesRows = true;
    // TEXT formats dates too.
    if (name === "TEXT") this.usesDates = true;
    if (name === "DIVIDE" && n === 3) return `_f_fn_DIVIDE(${a(0)}, ${a(1)}, ${a(2)}, True)`;
    if (name === "SUBSTRING" && n === 3) return `_f_fn_SUBSTRING(${a(0)}, ${a(1)}, ${a(2)}, True)`;
    return `_f_fn_${name}(${all().join(", ")})`;
  }
}

/** The pandas expression for a formula, over `df`, or the reason it is not translated. */
function previousValueCalls(ast: ExprNode): Extract<ExprNode, { t: "call" }>[] {
  const found: Extract<ExprNode, { t: "call" }>[] = [];
  const walk = (n: ExprNode): void => {
    switch (n.t) {
      case "call":
        if (canonicalFunctionName(n.name) === "PREVIOUS_VALUE") found.push(n);
        return n.args.forEach(walk);
      case "unary":
        return walk(n.a);
      case "bin":
        walk(n.a);
        return walk(n.b);
      case "if":
        for (const b of n.branches) (walk(b.cond), walk(b.then));
        return n.else ? walk(n.else) : undefined;
      case "over":
        return walk(n.call);
      case "lod":
        return walk(n.body);
      default:
    }
  };
  walk(ast);
  return found;
}

export function formulaToPandas(expression: string): FormulaPandasOutcome {
  let ast: ExprNode;
  try {
    ast = parseExpression(expression);
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
  try {
    const translator = new Translator();
    const expression = previousValueCalls(ast).length > 0 ? translator.recurrence(ast) : translator.expr(ast);
    return { ok: true, expression, dates: translator.usesDates, text: translator.usesText, rows: translator.usesRows };
  } catch (error) {
    if (error instanceof Refusal) return { ok: false, reason: error.message };
    throw error;
  }
}

/** The lines that add a Custom column to `df`: the column goes last, and one that replaces a column of the same name moves to the end too, as in the app. */
export function deriveColumnLines(outputName: string, expression: string): string[] {
  return [`_value = _f_finish(${expression}, df)`, `df = df.drop(columns=[${py(outputName)}], errors="ignore")`, `df[${py(outputName)}] = _value`];
}
