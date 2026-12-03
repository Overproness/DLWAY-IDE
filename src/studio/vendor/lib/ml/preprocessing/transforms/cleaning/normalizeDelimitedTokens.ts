import type { Transform, DataFrame, TransformResult, ValueMapping } from "../../types";
import { registerTransform } from "../../registry";

interface Params {
  column: string;
  delimiter: string;
  outputDelimiter: string;
  mappings: ValueMapping[];
  unmappedBehavior: "leave_as_is" | "drop_token";
  dedupe: boolean;
}
interface State {
  column: string;
  delimiter: string;
  outputDelimiter: string;
  map: Record<string, string>;
  unmappedBehavior: "leave_as_is" | "drop_token";
  dedupe: boolean;
}

// Distinct from standardize-values (which remaps a whole cell's value in one go) and from
// explode-to-rows (which permanently splits a cell into separate rows): this normalizes each
// token INSIDE a multi-value cell independently and rejoins them, so "gas, gasoline" and
// "gasoline" both become "Gasoline" while staying one row, one cell (Lab 2/3's fuel_grade case).
const normalizeDelimitedTokens: Transform<Params, State> = {
  id: "normalize-delimited-tokens",
  name: "Normalize Values Within a Delimited Cell",
  category: "cleaning",
  priority: 9,
  description: "Split a multi-value cell by delimiter, standardize each token via a from->to mapping, dedupe, and rejoin, without changing row count.",
  workerRequired: false,
  trainingOnly: false,
  paramsSchema: {
    properties: {
      column: { type: "columns", label: "Column", required: true, columnRole: "input", minColumns: 1, maxColumns: 1 },
      delimiter: { type: "string", label: "Input delimiter", default: "," },
      outputDelimiter: { type: "string", label: "Output delimiter", default: ", " },
      mappings: { type: "mappings", label: "Value mappings", default: [], required: true },
      unmappedBehavior: {
        type: "select", label: "Tokens not covered by any mapping", default: "leave_as_is",
        enum: ["leave_as_is", "drop_token"],
        options: [
          { value: "leave_as_is", label: "Leave them as they are" },
          { value: "drop_token", label: "Remove them" },
        ],
      },
      dedupe: { type: "boolean", label: "Drop duplicate tokens after normalizing", default: true },
    },
    required: ["column", "mappings"],
  },

  validateParams(params: Params): string | null {
    if (!params.column) return "Pick a column.";
    if (!params.mappings?.length) return "Add at least one mapping group.";
    return null;
  },

  fit(_df: DataFrame, params: Params): State {
    const map: Record<string, string> = {};
    for (const mapping of params.mappings ?? []) {
      for (const from of mapping.fromValues) map[from.trim().toLowerCase()] = mapping.toValue;
    }
    return {
      column: params.column,
      delimiter: params.delimiter || ",",
      outputDelimiter: params.outputDelimiter ?? ", ",
      map,
      unmappedBehavior: params.unmappedBehavior ?? "leave_as_is",
      dedupe: params.dedupe ?? true,
    };
  },

  transform(df: DataFrame, _params: Params, state: State): TransformResult {
    let cellsTouched = 0;
    let tokensRemapped = 0;
    const columns = df.columns.map((col) => {
      if (col.name !== state.column) return col;
      const values = col.values.map((v) => {
        if (v == null) return v;
        const tokens = String(v).split(state.delimiter).map((t) => t.trim()).filter((t) => t !== "");
        const mapped: string[] = [];
        for (const token of tokens) {
          const key = token.toLowerCase();
          if (key in state.map) { mapped.push(state.map[key]); tokensRemapped++; }
          else if (state.unmappedBehavior === "leave_as_is") mapped.push(token);
          // "drop_token" — omit unmapped tokens entirely
        }
        const deduped = state.dedupe ? Array.from(new Set(mapped)) : mapped;
        cellsTouched++;
        return deduped.join(state.outputDelimiter);
      });
      return { ...col, values };
    });
    return {
      df: { ...df, columns },
      diagnostics: [`Normalized ${tokensRemapped} token(s) across ${cellsTouched} cell(s) in "${state.column}"`],
    };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },

  describeFit(state: State) {
    return `${Object.keys(state.map).length} token mapping(s) in "${state.column}"`;
  },
};

registerTransform(normalizeDelimitedTokens);
export { normalizeDelimitedTokens };
