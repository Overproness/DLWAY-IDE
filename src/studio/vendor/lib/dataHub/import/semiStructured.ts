// Nested data made flat: JSON and XML records into columns (objects become prefixed columns, arrays become rows or numbered columns), a JSONPath and an XPath to pick parts out, newline-delimited JSON with bad lines kept, failed
// or skipped, JSON or XML kept in a text column, and the tables of an HTML page.

import type { CellValue, Column, ColumnType, DataFrame } from "../../ml/preprocessing/types";

// ---- flattening ------------------------------------------------------------------------------------------------------------------------------------------

export interface ExpandOptions {
  /** What joins the names of nested fields: "customer.city" or "customer_city". Default ".". */
  separator?: string;
  /** How deep objects are opened; deeper ones stay as JSON text. Default unlimited. */
  depth?: number;
  /** What an array becomes: a row for each element ("rows"), numbered columns "items.0", "items.1" ("columns"), or JSON text ("json"). Default "json". */
  arrays?: "rows" | "columns" | "json";
  /** Only these paths are expanded as arrays; the others stay JSON text. Default: every array when `arrays` is "rows" or "columns". */
  arrayPaths?: string[];
  /** An empty array still gives one row (with nulls) when exploded; false drops the record. Default true. */
  keepEmptyArrays?: boolean;
  /** Prefix every column with the name of its parent record. Default true. */
  prefixParent?: boolean;
  /** The most rows a result may have (a guard against exploding several arrays). Default 5,000,000. */
  maxRows?: number;
}

type Flat = Map<string, unknown>;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** One record into the flat rows it makes. */
function flattenRecord(record: unknown, o: Required<Pick<ExpandOptions, "separator" | "arrays" | "keepEmptyArrays" | "prefixParent">> & { depth: number; arrayPaths?: string[] }): Flat[] {
  let rows: Flat[] = [new Map()];
  const walk = (value: unknown, path: string[], depth: number, current: Flat[]): Flat[] => {
    const name = path.join(o.separator);
    if (isObject(value) && depth < o.depth) {
      let out = current;
      for (const [k, v] of Object.entries(value)) out = walk(v, [...path, k], depth + 1, out);
      return out;
    }
    if (Array.isArray(value)) {
      const wanted = o.arrays !== "json" && (!o.arrayPaths || o.arrayPaths.includes(name));
      if (!wanted) {
        for (const r of current) r.set(name, JSON.stringify(value));
        return current;
      }
      if (o.arrays === "columns") {
        let out = current;
        value.forEach((v, i) => {
          out = walk(v, [...path, String(i)], depth + 1, out);
        });
        return out;
      }
      if (value.length === 0) {
        if (!o.keepEmptyArrays) return [];
        for (const r of current) r.set(name, null);
        return current;
      }
      const out: Flat[] = [];
      for (const r of current) {
        for (const element of value) {
          const copy = new Map(r);
          const produced = walk(element, path, depth + 1, [copy]);
          out.push(...produced);
        }
      }
      return out;
    }
    for (const r of current) r.set(name, isObject(value) ? JSON.stringify(value) : value ?? null);
    return current;
  };
  rows = walk(record, [], 0, rows);
  return rows;
}

/** A table from records (parsed JSON objects), flattened as the options say. */
export function expandRecords(records: unknown[], options: ExpandOptions = {}): DataFrame {
  const o = {
    separator: options.separator ?? ".",
    depth: options.depth ?? Number.POSITIVE_INFINITY,
    arrays: options.arrays ?? "json",
    arrayPaths: options.arrayPaths,
    keepEmptyArrays: options.keepEmptyArrays ?? true,
    prefixParent: options.prefixParent ?? true,
  };
  const max = options.maxRows ?? 5_000_000;
  const flat: Flat[] = [];
  for (const r of records) {
    for (const row of flattenRecord(isObject(r) ? r : { value: r }, o)) {
      flat.push(row);
      if (flat.length > max) throw new Error(`That is more than ${max.toLocaleString()} rows: expand fewer arrays.`);
    }
  }
  const names: string[] = [];
  const seen = new Set<string>();
  for (const row of flat) for (const k of row.keys()) if (!seen.has(k)) (seen.add(k), names.push(k));
  const shortName = (n: string): string => (o.prefixParent ? n : n.split(o.separator).pop() ?? n);
  const columns: Column[] = names.map((n) => {
    const values: CellValue[] = flat.map((r) => {
      const v = r.has(n) ? r.get(n) : null;
      return v === undefined ? null : (v as CellValue);
    });
    return { name: shortName(n), type: typeOf(values), values };
  });
  return { rowCount: flat.length, columns };
}

