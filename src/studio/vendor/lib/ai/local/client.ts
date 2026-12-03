// The browser's own line to a model server on this computer (Ollama, the llama.cpp server, LM Studio: anything that speaks the OpenAI chat format on a loopback address).
// Module plan M12 §4.1, Route 1. The page calls the server DIRECTLY: nothing passes through DLWAY's servers, and the Studio's network guard sees (and logs) the call as one
// to "the model on this computer". Three rules keep it that way:
//   • only an address on this computer is ever called (loopbackOrigin), whatever is passed in;
//   • nothing is called until the person has pressed Connect: this file never probes an address by itself;
//   • no credential is sent. A server on loopback needs none, and a header here would be one to leak.

import { loopbackOrigin } from "../offline";
import { networkBase } from "@/lib/research/networkReaderSettings";

export type LocalModelErrorCode = "not-local" | "unreachable" | "refused" | "bad-response" | "timeout" | "aborted";

export class LocalModelError extends Error {
  constructor(public code: LocalModelErrorCode, message: string, public status?: number) {
    super(message);
    this.name = "LocalModelError";
  }
}

/** How firmly a server holds the model to a shape: a JSON schema (best), "any JSON object", or nothing (the prompt asks, the reply is checked). */
export type StructuredSupport = "schema" | "json" | "none";

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface LocalCall {
  /** The server's address. Must be on this computer, unless `network` says the person chose a server elsewhere. */
  origin: string;
  /** A server on the person's network, over HTTPS, with its key when it asks for one (page reading only). */
  network?: { apiKey?: string };
  signal?: AbortSignal;
  /** For tests; the page's own fetch otherwise. */
  fetch?: FetchLike;
  /** How long to wait for the whole answer. A small model on a laptop can take a while, so the default is generous. */
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 120_000;

function addressOf(call: LocalCall): string {
  if (!call.network) return safeOrigin(call.origin);
  const base = networkBase(call.origin);
  if (!base) throw new LocalModelError("not-local", "Use the server's https:// address.");
  return base;
}

function safeOrigin(origin: string): string {
  const checked = loopbackOrigin(origin);
  if (!checked) throw new LocalModelError("not-local", "That address is not on this computer. Only localhost and 127.0.0.1 are used for a local model.");
  return checked;
}

const UNREACHABLE =
  "Could not reach the model server. Check that it is running, and that it allows this page to call it (Ollama: set OLLAMA_ORIGINS to this page's address and restart it). The browser may also have asked for permission to reach devices on your computer: allow it.";

async function request(call: LocalCall, path: string, init: RequestInit = {}): Promise<Response> {
  const origin = addressOf(call);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new LocalModelError("timeout", "The model took too long to answer.")), call.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const onAbort = () => controller.abort(call.signal?.reason);
  call.signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const send = call.fetch ?? ((input: string, options?: RequestInit) => fetch(input, options));
    // No credentials, no cookies: this is a different origin from the Studio's and must not receive its session.
    const headers = call.network?.apiKey ? { ...(init.headers as Record<string, string> | undefined), Authorization: `Bearer ${call.network.apiKey}` } : init.headers;
    return await send(`${origin}${path}`, { ...init, ...(headers ? { headers } : {}), credentials: "omit", signal: controller.signal });
  } catch (error) {
    if (call.signal?.aborted) throw new LocalModelError("aborted", "Stopped.");
    if (controller.signal.aborted && controller.signal.reason instanceof LocalModelError) throw controller.signal.reason;
    if (error instanceof LocalModelError) throw error;
    // A refused request, a CORS block and a server that is not running all look alike to a page; the message lists what to check.
    throw new LocalModelError("unreachable", UNREACHABLE);
  } finally {
    clearTimeout(timer);
    call.signal?.removeEventListener("abort", onAbort);
  }
}

async function readJson(response: Response): Promise<unknown> {
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new LocalModelError("bad-response", "The server answered, but not in the format of an OpenAI-compatible server. Is this the right address?", response.status);
  }
}

