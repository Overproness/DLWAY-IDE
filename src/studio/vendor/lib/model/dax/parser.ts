// A reader for the DAX subset the semantic model runs: expressions (`CALCULATE([Sales], Date[Year] = 2024)`, `VAR … RETURN …`, table constructors, `IN`) and queries (`DEFINE MEASURE … EVALUATE … ORDER BY …`).
// Names are case-insensitive, as in DAX; `'Table name'[Column]` and `[Measure]` are one token each.

import { DaxSyntaxError, type BinOp, type Definition, type Node, type OrderBy, type Query, type Statement } from "./ast";

type Token =
  | { k: "num"; v: number; pos: number }
  | { k: "str"; v: string; pos: number }
  | { k: "ident"; v: string; pos: number }
  | { k: "quoted"; v: string; pos: number }
  | { k: "bracket"; v: string; pos: number }
  | { k: "op"; v: string; pos: number }
  | { k: "eof"; pos: number };

const OPERATORS = ["<>", "<=", ">=", "==", "&&", "||", "+", "-", "*", "/", "^", "&", "=", "<", ">", "(", ")", ",", "{", "}"];

function isIdentStart(ch: string): boolean {
  return /[\p{L}_]/u.test(ch);
}
function isIdentPart(ch: string): boolean {
  return /[\p{L}\p{N}_.]/u.test(ch);
}

