import type { EffectiveAiPolicy, AiFeature } from "./policy";
import { featureDependencies } from "./policy";
let snapshot: EffectiveAiPolicy | null = null;
const listeners = new Set<() => void>();
let revision = 0;
export function getAiPolicyRevision() { return revision; }
const active = new Set<{ feature: AiFeature; projectId?: string | null; controller: AbortController }>();
export function getAiPolicySnapshot() { return snapshot; }
export function subscribeAiPolicy(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; }
export function publishAiPolicy(policy: EffectiveAiPolicy | null) { snapshot = policy; notifyAiPolicy(); }
export function notifyAiPolicy() { revision++; for (const listener of listeners) listener(); if (typeof window !== "undefined") window.dispatchEvent(new Event("studio:aiPolicyChanged")); }
export function trackAiRequest(feature: AiFeature, controller: AbortController, projectId?: string | null) { const request = { feature, controller, projectId }; active.add(request); return () => { active.delete(request); }; }
export function abortAiFeature(feature: AiFeature, projectId?: string | null) { for (const request of active) if ((!projectId || request.projectId === projectId) && featureDependencies(request.feature).includes(feature)) request.controller.abort(new DOMException("AI was disabled.", "AbortError")); }
