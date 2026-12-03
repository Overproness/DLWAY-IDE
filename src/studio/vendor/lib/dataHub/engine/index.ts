// Heavy-import-free entry point — safe to import from anywhere. The actual @duckdb/duckdb-wasm
// dependency is only pulled in once createEngine() is actually called, via a dynamic import.
export type { EngineColumn, EngineHandle, EngineQueryResult } from "./types";
import type { EngineHandle } from "./types";

export async function createEngine(): Promise<EngineHandle> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const mod = await Promise.race([
    import("./duckdb"),
    new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("Loading the data engine timed out. Please retry.")), 30_000); }),
  ]).finally(() => clearTimeout(timer));
  return mod.createEngine();
}

/** Downloads and starts the engine ahead of its first use, so profiling, Transform and dashboards do not wait on the ~36MB engine
 *  when someone clicks. The database instance is shared, so every later createEngine() reuses it. Safe to call repeatedly. */
let warming: Promise<void> | null = null;
export function warmEngine(): Promise<void> {
  if (!warming) warming = createEngine().then((engine) => engine.close()).catch((error) => { warming = null; throw error; });
  return warming;
}

/** True when the browser asks pages to save data (Data Saver) or is on a slow connection, where a download nobody asked for is unwelcome. */
function connectionIsConstrained(): boolean {
  const connection = (typeof navigator !== "undefined" ? (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection : undefined);
  return !!connection && (connection.saveData === true || connection.effectiveType === "slow-2g" || connection.effectiveType === "2g");
}

/** Starts warming the engine once the page is idle, without ever blocking first paint or surfacing an error: a failed warm-up just
 *  means the engine loads on first use, as before. Returns a function that cancels it if it has not started yet. */
export function warmEngineInBackground(): () => void {
  if (typeof window === "undefined" || connectionIsConstrained()) return () => {};
  const start = () => void warmEngine().catch(() => {});
  const idle = (window as Window & { requestIdleCallback?: (cb: () => void, options?: { timeout: number }) => number; cancelIdleCallback?: (handle: number) => void });
  if (idle.requestIdleCallback) {
    const handle = idle.requestIdleCallback(start, { timeout: 4000 });
    return () => idle.cancelIdleCallback?.(handle);
  }
  const timer = setTimeout(start, 1500);
  return () => clearTimeout(timer);
}