function typeOf(values: CellValue[]): ColumnType {
  const present = values.filter((v) => v !== null);
  if (present.length === 0) return "string";
  if (present.every((v) => typeof v === "boolean")) return "boolean";
  if (present.every((v) => typeof v === "number")) return present.every((v) => Number.isInteger(v)) ? "int64" : "float64";
  return "string";
}

/** The records of a JSON document: an array, the array under a path, or the object itself. */
export function jsonRecords(doc: unknown, path?: string): unknown[] {
  const target = path ? jsonPath(doc, path) : null;
  if (target) return target.length === 1 && Array.isArray(target[0]) ? (target[0] as unknown[]) : target;
  if (Array.isArray(doc)) return doc;
  if (isObject(doc)) {
    const arrays = Object.values(doc).filter(Array.isArray);
    if (arrays.length === 1) return arrays[0] as unknown[];
  }
  return [doc];
}

// ---- JSONPath ---------------------------------------------------------------------------------------------------------------------------------------------

type Step = { kind: "child"; key: string } | { kind: "index"; index: number } | { kind: "wild" } | { kind: "recursive"; key: string | "*" } | { kind: "filter"; test: (item: unknown) => boolean } | { kind: "slice"; from: number | null; to: number | null } | { kind: "union"; keys: (string | number)[] };

