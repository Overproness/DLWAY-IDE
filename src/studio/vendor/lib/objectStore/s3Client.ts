// An S3-compatible client for the browser: list a bucket, read an object (all of it or a range), put a file (in one request, or in parts when it is big), ask whether one is there and how
// big, and try a connection. Every request is signed on this device (sigv4.ts) and goes straight to the bucket — nothing passes through DLWAY's server. Keys are never put in an error
// message or a log line: a request address is shown without its query string, and the secret is not shown at all (redact.ts).
//
// Reads are made with signed links (`presignUrl`): the signature is in the address, so a GET carries no header of its own and is a "simple" cross-site request that needs no preflight. Writes
// are signed with headers, as a body has to be. A public bucket is read with no key at all.
//
// No SDK: the surface used here is a handful of requests, and a dependency would be a way for a key to leave in a place nobody reads.

import { classifyNetworkFailure, pageThrough, queryString } from "./http";
import { redactText, redactUrl } from "./redact";
import { encodePath, encodeRfc3986, presignUrl, sha256Hex, signRequest } from "./sigv4";
import { ObjectStoreError, isS3Secret, metadataNameOk, type ConnectionTest, type HeadResult, type ListOptions, type ObjectEntry, type ObjectListing, type ObjectStoreConnection, type ObjectStoreRequest, type PutResult } from "./types";

/** A file up to this size is sent in one request; bigger is sent in parts. */
export const SINGLE_PUT_MAX_BYTES = 64 * 1024 * 1024;
/** Each part of a big file (S3 wants at least 5 MiB for all but the last). */
export const PART_BYTES = 16 * 1024 * 1024;
/** A part that failed for a reason that may pass is tried again this many times. */
const PART_ATTEMPTS = 3;

// fast-xml-parser is one of the heavy parsers kept out of the first load (scripts/check-bundle-discipline.mjs): it is fetched the first time a bucket answers.
type XmlModule = typeof import("fast-xml-parser");
interface Parsers {
  /** Errors and the replies to starting and finishing an upload. */
  xml: InstanceType<XmlModule["XMLParser"]>;
  /** A listing: the parts that repeat are always lists, even when there is one. */
  listXml: InstanceType<XmlModule["XMLParser"]>;
}
let parsers: Promise<Parsers> | undefined;
const loadParsers = (): Promise<Parsers> =>
  (parsers ??= import("fast-xml-parser").then(({ XMLParser }) => ({
    xml: new XMLParser({ ignoreAttributes: true, parseTagValue: false }),
    listXml: new XMLParser({ ignoreAttributes: true, parseTagValue: false, isArray: (name) => name === "Contents" || name === "CommonPrefixes" }),
  })));

/** Only an https address, or http on this computer: a key signs what it sends, but the file itself would cross the network in the clear. */
export function checkEndpoint(endpoint: string): string | null {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return "The store's address isn't a web address (for example https://s3.example.com).";
  }
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) return "The store's address must start with https:// (http:// is only allowed for a store on this computer).";
  if (url.username || url.password) return "Leave the user name and password out of the address: they are the access key, entered apart.";
  return null;
}

/** The address of an object, its key encoded once. */
export function objectUrl(connection: ObjectStoreConnection, key: string | null, query = ""): string {
  const path = key === null ? "" : encodePath(key);
  const endpoint = connection.endpoint?.trim();
  if (!endpoint) {
    // Amazon S3: the bucket is part of the host name, unless its name has dots (which breaks the certificate) or path style was asked for.
    const host = `s3.${connection.region}.amazonaws.com`;
    if (connection.pathStyle || connection.bucket.includes(".")) return `https://${host}/${encodeURIComponent(connection.bucket)}/${path}${query}`;
    return `https://${connection.bucket}.${host}/${path}${query}`;
  }
  const base = endpoint.replace(/\/+$/, "");
  return `${base}/${encodeURIComponent(connection.bucket)}/${path}${query}`;
}

/** An address with the query string (which can carry an upload id, and in a signed link the signature) and anything after it left off, for a message. */
export const redact = redactUrl;

interface Sent {
  response: Response;
  text: string;
}

