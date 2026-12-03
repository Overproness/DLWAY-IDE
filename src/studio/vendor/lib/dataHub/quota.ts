export interface StorageEstimate {
  usageBytes: number;
  quotaBytes: number;
  usagePercent: number;
}

const WARNING_THRESHOLD_PERCENT = 80;

/** Wraps `navigator.storage.estimate()` — the browser's OPFS/localStorage quota accounting. */
export async function getStorageEstimate(): Promise<StorageEstimate | null> {
  if (typeof navigator === "undefined" || !navigator.storage?.estimate) return null;
  const { usage = 0, quota = 0 } = await navigator.storage.estimate();
  return {
    usageBytes: usage,
    quotaBytes: quota,
    usagePercent: quota > 0 ? (usage / quota) * 100 : 0,
  };
}

export function isNearQuota(estimate: StorageEstimate | null): boolean {
  return estimate != null && estimate.usagePercent >= WARNING_THRESHOLD_PERCENT;
}
