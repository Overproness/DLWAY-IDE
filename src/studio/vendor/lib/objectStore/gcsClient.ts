// Google Cloud Storage's JSON interface for the browser: list a bucket and read an object (all of it or a range), with a pasted access token (`gcloud auth print-access-token`) or none
// for a public bucket. Google lets every site read this interface whatever the bucket's own CORS setting says (checked 29 Nov 2026 on public buckets, preflight included), so a bucket
// the person cannot change still works here. An HMAC key does not work on this interface; it goes through the S3-compatible one (s3Client.ts, Google's endpoint), which does need a rule.

import { classifyNetworkFailure, pageThrough, queryString } from "./http";
import { redactText, redactUrl } from "./redact";
import { ObjectStoreError, isTokenSecret, metadataNameOk, type ConnectionTest, type HeadResult, type ListOptions, type ObjectEntry, type ObjectListing, type ObjectStoreConnection, type ObjectStoreRequest, type PutResult } from "./types";

export const GOOGLE_API = "https://storage.googleapis.com";

/** Google's address, or a stand-in's (a test server) when the connection names one. */
const apiBase = (connection: ObjectStoreConnection) => (connection.endpoint?.trim() || GOOGLE_API).replace(/\/+$/, "");

export function gcsListUrl(connection: ObjectStoreConnection, query = ""): string {
  return `${apiBase(connection)}/storage/v1/b/${encodeURIComponent(connection.bucket)}/o${query}`;
}

/** The download address of one object (`alt=media`): ranged reads, and CORS from Google whatever the bucket says. */
export function gcsMediaUrl(connection: ObjectStoreConnection, key: string): string {
  return `${apiBase(connection)}/download/storage/v1/b/${encodeURIComponent(connection.bucket)}/o/${encodeURIComponent(key)}?alt=media`;
}

/** How long a token from gcloud is good for; after this the screen asks for a new one before sending anything. */
export const TOKEN_LIFETIME_MS = 60 * 60 * 1000;

async function send(request: ObjectStoreRequest, url: string, headers: Record<string, string> = {}, init: { method?: string; body?: Blob } = {}): Promise<Response> {
  const fetchImpl = request.fetchImpl ?? fetch;
  const auth: Record<string, string> = isTokenSecret(request.secret) ? { authorization: `Bearer ${request.secret.token}` } : {};
  try {
    // no-store: the download address is the same every time, so a browser would otherwise answer a later read from its cache with what the object held before
    return await fetchImpl(url, { method: init.method ?? "GET", headers: { ...auth, ...headers }, body: init.body, signal: request.signal, cache: "no-store" });
  } catch (error) {
    if (request.signal?.aborted) throw error;
    throw await classifyNetworkFailure(request.connection, url, fetchImpl, error);
  }
}

async function describeFailure(response: Response, doing: string, url: string, anonymous: boolean): Promise<ObjectStoreError> {
  const text = await response.text().catch(() => "");
  let message = "";
  try {
    const body = JSON.parse(text) as { error?: { message?: string } };
    message = body.error?.message ?? "";
  } catch {
    message = text.slice(0, 200);
  }
  const what = redactText(message || `${response.status} ${response.statusText}`.trim());
  const base = `${doing} failed at ${redactUrl(url)} (${what})`;
  const status = response.status;
  if (/requester pays|user project/i.test(message)) {
    return new ObjectStoreError("forbidden", `${base}. This is a requester-pays bucket: whoever reads it pays for the transfer, and DLWAY does not bill a project for you. Download it with gcloud (which names your project) and drop the folder here.`, status);
  }
  if ((status === 401 || status === 403) && anonymous) return new ObjectStoreError("forbidden", `${base}. The bucket is not public; choose “Access token” and paste a token from an account that may read it.`, status);
  if (status === 401) return new ObjectStoreError("auth", `${base}. The access token is not accepted: it has probably expired (they last about an hour). Run gcloud auth print-access-token again and paste the new one.`, status);
  if (status === 403) return new ObjectStoreError("forbidden", `${base}. The account the token belongs to needs the Storage Object Viewer role on this bucket.`, status);
  if (status === 404) return new ObjectStoreError("not-found", `${base}.`, status);
  if (status === 412) return new ObjectStoreError("exists", `${base}. There is already an object with that name, and it was not written over.`, status);
  if (status === 416) return new ObjectStoreError("changed", `${base}. The object is shorter than when it was listed: it was replaced.`, status);
  return new ObjectStoreError("other", `${base}.`, status);
}