export function tokenize(source: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  const n = source.length;
  while (i < n) {
    const ch = source[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if ((ch === "/" && source[i + 1] === "/") || (ch === "-" && source[i + 1] === "-")) {
      while (i < n && source[i] !== "\n") i++;
      continue;
    }
    if (ch === "/" && source[i + 1] === "*") {
      const end = source.indexOf("*/", i + 2);
      if (end < 0) throw new DaxSyntaxError("A comment that starts with /* is never closed.", i);
      i = end + 2;
      continue;
    }
    if (/\d/.test(ch) || (ch === "." && /\d/.test(source[i + 1] ?? ""))) {
      const m = /^(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?/.exec(source.slice(i));
      if (!m) throw new DaxSyntaxError("Not a number.", i);
      out.push({ k: "num", v: Number(m[0]), pos: i });
      i += m[0].length;
      continue;
    }
    if (ch === '"') {
      let j = i + 1;
      let text = "";
      for (;;) {
        if (j >= n) throw new DaxSyntaxError('A text that starts with " is never closed.', i);
        if (source[j] === '"') {
          if (source[j + 1] === '"') {
            text += '"';
            j += 2;
            continue;
          }
          break;
        }
        text += source[j++];
      }
      out.push({ k: "str", v: text, pos: i });
      i = j + 1;
      continue;
    }
    if (ch === "'") {
      let j = i + 1;
      let text = "";
      for (;;) {
        if (j >= n) throw new DaxSyntaxError("A table name that starts with ' is never closed.", i);
        if (source[j] === "'") {
          if (source[j + 1] === "'") {
            text += "'";
            j += 2;
            continue;
          }
          break;
        }
        text += source[j++];
      }
      out.push({ k: "quoted", v: text, pos: i });
      i = j + 1;
      continue;
    }
    if (ch === "[") {
      let j = i + 1;
      let text = "";
      for (;;) {
        if (j >= n) throw new DaxSyntaxError("A name that starts with [ is never closed with ].", i);
        if (source[j] === "]") {
          if (source[j + 1] === "]") {
            text += "]";
            j += 2;
            continue;
          }
          break;
        }
        text += source[j++];
      }
      out.push({ k: "bracket", v: text, pos: i });
      i = j + 1;
      continue;
    }
    if (isIdentStart(ch)) {
      let j = i + 1;
      while (j < n && isIdentPart(source[j])) j++;
      // A trailing dot is not part of the name ("Table.[x]" is not DAX, but "a." would otherwise swallow the dot).
      while (source[j - 1] === ".") j--;
      out.push({ k: "ident", v: source.slice(i, j), pos: i });
      i = j;
      continue;
    }
    const op = OPERATORS.find((o) => source.startsWith(o, i));
    if (op) {
      out.push({ k: "op", v: op, pos: i });
      i += op.length;
      continue;
    }
    throw new DaxSyntaxError(`Unexpected character "${ch}".`, i);
  }
  out.push({ k: "eof", pos: n });
  return out;
}

const upper = (s: string): string => s.toUpperCase();

class Parser {
  private p = 0;
  constructor(private readonly tokens: Token[], private readonly source: string) {}

  private get tok(): Token {
    return this.tokens[this.p];
  }
  private peek(offset = 1): Token {
    return this.tokens[Math.min(this.p + offset, this.tokens.length - 1)];
  }
  private next(): Token {
    return this.tokens[this.p++];
  }
  private isOp(v: string): boolean {
    return this.tok.k === "op" && this.tok.v === v;
  }
  private isWord(word: string): boolean {
    return this.tok.k === "ident" && upper(this.tok.v) === word;
  }
  private expectOp(v: string): void {
    if (!this.isOp(v)) this.fail(`Expected "${v}"`);
    this.p++;
  }
  fail(what: string): never {
    const t = this.tok;
    const found = t.k === "eof" ? "the end of the formula" : t.k === "op" ? `"${t.v}"` : t.k === "bracket" ? `[${t.v}]` : t.k === "str" ? `"${t.v}"` : String("v" in t ? t.v : "");
    throw new DaxSyntaxError(`${what}, found ${found}.`, t.pos);
  }

  atEnd(): boolean {
    return this.tok.k === "eof";
  }

  /** A whole expression, possibly starting with VAR. */
  expression(): Node {
    if (this.isWord("VAR")) {
      const decls: { name: string; value: Node }[] = [];
      while (this.isWord("VAR")) {
        this.p++;
        const name = this.next();
        if (name.k !== "ident") this.fail("Expected a name after VAR");
        this.expectOp("=");
        decls.push({ name: name.v, value: this.expression() });
      }
      if (!this.isWord("RETURN")) this.fail("Expected RETURN after the VAR declarations");
      this.p++;
      return { t: "let", decls, body: this.expression() };
    }
    return this.or();
  }

  private or(): Node {
    let a = this.and();
    while (this.isOp("||")) {
      this.p++;
      a = { t: "bin", op: "||", a, b: this.and() };
    }
    return a;
  }
  private and(): Node {
    let a = this.comparison();
    while (this.isOp("&&")) {
      this.p++;
      a = { t: "bin", op: "&&", a, b: this.comparison() };
    }
    return a;
  }
  private comparison(): Node {
    let a = this.concat();
    for (;;) {
      const t = this.tok;
      if (t.k === "op" && ["=", "==", "<>", "<", ">", "<=", ">="].includes(t.v)) {
        this.p++;
        a = { t: "bin", op: t.v as BinOp, a, b: this.concat() };
      } else if (this.isWord("IN")) {
        this.p++;
        a = { t: "in", a, b: this.concat() };
      } else if (this.isWord("NOT") && upper(String((this.peek() as { v?: string }).v ?? "")) === "IN") {
        this.p += 2;
        a = { t: "unary", op: "not", a: { t: "in", a, b: this.concat() } };
      } else return a;
    }
  }
  private concat(): Node {
    let a = this.additive();
    while (this.isOp("&")) {
      this.p++;
      a = { t: "bin", op: "&", a, b: this.additive() };
    }
    return a;
  }
  private additive(): Node {
    let a = this.multiplicative();
    while (this.isOp("+") || this.isOp("-")) {
      const op = (this.next() as { v: string }).v as BinOp;
      a = { t: "bin", op, a, b: this.multiplicative() };
    }
    return a;
  }
  private multiplicative(): Node {
    let a = this.unary();
    while (this.isOp("*") || this.isOp("/")) {
      const op = (this.next() as { v: string }).v as BinOp;
      a = { t: "bin", op, a, b: this.unary() };
    }
    return a;
  }
  private unary(): Node {
    // NOT written without parentheses: NOT ISBLANK(x), NOT a = b.
    if (this.isWord("NOT") && !(this.peek().k === "op" && (this.peek() as { v: string }).v === "(")) {
      this.p++;
      return { t: "unary", op: "not", a: this.comparison() };
    }
    if (this.isOp("-")) {
      this.p++;
      return { t: "unary", op: "-", a: this.unary() };
    }
    if (this.isOp("+")) {
      this.p++;
      return this.unary();
    }
    return this.power();
  }
  private power(): Node {
    let a = this.primary();
    while (this.isOp("^")) {
      this.p++;
      a = { t: "bin", op: "^", a, b: this.primary() };
    }
    return a;
  }

  private primary(): Node {
    const t = this.next();
    switch (t.k) {
      case "num":
        return { t: "num", v: t.v };
      case "str":
        return { t: "str", v: t.v };
      case "bracket":
        return { t: "col", table: null, name: t.v };
      case "quoted": {
        if (this.tok.k === "bracket") {
          const c = this.next() as { v: string };
          return { t: "col", table: t.v, name: c.v };
        }
        return { t: "ident", name: t.v };
      }
      case "op": {
        if (t.v === "(") {
          const inner = this.expression();
          this.expectOp(")");
          return inner;
        }
        if (t.v === "{") return this.constructor_();
        this.p--;
        return this.fail("Expected a value");
      }
      case "ident": {
        const name = t.v;
        if (this.isOp("(")) {
          this.p++;
          const args: Node[] = [];
          if (!this.isOp(")")) {
            for (;;) {
              if (this.isOp(",")) args.push({ t: "empty" });
              else if (this.isOp(")")) {
                args.push({ t: "empty" });
                break;
              } else args.push(this.expression());
              if (this.isOp(",")) {
                this.p++;
                continue;
              }
              break;
            }
          }
          this.expectOp(")");
          return { t: "call", name: upper(name), args };
        }
        if (this.tok.k === "bracket") {
          const c = this.next() as { v: string };
          return { t: "col", table: name, name: c.v };
        }
        if (upper(name) === "TRUE") return { t: "bool", v: true };
        if (upper(name) === "FALSE") return { t: "bool", v: false };
        return { t: "ident", name };
      }
      default:
        this.p--;
        return this.fail("Expected a value");
    }
  }

  private constructor_(): Node {
    const rows: Node[][] = [];
    if (!this.isOp("}")) {
      for (;;) {
        if (this.isOp("(")) {
          // A tuple, or a value in parentheses: told apart by the comma.
          const save = this.p;
          this.p++;
          const first = this.expression();
          if (this.isOp(",")) {
            const row = [first];
            while (this.isOp(",")) {
              this.p++;
              row.push(this.expression());
            }
            this.expectOp(")");
            rows.push(row);
          } else {
            this.p = save;
            rows.push([this.expression()]);
          }
        } else rows.push([this.expression()]);
        if (this.isOp(",")) {
          this.p++;
          continue;
        }
        break;
      }
    }
    this.expectOp("}");
    return { t: "ctor", rows };
  }

  /** `Table[Name]` or `[Name]` after MEASURE / COLUMN. */
  private nameTarget(): { table: string | null; name: string } {
    const t = this.next();
    if (t.k === "bracket") return { table: null, name: t.v };
    if ((t.k === "ident" || t.k === "quoted") && this.tok.k === "bracket") return { table: t.v, name: (this.next() as { v: string }).v };
    this.p--;
    return this.fail("Expected Table[Name]");
  }

  private slice(from: number): string {
    const start = this.tokens[from].pos;
    const end = this.tok.pos;
    return this.source.slice(start, end).trim();
  }

  query(): Query {
    const defines: Definition[] = [];
    if (this.isWord("DEFINE")) {
      this.p++;
      while (!this.isWord("EVALUATE") && !this.atEnd()) {
        const from = this.p;
        if (this.isWord("MEASURE")) {
          this.p++;
          const target = this.nameTarget();
          this.expectOp("=");
          const expr = this.expression();
          defines.push({ kind: "measure", table: target.table, name: target.name, expr, source: this.slice(from) });
        } else if (this.isWord("COLUMN")) {
          this.p++;
          const target = this.nameTarget();
          if (!target.table) this.fail("A column needs its table: COLUMN Table[Name]");
          this.expectOp("=");
          const expr = this.expression();
          defines.push({ kind: "column", table: target.table as string, name: target.name, expr, source: this.slice(from) });
        } else if (this.isWord("VAR")) {
          this.p++;
          const name = this.next();
          if (name.k !== "ident") this.fail("Expected a name after VAR");
          this.expectOp("=");
          const expr = this.expression();
          defines.push({ kind: "var", name: (name as { v: string }).v, expr, source: this.slice(from) });
        } else if (this.isWord("TABLE")) {
          this.p++;
          const name = this.next();
          if (name.k !== "ident" && name.k !== "quoted") this.fail("Expected a table name");
          this.expectOp("=");
          const expr = this.expression();
          defines.push({ kind: "table", name: (name as { v: string }).v, expr, source: this.slice(from) });
        } else this.fail("Expected MEASURE, COLUMN, VAR, TABLE or EVALUATE");
      }
    }
    const statements: Statement[] = [];
    while (this.isWord("EVALUATE")) {
      this.p++;
      const expr = this.expression();
      const orderBy: OrderBy[] = [];
      const startAt: Node[] = [];
      if (this.isWord("ORDER")) {
        this.p++;
        if (!this.isWord("BY")) this.fail("Expected BY after ORDER");
        this.p++;
        for (;;) {
          const e = this.expression();
          let desc = false;
          if (this.isWord("ASC")) this.p++;
          else if (this.isWord("DESC")) {
            desc = true;
            this.p++;
          }
          orderBy.push({ expr: e, desc });
          if (this.isOp(",")) {
            this.p++;
            continue;
          }
          break;
        }
      }
      if (this.isWord("START")) {
        this.p++;
        if (!this.isWord("AT")) this.fail("Expected AT after START");
        this.p++;
        for (;;) {
          startAt.push(this.expression());
          if (this.isOp(",")) {
            this.p++;
            continue;
          }
          break;
        }
      }
      statements.push({ expr, orderBy, startAt });
    }
    if (!this.atEnd()) this.fail("Expected EVALUATE");
    if (statements.length === 0) throw new DaxSyntaxError("A query needs an EVALUATE.", 0);
    return { defines, statements };
  }
}

/** Reads one expression. */
export function parseExpression(source: string): Node {
  const parser = new Parser(tokenize(source), source);
  const node = parser.expression();
  if (!parser.atEnd()) parser.fail("Unexpected text after the formula");
  return node;
}

/** Reads a query. A bare expression (no EVALUATE) is read as one. */
export function parseQuery(source: string): Query {
  const tokens = tokenize(source);
  const first = tokens[0];
  if (first.k === "ident" && ["DEFINE", "EVALUATE"].includes(upper(first.v))) return new Parser(tokens, source).query();
  return { defines: [], statements: [{ expr: parseExpression(source), orderBy: [], startAt: [] }] };
}