interface SendInit {
  query?: string;
  body?: Blob | Uint8Array | string;
  headers?: Record<string, string>;
  payloadHash: string;
  /** Sign by a link instead of by headers: for a GET or HEAD, which then needs no preflight. */
  presign?: boolean;
  /** Leave the body of a good answer unread, for the caller to stream. */
  stream?: boolean;
}

async function send(request: ObjectStoreRequest, method: string, key: string | null, init: SendInit): Promise<Sent> {
  const { connection } = request;
  const secret = isS3Secret(request.secret) ? request.secret : null;
  const url = objectUrl(connection, key, init.query ?? "");
  const fetchImpl = request.fetchImpl ?? fetch;
  let target = url;
  let headers: Record<string, string> | undefined = init.headers;
  if (secret && init.presign) {
    target = await presignUrl({ method: method as "GET" | "HEAD", url, region: connection.region, credentials: secret, now: request.now?.() });
  } else if (secret) {
    headers = (await signRequest({ method, url, headers: init.headers, payloadHash: init.payloadHash, region: connection.region, credentials: secret, now: request.now?.() })).headers;
  }
  let response: Response;
  try {
    // no-store: a public object's address is the same every time (a signed one changes with the clock), and a cached answer would be the object as it was
    response = await fetchImpl(target, { method, headers, body: init.body as BodyInit | undefined, signal: request.signal, cache: "no-store" });
  } catch (error) {
    if (request.signal?.aborted) throw error;
    throw await classifyNetworkFailure(connection, url, fetchImpl, error);
  }
  const text = method === "HEAD" || (init.stream && response.ok) ? "" : await response.text().catch(() => "");
  return { response, text };
}

async function describeFailure(response: Response, text: string, doing: string, url: string): Promise<ObjectStoreError> {
  const { xml } = await loadParsers();
  const parsed = (() => {
    try {
      return (xml.parse(text) as { Error?: { Code?: string; Message?: string; Region?: string } }).Error;
    } catch {
      return undefined;
    }
  })();
  const code = parsed?.Code ?? "";
  const what = redactText(parsed?.Message ? `${code ? `${code}: ` : ""}${parsed.Message}` : `${response.status} ${response.statusText}`.trim());
  const base = `${doing} failed at ${redact(url)} (${what})`;
  if (code === "RequestTimeTooSkewed" || (code === "AccessDenied" && /request has expired|not yet valid/i.test(parsed?.Message ?? ""))) {
    return new ObjectStoreError("clock", `${base}. This computer's clock is too far from the store's (a signature is good for a few minutes); set it right and try again.`, response.status);
  }
  // A key signs for one region. The store says which it is in, so the form can offer it instead of leaving the person to look it up.
  const realRegion = parsed?.Region ?? response.headers.get("x-amz-bucket-region") ?? undefined;
  if ((code === "AuthorizationHeaderMalformed" || code === "AuthorizationQueryParametersError" || code === "PermanentRedirect" || response.status === 301) && realRegion) {
    return new ObjectStoreError("auth", `${base}. The bucket is in the region ${realRegion}; set that region on the connection.`, response.status, { region: realRegion });
  }
  if (code === "SignatureDoesNotMatch" || code === "InvalidAccessKeyId" || code === "InvalidToken" || code === "ExpiredToken" || response.status === 401) {
    return new ObjectStoreError("auth", `${base}. The access key or its secret is not accepted (check the region too: a key signs for one).`, response.status);
  }
  if (response.status === 412 || code === "PreconditionFailed") return new ObjectStoreError("exists", `${base}. There is already a file with that name, and it was not written over.`, response.status);
  if (response.status === 416 || code === "InvalidRange") return new ObjectStoreError("changed", `${base}. The object is shorter than when it was listed: it was replaced in the bucket.`, response.status);
  // an object encrypted with a key its owner keeps (SSE-C): it cannot be read without that key, which DLWAY does not ask for
  if ((code === "InvalidRequest" || response.status === 400) && /server side encryption|customer[- ]provided|SSE-C/i.test(parsed?.Message ?? "")) {
    return new ObjectStoreError("forbidden", `${base}. The object is encrypted with a key its owner keeps (SSE-C), which DLWAY does not take. Download it with the AWS CLI (--sse-c and the key) and drop it here.`, response.status);
  }
  // GetObject on an object in an archive class that has not been restored (the listing marks these, and the picker leaves them out)
  if (code === "InvalidObjectState") return new ObjectStoreError("forbidden", `${base}. The object is in an archive storage class (Glacier); restore it in the bucket first, then read it.`, response.status);
  if (code === "AccessDenied" || response.status === 403) {
    return new ObjectStoreError("forbidden", `${base}. The key is known, but may not do this. (A requester-pays bucket, where the reader pays for the transfer, answers the same way; those are not supported.)`, response.status);
  }
  if (code === "NoSuchBucket" || code === "NoSuchKey" || response.status === 404) return new ObjectStoreError("not-found", `${base}.`, response.status);
  return new ObjectStoreError("other", `${base}.`, response.status);
}

