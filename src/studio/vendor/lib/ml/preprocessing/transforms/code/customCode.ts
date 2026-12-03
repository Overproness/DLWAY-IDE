import type { Transform, DataFrame, TransformResult } from "../../types";
import { dfFromRecords, dfToRecords } from "../../types";
import { registerTransform } from "../../registry";
import { runPythonOnRecords, runJsOnRecords } from "../../sandboxBridge";

interface Params {
  language: "python" | "javascript";
  code: string;
}
type State = object;

async function runCode(df: DataFrame, params: Params): Promise<TransformResult> {
  const records = dfToRecords(df);
  try {
    const out = params.language === "python"
      ? await runPythonOnRecords(params.code, records)
      : await runJsOnRecords(params.code, records);
    const outDf = dfFromRecords(out);
    return { df: outDf, diagnostics: [`Custom ${params.language} code produced ${outDf.rowCount} row(s), ${outDf.columns.length} column(s)`] };
  } catch (err) {
    return { df, diagnostics: [`Custom code error: ${err instanceof Error ? err.message : String(err)}`], assertionPassed: false };
  }
}

// PLAN 3.17 specifies language: "python" | "sql". This codebase has no SQL execution sandbox
// against in-memory data, but does have two working, reusable sandboxes: Pyodide (already
// wrapped for the Copilot's run_python tool) and a JS sandbox whose runCode() already accepts
// dataset-shaped globals. Offering python|javascript instead of python|sql reuses both as-is
// rather than building a third execution environment from scratch — see sandboxBridge.ts.
const customCode: Transform<Params, State> = {
  id: "custom-code",
  name: "Custom Code",
  category: "code",
  priority: 5,
  description: "Run manual Python or JavaScript against the current table. No AI/LLM call happens here.",
  workerRequired: false,
  mainThreadOnly: true,
  trainingOnly: false,
  paramsSchema: {
    properties: {
      language: { type: "select", label: "Language", enum: ["python", "javascript"], default: "python" },
      code: { type: "code", label: "Code", required: true },
    },
    required: ["language", "code"],
  },

  validateParams(params: Params): string | null {
    if (!params.code?.trim()) return "Enter some code.";
    return null;
  },

  // Not invoked at runtime — PipelineRunner prefers fitAsync/transformAsync below whenever a
  // transform sets mainThreadOnly, since this step must talk to a sandbox worker (Pyodide/JS)
  // that a plain synchronous fit/transform can't reach. Present only to satisfy the interface.
  fit(): State {
    return {};
  },
  transform(df: DataFrame): TransformResult {
    return { df, diagnostics: ["skipped, mainThreadOnly transform, use fitAsync/transformAsync"] };
  },
  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },

  async fitAsync(df: DataFrame, params: Params) {
    const result = await runCode(df, params);
    return { result, state: {} };
  },
  async transformAsync(df: DataFrame, params: Params) {
    return runCode(df, params);
  },

  describeFit() {
    return "Re-runs the code at every execute (not cached)";
  },
};

registerTransform(customCode);
export { customCode };
