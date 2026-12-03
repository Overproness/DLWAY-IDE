// Offline AI: one switch that says nothing AI-related leaves this device, enforced where every request already passes (the network guard in policy-client.ts) and
// shown by a log of what the guard saw. It is about AI traffic only: the Studio page itself is served by DLWAY and a Kaggle import the person starts still uses the
// network (a fully offline Studio is a separate piece of work), and the panel says so.
//
// While it is on:
//   • DLWAY's AI routes (Copilot, the Studio Agent, Research extraction, completions, model tests) are not called;
//   • usage analytics is paused entirely (every event, not just AI ones);
//   • the only AI destination allowed is the model server the person set on this computer (a loopback address), called from the browser.
//
// The log records, for each request the guard saw while the switch was on: when, the method, the destination's origin and path (never the query), what kind of
// request it was, its size when the browser knows it, and whether it was allowed. It never holds a payload, header or credential.

import { AIError } from "./errors";
import { featureForAiPath } from "./policy";
import { abortAiFeature, notifyAiPolicy } from "./policy-state";

export const OFFLINE_AI_KEY = "dlway:ai-offline";
export const LOCAL_MODEL_KEY = "dlway:ai-local-model";
export const LOCAL_MODEL_NAME_KEY = "dlway:ai-local-model-name";

export interface OfflineStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}
function browserStorage(): OfflineStorage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

// ---- the switch ---------------------------------------------------------------------------------------------------------------------------

export function isOfflineAi(storage: OfflineStorage | null = browserStorage()): boolean {
  try {
    return storage?.getItem(OFFLINE_AI_KEY) === "on";
  } catch {
    return false;
  }
}

/** Turns Offline AI on or off. Turning it on stops every AI request in flight at once. Returns false when the browser could not keep the setting. */
export function setOfflineAi(on: boolean, storage: OfflineStorage | null = browserStorage()): boolean {
  if (!storage) return false;
  try {
    storage.setItem(OFFLINE_AI_KEY, on ? "on" : "off");
  } catch {
    return false;
  }
  if (on) abortAiFeature("all");
  notifyAiPolicy();
  return true;
}

// ---- the model server on this computer -----------------------------------------------------------------------------------------------------

/** The servers people run on their own computer, with the address each listens on by default. */
export const LOCAL_SERVERS = [
  { name: "Ollama", origin: "http://127.0.0.1:11434" },
  { name: "llama.cpp server", origin: "http://127.0.0.1:8080" },
  { name: "LM Studio", origin: "http://127.0.0.1:1234" },
] as const;

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** The origin of an address on this computer, or null for anything else: only `http` to a loopback host counts (an address on a network is not "this computer"). */
export function loopbackOrigin(input: string): string | null {
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(input.trim()) ? input.trim() : `http://${input.trim()}`);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" || url.username || url.password) return null;
  const host = url.hostname.startsWith("[") ? url.hostname : url.hostname.toLowerCase();
  if (!(LOOPBACK_HOSTS.has(host) || /^127(\.\d{1,3}){3}$/.test(host))) return null;
  return url.origin;
}

export function getLocalModelOrigin(storage: OfflineStorage | null = browserStorage()): string | null {
  try {
    const kept = storage?.getItem(LOCAL_MODEL_KEY);
    return kept ? loopbackOrigin(kept) : null;
  } catch {
    return null;
  }
}

/** Keeps the address of the model server on this computer, or forgets it (null). Returns the origin kept, or null when the address was not a loopback one (nothing is kept). */
export function setLocalModelOrigin(input: string | null, storage: OfflineStorage | null = browserStorage()): string | null {
  if (!storage) return null;
  try {
    if (input === null) {
      storage.setItem(LOCAL_MODEL_KEY, "");
      notifyAiPolicy();
      return null;
    }
    const origin = loopbackOrigin(input);
    if (!origin) return null;
    storage.setItem(LOCAL_MODEL_KEY, origin);
    notifyAiPolicy();
    return origin;
  } catch {
    return null;
  }
}

/** The model the person chose on the server on this computer ("qwen2.5:3b"), or null. */
export function getLocalModelName(storage: OfflineStorage | null = browserStorage()): string | null {
  try {
    return storage?.getItem(LOCAL_MODEL_NAME_KEY) || null;
  } catch {
    return null;
  }
}

export function setLocalModelName(name: string | null, storage: OfflineStorage | null = browserStorage()): boolean {
  if (!storage) return false;
  try {
    storage.setItem(LOCAL_MODEL_NAME_KEY, name ?? "");
    notifyAiPolicy();
    return true;
  } catch {
    return false;
  }
}

// ---- deciding ------------------------------------------------------------------------------------------------------------------------------

export type RequestKind = "ai" | "analytics" | "local-model" | "other";

export interface OfflineVerdict {
  kind: RequestKind;
  allowed: boolean;
  /** Why it was refused; null when allowed. */
  reason: string | null;
}

