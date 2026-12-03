import { safeFetch } from "@/lib/net/safe-fetch";
import { allowPrivateHostsFor } from "@/lib/net/ssrf-guard";
import { isLocalEndpoint, PROVIDERS, providerEndpoint } from "./registry";
import { AIError } from "../errors";
import type { AIConnection, AIUsage, StructuredResult } from "../types";
const AI_TRANSPORT_LIMITS = { aiCalls: 2, deadlineMs: 120000, responseBytes: 2 * 1024 * 1024 };
import { BoundedSlots } from "../concurrency";
import { getServerAiPolicy, assertServerFeature, resolveInternalConnection } from "../server-policy";
import { reserveAiUsage, settleAiUsage } from "../server-usage";
import type { AiFeature } from "../policy";
import { IMAGE_TOKEN_RESERVE } from "../image-limits";
const upstreamSlots = new BoundedSlots(AI_TRANSPORT_LIMITS.aiCalls);

/** `strictSchema` (chat protocol only) is for a model server on this machine: the schema constrains what it can write, and is also said in words after the input unless `saySchema` is false, and it answers without randomness. `deadlineMs` replaces the usual time limit. */
export interface StructuredOptions {
  strictSchema?: boolean;
  saySchema?: boolean;
  deadlineMs?: number;
}
// A local server may be running a model that thinks before it answers (Qwen 3, for one). The thinking is counted against the reply's token limit and time limit and can use up
// both, leaving no answer. Requests that need one complete answer ask for none. Ollama takes this from any model; `send` drops it for a server that refuses the field.
/** A server on this machine or network often penalises repeats by default; an extraction repeats keys and values and a transcription repeats numbers, so it asks for none. */
const noPenalties = (connection: AIConnection): Record<string, number> => (isLocalEndpoint(connection.provider, connection.baseUrl) ? { presence_penalty: 0, frequency_penalty: 0 } : {});
const answerOnly = (connection: AIConnection): Record<string, string> => (isLocalEndpoint(connection.provider, connection.baseUrl) ? { reasoning_effort: "none" } : {});
async function send(request: ReturnType<typeof structuredRequest>, signal: () => AbortSignal): Promise<Response> {
  const post = (body: Record<string, unknown>) => safeFetch(request.endpoint, { method: "POST", headers: request.headers, body: JSON.stringify(body), signal: signal(), maxBytes: AI_TRANSPORT_LIMITS.responseBytes, allowPrivate: allowPrivateHostsFor("AI_PROVIDER_ALLOW_PRIVATE_HOST") });
  const response = await post(request.body);
  if (!("reasoning_effort" in request.body) || (response.status !== 400 && response.status !== 422)) return response;
  const body = { ...request.body };
  delete body.reasoning_effort;
  return post(body);
}
export function structuredRequest(connection: AIConnection, system: string, input: string, schema: Record<string, unknown>, options: StructuredOptions = {}) {
  const base = providerEndpoint(connection.provider, connection.baseUrl); const protocol = PROVIDERS[connection.provider].protocol;
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  let endpoint: string, body: Record<string, unknown>;
  if (protocol === "anthropic") {
    endpoint = `${base}${base.endsWith("/v1") ? "" : "/v1"}/messages`; headers["x-api-key"] = connection.apiKey; headers["anthropic-version"] = "2023-06-01";
    body = { model: connection.model, system: connection.provider === 'anthropic' ? system : system + '\nReturn JSON matching this schema: ' + JSON.stringify(schema), messages: [{ role: "user", content: input }], max_tokens: connection.maxTokens, ...(connection.provider === "anthropic" ? { output_config: { format: { type: "json_schema", schema } } } : {}) };
  } else if (protocol === "responses") {
    endpoint = `${base}/responses`; headers.Authorization = `Bearer ${connection.apiKey}`;
    body = { model: connection.model, instructions: system, input, max_output_tokens: connection.maxTokens, store: false, text: { format: { type: "json_schema", name: "research_stage", strict: true, schema } } };
  } else if (protocol === "gemini") {
    endpoint = `${base}/interactions`; headers["x-goog-api-key"] = connection.apiKey;
    body = { model: connection.model.replace(/^models\//, ""), system_instruction: system, input, store: false, generation_config: { max_output_tokens: connection.maxTokens }, response_format: { type: "text", mime_type: "application/json", schema } };
  } else if (options.strictSchema) {
    endpoint = `${base}/chat/completions`; headers.Authorization = `Bearer ${connection.apiKey}`;
    // The constraint only stops the model writing anything else; the model is never shown it. Without the words it guessed at what each field was for and left most of them empty.
    const words = options.saySchema === false ? input : `${input}\n\nAnswer in JSON matching this schema: ${JSON.stringify(schema)}`;
    body = { model: connection.model, messages: [{ role: "system", content: system }, { role: "user", content: words }], max_tokens: connection.maxTokens, temperature: 0, ...noPenalties(connection), response_format: { type: "json_schema", json_schema: { name: "research_stage", strict: true, schema } }, ...answerOnly(connection) };
  } else {
    endpoint = `${base}/chat/completions`; headers.Authorization = `Bearer ${connection.apiKey}`;
    body = { model: connection.model, messages: [{ role: "system", content: `${system}\nReturn JSON matching this schema: ${JSON.stringify(schema)}` }, { role: "user", content: input }], max_tokens: connection.maxTokens, ...noPenalties(connection), response_format: { type: "json_object" }, ...answerOnly(connection) };
  }
  return { endpoint, headers, body };
}
// Constraints unsupported by native grammar compilers remain enforced by Zod after transport.
export function providerSchema(value: unknown): Record<string, unknown> {
  if (Array.isArray(value)) return value.map(providerSchema) as unknown as Record<string, unknown>;
  if (!value || typeof value !== "object") return value as Record<string, unknown>;
  return Object.fromEntries(Object.entries(value).filter(([key]) => !["$schema", "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "minLength", "maxLength", "minItems", "maxItems", "pattern", "format"].includes(key)).map(([key, child]) => [key, typeof child === "object" && child !== null ? providerSchema(child) : child]));
}
export function parseStructuredJson(text: string): unknown {
  const trimmed = text.trim();
  // Compatible endpoints sometimes wrap the complete JSON document in one Markdown fence.
  // Accept that exact wrapper only; prose, partial documents and multiple blocks still fail.
  const fenced = /^```(?:json)?\s*\n([\s\S]*?)\n```$/i.exec(trimmed);
  return JSON.parse(fenced ? fenced[1] : trimmed);
}
export async function generateStructured(connection: AIConnection, system: string, input: string, schema: Record<string, unknown>, signal?: AbortSignal, identity?: { userId: string; surface: AiFeature; runId?: string }, options: StructuredOptions = {}): Promise<StructuredResult> {
  return upstreamSlots.run(async () => {
    if (!identity) return performStructured(connection, system, input, schema, signal, options);
    const policy = await getServerAiPolicy(identity.userId); assertServerFeature(policy, identity.surface);
    const resolved = resolveInternalConnection(policy, connection);
    const reservation = await reserveAiUsage(identity.userId, identity.surface, new TextEncoder().encode(system + input + JSON.stringify(schema)).byteLength + connection.maxTokens, policy, identity.runId);
    const result = await performStructured(resolved, system, input, schema, signal, options);
    await settleAiUsage(reservation, result.usage); return result;
  }, signal);
}
async function performStructured(connection: AIConnection, system: string, input: string, schema: Record<string, unknown>, signal?: AbortSignal, options: StructuredOptions = {}): Promise<StructuredResult> {
  const started = Date.now();
  const deadline = () => AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(options.deadlineMs ?? AI_TRANSPORT_LIMITS.deadlineMs)]);
  // A local server compiles the schema into a grammar and honours bounds on numbers and lists, so it keeps them; hosted compilers do not take them.
  let response = await send(structuredRequest(connection, system, input, options.strictSchema ? schema : providerSchema(schema), options), deadline);
  // A server that does not take a schema gets it in words, as any compatible endpoint does.
  if (options.strictSchema && response.status === 400) response = await send(structuredRequest(connection, system, input, providerSchema(schema)), deadline);
  if (!response.ok) throw providerFailure(response, "The model rejected the structured-output request. Test a compatible model in Settings.");
  const { text, inputTokens, outputTokens } = readProviderText(connection, await response.json());
  if (!text.trim()) throw new AIError("SCHEMA_INVALID", "Provider returned empty structured output.");
  try { return { data: parseStructuredJson(text), provider: connection.provider, model: connection.model, usage: { inputTokens, outputTokens, costUsd: null }, durationMs: Date.now() - started }; } catch { throw new AIError("SCHEMA_INVALID", "Provider returned invalid JSON. Return one complete JSON document with no prose."); }
}
/** The error a provider's failing response becomes. `rejected` is what to say when the model refused the request itself (HTTP 400). */
function providerFailure(response: Response, rejected: string): AIError {
  const code = response.status === 401 || response.status === 403 ? "PROVIDER_AUTH_FAILED" : response.status === 404 ? "MODEL_UNAVAILABLE" : response.status === 429 ? "RATE_LIMITED" : response.status === 400 ? "CAPABILITY_UNSUPPORTED" : "PROVIDER_FAILED";
  const retry = response.status === 429 || response.status >= 500;
  return new AIError(code, response.status === 400 ? rejected : `Provider request failed (${response.status}).`, retry, response.status === 429 ? 429 : 502, Number(response.headers.get("retry-after") ?? 1) * 1000);
}
/** The text a provider answered with and what it reported using, from a successful response in the provider's own protocol. */
function readProviderText(connection: AIConnection, json: any): { text: string; inputTokens: number | null; outputTokens: number | null } { // eslint-disable-line @typescript-eslint/no-explicit-any
  let text = ""; let inputTokens: number | null = null, outputTokens: number | null = null;
  const protocol = PROVIDERS[connection.provider].protocol;
  if (protocol === "anthropic") {
    if (json.stop_reason === "max_tokens") throw new AIError("OUTPUT_TRUNCATED", "Provider output reached its token limit.");
    if (json.stop_reason === "refusal") throw new AIError("PROVIDER_REFUSAL", "Provider declined this extraction.");
    text = (json.content ?? []).filter((c: { type: string }) => c.type === "text").map((c: { text: string }) => c.text).join(""); inputTokens = json.usage?.input_tokens ?? null; outputTokens = json.usage?.output_tokens ?? null;
  } else if (protocol === "responses") {
    if (json.status === "incomplete") throw new AIError("OUTPUT_TRUNCATED", "Provider returned incomplete output.");
    const content = (json.output ?? []).flatMap((o: { content?: unknown[] }) => o.content ?? []);
    if (content.some((c: { type: string }) => c.type === "refusal")) throw new AIError("PROVIDER_REFUSAL", "Provider declined this extraction.");
    text = content.filter((c: { type: string }) => c.type === "output_text").map((c: { text: string }) => c.text).join(""); inputTokens = json.usage?.input_tokens ?? null; outputTokens = json.usage?.output_tokens ?? null;
  } else if (protocol === "gemini") {
    if (json.status !== "completed") throw new AIError("OUTPUT_TRUNCATED", "Gemini did not complete the structured request.");
    text = (json.steps ?? []).filter((s: { type: string }) => s.type === "model_output").flatMap((s: { content: unknown[] }) => s.content ?? []).filter((c: { type: string }) => c.type === "text").map((c: { text: string }) => c.text).join(""); inputTokens = json.usage?.total_input_tokens ?? null; outputTokens = json.usage?.total_output_tokens ?? null;
  } else {
    if (json.choices?.[0]?.finish_reason === "length") throw new AIError("OUTPUT_TRUNCATED", "Provider output reached its token limit.");
    text = json.choices?.[0]?.message?.content ?? ""; inputTokens = json.usage?.prompt_tokens ?? null; outputTokens = json.usage?.completion_tokens ?? null;
  }
  return { text, inputTokens, outputTokens };
}
/** A page image, as the model is given it. */
export interface PageImage { mime: "image/jpeg" | "image/png"; base64: string }
/** A request that gives a model one image and an instruction, in the connection's own protocol. The reply is plain text. */
export function imageRequest(connection: AIConnection, system: string, instruction: string, image: PageImage) {
  const base = providerEndpoint(connection.provider, connection.baseUrl); const protocol = PROVIDERS[connection.provider].protocol;
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  const dataUrl = `data:${image.mime};base64,${image.base64}`;
  let endpoint: string, body: Record<string, unknown>;
  if (protocol === "anthropic") {
    endpoint = `${base}${base.endsWith("/v1") ? "" : "/v1"}/messages`; headers["x-api-key"] = connection.apiKey; headers["anthropic-version"] = "2023-06-01";
    body = { model: connection.model, system, messages: [{ role: "user", content: [{ type: "image", source: { type: "base64", media_type: image.mime, data: image.base64 } }, { type: "text", text: instruction }] }], max_tokens: connection.maxTokens };
  } else if (protocol === "responses") {
    endpoint = `${base}/responses`; headers.Authorization = `Bearer ${connection.apiKey}`;
    body = { model: connection.model, instructions: system, input: [{ role: "user", content: [{ type: "input_text", text: instruction }, { type: "input_image", image_url: dataUrl }] }], max_output_tokens: connection.maxTokens, store: false };
  } else if (protocol === "gemini") {
    endpoint = `${base}/interactions`; headers["x-goog-api-key"] = connection.apiKey;
    body = { model: connection.model.replace(/^models\//, ""), system_instruction: system, input: [{ type: "text", text: instruction }, { type: "image", data: image.base64, mime_type: image.mime }], store: false, generation_config: { max_output_tokens: connection.maxTokens } };
  } else {
    endpoint = `${base}/chat/completions`; headers.Authorization = `Bearer ${connection.apiKey}`;
    // a server on this machine or network defaults to temperature 1 and often penalises repeats, which a transcription of tables is full of
    const exact = isLocalEndpoint(connection.provider, connection.baseUrl) ? { temperature: 0, ...noPenalties(connection) } : {};
    body = { model: connection.model, messages: [{ role: "system", content: system }, { role: "user", content: [{ type: "text", text: instruction }, { type: "image_url", image_url: { url: dataUrl } }] }], max_tokens: connection.maxTokens, ...exact, ...answerOnly(connection) };
  }
  return { endpoint, headers, body };
}
export interface ImageTextResult { text: string; provider: string; model: string; usage: AIUsage; durationMs: number }
/** Asks the connection's model about one image and returns its reply as text. Budget is reserved before anything is sent, as for every other request. */
export async function generateImageText(connection: AIConnection, system: string, instruction: string, image: PageImage, signal?: AbortSignal, identity?: { userId: string; surface: AiFeature; runId?: string }, options: Pick<StructuredOptions, "deadlineMs"> = {}): Promise<ImageTextResult> {
  return upstreamSlots.run(async () => {
    if (!identity) return performImageText(connection, system, instruction, image, signal, options.deadlineMs);
    const policy = await getServerAiPolicy(identity.userId); assertServerFeature(policy, identity.surface);
    const resolved = resolveInternalConnection(policy, connection);
    const reservation = await reserveAiUsage(identity.userId, identity.surface, new TextEncoder().encode(system + instruction).byteLength + IMAGE_TOKEN_RESERVE + connection.maxTokens, policy, identity.runId);
    const result = await performImageText(resolved, system, instruction, image, signal, options.deadlineMs);
    await settleAiUsage(reservation, result.usage); return result;
  }, signal);
}
async function performImageText(connection: AIConnection, system: string, instruction: string, image: PageImage, signal?: AbortSignal, deadlineMs = AI_TRANSPORT_LIMITS.deadlineMs): Promise<ImageTextResult> {
  const started = Date.now(); const request = imageRequest(connection, system, instruction, image);
  const response = await send(request, () => AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(deadlineMs)]));
  if (!response.ok) throw providerFailure(response, "The model rejected the page image. Use Test image input in Settings to check that this model reads images.");
  const { text, inputTokens, outputTokens } = readProviderText(connection, await response.json());
  return { text, provider: connection.provider, model: connection.model, usage: { inputTokens, outputTokens, costUsd: null }, durationMs: Date.now() - started };
}
export async function listProviderModels(connection: AIConnection, signal?: AbortSignal): Promise<string[]> {
  const base = providerEndpoint(connection.provider, connection.baseUrl); const protocol = PROVIDERS[connection.provider].protocol;
  const headers: Record<string, string> = protocol === "anthropic" ? { "x-api-key": connection.apiKey, "anthropic-version": "2023-06-01" } : protocol === "gemini" ? { "x-goog-api-key": connection.apiKey } : { Authorization: `Bearer ${connection.apiKey}` };
  const response = await safeFetch(`${base}${protocol === "anthropic" && !base.endsWith("/v1") ? "/v1" : ""}/models`, { headers, signal: AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(15000)]), maxBytes: 1024 * 1024, allowPrivate: allowPrivateHostsFor("AI_PROVIDER_ALLOW_PRIVATE_HOST") });
  if (!response.ok) throw new AIError("DISCOVERY_UNAVAILABLE", "Model discovery is unavailable. Enter the model ID and test it.");
  const json = await response.json(); return (json.data ?? json.models ?? []).map((model: { id?: string; name?: string }) => model.id ?? model.name).filter((id: unknown): id is string => typeof id === "string").slice(0, 1000);
}
