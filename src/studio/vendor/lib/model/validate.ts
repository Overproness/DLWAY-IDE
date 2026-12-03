// A check of a DAX formula against the model's names, without running it: the functions exist, the tables and columns it names exist, a bare [Name] is a measure or a column. The message says what is wrong in the words
// the editor shows.

import { FUNCTIONS } from "./dax/functions";
import { parseExpression } from "./dax/parser";
import { groupAndBinColumns } from "./groupsAndBins";
import type { Node } from "./dax/ast";
import type { ModelDefinition } from "./types";

export type Validation = { ok: true } | { ok: false; message: string };

/** The names a model has: tables (with their columns) and measures. */
function namesOf(def: Pick<ModelDefinition, "tables" | "measures" | "calculatedColumns" | "calculatedTables" | "calculationGroups" | "fieldParameters" | "groups" | "bins">): { tables: Map<string, Set<string> | null>; measures: Set<string>; columns: Set<string> } {
  const tables = new Map<string, Set<string> | null>();
  const columns = new Set<string>();
  for (const t of def.tables) {
    const set = new Set(t.columns.map((c) => c.name.toLowerCase()));
    tables.set(t.name.toLowerCase(), set);
    for (const c of set) columns.add(c);
  }
  for (const c of [...(def.calculatedColumns ?? []), ...groupAndBinColumns(def)]) {
    tables.get(c.table.toLowerCase())?.add(c.name.toLowerCase());
    columns.add(c.name.toLowerCase());
  }
  // A calculated table's columns are not known until it is computed.
  for (const t of def.calculatedTables ?? []) if (!tables.has(t.name.toLowerCase())) tables.set(t.name.toLowerCase(), null);
  for (const g of def.calculationGroups ?? []) tables.set(g.name.toLowerCase(), new Set([(g.column ?? g.name).toLowerCase(), "ordinal"]));
  for (const p of def.fieldParameters ?? []) tables.set(p.name.toLowerCase(), new Set([p.name.toLowerCase(), `${p.name} fields`.toLowerCase(), `${p.name} order`.toLowerCase()]));
  return { tables, measures: new Set((def.measures ?? []).map((m) => m.name.toLowerCase())), columns };
}

export function validateDax(def: Pick<ModelDefinition, "tables" | "measures" | "calculatedColumns" | "calculatedTables" | "calculationGroups" | "fieldParameters" | "groups" | "bins">, formula: string, options: { allowRowColumns?: boolean } = {}): Validation {
  let ast: Node;
  try {
    ast = parseExpression(formula);
  } catch (e) {
    return { ok: false, message: (e as Error).message };
  }
  const known = namesOf(def);
  const literals = new Set<string>();
  const collect = (n: Node): void => {
    if (n.t === "str") literals.add(n.v.toLowerCase());
    forEachChild(n, collect);
  };
  collect(ast);

  let problem: string | null = null;
  const fail = (m: string): void => {
    problem ??= m;
  };
  const visit = (node: Node, vars: Set<string>): void => {
    if (problem) return;
    switch (node.t) {
      case "call":
        if (!FUNCTIONS[node.name]) return fail(`The function ${node.name} is not supported.`);
        break;
      case "col": {
        if (node.table !== null) {
          if (vars.has(node.table.toLowerCase())) break;
          const cols = known.tables.get(node.table.toLowerCase());
          if (cols === undefined) return fail(`The table "${node.table}" was not found in the model.`);
          if (cols !== null && !cols.has(node.name.toLowerCase()) && !known.measures.has(node.name.toLowerCase())) return fail(`The column "${node.name}" was not found in the table "${node.table}".`);
        } else {
          const n = node.name.toLowerCase();
          if (!known.measures.has(n) && !known.columns.has(n) && !literals.has(n) && !vars.has(n)) return fail(`Cannot find [${node.name}]: it is not a measure of the model.`);
          if (!known.measures.has(n) && !options.allowRowColumns && !literals.has(n) && !vars.has(n)) {
            // A bare column name is only meaningful with a row to read it from: a calculated column, an iterator, a filter.
            const inRow = inRowContext(ast, node);
            if (!inRow) return fail(`[${node.name}] is a column, not a measure: write it as Table[${node.name}] and aggregate it.`);
          }
        }
        break;
      }
      case "ident":
        if (!vars.has(node.name.toLowerCase()) && !known.tables.has(node.name.toLowerCase())) return fail(`The name "${node.name}" is not a table or a variable.`);
        break;
      case "let": {
        const scope = new Set(vars);
        for (const d of node.decls) {
          visit(d.value, scope);
          scope.add(d.name.toLowerCase());
        }
        visit(node.body, scope);
        return;
      }
      default:
        break;
    }
    forEachChild(node, (c) => visit(c, vars));
  };
  visit(ast, new Set());
  return problem ? { ok: false, message: problem } : { ok: true };
}

function forEachChild(n: Node, f: (c: Node) => void): void {
  switch (n.t) {
    case "call":
      n.args.forEach(f);
      break;
    case "unary":
      f(n.a);
      break;
    case "bin":
    case "in":
      f(n.a);
      f(n.b);
      break;
    case "ctor":
      n.rows.forEach((r) => r.forEach(f));
      break;
    case "let":
      n.decls.forEach((d) => f(d.value));
      f(n.body);
      break;
    default:
      break;
  }
}

const ROW_FUNCTIONS = /^(FILTER|ADDCOLUMNS|SELECTCOLUMNS|SUMX|AVERAGEX|MINX|MAXX|COUNTX|COUNTAX|PRODUCTX|MEDIANX|CONCATENATEX|RANKX|TOPN|GENERATE|GENERATEALL|GROUPBY|SUMMARIZE|STDEVX\.[SP]|VARX\.[SP]|PERCENTILEX\.(INC|EXC)|GEOMEANX)$/;

/** Whether a node sits inside an argument of a function that supplies a row (an iterator or filter). */
function inRowContext(root: Node, target: Node): boolean {
  let found = false;
  const walk = (n: Node, inRow: boolean): void => {
    if (found) return;
    if (n === target) {
      found = inRow;
      return;
    }
    if (n.t === "call") {
      const nextRow = inRow || ROW_FUNCTIONS.test(n.name);
      n.args.forEach((a, i) => walk(a, i === 0 && ROW_FUNCTIONS.test(n.name) ? inRow : nextRow));
      return;
    }
    forEachChild(n, (c) => walk(c, inRow));
  };
  walk(root, false);
  return found;
}
