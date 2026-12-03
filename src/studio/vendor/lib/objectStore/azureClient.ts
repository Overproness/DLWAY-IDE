// Azure Blob Storage for the browser: list a container and read a blob (all of it or a range). A request is authorised by a SAS — the query string of a SAS link the person pastes — added
// to its address, or by nothing for a public container. Nothing is signed here: the SAS is itself the signature, made in Azure's portal or by `az`, so a page holds no account key
// (§3.2: the account key is full control of the account and is never asked for).
//
// Every request names the service version in `x-ms-version`. Without it a request with no SAS is answered in Azure's 2009 format, which refuses to list a container that holds newer kinds
// of blob ("FeatureVersionMismatch", seen on Azure Open Datasets on 29 Nov 2026). The header makes each request "non-simple", so the browser asks first (a preflight); the CORS rule the
// connection step hands out allows every header for that reason.

import { classifyNetworkFailure, pageThrough, queryString } from "./http";
import { redactText, redactUrl } from "./redact";
import { encodePath } from "./sigv4";
import { ObjectStoreError, isSasSecret, metadataNameOk, type ConnectionTest, type HeadResult, type ListOptions, type ObjectEntry, type ObjectListing, type ObjectStoreConnection, type ObjectStoreRequest, type PutResult } from "./types";

export const AZURE_API_VERSION = "2021-08-06";

type XmlModule = typeof import("fast-xml-parser");
let parser: Promise<InstanceType<XmlModule["XMLParser"]>> | undefined;
// fast-xml-parser is kept out of the first load (scripts/check-bundle-discipline.mjs).
const loadParser = () =>
  (parser ??= import("fast-xml-parser").then(
    ({ XMLParser }) => new XMLParser({ ignoreAttributes: false, attributeNamePrefix: "@_", parseTagValue: false, isArray: (name) => name === "Blob" || name === "BlobPrefix" }),
  ));

/** The storage account's Blob address, without a trailing slash. */
export function accountBase(connection: ObjectStoreConnection): string {
  const base = connection.endpoint?.trim().replace(/\/+$/, "");
  if (!base) throw new ObjectStoreError("other", "This Azure connection has no storage account address (https://<account>.blob.core.windows.net).");
  return base;
}

/** The account name, from its address (`https://<account>.blob.core.windows.net`, or an emulator's `http://127.0.0.1:10000/<account>`). */
export function accountName(connection: ObjectStoreConnection): string {
  try {
    const url = new URL(accountBase(connection));
    const host = /^([^.]+)\.blob\.core\.windows\.net$/i.exec(url.hostname);
    return host ? host[1] : (url.pathname.split("/").filter(Boolean)[0] ?? url.hostname);
  } catch {
    return "";
  }
}

/** A container's or a blob's address, without the SAS. */
export function azureUrl(connection: ObjectStoreConnection, key: string | null, query = ""): string {
  const container = encodeURIComponent(connection.bucket);
  return `${accountBase(connection)}/${container}${key === null ? "" : `/${encodePath(key)}`}${query}`;
}

const withSas = (url: string, sas: string | null) => (sas ? `${url}${url.includes("?") ? "&" : "?"}${sas.replace(/^\?/, "")}` : url);

/** What is wrong with a SAS before anything is sent: it has expired, it is for one blob only, or it lacks the permissions reading needs. Null when nothing is. */
export function sasProblem(sas: string, now = new Date()): string | null {
  const params = new URLSearchParams(sas.replace(/^\?/, ""));
  if (!params.get("sig")) return "That is not a SAS: it has no signature (sig=…). Copy the whole query string of the SAS link, from sv= to the end.";
  const expires = params.get("se");
  if (expires && !Number.isNaN(Date.parse(expires)) && Date.parse(expires) <= now.getTime()) return `This SAS expired on ${new Date(Date.parse(expires)).toUTCString()}. Make a new one.`;
  const starts = params.get("st");
  if (starts && !Number.isNaN(Date.parse(starts)) && Date.parse(starts) > now.getTime() + 5 * 60_000) return `This SAS is not valid until ${new Date(Date.parse(starts)).toUTCString()}.`;
  if (params.get("sr") === "b") return "This SAS is for a single blob, so the container cannot be listed. Make a SAS for the container (or the account) with the Read and List permissions.";
  const permissions = params.get("sp") ?? "";
  const missing = [!permissions.includes("r") && "Read", !permissions.includes("l") && "List"].filter(Boolean);
  if (permissions && missing.length > 0) return `This SAS lacks the ${missing.join(" and ")} permission${missing.length > 1 ? "s" : ""}; reading a container needs Read and List.`;
  return null;
}

