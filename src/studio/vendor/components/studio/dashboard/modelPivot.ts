// dashboard/modelPivot.ts
// A pivot table on a semantic model, as Excel builds one on a data model: the rows and the columns are columns of the model's tables, the values are its measures (a measure is worked out in the
// context of each cell, by its own definition), a hierarchy of the model can give the rows, and a measure with a KPI shows its target and status. The answer is the shape the Matrix visual draws,
// and it is the one the person's roles allow (a role's row filter narrows every cell).
import { rowKey, ROW_KEY_SEPARATOR, isRowOpen } from "./matrixRows";
import { kpiStatusOf, type SemanticModel, type Session } from "@/lib/model/semantic";
import type { DaxOnEngine } from "@/lib/model/dax/onEngine";
import type { Cell } from "@/lib/model/types";
import { compareText } from "@/lib/text/compareText";

export interface ModelPivotFilter {
  /** A column of the model: `Customer[region]`. */
  column: string;
  values: (string | number)[];
}

export interface ModelPivotSpec {
  /** The columns down the side (`Customer[region]`); more than one are crossed. Ignored when a hierarchy gives the rows. */
  rows?: string[];
  /** One column across the top: its values become the series. Needs exactly one measure. */
  columns?: string;
  /** The model's measures by name, in the order of the columns. */
  measures: string[];
  /** A hierarchy of the model for the rows: each member with the measures of its own, the levels opened under the ones in `expandedRows`. */
  hierarchy?: string;
  expandedRows?: string[] | "all";
  filters?: ModelPivotFilter[];
  /** A measure with a KPI is followed by its target and its status (1 good, 0 so-so, -1 bad). */
  kpi?: boolean;
  /** Leave out the rows whose measures are all empty (the default). */
  hideBlank?: boolean;
}

export interface ModelPivotResult {
  chartData: { name: string; [key: string]: number | string }[];
  measureKeys: string[];
  hasConfig: boolean;
  /** The text of the DAX the pivot asked the model (the rows of a hierarchy are asked level by level). */
  dax: string[];
  /** The format string each measure of the model has, for the number format of its column. */
  formats: Record<string, string>;
}

const num = (v: Cell): number => (typeof v === "number" ? v : v === null || v === undefined || v === "" ? Number.NaN : Number(v));
const key = (v: Cell): string => (v === null || v === "" ? "(blank)" : String(v));
const text = (v: string | number): string => (typeof v === "number" ? String(v) : `"${String(v).replace(/"/g, '""')}"`);

/** `Customer[region]` or `'Order lines'[region]` as the table and the column. */
export function splitReference(ref: string): { table: string; column: string } {
  const m = /^\s*(?:'((?:[^']|'')+)'|([A-Za-z_][\w ]*?))\s*\[([^\]]+)\]\s*$/.exec(ref);
  if (!m) throw new Error(`"${ref}" is not a column of the model. Write it as Table[Column].`);
  return { table: (m[1] ?? m[2]).replace(/''/g, "'"), column: m[3] };
}

const quoted = (table: string, column: string): string => `${/^[A-Za-z_][A-Za-z0-9_]*$/.test(table) ? table : `'${table.replace(/'/g, "''")}'`}[${column}]`;

/** A column of a table as the pivot's spec names it: `Customer[region]`, or `'Order lines'[region]`. */
export const columnReference = quoted;

/** What a pivot asks the model and how it turns the answers into the Matrix's shape: the queries (each EVALUATE SUMMARIZECOLUMNS), and a function of their rows. A hierarchy asks the model itself, level by level, and has no queries. */
export interface ModelPivotPlan {
  /** The DAX of each query; `lowerable` is the same question written so the engine can take it (the filters inside SUMMARIZECOLUMNS), when it is not the same text. */
  queries: { dax: string; lowerable?: string }[];
  build(answers: Cell[][][]): ModelPivotResult;
}

/** A pivot worked out by the JavaScript evaluator. */
export function modelPivot(model: SemanticModel, spec: ModelPivotSpec, session: Session = {}): ModelPivotResult {
  const plan = planModelPivot(model, spec, session);
  return plan.build(plan.queries.map((q) => model.query(q.dax, session)[0].rows));
}

