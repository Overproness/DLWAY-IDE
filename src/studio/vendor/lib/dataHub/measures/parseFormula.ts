// Milestone 4 — the measures formula language (design artboard 10a: "measures feed notebooks &
// BI", the plan's own "DAX-like grammar → AST → validator → DuckDB SQL, with measures as
// context-filtered aggregates and CALCULATE as filter-context rewriting"). This file is stage 1
// of 3 (parse → validateFormula.ts → compileFormula.ts, kept as separate modules the same way
// this session's every other multi-stage pipeline is — detectRelations.ts's own name-match/
// value-containment split, qualityIssues.ts's detection/fix split).
//
// Hand-rolled tokenizer + recursive-descent parser, not a parser-generator library — this
// codebase's own established precedent for a narrow, well-understood grammar (glob.ts,
// parseSqlToSteps.ts) still holds, but the real evidence it holds here is
// components/studio/dashboard/calculatedFields.ts: an existing hand-rolled tokenizer +
// precedence-climbing recursive descent + AST + function-call parser already proven correct in
// this exact codebase for a comparably-shaped grammar (arithmetic, comparisons, function calls).
// That file's own approach — not glob.ts's flat regex — is the real structural precedent here;
// it isn't reused directly because it's a row-wise JS evaluator with no aggregation/filter-context
// concept and a different field-reference syntax ([Bracketed] vs. this grammar's table.column).
//
// Deliberately scoped grammar for this pass, disclosed rather than silently narrower than DAX:
//   formula       := expr
//   expr          := term (("+"|"-") term)*
//   term          := unary (("*"|"/") unary)*
//   unary         := "-" unary | primary
//   primary       := NUMBER | STRING | aggregateCall | calculateCall | "(" expr ")"
//   aggregateCall := ("SUM"|"AVG"|"MIN"|"MAX") "(" columnRef ")"
//                  | "COUNT" "(" (columnRef | tableRef) ")"
//   calculateCall := "CALCULATE" "(" expr ("," filterArg)* ")"
//   filterArg     := columnRef compareOp literal
//   columnRef     := IDENT "." IDENT
//   tableRef      := IDENT
//   compareOp     := "=" | "==" | "!=" | "<>" | "<=" | ">=" | "<" | ">"
//   literal       := NUMBER | STRING
// NOT built, disclosed rather than silently missing: nested/nestable measure references (a
// measure calling another measure by name — real DAX leans on this heavily); iterator functions
// (SUMX/AVERAGEX, which need per-row context, not just a table-wide aggregate); IF/SWITCH
// branching (calculatedFields.ts already proves this is addable later — its own IF/THEN/ELSEIF
// parsing is a real precedent to extend from, not attempted here); VAR/RETURN; and CALCULATE
// filters that are themselves compound (AND/OR) rather than one bare comparison per filter arg.

export type AggregateFn = "SUM" | "AVG" | "MIN" | "MAX" | "COUNT";
const AGGREGATE_FNS = new Set<AggregateFn>(["SUM", "AVG", "MIN", "MAX", "COUNT"]);

export type CompareOp = "=" | "!=" | "<" | ">" | "<=" | ">=";

export interface FilterArg {
  table: string;
  column: string;
  op: CompareOp;
  value: number | string;
}

export type FormulaNode =
  | { kind: "number"; value: number }
  | { kind: "string"; value: string }
  | { kind: "unaryMinus"; operand: FormulaNode }
  | { kind: "binary"; op: "+" | "-" | "*" | "/"; left: FormulaNode; right: FormulaNode }
  | { kind: "aggregate"; fn: AggregateFn; table: string; column: string | null }
  | { kind: "calculate"; expr: FormulaNode; filters: FilterArg[] };

export type ParseResult = { ok: true; node: FormulaNode } | { ok: false; message: string; pos: number };

type TokenKind = "num" | "str" | "ident" | "op" | "lparen" | "rparen" | "comma" | "dot" | "eof";
interface Token {
  kind: TokenKind;
  value: string;
  pos: number;
}

class FormulaSyntaxError extends Error {
  constructor(
    message: string,
    public pos: number,
  ) {
    super(message);
  }
}

const TWO_CHAR_OPS = new Set(["==", "!=", "<>", "<=", ">="]);

