import { z } from "zod";
import { PROVIDER_IDS } from "./providers/registry";
export const connectionSchema = z.object({ provider: z.enum(PROVIDER_IDS), baseUrl: z.string().max(2048), model: z.string().min(1).max(200), apiKey: z.string().min(1).max(4096), maxTokens: z.number().int().min(256).max(32000) }).strict();
export type AIConnection = z.infer<typeof connectionSchema>;
export interface AIUsage { inputTokens: number | null; outputTokens: number | null; costUsd: number | null; }
export interface StructuredResult { data: unknown; provider: string; model: string; usage: AIUsage; durationMs: number; }
