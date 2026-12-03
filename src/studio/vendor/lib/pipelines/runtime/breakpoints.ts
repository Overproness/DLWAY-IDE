// Breakpoints. A step can be set to stop the run before it starts — always, when the table coming into it has fewer or more rows than a number, or when a formula over the run's parameters and variables is true — so
// the tables before it can be looked at; the person lets the run go on or cancels it. This works out whether a breakpoint holds and says why in words.
import { resolveDatasetVersion } from "../assets/resolveDatasetVersion";
import { evaluateVariable } from "../variables";
import type { ArtifactReference, ParameterValue, StepBreakpoint } from "../types";

export async function breakpointReason(
  breakpoint: StepBreakpoint,
  context: { projectId: string; inputs: Record<string, ArtifactReference>; parameters?: Record<string, unknown>; variables?: Record<string, ParameterValue> },
): Promise<string | null> {
  switch (breakpoint.when) {
    case "always":
      return "Stopped at a breakpoint.";
    case "expression": {
      const expression = (breakpoint.expression ?? "").trim();
      if (expression === "") return null;
      const result = evaluateVariable(expression, { ...context.parameters, ...context.variables });
      if (!result.ok) return `Stopped: the breakpoint's condition could not be worked out (${result.message}).`;
      return result.value === true || (typeof result.value === "number" && result.value !== 0) ? `Stopped at a breakpoint: ${expression} is true.` : null;
    }
    case "rowsBelow":
    case "rowsAbove": {
      if (typeof breakpoint.rows !== "number") return null;
      const ref = breakpoint.port ? context.inputs[breakpoint.port] : Object.values(context.inputs).find((r) => r.kind === "Dataset" || r.kind === "PredictionDataset");
      if (!ref?.assetId || !ref.versionId) return null;
      const version = await resolveDatasetVersion(context.projectId, ref.assetId, { policy: "pinned", versionId: ref.versionId });
      const rows = version.ok ? version.version.stats.rowCount : undefined;
      if (typeof rows !== "number") return null;
      if (breakpoint.when === "rowsBelow" && rows < breakpoint.rows) return `Stopped at a breakpoint: ${rows.toLocaleString()} rows is fewer than ${breakpoint.rows.toLocaleString()}.`;
      if (breakpoint.when === "rowsAbove" && rows > breakpoint.rows) return `Stopped at a breakpoint: ${rows.toLocaleString()} rows is more than ${breakpoint.rows.toLocaleString()}.`;
      return null;
    }
  }
}
