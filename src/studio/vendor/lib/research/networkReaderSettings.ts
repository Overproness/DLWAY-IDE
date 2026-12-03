// A page-reading server on the person's network (OCR plan P4): an institution's own OpenAI-compatible vision server, called by the browser itself. HTTPS only; the address and model are a
// preference of this browser, and a key is held for the browser session only. Page images go to that server and nowhere else.

export interface NetworkReaderSettings {
  /** The server's address, without a trailing /v1. */
  url: string;
  model: string;
}

const KEY = "dlway:research:network-reader";
const SECRET = "dlway:research:network-reader-key";
export const NETWORK_READER_CHANGED = "dlway:networkReaderChanged";

/** The address as it is used: https, no sign-in in it, no query, without a trailing slash or /v1. Null when it is not one. */
export function networkBase(input: string): string | null {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) return null;
  return `${url.origin}${url.pathname.replace(/\/+$/, "").replace(/\/v1$/, "")}`;
}

export function readNetworkReader(): NetworkReaderSettings | null {
  try {
    const stored = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<NetworkReaderSettings> | null;
    const url = stored?.url ? networkBase(stored.url) : null;
    return url && typeof stored?.model === "string" && stored.model ? { url, model: stored.model } : null;
  } catch {
    return null;
  }
}

/** What is stored as text, for useSyncExternalStore. */
export function storedNetworkReader(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

export function writeNetworkReader(settings: NetworkReaderSettings | null): void {
  try {
    if (!settings) {
      localStorage.removeItem(KEY);
      sessionStorage.removeItem(SECRET);
    } else localStorage.setItem(KEY, JSON.stringify(settings));
  } catch {
    // blocked storage: the setting lasts until the page is closed
  }
  if (typeof window !== "undefined") window.dispatchEvent(new Event(NETWORK_READER_CHANGED));
}

export function networkReaderKey(): string {
  try {
    return sessionStorage.getItem(SECRET) ?? "";
  } catch {
    return "";
  }
}

export function setNetworkReaderKey(key: string): void {
  try {
    if (key) sessionStorage.setItem(SECRET, key);
    else sessionStorage.removeItem(SECRET);
  } catch {
    // not kept
  }
}

export function subscribeNetworkReader(listener: () => void): () => void {
  window.addEventListener(NETWORK_READER_CHANGED, listener);
  window.addEventListener("storage", listener);
  return () => {
    window.removeEventListener(NETWORK_READER_CHANGED, listener);
    window.removeEventListener("storage", listener);
  };
}