function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const n = text.length;
  while (i < n) {
    const c = text[i];
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (/[0-9]/.test(c) || (c === "." && /[0-9]/.test(text[i + 1] ?? ""))) {
      const start = i;
      while (i < n && /[0-9]/.test(text[i])) i++;
      if (text[i] === "." && /[0-9]/.test(text[i + 1] ?? "")) {
        i++;
        while (i < n && /[0-9]/.test(text[i])) i++;
      }
      tokens.push({ kind: "num", value: text.slice(start, i), pos: start });
      continue;
    }
    // Backticks quote dataset/column names containing spaces, dots or punctuation.
    // Doubled backticks escape a backtick inside the name.
    if (c === "`") {
      const start = i++;
      let value = "";
      let closed = false;
      while (i < n) {
        if (text[i] === "`") {
          if (text[i + 1] === "`") { value += "`"; i += 2; continue; }
          i++;
          closed = true;
          break;
        }
        value += text[i++];
      }
      if (!closed) throw new FormulaSyntaxError(`Unterminated quoted name starting at position ${start}`, start);
      if (!value) throw new FormulaSyntaxError("A quoted name cannot be empty", start);
      tokens.push({ kind: "ident", value, pos: start });
      continue;
    }
    if (c === '"' || c === "'") {
      const quote = c;
      const start = i;
      i++;
      let value = "";
      while (i < n && text[i] !== quote) {
        value += text[i];
        i++;
      }
      if (i >= n) throw new FormulaSyntaxError(`Unterminated string starting at position ${start}`, start);
      i++; // consume closing quote
      tokens.push({ kind: "str", value, pos: start });
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      const start = i;
      while (i < n && /[A-Za-z0-9_]/.test(text[i])) i++;
      tokens.push({ kind: "ident", value: text.slice(start, i), pos: start });
      continue;
    }
    if (c === "(") {
      tokens.push({ kind: "lparen", value: c, pos: i });
      i++;
      continue;
    }
    if (c === ")") {
      tokens.push({ kind: "rparen", value: c, pos: i });
      i++;
      continue;
    }
    if (c === ",") {
      tokens.push({ kind: "comma", value: c, pos: i });
      i++;
      continue;
    }
    if (c === ".") {
      tokens.push({ kind: "dot", value: c, pos: i });
      i++;
      continue;
    }
    if ("+-*/".includes(c)) {
      tokens.push({ kind: "op", value: c, pos: i });
      i++;
      continue;
    }
    if ("=<>!".includes(c)) {
      const two = text.slice(i, i + 2);
      if (TWO_CHAR_OPS.has(two)) {
        tokens.push({ kind: "op", value: two, pos: i });
        i += 2;
        continue;
      }
      if (c === "=" || c === "<" || c === ">") {
        tokens.push({ kind: "op", value: c, pos: i });
        i++;
        continue;
      }
      throw new FormulaSyntaxError(`Unexpected character "${c}" at position ${i}`, i);
    }
    throw new FormulaSyntaxError(`Unexpected character "${c}" at position ${i}`, i);
  }
  tokens.push({ kind: "eof", value: "", pos: n });
  return tokens;
}

const COMPARE_OP_TEXT: Record<string, CompareOp> = {
  "=": "=",
  "==": "=",
  "!=": "!=",
  "<>": "!=",
  "<": "<",
  ">": ">",
  "<=": "<=",
  ">=": ">=",
};

class Parser {
  private tokens: Token[];
  private i = 0;

  constructor(tokens: Token[]) {
    this.tokens = tokens;
  }

  private peek(): Token {
    return this.tokens[this.i];
  }

  private advance(): Token {
    return this.tokens[this.i++];
  }

  private expect(kind: TokenKind, what: string): Token {
    const t = this.peek();
    if (t.kind !== kind) throw new FormulaSyntaxError(`Expected ${what} but found "${t.value || "end of formula"}"`, t.pos);
    return this.advance();
  }

  parseFormula(): FormulaNode {
    const node = this.parseExpr();
    this.expect("eof", "end of formula");
    return node;
  }

  private parseExpr(): FormulaNode {
    let left = this.parseTerm();
    while (this.peek().kind === "op" && (this.peek().value === "+" || this.peek().value === "-")) {
      const op = this.advance().value as "+" | "-";
      const right = this.parseTerm();
      left = { kind: "binary", op, left, right };
    }
    return left;
  }

  private parseTerm(): FormulaNode {
    let left = this.parseUnary();
    while (this.peek().kind === "op" && (this.peek().value === "*" || this.peek().value === "/")) {
      const op = this.advance().value as "*" | "/";
      const right = this.parseUnary();
      left = { kind: "binary", op, left, right };
    }
    return left;
  }

