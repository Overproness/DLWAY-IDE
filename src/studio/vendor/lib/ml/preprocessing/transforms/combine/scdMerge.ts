// A slowly changing dimension: a table of customers (or products, or stores) that is brought up to date from a fresh extract of the source, keeping or losing the old values.
//   Type 1 overwrites: the row of each key takes the new values, a new key is added, nothing of the past is kept.
//   Type 2 keeps history: when a tracked value changes, the current row is closed (valid_to is the change date, is_current is false) and a new row is added that starts that day.
// The first table is the dimension as it is now; the second is the fresh extract. Both are ordinary tables, so the same step serves a pipeline that rebuilds a table on every run.

import type { CellValue, Column, ColumnType, DataFrame, Transform, TransformResult } from "../../types";
import { registerTransform } from "../../registry";

type Params = Record<string, unknown>;
interface State {
  incoming: { columns: Column[]; rowCount: number };
}

const text = (v: unknown, fallback = ""): string => (typeof v === "string" ? v : v === undefined || v === null ? fallback : String(v));
const names = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x !== "") : []);
const same = (a: CellValue, b: CellValue): boolean => (a === null || a === undefined || a === "") && (b === null || b === undefined || b === "") ? true : String(a ?? "") === String(b ?? "");
const keyOf = (columns: Column[], i: number): string => JSON.stringify(columns.map((c) => c.values[i] ?? null));
const todayIso = (): string => new Date().toISOString().slice(0, 10);

function widen(a: ColumnType, b: ColumnType): ColumnType {
  if (a === b) return a;
  const numeric = (t: ColumnType) => t === "int64" || t === "float64";
  return numeric(a) && numeric(b) ? "float64" : "string";
}

