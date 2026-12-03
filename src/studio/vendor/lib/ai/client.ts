import { getAISettings, useAccountStore } from "@/lib/account-store";
import { readProviderSettings } from "./settings";
import { recordApiRequest } from "@/lib/copilot/usage";
import { openStudioDb } from "@/lib/idb/schema";
import { get, txDone } from "@/lib/idb/db";
import { AIError } from "./errors";
import type { AIUsage } from "./types";
import { getSession } from '@/lib/research/repository';
import { BoundedSlots } from '@/lib/research/concurrency';
import { RESEARCH_LIMITS } from '@/lib/research/limits';
import { isLocalEndpoint } from '@/lib/research/extraction/local';
const slots = new BoundedSlots(RESEARCH_LIMITS.aiCalls);
import { authenticatedPost } from "./http-client";
import { IMAGE_TOKEN_RESERVE } from "./image-limits";
import { aiTimer, trackAiCall } from "@/lib/analytics/aiUsage";
export { authenticatedPost } from "./http-client";

interface Reservation { id: string; reservedTokens: number; requests: number; usage: AIUsage | null; provider: string; model: string; stage: string; at: number; }
// A settled request is charged what the provider reported; an unsettled or unreported one keeps its reservation.
const chargedTokens = (row: Reservation): number => row.usage?.inputTokens !== null && row.usage?.outputTokens !== null && row.usage ? row.usage.inputTokens! + row.usage.outputTokens! : row.reservedTokens;
/** What a session has charged against its request/token caps so far. Read-only. */
export async function researchUsage(sessionId: string): Promise<{ requests: number; tokens: number; maxRequests: number; maxTokens: number }> {
  const limits = readProviderSettings()?.research ?? { maxRequests: 60, maxTokens: 250000 };
  const rows = (await get<{ value: Reservation[] }>(await openStudioDb(), "kv", `research:usage:${sessionId}`))?.value ?? [];
  return { requests: rows.reduce((sum, row) => sum + (row.requests ?? 1), 0), tokens: rows.reduce((sum, row) => sum + chargedTokens(row), 0), maxRequests: limits.maxRequests, maxTokens: limits.maxTokens };
}
export async function usageReservation(sessionId: string, reservation: Reservation, settle?: AIUsage, actualRequests = 2, capped = true): Promise<void> {
  const limits = readProviderSettings()?.research ?? { maxRequests: 60, maxTokens: 250000 };
  const session = await getSession(sessionId);
  const db = await openStudioDb(); const tx = db.transaction("kv", "readwrite"), done = txDone(tx); const store = tx.objectStore("kv"), key = `research:usage:${sessionId}`;
  const req = store.get(key);
  let reason = "Budget transaction failed.";
  req.onsuccess = () => {
    const rows: Reservation[] = req.result?.value ?? [];
    if (settle) { store.put({ key, projectId: session.projectId, value: rows.map(row => row.id === reservation.id ? { ...row, usage: settle, requests: actualRequests } : row) }); return; }
    const tokens = rows.reduce((sum, row) => sum + chargedTokens(row), 0);
    // The caps guard what a provider charges; a model on this machine charges nothing, so its use is only counted.
    if (capped && (rows.reduce((sum, row) => sum + (row.requests ?? 1), 0) + reservation.requests > limits.maxRequests || tokens + reservation.reservedTokens > limits.maxTokens)) { reason = "Research token/request budget reached. Increase the cap in Settings to continue."; tx.abort(); return; }
    store.put({ key, projectId: session.projectId, value: [...rows, reservation] });
  };
  try { await done; } catch { throw new AIError("BUDGET_EXCEEDED", reason); }
}
/** The output limit a page transcription is asked for: a page of dense text is longer than most answers. */
export const PAGE_OUTPUT_TOKENS = 4096;
/** What reading one page will reserve of the session's budget, so the confirmation can say it before anything is sent. */
export function pageReadingEstimate(maxTokens: number, hintChars: number): { requests: number; tokens: number } {
  return { requests: 1, tokens: IMAGE_TOKEN_RESERVE + Math.ceil(hintChars / 3) + 1500 + Math.min(32000, Math.max(maxTokens, PAGE_OUTPUT_TOKENS)) };
}
export interface PageImageReading { text: string; provider: string; model: string; usage: AIUsage }
/** How many pages to have read at once. A server on this machine reads one at a time: a second would only wait in its queue, with its time limit running. */
export function pageReadingLanes(): number {
  const settings = getAISettings();
  return isLocalEndpoint(settings.provider, settings.baseUrl) ? 1 : RESEARCH_LIMITS.aiCalls;
}
/**
 * Has the user's provider read one page image. The page's request and tokens are reserved from the
 * session's budget before anything is sent, and settled with what the provider reports afterwards,
 * exactly as for a text request. The caller has already checked that page images may be sent.
 */
