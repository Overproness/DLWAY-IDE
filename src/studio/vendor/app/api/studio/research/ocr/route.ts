import { NextRequest } from "next/server";
import { z } from "zod";
import { requireUser } from "@/lib/api-auth";
import { rateLimit } from "@/lib/rate-limit";
import { boundedJson } from "@/lib/ai/http";
import { connectionSchema } from "@/lib/ai/types";
import { generateImageText } from "@/lib/ai/providers/transport";
import { isLocalEndpoint } from "@/lib/ai/providers/registry";
import { getServerAiPolicy, resolveInternalConnection } from "@/lib/ai/server-policy";
import { AIError, errorEnvelope } from "@/lib/ai/errors";
import { RESEARCH_LIMITS } from "@/lib/research/limits";
import { cleanTranscription, TRANSCRIPTION_SYSTEM, transcriptionInstruction } from "@/lib/research/extraction/prompts/vision";

export const runtime = "nodejs";

/** The body as a whole is limited to this; an image that decodes to more than the allowed bytes is refused for that, by name, in `checkImage`. */
const MAX_BASE64 = RESEARCH_LIMITS.ocrBodyBytes;
/** A page of dense text is more than most replies, and the connection's own limit may be set for short answers. */
const MIN_OUTPUT_TOKENS = 4096;

const requestSchema = z
  .object({
    requestId: z.string().max(160),
    schemaVersion: z.literal(1),
    page: z.number().int().positive().max(200),
    connection: connectionSchema,
    image: z.object({ mime: z.literal("image/jpeg"), data: z.string().min(1).max(MAX_BASE64) }).strict(),
    /** The local OCR reading of the page, to help with the layout. */
    hint: z.string().max(RESEARCH_LIMITS.ocrHintChars).default(""),
  })
  .strict();

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

/** The JPEG the request claims to be: base64 that decodes to at most the allowed bytes and starts like a JPEG. */
function checkImage(data: string): void {
  if (!BASE64.test(data)) throw new AIError("SCHEMA_INVALID", "The page image is not valid base64.");
  const bytes = Buffer.from(data, "base64");
  if (bytes.length > RESEARCH_LIMITS.ocrImageBytes) throw new AIError("REQUEST_TOO_LARGE", "The page image is too large.", false, 413);
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) throw new AIError("SCHEMA_INVALID", "The page image is not a JPEG.");
}

/**
 * Reads one page image with the user's own provider and returns its transcription. The browser sends
 * this only after the person allowed page images to be sent and confirmed this run; the server's part
 * is the same as for the text route (authentication, the rate limit, the shared budget, the guard
 * against private addresses) with its own, smaller, limits.
 */
export async function POST(request: NextRequest) {
  const auth = await requireUser(request);
  if (!auth.ok) return auth.response;
  let requestId: string | undefined;
  try {
    if (!rateLimit(`research-ocr:${auth.user.id}`, 30, 60000)) throw new AIError("RATE_LIMITED", "Page reading limit reached. Wait a moment.", true, 429, 3000);
    const parsed = requestSchema.safeParse(await boundedJson(request, RESEARCH_LIMITS.ocrBodyBytes));
    if (!parsed.success) throw new AIError("SCHEMA_INVALID", "Invalid page-reading request.");
    const body = parsed.data;
    requestId = body.requestId;
    checkImage(body.image.data);
    const policy = await getServerAiPolicy(auth.user.id);
    const connection = resolveInternalConnection(policy, body.connection);
    const result = await generateImageText(
      { ...connection, maxTokens: Math.min(32000, Math.max(connection.maxTokens, MIN_OUTPUT_TOKENS)) },
      TRANSCRIPTION_SYSTEM,
      transcriptionInstruction(body.page, body.hint),
      { mime: body.image.mime, base64: body.image.data },
      request.signal,
      { userId: auth.user.id, runId: request.headers.get("x-studio-agent-run") ?? undefined, surface: "research" },
      // A model on this machine or network writes a full page far more slowly than a hosted one.
      isLocalEndpoint(connection.provider, connection.baseUrl) ? { deadlineMs: RESEARCH_LIMITS.localDeadlineMs } : {},
    );
    const text = cleanTranscription(result.text);
    if (!text) throw new AIError("SCHEMA_INVALID", "The model returned no text for this page.");
    if (text.length > RESEARCH_LIMITS.ocrPageChars) throw new AIError("OUTPUT_TRUNCATED", "The model's reading of this page is longer than a page can hold.");
    return Response.json({ text, provider: result.provider, model: result.model, usage: result.usage, requestId, providerRequests: 1 });
  } catch (error) {
    return Response.json(errorEnvelope(error, requestId), { status: error instanceof AIError ? error.status : 502 });
  }
}