async function send(request: ObjectStoreRequest, url: string, headers: Record<string, string> = {}, init: { method?: string; body?: Blob | string } = {}): Promise<Response> {
  const sas = isSasSecret(request.secret) ? request.secret.sas : null;
  const fetchImpl = request.fetchImpl ?? fetch;
  try {
    // no-store: a SAS link is the same address every time, so a browser would otherwise answer a later read (or listing) from its cache with what the blob held before
    // (seen in Edge on 29 Nov 2026: a pull after a change read the old bytes and stopped with "changed")
    return await fetchImpl(withSas(url, sas), { method: init.method ?? "GET", headers: { "x-ms-version": AZURE_API_VERSION, ...headers }, body: init.body, signal: request.signal, cache: "no-store" });
  } catch (error) {
    if (request.signal?.aborted) throw error;
    throw await classifyNetworkFailure(request.connection, url, fetchImpl, error);
  }
}

async function describeFailure(response: Response, doing: string, url: string, anonymous: boolean): Promise<ObjectStoreError> {
  const text = await response.text().catch(() => "");
  const fromBody = /<Code>([^<]*)<\/Code>/.exec(text)?.[1] ?? "";
  const code = fromBody || response.headers.get("x-ms-error-code") || "";
  const message = /<Message>([^<]*)<\/Message>/.exec(text)?.[1]?.split("\n")[0] ?? "";
  const what = redactText(message ? `${code ? `${code}: ` : ""}${message}` : `${response.status} ${response.statusText}`.trim());
  const base = `${doing} failed at ${redactUrl(url)} (${what})`;
  const status = response.status;
  // a request with no SAS to a container that is not public (or not there): Azure will not say which. Azure answers 401 NoAuthenticationInformation (checked 29 Nov 2026); the Azurite
  // emulator answers 403 AuthorizationFailure.
  if (anonymous && (code === "NoAuthenticationInformation" || status === 401 || (status === 403 && code !== "PublicAccessNotPermitted"))) {
    return new ObjectStoreError("forbidden", `${base}. The container is not public (or does not exist): add a SAS.`, status);
  }
  if (code === "AuthenticationFailed" && /expired/i.test(message)) return new ObjectStoreError("auth", `${base}. The SAS has expired; make a new one.`, status);
  if (code === "AuthenticationFailed" && /not valid|before/i.test(message)) return new ObjectStoreError("clock", `${base}. The SAS is not valid yet, or this computer's clock is off.`, status);
  if (code === "AuthenticationFailed" || (code === "AuthorizationFailure" && /authenticate/i.test(message))) return new ObjectStoreError("auth", `${base}. The SAS is not accepted: copy the whole query string of the SAS link again.`, status);
  if (/^Authorization(Permission|ResourceType|Service|Protocol|Source)?Mismatch$|^AuthorizationFailure$/.test(code)) {
    return new ObjectStoreError("forbidden", `${base}. The SAS is accepted but does not allow this: reading needs a container SAS with the Read and List permissions${code === "AuthorizationSourceIPMismatch" ? ", from this computer's address" : ""}.`, status);
  }
  if (code === "PublicAccessNotPermitted") return new ObjectStoreError("forbidden", `${base}. The storage account does not allow reading without a key; use a SAS.`, status);
  if (code === "BlobAlreadyExists" || code === "ConditionNotMet" || status === 412) return new ObjectStoreError("exists", `${base}. There is already a blob with that name, and it was not written over.`, status);
  if (code === "BlobArchived") return new ObjectStoreError("forbidden", `${base}. The blob is in the Archive tier; rehydrate it in Azure first, then read it.`, status);
  if (status === 416 || code === "InvalidRange") return new ObjectStoreError("changed", `${base}. The blob is shorter than when it was listed: it was replaced.`, status);
  if (status === 404 || /NotFound$/.test(code)) {
    // Azure answers a request with no SAS to a private container as if it did not exist, so as not to say that it does
    const hint = anonymous ? " A private container looks like this without a key: add a SAS." : "";
    return new ObjectStoreError("not-found", `${base}.${hint}`, status);
  }
  if (status === 403) return new ObjectStoreError("forbidden", `${base}.`, status);
  return new ObjectStoreError("other", `${base}.`, status);
}

const nameOf = (value: unknown): string => {
  if (typeof value === "string") return value;
  if (value && typeof value === "object") {
    const node = value as { "#text"?: string; "@_Encoded"?: string };
    const text = node["#text"] ?? "";
    if (node["@_Encoded"] === "true") {
      try {
        return decodeURIComponent(text);
      } catch {
        return text;
      }
    }
    return text;
  }
  return "";
};

