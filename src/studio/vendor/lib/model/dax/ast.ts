// The syntax tree of the DAX subset the semantic model reads (lib/model/dax/parser.ts makes it, lib/model/dax/interp.ts runs it).

export type BinOp = "+" | "-" | "*" | "/" | "^" | "&" | "=" | "==" | "<>" | "<" | ">" | "<=" | ">=" | "&&" | "||";

export type Node =
  | { t: "num"; v: number }
  | { t: "str"; v: string }
  | { t: "bool"; v: boolean }
  /** An argument left out: `RANKX(Table, expr, , DESC)`. */
  | { t: "empty" }
  /** `Table[Column]`, `'Table name'[Column]` or just `[Name]` (a measure, or a column of the row being read). */
  | { t: "col"; table: string | null; name: string }
  /** A bare name: a table, or a VAR. */
  | { t: "ident"; name: string }
  | { t: "call"; name: string; args: Node[] }
  | { t: "unary"; op: "-" | "+" | "not"; a: Node }
  | { t: "bin"; op: BinOp; a: Node; b: Node }
  /** `x IN {1, 2}`, `x IN VALUES(T[c])`, `(a, b) IN table`. */
  | { t: "in"; a: Node; b: Node }
  /** `{1, 2, 3}` (one column) or `{("a", 1), ("b", 2)}`. */
  | { t: "ctor"; rows: Node[][] }
  /** `VAR x = … RETURN …` */
  | { t: "let"; decls: { name: string; value: Node }[]; body: Node };

export type Definition =
  | { kind: "measure"; table: string | null; name: string; expr: Node; source: string }
  | { kind: "column"; table: string; name: string; expr: Node; source: string }
  | { kind: "var"; name: string; expr: Node; source: string }
  | { kind: "table"; name: string; expr: Node; source: string };

export interface OrderBy {
  expr: Node;
  desc: boolean;
}

export interface Statement {
  expr: Node;
  orderBy: OrderBy[];
  startAt: Node[];
}

/** A query: `DEFINE … EVALUATE … ORDER BY …`. */
export interface Query {
  defines: Definition[];
  statements: Statement[];
}

export class DaxSyntaxError extends Error {
  constructor(message: string, readonly position: number) {
    super(message);
    this.name = "DaxSyntaxError";
  }
}
