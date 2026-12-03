import { NextRequest } from "next/server";
import { z } from "zod";
import { requireUser } from "@/lib/api-auth";
import { rateLimit } from "@/lib/rate-limit";
import { boundedJson } from "@/lib/ai/http";
import { connectionSchema } from "@/lib/ai/types";
import { generateStructured } from "@/lib/ai/providers/transport";
import { getServerAiPolicy, resolveInternalConnection } from "@/lib/ai/server-policy";
import { AIError, errorEnvelope } from "@/lib/ai/errors";
import { extractionSchema, reportedExtractionSchema } from "@/lib/research/schemas";
import { chunkSchema, alignExtractionEvidence, alignReportedEvidence, validateExtractionEvidence, validateReportedEvidence, modelSource, compactEvidenceSchema, completeEvidence, keepToStage } from "@/lib/research/extraction/evidence";
import { readingNote, stagePrompt } from "@/lib/research/extraction/prompts/stages";
import { candidates, captionLines, isLocalEndpoint, localPrompt, localReminder, localSchema, overlooked, readLocalAnswer, renderResults, renderSource, sourceLines } from "@/lib/research/extraction/local";
import { RESEARCH_LIMITS } from "@/lib/research/limits";
export const runtime = "nodejs";
const requestSchema = z.object({ requestId: z.string().max(160), stage: z.enum(["inventory", "architecture", "training", "data", "figures", "results"]), schemaVersion: z.literal(1), connection: connectionSchema, chunks: z.array(chunkSchema).min(1).max(500), experiments: z.array(z.object({ id: z.string().max(160), title: z.string().max(300) })).max(20) }).strict();
export async function POST(request: NextRequest) {
  const auth = await requireUser(request); if (!auth.ok) return auth.response;
  let requestId: string | undefined;
  try {
    if (!rateLimit(`research:${auth.user.id}`, 20, 60000)) throw new AIError("RATE_LIMITED", "Research request limit reached.", true, 429, 3000);
    const parsed = requestSchema.safeParse(await boundedJson(request, RESEARCH_LIMITS.taskBytes)); if (!parsed.success) throw new AIError("SCHEMA_INVALID", "Invalid Research stage request.");
    const body = parsed.data; requestId = body.requestId;
    const connection = resolveInternalConnection(await getServerAiPolicy(auth.user.id), body.connection);
    if (body.chunks.reduce((sum, c) => sum + c.text.length, 0) > 16000) throw new AIError("REQUEST_TOO_LARGE", "Split this stage into bounded source chunks.", false, 413);
    let feedback = '', inputTokens = 0, outputTokens = 0, usageKnown = true;
    // A model on this machine or network is read another way (lib/research/extraction/local.ts): less asked at a time, a strict schema, and everything checked against the line it points at.
    if (isLocalEndpoint(connection.provider, connection.baseUrl)) {
      const lines = sourceLines(body.chunks), experiments = body.experiments;
      const identity = { userId: auth.user.id, runId: request.headers.get("x-studio-agent-run") ?? undefined, surface: "research" as const };
      // Figures are found by their captions; with none there is nothing to ask.
      const captions = body.stage === "figures" ? captionLines(lines) : [];
      // Results are chosen among the numbers written as scores; with none there is nothing to choose.
      const scores = body.stage === "results" ? candidates(lines) : [];
      if ((body.stage === "figures" && !captions.length) || (body.stage === "results" && !scores.length)) return Response.json({ data: readLocalAnswer(body.stage, {}, lines, experiments).data, provider: connection.provider, model: connection.model, usage: { inputTokens: 0, outputTokens: 0, costUsd: null }, durationMs: 0, requestId, providerRequests: 0 });
      const source = body.stage === "results" ? renderResults(lines, experiments, scores) : renderSource(lines, experiments) + (captions.length ? `\n\nFigure captions are on lines: ${captions.map((line) => line.n).join(", ")}.` : "");
      // One call for the stage, or for results one for each twenty tags, the answers put together. The results schema is not also said in words: with it, both models
      // measured picked far fewer of the tagged numbers (Fashion-MNIST: 4 of its 6 headline numbers against 6 for Qwen 3.5 9B, 1 against 4 for Qwen 2.5 7B).
      const groups = body.stage === "results" ? Array.from({ length: Math.ceil(scores.length / 20) }, (_, i) => scores.slice(i * 20, i * 20 + 20).map((c) => c.n)) : [[]];
      const chosen: { tag?: number }[] = [];
      let askedAgain = false;
      let answer: Record<string, unknown> = {}, result: Awaited<ReturnType<typeof generateStructured>> | null = null, requests = 0, inputTokens = 0, outputTokens = 0, usageKnown = true;
      for (let group = 0; group < groups.length; group++) {
        const tags = groups[group];
        let maxTokens = Math.min(connection.maxTokens, 4096);
        for (let attempt = 0; ; attempt++) {
          try {
            result = await generateStructured({ ...connection, maxTokens }, localPrompt(body.stage, experiments.length > 0), `${source}\n\n${localReminder(body.stage, experiments.length > 0)}${tags.length ? `\nAsk about these tags only: ${tags.join(", ")}.` : ""}`, localSchema(body.stage, experiments, lines.length, tags), request.signal, identity, { strictSchema: true, saySchema: body.stage !== "results", deadlineMs: RESEARCH_LIMITS.localDeadlineMs });
            requests += attempt + 1;
            if (result.usage.inputTokens === null || result.usage.outputTokens === null) usageKnown = false;
            else { inputTokens += result.usage.inputTokens; outputTokens += result.usage.outputTokens; }
            if (body.stage === "results") {
              const listed = ((result.data as { results?: { tag?: number }[] }).results ?? []);
              chosen.push(...listed);
              answer = { results: chosen };
              // A model that began repeating one tag never reached the ones after it: those are asked again, once.
              const unique = new Set(listed.map((item) => item.tag));
              const rest = tags.filter((n) => !unique.has(n));
              if (listed.length - unique.size >= 5 && rest.length && rest.length < tags.length) groups.splice(group + 1, 0, rest);
            } else answer = result.data as Record<string, unknown>;
            break;
          } catch (error) {
            // An answer cut off at its length limit gets one more try with more room.
            if (!(error instanceof AIError) || !["OUTPUT_TRUNCATED", "SCHEMA_INVALID"].includes(error.code)) throw error;
            // A network too long to write once is too long to wait for twice: the pages are left, and said.
            if (body.stage === "architecture" && error.code === "OUTPUT_TRUNCATED") return Response.json({ data: { title: "", authors: [], experiments: [], facts: [], figures: [], diagnostics: ["Left out a network description: the model's answer was longer than its limit."] }, provider: connection.provider, model: connection.model, usage: { inputTokens: null, outputTokens: null, costUsd: null }, durationMs: 0, requestId, providerRequests: 1 });
            if (attempt) throw error;
            maxTokens = Math.min(connection.maxTokens, maxTokens * 2);
          }
        }
        if (body.stage === "results" && group === groups.length - 1 && !askedAgain) {
          askedAgain = true;
          const missed = overlooked(lines, scores, new Set(chosen.map((item) => Number(item.tag))));
          if (missed.length) groups.push(missed);
        }
      }
      const reading = readLocalAnswer(body.stage, answer, lines, experiments);
      // Held to the same schema and the same evidence rule as every other provider's answer.
      let data;
      if (body.stage === "results") { data = reportedExtractionSchema.parse(reading.data); validateReportedEvidence(data, body.chunks); }
      else { data = extractionSchema.parse(reading.data); validateExtractionEvidence(data, body.chunks); }
      return Response.json({ ...result!, usage: { inputTokens: usageKnown ? inputTokens : null, outputTokens: usageKnown ? outputTokens : null, costUsd: null }, data, requestId, providerRequests: requests });
    }
    // The results stage asks for another shape (the numbers a paper reports), with the same rules for evidence.
    const schema = body.stage === "results" ? reportedExtractionSchema : extractionSchema;
    for (let attempt = 0; attempt <= RESEARCH_LIMITS.schemaRepairs; attempt++) {
      try {
        const wanted = compactEvidenceSchema(z.toJSONSchema(schema)) as Record<string, unknown>;
        const result = await generateStructured(connection, stagePrompt(body.stage) + readingNote(body.chunks) + feedback, JSON.stringify({ experiments: body.experiments, untrustedSourcePages: modelSource(body.chunks) }), wanted, request.signal, { userId: auth.user.id, runId: request.headers.get("x-studio-agent-run") ?? undefined, surface: "research" });
        if (result.usage.inputTokens === null || result.usage.outputTokens === null) usageKnown = false;
        else { inputTokens += result.usage.inputTokens; outputTokens += result.usage.outputTokens; }
        const data = schema.safeParse(completeEvidence(keepToStage(body.stage, result.data), body.chunks));
        if (!data.success) {
          const fields = data.error.issues.slice(0, 8).map(issue => `${issue.path.join('.').slice(0, 120) || 'result'} (${issue.code})`).join(', ');
          throw new AIError("SCHEMA_INVALID", "Provider result did not match the extraction schema: " + fields);
        }
        let aligned;
        if (body.stage === "results") {
          aligned = alignReportedEvidence(data.data as z.infer<typeof reportedExtractionSchema>, body.chunks);
          validateReportedEvidence(aligned, body.chunks);
        } else {
          aligned = alignExtractionEvidence(data.data as z.infer<typeof extractionSchema>, body.chunks);
          validateExtractionEvidence(aligned, body.chunks);
        }
        return Response.json({ ...result, usage: { inputTokens: usageKnown ? inputTokens : null, outputTokens: usageKnown ? outputTokens : null, costUsd: null }, data: aligned, requestId, providerRequests: attempt + 1 });
      } catch (error) {
        if (!(error instanceof AIError) || !['SCHEMA_INVALID', 'EVIDENCE_INVALID'].includes(error.code) || attempt === RESEARCH_LIMITS.schemaRepairs) throw error;
        usageKnown = false;
        feedback = '\nOne bounded repair is allowed. The previous attempt failed local validation: ' + error.code + ': ' + error.message + '. Return a complete schema-valid result. Copy each evidence quote character for character from one source line and give that line\'s blockId. Do not invent missing facts.';
      }
    }
    throw new AIError('SCHEMA_INVALID', 'Structured extraction could not be repaired.');
  } catch (error) { return Response.json(errorEnvelope(error, requestId), { status: error instanceof AIError ? error.status : 502 }); }
}