async function expectOk(request: ObjectStoreRequest, method: string, key: string | null, doing: string, init: SendInit): Promise<Sent> {
  const sent = await send(request, method, key, init);
  if (!sent.response.ok) throw await describeFailure(sent.response, sent.text, doing, objectUrl(request.connection, key, init.query ?? ""));
  return sent;
}

const etagOf = (response: Response) => response.headers.get("etag")?.replace(/^W\//, "").replace(/"/g, "") ?? null;

/** Whether a file is there, and how big. Null when it is not. */
export async function headObject(request: ObjectStoreRequest, key: string): Promise<HeadResult | null> {
  const sent = await send(request, "HEAD", key, { payloadHash: await sha256Hex("") });
  if (sent.response.status === 404) return null;
  if (!sent.response.ok) {
    // A refused HEAD has no body to say why (a wrong key and a key that may not look are both a bare 403); the same question as a GET of one byte does.
    if (sent.response.status === 401 || sent.response.status === 403) {
      const why = await send(request, "GET", key, { payloadHash: await sha256Hex(""), headers: { range: "bytes=0-0" } });
      if (!why.response.ok && why.response.status !== 416) throw await describeFailure(why.response, why.text, `Looking for ${key}`, objectUrl(request.connection, key));
    }
    throw await describeFailure(sent.response, sent.text, `Looking for ${key}`, objectUrl(request.connection, key));
  }
  return { size: Number(sent.response.headers.get("content-length") ?? 0), etag: etagOf(sent.response), lastModified: sent.response.headers.get("last-modified"), metadata: metadataOf(sent.response) };
}

/** An object's metadata as S3 sends it (x-amz-meta-…; Google's XML interface answers x-goog-meta-…), by bare name. */
function metadataOf(response: Response): Record<string, string> {
  const out: Record<string, string> = {};
  response.headers.forEach((value, name) => {
    const m = /^x-(?:amz|goog)-meta-(.+)$/i.exec(name);
    if (m) out[m[1].toLowerCase()] = value;
  });
  return out;
}

/** Metadata as request headers; only names this app writes, so nothing odd is signed. */
function metadataHeaders(metadata: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(metadata ?? {})) if (metadataNameOk(name)) out[`x-amz-meta-${name}`] = value;
  return out;
}

/**
 * `If-None-Match: *` makes a put "create only": the store refuses it (412) when the key is already there, so a file is never written over by accident, even by two writers at once.
 * Amazon S3 and Cloudflare R2 honour it; a store that ignores it is still protected by the check made before writing (write.ts).
 */
const createOnlyHeaders = (createOnly: boolean | undefined): Record<string, string> => (createOnly ? { "if-none-match": "*" } : {});

/** Puts a file in one request. */
async function putOnce(request: ObjectStoreRequest, key: string, body: Blob, contentType: string, createOnly?: boolean, metadata?: Record<string, string>): Promise<PutResult> {
  const bytes = new Uint8Array(await body.arrayBuffer());
  const sent = await expectOk(request, "PUT", key, `Saving ${key}`, { body: bytes, payloadHash: await sha256Hex(bytes), headers: { "content-type": contentType, ...createOnlyHeaders(createOnly), ...metadataHeaders(metadata) } });
  return { etag: etagOf(sent.response), size: body.size, parts: 1 };
}

