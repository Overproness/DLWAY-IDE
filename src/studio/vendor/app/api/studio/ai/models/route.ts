import { NextRequest } from "next/server";
import { requireUser } from "@/lib/api-auth";
import { rateLimit } from "@/lib/rate-limit";
import { boundedJson } from "@/lib/ai/http";
import { connectionSchema } from "@/lib/ai/types";
import { listProviderModels } from "@/lib/ai/providers/transport";
import { getServerAiPolicy, resolveInternalConnection } from "@/lib/ai/server-policy";
import { AIError, errorEnvelope } from "@/lib/ai/errors";
export const runtime = "nodejs";
export async function POST(request: NextRequest) {
  const auth = await requireUser(request); if (!auth.ok) return auth.response;
  try { if (!rateLimit(`ai-models:${auth.user.id}`, 6, 60000)) throw new AIError("RATE_LIMITED", "Wait before refreshing models.", true, 429); const parsed = connectionSchema.safeParse(await boundedJson(request, 16384)); if (!parsed.success) throw new AIError("SCHEMA_INVALID", "Invalid provider connection."); const policy = await getServerAiPolicy(auth.user.id); return Response.json({ models: policy.mode === "normal" ? await listProviderModels(resolveInternalConnection(policy, parsed.data), request.signal) : policy.models, capabilities: "unverified", pricing: null }); }
  catch (error) { return Response.json(errorEnvelope(error), { status: error instanceof AIError ? error.status : 502 }); }
}
