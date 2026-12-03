// lib/governance/kv.ts
// Small documents kept in the browser's database for the project: the activity log and the notifications. Read and written whole, under a key that names the project.
import { get as idbGet, put as idbPut } from "@/lib/idb/db";
import { openStudioDb } from "@/lib/idb/schema";

export async function kvRead<T>(key: string, fallback: T): Promise<T> {
  try {
    const db = await openStudioDb();
    const row = await idbGet<{ key: string; value: T }>(db, "kv", key);
    return row?.value ?? fallback;
  } catch {
    return fallback;
  }
}

export async function kvWrite<T>(key: string, value: T): Promise<void> {
  const db = await openStudioDb();
  await idbPut(db, "kv", { key, value });
}

/** Writes one key at a time in the order asked, so two quick records do not overwrite each other. */
const queues = new Map<string, Promise<unknown>>();
export function serial<T>(key: string, run: () => Promise<T>): Promise<T> {
  const next = (queues.get(key) ?? Promise.resolve()).catch(() => {}).then(run);
  queues.set(key, next);
  return next;
}
