// A dashboard as the face of a workflow: a button on the dashboard runs a published pipeline with the values its parameter controls hold (the dropdown, the slider, the date, the true/false switch of the dashboard are the
// workflow's widgets), takes a file the viewer picks as a dataset the run reads, can run again when a control changes, and brings the dashboard's data in again when the run has finished. "Run from a step" re-runs a step
// and everything after it with the new values, the steps before it reusing what they last gave. The values are checked against the pipeline's own parameters before anything is started, with a sentence for each fault.
import { dfFromRecords } from "@/lib/ml/preprocessing/types";
import { parseDelimited } from "@/lib/dataHub/parse/csv";
import { getDefinition, getRevision } from "./definitions/revisionStore";
import { awaitRunTerminal, startRun } from "./runtime/coordinator";
import { coerceParameterValue } from "./parameters";
import type { ParameterValue, PipelineParameter, PipelineRun } from "./types";
import type { DashboardParameter } from "@/components/studio/dashboard/types";

/** Where the dashboard's controls go in the workflow, kept on the button. */
export interface WorkflowBinding {
  /** The published pipeline the button runs. */
  definitionId: string;
  /** The pipeline's parameter, by name, and the dashboard parameter (by id) whose value it takes. */
  mapping: Record<string, string>;
  /** Files the viewer picks: the pipeline parameter that gets the dataset made from the file, and (if the pipeline pins versions) the one that gets its version. */
  uploads?: { parameter: string; versionParameter?: string; label?: string }[];
  /** Run this step and every step after it again; the steps before it reuse their last results. */
  fromNodeId?: string;
  /** Run again when a control the pipeline reads changes. */
  runWhenChanged?: boolean;
  /** Bring the dashboard's data in again when the run has finished (default true). */
  refreshAfter?: boolean;
}

/** The widget a pipeline parameter is on a dashboard: what the controls of a data app are called. */
export type AppWidgetKind = "dropdown" | "slider" | "number" | "switch" | "text" | "date" | "file";

export interface AppWidget {
  parameter: string;
  kind: AppWidgetKind;
  label: string;
  help?: string;
  options?: string[];
  min?: number;
  max?: number;
}

/** The dashboard parameter kind that makes the control for a pipeline parameter, for a person adding one. */
export function widgetKindOf(parameter: PipelineParameter): AppWidgetKind {
  if (parameter.type === "enum") return "dropdown";
  if (parameter.type === "boolean") return "switch";
  if (parameter.type === "number") return Number.isFinite(parameter.min) && Number.isFinite(parameter.max) ? "slider" : "number";
  return /(^|_)(date|day)$/i.test(parameter.name) ? "date" : "text";
}

/** The controls a workflow asks for, from its parameters and the uploads of the button, in the order the pipeline gives them. */
export function appWidgets(parameters: readonly PipelineParameter[], binding: Pick<WorkflowBinding, "uploads"> = {}): AppWidget[] {
  const uploaded = new Set((binding.uploads ?? []).flatMap((u) => [u.parameter, u.versionParameter].filter((x): x is string => !!x)));
  const widgets: AppWidget[] = parameters
    .filter((p) => !uploaded.has(p.name))
    .map((p) => ({ parameter: p.name, kind: widgetKindOf(p), label: p.label ?? p.name, ...(p.description ? { help: p.description } : {}), ...(p.options ? { options: p.options } : {}), ...(Number.isFinite(p.min) ? { min: p.min } : {}), ...(Number.isFinite(p.max) ? { max: p.max } : {}) }));
  return [...widgets, ...(binding.uploads ?? []).map((u): AppWidget => ({ parameter: u.parameter, kind: "file", label: u.label ?? u.parameter }))];
}

/** A dashboard parameter's value as the value of a pipeline parameter: a date as 2024-03-05, a switch as true or false, a number as the number. */
export function valueFor(parameter: PipelineParameter, control: DashboardParameter): ParameterValue {
  const raw = control.currentValue;
  switch (control.kind) {
    case "boolean":
      return parameter.type === "string" ? (Number(raw) ? "true" : "false") : Boolean(Number(raw));
    case "number":
      return parameter.type === "string" || parameter.type === "enum" ? String(raw) : Number(raw);
    case "date":
      return new Date(Number(raw)).toISOString().slice(0, 10);
    case "datetime":
      return new Date(Number(raw)).toISOString();
    case "set":
      return (control.members ?? []).join(", ");
    default:
      return parameter.type === "number" ? Number(raw) : String(raw);
  }
}

