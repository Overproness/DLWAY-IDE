/**
 * @module lib/copilot/models
 *
 * Model catalog for the DLWAY Copilot agent system.
 * Each entry describes an Anthropic model's capabilities, token limits, and pricing.
 * Pricing figures are in USD per 1 million tokens (as of mid-2026).
 */

/** Describes the capabilities and pricing of a single Anthropic model. */
export interface ModelCapability {
  /** Wire-format model ID sent to the API (e.g. `"claude-sonnet-5"`). */
  id: string;
  /** Human-readable label shown in the UI model picker. */
  label: string;
  /** Whether the model supports agentic multi-turn tool use. */
  agentMode: boolean;
  /** Whether the model supports adaptive (extended) thinking blocks. */
  adaptiveThinking: boolean;
  /** Whether the `effort` parameter is supported (low / medium / high). */
  effort: boolean;
  /** Whether the model can process image inputs. */
  vision: boolean;
  /** Hard cap on output tokens per response. */
  maxOutputTokens: number;
  /** Cost in USD per 1 M input tokens. */
  inputPricePer1MTok: number;
  /** Cost in USD per 1 M output tokens. */
  outputPricePer1MTok: number;
  /** Cost in USD per 1 M prompt-cache-read tokens. */
  cacheReadPricePer1MTok: number;
}

/**
 * All supported Anthropic models, ordered from most capable to fastest.
 * The list is intentionally kept small so the UI picker stays manageable.
 */
export const ANTHROPIC_MODELS: ModelCapability[] = [
  {
    id: "claude-opus-4-8",
    label: "Claude Opus 4.8 (most capable)",
    agentMode: true,
    adaptiveThinking: true,
    effort: true,
    vision: true,
    maxOutputTokens: 64_000,
    inputPricePer1MTok: 15,
    outputPricePer1MTok: 75,
    cacheReadPricePer1MTok: 1.5,
  },
  {
    id: "claude-sonnet-5",
    label: "Claude Sonnet 5 (recommended)",
    agentMode: true,
    adaptiveThinking: true,
    effort: true,
    vision: true,
    maxOutputTokens: 64_000,
    inputPricePer1MTok: 3,
    outputPricePer1MTok: 15,
    cacheReadPricePer1MTok: 0.3,
  },
  {
    id: "claude-haiku-4-5",
    label: "Claude Haiku 4.5 (fastest)",
    agentMode: true,
    adaptiveThinking: true,
    effort: true,
    vision: true,
    maxOutputTokens: 16_000,
    inputPricePer1MTok: 0.8,
    outputPricePer1MTok: 4,
    cacheReadPricePer1MTok: 0.08,
  },
];

/** The model selected when no user preference is stored. */
export const DEFAULT_MODEL = "claude-sonnet-5";

// ── internal index for O(1) lookups ────────────────────────────────────
const modelIndex = new Map<string, ModelCapability>(
  ANTHROPIC_MODELS.map((m) => [m.id, m])
);

/**
 * Look up a model's full capability record by its wire ID.
 *
 * @param modelId - Wire-format model identifier (e.g. `"claude-sonnet-5"`).
 * @returns The matching {@link ModelCapability}, or `null` if the ID is unknown.
 */
export function getModelCapability(modelId: string): ModelCapability | null {
  return modelIndex.get(modelId) ?? null;
}

/**
 * Convenience accessor that returns only the pricing fields for a model.
 * Falls back to Sonnet 5 pricing when the ID is unrecognised — this avoids
 * blowing up cost tracking when the user pastes a custom model string.
 *
 * @param modelId - Wire-format model identifier.
 * @returns An object with `input`, `output`, and `cacheRead` prices (USD / 1 M tokens).
 */
export function getModelPricing(modelId: string): {
  input: number;
  output: number;
  cacheRead: number;
} {
  const cap = modelIndex.get(modelId);
  if (cap) {
    return {
      input: cap.inputPricePer1MTok,
      output: cap.outputPricePer1MTok,
      cacheRead: cap.cacheReadPricePer1MTok,
    };
  }
  // Fallback: use Sonnet 5 pricing so costs are never silently zero.
  const fallback = modelIndex.get(DEFAULT_MODEL)!;
  return {
    input: fallback.inputPricePer1MTok,
    output: fallback.outputPricePer1MTok,
    cacheRead: fallback.cacheReadPricePer1MTok,
  };
}

/**
 * Estimate the cost of a single API round-trip in USD.
 *
 * The formula is:
 * ```
 *   (inputTokens × inputPrice + outputTokens × outputPrice + cacheReadTokens × cacheReadPrice) / 1_000_000
 * ```
 *
 * @param inputTokens      - Number of non-cached input tokens billed.
 * @param outputTokens     - Number of output tokens billed.
 * @param cacheReadTokens  - Number of tokens served from the prompt cache.
 * @param modelId          - Wire-format model identifier used for pricing lookup.
 * @returns Estimated cost in USD (may be zero for zero-token calls).
 */
export function estimateCostUsd(
  inputTokens: number,
  outputTokens: number,
  cacheReadTokens: number,
  modelId: string
): number {
  const pricing = getModelPricing(modelId);
  return (
    (inputTokens * pricing.input +
      outputTokens * pricing.output +
      cacheReadTokens * pricing.cacheRead) /
    1_000_000
  );
}
