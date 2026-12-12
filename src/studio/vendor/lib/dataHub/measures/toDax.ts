// A measure written in the simple language (SUM(orders.amount), COUNT(orders), CALCULATE(SUM(orders.qty), orders.region = "East"), parseFormula.ts) as the DAX the model's own engine reads, so a
// pivot table or any other reader of the model that only speaks DAX can use it. The simple language compiles to SQL over one table at a time (compileFormula.ts) and has no filter context of
// its own; as DAX the same aggregates are worked out under whatever the reader filters by (a pivot's row and column values), which is what a pivot needs.
//
// Differences from the SQL the simple language compiles to, on purpose (they are DAX's): text in a CALCULATE filter is compared without regard to case; a CALCULATE filter on one table reaches the
// others through the model's relationships; a division by zero or by nothing is blank (`DIVIDE`), as the SQL's `NULLIF` makes it NULL.

import { parseFormula, type FormulaNode } from "./parseFormula";

/** A table's name and its columns' names, as the model holds them (a dataset's name; the frame's columns). */
export interface DaxNames {
  name: string;
  columns: string[];
}

const quoteTable = (name: string): string => `'${name.replace(/'/g, "''")}'`;
const reference = (table: string, column: string): string => `${quoteTable(table)}[${column.replace(/]/g, "]]")}]`;
const text = (value: string): string => `"${value.replace(/"/g, '""')}"`;

function tableNamed(tables: readonly DaxNames[], name: string): DaxNames | null {
  const lower = name.toLowerCase();
  return tables.find((t) => t.name.toLowerCase() === lower) ?? null;
}

function columnNamed(table: DaxNames, name: string): string | null {
  const lower = name.toLowerCase();
  return table.columns.find((c) => c.toLowerCase() === lower) ?? null;
}

class Unresolved extends Error {}

function write(node: FormulaNode, tables: readonly DaxNames[]): string {
  switch (node.kind) {
    case "number":
      return String(node.value);
    case "string":
      return text(node.value);
    case "unaryMinus":
      return `(-${write(node.operand, tables)})`;
    case "binary": {
      const left = write(node.left, tables);
      const right = write(node.right, tables);
      return node.op === "/" ? `DIVIDE(${left}, ${right})` : `(${left} ${node.op} ${right})`;
    }
    case "aggregate": {
      const table = tableNamed(tables, node.table);
      if (!table) throw new Unresolved(node.table);
      if (node.column === null) return `COUNTROWS(${quoteTable(table.name)})`;
      const column = columnNamed(table, node.column);
      if (column === null) throw new Unresolved(`${node.table}.${node.column}`);
      const fn = node.fn === "AVG" ? "AVERAGE" : node.fn === "COUNT" ? "COUNTA" : node.fn;
      return `${fn}(${reference(table.name, column)})`;
    }
    case "calculate": {
      // The simple language ANDs its filters. The DAX engine takes a later filter argument on a column as replacing an earlier one on the same column (it does not intersect them, as DAX proper does),
      // so the filters on one column go into one argument joined with `&&`: `qty >= 4, qty < 8` is `qty >= 4 && qty < 8`.
      const byColumn = new Map<string, string[]>();
      for (const f of node.filters) {
        const table = tableNamed(tables, f.table);
        const column = table ? columnNamed(table, f.column) : null;
        if (!table || column === null) throw new Unresolved(`${f.table}.${f.column}`);
        const ref = reference(table.name, column);
        const tests = byColumn.get(ref) ?? [];
        tests.push(`${ref} ${f.op === "!=" ? "<>" : f.op} ${typeof f.value === "number" ? String(f.value) : text(f.value)}`);
        byColumn.set(ref, tests);
      }
      const filters = [...byColumn.values()].map((tests) => tests.join(" && "));
      return `CALCULATE(${[write(node.expr, tables), ...filters].join(", ")})`;
    }
  }
}

/**
 * The DAX of a formula written in the simple language, or null when it is not in the simple language (it is DAX already, or neither) or names a table or column the model does not have: the caller
 * keeps the text and the DAX engine says what is wrong with it.
 */
export function simpleFormulaToDax(formula: string, tables: readonly DaxNames[]): string | null {
  const parsed = parseFormula(formula);
  if (!parsed.ok) return null;
  try {
    return write(parsed.node, tables);
  } catch (error) {
    if (error instanceof Unresolved) return null;
    throw error;
  }
}
