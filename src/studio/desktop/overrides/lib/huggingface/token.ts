"use client";

// Desktop override of lib/huggingface/token.ts (docs/native-port/14 step 2). The web keeps the Hugging Face token in
// the browser's IndexedDB; the desktop keeps it in the system keychain, and the page only ever holds a stand-in
// (`dlway-secret:dlway.studio.huggingface`). Requests to Hugging Face that carry the stand-in go through Rust, which
// sends the real token there and nowhere else (desktop/api/router.ts, platform/net/huggingface.ts). Everything that
// reads `getHfToken()` (Data Hub imports, the Hugging Face refresh step, Deployment) works unchanged.
//
// The same exports as the web file. "Remember on this device" has no second meaning here: the keychain keeps it.

import { del as idbDel, get as idbGet } from "@/lib/idb/db";
import { openStudioDb } from "@/lib/idb/schema";
import { forgetHfToken, HF_STAND_IN, hasHfToken, readHfMeta, saveHfToken, writeHfMeta } from "../../../platform/net/huggingface";

const KV_KEY = "huggingface.token";
const KV_CONNECTION_KEY = "huggingface.connection";

export interface HfAccount {
  name: string;
  fullName?: string;
  avatarUrl?: string;
}

export interface HfConnection {
  token: string;
  via: "signin" | "token";
  expiresAt?: number;
  scopes?: string[];
  account?: HfAccount;
}

export type HfConnectionState =
  | { state: "none" }
  | { state: "token"; account?: HfAccount }
  | { state: "signed-in"; account?: HfAccount; expiresAt: number; scopes: string[] }
  | { state: "expired"; account?: HfAccount; expiredAt: number };

const listeners = new Set<() => void>();
function changed(): void {
  listeners.forEach((listener) => listener());
}

export function subscribeHfConnection(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** A token an older build kept in IndexedDB moves to the keychain once, and the page's copy is deleted. */
let migrated: Promise<void> | null = null;
function migrate(): Promise<void> {
  migrated ??= (async () => {
    try {
      const db = await openStudioDb();
      const connection = await idbGet<{ key: string; value: HfConnection }>(db, "kv", KV_CONNECTION_KEY);
      const legacy = await idbGet<{ key: string; value: string }>(db, "kv", KV_KEY);
      const found: HfConnection | null = connection?.value?.token ? connection.value : legacy?.value ? { token: legacy.value, via: "token" } : null;
      if (found && found.token !== HF_STAND_IN) {
        await saveHfToken(found.token, { via: found.via, account: found.account, expiresAt: found.expiresAt, scopes: found.scopes });
      }
      if (connection || legacy) {
        await idbDel(db, "kv", KV_CONNECTION_KEY);
        await idbDel(db, "kv", KV_KEY);
      }
    } catch {
      // No IndexedDB or no keychain: nothing to move.
    }
  })();
  return migrated;
}

export function refreshHfConnection(): void {
  changed();
}

const isExpired = (connection: HfConnection, now: number) => connection.via === "signin" && connection.expiresAt !== undefined && connection.expiresAt <= now;

export async function getHfConnection(): Promise<HfConnection | null> {
  await migrate();
  const meta = readHfMeta();
  if (!meta || !(await hasHfToken())) return null;
  return { token: HF_STAND_IN, via: meta.via, expiresAt: meta.expiresAt, scopes: meta.scopes, account: meta.account };
}

export async function getHfConnectionState(now = Date.now()): Promise<HfConnectionState> {
  const connection = await getHfConnection();
  if (!connection) return { state: "none" };
  if (connection.via === "token") return { state: "token", account: connection.account };
  if (isExpired(connection, now)) return { state: "expired", account: connection.account, expiredAt: connection.expiresAt ?? now };
  return { state: "signed-in", account: connection.account, expiresAt: connection.expiresAt ?? now, scopes: connection.scopes ?? [] };
}

/** The stand-in to send to Hugging Face, or null when there is no token or a sign-in has expired. */
export async function getHfToken(now = Date.now()): Promise<string | null> {
  const connection = await getHfConnection();
  return connection && !isExpired(connection, now) ? connection.token : null;
}

export async function isHfTokenRemembered(): Promise<boolean> {
  return (await getHfConnection()) !== null;
}

export async function setHfToken(token: string, _remember: boolean, account?: HfAccount): Promise<void> {
  const trimmed = token.trim();
  if (!trimmed) await forgetHfToken();
  else if (trimmed !== HF_STAND_IN) await saveHfToken(trimmed, { via: "token", ...(account ? { account } : {}) });
  changed();
}

export async function setHfSignIn(result: { token: string; expiresAt: number; scopes: string[]; account: HfAccount }, _remember = true): Promise<void> {
  await saveHfToken(result.token, { via: "signin", expiresAt: result.expiresAt, scopes: result.scopes, account: result.account });
  changed();
}

export async function setHfAccount(account: HfAccount): Promise<void> {
  const meta = readHfMeta();
  if (!meta) return;
  writeHfMeta({ ...meta, account, updatedAt: new Date().toISOString() });
  changed();
}

export async function clearHfToken(): Promise<void> {
  await forgetHfToken();
  changed();
}

/** Test-only. */
export function resetHfTokenForTests(): void {
  listeners.clear();
  migrated = null;
}