/** The models the server offers (its `/v1/models`). This is what Connect does. */
export async function listLocalModels(call: LocalCall): Promise<string[]> {
  const response = await request(call, "/v1/models", { method: "GET", headers: { Accept: "application/json" } });
  if (!response.ok) throw new LocalModelError("refused", `The server refused the request (${response.status}).`, response.status);
  const body = (await readJson(response)) as { data?: { id?: unknown }[] };
  const models = (body.data ?? []).map((m) => m.id).filter((id): id is string => typeof id === "string" && id.length > 0);
  return [...new Set(models)];
}

// ---- structured answers ---------------------------------------------------------------------------------------------------------------------

/** What each (server, model) was last found to hold to, so a request does not try the strongest form again after the server refused it. */
const support = new Map<string, StructuredSupport>();
const supportKey = (origin: string, model: string) => `${origin}|${model}`;
export function rememberedSupport(origin: string, model: string): StructuredSupport | undefined {
  return support.get(supportKey(origin, model));
}
export function forgetSupport(): void {
  support.clear();
  refusesEffort.clear();
}
/** Servers (and models) that refused `reasoning_effort`, so that it is not sent to them again. */
const refusesEffort = new Set<string>();

export interface StructuredRequest {
  model: string;
  system: string;
  user: string;
  /** A prior exchange to continue (the repair attempt): the model's own earlier answer and what was wrong with it. */
  repair?: { previous: string; problems: string };
  /** The shape the answer must have (JSON Schema). */
  schema: Record<string, unknown>;
  schemaName: string;
  maxTokens?: number;
}

export interface StructuredAnswer {
  json: unknown;
  /** The text the model wrote, for a repair request. */
  raw: string;
  support: StructuredSupport;
}

/** The JSON object in a model's text: bare, or inside a code fence, or after a line of chat. */
export function extractJson(text: string): unknown {
  const attempts: string[] = [text.trim()];
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  if (fenced) attempts.push(fenced[1].trim());
  const open = text.indexOf("{");
  const close = text.lastIndexOf("}");
  if (open >= 0 && close > open) attempts.push(text.slice(open, close + 1));
  for (const candidate of attempts) {
    try {
      return JSON.parse(candidate);
    } catch {
      // try the next form
    }
  }
  throw new LocalModelError("bad-response", "The model did not answer with a JSON object.");
}

/** `quiet`: ask the model not to think first. A thinking model (Qwen 3.5) otherwise spends the whole answer limit thinking and sends nothing back. */
function bodyFor(req: StructuredRequest, mode: StructuredSupport, quiet: boolean): Record<string, unknown> {
  const schemaText = JSON.stringify(req.schema);
  const system = mode === "schema" ? req.system : `${req.system}\n\nAnswer with ONE JSON object and nothing else, in this shape (JSON Schema): ${schemaText}`;
  const messages: { role: string; content: string }[] = [{ role: "system", content: system }, { role: "user", content: req.user }];
  if (req.repair) messages.push({ role: "assistant", content: req.repair.previous }, { role: "user", content: `That answer cannot be used: ${req.repair.problems}\nAnswer again with the corrected JSON object only.` });
  return {
    model: req.model,
    messages,
    temperature: 0,
    stream: false,
    ...(quiet ? { reasoning_effort: "none" } : {}),
    ...(req.maxTokens ? { max_tokens: req.maxTokens } : {}),
    ...(mode === "schema" ? { response_format: { type: "json_schema", json_schema: { name: req.schemaName, strict: true, schema: req.schema } } } : mode === "json" ? { response_format: { type: "json_object" } } : {}),
  };
}

async function once(call: LocalCall, req: StructuredRequest, mode: StructuredSupport, quiet: boolean): Promise<{ ok: true; answer: StructuredAnswer } | { ok: false; status: number; message: string }> {
  const response = await request(call, "/v1/chat/completions", { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify(bodyFor(req, mode, quiet)) });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    return { ok: false, status: response.status, message: text.slice(0, 300) };
  }
  const body = (await readJson(response)) as { choices?: { message?: { content?: unknown } }[] };
  const content = body.choices?.[0]?.message?.content;
  if (typeof content !== "string" || content.trim() === "") throw new LocalModelError("bad-response", "The model sent an empty answer.", response.status);
  return { ok: true, answer: { json: extractJson(content), raw: content, support: mode } };
}