export const scdMerge: Transform<Params, State> = {
  id: "scd-merge",
  name: "Update a slowly changing dimension",
  category: "combine",
  priority: 9,
  description: "Bring a dimension table (customers, products) up to date from a fresh extract: overwrite the old values (type 1), or close the old row and add a new one with its dates (type 2).",
  workerRequired: false,
  trainingOnly: false,
  multiInput: true,
  paramsSchema: {
    properties: {
      keyColumns: { type: "multiselect", label: "The business key (columns that identify one customer)", default: [], columnRole: "input", required: true },
      scdType: {
        type: "select",
        label: "When a value changes",
        enum: ["1", "2"],
        options: [
          { value: "1", label: "Overwrite it (type 1)", hint: "The old value is lost" },
          { value: "2", label: "Keep the history (type 2)", hint: "The old row is closed with an end date and a new row starts" },
        ],
        default: "2",
      },
      trackColumns: { type: "multiselect", label: "Columns whose change counts (empty = every column of the extract)", default: [], columnRole: "input" },
      asOf: { type: "string", label: "The date the change takes effect (YYYY-MM-DD; empty = today)", default: "", visibleWhen: { field: "scdType", in: ["2"] } },
      validFromColumn: { type: "string", label: "Column for the date a row starts", default: "valid_from", allowNewColumn: true, visibleWhen: { field: "scdType", in: ["2"] } },
      validToColumn: { type: "string", label: "Column for the date a row ends", default: "valid_to", allowNewColumn: true, visibleWhen: { field: "scdType", in: ["2"] } },
      currentColumn: { type: "string", label: "Column that says whether a row is the current one", default: "is_current", allowNewColumn: true, visibleWhen: { field: "scdType", in: ["2"] } },
      endOfTime: { type: "string", label: "The end date of a row that has not ended", default: "9999-12-31", advanced: true, visibleWhen: { field: "scdType", in: ["2"] } },
      beginningOfTime: { type: "string", label: "The start date given to rows that had no history yet", default: "1900-01-01", advanced: true, visibleWhen: { field: "scdType", in: ["2"] } },
      closeMissing: { type: "boolean", label: "Close the rows of keys that are no longer in the extract", default: false, advanced: true, visibleWhen: { field: "scdType", in: ["2"] } },
      surrogateKeyColumn: { type: "string", label: "Add a surrogate key column named (empty = none)", default: "", allowNewColumn: true, description: "A whole number given to every new row, counting on from the largest there is." },
    },
    required: ["keyColumns"],
  },
  validateParams: (p: { keyColumns?: unknown; scdType?: unknown; asOf?: unknown }) => {
    if (names(p.keyColumns).length === 0) return "Choose the business key: the columns that identify one record.";
    if (text(p.asOf).trim() !== "" && !/^\d{4}-\d{2}-\d{2}/.test(text(p.asOf).trim())) return "Write the date as YYYY-MM-DD.";
    return null;
  },

  // Not invoked at runtime: multiInput routes execution through fitMulti / transformMulti.
  fit(): State {
    return { incoming: { columns: [], rowCount: 0 } };
  },
  transform(df: DataFrame): TransformResult {
    return { df, diagnostics: ["skipped, multiInput transform, use fitMulti/transformMulti"] };
  },
  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },
  fitMulti(inputs: DataFrame[]): State {
    const incoming = inputs[1] ?? { columns: [], rowCount: 0 };
    return { incoming: { columns: incoming.columns, rowCount: incoming.rowCount } };
  },
  fitTransformMulti(inputs: DataFrame[], params: Params) {
    const state = this.fitMulti!(inputs, params);
    return { result: this.transformMulti!(inputs, params, state), state };
  },

  transformMulti(inputs: DataFrame[], params: Params, state: State): TransformResult {
    const current = inputs[0];
    const incoming: DataFrame = { columns: state.incoming.columns, rowCount: state.incoming.rowCount };
    const keys = names(params.keyColumns);
    const missingKey = keys.find((k) => !current.columns.some((c) => c.name === k) || !incoming.columns.some((c) => c.name === k));
    if (missingKey) return { df: current, diagnostics: [`The key column "${missingKey}" is not in both tables`], assertionPassed: false };
    const type2 = text(params.scdType, "2") === "2";
    const asOf = text(params.asOf).trim() || todayIso();
    const validFrom = text(params.validFromColumn, "valid_from") || "valid_from";
    const validTo = text(params.validToColumn, "valid_to") || "valid_to";
    const currentName = text(params.currentColumn, "is_current") || "is_current";
    const endOfTime = text(params.endOfTime, "9999-12-31");
    const beginning = text(params.beginningOfTime, "1900-01-01");
    const surrogate = text(params.surrogateKeyColumn).trim();
    const scd = new Set([validFrom, validTo, currentName]);

    // The columns of the result: the dimension's, then any column only the extract has, then the history columns and the surrogate key.
    const out: Column[] = current.columns.map((c) => ({ name: c.name, type: c.type, values: [...c.values] }));
    const byName = new Map(out.map((c) => [c.name, c]));
    for (const c of incoming.columns) {
      if (byName.has(c.name) || (type2 && scd.has(c.name))) continue;
      const added: Column = { name: c.name, type: c.type, values: new Array<CellValue>(current.rowCount).fill(null) };
      out.push(added);
      byName.set(c.name, added);
    }
    for (const c of incoming.columns) {
      const mine = byName.get(c.name);
      if (mine) mine.type = widen(mine.type, c.type);
    }
    let rows = current.rowCount;
    const ensure = (name: string, type: ColumnType, fill: (i: number) => CellValue): Column => {
      let column = byName.get(name);
      if (!column) {
        column = { name, type, values: Array.from({ length: rows }, (_, i) => fill(i)) };
        out.push(column);
        byName.set(name, column);
      }
      return column;
    };
    const fromCol = type2 ? ensure(validFrom, "string", () => beginning) : undefined;
    const toCol = type2 ? ensure(validTo, "string", () => endOfTime) : undefined;
    const curCol = type2 ? ensure(currentName, "boolean", () => true) : undefined;
    let nextKey = 0;
    let surrogateCol: Column | undefined;
    if (surrogate) {
      surrogateCol = byName.get(surrogate);
      if (!surrogateCol) {
        surrogateCol = { name: surrogate, type: "int64", values: new Array<CellValue>(rows).fill(null) };
        out.push(surrogateCol);
        byName.set(surrogate, surrogateCol);
      }
      for (const v of surrogateCol.values) if (typeof v === "number" && v > nextKey) nextKey = v;
      for (let i = 0; i < rows; i++) if (surrogateCol.values[i] === null || surrogateCol.values[i] === undefined) surrogateCol.values[i] = ++nextKey;
    }

    const tracked = (names(params.trackColumns).length ? names(params.trackColumns) : incoming.columns.map((c) => c.name)).filter((n) => !keys.includes(n) && incoming.columns.some((c) => c.name === n));
    const inCols = new Map(incoming.columns.map((c) => [c.name, c]));
    const keyColumns = keys.map((k) => byName.get(k)!);
    // Where each key's current row is.
    const currentRow = new Map<string, number>();
    for (let i = 0; i < rows; i++) if (!type2 || curCol!.values[i] === true) currentRow.set(keyOf(keyColumns, i), i);

    const appendRow = (inRow: number, validFromDate: string) => {
      for (const c of out) {
        const src = inCols.get(c.name);
        c.values.push(src ? (src.values[inRow] ?? null) : null);
      }
      if (type2) {
        fromCol!.values[rows] = validFromDate;
        toCol!.values[rows] = endOfTime;
        curCol!.values[rows] = true;
      }
      if (surrogateCol) surrogateCol.values[rows] = ++nextKey;
      rows++;
    };

    let added = 0;
    let changed = 0;
    let unchanged = 0;
    const seen = new Set<string>();
    for (let r = 0; r < incoming.rowCount; r++) {
      const key = JSON.stringify(keys.map((k) => inCols.get(k)!.values[r] ?? null));
      seen.add(key);
      const at = currentRow.get(key);
      if (at === undefined) {
        appendRow(r, asOf);
        currentRow.set(key, rows - 1);
        added++;
        continue;
      }
      const differs = tracked.some((n) => !same(byName.get(n)!.values[at] ?? null, inCols.get(n)!.values[r] ?? null));
      if (!differs) {
        unchanged++;
        continue;
      }
      changed++;
      if (type2) {
        toCol!.values[at] = asOf;
        curCol!.values[at] = false;
        appendRow(r, asOf);
        currentRow.set(key, rows - 1);
      } else {
        for (const n of tracked) byName.get(n)!.values[at] = inCols.get(n)!.values[r] ?? null;
      }
    }
    let closed = 0;
    if (type2 && params.closeMissing === true) {
      for (const [key, at] of currentRow) {
        if (seen.has(key) || curCol!.values[at] !== true) continue;
        toCol!.values[at] = asOf;
        curCol!.values[at] = false;
        closed++;
      }
    }
    const kind = type2 ? "Type 2" : "Type 1";
    const diagnostics = [`${kind}: ${added} new key${added === 1 ? "" : "s"}, ${changed} changed, ${unchanged} unchanged${closed ? `, ${closed} closed` : ""} → ${rows} rows`];
    return { df: { columns: out, rowCount: rows }, diagnostics };
  },

  describeFit: () => "Updates a slowly changing dimension from the second table",
};

registerTransform(scdMerge);
