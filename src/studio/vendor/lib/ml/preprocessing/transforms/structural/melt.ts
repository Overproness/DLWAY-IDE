import type { Transform, DataFrame, TransformResult, Column, CellValue, ColumnType } from "../../types";
import { registerTransform } from "../../registry";

interface Params {
  idColumns: string[];
  valueColumns: string[];
  varName: string;
  valueName: string;
  /** Columns that go together in pairs (or threes): one line for each new value column, `name: first, second, third`. Each line lists its columns in the same order. */
  valueSets?: string;
  /** What to call each position of the sets in the key column, separated by commas (Q1, Q2). Empty: 1, 2, 3. */
  keyNames?: string;
}
interface State { idColumns: string[]; valueColumns: string[]; varName: string; valueName: string; valueSets?: { name: string; columns: string[] }[]; keyNames?: string[]; }

/** The lines `name: col, col` of a box of text. A line without a colon or without columns is ignored. */
export function parseValueSets(text: string | undefined): { name: string; columns: string[] }[] {
  return (text ?? "")
    .split(/\r?\n/)
    .map((line) => {
      const at = line.indexOf(":");
      if (at < 0) return null;
      const columns = line.slice(at + 1).split(",").map((c) => c.trim()).filter(Boolean);
      const name = line.slice(0, at).trim();
      return name && columns.length ? { name, columns } : null;
    })
    .filter((set): set is { name: string; columns: string[] } => set !== null);
}

/** The kind of value the melted column holds: what the columns it was made from hold, and text when they differ. */
function valueType(columns: Column[]): ColumnType {
  const types = new Set(columns.map((c) => c.type));
  if (types.size === 1) return columns[0].type;
  const numeric = [...types].every((t) => t === "int64" || t === "float64");
  return numeric ? "float64" : "string";
}

/** `base`, or `base 2`, `base 3`… when a column by that name is already in the table. */
function freeName(base: string, taken: Set<string>): string {
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) if (!taken.has(`${base} ${i}`)) return `${base} ${i}`;
}

