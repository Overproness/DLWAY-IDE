// A full disk, in words a person can act on. Browsers word it "The quota has been exceeded." — true, but it names no cure, and it is the one
// failure every write to browser storage can hit. The error keeps its standard name, so anything that recognises it still does.

export const STORAGE_FULL_MESSAGE = "This browser has run out of storage space, so nothing could be saved. Free some space, remove old dataset versions, models or run history, and try again.";

/** A write the browser refused for lack of room: the standard name, Firefox's own, or the legacy code 22. */
export function isStorageFullError(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const { name, code } = err as { name?: unknown; code?: unknown };
  return name === "QuotaExceededError" || name === "NS_ERROR_DOM_QUOTA_REACHED" || (code === 22 && typeof name === "string" && /quota/i.test(name));
}

/** The error to throw for a failed write: the same one, unless it was the disk being full, which becomes the plain explanation. */
export function asStorageFullError(err: unknown): unknown {
  if (!isStorageFullError(err)) return err;
  return Object.assign(new DOMException(STORAGE_FULL_MESSAGE, "QuotaExceededError"), { cause: err });
}
