// What the computer is doing, for the Model Builder's Monitor tab. A web page cannot read the computer's CPU or GPU load, so on
// the web this answers null and the tab shows what the browser does report. The desktop app replaces this file
// (src/studio/desktop/overrides/lib/studio/systemUsage.ts) with one that asks DLWAY's own process.

export interface GpuUsage {
  name: string;
  /** 0–100; absent when the driver does not report it. */
  loadPercent?: number;
  memoryUsedBytes?: number;
  memoryTotalBytes?: number;
  /** Where the figures come from, e.g. "nvidia-smi". */
  source?: string;
}

export interface SystemUsage {
  cpuPercent: number;
  cpuCores: number;
  memoryUsedBytes: number;
  memoryTotalBytes: number;
  /** DLWAY and the processes it started. */
  appMemoryBytes?: number;
  appCpuPercent?: number;
  gpus: GpuUsage[];
}

/** Whether this build can read the computer's usage (the desktop app). */
export const systemUsageAvailable = false;

export async function readSystemUsage(): Promise<SystemUsage | null> {
  return null;
}

/** What a browser reports about the machine, for when readSystemUsage cannot say more. All of it is approximate or absent. */
export function browserMachineFacts(): { cpuThreads?: number; deviceMemoryGb?: number; pageHeapUsedBytes?: number; pageHeapLimitBytes?: number } {
  if (typeof navigator === "undefined") return {};
  const nav = navigator as Navigator & { deviceMemory?: number };
  const memory = (typeof performance !== "undefined" ? (performance as Performance & { memory?: { usedJSHeapSize: number; jsHeapSizeLimit: number } }).memory : undefined);
  return {
    cpuThreads: nav.hardwareConcurrency || undefined,
    deviceMemoryGb: typeof nav.deviceMemory === "number" ? nav.deviceMemory : undefined,
    pageHeapUsedBytes: memory?.usedJSHeapSize,
    pageHeapLimitBytes: memory?.jsHeapSizeLimit,
  };
}