/** Puts a big file in parts, so a dropped connection costs one part, not the file; a failure takes the half-made upload down. */
async function putInParts(request: ObjectStoreRequest, key: string, body: Blob, contentType: string, onProgress?: (sent: number, total: number) => void, createOnly?: boolean, metadata?: Record<string, string>): Promise<PutResult> {
  const created = await expectOk(request, "POST", key, `Starting the upload of ${key}`, { query: "?uploads=", payloadHash: await sha256Hex(""), headers: { "content-type": contentType, ...metadataHeaders(metadata) } });
  const { xml } = await loadParsers();
  const uploadId = (xml.parse(created.text) as { InitiateMultipartUploadResult?: { UploadId?: string } }).InitiateMultipartUploadResult?.UploadId;
  if (!uploadId) throw new ObjectStoreError("other", `The store did not give an upload id for ${key}.`);
  const parts: { number: number; etag: string }[] = [];
  try {
    for (let start = 0, number = 1; start < body.size; start += PART_BYTES, number++) {
      const bytes = new Uint8Array(await body.slice(start, Math.min(start + PART_BYTES, body.size)).arrayBuffer());
      const hash = await sha256Hex(bytes);
      let etag: string | null = null;
      for (let attempt = 1; ; attempt++) {
        try {
          const sent = await expectOk(request, "PUT", key, `Saving part ${number} of ${key}`, { query: `?partNumber=${number}&uploadId=${encodeURIComponent(uploadId)}`, body: bytes, payloadHash: hash });
          etag = etagOf(sent.response);
          break;
        } catch (error) {
          const passing = error instanceof ObjectStoreError && (error.kind === "network" || (error.status !== undefined && error.status >= 500));
          if (!passing || attempt >= PART_ATTEMPTS || request.signal?.aborted) throw error;
        }
      }
      if (!etag) throw new ObjectStoreError("other", `The store did not give part ${number} of ${key} a tag, so it cannot be put together.`);
      parts.push({ number, etag });
      onProgress?.(Math.min(start + PART_BYTES, body.size), body.size);
    }
    const complete = `<CompleteMultipartUpload>${parts.map((p) => `<Part><PartNumber>${p.number}</PartNumber><ETag>"${p.etag}"</ETag></Part>`).join("")}</CompleteMultipartUpload>`;
    const finished = await expectOk(request, "POST", key, `Finishing ${key}`, { query: `?uploadId=${encodeURIComponent(uploadId)}`, body: complete, payloadHash: await sha256Hex(complete), headers: { "content-type": "application/xml", ...createOnlyHeaders(createOnly) } });
    // S3 can answer 200 and still say, in the body, that putting the parts together failed.
    const failed = (xml.parse(finished.text) as { Error?: { Code?: string; Message?: string } }).Error;
    if (failed) throw new ObjectStoreError("other", `Putting ${key} together failed (${failed.Code ?? "error"}: ${failed.Message ?? ""}).`);
    return { etag: etagOf(finished.response), size: body.size, parts: parts.length };
  } catch (error) {
    await send(request, "DELETE", key, { query: `?uploadId=${encodeURIComponent(uploadId)}`, payloadHash: await sha256Hex("") }).catch(() => undefined);
    throw error;
  }
}

/** Puts a file, in one request or in parts by its size. */
export async function putObject(request: ObjectStoreRequest, key: string, body: Blob, options: { contentType?: string; onProgress?: (sent: number, total: number) => void; createOnly?: boolean; metadata?: Record<string, string> } = {}): Promise<PutResult> {
  const contentType = options.contentType || body.type || "application/octet-stream";
  const result = body.size <= SINGLE_PUT_MAX_BYTES ? await putOnce(request, key, body, contentType, options.createOnly, options.metadata) : await putInParts(request, key, body, contentType, options.onProgress, options.createOnly, options.metadata);
  options.onProgress?.(body.size, body.size);
  return result;
}

/** Deletes an object; one that is not there is not an error. */
export async function deleteObject(request: ObjectStoreRequest, key: string): Promise<void> {
  const sent = await send(request, "DELETE", key, { payloadHash: await sha256Hex("") });
  if (!sent.response.ok && sent.response.status !== 404) throw await describeFailure(sent.response, sent.text, `Deleting ${key}`, objectUrl(request.connection, key));
}

export type { ConnectionTest, ListOptions } from "./types";

