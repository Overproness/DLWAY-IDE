// "Add table using examples" for a web page: the person types what a few rows should say (the name and price of two products, copied from the page) and the structure of the page is worked out from where those values are: the repeating
// element that holds a row, and the path inside it to each column. The same description then reads every row of the page, and can be applied again to the page when it changes. It needs no table tags, so it reads card lists, definition
// lists and the like as well as tables. A value found as part of a longer text ("Price: $9.99") is cut out of it with the text before and after it, so the column holds just the value.
import type { CellValue, Column, ColumnType, DataFrame } from "../../ml/preprocessing/types";

export interface HtmlNode {
  tag: string;
  attrs: Record<string, string>;
  children: (HtmlNode | string)[];
  parent: HtmlNode | null;
}

const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
const RAW_TEXT = new Set(["script", "style", "textarea", "title"]);
// opening one of these closes the open ones named, up to a boundary
const CLOSES: Record<string, string[]> = { li: ["li"], p: ["p"], tr: ["tr", "td", "th"], td: ["td", "th"], th: ["td", "th"], dt: ["dt", "dd"], dd: ["dt", "dd"], option: ["option"], thead: ["tbody", "tfoot"], tbody: ["thead", "tbody", "tfoot"] };
const BOUNDARY = new Set(["ul", "ol", "table", "dl", "select", "div", "section", "body", "html"]);

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", euro: "€", pound: "£", yen: "¥", cent: "¢", copy: "©", reg: "®", ndash: "–", mdash: "—", hellip: "…", times: "×" };
export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

