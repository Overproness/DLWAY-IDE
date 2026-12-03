import type { Transform, DataFrame, TransformResult, Column, CellValue, ColumnType } from "../../types";
import { registerTransform } from "../../registry";
import { unionColumnMappings } from "../../recordParam";

type ColumnAlignment = "by_name" | "by_position";
type MismatchStrategy = "fill_null" | "error" | "coerce_type";

interface Params {
  columnAlignment: ColumnAlignment;
  schemaMismatchStrategy: MismatchStrategy;
  /** Columns that hold different kinds of value in different tables (numbers in one, words in another). "text" (the default) keeps every value and makes the column text; "stop" blocks the union and says which columns. Whole and decimal numbers together are not a mix. */
  mixedTypes?: "text" | "stop";
  /** Per secondary-input-index (1-based; input 0 is the primary/left branch) manual column
   *  mapping: source column name -> target output column name, or null to leave it unmapped
   *  (excluded from that input's contribution — any target column it might otherwise have
   *  matched by name is filled null for that input's rows instead). Only consulted when set;
   *  by-name auto-matching still applies to any column not mentioned here. */
  columnMappings: Record<number, Record<string, string | null>>;
  /** A column naming the input each row came from; empty for none. */
  sourceColumnName?: string;
  /** The names to write in it, one for each input, separated by commas: "2023, 2024". Left empty, "Table 1", "Table 2"… */
  sourceLabels?: string;
}
type State = Params;

function widenType(a: ColumnType, b: ColumnType): ColumnType {
  if (a === b) return a;
  if ((a === "int64" && b === "float64") || (a === "float64" && b === "int64")) return "float64";
  return "string";
}

function coerceValue(v: CellValue, targetType: ColumnType): CellValue {
  if (v == null) return null;
  if (targetType === "float64" || targetType === "int64") {
    const n = Number(v);
    return Number.isNaN(n) ? null : n;
  }
  return String(v);
}

/** Two column types that cannot be told apart in one column without turning it into text (whole and decimal numbers can). */
const mixes = (a: ColumnType, b: ColumnType): boolean => a !== b && widenType(a, b) === "string";

/** Applies this input's manual column mapping (if any): renames mapped columns, drops columns
 *  explicitly mapped to null. Columns with no entry pass through unchanged (still eligible for
 *  by-name auto-matching against other inputs). */
function applyColumnMapping(frame: DataFrame, mapping: Record<string, string | null> | undefined): DataFrame {
  if (!mapping) return frame;
  const columns: Column[] = [];
  for (const col of frame.columns) {
    if (!(col.name in mapping)) { columns.push(col); continue; }
    const target = mapping[col.name];
    if (target == null) continue; // explicitly unmapped — drop from this input's contribution
    columns.push({ ...col, name: target });
  }
  return { ...frame, columns };
}

/** The rows of the inputs stacked, as the settings say. */
function unionCore(inputs: DataFrame[], state: State): TransformResult {
  const diagnostics: string[] = [];
  const frames = inputs.map((frame, i) => applyColumnMapping(frame, state.columnMappings[i]));
  const [primary] = frames;
  const refuseMix = state.mixedTypes === "stop";
  const blocked = (conflicts: string[]): TransformResult => ({ df: primary, diagnostics: [`Union blocked, mixed types (${conflicts.join("; ")})`], assertionPassed: false });

  if (state.columnAlignment === "by_position") {
    const width = primary.columns.length;
    if (refuseMix) {
      const conflicts: string[] = [];
      for (let fi = 1; fi < frames.length; fi++) {
        for (let c = 0; c < Math.min(width, frames[fi].columns.length); c++) {
          const [a, b] = [primary.columns[c], frames[fi].columns[c]];
          if (mixes(a.type, b.type)) conflicts.push(`column ${c + 1} is ${a.type} in input 0 and ${b.type} in input ${fi}`);
        }
      }
      if (conflicts.length) return blocked(conflicts);
    }
    const outColumns: Column[] = primary.columns.map((c) => ({ name: c.name, type: c.type, values: [...c.values] }));
    for (let fi = 1; fi < frames.length; fi++) {
      const frame = frames[fi];
      if (frame.columns.length !== width) {
        if (state.schemaMismatchStrategy === "error") {
          diagnostics.push(`Input ${fi} has ${frame.columns.length} columns, expected ${width}, skipped.`);
          continue;
        }
        diagnostics.push(`Input ${fi} has ${frame.columns.length} columns (expected ${width}); padded/truncated.`);
      }
      for (let c = 0; c < width; c++) {
        const srcCol = frame.columns[c];
        for (let r = 0; r < frame.rowCount; r++) {
          outColumns[c].values.push(srcCol ? coerceValue(srcCol.values[r], outColumns[c].type) : null);
        }
      }
    }
    const rowCount = outColumns[0]?.values.length ?? 0;
    diagnostics.unshift(`Unioned ${frames.length} inputs by position → ${rowCount} rows`);
    return { df: { columns: outColumns, rowCount }, diagnostics };
  }

  // by_name
  const allNames: string[] = [];
  const seen = new Set<string>();
  const typeByName = new Map<string, ColumnType>();
  const mixed: string[] = [];
  frames.forEach((frame, fi) => {
    for (const col of frame.columns) {
      if (!seen.has(col.name)) {
        seen.add(col.name);
        allNames.push(col.name);
        typeByName.set(col.name, col.type);
      } else {
        if (mixes(typeByName.get(col.name)!, col.type)) mixed.push(`${col.name} is ${typeByName.get(col.name)} before input ${fi} and ${col.type} in it`);
        typeByName.set(col.name, widenType(typeByName.get(col.name)!, col.type));
      }
    }
  });
  if (refuseMix && mixed.length) return blocked(mixed);

  if (state.schemaMismatchStrategy === "error") {
    const gaps = frames
      .map((frame, i) => {
        const names = new Set(frame.columns.map((c) => c.name));
        const missing = allNames.filter((n) => !names.has(n));
        return missing.length ? `input ${i}: missing ${missing.join(", ")}` : null;
      })
      .filter((g): g is string => g != null);
    if (gaps.length) {
      return { df: primary, diagnostics: [`Union blocked, schema mismatch (${gaps.join("; ")})`], assertionPassed: false };
    }
  }

  const outColumns: Column[] = allNames.map((name) => ({ name, type: typeByName.get(name)!, values: [] }));
  let totalRows = 0;
  for (const frame of frames) {
    const colByName = new Map(frame.columns.map((c) => [c.name, c]));
    for (let r = 0; r < frame.rowCount; r++) {
      for (const outCol of outColumns) {
        const srcCol = colByName.get(outCol.name);
        outCol.values.push(srcCol ? coerceValue(srcCol.values[r], outCol.type) : null);
      }
    }
    totalRows += frame.rowCount;
  }
  diagnostics.push(`Unioned ${frames.length} inputs by name → ${totalRows} rows, ${allNames.length} columns`);
  return { df: { columns: outColumns, rowCount: totalRows }, diagnostics };
}