export async function researchPageReading(sessionId: string, page: number, image: { mime: "image/jpeg"; data: string }, hint: string, signal?: AbortSignal): Promise<PageImageReading> {
  return slots.run(() => performPageReading(sessionId, page, image, hint, signal), signal);
}
async function performPageReading(sessionId: string, page: number, image: { mime: "image/jpeg"; data: string }, hint: string, signal?: AbortSignal): Promise<PageImageReading> {
  const settings = getAISettings();
  if (!settings.apiKey || !settings.model) throw new AIError("AWAITING_CREDENTIALS", "Configure and test the Copilot provider in Settings.");
  if (settings.costTracking.dailyBudget !== null || settings.costTracking.monthlyBudget !== null) throw new AIError("BUDGET_EXCEEDED", "Research pricing is unavailable for this connection. Select token/request limits and remove the currency ceiling to proceed.");
  const connection = { provider: settings.provider, apiKey: settings.apiKey, baseUrl: settings.baseUrl, model: settings.model, maxTokens: settings.maxTokens };
  if (!await useAccountStore.getState().getValidToken()) throw new AIError('AUTH_REQUIRED', 'Sign in before sending page images to the provider.', false, 401);
  const estimate = pageReadingEstimate(settings.maxTokens, hint.length);
  const reservation: Reservation = { id: crypto.randomUUID(), reservedTokens: estimate.tokens, requests: estimate.requests, usage: null, provider: settings.provider, model: settings.model, stage: "page-image", at: Date.now() };
  await usageReservation(sessionId, reservation, undefined, 2, !isLocalEndpoint(settings.provider, settings.baseUrl));
  recordApiRequest();
  const startedAt = aiTimer();
  const measured = { surface: "page-reading" as const, provider: isLocalEndpoint(settings.provider, settings.baseUrl) ? "local" : settings.provider, model: settings.model };
  const response = await authenticatedPost("/api/studio/research/ocr", { requestId: reservation.id, schemaVersion: 1, page, connection, image, hint }, signal);
  const result = await response.json();
  trackAiCall({ ...measured, inputTokens: result?.usage?.inputTokens, outputTokens: result?.usage?.outputTokens, startedAt, ok: response.ok });
  if (!response.ok) throw new AIError(result.code ?? "REQUEST_FAILED", result.message ?? "Reading the page failed.", result.retryable ?? false, response.status, result.retryAfterMs);
  await usageReservation(sessionId, reservation, result.usage, 1);
  return { text: result.text, provider: result.provider, model: result.model, usage: result.usage };
}
export async function researchTask(sessionId: string, stage: string, chunks: unknown[], experiments: { id: string; title: string }[], signal?: AbortSignal): Promise<{ data: unknown; usage: AIUsage }> {
  return slots.run(() => performResearchTask(sessionId, stage, chunks, experiments, signal), signal);
}
async function performResearchTask(sessionId: string, stage: string, chunks: unknown[], experiments: { id: string; title: string }[], signal?: AbortSignal): Promise<{ data: unknown; usage: AIUsage }> {
  const settings = getAISettings();
  if (!settings.apiKey || !settings.model) throw new AIError("AWAITING_CREDENTIALS", "Configure and test the Copilot provider in Settings.");
  if (settings.costTracking.dailyBudget !== null || settings.costTracking.monthlyBudget !== null) throw new AIError("BUDGET_EXCEEDED", "Research pricing is unavailable for this connection. Select token/request limits and remove the currency ceiling to proceed.");
  const connection = { provider: settings.provider, apiKey: settings.apiKey, baseUrl: settings.baseUrl, model: settings.model, maxTokens: settings.maxTokens };
  if (!await useAccountStore.getState().getValidToken()) throw new AIError('AUTH_REQUIRED', 'Sign in before sending source text to the provider.', false, 401);
  // The server sends the model each line once with its blockId (modelSource), not the whole records, so the estimate counts that.
  const sourceChars = (chunks as { text?: string }[]).reduce((sum, chunk) => sum + (chunk.text?.length ?? 0) + 24, 0);
  const reservation: Reservation = { id: crypto.randomUUID(), reservedTokens: 2 * (Math.ceil(sourceChars / 3) + settings.maxTokens + 6000), requests: 2, usage: null, provider: settings.provider, model: settings.model, stage, at: Date.now() };
  await usageReservation(sessionId, reservation, undefined, 2, !isLocalEndpoint(settings.provider, settings.baseUrl));
  recordApiRequest();
  const startedAt = aiTimer();
  const response = await authenticatedPost("/api/studio/research/task", { requestId: reservation.id, schemaVersion: 1, stage, connection, chunks, experiments }, signal);
  const result = await response.json();
  trackAiCall({ surface: "research", provider: isLocalEndpoint(settings.provider, settings.baseUrl) ? "local" : settings.provider, model: settings.model, inputTokens: result?.usage?.inputTokens, outputTokens: result?.usage?.outputTokens, startedAt, ok: response.ok });
  if (!response.ok) throw new AIError(result.code ?? "REQUEST_FAILED", result.message ?? "Research request failed.", result.retryable ?? false, response.status, result.retryAfterMs);
  if (result.providerRequests > 1) recordApiRequest();
  await usageReservation(sessionId, reservation, result.usage, result.providerRequests ?? 1); return result;
}
