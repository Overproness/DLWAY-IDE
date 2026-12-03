// What every store client shares about the network itself: telling a blocked answer (CORS) from a store that cannot be reached, and saying so without an address's query string.

import { redactText, redactUrl } from "./redact";
import { ObjectStoreError, type ObjectStoreConnection } from "./types";

/** This site's address, for telling a person what to allow; empty where there is no page. */
export function siteOrigin(): string {
  try {
    return typeof window !== "undefined" ? window.location.origin : "";
  } catch {
    return "";
  }
}

/**
 * The browser says only "failed to fetch" for a blocked answer and for an unreachable store alike. Reaching the address without reading the answer (a `no-cors` request, whose answer the
 * page may not see but whose arrival it does) tells them apart.
 */
export async function classifyNetworkFailure(connection: ObjectStoreConnection, url: string, fetchImpl: typeof fetch, original: unknown): Promise<ObjectStoreError> {
  const shown = redactUrl(url);
  let reached = false;
  try {
    await fetchImpl(new URL(url).origin, { method: "GET", mode: "no-cors" });
    reached = true;
  } catch {
    reached = false;
  }
  if (reached) {
    const methods = connection.allowWrites ? "GET, PUT, HEAD, POST and DELETE" : "GET and HEAD";
    const what = connection.provider === "azure" ? "The storage account has to allow this site (its Blob service's CORS setting" : "The bucket has to allow this site (its CORS setting";
    const region = connection.provider === "s3" && !connection.endpoint ? " On Amazon S3 a wrong region looks the same, so check that too." : "";
    return new ObjectStoreError("cors", `The browser would not let this page read the answer from ${shown}. ${what} names ${siteOrigin() || "this site"} and the methods ${methods}). The store itself was reached.${region}`);
  }
  return new ObjectStoreError("network", `Could not reach ${shown}: ${redactText(original instanceof Error ? original.message : String(original))}`);
}

/** Builds a query string from pairs, leaving out the empty ones. `encode` is the provider's own escaping. */
export function queryString(pairs: [string, string | number | undefined][], encode: (text: string) => string = encodeURIComponent): string {
  const parts = pairs.filter((pair): pair is [string, string | number] => pair[1] !== undefined && pair[1] !== "").map(([name, value]) => `${encode(name)}=${encode(String(value))}`);
  return parts.length ? `?${parts.join("&")}` : "";
}

/** Waits for every page of a listing, stopping at `limit` and saying so. */
export async function pageThrough<Entry>(
  next: (token: string | undefined) => Promise<{ objects: Entry[]; nextToken: string | null }>,
  options: { limit?: number; onPage?: (count: number) => void } = {},
): Promise<{ objects: Entry[]; truncated: boolean }> {
  const limit = options.limit ?? 100_000;
  const objects: Entry[] = [];
  let token: string | undefined;
  for (;;) {
    const page = await next(token);
    for (const entry of page.objects) {
      if (objects.length >= limit) return { objects, truncated: true };
      objects.push(entry);
    }
    options.onPage?.(objects.length);
    if (!page.nextToken) return { objects, truncated: false };
    token = page.nextToken;
  }
}