/** What is wrong with a button's binding, as sentences: a parameter the pipeline does not have, a control the dashboard does not have, two parameters on one control, an upload that is not a parameter. */
export function bindingProblems(binding: WorkflowBinding, pipeline: readonly PipelineParameter[], controls: readonly Pick<DashboardParameter, "id" | "name">[]): string[] {
  const out: string[] = [];
  const names = new Set(pipeline.map((p) => p.name));
  const taken = new Set<string>();
  for (const [name, id] of Object.entries(binding.mapping)) {
    if (!names.has(name)) out.push(`The pipeline has no parameter “${name}”.`);
    if (!controls.some((c) => c.id === id)) out.push(`The control for “${name}” is not on the dashboard any more.`);
    if (taken.has(name)) out.push(`“${name}” is given twice.`);
    taken.add(name);
  }
  for (const u of binding.uploads ?? []) {
    if (!names.has(u.parameter)) out.push(`The pipeline has no parameter “${u.parameter}” to give the file to.`);
    if (u.versionParameter && !names.has(u.versionParameter)) out.push(`The pipeline has no parameter “${u.versionParameter}” for the version of the file.`);
    if (u.parameter in binding.mapping) out.push(`“${u.parameter}” takes both a control and a file.`);
  }
  return out;
}

export type WorkflowValues = { ok: true; values: Record<string, ParameterValue> } | { ok: false; problems: string[] };

/** The values the controls hold, for the pipeline's parameters: each coerced the way the pipeline would (a number out of range, a choice that is not one of the options, is a sentence). The uploads are added by the run. */
export function workflowValues(binding: WorkflowBinding, pipeline: readonly PipelineParameter[], controls: readonly DashboardParameter[]): WorkflowValues {
  const problems = bindingProblems(binding, pipeline, controls);
  if (problems.length > 0) return { ok: false, problems };
  const values: Record<string, ParameterValue> = {};
  for (const [name, id] of Object.entries(binding.mapping)) {
    const parameter = pipeline.find((p) => p.name === name)!;
    const control = controls.find((c) => c.id === id)!;
    const coerced = coerceParameterValue(parameter, valueFor(parameter, control));
    if (coerced.ok) values[name] = coerced.value;
    else problems.push(coerced.message);
  }
  return problems.length > 0 ? { ok: false, problems } : { ok: true, values };
}

/** A dataset made from a file the viewer picked: CSV, TSV or JSON (a list of rows). Its id and version go to the run. */
export async function datasetFromFile(projectId: string, file: File): Promise<{ datasetId: string; versionId: string; rows: number }> {
  const text = await file.text();
  const lower = file.name.toLowerCase();
  let records: Record<string, unknown>[];
  if (lower.endsWith(".json")) {
    const parsed = JSON.parse(text) as unknown;
    if (!Array.isArray(parsed) || parsed.some((r) => r === null || typeof r !== "object" || Array.isArray(r))) throw new Error("A JSON file has to be a list of rows, each with its columns.");
    records = parsed as Record<string, unknown>[];
  } else if (/\.(csv|tsv|txt)$/.test(lower)) {
    const table = parseDelimited(text, lower.endsWith(".tsv") ? "\t" : ",");
    if (table.headers.length === 0) throw new Error("The file has no rows.");
    records = table.rows.map((row) => Object.fromEntries(table.headers.map((h, i) => [h, row[i] ?? null])));
  } else {
    throw new Error("A file here has to be a CSV, a TSV or a JSON file.");
  }
  if (records.length === 0) throw new Error("The file has no rows.");
  const { useDatasetStore } = await import("@/lib/dataHub/store/datasetStore");
  const { publishDataFrameAsVersion } = await import("./assets/publishDataFrameAsVersion");
  const { ensureDatasetStoreLoaded } = await import("./assets/ensureDatasetStoreLoaded");
  await ensureDatasetStoreLoaded(projectId);
  const dataset = await useDatasetStore.getState().addDataset({ name: file.name.replace(/\.[^.]+$/, ""), kind: "tabular", origin: "data_hub" });
  const version = await publishDataFrameAsVersion({ projectId, datasetId: dataset.id, df: dfFromRecords(records), createdBy: "import", label: `From ${file.name}` });
  return { datasetId: dataset.id, versionId: version.id, rows: records.length };
}