/** One page of a bucket's listing. A folder marker (an empty object whose name ends in "/") is not a file and is left out. */
export async function listObjects(request: ObjectStoreRequest, options: ListOptions = {}): Promise<ObjectListing> {
  const query = queryString([
    ["prefix", options.prefix],
    ["delimiter", options.delimiter],
    ["maxResults", options.maxKeys],
    ["pageToken", options.continuationToken],
    ["fields", "items(name,size,etag,updated,storageClass,generation),prefixes,nextPageToken"],
  ]);
  const url = gcsListUrl(request.connection, query);
  const response = await send(request, url);
  if (!response.ok) throw await describeFailure(response, "Listing the bucket", url, !request.secret);
  let body: { items?: { name?: string; size?: string; etag?: string; updated?: string; storageClass?: string }[]; prefixes?: string[]; nextPageToken?: string };
  try {
    body = (await response.json()) as typeof body;
  } catch {
    throw new ObjectStoreError("other", `${redactUrl(url)} did not answer with a listing.`);
  }
  const objects: ObjectEntry[] = [];
  for (const item of body.items ?? []) {
    if (!item.name) continue;
    const size = Number(item.size ?? 0);
    if (item.name.endsWith("/") && size === 0) continue;
    objects.push({ key: item.name, size, etag: item.etag ?? null, lastModified: item.updated ?? null, ...(item.storageClass ? { storageClass: item.storageClass } : {}) });
  }
  return { folders: body.prefixes ?? [], objects, nextToken: body.nextPageToken ?? null };
}

export async function listAll(request: ObjectStoreRequest, prefix: string, options: { limit?: number; onPage?: (count: number) => void } = {}): Promise<{ objects: ObjectEntry[]; truncated: boolean }> {
  return pageThrough((token) => listObjects(request, { prefix, continuationToken: token, maxKeys: 1000 }), options);
}

/** Opens an object for reading, all of it or a byte range; the answer comes back with its body unread. */
export async function openObject(request: ObjectStoreRequest, key: string, options: { range?: { start: number; end: number } } = {}): Promise<Response> {
  const url = gcsMediaUrl(request.connection, key);
  const response = await send(request, url, options.range ? { range: `bytes=${options.range.start}-${options.range.end}` } : {});
  if (!response.ok) throw await describeFailure(response, `Reading ${key}`, url, !request.secret);
  return response;
}

/**
 * A link a reader can be handed (DuckDB, for query in place): the download address, with the token as Google's `access_token` parameter when there is one (a reader that cannot send a
 * header can still be let in; Google refuses a wrong one with 401, checked 29 Nov 2026). It is a key until the token expires, so it is never stored or shown.
 */
export function objectLink(request: ObjectStoreRequest, key: string): string {
  const url = gcsMediaUrl(request.connection, key);
  return isTokenSecret(request.secret) ? `${url}&access_token=${encodeURIComponent(request.secret.token)}` : url;
}

/** Whether a pasted token is past the hour a gcloud token lasts. */
export function tokenLikelyExpired(givenAt: number, now = Date.now()): boolean {
  return now - givenAt > TOKEN_LIFETIME_MS;
}

/** Tries a connection for reading: asks the bucket for one name. */
export async function testRead(request: ObjectStoreRequest, options: { prefix?: string } = {}): Promise<ConnectionTest> {
  try {
    await listObjects(request, { maxKeys: 1, delimiter: "/", prefix: options.prefix });
    return { ok: true, detail: `Reached ${request.connection.bucket}${request.secret ? ", and the token may look inside it" : ", which answers without a key"}.` };
  } catch (error) {
    if (error instanceof ObjectStoreError) return { ok: false, kind: error.kind, detail: error.message };
    throw error;
  }
}

// ── writing ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** An object up to this size is sent in one request (a media upload); bigger in a resumable upload, in parts. */
export const GCS_SINGLE_PUT_MAX_BYTES = 64 * 1024 * 1024;
/** A resumable upload's parts must be a multiple of 256 KiB. */
const CHUNK_BYTES = 16 * 1024 * 1024;

const uploadUrl = (connection: ObjectStoreConnection, query: string) => `${apiBase(connection)}/upload/storage/v1/b/${encodeURIComponent(connection.bucket)}/o${query}`;