/** What Offline AI does with a request to `url`, from a page at `ownOrigin`. Not for use when the switch is off. */
export function offlineVerdict(url: URL, ownOrigin: string, localOrigin: string | null): OfflineVerdict {
  const own = url.origin === ownOrigin;
  if (own && url.pathname === "/api/analytics") return { kind: "analytics", allowed: false, reason: "Offline AI is on: usage analytics is paused." };
  if (own && featureForAiPath(url.pathname)) return { kind: "ai", allowed: false, reason: "Offline AI is on: DLWAY's AI services are not used. Connect a model on this computer in Settings → AI to keep working offline." };
  if (localOrigin && url.origin === localOrigin) return { kind: "local-model", allowed: true, reason: null };
  return { kind: "other", allowed: true, reason: null };
}

// ---- the request log ------------------------------------------------------------------------------------------------------------------------

export interface RequestLogEntry {
  id: number;
  /** Milliseconds since 1970. */
  at: number;
  method: string;
  /** The origin and path, never the query. */
  destination: string;
  kind: RequestKind;
  allowed: boolean;
  reason: string | null;
  /** The size of what was sent, when the browser knows it. */
  bytes: number | null;
}

export const REQUEST_LOG_LIMIT = 500;
let entries: RequestLogEntry[] = [];
let counter = 0;
const listeners = new Set<() => void>();

export function getRequestLog(): readonly RequestLogEntry[] {
  return entries;
}
export function subscribeRequestLog(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
export function clearRequestLog(): void {
  entries = [];
  for (const listener of listeners) listener();
}
export function recordRequest(entry: Omit<RequestLogEntry, "id" | "at">, now = Date.now()): RequestLogEntry {
  const full: RequestLogEntry = { ...entry, id: ++counter, at: now };
  // A new array each time, so a screen reading the log through useSyncExternalStore sees a change.
  entries = [...entries.slice(-(REQUEST_LOG_LIMIT - 1)), full];
  for (const listener of listeners) listener();
  return full;
}

/** The size in bytes of a request body when it is plain (text, bytes, a Blob, form fields); null for a stream or anything the browser does not size. */
export function sizeOfBody(body: unknown): number | null {
  if (body === undefined || body === null) return 0;
  if (typeof body === "string") return new TextEncoder().encode(body).length;
  if (body instanceof ArrayBuffer) return body.byteLength;
  if (ArrayBuffer.isView(body)) return body.byteLength;
  if (typeof Blob !== "undefined" && body instanceof Blob) return body.size;
  if (typeof URLSearchParams !== "undefined" && body instanceof URLSearchParams) return new TextEncoder().encode(body.toString()).length;
  return null;
}

/** The log as text to keep or send to an administrator: one JSON object per request, the same fields the screen shows, and nothing else. */
export function exportRequestLog(list: readonly RequestLogEntry[] = entries): string {
  return JSON.stringify({ exportedAt: new Date().toISOString(), note: "Requests the Studio's network guard saw while Offline AI was on. Origins and paths only: no payloads, headers or query strings.", requests: list.map((entry) => ({ method: entry.method, destination: entry.destination, kind: entry.kind, allowed: entry.allowed, reason: entry.reason, bytes: entry.bytes, at: new Date(entry.at).toISOString() })) }, null, 2);
}

/** Where a request goes, as the log writes it: the origin and the path, with the query and fragment dropped. */
export function describeDestination(url: URL): string {
  return `${url.origin}${url.pathname}`;
}

/**
 * The guard's check, for a fetch, an XHR, a socket or a beacon. Does nothing when Offline AI is off. When it is on, the request is logged, and refused with an error
 * the screen can show when Offline AI does not allow it.
 */
export function guardOffline(request: { url: URL; method?: string; body?: unknown; ownOrigin: string }, storage: OfflineStorage | null = browserStorage()): void {
  if (!isOfflineAi(storage)) return;
  const verdict = offlineVerdict(request.url, request.ownOrigin, getLocalModelOrigin(storage));
  recordRequest({ method: (request.method ?? "GET").toUpperCase(), destination: describeDestination(request.url), kind: verdict.kind, allowed: verdict.allowed, reason: verdict.reason, bytes: sizeOfBody(request.body) });
  if (!verdict.allowed) throw new AIError("OFFLINE_AI", verdict.reason ?? "Offline AI is on.", false, 403);
}

/** One line of what Offline AI has done, for the indicator. */
export function offlineSummary(list: readonly RequestLogEntry[] = entries, localOrigin: string | null = getLocalModelOrigin()): string {
  const ai = list.filter((e) => e.kind === "ai" || e.kind === "local-model" || e.kind === "analytics");
  const blocked = ai.filter((e) => !e.allowed).length;
  const local = ai.filter((e) => e.kind === "local-model").length;
  const where = localOrigin ? `Model on this computer (${new URL(localOrigin).host})` : "No model on this computer yet";
  return `${where} · ${local} local request${local === 1 ? "" : "s"} · ${blocked} blocked`;
}