const isoDate = (text: string | undefined): string | null => {
  if (!text) return null;
  const time = Date.parse(text);
  return Number.isNaN(time) ? null : new Date(time).toISOString();
};

/** One page of a container's listing (List Blobs). A folder marker (an empty blob named like a folder, or one Data Lake marks as a directory) is not a file and is left out. */
export async function listObjects(request: ObjectStoreRequest, options: ListOptions = {}): Promise<ObjectListing> {
  const query = queryString([
    ["restype", "container"],
    ["comp", "list"],
    ["prefix", options.prefix],
    ["delimiter", options.delimiter],
    ["maxresults", options.maxKeys],
    ["marker", options.continuationToken],
    ["include", "metadata"],
  ]);
  const url = azureUrl(request.connection, null, query);
  const response = await send(request, url);
  if (!response.ok) throw await describeFailure(response, "Listing the container", url, !request.secret);
  const text = await response.text();
  type Blob = { Name?: unknown; Properties?: Record<string, string | undefined>; Metadata?: Record<string, string | undefined> };
  let result: { EnumerationResults?: { Blobs?: { Blob?: Blob[]; BlobPrefix?: { Name?: unknown }[] } | string; NextMarker?: string } };
  try {
    result = (await loadParser()).parse(text.replace(/^﻿/, "")) as typeof result;
  } catch {
    throw new ObjectStoreError("other", `${redactUrl(url)} did not answer with a listing. Is the address a storage account's Blob address?`);
  }
  const list = result.EnumerationResults;
  if (!list) throw new ObjectStoreError("other", `${redactUrl(url)} did not answer with a listing. Is the address a storage account's Blob address?`);
  const blobs = typeof list.Blobs === "object" && list.Blobs ? list.Blobs : {};
  const objects: ObjectEntry[] = [];
  for (const blob of blobs.Blob ?? []) {
    const key = nameOf(blob.Name);
    const props = blob.Properties ?? {};
    const size = Number(props["Content-Length"] ?? 0);
    const folder = (key.endsWith("/") && size === 0) || blob.Metadata?.hdi_isfolder === "true" || props.ResourceType === "directory";
    if (!key || folder) continue;
    const tier = props.AccessTier;
    objects.push({ key, size, etag: props.Etag ? props.Etag.replace(/"/g, "") : null, lastModified: isoDate(props["Last-Modified"]), ...(tier ? { storageClass: tier } : {}) });
  }
  const folders = (blobs.BlobPrefix ?? []).map((p) => nameOf(p.Name)).filter(Boolean);
  const next = typeof list.NextMarker === "string" && list.NextMarker ? list.NextMarker : null;
  return { folders, objects, nextToken: next };
}

export async function listAll(request: ObjectStoreRequest, prefix: string, options: { limit?: number; onPage?: (count: number) => void } = {}): Promise<{ objects: ObjectEntry[]; truncated: boolean }> {
  return pageThrough((token) => listObjects(request, { prefix, continuationToken: token, maxKeys: 5000 }), options);
}

/** Opens a blob for reading, all of it or a byte range; the answer comes back with its body unread. */
export async function openObject(request: ObjectStoreRequest, key: string, options: { range?: { start: number; end: number } } = {}): Promise<Response> {
  const url = azureUrl(request.connection, key);
  const response = await send(request, url, options.range ? { range: `bytes=${options.range.start}-${options.range.end}` } : {});
  if (!response.ok) throw await describeFailure(response, `Reading ${key}`, url, !request.secret);
  return response;
}

/** A link a reader can be handed (DuckDB, for query in place): the blob's address with the SAS. It is a key until the SAS expires, so it is never stored or shown. */
export function objectLink(request: ObjectStoreRequest, key: string): string {
  return withSas(azureUrl(request.connection, key), isSasSecret(request.secret) ? request.secret.sas : null);
}

/** Tries a connection for reading: the SAS is looked at first (an expired one is named without asking Azure), then the container is asked for one name. */
export async function testRead(request: ObjectStoreRequest, options: { prefix?: string } = {}): Promise<ConnectionTest> {
  if (isSasSecret(request.secret)) {
    const problem = sasProblem(request.secret.sas, request.now?.() ?? new Date());
    if (problem) return { ok: false, kind: /expired/.test(problem) ? "auth" : /until/.test(problem) ? "clock" : "forbidden", detail: problem };
  }
  try {
    await listObjects(request, { maxKeys: 1, delimiter: "/", prefix: options.prefix });
    return { ok: true, detail: `Reached the container ${request.connection.bucket}${request.secret ? ", and the SAS may list it" : ", which answers without a key"}.` };
  } catch (error) {
    if (error instanceof ObjectStoreError) return { ok: false, kind: error.kind, detail: error.message };
    throw error;
  }
}

// ── writing ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** A blob up to this size is sent in one request (Put Blob); bigger is sent in blocks and committed (Put Block, Put Block List). */
export const AZURE_SINGLE_PUT_MAX_BYTES = 64 * 1024 * 1024;
const BLOCK_BYTES = 16 * 1024 * 1024;

/** Whether a blob is there, and how big. Null when it is not. */
export async function headObject(request: ObjectStoreRequest, key: string): Promise<HeadResult | null> {
  const url = azureUrl(request.connection, key);
  const response = await send(request, url, {}, { method: "HEAD" });
  if (response.status === 404) return null;
  if (!response.ok) throw await describeFailure(response, `Looking for ${key}`, url, !request.secret);
  const metadata: Record<string, string> = {};
  // Azure's metadata names cannot hold a hyphen, so this app writes them with underscores (dlway_write) and reads them back with hyphens
  response.headers.forEach((value, name) => {
    const m = /^x-ms-meta-(.+)$/i.exec(name);
    if (m) metadata[m[1].toLowerCase().replace(/_/g, "-")] = value;
  });
  return { size: Number(response.headers.get("content-length") ?? 0), etag: response.headers.get("etag")?.replace(/"/g, "") ?? null, lastModified: response.headers.get("last-modified"), metadata };
}

const metadataHeaders = (metadata: Record<string, string> | undefined): Record<string, string> =>
  Object.fromEntries(Object.entries(metadata ?? {}).filter(([name]) => metadataNameOk(name)).map(([name, value]) => [`x-ms-meta-${name.replace(/-/g, "_")}`, value]));

/** Puts a blob: in one request, or in blocks committed together. `createOnly` makes Azure refuse it when a blob of that name is already there (If-None-Match: *). The SAS needs Create and Write. */
export async function putObject(request: ObjectStoreRequest, key: string, body: Blob, options: { contentType?: string; onProgress?: (sent: number, total: number) => void; createOnly?: boolean; metadata?: Record<string, string> } = {}): Promise<PutResult> {
  const url = azureUrl(request.connection, key);
  const contentType = options.contentType || body.type || "application/octet-stream";
  const condition: Record<string, string> = options.createOnly ? { "if-none-match": "*" } : {};
  if (body.size <= AZURE_SINGLE_PUT_MAX_BYTES) {
    const response = await send(request, url, { "x-ms-blob-type": "BlockBlob", "content-type": contentType, ...condition, ...metadataHeaders(options.metadata) }, { method: "PUT", body });
    if (!response.ok) throw await describeFailure(response, `Saving ${key}`, url, !request.secret);
    options.onProgress?.(body.size, body.size);
    return { etag: response.headers.get("etag")?.replace(/"/g, "") ?? null, size: body.size, parts: 1 };
  }
  // blocks: ids of one length (Azure wants that), base64 of a counter
  const ids: string[] = [];
  for (let start = 0, n = 0; start < body.size; start += BLOCK_BYTES, n++) {
    const id = btoa(`block-${String(n).padStart(6, "0")}`);
    const part = body.slice(start, Math.min(start + BLOCK_BYTES, body.size));
    let done = false;
    for (let attempt = 1; !done; attempt++) {
      const response = await send(request, `${url}?comp=block&blockid=${encodeURIComponent(id)}`, {}, { method: "PUT", body: part });
      if (response.ok) done = true;
      else if (response.status < 500 || attempt >= 3) throw await describeFailure(response, `Saving block ${n + 1} of ${key}`, url, !request.secret);
    }
    ids.push(id);
    options.onProgress?.(Math.min(start + BLOCK_BYTES, body.size), body.size);
  }
  const list = `<?xml version="1.0" encoding="utf-8"?><BlockList>${ids.map((id) => `<Latest>${id}</Latest>`).join("")}</BlockList>`;
  const committed = await send(request, `${url}?comp=blocklist`, { "content-type": "application/xml", "x-ms-blob-content-type": contentType, ...condition, ...metadataHeaders(options.metadata) }, { method: "PUT", body: list });
  if (!committed.ok) throw await describeFailure(committed, `Finishing ${key}`, url, !request.secret);
  return { etag: committed.headers.get("etag")?.replace(/"/g, "") ?? null, size: body.size, parts: ids.length };
}