/** Tries the connection without changing anything: asks the bucket for one name. A key that may only write is refused this, which is not a fault. */
export async function testConnection(request: ObjectStoreRequest): Promise<ConnectionTest> {
  try {
    await expectOk(request, "GET", null, "Looking at the bucket", { query: "?list-type=2&max-keys=1", payloadHash: await sha256Hex("") });
    return { ok: true, detail: `Reached ${request.connection.bucket}, and the key may look inside it.` };
  } catch (error) {
    if (error instanceof ObjectStoreError) {
      if (error.kind === "forbidden") return { ok: true, detail: "Reached the bucket and the key is accepted, but it may not list what is in it. That is fine for a key that only writes; saving a file will show whether it can." };
      if (error.kind === "cors" && !request.connection.endpoint?.trim()) {
        const region = await findBucketRegion(request);
        if (region) return { ok: false, kind: "auth", detail: `The bucket is in the region ${region}, not ${request.connection.region}. Set that region on the connection.`, hint: { region } };
      }
      return { ok: false, kind: error.kind, detail: error.message };
    }
    throw error;
  }
}

// ── reading ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

const query = (pairs: [string, string | number | undefined][]): string => queryString(pairs, encodeRfc3986);

/** A key as a listing gives it back when asked for `encoding-type=url`: spaces are `+`, everything else is %XX. */
const decodeListed = (text: string): string => {
  try {
    return decodeURIComponent(text.replace(/\+/g, " "));
  } catch {
    return text;
  }
};