/** A page as a tree of elements. Forgiving: unclosed list items and cells are closed, void tags have no children, scripts and styles are skipped. */
export function parseHtml(html: string): HtmlNode {
  const root: HtmlNode = { tag: "#document", attrs: {}, children: [], parent: null };
  let current = root;
  const re = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<![^>]*>|<\?[^>]*>|<\/([a-zA-Z][\w:-]*)\s*>|<([a-zA-Z][\w:-]*)((?:"[^"]*"|'[^']*'|[^>"'])*?)(\/?)>|([^<]+|<)/g;
  for (let m = re.exec(html); m; m = re.exec(html)) {
    if (m[1] !== undefined) {
      const name = m[1].toLowerCase();
      let node: HtmlNode | null = current;
      while (node && node.tag !== name) node = node.parent;
      if (node?.parent) current = node.parent;
    } else if (m[2] !== undefined) {
      const tag = m[2].toLowerCase();
      const attrs: Record<string, string> = {};
      for (const a of m[3].matchAll(/([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g)) attrs[a[1].toLowerCase()] = decodeEntities(a[2] ?? a[3] ?? a[4] ?? "");
      const closes = CLOSES[tag];
      if (closes) {
        // the outermost open element this one closes (a cell and then its row, for a new row), before a list or table boundary
        let target: HtmlNode | null = null;
        for (let n: HtmlNode | null = current; n && !BOUNDARY.has(n.tag); n = n.parent) if (closes.includes(n.tag)) target = n;
        if (target?.parent) current = target.parent;
      }
      const node: HtmlNode = { tag, attrs, children: [], parent: current };
      current.children.push(node);
      if (RAW_TEXT.has(tag) && !m[4]) {
        const close = new RegExp(`</${tag}\\s*>`, "i");
        const rest = html.slice(re.lastIndex);
        const end = close.exec(rest);
        const body = end ? rest.slice(0, end.index) : rest;
        if (tag !== "script" && tag !== "style" && body.trim() !== "") node.children.push(decodeEntities(body));
        re.lastIndex += end ? end.index + end[0].length : rest.length;
      } else if (!VOID.has(tag) && !m[4]) current = node;
    } else if (m[5] !== undefined && !m[0].startsWith("<!") && m[0] !== "<") {
      if (m[5].trim() !== "" || current.children.length > 0) current.children.push(decodeEntities(m[5]));
    }
  }
  return root;
}

const squash = (s: string): string => s.replace(/\s+/g, " ").trim();

/** The text of every element, worked out once from the leaves up. */
function textMap(root: HtmlNode): Map<HtmlNode, string> {
  const texts = new Map<HtmlNode, string>();
  const visit = (node: HtmlNode): string => {
    let out = "";
    for (const child of node.children) out += typeof child === "string" ? child : child.tag === "br" ? " " : ` ${visit(child)} `;
    const text = squash(out);
    texts.set(node, text);
    return text;
  };
  visit(root);
  return texts;
}
const elementsOf = (node: HtmlNode): HtmlNode[] => node.children.flatMap((c) => (typeof c === "string" ? [] : [c, ...elementsOf(c)]));
const classOf = (node: HtmlNode): string => squash(node.attrs.class ?? "").split(" ").filter(Boolean).sort().join(" ");

// ---- the description of a layout --------------------------------------------------------------------------------------------------------------------

export interface PathStep {
  tag: string;
  /** Which of the parent's children with this tag (1 is the first). */
  nth: number;
}

export interface ExampleColumn {
  path: PathStep[];
  /** Where the value is: the text of the element, or one of its attributes. */
  from: "text" | { attribute: string };
  /** Text around the value inside the element's text, cut off to leave the value. */
  prefix: string;
  suffix: string;
}

export interface ExampleRecipe {
  rowTag: string;
  rowClass: string;
  /** Rows may have other classes than the example row (an example that happened to be a "sale" item among plain ones). */
  anyClass?: boolean;
  parentTag: string;
  parentClass: string;
  /** The two elements above the parent, nearest first: rows in another list or section of the page are not rows of this one. */
  above?: { tag: string; class: string }[];
  columns: ExampleColumn[];
}

export class ExampleError extends Error {}

function stepsBetween(from: HtmlNode, to: HtmlNode): PathStep[] {
  const steps: PathStep[] = [];
  for (let n: HtmlNode | null = to; n && n !== from; n = n.parent) {
    const parent = n.parent!;
    const same = parent.children.filter((c): c is HtmlNode => typeof c !== "string" && c.tag === n!.tag);
    steps.unshift({ tag: n.tag, nth: same.indexOf(n) + 1 });
  }
  return steps;
}

function follow(from: HtmlNode, steps: PathStep[]): HtmlNode | null {
  let node: HtmlNode | null = from;
  for (const step of steps) {
    node = (node.children.filter((c): c is HtmlNode => typeof c !== "string" && c.tag === step.tag)[step.nth - 1]) ?? null;
    if (!node) return null;
  }
  return node;
}

function valueOf(node: HtmlNode, column: ExampleColumn, texts: Map<HtmlNode, string>): string | null {
  let text = column.from === "text" ? texts.get(node) : node.attrs[column.from.attribute];
  if (text === undefined) return null;
  text = squash(text);
  if (column.prefix && text.startsWith(column.prefix)) text = text.slice(column.prefix.length);
  else if (column.prefix) return null;
  if (column.suffix && text.endsWith(column.suffix)) text = text.slice(0, text.length - column.suffix.length);
  else if (column.suffix) return null;
  return squash(text);
}

interface Candidate {
  node: HtmlNode;
  from: ExampleColumn["from"];
  prefix: string;
  suffix: string;
  rank: number;
}

/** Where a value is on the page: elements whose text is exactly it (the deepest), attributes that hold it, and elements whose text contains it. */
function candidatesFor(all: HtmlNode[], texts: Map<HtmlNode, string>, value: string): Candidate[] {
  const wanted = squash(value);
  const out: Candidate[] = [];
  for (const node of all) {
    const text = texts.get(node)!;
    const childHas = (needle: (t: string) => boolean): boolean => node.children.some((c) => typeof c !== "string" && needle(texts.get(c) ?? ""));
    if (text === wanted && !childHas((t) => t === wanted)) out.push({ node, from: "text", prefix: "", suffix: "", rank: 0 });
  }
  for (const node of all) for (const [name, v] of Object.entries(node.attrs)) if (squash(v) === wanted && name !== "class" && name !== "id") out.push({ node, from: { attribute: name }, prefix: "", suffix: "", rank: 1 });
  if (out.length === 0) {
    for (const node of all) {
      const text = texts.get(node)!;
      const at = text.indexOf(wanted);
      if (at < 0) continue;
      if (node.children.some((c) => typeof c !== "string" && (texts.get(c) ?? "").includes(wanted))) continue;
      out.push({ node, from: "text", prefix: text.slice(0, at), suffix: text.slice(at + wanted.length), rank: 2 });
    }
  }
  return out.sort((a, b) => a.rank - b.rank);
}

function lowestCommonAncestor(nodes: HtmlNode[]): HtmlNode {
  const chains = nodes.map((n) => {
    const chain: HtmlNode[] = [];
    for (let x: HtmlNode | null = n; x; x = x.parent) chain.unshift(x);
    return chain;
  });
  let lca = chains[0][0];
  for (let i = 0; i < Math.min(...chains.map((c) => c.length)); i++) {
    if (chains.every((c) => c[i] === chains[0][i])) lca = chains[0][i];
    else break;
  }
  return lca;
}

export interface ByExample {
  recipe: ExampleRecipe;
  headers: string[];
  rows: string[][];
}

function aboveOf(node: HtmlNode): { tag: string; class: string }[] {
  const out: { tag: string; class: string }[] = [];
  for (let n = node.parent?.parent ?? null; n && out.length < 2 && n.tag !== "#document"; n = n.parent) out.push({ tag: n.tag, class: classOf(n) });
  return out;
}

function rowElements(all: HtmlNode[], recipe: ExampleRecipe): HtmlNode[] {
  return all.filter((n) => {
    if (n.tag !== recipe.rowTag || (!recipe.anyClass && classOf(n) !== recipe.rowClass) || !n.parent || n.parent.tag !== recipe.parentTag || classOf(n.parent) !== recipe.parentClass) return false;
    const above = aboveOf(n);
    return (recipe.above ?? []).every((a, i) => above[i]?.tag === a.tag && above[i]?.class === a.class);
  });
}

function extract(rowsOf: HtmlNode[], recipe: ExampleRecipe, texts: Map<HtmlNode, string>): string[][] {
  const out: string[][] = [];
  for (const row of rowsOf) {
    const cells = recipe.columns.map((c) => {
      const node = follow(row, c.path);
      return node ? valueOf(node, c, texts) : null;
    });
    if (cells.every((v) => v === null || v === "")) continue;
    out.push(cells.map((v) => v ?? ""));
  }
  return out;
}

/** Applies a layout worked out earlier to a page. */
export function applyExampleRecipe(html: string, recipe: ExampleRecipe, headers?: string[]): ByExample {
  const root = parseHtml(html);
  const all = elementsOf(root);
  const rows = extract(rowElements(all, recipe), recipe, textMap(root));
  return { recipe, headers: headers ?? recipe.columns.map((_, i) => `column_${i + 1}`), rows };
}

/** Works out the layout from example rows (each an array of the values of the columns, as they read on the page) and reads every row of the page with it. */
export function extractByExample(html: string, examples: string[][], headers?: string[]): ByExample {
  const rowsGiven = examples.filter((r) => r.some((v) => v.trim() !== ""));
  if (rowsGiven.length === 0) throw new ExampleError("Give at least one row of example values, copied from the page.");
  const width = Math.max(...rowsGiven.map((r) => r.length));
  if (rowsGiven.some((r) => r.length !== width || r.some((v) => v.trim() === ""))) throw new ExampleError("Give every example row the same number of values, none of them empty.");
  const root = parseHtml(html);
  const all = elementsOf(root);
  if (all.length === 0) throw new ExampleError("The page has no elements to read.");
  const texts = textMap(root);
  const perCell = rowsGiven.map((row) => row.map((v) => candidatesFor(all, texts, v)));
  for (const [r, cells] of perCell.entries()) {
    for (const [c, cands] of cells.entries()) if (cands.length === 0) throw new ExampleError(`“${rowsGiven[r][c]}” is not on the page. Copy it exactly as the page shows it.`);
  }
  // Row 0 proposes row elements: the lowest common ancestor of one candidate for each column (a single column: the candidate itself).
  const combos: Candidate[][] = [];
  const walk = (c: number, chosen: Candidate[]): void => {
    if (combos.length >= 400) return;
    if (c === width) {
      combos.push(chosen);
      return;
    }
    for (const cand of perCell[0][c].slice(0, 6)) walk(c + 1, [...chosen, cand]);
  };
  walk(0, []);
  // the tightest row first: the one whose element holds the least text
  const size = (combo: Candidate[]): number => texts.get(width === 1 ? combo[0].node : lowestCommonAncestor(combo.map((x) => x.node)))?.length ?? 0;
  combos.sort((a, b) => size(a) - size(b));
  let found: { recipe: ExampleRecipe; matched: HtmlNode[] } | null = null;
  for (const combo of combos) {
    const nodes = combo.map((x) => x.node);
    if (width > 1 && new Set(nodes).size !== nodes.length) continue;
    const row = width === 1 ? nodes[0] : lowestCommonAncestor(nodes);
    if (!row.parent || (width > 1 && nodes.includes(row))) continue;
    const recipe: ExampleRecipe = {
      rowTag: row.tag,
      rowClass: classOf(row),
      parentTag: row.parent.tag,
      parentClass: classOf(row.parent),
      above: aboveOf(row),
      columns: combo.map((x) => ({ path: stepsBetween(row, x.node), from: x.from, prefix: x.prefix, suffix: x.suffix })),
    };
    // every other example row must be found, in order, among the elements that look like this one; if this one looks like no other, any class will do
    let candidatesRows = rowElements(all, recipe);
    if (candidatesRows.length < 2 && recipe.rowClass !== "") {
      recipe.anyClass = true;
      candidatesRows = rowElements(all, recipe);
    }
    const values = candidatesRows.map((el) => recipe.columns.map((c) => { const n = follow(el, c.path); return n ? valueOf(n, c, texts) : null; }));
    const matched: HtmlNode[] = [];
    let ok = true;
    for (const example of rowsGiven) {
      const at = values.findIndex((v, i) => !matched.includes(candidatesRows[i]) && v.every((cell, k) => cell === squash(example[k])));
      if (at < 0) {
        ok = false;
        break;
      }
      matched.push(candidatesRows[at]);
    }
    // a pattern is something that repeats: a single element that happens to hold the values is not one
    if (ok && candidatesRows.length >= 2) {
      found = { recipe, matched };
      break;
    }
  }
  if (!found) throw new ExampleError("The example values are on the page but not in a repeating pattern that holds for every row you gave. Give the values of the same columns for two rows that look alike on the page.");
  const rows = extract(rowElements(all, found.recipe), found.recipe, texts);
  return { recipe: found.recipe, headers: headers && headers.length === width ? headers : Array.from({ length: width }, (_, i) => `column_${i + 1}`), rows };
}

/** The extracted rows as a table: a column of numbers (thousands commas allowed) is numeric. */
export function byExampleToFrame(result: ByExample): DataFrame {
  const columns: Column[] = result.headers.map((name, ci) => {
    const raw = result.rows.map((r) => r[ci] ?? "");
    const numeric = raw.length > 0 && raw.every((v) => v === "" || /^-?[\d,]*\.?\d+$/.test(v));
    const values: CellValue[] = raw.map((v) => (v === "" ? null : numeric ? Number(v.replace(/,/g, "")) : v));
    const type: ColumnType = numeric && raw.some((v) => v !== "") ? (values.every((v) => v === null || Number.isInteger(v)) ? "int64" : "float64") : "string";
    return { name, type, values };
  });
  return { rowCount: result.rows.length, columns };
}