function parseFilter(src: string): (item: unknown) => boolean {
  // A small expression reader: comparisons of @.paths and literals, joined with && and ||, negated with !, grouped with ().
  let i = 0;
  const peek = (): string => src.slice(i);
  const ws = (): void => {
    while (src[i] === " ") i++;
  };
  const literal = (): ((item: unknown) => unknown) => {
    ws();
    if (src[i] === "@") {
      i++;
      const parts: string[] = [];
      while (i < src.length && (src[i] === "." || src[i] === "[")) {
        if (src[i] === ".") {
          i++;
          const m = /^[A-Za-z_$][\w$-]*/.exec(peek());
          if (!m) break;
          parts.push(m[0]);
          i += m[0].length;
        } else {
          const m = /^\[(?:'([^']*)'|"([^"]*)"|(\d+))\]/.exec(peek());
          if (!m) break;
          parts.push(m[1] ?? m[2] ?? m[3]);
          i += m[0].length;
        }
      }
      return (item) => parts.reduce<unknown>((v, k) => (v !== null && typeof v === "object" ? (v as Record<string, unknown>)[k] : undefined), item);
    }
    const num = /^-?\d+(\.\d+)?/.exec(peek());
    if (num) {
      i += num[0].length;
      const n = Number(num[0]);
      return () => n;
    }
    const str = /^(?:'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)")/.exec(peek());
    if (str) {
      i += str[0].length;
      const s = (str[1] ?? str[2]).replace(/\\(.)/g, "$1");
      return () => s;
    }
    const word = /^(true|false|null)/.exec(peek());
    if (word) {
      i += word[0].length;
      const v = word[0] === "true" ? true : word[0] === "false" ? false : null;
      return () => v;
    }
    throw new Error(`Cannot read the filter near "${peek().slice(0, 12)}".`);
  };
  const compare = (): ((item: unknown) => boolean) => {
    ws();
    if (src[i] === "!" && src[i + 1] !== "=") {
      i++;
      const inner = compare();
      return (x) => !inner(x);
    }
    if (src[i] === "(") {
      i++;
      const inner = or();
      ws();
      i++; // )
      return inner;
    }
    const left = literal();
    ws();
    const op = /^(==|!=|<=|>=|<|>)/.exec(peek());
    if (!op) return (x) => {
      const v = left(x);
      return v !== undefined && v !== null && v !== false;
    };
    i += op[0].length;
    const right = literal();
    return (x) => {
      const a = left(x);
      const b = right(x);
      switch (op[0]) {
        case "==":
          return a === b;
        case "!=":
          return a !== b;
        case "<":
          return (a as number) < (b as number);
        case ">":
          return (a as number) > (b as number);
        case "<=":
          return (a as number) <= (b as number);
        default:
          return (a as number) >= (b as number);
      }
    };
  };
  const and = (): ((item: unknown) => boolean) => {
    let left = compare();
    for (;;) {
      ws();
      if (!peek().startsWith("&&")) return left;
      i += 2;
      const l = left;
      const r = compare();
      left = (x) => l(x) && r(x);
    }
  };
  const or = (): ((item: unknown) => boolean) => {
    let left = and();
    for (;;) {
      ws();
      if (!peek().startsWith("||")) return left;
      i += 2;
      const l = left;
      const r = and();
      left = (x) => l(x) || r(x);
    }
  };
  return or();
}

function parseJsonPath(expr: string): Step[] {
  const steps: Step[] = [];
  let i = 0;
  if (expr[0] === "$") i = 1;
  while (i < expr.length) {
    if (expr.startsWith("..", i)) {
      i += 2;
      if (expr[i] === "*") {
        steps.push({ kind: "recursive", key: "*" });
        i++;
      } else {
        const m = /^[A-Za-z_$][\w$-]*/.exec(expr.slice(i));
        if (!m) throw new Error(`A name was expected after ".." in "${expr}".`);
        steps.push({ kind: "recursive", key: m[0] });
        i += m[0].length;
      }
    } else if (expr[i] === ".") {
      i++;
      if (expr[i] === "*") {
        steps.push({ kind: "wild" });
        i++;
      } else {
        const m = /^[A-Za-z_$0-9][\w$-]*/.exec(expr.slice(i));
        if (!m) throw new Error(`A name was expected after "." in "${expr}".`);
        steps.push({ kind: "child", key: m[0] });
        i += m[0].length;
      }
    } else if (expr[i] === "[") {
      // Find the matching bracket, ignoring brackets inside quotes.
      let depth = 0;
      let j = i;
      let quote = "";
      for (; j < expr.length; j++) {
        const ch = expr[j];
        if (quote) {
          if (ch === quote) quote = "";
        } else if (ch === "'" || ch === '"') quote = ch;
        else if (ch === "[") depth++;
        else if (ch === "]" && --depth === 0) break;
      }
      const inner = expr.slice(i + 1, j).trim();
      i = j + 1;
      if (inner === "*") steps.push({ kind: "wild" });
      else if (inner.startsWith("?")) steps.push({ kind: "filter", test: parseFilter(inner.replace(/^\?\(?/, "").replace(/\)$/, "")) });
      else if (/^-?\d*:-?\d*$/.test(inner)) {
        const [a, b] = inner.split(":");
        steps.push({ kind: "slice", from: a === "" ? null : +a, to: b === "" ? null : +b });
      } else if (inner.includes(",")) steps.push({ kind: "union", keys: inner.split(",").map((k) => k.trim()).map((k) => (/^-?\d+$/.test(k) ? +k : k.replace(/^['"]|['"]$/g, ""))) });
      else if (/^-?\d+$/.test(inner)) steps.push({ kind: "index", index: +inner });
      else steps.push({ kind: "child", key: inner.replace(/^['"]|['"]$/g, "") });
    } else throw new Error(`Unexpected "${expr[i]}" in the path "${expr}".`);
  }
  return steps;
}

function descend(v: unknown, key: string, out: unknown[]): void {
  if (Array.isArray(v)) v.forEach((x) => descend(x, key, out));
  else if (isObject(v)) {
    for (const [k, x] of Object.entries(v)) {
      if (key === "*" || k === key) out.push(x);
      descend(x, key, out);
    }
  }
}

/** The values a JSONPath selects: `$.orders[*].lines[?(@.qty>2)]`, `$..price`, `$.items[0:2]`, `$.a['b c']`. */
export function jsonPath(doc: unknown, expr: string): unknown[] {
  let current: unknown[] = [doc];
  for (const step of parseJsonPath(expr)) {
    const next: unknown[] = [];
    for (const v of current) {
      switch (step.kind) {
        case "child":
          if (isObject(v) && step.key in v) next.push(v[step.key]);
          break;
        case "index":
          if (Array.isArray(v)) {
            const x = v[step.index < 0 ? v.length + step.index : step.index];
            if (x !== undefined) next.push(x);
          }
          break;
        case "wild":
          if (Array.isArray(v)) next.push(...v);
          else if (isObject(v)) next.push(...Object.values(v));
          break;
        case "recursive":
          descend(v, step.key, next);
          break;
        case "filter":
          if (Array.isArray(v)) next.push(...v.filter(step.test));
          else if (isObject(v)) next.push(...Object.values(v).filter(step.test));
          break;
        case "slice":
          if (Array.isArray(v)) next.push(...v.slice(step.from ?? 0, step.to ?? undefined));
          break;
        case "union":
          for (const k of step.keys) {
            const x = Array.isArray(v) && typeof k === "number" ? v[k < 0 ? v.length + k : k] : isObject(v) ? v[String(k)] : undefined;
            if (x !== undefined) next.push(x);
          }
          break;
      }
    }
    current = next;
  }
  return current;
}

// ---- newline-delimited JSON -------------------------------------------------------------------------------------------------------------------------------

export interface NdjsonResult {
  records: unknown[];
  errors: { line: number; text: string; message: string }[];
}

/** One JSON value on every line. A bad line fails the read ("fail"), is kept as a row holding its text and the error ("error-row"), or is left out ("skip"); the bad lines are listed either way. */
export function parseNdjson(text: string, onError: "fail" | "error-row" | "skip" = "error-row"): NdjsonResult {
  const records: unknown[] = [];
  const errors: NdjsonResult["errors"] = [];
  const lines = text.split(/\r?\n/);
  lines.forEach((line, i) => {
    if (line.trim() === "") return;
    try {
      records.push(JSON.parse(line));
    } catch (e) {
      const message = (e as Error).message;
      errors.push({ line: i + 1, text: line, message });
      if (onError === "fail") throw new Error(`Line ${i + 1} is not valid JSON: ${message}`);
      if (onError === "error-row") records.push({ _raw: line, _error: message });
    }
  });
  return { records, errors };
}

// ---- XML and XPath ----------------------------------------------------------------------------------------------------------------------------------------

export interface XmlOptions {
  /** Attributes become fields named "@name" (default true) or are left out. */
  attributes?: boolean;
  /** Namespace prefixes are removed from names (default true) or kept ("ns:order"). */
  stripNamespaces?: boolean;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const decodeEntities = (t: string): string => t.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => (e[0] === "#" ? String.fromCodePoint(e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : (ENTITIES[e.toLowerCase()] ?? m)));

/** A value read from XML text: a number that is written the plain way (no leading zero, so an id such as 007 stays text) becomes a number; "true" and "false" stay text, as in fast-xml-parser. */
const xmlValue = (t: string): unknown => (/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][-+]?\d+)?$/.test(t) ? Number(t) : t);

/**
 * Reads XML into plain objects: an element with only text is that text; one with attributes or children is an object (attributes as "@name", its own text as "#text"); elements repeated under one parent become an array. Comments, the
 * declaration and processing instructions are dropped, CDATA is text, entities are decoded, and (by default) namespace prefixes are removed from names. No library: the Transform steps that use it are loaded with the app.
 */
export function parseXml(text: string, options: XmlOptions = {}): unknown {
  const strip = options.stripNamespaces !== false;
  const withAttributes = options.attributes !== false;
  const name = (n: string): string => (strip ? n.replace(/^[^:]+:/, "") : n);
  interface Node {
    tag: string;
    attrs: Record<string, unknown>;
    children: Record<string, unknown[]>;
    text: string[];
    order: string[];
  }
  const fresh = (tag: string): Node => ({ tag, attrs: {}, children: {}, text: [], order: [] });
  const root = fresh("#root");
  const stack: Node[] = [root];
  const finish = (n: Node): unknown => {
    const body = n.text.map((t) => t.trim()).filter(Boolean).join(" ");
    const keys = n.order;
    const hasAttrs = Object.keys(n.attrs).length > 0;
    if (keys.length === 0 && !hasAttrs) return body === "" ? "" : xmlValue(body);
    const out: Record<string, unknown> = { ...n.attrs };
    for (const k of keys) out[k] = n.children[k].length === 1 ? n.children[k][0] : n.children[k];
    if (body !== "") out["#text"] = xmlValue(body);
    return out;
  };
  const add = (parent: Node, tag: string, value: unknown): void => {
    if (!parent.children[tag]) {
      parent.children[tag] = [];
      parent.order.push(tag);
    }
    parent.children[tag].push(value);
  };
  const tokens = /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<\?[\s\S]*?\?>|<!DOCTYPE[^>]*>|<\/\s*([^\s>]+)\s*>|<([^\s/>!?]+)((?:\s+[^\s=/>]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*(\/?)>|([^<]+)/g;
  for (const m of text.matchAll(tokens)) {
    const [whole, cdata, closing, opening, attributes, selfClosing, chars] = m;
    const top = stack[stack.length - 1];
    if (cdata !== undefined) top.text.push(cdata);
    else if (closing !== undefined) {
      if (stack.length === 1) throw new Error(`The XML has a closing tag </${closing}> with nothing open.`);
      const done = stack.pop() as Node;
      if (name(closing) !== done.tag) throw new Error(`The XML closes </${closing}> where <${done.tag}> was open.`);
      add(stack[stack.length - 1], done.tag, finish(done));
    } else if (opening !== undefined) {
      const node = fresh(name(opening));
      if (withAttributes) {
        for (const a of (attributes ?? "").matchAll(/([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
          if (strip && (a[1] === "xmlns" || a[1].startsWith("xmlns:"))) continue;
          node.attrs[`@${name(a[1])}`] = xmlValue(decodeEntities(a[2] ?? a[3] ?? a[4] ?? ""));
        }
      }
      if (selfClosing) add(top, node.tag, finish(node));
      else stack.push(node);
    } else if (chars !== undefined && !whole.startsWith("<!--")) top.text.push(decodeEntities(chars));
  }
  if (stack.length > 1) throw new Error(`The XML ends with <${stack[stack.length - 1].tag}> still open.`);
  return finish(root) === "" ? {} : finish(root);
}

interface XStep {
  axis: "child" | "descendant";
  name: string;
  attr?: string;
  text?: boolean;
  predicates: ((node: unknown, position: number, size: number) => boolean)[];
}

function parseXPath(expr: string): XStep[] {
  const steps: XStep[] = [];
  let i = 0;
  while (i < expr.length) {
    let axis: XStep["axis"] = "child";
    if (expr.startsWith("//", i)) {
      axis = "descendant";
      i += 2;
    } else if (expr[i] === "/") i++;
    const m = /^(text\(\)|@?[\w:.*-]+)/.exec(expr.slice(i));
    if (!m) throw new Error(`Cannot read the XPath near "${expr.slice(i, i + 12)}".`);
    i += m[0].length;
    const step: XStep = { axis, name: m[0], predicates: [] };
    if (m[0].startsWith("@")) {
      step.attr = m[0].slice(1);
      step.name = "";
    } else if (m[0] === "text()") {
      step.text = true;
      step.name = "";
    }
    while (expr[i] === "[") {
      const end = expr.indexOf("]", i);
      const inner = expr.slice(i + 1, end).trim();
      i = end + 1;
      const eq = /^(@?[\w:.-]+)\s*(=|!=|<=|>=|<|>)\s*(?:'([^']*)'|"([^"]*)"|(-?\d+(?:\.\d+)?))$/.exec(inner);
      if (/^\d+$/.test(inner)) step.predicates.push((_n, pos) => pos === +inner);
      else if (inner === "last()") step.predicates.push((_n, pos, size) => pos === size);
      else if (eq) {
        const [, field, op, s1, s2, n] = eq;
        const want: string | number = s1 ?? s2 ?? Number(n);
        step.predicates.push((node) => {
          const v = field.startsWith("@") ? (node as Record<string, unknown>)?.[field] : textOf((node as Record<string, unknown>)?.[field]);
          const a = typeof want === "number" ? Number(v) : String(v);
          switch (op) {
            case "=":
              return a === want;
            case "!=":
              return a !== want;
            case "<":
              return a < want;
            case ">":
              return a > want;
            case "<=":
              return a <= want;
            default:
              return a >= want;
          }
        });
      } else if (/^@?[\w:.-]+$/.test(inner)) step.predicates.push((node) => (node as Record<string, unknown>)?.[inner] !== undefined);
    }
    steps.push(step);
  }
  return steps;
}

const textOf = (v: unknown): unknown => (isObject(v) ? v["#text"] : v);

/** Nodes an XPath selects from a parsed document: `//order[@status='Returned']/id`, `/orders/order[2]`, `//order/@id`, `//name/text()`. */
export function xpath(doc: unknown, expr: string): unknown[] {
  let current: unknown[] = [doc];
  for (const step of parseXPath(expr)) {
    const next: unknown[] = [];
    for (const node of current) {
      if (step.attr !== undefined) {
        const collect = (n: unknown): void => {
          if (isObject(n) && `@${step.attr}` in n) next.push(n[`@${step.attr}`]);
          if (step.axis === "descendant") for (const v of Object.values(isObject(n) ? n : {})) (Array.isArray(v) ? v : [v]).forEach(collect);
        };
        collect(node);
        continue;
      }
      if (step.text) {
        const t = textOf(node);
        if (t !== undefined && t !== node) next.push(t);
        else if (typeof node !== "object" && node !== undefined) next.push(node);
        continue;
      }
      const candidates: unknown[] = [];
      const gather = (n: unknown): void => {
        if (!isObject(n)) return;
        for (const [k, v] of Object.entries(n)) {
          if (k.startsWith("@") || k === "#text") continue;
          const list = Array.isArray(v) ? v : [v];
          if (step.name === "*" || k === step.name) candidates.push(...list.map((item) => ({ item, key: k })));
          if (step.axis === "descendant") list.forEach(gather);
        }
      };
      if (Array.isArray(node)) node.forEach(gather);
      else gather(node);
      const items = (candidates as { item: unknown }[]).map((c) => c.item);
      let kept = items;
      for (const p of step.predicates) kept = kept.filter((it, idx) => p(it, idx + 1, kept.length));
      next.push(...kept);
    }
    current = next;
  }
  return current;
}

/** The records of an XML document: the elements an XPath selects, or the repeated element under the root. */
export function xmlRecords(doc: unknown, path?: string): unknown[] {
  if (path) return xpath(doc, path);
  const find = (n: unknown): unknown[] | null => {
    if (!isObject(n)) return null;
    for (const v of Object.values(n)) if (Array.isArray(v)) return v;
    for (const v of Object.values(n)) {
      const inner = find(v);
      if (inner) return inner;
    }
    return null;
  };
  return find(doc) ?? [doc];
}

// ---- HTML tables ------------------------------------------------------------------------------------------------------------------------------------------

export interface HtmlTable {
  index: number;
  caption: string | null;
  id: string | null;
  df: DataFrame;
}

const decode = (s: string): string =>
  s
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, n: string) => String.fromCodePoint(+n))
    .replace(/\s+/g, " ")
    .trim();

/** Every table of an HTML page, the first row (or the row of <th>) as the header. */
export function htmlTables(html: string): HtmlTable[] {
  const out: HtmlTable[] = [];
  const re = /<table\b([^>]*)>([\s\S]*?)<\/table>/gi;
  let m: RegExpExecArray | null;
  let index = 0;
  while ((m = re.exec(html))) {
    const attrs = m[1];
    const body = m[2];
    const caption = /<caption[^>]*>([\s\S]*?)<\/caption>/i.exec(body);
    const rows = [...body.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map((r) => [...r[1].matchAll(/<t([hd])\b[^>]*>([\s\S]*?)<\/t[hd]>/gi)].map((c) => ({ th: c[1].toLowerCase() === "h", text: decode(c[2]) })));
    index++;
    if (rows.length === 0) continue;
    const header = rows[0];
    const width = Math.max(...rows.map((r) => r.length));
    const names = Array.from({ length: width }, (_, i) => header[i]?.text || `column_${i + 1}`);
    const dataRows = rows.slice(1);
    const columns: Column[] = names.map((name, ci) => {
      const raw = dataRows.map((r) => r[ci]?.text ?? null);
      const numeric = raw.every((v) => v === null || v === "" || (/^-?[\d,]*\.?\d+$/.test(v) && Number.isFinite(Number(v.replace(/,/g, "")))));
      const values: CellValue[] = raw.map((v) => (v === null || v === "" ? null : numeric ? Number(v.replace(/,/g, "")) : v));
      return { name, type: numeric && raw.some((v) => v) ? (values.every((v) => v === null || Number.isInteger(v)) ? "int64" : "float64") : "string", values };
    });
    out.push({ index, caption: caption ? decode(caption[1]) : null, id: /\bid=["']([^"']+)["']/i.exec(attrs)?.[1] ?? null, df: { rowCount: dataRows.length, columns } });
  }
  return out;
}
