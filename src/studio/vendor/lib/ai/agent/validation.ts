import { stableStringify } from "@/lib/stableStringify";
import { getProjectAssets } from "@/lib/project-store";
import { getStudioCapability, capabilityOffReason, assertCapabilityDestination } from "./catalog";
import type { AgentPlan, AgentRun, AgentStep } from "./types";
import type { EffectiveAiPolicy } from "../policy";

export async function agentHash(value: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(stableStringify(value));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, "0")).join("");
}
export async function projectInputRevisions(projectId: string, ids?: string[]) {
  const entries = await Promise.all(getProjectAssets(projectId).filter(asset => !ids || ids.includes(asset.id)).map(async asset => [asset.id, await agentHash({ type: asset.type, name: asset.name, metadata: asset.metadata })] as const));
  return Object.fromEntries(entries);
}
export function parseStepInput(step: AgentStep): Record<string, unknown> {
  const input = JSON.parse(step.inputJson);
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error(`Step ${step.id} requires an input object.`);
  return input;
}
export function referencedSteps(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(referencedSteps);
  if (!value || typeof value !== "object") return [];
  const object = value as Record<string, unknown>;
  if (typeof object.$step === "string") return [object.$step];
  return Object.values(object).flatMap(referencedSteps);
}
export function resolveStepInput(value: unknown, run: AgentRun): unknown {
  if (Array.isArray(value)) return value.map(item => resolveStepInput(item, run));
  if (!value || typeof value !== "object") return value;
  const object = value as Record<string, unknown>;
  if (typeof object.$step === "string") {
    const step = run.steps[object.$step];
    if (step?.status !== "completed" || !step.result) throw new Error(`Step ${object.$step} has no completed result.`);
    let result: unknown = step.result.outputs;
    if (object.path !== undefined && typeof object.path !== "string") throw new Error("A step reference path must be a string.");
    for (const key of String(object.path ?? "").split(".").filter(Boolean)) {
      if (["__proto__", "constructor", "prototype"].includes(key) || !result || typeof result !== "object" || !Object.hasOwn(result, key)) throw new Error(`Missing result field ${object.path}.`);
      result = (result as Record<string, unknown>)[key];
    }
    return structuredClone(result);
  }
  return Object.fromEntries(Object.entries(object).map(([key, item]) => [key, resolveStepInput(item, run)]));
}
export function validateAgentPlan(plan: AgentPlan, policy: EffectiveAiPolicy, projectId: string): string[] {
  const ids = new Set(plan.steps.map(step => step.id));
  if (ids.size !== plan.steps.length) throw new Error("Plan step IDs must be unique.");
  const visiting = new Set<string>(), visited = new Set<string>();
  const byId = new Map(plan.steps.map(step => [step.id, step]));
  const visit = (id: string) => {
    if (visiting.has(id)) throw new Error("The proposed workflow contains a dependency cycle.");
    if (visited.has(id)) return;
    const step = byId.get(id); if (!step) throw new Error(`Unknown dependency ${id}.`);
    visiting.add(id); for (const dependency of step.dependsOn) visit(dependency); visiting.delete(id); visited.add(id);
  };
  const destinations = new Set<string>();
  for (const step of plan.steps) {
    visit(step.id);
    const capability = getStudioCapability(step.capability); if (!capability) throw new Error(`Unsupported capability ${step.capability}.`);
    const reason = capabilityOffReason(capability, policy, projectId); if (reason) throw new Error(`${capability.title}: ${reason}`);
    const input = parseStepInput(step);
    const references = referencedSteps(input);
    for (const dependency of references) if (!step.dependsOn.includes(dependency)) throw new Error(`Step ${step.id} must depend on referenced step ${dependency}.`);
    if (!references.length) {
      const normalized = step.capability.startsWith("operation.") ? { ...input, config: { ...(input.config as object), projectId } } : input;
      capability.inputSchema.parse(normalized);
      for (const destination of assertCapabilityDestination(capability, normalized, policy)) destinations.add(destination);
    }
  }
  return [...destinations];
}
export async function assertInputsUnchanged(run: AgentRun) {
  const expected = { ...run.inputRevisions, ...run.writtenRevisions };
  const latest = await projectInputRevisions(run.projectId, Object.keys(expected));
  for (const [id, revision] of Object.entries(expected)) if (latest[id] !== revision) throw new Error("INPUT_CONFLICT: an approved input changed or was removed. Review a new plan before continuing.");
}
