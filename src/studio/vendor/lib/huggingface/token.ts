"use client";

// The user's Hugging Face connection: an access token, and how it was obtained. It never leaves the browser except as an Authorization
// header sent straight to *.huggingface.co — never to the DLWAY server, never into job input
// (jobs are persisted to IndexedDB), bundles or logs.
//
// There are two ways to connect. A token the person pasted (it lasts until they remove it), and "Sign in with Hugging Face"
// (lib/huggingface/oauth.ts), which gives a token that expires after a few hours, with the scopes the person agreed to and the account it
// belongs to. Everything that reads `getHfToken()` (Data Hub imports, the Hugging Face refresh step, Deployment) uses whichever is connected, with no change;
// a sign-in token that has expired gives nothing back, so nothing sends a token Hugging Face would refuse.
//
// "Remember on this device" (the default) keeps it in this browser's IndexedDB so it survives a
// reload; unticked, it lives only in memory for the session. IndexedDB is readable by any script
// running on this origin, which is why the choice is offered at all.

import { del as idbDel, get as idbGet, put as idbPut } from "@/lib/idb/db";
import { openStudioDb } from "@/lib/idb/schema";

/** The pasted token, as it was kept before sign-in existed. Still read, so nobody has to paste it again. */
const KV_KEY = "huggingface.token";
const KV_CONNECTION_KEY = "huggingface.connection";

/** Who the connection is for. */
export interface HfAccount {
  /** The account's username: the namespace its repositories are created under. */
  name: string;
  fullName?: string;
  avatarUrl?: string;
}

export interface HfConnection {
  token: string;
  via: "signin" | "token";
  /** When a sign-in token stops working, in milliseconds since 1970. A pasted token has none. */
  expiresAt?: number;
  /** What a sign-in was granted, e.g. ["openid", "profile", "contribute-repos"]. */
  scopes?: string[];
  account?: HfAccount;
}

export type HfConnectionState =
  | { state: "none" }
  | { state: "token"; account?: HfAccount }
  | { state: "signed-in"; account?: HfAccount; expiresAt: number; scopes: string[] }
  | { state: "expired"; account?: HfAccount; expiredAt: number };

let memoryConnection: HfConnection | null = null;
/** undefined = IndexedDB not consulted yet this session. */
let rememberedLoaded: HfConnection | null | undefined;
/** Whether the connection in use is kept in IndexedDB (the person's choice), so a later change keeps to it. */
let keptInStorage = false;

const listeners = new Set<() => void>();
function changed(): void {
  listeners.forEach((listener) => listener());
}
/** Calls `listener` whenever the connection changes: a sign-in finished (possibly in another tab), a token was pasted or removed. */
export function subscribeHfConnection(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

async function readRemembered(): Promise<HfConnection | null> {
  if (rememberedLoaded !== undefined) return rememberedLoaded;
  try {
    const db = await openStudioDb();
    const connection = await idbGet<{ key: string; value: HfConnection }>(db, "kv", KV_CONNECTION_KEY);
    if (connection?.value?.token) {
      rememberedLoaded = connection.value;
    } else {
      const legacy = await idbGet<{ key: string; value: string }>(db, "kv", KV_KEY);
      rememberedLoaded = legacy?.value ? { token: legacy.value, via: "token" } : null;
    }
  } catch {
    rememberedLoaded = null;
  }
  return rememberedLoaded;
}

/** Forgets what was read from storage, so the next read looks again. Another tab may have signed in. */
export function refreshHfConnection(): void {
  rememberedLoaded = undefined;
  memoryConnection = null;
  changed();
}

const isExpired = (connection: HfConnection, now: number) => connection.via === "signin" && connection.expiresAt !== undefined && connection.expiresAt <= now;

/** The connection, with an expired sign-in included. */
export async function getHfConnection(): Promise<HfConnection | null> {
  return memoryConnection ?? (await readRemembered());
}

export async function getHfConnectionState(now = Date.now()): Promise<HfConnectionState> {
  const connection = await getHfConnection();
  if (!connection) return { state: "none" };
  if (connection.via === "token") return { state: "token", account: connection.account };
  if (isExpired(connection, now)) return { state: "expired", account: connection.account, expiredAt: connection.expiresAt ?? now };
  return { state: "signed-in", account: connection.account, expiresAt: connection.expiresAt ?? now, scopes: connection.scopes ?? [] };
}

/** The token to send to Hugging Face, or null when there is none or a sign-in has expired. */
export async function getHfToken(now = Date.now()): Promise<string | null> {
  const connection = await getHfConnection();
  return connection && !isExpired(connection, now) ? connection.token : null;
}

export async function isHfTokenRemembered(): Promise<boolean> {
  return (await readRemembered()) !== null;
}

async function persist(connection: HfConnection | null, remember: boolean): Promise<void> {
  memoryConnection = connection;
  keptInStorage = remember && !!connection;
  try {
    const db = await openStudioDb();
    if (remember && connection) {
      await idbPut(db, "kv", { key: KV_CONNECTION_KEY, value: connection });
      await idbDel(db, "kv", KV_KEY);
      rememberedLoaded = connection;
    } else {
      await idbDel(db, "kv", KV_CONNECTION_KEY);
      await idbDel(db, "kv", KV_KEY);
      rememberedLoaded = null;
    }
  } catch {
    // Storage unavailable: the in-memory connection still works for this session.
  }
  changed();
}

/** Keeps a token the person pasted. An empty token disconnects. */
export async function setHfToken(token: string, remember: boolean, account?: HfAccount): Promise<void> {
  const trimmed = token.trim();
  await persist(trimmed ? { token: trimmed, via: "token", ...(account ? { account } : {}) } : null, remember);
}

/** Keeps what a sign-in gave: the token, when it expires, what it may do and whose it is. */
export async function setHfSignIn(result: { token: string; expiresAt: number; scopes: string[]; account: HfAccount }, remember = true): Promise<void> {
  await persist({ token: result.token, via: "signin", expiresAt: result.expiresAt, scopes: result.scopes, account: result.account }, remember);
}

/** Notes whose token a pasted token is, once it has been checked against Hugging Face. */
export async function setHfAccount(account: HfAccount): Promise<void> {
  const connection = await getHfConnection();
  if (!connection) return;
  await persist({ ...connection, account }, keptInStorage || (await isHfTokenRemembered()));
}

export async function clearHfToken(): Promise<void> {
  await persist(null, false);
}

/** Test-only. */
export function resetHfTokenForTests(): void {
  memoryConnection = null;
  rememberedLoaded = undefined;
  keptInStorage = false;
  listeners.clear();
}
