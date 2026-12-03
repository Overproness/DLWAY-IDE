import type { Transform, DataFrame, TransformResult, ColumnType } from "../../types";
import { registerTransform } from "../../registry";
import { evaluateFormulaColumn } from "../../expressionEngine";

interface Params {
  outputName: string;
  formulaExpression: string;
}
type State = object;

function inferResultColumnType(values: (number | string | boolean | null)[]): ColumnType {
  const nonNull = values.filter((v) => v != null);
  if (nonNull.length === 0) return "unknown";
  if (nonNull.every((v) => typeof v === "number")) return "float64";
  if (nonNull.every((v) => typeof v === "boolean")) return "boolean";
  return "string";
}

const deriveColumn: Transform<Params, State> = {
  id: "derive-column",
  name: "Derive Column (Formula)",
  category: "derive",
  priority: 7,
  description: "Add a computed column from a formula referencing other columns.",
  workerRequired: false,
  trainingOnly: false,
  paramsSchema: {
    properties: {
      outputName: { type: "string", label: "Output column name", required: true, allowNewColumn: true },
      formulaExpression: { type: "formula", label: "Formula", required: true },
    },
    required: ["outputName", "formulaExpression"],
  },

  validateParams(params: Params): string | null {
    if (!params.outputName) return "Name the output column.";
    if (!params.formulaExpression) return "Enter a formula.";
    return null;
  },

  fit(): State {
    return {};
  },

  transform(df: DataFrame, params: Params): TransformResult {
    // A step just added has no name and no formula yet: the table stays as it is, and the form says what is missing.
    if (!params.outputName || !String(params.formulaExpression ?? "").trim()) return { df, diagnostics: [!params.outputName ? "Name the output column." : "Enter a formula."] };
    const { values, error, empty } = evaluateFormulaColumn(df, params.formulaExpression);
    if (error) {
      return { df, diagnostics: [`Formula error: ${error}`], assertionPassed: false };
    }
    const type = inferResultColumnType(values);
    const newCol = { name: params.outputName, type, values };
    return {
      df: { ...df, columns: [...df.columns.filter((c) => c.name !== params.outputName), newCol] },
      diagnostics: [
        `Derived "${params.outputName}" (${type})`,
        ...(empty > 0 ? [`${empty} of ${df.rowCount} rows could not be calculated and are empty: a value was empty, text stood where a number was needed, or a divisor was 0.`] : []),
      ],
    };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },
};

registerTransform(deriveColumn);
export { deriveColumn };
