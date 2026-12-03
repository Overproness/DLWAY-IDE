// "Add to pipeline" from the other modules: a dataset in Data Hub, a saved PrepFlow workflow, a model graph, a trained model,
// a dashboard's data — each hands ONE step to the Pipelines view, which adds it to the pipeline chosen (or a new one) in
// its editor. The editor adds it itself rather than this writing the pipeline from outside, so a pipeline that is open with
// unsaved changes keeps them. The step is only added to the draft on the canvas; saving and running stay the person's.

import { requestOpenView, type OpenViewRequest } from "@/lib/studioNavigation";
import type { RefreshDashboardAdapterConfig } from "../adapters/refreshDashboardAdapter";
import { nodeFromAsset, type NodeFromAsset } from "./nodeFromAsset";

/** The step to add, as the editor receives it. */
export interface AddStepRequest {
  operationId: string;
  config: unknown;
  /** What to call a pipeline made for this step, when it is a new one. */
  suggestedName?: string;
  /** Distinguishes one request from the next, so the editor adds each exactly once. */
  token: string;
}

type StepInput = Pick<AddStepRequest, "operationId" | "config" | "suggestedName">;

let counter = 0;

/** Asks the Pipelines view to add `step` to the pipeline `definitionId`, or to a new pipeline when it is omitted. */
export function requestAddStep(step: StepInput, definitionId?: string): void {
  const request: AddStepRequest = { ...step, token: `${Date.now()}-${++counter}` };
  requestOpenView({ view: "pipelines", target: definitionId ? { definitionId } : undefined, payload: { kind: "addStep", step: request } });
}

/** The step a request to open Pipelines asks to be added, if it carries one. */
export function addStepFrom(request: OpenViewRequest | null): AddStepRequest | null {
  const payload = request?.payload as { kind?: unknown; step?: Partial<AddStepRequest> } | undefined;
  const step = payload?.kind === "addStep" ? payload.step : undefined;
  return step && typeof step.operationId === "string" && typeof step.token === "string" ? (step as AddStepRequest) : null;
}

/** The step for a project asset (a dataset, workflow, model graph…), or null when it can't be used as one. */
export function stepForAsset(projectId: string, type: string, assetId: string): Promise<NodeFromAsset | null> {
  return nodeFromAsset(projectId, type, assetId);
}

/** The step that refreshes the project's dashboard from a pipeline's data: it checks the data fits the charts, then publishes it. */
export function refreshDashboardStep(projectId: string, datasetId: string): StepInput {
  const config: RefreshDashboardAdapterConfig = { projectId, datasetId };
  return { operationId: "report.refreshDashboard", config };
}

/** A pipeline name for the step: "<asset> pipeline". */
export function suggestedPipelineName(assetName: string): string {
  const trimmed = assetName.trim().replace(/\.[A-Za-z0-9]{1,5}$/, "");
  return trimmed ? `${trimmed} pipeline` : "Untitled pipeline";
}
