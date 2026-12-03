import { NextRequest } from "next/server";
import { requireUser } from "@/lib/api-auth";
import { rateLimit } from "@/lib/rate-limit";
import { boundedJson } from "@/lib/ai/http";
import { connectionSchema } from "@/lib/ai/types";
import { generateStructured } from "@/lib/ai/providers/transport";
import { getServerAiPolicy, resolveInternalConnection } from "@/lib/ai/server-policy";
import { AIError, errorEnvelope } from "@/lib/ai/errors";
export const runtime = "nodejs";
export async function POST(request: NextRequest) {
  const auth = await requireUser(request); if (!auth.ok) return auth.response;
  try {
    if (!rateLimit(`ai-test:${auth.user.id}`, 6, 60000)) throw new AIError("RATE_LIMITED", "Wait before testing again.", true, 429);
    const parsed = connectionSchema.safeParse(await boundedJson(request, 16384)); if (!parsed.success) throw new AIError("SCHEMA_INVALID", "Invalid provider connection.");
    const result = await generateStructured(resolveInternalConnection(await getServerAiPolicy(auth.user.id), { ...parsed.data, maxTokens: 256 }), "Return JSON with ok=true.", "Synthetic connection test. No paper content.", { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"], additionalProperties: false }, request.signal, { userId: auth.user.id, runId: request.headers.get("x-studio-agent-run") ?? undefined, surface: "model" });
    if ((result.data as { ok?: unknown })?.ok !== true) throw new AIError("SCHEMA_INVALID", "Connection responded but did not pass the schema test.");
    return Response.json({ ok: true, provider: result.provider, model: result.model, structured: "tested", images: "unverified", contextTokens: null, pricing: null, usage: result.usage });
  } catch (error) { return Response.json(errorEnvelope(error), { status: error instanceof AIError ? error.status : 502 }); }
}