/** A pivot worked out in the data engine where the question lowers to SQL, the evaluator for the rest; `via` says which. */
export async function modelPivotOnEngine(onEngine: DaxOnEngine, spec: ModelPivotSpec, session: Session = {}): Promise<ModelPivotResult & { via: "sql" | "interpreter"; refused?: string }> {
  const plan = planModelPivot(onEngine.model, spec, session);
  const answers: Cell[][][] = [];
  let via: "sql" | "interpreter" = plan.queries.length > 0 ? "sql" : "interpreter";
  let refused: string | undefined;
  for (const q of plan.queries) {
    const worked = await onEngine.summarize(q.lowerable ?? q.dax, session);
    // A query written for the engine is another text from the one shown: the evaluator is asked the shown one when the engine refuses.
    if (worked.via === "interpreter" && q.lowerable) {
      via = "interpreter";
      refused ??= worked.refused;
      answers.push(onEngine.model.query(q.dax, session)[0].rows);
      continue;
    }
    if (worked.via === "interpreter") {
      via = "interpreter";
      refused ??= worked.refused;
    }
    answers.push(worked.value.rows);
  }
  return { ...plan.build(answers), via, ...(refused ? { refused } : {}) };
}

export function planModelPivot(model: SemanticModel, spec: ModelPivotSpec, session: Session = {}): ModelPivotPlan {
  const dax: string[] = [];
  const formats: Record<string, string> = {};
  for (const name of spec.measures) {
    const measure = model.model.measure(name);
    if (!measure) throw new Error(`The model has no measure [${name}].`);
    if (measure.def.format) formats[name] = measure.def.format;
  }
  const filterArgs = (spec.filters ?? []).map((f) => {
    const { table, column } = splitReference(f.column);
    return `${quoted(table, column)} IN {${f.values.map(text).join(", ")}}`;
  });
  const wrap = (body: string): string => (filterArgs.length > 0 ? `CALCULATETABLE(\n  ${body},\n  ${filterArgs.join(",\n  ")}\n)` : body);
  const targetOf = (name: string): string | null => {
    const kpi = model.model.measure(name)?.def.kpi;
    return kpi ? (kpi.goalExpression ?? (kpi.target ? `[${kpi.target}]` : null)) : null;
  };
  const kpiColumns = spec.kpi ? spec.measures.filter((name) => targetOf(name) !== null) : [];

  // the values asked of every group: the measures, then the target of each one with a KPI
  const asked = [...spec.measures.map((name) => `[${name}]`), ...kpiColumns.map((name) => targetOf(name)!)];
  const askedPairs = asked.map((expr, i) => `"v${i}", ${expr}`).join(", ");
  const valuesOf = (cells: Cell[]): Record<string, number> => {
    const out: Record<string, number> = {};
    spec.measures.forEach((name, i) => (out[name] = num(cells[i])));
    kpiColumns.forEach((name, i) => {
      const value = cells[spec.measures.indexOf(name)];
      const target = cells[spec.measures.length + i];
      const status = kpiStatusOf(model.model.measure(name)!.def.kpi!, value, target);
      out[`${name} target`] = num(target);
      out[`${name} status`] = status.status === null ? Number.NaN : status.status;
    });
    return out;
  };
  const keysOfValues = [...spec.measures, ...kpiColumns.flatMap((name) => [`${name} target`, `${name} status`])];

  // rows from a hierarchy of the model
  if (spec.hierarchy) {
    const levelRows = model.hierarchyRows(spec.hierarchy, spec.measures, { hideBlank: true, session });
    dax.push(`hierarchy ${spec.hierarchy}`);
    const top = levelRows.filter((r) => r.level === 1);
    const deepest = Math.max(...levelRows.map((r) => r.level), 1);
    const out: ModelPivotResult["chartData"] = [];
    const walk = (parentPath: Cell[]): void => {
      for (const r of levelRows.filter((x) => x.level === parentPath.length + 1 && parentPath.every((p, i) => x.path[i] === p))) {
        const ancestors = r.path.slice(0, -1).map(key);
        const k = rowKey(ancestors, key(r.label));
        const hasBelow = r.level < deepest && levelRows.some((x) => x.level === r.level + 1 && r.path.every((p, i) => x.path[i] === p));
        const open = hasBelow && isRowOpen(spec.expandedRows, k);
        out.push({
          name: key(r.label),
          __depth: r.level - 1,
          __key: k,
          ...(hasBelow ? { __expandable: 1, __open: open ? 1 : 0 } : {}),
          ...Object.fromEntries(spec.measures.map((name) => [name, num(r.values[name])])),
        });
        if (open) walk(r.path);
      }
    };
    void top;
    walk([]);
    return { queries: [], build: () => ({ chartData: out, measureKeys: spec.measures, hasConfig: true, dax, formats }) };
  }

  const rows = spec.rows ?? [];
  if (rows.length === 0) throw new Error("A pivot needs columns for its rows, or a hierarchy.");
  const refs = rows.map((r) => {
    const { table, column } = splitReference(r);
    return { table, column, dax: quoted(table, column) };
  });

  // The filters of the pivot as arguments of SUMMARIZECOLUMNS itself: the engine takes that form (CALCULATETABLE around it is the evaluator's).
  const inside = (body: string[]): string => `EVALUATE\nSUMMARIZECOLUMNS(${[...body.slice(0, -1), ...filterArgs, body[body.length - 1]].join(", ")})`;

  // one measure by the values of a column across the top
  if (spec.columns) {
    if (spec.measures.length !== 1) throw new Error("A pivot with a column across the top shows one measure.");
    const across = splitReference(spec.columns);
    const parts = [...refs.map((r) => r.dax), quoted(across.table, across.column)];
    const query = `EVALUATE\n${wrap(`SUMMARIZECOLUMNS(${parts.join(", ")}, "v0", [${spec.measures[0]}])`)}`;
    dax.push(query);
    const n = refs.length;
    const order = (table: string, column: string, values: string[]): string[] => {
      try {
        const sorted = new Map(model.sortedValues(table, column).map((v, i) => [key(v), i]));
        return [...values].sort((a, b) => (sorted.get(a) ?? Infinity) - (sorted.get(b) ?? Infinity));
      } catch {
        return [...values].sort();
      }
    };
    const lowerable = filterArgs.length > 0 ? inside([...parts, `"v0", [${spec.measures[0]}]`]) : undefined;
    return {
      queries: [{ dax: query, ...(lowerable ? { lowerable } : {}) }],
      build: ([resultRows]) => {
        const series = order(across.table, across.column, [...new Set(resultRows.map((r) => key(r[n])))]);
        const byRow = new Map<string, { name: string; [k: string]: number | string }>();
        for (const r of resultRows) {
          const name = r.slice(0, n).map(key).join(" › ");
          if (!byRow.has(name)) byRow.set(name, { name });
          byRow.get(name)![key(r[n])] = num(r[n + 1]);
        }
        const rowOrder = n === 1 ? order(refs[0].table, refs[0].column, [...byRow.keys()]) : [...byRow.keys()];
        return { chartData: rowOrder.map((name) => byRow.get(name)!), measureKeys: series, hasConfig: true, dax, formats };
      },
    };
  }

  const parts = [...refs.map((r) => r.dax), askedPairs];
  const query = `EVALUATE\n${wrap(`SUMMARIZECOLUMNS(${parts.join(", ")})`)}`;
  dax.push(query);
  const n = refs.length;
  const lowerable = filterArgs.length > 0 ? inside(parts) : undefined;
  return {
    queries: [{ dax: query, ...(lowerable ? { lowerable } : {}) }],
    build: ([resultRows]) => {
      let data: ModelPivotResult["chartData"] = resultRows.map((cells) => ({ name: cells.slice(0, n).map(key).join(" › "), ...valuesOf(cells.slice(n)) }));
      if (spec.hideBlank !== false) data = data.filter((r) => spec.measures.some((name) => !Number.isNaN(r[name] as number)));
      if (n === 1) {
        try {
          const order = new Map(model.sortedValues(refs[0].table, refs[0].column).map((v, i) => [key(v), i]));
          data.sort((a, b) => (order.get(a.name) ?? Infinity) - (order.get(b.name) ?? Infinity));
        } catch {
          data.sort((a, b) => compareText(a.name, b.name));
        }
      }
      return { chartData: data, measureKeys: keysOfValues, hasConfig: true, dax, formats };
    },
  };
}

export { ROW_KEY_SEPARATOR };