/** Whether an object is there, and how big. Null when it is not. */
export async function headObject(request: ObjectStoreRequest, key: string): Promise<HeadResult | null> {
  const url = `${apiBase(request.connection)}/storage/v1/b/${encodeURIComponent(request.connection.bucket)}/o/${encodeURIComponent(key)}?fields=size,etag,updated,metadata`;
  const response = await send(request, url);
  if (response.status === 404) return null;
  if (!response.ok) throw await describeFailure(response, `Looking for ${key}`, url, !request.secret);
  const body = (await response.json()) as { size?: string; etag?: string; updated?: string; metadata?: Record<string, string> };
  return { size: Number(body.size ?? 0), etag: body.etag ?? null, lastModified: body.updated ?? null, metadata: body.metadata ?? {} };
}

/**
 * Puts an object, with the token (a public bucket cannot be written to). `createOnly` asks Google to refuse it when an object of that name is there (ifGenerationMatch=0). A big object
 * goes in a resumable upload; its session is named by the upload id Google sends in X-GUploader-UploadID, a header Google lets the page read (its Location is not).
 */
export async function putObject(request: ObjectStoreRequest, key: string, body: Blob, options: { contentType?: string; onProgress?: (sent: number, total: number) => void; createOnly?: boolean; metadata?: Record<string, string> } = {}): Promise<PutResult> {
  if (!isTokenSecret(request.secret)) throw new ObjectStoreError("forbidden", "Writing to Google Cloud Storage needs an access token; a public bucket cannot be written to without one.");
  const contentType = options.contentType || body.type || "application/octet-stream";
  const condition = options.createOnly ? "&ifGenerationMatch=0" : "";
  const name = `&name=${encodeURIComponent(key)}`;
  const metadata = Object.fromEntries(Object.entries(options.metadata ?? {}).filter(([n]) => metadataNameOk(n)));
  const resource = JSON.stringify({ name: key, contentType, ...(Object.keys(metadata).length ? { metadata } : {}) });
  if (body.size <= GCS_SINGLE_PUT_MAX_BYTES) {
    // a multipart upload: the object's description (its metadata) and its bytes in one request
    const boundary = `dlway-${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
    const multipart = new Blob([`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${resource}\r\n--${boundary}\r\nContent-Type: ${contentType}\r\n\r\n`, body, `\r\n--${boundary}--\r\n`]);
    const url = uploadUrl(request.connection, `?uploadType=multipart${condition}`);
    const response = await send(request, url, { "content-type": `multipart/related; boundary=${boundary}` }, { method: "POST", body: multipart });
    if (!response.ok) throw await describeFailure(response, `Saving ${key}`, url, false);
    const saved = (await response.json().catch(() => ({}))) as { etag?: string };
    options.onProgress?.(body.size, body.size);
    return { etag: saved.etag ?? null, size: body.size, parts: 1 };
  }
  const start = uploadUrl(request.connection, `?uploadType=resumable${name}${condition}`);
  const opened = await send(request, start, { "x-upload-content-type": contentType, "x-upload-content-length": String(body.size), "content-type": "application/json; charset=UTF-8" }, { method: "POST", body: new Blob([resource], { type: "application/json" }) });
  if (!opened.ok) throw await describeFailure(opened, `Starting the upload of ${key}`, start, false);
  const uploadId = opened.headers.get("x-guploader-uploadid");
  if (!uploadId) throw new ObjectStoreError("other", `Google did not give an upload id for ${key}.`);
  const session = uploadUrl(request.connection, `?uploadType=resumable&upload_id=${encodeURIComponent(uploadId)}`);
  let parts = 0;
  let etag: string | null = null;
  for (let from = 0; from < body.size; from += CHUNK_BYTES) {
    const to = Math.min(from + CHUNK_BYTES, body.size) - 1;
    const response = await send(request, session, { "content-range": `bytes ${from}-${to}/${body.size}` }, { method: "PUT", body: body.slice(from, to + 1) });
    parts++;
    // 308 is "keep going"; the last part is answered with the object
    if (response.status !== 308 && !response.ok) throw await describeFailure(response, `Saving part ${parts} of ${key}`, session, false);
    if (response.ok) etag = ((await response.json().catch(() => ({}))) as { etag?: string }).etag ?? null;
    options.onProgress?.(to + 1, body.size);
  }
  return { etag, size: body.size, parts };
}