// ---- reading a picture ----------------------------------------------------------------------------------------------------------------------

export interface ImageRequest {
  model: string;
  system: string;
  user: string;
  /** The picture as a data: URL. */
  imageUrl: string;
  maxTokens: number;
}

/** Asks a model on this computer about one picture, and returns its words. Only a model that takes images can answer; others refuse or answer without having seen it. */
export async function chatImageText(call: LocalCall, req: ImageRequest): Promise<string> {
  const key = supportKey(addressOf(call), req.model);
  const body = (quiet: boolean) =>
    JSON.stringify({
      model: req.model,
      messages: [
        { role: "system", content: req.system },
        { role: "user", content: [{ type: "text", text: req.user }, { type: "image_url", image_url: { url: req.imageUrl } }] },
      ],
      // a transcription repeats itself (a table's numbers, its signs), so nothing penalises repeating: servers' defaults often do, and take temperature 1 when none is sent
      temperature: 0,
      presence_penalty: 0,
      frequency_penalty: 0,
      stream: false,
      max_tokens: req.maxTokens,
      ...(quiet ? { reasoning_effort: "none" } : {}),
    });
  let last = "";
  for (const quiet of refusesEffort.has(key) ? [false] : [true, false]) {
    const response = await request(call, "/v1/chat/completions", { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" }, body: body(quiet) });
    if (response.ok) {
      if (!quiet) refusesEffort.add(key);
      const choice = ((await readJson(response)) as { choices?: { message?: { content?: unknown }; finish_reason?: string }[] }).choices?.[0];
      // part of a page must not stand for the whole of it
      if (choice?.finish_reason === "length") throw new LocalModelError("bad-response", `The page is longer than the model could write in one answer (${req.maxTokens.toLocaleString()} tokens).`, response.status);
      const content = choice?.message?.content;
      if (typeof content !== "string" || content.trim() === "") throw new LocalModelError("bad-response", "The model sent an empty answer.", response.status);
      return content;
    }
    last = `${response.status} ${(await response.text().catch(() => "")).slice(0, 300)}`.trim();
    if (response.status === 404) throw new LocalModelError("refused", `The server has no model called “${req.model}”. Pick one from the list.`, 404);
    if (response.status >= 500) throw new LocalModelError("bad-response", `The server failed on this page (${response.status}).`, response.status);
  }
  throw new LocalModelError("refused", `The server refused the picture. Does the model take images? (${last})`);
}

/**
 * Asks the model for one JSON object of the given shape. Tries the strictest form the server will take (a JSON schema, then "a JSON object", then plain text that is checked
 * after) and remembers which one worked for this server and model.
 */
export async function chatStructured(call: LocalCall, req: StructuredRequest): Promise<StructuredAnswer> {
  const origin = safeOrigin(call.origin);
  const order: StructuredSupport[] = ["schema", "json", "none"];
  const known = rememberedSupport(origin, req.model);
  const forms = known ? order.slice(order.indexOf(known)) : order;
  const key = supportKey(origin, req.model);
  let last = "";
  // A server that refuses every form may be refusing `reasoning_effort` itself: the forms are then tried again without it.
  for (const quiet of refusesEffort.has(key) ? [false] : [true, false]) {
    for (const mode of forms) {
      const result = await once(call, req, mode, quiet);
      if (result.ok) {
        support.set(key, mode);
        if (!quiet) refusesEffort.add(key);
        return result.answer;
      }
      last = `${result.status} ${result.message}`.trim();
      // A 4xx about the request's form (response_format unsupported, schema keywords refused) is a reason to try a plainer form. A missing model or a server error is not.
      if (result.status === 404 || result.status >= 500) throw new LocalModelError("refused", result.status === 404 ? `The server has no model called “${req.model}”. Pick one from the list.` : `The server failed (${result.status}).`, result.status);
    }
  }
  throw new LocalModelError("refused", `The server refused the request: ${last}`);
}