const union: Transform<Params, State> = {
  id: "union",
  name: "Union / Append",
  category: "combine",
  priority: 9,
  description: "Stack two or more connected nodes vertically.",
  workerRequired: false,
  trainingOnly: false,
  multiInput: true,
  paramsSchema: {
    properties: {
      columnAlignment: {
        type: "select", label: "Column alignment", default: "by_name",
        enum: ["by_name", "by_position"],
        options: [
          { value: "by_name", label: "By column name", hint: "Columns with the same name go together" },
          { value: "by_position", label: "By position", hint: "The first column with the first, the second with the second" },
        ],
      },
      schemaMismatchStrategy: {
        type: "select", label: "On schema mismatch", default: "fill_null",
        enum: ["fill_null", "error", "coerce_type"],
        options: [
          { value: "fill_null", label: "Fill what is missing with empty cells" },
          { value: "error", label: "Stop with an error" },
          { value: "coerce_type", label: "Convert to the first table's types" },
        ],
      },
      mixedTypes: {
        type: "select", label: "A column that holds numbers in one table and words in another", default: "text",
        enum: ["text", "stop"],
        options: [
          { value: "text", label: "Keep every value and make the column text", hint: "The default" },
          { value: "stop", label: "Stop and say which columns", hint: "Whole and decimal numbers together are not a mix" },
        ],
      },
      // Edited via the bespoke Union node panel's per-input mapping table (a nested record
      // keyed by input index — doesn't map onto any existing generic field type).
      columnMappings: { type: "string", label: "Column mappings (JSON)", default: "{}" },
      sourceColumnName: { type: "string", label: "Add a column that says which table a row came from (its name; empty for none)", default: "", allowNewColumn: true },
      sourceLabels: { type: "string", label: "The names to write in it, one for each table, separated by commas", default: "" },
    },
    required: ["columnAlignment"],
  },

  validateParams(params: Params): string | null {
    try { unionColumnMappings(params.columnMappings); } catch (error) { return (error as Error).message; }
    return null;
  },

  // Not invoked at runtime — multiInput: true routes execution through fitMulti/transformMulti.
  fit(): State {
    return { columnAlignment: "by_name", schemaMismatchStrategy: "fill_null", columnMappings: {} };
  },
  transform(df: DataFrame): TransformResult {
    return { df, diagnostics: ["skipped, multiInput transform, use fitMulti/transformMulti"] };
  },
  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },

  fitMulti(_inputs: DataFrame[], params: Params): State {
    return {
      columnAlignment: params.columnAlignment ?? "by_name",
      schemaMismatchStrategy: params.schemaMismatchStrategy ?? "fill_null",
      mixedTypes: params.mixedTypes === "stop" ? "stop" : "text",
      columnMappings: unionColumnMappings(params.columnMappings),
      sourceColumnName: params.sourceColumnName ?? "",
      sourceLabels: params.sourceLabels ?? "",
    };
  },

  transformMulti(inputs: DataFrame[], _params: Params, state: State): TransformResult {
    const result = unionCore(inputs, state);
    const name = (state.sourceColumnName ?? "").trim();
    if (!name) return result;
    // A column that says which input each row came from (a table name, or the label given for it).
    const labels = (state.sourceLabels ?? "").split(",").map((l) => l.trim());
    const origin: string[] = [];
    inputs.forEach((frame, i) => {
      for (let r = 0; r < frame.rowCount; r++) origin.push(labels[i] || `Table ${i + 1}`);
    });
    if (origin.length !== result.df.rowCount) return { ...result, diagnostics: [...result.diagnostics, `The source column was not added: an input was skipped.`] };
    return { ...result, df: { ...result.df, columns: [{ name, type: "string", values: origin }, ...result.df.columns] } };
  },

  fitTransformMulti(inputs: DataFrame[], params: Params) {
    const state = this.fitMulti!(inputs, params);
    return { result: this.transformMulti!(inputs, params, state), state };
  },

  describeFit(state: State) {
    return `${state.columnAlignment} alignment`;
  },
};

registerTransform(union);
export { union };
