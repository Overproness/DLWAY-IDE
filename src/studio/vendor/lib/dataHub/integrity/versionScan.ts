// The scan of a dataset version, for the Data Hub (M8, §4.5): what to scan from the version's rows and the roles saved on the dataset, and the cache. A version never changes, so a result
// stays good until a role, the split or the scanner itself changes; those are what the key is made of.

import { get as idbGet, put as idbPut } from "@/lib/idb/db";
import { openStudioDb } from "@/lib/idb/schema";
import type { DatasetMLSchema } from "@/lib/dataHub/schema/mlSchema";
import { fingerprint } from "@/lib/portable/hash";
import { DEEP_ROW_LIMIT, IN_PAGE_ROW_LIMIT } from "./builder";
import { SCAN_REVISION, type IntegrityInput, type IntegrityReport } from "./types";

export { DEEP_ROW_LIMIT, IN_PAGE_ROW_LIMIT };
/** Up to this many rows the cheap scan runs on its own when a version with a target is opened. */
export const AUTO_ROW_LIMIT = 50_000;

/** The seed the Model Builder holds rows out with when a table has no split column and the run pins none. */
export const SIMULATE_SEED = 42;

/** What to scan for a dataset version's rows. Roles saved in the Schema Editor are respected; without a target, the split and quality checks still run. */
export function integrityInputForVersion(headers: string[], records: Record<string, unknown>[], mlSchema: DatasetMLSchema | undefined): IntegrityInput {
  const named = (role: string) => (mlSchema?.roles ?? []).filter((r) => r.role === role && headers.includes(r.name)).map((r) => r.name);
  const target = named("target")[0] ?? null;
  // A folder of pictures read as a table: the columns that name a picture are ids, and the model reads the pixels (see builder.ts).
  const pictures = headers.includes("media_ref") && headers.includes("sample_id");
  const idColumns = [...named("id"), ...(pictures ? ["sample_id", "media_ref"].filter((name) => name !== target) : [])];
  return {
    headers,
    records,
    target,
    ...(pictures ? { features: [] } : {}),
    idColumns,
    groupColumns: named("group"),
    timeColumn: named("timestamp")[0] ?? null,
    ignoreColumns: named("ignore"),
    // the column marked as the split, whatever it is called; without one a column named split (and the like) is found by the scan itself
    ...(named("split")[0] ? { splitColumn: named("split")[0] } : {}),
    simulate: { seed: SIMULATE_SEED },
  };
}

/** The part of the input that decides the result, hashed: a change to a role gives a new key. */
export async function scanKey(versionId: string, input: IntegrityInput, deep: boolean): Promise<string> {
  const { target, features, idColumns, groupColumns, timeColumn, ignoreColumns, splitColumn, simulate } = input;
  return fingerprint({ versionId, revision: SCAN_REVISION, deep, target: target ?? null, features: features ?? null, idColumns: idColumns ?? [], groupColumns: groupColumns ?? [], timeColumn: timeColumn ?? null, ignoreColumns: ignoreColumns ?? [], splitColumn: splitColumn ?? null, seed: simulate?.seed ?? null });
}

export interface StoredScan {
  key: string;
  report: IntegrityReport;
  at: number;
  /** For a table too large for the page: the rows the findings' evidence points into. */
  rows?: { headers: string[]; records: Record<string, unknown>[] };
}

const storeKey = (projectId: string, versionId: string) => `integrity:${projectId}:${versionId}`;

/** The last scan kept for a version, whatever it was made with; the caller compares keys. */
export async function storedScan(projectId: string, versionId: string): Promise<StoredScan | null> {
  const row = await idbGet<{ value: StoredScan }>(await openStudioDb(), "kv", storeKey(projectId, versionId));
  return row?.value && row.value.report?.revision === SCAN_REVISION ? row.value : null;
}

const listeners = new Set<() => void>();
export function subscribeScans(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export async function keepScan(projectId: string, versionId: string, scan: StoredScan): Promise<void> {
  await idbPut(await openStudioDb(), "kv", { key: storeKey(projectId, versionId), projectId, value: scan });
  for (const listener of listeners) listener();
}

/** Runs the scan away from the page's thread; in a place without workers (a test), here. */
export async function runScan(input: IntegrityInput, deep: boolean): Promise<IntegrityReport> {
  if (typeof Worker === "undefined") {
    const { scanIntegrity } = await import("./scan");
    return scanIntegrity(input, { deep });
  }
  const worker = new Worker(new URL("./scan.worker.ts", import.meta.url), { type: "module" });
  try {
    return await new Promise<IntegrityReport>((resolve, reject) => {
      worker.onerror = () => reject(new Error("The integrity check's worker failed to start."));
      worker.onmessage = (event: MessageEvent<{ report?: IntegrityReport; error?: string }>) => (event.data.report ? resolve(event.data.report) : reject(new Error(event.data.error ?? "The integrity check failed.")));
      worker.postMessage({ input, deep });
    });
  } finally {
    worker.terminate();
  }
}