export type WorkflowOutcome = { ok: true; run: PipelineRun; message: string } | { ok: false; problems: string[]; run?: PipelineRun };

export interface RunWorkflowInput {
  projectId: string;
  binding: WorkflowBinding;
  controls: readonly DashboardParameter[];
  /** The files the viewer picked, by the pipeline parameter that takes them. */
  files?: Record<string, File | undefined>;
  /** Why the run started, recorded on it ("the Refresh button", "the date control changed"). */
  because?: string;
  onStatus?: (text: string) => void;
}

/** Runs the button's workflow: checks the controls, makes the uploaded files into datasets, starts the run on the published revision and waits for it to finish. */
export async function runWorkflow(input: RunWorkflowInput): Promise<WorkflowOutcome> {
  const { binding, projectId } = input;
  const definition = await getDefinition(binding.definitionId);
  if (!definition || definition.projectId !== projectId) return { ok: false, problems: ["That pipeline is not in this project any more."] };
  if (!definition.publishedRevisionId) return { ok: false, problems: [`Publish “${definition.name}” first: a button runs the published version.`] };
  const revision = await getRevision(definition.publishedRevisionId);
  if (!revision) return { ok: false, problems: [`The published version of “${definition.name}” was not found.`] };
  const parameters = revision.parameterSchema ?? [];
  const values = workflowValues(binding, parameters, input.controls);
  if (!values.ok) return values;
  const given: Record<string, ParameterValue> = { ...values.values };
  for (const upload of binding.uploads ?? []) {
    const file = input.files?.[upload.parameter];
    if (!file) return { ok: false, problems: [`Pick a file for “${upload.label ?? upload.parameter}”.`] };
    input.onStatus?.(`Reading ${file.name}…`);
    try {
      const made = await datasetFromFile(projectId, file);
      given[upload.parameter] = made.datasetId;
      if (upload.versionParameter) given[upload.versionParameter] = made.versionId;
    } catch (err) {
      return { ok: false, problems: [`${file.name}: ${err instanceof Error ? err.message : String(err)}`] };
    }
  }
  input.onStatus?.(`Running “${definition.name}”…`);
  const started = await startRun({
    projectId,
    revisionId: revision.id,
    parameterValues: given,
    ...(binding.fromNodeId ? { fromNodeId: binding.fromNodeId } : {}),
    triggerContext: { kind: "dashboard", because: input.because ?? "a button on the dashboard", ...(binding.fromNodeId ? { fromNodeId: binding.fromNodeId } : {}) },
  });
  if (!started.ok) return { ok: false, problems: started.issues.map((i) => i.message) };
  const run = await awaitRunTerminal(started.runId);
  if (run.status === "succeeded" || run.status === "succeeded_with_warnings") {
    return { ok: true, run, message: `“${definition.name}” ${run.status === "succeeded" ? "finished" : "finished with warnings"}.` };
  }
  return { ok: false, problems: [`“${definition.name}” ${run.status === "cancelled" ? "was cancelled" : `did not finish (${run.status})`}.`], run };
}

/** The controls the button reads that changed between two states of the dashboard's parameters: a button set to run when changed runs again when this is not empty. */
export function changedControls(binding: Pick<WorkflowBinding, "mapping">, before: readonly DashboardParameter[], after: readonly DashboardParameter[]): string[] {
  const ids = new Set(Object.values(binding.mapping));
  return [...ids].filter((id) => {
    const a = before.find((p) => p.id === id);
    const b = after.find((p) => p.id === id);
    return !!a && !!b && (a.currentValue !== b.currentValue || (a.members ?? []).join("\u001f") !== (b.members ?? []).join("\u001f"));
  });
}
