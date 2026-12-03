import { NextRequest } from "next/server";
import { z } from "zod";
import { requireUser } from "@/lib/api-auth";
import { boundedJson } from "@/lib/ai/http";
import { connectionSchema } from "@/lib/ai/types";
import { generateStructured } from "@/lib/ai/providers/transport";
import { isLocalEndpoint } from "@/lib/ai/providers/registry";
import { agentTurnSchema } from "@/lib/ai/agent/types";
import { AGENT_SYSTEM_PROMPT as SYSTEM } from "@/lib/ai/agent/systemPrompt";
import { AIError, errorEnvelope } from "@/lib/ai/errors";
import { getServerAiPolicy, assertServerFeature, assertServerProvider, resolveInternalConnection } from "@/lib/ai/server-policy";
export const runtime = "nodejs";
export const maxDuration = 300;
const LOCAL_DEADLINE_MS = 280_000;
const turnRequest = z.object({ connection: connectionSchema, projectId: z.string().min(1).max(200), context: z.string().max(262144) }).strict();
export async function POST(request: NextRequest) {
  const auth = await requireUser(request); if (!auth.ok) return auth.response;
  try {
    const body = turnRequest.parse(await boundedJson(request, 524288));
    const policy = await getServerAiPolicy(auth.user.id); assertServerFeature(policy, "globalAgent", body.projectId); assertServerProvider(policy, body.connection);
    const controller = new AbortController(), signal = AbortSignal.any([request.signal, controller.signal]);
    const generate = async () => {
      const connection = resolveInternalConnection(policy, body.connection);
      // A server on this machine is made to answer in the plan's exact shape: asked only in words, small models miss it (step names with dots, objects where text is
      // wanted). It is also given longer, since a small card writes slowly.
      const options = isLocalEndpoint(connection.provider, connection.baseUrl) ? { strictSchema: true, deadlineMs: LOCAL_DEADLINE_MS } : {};
      const result = await generateStructured(connection, SYSTEM, body.context, z.toJSONSchema(agentTurnSchema), signal, { userId: auth.user.id, runId: request.headers.get("x-studio-agent-run") ?? undefined, surface: "globalAgent" }, options);
      const data = agentTurnSchema.safeParse(result.data);
      if (!data.success) throw new AIError("SCHEMA_INVALID", "The model's answer did not fit the Studio Agent's plan format. Try again, or use a stronger model.");
      return { ...result, data: data.data };
    };
    if (!request.headers.get("accept")?.includes("text/event-stream")) return Response.json(await generate());
    const encoder = new TextEncoder(); let closed = false;
    const stream = new ReadableStream({
      async start(output) {
        const send = (event: unknown) => { if (!closed) output.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`)); };
        send({ type: "progress", message: "Preparing a validated workflow with the configured model." });
        const heartbeat = setInterval(() => send({ type: "progress", message: "Waiting for the model's structured response." }), 15000);
        try { send({ type: "result", result: await generate() }); }
        catch (error) { send({ type: "error", ...errorEnvelope(error) }); }
        finally { clearInterval(heartbeat); if (!closed) { closed = true; output.close(); } }
      },
      cancel() { closed = true; controller.abort(); },
    });
    return new Response(stream, { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-store, no-transform", "X-Accel-Buffering": "no" } });
  } catch (error) { return Response.json(errorEnvelope(error instanceof z.ZodError ? new AIError("SCHEMA_INVALID", "The provider response or request did not match the Studio Agent schema.") : error), { status: error instanceof AIError ? error.status : error instanceof z.ZodError ? 400 : 502 }); }
}
