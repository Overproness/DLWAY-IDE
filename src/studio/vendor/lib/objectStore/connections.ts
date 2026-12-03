// The buckets a person has connected, and the keys that sign requests to them. Kept in this browser only — IndexedDB's `kv` store, as the Hugging Face token is — and never in a job's
// input (jobs are saved), a pipeline definition (a step names a connection by its id), a bundle, an export, a log line, an error message, analytics, or DLWAY's server.
//
// A key is kept on this device only when the person says "remember" (the default, so a scheduled pipeline can use it); unticked, it lives in memory for the session, and a run that
// needs it after a reload says so rather than asking for something it cannot get. IndexedDB can be read by any script running on this origin, which is why the choice is offered.

import { del as idbDel, get as idbGet, put as idbPut } from "@/lib/idb/db";
import { openStudioDb } from "@/lib/idb/schema";
import { rememberConnectionPrivacy } from "@/lib/governance/connectionPrivacy";
import { redactText } from "./redact";
import { makeSigningKey } from "./sigv4";
import { ObjectStoreError, isS3Secret, isSasSecret, isTokenSecret, type ObjectStoreConnection, type ObjectStoreRequest, type StoredSecret } from "./types";

const LIST_KEY = "objectStore.connections";
const secretKey = (id: string) => `objectStore.secret.${id}`;

const memorySecrets = new Map<string, StoredSecret>();
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((listener) => listener());

/** Calls `listener` whenever a connection is added, changed or removed. */
export function subscribeConnections(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

async function readList(): Promise<ObjectStoreConnection[]> {
  try {
    const row = await idbGet<{ key: string; value: ObjectStoreConnection[] }>(await openStudioDb(), "kv", LIST_KEY);
    return Array.isArray(row?.value) ? row.value : [];
  } catch {
    return [];
  }
}

async function writeList(list: ObjectStoreConnection[]): Promise<void> {
  await idbPut(await openStudioDb(), "kv", { key: LIST_KEY, value: list });
  // The pipeline's privacy check reads each connection's level from the same place the databases' are kept.
  rememberConnectionPrivacy(list.map((c) => ({ id: c.id, config: { privacy: c.privacy } })));
}

export async function listConnections(): Promise<ObjectStoreConnection[]> {
  return (await readList()).sort((a, b) => a.name.localeCompare(b.name));
}

export async function getConnection(id: string): Promise<ObjectStoreConnection | null> {
  return (await readList()).find((c) => c.id === id) ?? null;
}

/** A connection with no key yet is not usable; this is how a caller tells. */
export async function getSecret(id: string): Promise<StoredSecret | null> {
  const inMemory = memorySecrets.get(id);
  if (inMemory) return inMemory;
  try {
    const row = await idbGet<{ key: string; value: StoredSecret }>(await openStudioDb(), "kv", secretKey(id));
    const value = row?.value;
    return isS3Secret(value) || isSasSecret(value) || isTokenSecret(value) ? value : null;
  } catch {
    return null;
  }
}

export function newConnectionId(): string {
  return `bucket_${crypto.randomUUID()}`;
}

/**
 * How an S3 key is kept: its secret turned into a key that signs but cannot be read back (the default), or as typed when `keepSecret` says so (query in place of private files hands the
 * secret to DuckDB, which signs its own requests). An Azure SAS and a Google token are kept as they are: they are what is sent, not something that signs.
 */
export async function keepable(secret: StoredSecret, keepSecret = false): Promise<StoredSecret> {
  if (!isS3Secret(secret) || keepSecret || !secret.secretAccessKey) return secret;
  return { accessKeyId: secret.accessKeyId, signingKey: await makeSigningKey(secret.secretAccessKey), ...(secret.sessionToken ? { sessionToken: secret.sessionToken } : {}) };
}

/** Whether a kept S3 key still has its secret (needed for query in place of private files), or only the key that signs. */
export function hasRawSecret(secret: StoredSecret | null): boolean {
  return isS3Secret(secret) && !!secret.secretAccessKey;
}

/** Saves a connection, and its key: on this device (`remember`) or for this session only. A saved connection keeps its key when none is given. */
export async function saveConnection(connection: ObjectStoreConnection, typed: StoredSecret | null, options: { remember: boolean; keepSecret?: boolean }): Promise<void> {
  const list = await readList();
  const next = list.some((c) => c.id === connection.id) ? list.map((c) => (c.id === connection.id ? connection : c)) : [...list, connection];
  await writeList(next);
  const secret = typed ? await keepable(typed, options.keepSecret) : null;
  if (secret) {
    if (options.remember) {
      memorySecrets.delete(connection.id);
      await idbPut(await openStudioDb(), "kv", { key: secretKey(connection.id), value: secret });
    } else {
      memorySecrets.set(connection.id, secret);
      await idbDel(await openStudioDb(), "kv", secretKey(connection.id)).catch(() => undefined);
    }
  }
  changed();
}

/** Keeps what the last try of a connection found, so the Connections screen can show when it last worked. The detail passes through redactText first. */
export async function recordTest(id: string, result: { ok: boolean; detail: string }, at = Date.now()): Promise<void> {
  const list = await readList();
  if (!list.some((c) => c.id === id)) return;
  await writeList(list.map((c) => (c.id === id ? { ...c, lastTest: { at, ok: result.ok, detail: redactText(result.detail).slice(0, 300) } } : c)));
  changed();
}

/** Forgets the key but keeps the connection (a bucket that is to be given a new key). */
export async function forgetSecret(id: string): Promise<void> {
  memorySecrets.delete(id);
  await idbDel(await openStudioDb(), "kv", secretKey(id)).catch(() => undefined);
  changed();
}

export async function removeConnection(id: string): Promise<void> {
  await writeList((await readList()).filter((c) => c.id !== id));
  await forgetSecret(id);
}

/** Whether the key is kept on this device (it survives a reload), as against held for this session. */
export async function isSecretRemembered(id: string): Promise<boolean> {
  try {
    return !!(await idbGet(await openStudioDb(), "kv", secretKey(id)));
  } catch {
    return false;
  }
}

/** The request for a connection this browser holds, with its key; a clear error when the connection or its key is not here. */
export async function requestForConnection(connectionId: string, options: { signal?: AbortSignal; fetchImpl?: typeof fetch } = {}): Promise<ObjectStoreRequest> {
  const connection = await getConnection(connectionId);
  if (!connection) throw new ObjectStoreError("not-found", "This bucket connection is no longer in this browser. Add the bucket again in Add data → Cloud bucket, then retry.");
  const secret = connection.anonymous ? null : await getSecret(connection.id);
  if (!connection.anonymous && !secret) {
    throw new ObjectStoreError("auth", `The key for “${connection.name}” is not kept in this browser (it was not remembered, or this is another device). Enter it again in Add data → Cloud bucket, then retry.`);
  }
  return { connection, secret, signal: options.signal, fetchImpl: options.fetchImpl };
}