const unquote = (etag: string | undefined): string | null => (etag ? etag.replace(/^W\//, "").replace(/"/g, "") : null);

/** One page of a listing (ListObjectsV2). Folder markers (an empty object named like a folder) are not objects and are left out. */
export async function listObjects(request: ObjectStoreRequest, options: ListOptions = {}): Promise<ObjectListing> {
  const q = query([
    ["list-type", 2],
    ["prefix", options.prefix],
    ["delimiter", options.delimiter],
    ["max-keys", options.maxKeys],
    ["continuation-token", options.continuationToken],
    ["encoding-type", "url"],
  ]);
  const sent = await expectOk(request, "GET", null, "Listing the bucket", { query: q, payloadHash: await sha256Hex(""), presign: true });
  let result: {
    ListBucketResult?: {
      Contents?: { Key?: string; Size?: string; ETag?: string; LastModified?: string; StorageClass?: string }[];
      CommonPrefixes?: { Prefix?: string }[];
      IsTruncated?: string;
      NextContinuationToken?: string;
      EncodingType?: string;
    };
  };
  try {
    result = (await loadParsers()).listXml.parse(sent.text) as typeof result;
  } catch {
    throw new ObjectStoreError("other", `${redactUrl(objectUrl(request.connection, null))} did not answer with a listing. Is the address a bucket's S3 address?`);
  }
  const list = result.ListBucketResult;
  if (!list) throw new ObjectStoreError("other", `${redactUrl(objectUrl(request.connection, null))} did not answer with a listing. Is the address a bucket's S3 address?`);
  const decode = list.EncodingType === "url" ? decodeListed : (text: string) => text;
  const objects: ObjectEntry[] = [];
  for (const item of list.Contents ?? []) {
    if (item.Key === undefined) continue;
    const key = decode(item.Key);
    const size = Number(item.Size ?? 0);
    if (key.endsWith("/") && size === 0) continue;
    objects.push({ key, size, etag: unquote(item.ETag), lastModified: item.LastModified ?? null, ...(item.StorageClass ? { storageClass: item.StorageClass } : {}) });
  }
  const folders = (list.CommonPrefixes ?? []).map((p) => decode(p.Prefix ?? "")).filter(Boolean);
  const next = list.IsTruncated === "true" && list.NextContinuationToken ? list.NextContinuationToken : null;
  return { folders, objects, nextToken: next };
}

/**
 * Every object under a prefix, page by page (a folder's contents, however deep), stopping at `limit` and saying so. `onPage` lets a screen show the count growing.
 */
export async function listAll(request: ObjectStoreRequest, prefix: string, options: { limit?: number; onPage?: (count: number) => void } = {}): Promise<{ objects: ObjectEntry[]; truncated: boolean }> {
  return pageThrough((token) => listObjects(request, { prefix, continuationToken: token, maxKeys: 1000 }), options);
}

/**
 * Opens an object for reading, all of it or a byte range, and hands back the answer with its body unread (a stream). The status is already checked: a 200 or a 206 comes back; anything
 * else is raised as an error that says what went wrong, with no signature in it.
 */
export async function openObject(request: ObjectStoreRequest, key: string, options: { range?: { start: number; end: number } } = {}): Promise<Response> {
  const headers = options.range ? { range: `bytes=${options.range.start}-${options.range.end}` } : undefined;
  const sent = await expectOk(request, "GET", key, `Reading ${key}`, { payloadHash: await sha256Hex(""), presign: true, stream: true, headers });
  return sent.response;
}

/** Tries a connection for reading, the way a read will go (a signed link, no preflight): asks for one name. Public buckets are tried without a key. */
export async function testRead(request: ObjectStoreRequest, options: { prefix?: string } = {}): Promise<ConnectionTest> {
  try {
    // a key limited to one folder may list that folder and nothing above it, so the folder a person pasted is the one to try
    await listObjects(request, { maxKeys: 1, delimiter: "/", prefix: options.prefix });
    return { ok: true, detail: `Reached ${request.connection.bucket}${request.secret ? ", and the key may look inside it" : ", which answers without a key"}.` };
  } catch (error) {
    if (error instanceof ObjectStoreError) {
      if (error.kind === "cors" && !request.connection.endpoint?.trim()) {
        const region = await findBucketRegion(request);
        if (region) return { ok: false, kind: "auth", detail: `The bucket is in the region ${region}, not ${request.connection.region}.`, hint: { region } };
      }
      return { ok: false, kind: error.kind, detail: error.message, ...(error.hint ? { hint: error.hint } : {}) };
    }
    throw error;
  }
}

/** Amazon S3's public regions (not GovCloud or China, which need their own accounts). A bucket in a region newer than this list is found by typing its region. */
export const AWS_REGIONS = [
  "us-east-1", "us-east-2", "us-west-1", "us-west-2", "ca-central-1", "ca-west-1", "mx-central-1", "sa-east-1",
  "eu-west-1", "eu-west-2", "eu-west-3", "eu-central-1", "eu-central-2", "eu-north-1", "eu-south-1", "eu-south-2",
  "af-south-1", "il-central-1", "me-south-1", "me-central-1",
  "ap-south-1", "ap-south-2", "ap-east-1", "ap-east-2", "ap-northeast-1", "ap-northeast-2", "ap-northeast-3",
  "ap-southeast-1", "ap-southeast-2", "ap-southeast-3", "ap-southeast-4", "ap-southeast-5", "ap-southeast-6", "ap-southeast-7",
] as const;

/**
 * Which Amazon S3 region a bucket is in, asked from a browser. The wrong region answers with a redirect that names the right one, but the redirect carries no CORS permission, so a
 * page is never allowed to read it and sees the same "failed to fetch" as a bucket that does not allow the site (checked against a real bucket). The right region does answer readably
 * once the bucket allows the site, so every region is asked at once for a listing of no names, and the one that answers is the bucket's. Null when none does: the bucket does not
 * allow this site, or it is in a region newer than the list.
 */
export async function findBucketRegion(request: ObjectStoreRequest): Promise<string | null> {
  const { connection } = request;
  const secret = isS3Secret(request.secret) ? request.secret : null;
  if (connection.provider !== "s3" || connection.endpoint?.trim() || !connection.bucket.trim()) return null;
  const fetchImpl = request.fetchImpl ?? fetch;
  const done = new AbortController();
  const stop = () => done.abort();
  request.signal?.addEventListener("abort", stop, { once: true });
  const ask = async (region: string): Promise<string> => {
    const url = objectUrl({ ...connection, region }, null, query([["list-type", 2], ["max-keys", 0]]));
    const target = secret ? await presignUrl({ method: "GET", url, region, credentials: secret, now: request.now?.() }) : url;
    const response = await fetchImpl(target, { method: "GET", signal: done.signal });
    await response.body?.cancel().catch(() => undefined);
    // outside a browser the redirect is readable; it still says "not here"
    if (response.status >= 300 && response.status < 400) throw new Error("not this region");
    return region;
  };
  try {
    return await Promise.any(AWS_REGIONS.filter((region) => region !== connection.region).map(ask));
  } catch {
    return null;
  } finally {
    stop();
    request.signal?.removeEventListener("abort", stop);
  }
}