const melt: Transform<Params, State> = {
  id: "melt",
  name: "Unpivoting / Melting",
  category: "structural",
  priority: 10,
  description: "Convert wide-format data to long-form (tidy) key-value pairs: one row per original row and chosen column, rows of one original row kept together.",
  workerRequired: false,
  trainingOnly: false,
  paramsSchema: {
    properties: {
      idColumns: { type: "multiselect", label: "Keep as they are", default: [], columnRole: "input", description: "These columns are repeated on every new row." },
      valueColumns: { type: "multiselect", label: "Turn into rows", default: [], columnRole: "input", description: "Leave empty to turn every other column into rows." },
      varName: { type: "string", label: "Variable column name", default: "variable" },
      valueName: { type: "string", label: "Value column name", default: "value" },
      valueSets: { type: "string", label: "Or unpivot columns in pairs: one line for each new value column (target: Q1_target, Q2_target)", default: "", advanced: true, description: "Each line names a new value column and lists the columns that fill it, in the same order on every line, so Q1_target and Q1_actual end up on one row as target and actual." },
      keyNames: { type: "string", label: "What to call each pair in the variable column, separated by commas (Q1, Q2)", default: "", advanced: true },
    },
  },

  validateParams(params: Params): string | null {
    const sets = parseValueSets(params.valueSets);
    if (sets.length > 0) {
      if (new Set(sets.map((s) => s.columns.length)).size > 1) return "Every line has to list the same number of columns.";
      if (new Set(sets.map((s) => s.name)).size < sets.length) return "Two lines name the same value column.";
      if (!(params.varName ?? "variable").trim()) return "Name the variable column.";
      return null;
    }
    if ((!params.valueColumns || params.valueColumns.length === 0) && (!params.idColumns || params.idColumns.length === 0)) return "Pick the columns to turn into rows.";
    const varName = (params.varName ?? "variable").trim();
    const valueName = (params.valueName ?? "value").trim();
    if (!varName || !valueName) return "Name both new columns.";
    if (varName === valueName) return "The two new columns need different names.";
    return null;
  },

  fit(df: DataFrame, params: Params): State {
    const idColumns = params.idColumns ?? [];
    // Nothing chosen to turn into rows: every column that is not kept as it is.
    const valueColumns = (params.valueColumns ?? []).length > 0 || idColumns.length === 0 ? (params.valueColumns ?? []) : df.columns.map((c) => c.name).filter((name) => !idColumns.includes(name));
    const valueSets = parseValueSets(params.valueSets);
    const keyNames = (params.keyNames ?? "").split(",").map((k) => k.trim()).filter(Boolean);
    return { idColumns, valueColumns, varName: (params.varName ?? "variable").trim() || "variable", valueName: (params.valueName ?? "value").trim() || "value", ...(valueSets.length ? { valueSets, keyNames } : {}) };
  },

  // Columns unpivoted in pairs: for each original row, one new row per position, holding the position's name and the value of each set's column at that position.
  // (Kept beside transform so the plain path below stays as it was.)

  transform(df: DataFrame, _params: Params, state: State): TransformResult {
    if (state.valueSets?.length) {
      const sets = state.valueSets;
      const width = sets[0].columns.length;
      const used = new Set(sets.flatMap((s) => s.columns));
      const idCols = state.idColumns.filter((n) => !used.has(n)).map((n) => df.columns.find((c) => c.name === n)).filter((c): c is Column => !!c);
      const missing = sets.flatMap((s) => s.columns).filter((n) => !df.columns.some((c) => c.name === n));
      if (missing.length > 0) return { df, diagnostics: [`Not in the table: ${[...new Set(missing)].join(", ")}`] };
      const rows = df.rowCount * width;
      const taken = new Set(idCols.map((c) => c.name));
      const varName = freeName(state.varName, taken);
      taken.add(varName);
      const key: (string | null)[] = [];
      for (let r = 0; r < df.rowCount; r++) for (let p = 0; p < width; p++) key.push(state.keyNames?.[p] ?? String(p + 1));
      const out: Column[] = idCols.map((col) => ({ name: col.name, type: col.type, values: Array.from({ length: rows }, (_, i) => col.values[Math.floor(i / width)]) }));
      out.push({ name: varName, type: "string", values: key });
      for (const set of sets) {
        const cols = set.columns.map((n) => df.columns.find((c) => c.name === n)!);
        const values: CellValue[] = [];
        for (let r = 0; r < df.rowCount; r++) for (let p = 0; p < width; p++) values.push(cols[p].values[r]);
        const name = freeName(set.name, taken);
        taken.add(name);
        out.push({ name, type: valueType(cols), values });
      }
      return { df: { columns: out, rowCount: rows }, diagnostics: [`Melted ${df.rowCount} rows × ${width} positions of ${sets.length} columns → ${rows} rows`] };
    }
    const melted = new Set(state.valueColumns);
    const idCols = state.idColumns.filter((n) => !melted.has(n)).map(n => df.columns.find(c => c.name === n)).filter(Boolean) as Column[];
    const valCols = state.valueColumns.map(n => df.columns.find(c => c.name === n)).filter(Boolean) as Column[];
    if (valCols.length === 0) return { df, diagnostics: ["None of the chosen columns is in the table: nothing was melted."] };
    const diagnostics: string[] = [];
    const both = state.idColumns.filter((n) => melted.has(n));
    if (both.length > 0) diagnostics.push(`In both lists, so melted and not kept as an ID: ${both.join(", ")}`);
    const newRowCount = df.rowCount * valCols.length;
    const idColsOut: Column[] = idCols.map(col => ({
      name: col.name,
      type: col.type,
      values: Array.from({ length: newRowCount }, (_, i) => col.values[Math.floor(i / valCols.length)]),
    }));
    const varColValues: (string | null)[] = [];
    const valColValues: CellValue[] = [];
    for (let row = 0; row < df.rowCount; row++) {
      for (const vc of valCols) {
        varColValues.push(vc.name);
        valColValues.push(vc.values[row]);
      }
    }
    // The new columns must not take the name of a column that is kept.
    const taken = new Set(idCols.map((c) => c.name));
    const varName = freeName(state.varName, taken);
    taken.add(varName);
    const valueName = freeName(state.valueName, taken);
    if (varName !== state.varName || valueName !== state.valueName) diagnostics.push(`A new column was named ${[varName !== state.varName ? `"${varName}"` : "", valueName !== state.valueName ? `"${valueName}"` : ""].filter(Boolean).join(" and ")} because that name was taken`);
    const resultColumns: Column[] = [
      ...idColsOut,
      { name: varName, type: "string", values: varColValues },
      { name: valueName, type: valueType(valCols), values: valColValues },
    ];
    diagnostics.unshift(`Melted ${df.rowCount} rows × ${valCols.length} columns → ${newRowCount} rows`);
    return { df: { columns: resultColumns, rowCount: newRowCount }, diagnostics };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },
};

registerTransform(melt);
export { melt };
