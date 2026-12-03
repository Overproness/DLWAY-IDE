// Several calculated columns in one step: one formula on each line, `name = expression`, written top to bottom, so a line can use the column made above it. The way KNIME's
// Column Expressions node and a Power Query "add several custom columns" session work; steps in a row do the same, one column each, and this keeps them together.

import type { CellValue, ColumnType, DataFrame, TransformResult } from "../../types";
import { evaluateFormulaColumn } from "../../expressionEngine";
import { statelessTool } from "../wrangle/wrangleTools";

export interface FormulaLine {
  name: string;
  expression: string;
  /** 1-based line number in the box, for messages. */
  line: number;
}

/** The lines `name = expression` of a box of text. A name may be written in brackets, `[unit price] = ...`. Blank lines and lines starting with // are left out. */
export function parseFormulaLines(text: unknown): FormulaLine[] {
  const out: FormulaLine[] = [];
  String(text ?? "")
    .split(/\r?\n/)
    .forEach((raw, index) => {
      const line = raw.trim();
      if (line === "" || line.startsWith("//")) return;
      const m = /^(\[[^\]]+\]|[^=]+?)\s*=\s*([\s\S]+)$/.exec(line);
      if (!m) {
        out.push({ name: "", expression: line, line: index + 1 });
        return;
      }
      const name = m[1].trim().replace(/^\[(.*)\]$/, "$1").trim();
      out.push({ name, expression: m[2].trim(), line: index + 1 });
    });
  return out;
}

function typeOfValues(values: CellValue[]): ColumnType {
  const present = values.filter((v) => v !== null && v !== undefined);
  if (present.length === 0) return "unknown";
  if (present.every((v) => typeof v === "number")) return "float64";
  if (present.every((v) => typeof v === "boolean")) return "boolean";
  return "string";
}

export const deriveColumns = statelessTool({
  id: "derive-columns",
  name: "Custom columns (several formulas)",
  category: "derive",
  description: "Add several calculated columns in one step: one formula on each line, name = expression, top to bottom, so a line can use the column made above it.",
  paramsSchema: {
    properties: {
      formulas: { type: "string", label: "Formulas (one per line: name = expression)", default: "", required: true },
    },
    required: ["formulas"],
  },
  validateParams: (p: { formulas?: unknown }) => {
    const lines = parseFormulaLines(p.formulas);
    if (lines.length === 0) return "Write at least one formula, such as total = [qty] * [unit_price].";
    const bad = lines.find((l) => l.name === "");
    if (bad) return `Line ${bad.line} has no name: write it as name = expression.`;
    const twice = lines.find((l, i) => lines.findIndex((o) => o.name === l.name) !== i);
    if (twice) return `Line ${twice.line} names "${twice.name}" again.`;
    return null;
  },
  transform: (df: DataFrame, p): TransformResult => {
    const lines = parseFormulaLines(p.formulas);
    if (lines.length === 0) return { df, diagnostics: ["Write at least one formula."] };
    let current = df;
    const diagnostics: string[] = [];
    for (const line of lines) {
      if (line.name === "") return { df: current, diagnostics: [`Line ${line.line} has no name: write it as name = expression.`], assertionPassed: false };
      const { values, error, empty } = evaluateFormulaColumn(current, line.expression);
      if (error) return { df: current, diagnostics: [`Formula error on line ${line.line} (${line.name}): ${error}`], assertionPassed: false };
      const column = { name: line.name, type: typeOfValues(values), values };
      current = { ...current, columns: [...current.columns.filter((c) => c.name !== line.name), column] };
      if (empty > 0) diagnostics.push(`${line.name}: ${empty} of ${df.rowCount} rows could not be calculated and are empty`);
    }
    return { df: current, diagnostics: [`Derived ${lines.length} column${lines.length === 1 ? "" : "s"}: ${lines.map((l) => l.name).join(", ")}`, ...diagnostics] };
  },
});
