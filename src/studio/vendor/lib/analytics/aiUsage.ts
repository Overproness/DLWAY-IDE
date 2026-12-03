// How AI is used, as numbers only (lib/analytics/events.ts: ai_call, ai_tool): which feature asked which provider and model, the tokens
// the provider reported, how long it took, and whether it worked; for agents, which tool ran, for how long, and whether it worked. Never
// a prompt, an answer, a tool's input or result, a key or an address. These go out through the same browser pipeline as every other
// usage event, so the analytics switch, Do Not Track, Global Privacy Control and the excluded accounts all apply to them.

import { track } from "./track";

/** The feature that made the request. The admin panel names these (app/admin/ai/page.tsx). */
export type AiSurface = "copilot" | "chat" | "agent" | "research" | "page-reading" | "completion";

const now = (): number => (typeof performance !== "undefined" ? performance.now() : Date.now());

/** A start time to pass back to trackAiCall / trackAiTool. */
export const aiTimer = (): number => now();

const tokens = (n: number | null | undefined): number | undefined => (typeof n === "number" && Number.isFinite(n) && n >= 0 ? Math.round(n) : undefined);

export interface AiCallFacts {
  surface: AiSurface;
  /** The provider set up in Settings, or "local" for a model on this computer. */
  provider: string;
  model: string;
  inputTokens?: number | null;
  outputTokens?: number | null;
  startedAt: number;
  ok: boolean;
}

export function trackAiCall(facts: AiCallFacts): void {
  track("ai_call", {
    surface: facts.surface,
    provider: facts.provider || "unknown",
    model: facts.model || "unknown",
    input_tokens: tokens(facts.inputTokens),
    output_tokens: tokens(facts.outputTokens),
    seconds: Math.max(0, now() - facts.startedAt) / 1000,
    ok: facts.ok,
  });
}

export function trackAiTool(facts: { surface: AiSurface; tool: string; startedAt: number; ok: boolean }): void {
  track("ai_tool", { surface: facts.surface, tool: facts.tool, seconds: Math.max(0, now() - facts.startedAt) / 1000, ok: facts.ok });
}