  private parseUnary(): FormulaNode {
    if (this.peek().kind === "op" && this.peek().value === "-") {
      this.advance();
      return { kind: "unaryMinus", operand: this.parseUnary() };
    }
    return this.parsePrimary();
  }

  private parsePrimary(): FormulaNode {
    const t = this.peek();
    if (t.kind === "num") {
      this.advance();
      return { kind: "number", value: Number(t.value) };
    }
    if (t.kind === "str") {
      this.advance();
      return { kind: "string", value: t.value };
    }
    if (t.kind === "lparen") {
      this.advance();
      const node = this.parseExpr();
      this.expect("rparen", '")"');
      return node;
    }
    if (t.kind === "ident") {
      const upper = t.value.toUpperCase();
      if (upper === "CALCULATE") return this.parseCalculateCall();
      if (AGGREGATE_FNS.has(upper as AggregateFn)) return this.parseAggregateCall(upper as AggregateFn);
      throw new FormulaSyntaxError(
        `Unknown function or unexpected name "${t.value}", every column reference must be inside an aggregate like SUM(table.column)`,
        t.pos,
      );
    }
    throw new FormulaSyntaxError(`Unexpected "${t.value || "end of formula"}", expected a number, string, or function call`, t.pos);
  }

  /** table "." column, or a bare table name when `allowBareTable` (only COUNT(table) permits this
   *  — every other aggregate needs a real column to aggregate). */
  private parseIdentPath(allowBareTable: boolean, context: string): { table: string; column: string | null } {
    const tableTok = this.expect("ident", "a table or column name");
    if (this.peek().kind === "dot") {
      this.advance();
      const colTok = this.expect("ident", "a column name after \".\"");
      return { table: tableTok.value, column: colTok.value };
    }
    if (!allowBareTable) {
      throw new FormulaSyntaxError(`${context} needs a column, like ${tableTok.value}.someColumn, a bare table name isn't enough`, tableTok.pos);
    }
    return { table: tableTok.value, column: null };
  }

  private parseAggregateCall(fn: AggregateFn): FormulaNode {
    this.advance(); // the function name identifier
    this.expect("lparen", '"(" after ' + fn);
    const { table, column } = this.parseIdentPath(fn === "COUNT", `${fn}(...)`);
    this.expect("rparen", '")"');
    return { kind: "aggregate", fn, table, column };
  }

  private parseCalculateCall(): FormulaNode {
    this.advance(); // "CALCULATE"
    this.expect("lparen", '"(" after CALCULATE');
    const expr = this.parseExpr();
    const filters: FilterArg[] = [];
    while (this.peek().kind === "comma") {
      this.advance();
      filters.push(this.parseFilterArg());
    }
    this.expect("rparen", '")"');
    return { kind: "calculate", expr, filters };
  }

  private parseFilterArg(): FilterArg {
    const { table, column } = this.parseIdentPath(false, "A CALCULATE filter");
    const opTok = this.peek();
    if (opTok.kind !== "op" || !(opTok.value in COMPARE_OP_TEXT)) {
      throw new FormulaSyntaxError(`Expected a comparison (=, !=, <, >, <=, >=) after ${table}.${column} in CALCULATE`, opTok.pos);
    }
    this.advance();
    const op = COMPARE_OP_TEXT[opTok.value];
    const litTok = this.peek();
    let value: number | string;
    if (litTok.kind === "num") {
      value = Number(this.advance().value);
    } else if (litTok.kind === "str") {
      value = this.advance().value;
    } else {
      throw new FormulaSyntaxError(`Expected a number or string after "${opTok.value}" in a CALCULATE filter`, litTok.pos);
    }
    return { table: table!, column: column!, op, value };
  }
}

/** Parses a formula string into an AST — never throws; a syntax error comes back as
 *  `{ok: false, message, pos}` for direct display next to the input the user typed. */
export function parseFormula(text: string): ParseResult {
  if (text.trim().length === 0) return { ok: false, message: "Formula is empty", pos: 0 };
  try {
    const tokens = tokenize(text);
    const node = new Parser(tokens).parseFormula();
    return { ok: true, node };
  } catch (err) {
    if (err instanceof FormulaSyntaxError) return { ok: false, message: err.message, pos: err.pos };
    return { ok: false, message: err instanceof Error ? err.message : String(err), pos: 0 };
  }
}
