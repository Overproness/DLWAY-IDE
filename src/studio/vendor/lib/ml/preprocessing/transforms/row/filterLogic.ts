// How the conditions of a filter are combined when "all of them" or "any of them" is not enough: (1 AND 2) OR 3, NOT 4 — the numbers are the conditions in the order listed,
// the way a report's filter logic is written in Salesforce or a query builder's groups are nested. Dependency-free: the filter, its SQL twin and its form share it.

export type LogicTree = { kind: "cond"; index: number } | { kind: "not"; of: LogicTree } | { kind: "and" | "or"; items: LogicTree[] };

type Token = { type: "num"; value: number } | { type: "word"; value: "AND" | "OR" | "NOT" } | { type: "(" } | { type: ")" };

function tokenize(text: string): Token[] | string {
  const tokens: Token[] = [];
  const re = /\s*(?:(\d+)|(AND|OR|NOT)\b|(\()|(\))|(&&|\|\|)|(!))/gi;
  let pos = 0;
  while (pos < text.length) {
    re.lastIndex = pos;
    const m = re.exec(text);
    if (!m || m.index !== pos) {
      if (/^\s*$/.test(text.slice(pos))) break;
      return `I can't read "${text.slice(pos).trim().slice(0, 12)}": use condition numbers, AND, OR, NOT and brackets.`;
    }
    if (m[1] !== undefined) tokens.push({ type: "num", value: Number(m[1]) });
    else if (m[2]) tokens.push({ type: "word", value: m[2].toUpperCase() as "AND" | "OR" | "NOT" });
    else if (m[3]) tokens.push({ type: "(" });
    else if (m[4]) tokens.push({ type: ")" });
    else if (m[5]) tokens.push({ type: "word", value: m[5] === "&&" ? "AND" : "OR" });
    else tokens.push({ type: "word", value: "NOT" });
    pos = re.lastIndex;
  }
  return tokens;
}

/** The expression as a tree, or a sentence saying what is wrong with it. `count` is how many conditions there are, so a number outside 1…count is refused. */
export function parseFilterLogic(text: string, count: number): { ok: true; tree: LogicTree } | { ok: false; error: string } {
  const tokens = tokenize(text);
  if (typeof tokens === "string") return { ok: false, error: tokens };
  if (tokens.length === 0) return { ok: false, error: "Write how the conditions combine, such as (1 AND 2) OR 3." };
  let at = 0;
  const peek = () => tokens[at];
  const fail = (error: string): never => {
    throw new Error(error);
  };
  const parseOr = (): LogicTree => {
    const items = [parseAnd()];
    while (peek()?.type === "word" && (peek() as { value: string }).value === "OR") {
      at++;
      items.push(parseAnd());
    }
    return items.length === 1 ? items[0] : { kind: "or", items };
  };
  const parseAnd = (): LogicTree => {
    const items = [parseNot()];
    while (peek()?.type === "word" && (peek() as { value: string }).value === "AND") {
      at++;
      items.push(parseNot());
    }
    return items.length === 1 ? items[0] : { kind: "and", items };
  };
  const parseNot = (): LogicTree => {
    if (peek()?.type === "word" && (peek() as { value: string }).value === "NOT") {
      at++;
      return { kind: "not", of: parseNot() };
    }
    return parseAtom();
  };
  const parseAtom = (): LogicTree => {
    const token = peek();
    if (!token) return fail("The expression stops where a condition number or a bracket was expected.");
    if (token.type === "num") {
      at++;
      if (token.value < 1 || token.value > count) return fail(`There is no condition ${token.value}: there ${count === 1 ? "is 1 condition" : `are ${count} conditions`}.`);
      return { kind: "cond", index: token.value - 1 };
    }
    if (token.type === "(") {
      at++;
      const inner = parseOr();
      if (peek()?.type !== ")") return fail("A bracket is not closed.");
      at++;
      return inner;
    }
    return fail(token.type === ")" ? "A closing bracket has nothing to close." : `"${(token as { value: string }).value}" is not expected here.`);
  };
  try {
    const tree = parseOr();
    if (at < tokens.length) return { ok: false, error: "Something follows the end of the expression: put AND or OR between conditions." };
    return { ok: true, tree };
  } catch (error) {
    return { ok: false, error: (error as Error).message };
  }
}

/** Whether a row passes, given whether it met each condition. */
export function evalLogic(tree: LogicTree, met: readonly boolean[]): boolean {
  switch (tree.kind) {
    case "cond":
      return met[tree.index] === true;
    case "not":
      return !evalLogic(tree.of, met);
    case "and":
      return tree.items.every((t) => evalLogic(t, met));
    case "or":
      return tree.items.some((t) => evalLogic(t, met));
  }
}

/** The same logic written with the conditions' own SQL (or any boolean text) in place of the numbers. */
export function renderLogic(tree: LogicTree, clauses: readonly string[]): string {
  switch (tree.kind) {
    case "cond":
      return `(${clauses[tree.index]})`;
    case "not":
      return `(NOT ${renderLogic(tree.of, clauses)})`;
    case "and":
      return `(${tree.items.map((t) => renderLogic(t, clauses)).join(" AND ")})`;
    case "or":
      return `(${tree.items.map((t) => renderLogic(t, clauses)).join(" OR ")})`;
  }
}
