import type { Transform, DataFrame, TransformResult } from "../../types";
import { dfSelectColumns, dfDropColumns } from "../../types";
import { registerTransform } from "../../registry";
import { choiceProblem, COLUMN_KINDS, COLUMN_KIND_LABELS, resolveColumnChoice } from "../../columnChoice";

interface Params { action: "keep" | "remove"; columns: string[]; by?: "names" | "type" | "pattern"; types?: string[]; pattern?: string; patternMode?: "wildcard" | "regex"; }
type State = object;

const columnSelect: Transform<Params, State> = {
  id: "column-select",
  name: "Keep / Remove Columns",
  category: "structural",
  priority: 8,
  description: "Keep only the selected columns, or remove them. The columns can be named, or chosen by their kind (every number column) or by a pattern in their name (amt_*).",
  workerRequired: false,
  trainingOnly: false,
  paramsSchema: {
    properties: {
      action: { type: "select", label: "Action", enum: ["keep", "remove"], default: "keep" },
      by: {
        type: "select",
        label: "Choose columns by",
        enum: ["names", "type", "pattern"],
        options: [
          { value: "names", label: "Their names", hint: "Pick them from the list" },
          { value: "type", label: "Their kind", hint: "Every number column, every text column, …" },
          { value: "pattern", label: "A pattern in the name", hint: "amt_* picks amt_net and amt_gross" },
        ],
        default: "names",
      },
      columns: { type: "multiselect", label: "Columns", default: [], columnRole: "input", visibleWhen: { field: "by", in: ["names"] } },
      types: {
        type: "multiselect",
        label: "Kinds of column",
        enum: [...COLUMN_KINDS],
        options: COLUMN_KINDS.map((kind) => ({ value: kind, label: COLUMN_KIND_LABELS[kind] })),
        default: [],
        visibleWhen: { field: "by", in: ["type"] },
      },
      pattern: { type: "string", label: "Name pattern", default: "", description: "* is any run of characters, ? is one character. The whole name has to match; capitals do not matter.", visibleWhen: { field: "by", in: ["pattern"] } },
      patternMode: {
        type: "select",
        label: "The pattern is",
        enum: ["wildcard", "regex"],
        options: [{ value: "wildcard", label: "A wildcard (* and ?)" }, { value: "regex", label: "A regular expression" }],
        default: "wildcard",
        advanced: true,
        visibleWhen: { field: "by", in: ["pattern"] },
      },
    },
    required: ["action"],
  },

  validateParams(params: Params): string | null {
    return choiceProblem(params);
  },

  fit(): State {
    return {};
  },

  transform(df: DataFrame, params: Params): TransformResult {
    const columns = resolveColumnChoice(df, params);
    const out = params.action === "keep" ? dfSelectColumns(df, columns) : dfDropColumns(df, columns);
    const how = (params.by ?? "names") === "names" ? "" : (params.by === "type" ? " of the kinds chosen" : ` matching ${params.pattern}`);
    return {
      df: out,
      diagnostics: [`${params.action === "keep" ? "Kept" : "Removed"} ${columns.length} column(s)${how}: ${out.columns.length} remain`],
    };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },
};

registerTransform(columnSelect);
export { columnSelect };
