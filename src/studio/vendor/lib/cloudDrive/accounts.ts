// The Google, Microsoft and Dropbox accounts this browser has signed in to for reading drives, and (for Google and Dropbox) the token each holds. Kept in this browser only — IndexedDB's `kv` store when the
// person says "remember", memory otherwise — and never in a job's input (jobs are saved), a pipeline, a bundle, an export, a log line, analytics, or DLWAY's server. Microsoft's tokens are
// kept by MSAL, its own library (microsoft/msal.ts); here there is only the record of the account.
//
// IndexedDB can be read by any script running on this origin, which is why the choice is offered.

import { del as idbDel, get as idbGet, put as idbPut } from "@/lib/idb/db";
import { openStudioDb } from "@/lib/idb/schema";
import type { DriveAccount, DriveProviderId } from "./types";

const LIST_KEY = "cloudDrive.accounts";
const tokenKey = (id: string) => `cloudDrive.token.${id}`;
const resourceKeysKey = (id: string) => `cloudDrive.resourceKeys.${id}`;

export interface DriveToken {
  token: string;
  /** Milliseconds since 1970. */
  expiresAt: number;
  scopes: string[];
  /** Dropbox: lets a new access token be asked for without a window. It is sent to Dropbox's token address and nowhere else. */
  refreshToken?: string;
  /** Dropbox, remembered on this device: DLWAY forgets the refresh token when this time passes (every use pushes it on). */
  refreshUntil?: number;
}

const sessionAccounts = new Map<string, DriveAccount>();
const sessionTokens = new Map<string, DriveToken>();
const sessionResourceKeys = new Map<string, Record<string, string>>();
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((listener) => listener());

export function subscribeDriveAccounts(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

async function kvGet<T>(key: string): Promise<T | null> {
  try {
    const row = await idbGet<{ key: string; value: T }>(await openStudioDb(), "kv", key);
    return row?.value ?? null;
  } catch {
    return null;
  }
}
async function kvPut<T>(key: string, value: T): Promise<void> {
  try {
    await idbPut(await openStudioDb(), "kv", { key, value });
  } catch {
    // storage unavailable: what is held in memory still works for this session
  }
}
async function kvDel(key: string): Promise<void> {
  try {
    await idbDel(await openStudioDb(), "kv", key);
  } catch {
    // nothing to remove
  }
}

async function storedAccounts(): Promise<DriveAccount[]> {
  const value = await kvGet<DriveAccount[]>(LIST_KEY);
  return Array.isArray(value) ? value : [];
}

export async function listDriveAccounts(provider?: DriveProviderId): Promise<DriveAccount[]> {
  const merged = new Map<string, DriveAccount>();
  for (const account of await storedAccounts()) merged.set(account.id, account);
  for (const [id, account] of sessionAccounts) merged.set(id, account);
  return [...merged.values()].filter((a) => !provider || a.provider === provider).sort((a, b) => b.lastUsedAt - a.lastUsedAt || a.label.localeCompare(b.label));
}

export async function getDriveAccount(id: string): Promise<DriveAccount | null> {
  return (await listDriveAccounts()).find((a) => a.id === id) ?? null;
}

/** Saves (or replaces) an account: on this device when `remember`, otherwise for this page only. */
export async function saveDriveAccount(account: DriveAccount): Promise<void> {
  const stored = (await storedAccounts()).filter((a) => a.id !== account.id);
  if (account.remember) {
    sessionAccounts.delete(account.id);
    await kvPut(LIST_KEY, [...stored, account]);
  } else {
    sessionAccounts.set(account.id, account);
    await kvPut(LIST_KEY, stored);
  }
  changed();
}

export async function touchDriveAccount(id: string, at = Date.now()): Promise<void> {
  const account = await getDriveAccount(id);
  if (account) await saveDriveAccount({ ...account, lastUsedAt: at });
}

export async function setDriveToken(accountId: string, token: DriveToken, remember: boolean): Promise<void> {
  if (remember) {
    sessionTokens.delete(accountId);
    await kvPut(tokenKey(accountId), token);
  } else {
    sessionTokens.set(accountId, token);
    await kvDel(tokenKey(accountId));
  }
  changed();
}

/** The token kept for an account, expired or not; the caller judges. */
export async function getDriveToken(accountId: string): Promise<DriveToken | null> {
  const held = sessionTokens.get(accountId);
  if (held) return held;
  const stored = await kvGet<DriveToken>(tokenKey(accountId));
  return stored?.token ? stored : null;
}

export async function clearDriveToken(accountId: string): Promise<void> {
  sessionTokens.delete(accountId);
  await kvDel(tokenKey(accountId));
  changed();
}

/** Google link-shared files: the key from the link that lets a person who has never opened the file read it. Never written into a job, a dataset or a bundle. */
export async function rememberResourceKey(accountId: string, fileId: string, resourceKey: string): Promise<void> {
  const account = await getDriveAccount(accountId);
  const current = { ...(await resourceKeysFor(accountId)), [fileId]: resourceKey };
  if (account?.remember) await kvPut(resourceKeysKey(accountId), current);
  else sessionResourceKeys.set(accountId, current);
}

export async function resourceKeysFor(accountId: string): Promise<Record<string, string>> {
  return sessionResourceKeys.get(accountId) ?? (await kvGet<Record<string, string>>(resourceKeysKey(accountId))) ?? {};
}

/** Forgets one account and everything held for it, on this device. */
export async function removeDriveAccount(id: string): Promise<void> {
  sessionAccounts.delete(id);
  sessionTokens.delete(id);
  sessionResourceKeys.delete(id);
  await kvPut(
    LIST_KEY,
    (await storedAccounts()).filter((a) => a.id !== id),
  );
  await kvDel(tokenKey(id));
  await kvDel(resourceKeysKey(id));
  changed();
}

/** MSAL keeps its own tokens in the browser's storage under keys that start "msal". */
function clearMsalStorage(): void {
  for (const storage of [globalThis.localStorage, globalThis.sessionStorage]) {
    try {
      if (!storage) continue;
      const keys: string[] = [];
      for (let i = 0; i < storage.length; i++) {
        const key = storage.key(i);
        if (key && key.startsWith("msal")) keys.push(key);
      }
      for (const key of keys) storage.removeItem(key);
    } catch {
      // storage blocked: nothing was kept there
    }
  }
}

/** Signing out of DLWAY signs out of every drive too: a shared computer must not hand one person's files to the next. */
export async function forgetAllDriveAccounts(): Promise<void> {
  for (const account of await listDriveAccounts()) await removeDriveAccount(account.id);
  sessionAccounts.clear();
  sessionTokens.clear();
  sessionResourceKeys.clear();
  await kvDel(LIST_KEY);
  clearMsalStorage();
  changed();
}

/** Test-only. */
export function resetDriveAccountsForTests(): void {
  sessionAccounts.clear();
  sessionTokens.clear();
  sessionResourceKeys.clear();
  listeners.clear();
}
