import { featureDependencies, policyOffReason, type AiFeature, type AiRestrictions } from "./policy";
import { abortAiFeature, getAiPolicySnapshot, notifyAiPolicy } from "./policy-state";
export type { AiFeature } from "./policy";
export interface SwitchStorage { getItem(key: string): string | null; setItem(key: string, value: string): void; }
export const AI_SWITCH_KEY = "dlway:ai-switches";
function browserStorage(): SwitchStorage | null { try { return typeof localStorage === "undefined" ? null : localStorage; } catch { return null; } }
export function readAiRestrictions(storage: SwitchStorage | null = browserStorage()): AiRestrictions {
  try { const value = JSON.parse(storage?.getItem(AI_SWITCH_KEY) ?? "{}"); return { off: Array.isArray(value.off) ? value.off : [], projects: value.projects && typeof value.projects === "object" ? value.projects : {} }; } catch { return { off: [], projects: {} }; }
}
const names: Record<AiFeature, string> = { all: "All AI", model: "The language model (Copilot)", globalAgent: "Studio Agent", copilot: "Copilot", research: "Research", inline: "Inline completions", assist: "The question box and the other assistants that work from rules" };
export function aiOffReason(feature: AiFeature, projectId?: string | null, storage: SwitchStorage | null = browserStorage()): string | null {
  const policy = getAiPolicySnapshot();
  if (policy && storage === browserStorage()) { const reason = policyOffReason(policy, feature, projectId); if (reason) return reason; }
  const s = readAiRestrictions(storage), dependencies = featureDependencies(feature);
  const global = dependencies.find(key => s.off.includes(key));
  const project = projectId ? dependencies.find(key => (s.projects[projectId] ?? []).includes(key)) : null;
  const blocked = global ?? project;
  if (!blocked) return null;
  const plural = blocked === "assist";
  return `${names[blocked]} ${plural ? "are" : "is"} turned off for ${global ? "this workspace" : "this project"}. ${plural ? "They" : "It"} can be turned on in Settings.`;
}
export const isAiEnabled = (feature: AiFeature, projectId?: string | null, storage?: SwitchStorage | null) => aiOffReason(feature, projectId, storage) === null;
export function setAiSwitch(feature: AiFeature, on: boolean, scope: { projectId?: string | null } = {}, storage: SwitchStorage | null = browserStorage()): boolean {
  if (!storage) return false;
  const s = readAiRestrictions(storage);
  const update = (list: AiFeature[]) => on ? list.filter(key => key !== feature) : [...new Set([...list, feature])];
  if (scope.projectId) s.projects[scope.projectId] = update(s.projects[scope.projectId] ?? []); else s.off = update(s.off);
  try { storage.setItem(AI_SWITCH_KEY, JSON.stringify(s)); if (!on) abortAiFeature(feature, scope.projectId); notifyAiPolicy(); return true; } catch { return false; }
}
