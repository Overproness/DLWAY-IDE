// "Add to Dashboard": the tables of dashboardTables.ts saved as datasets in the Data Hub, and one Dashboard page with a chart for each, made through the same code the Studio
// Agent uses to add a page (the `dashboard.addPage` capability), so the page is validated against the real columns and is an ordinary one the person edits.

import type { ErrorAnalysis } from "./analyze";
import { errorTables } from "./dashboardTables";

export interface AddedToDashboard {
  pageTitle: string;
  datasets: string[];
  widgets: number;
}

export async function addErrorsToDashboard(input: { projectId: string; label: string; analysis: ErrorAnalysis }): Promise<AddedToDashboard> {
  const tables = errorTables(input.analysis);
  if (tables.length === 0) throw new Error("There is nothing to chart yet: this analysis has no mistakes, classes, slices or calibration to draw.");
  // Loaded on demand: the Data Hub and the Dashboard are not needed to look at errors, only to keep them.
  const [{ saveFlowResult }, { loadStudioCapabilities, getStudioCapability }] = await Promise.all([import("../preprocessing/saveFlowResult"), import("@/lib/ai/agent/catalog")]);
  await loadStudioCapabilities();
  const capability = getStudioCapability("dashboard.addPage");
  if (!capability) throw new Error("The Dashboard could not be reached from here.");

  const widgets: { title: string; chartType: string; datasetId: string; dimensions: string[]; measures: { column: string; aggregation: string }[] }[] = [];
  const datasets: string[] = [];
  for (const table of tables) {
    const name = `${input.label}: ${table.title}`;
    const saved = await saveFlowResult({ projectId: input.projectId, df: table.df, target: { kind: "dataset", name }, inputs: [], label: "Error analysis" });
    datasets.push(saved.datasetName);
    widgets.push({ ...table.widget, datasetId: saved.datasetId });
  }
  const pageTitle = `Errors: ${input.label}`.slice(0, 200);
  const key = `errors-${Date.now().toString(36)}`;
  await capability.execute(
    { title: pageTitle, widgets },
    { projectId: input.projectId, runId: key, stepId: key, idempotencyKey: key, signal: new AbortController().signal, progress() {}, async recordJob() {} } as unknown as Parameters<typeof capability.execute>[1],
  );
  return { pageTitle, datasets, widgets: widgets.length };
}
