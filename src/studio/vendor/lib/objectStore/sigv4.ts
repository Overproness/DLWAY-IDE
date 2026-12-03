// AWS Signature Version 4, done in the browser with its own crypto: what an S3-compatible store (Amazon S3, Cloudflare R2, MinIO, Backblaze B2, Wasabi, DigitalOcean Spaces, Google
// Cloud Storage's XML interface) wants on every request to know who is asking. The secret key is used here, on this device, to sign each request, and is sent to nobody.
//
// Small and dependency-free on purpose: tested against the worked examples AWS publishes (__tests__/lib/objectStore/sigv4.test.ts), so a change that breaks it is seen before a store
// refuses a request. Pure apart from reading the clock, which a caller can supply.

export interface SigV4Credentials {
  accessKeyId: string;
  /** The secret itself. A key kept on the device is held as `signingKey` instead, and has no `secretAccessKey`. */
  secretAccessKey?: string;
  /** "AWS4" + the secret, held as a non-extractable HMAC key (makeSigningKey): a script may sign with it, but nothing can read the secret back out of it. */
  signingKey?: CryptoKey;
  /** For temporary credentials (an STS session). */
  sessionToken?: string;
}

const encoder = new TextEncoder();

/**
 * The secret as a key that signs but cannot be read (WebCrypto, `extractable: false`). SigV4's first step is an HMAC keyed with "AWS4" + the secret, and every later step uses only what
 * that step gives back, so holding the first key is enough to sign for any day, region and service. What leaks if a script on the page is hostile is the power to sign while the page is
 * open, not the secret to take away.
 */
export async function makeSigningKey(secretAccessKey: string): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", encoder.encode(`AWS4${secretAccessKey}`) as BufferSource, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
}

/** The day's key: the first step of SigV4, from the raw secret or from the non-extractable key. */
async function dateKey(credentials: SigV4Credentials, dateStamp: string): Promise<Uint8Array> {
  if (credentials.signingKey) return new Uint8Array(await crypto.subtle.sign("HMAC", credentials.signingKey, encoder.encode(dateStamp)));
  if (credentials.secretAccessKey) return hmac(`AWS4${credentials.secretAccessKey}`, dateStamp);
  throw new Error("There is no secret to sign this request with.");
}

function toHex(bytes: ArrayBuffer | Uint8Array): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let out = "";
  for (let i = 0; i < view.length; i++) out += view[i].toString(16).padStart(2, "0");
  return out;
}

/** The SHA-256 of some bytes or text, in lowercase hex. */
export async function sha256Hex(data: Uint8Array | string | ArrayBuffer): Promise<string> {
  const bytes = typeof data === "string" ? encoder.encode(data) : data instanceof Uint8Array ? data : new Uint8Array(data);
  return toHex(await crypto.subtle.digest("SHA-256", bytes as BufferSource));
}

async function hmac(key: Uint8Array | string, data: string): Promise<Uint8Array> {
  const raw = typeof key === "string" ? encoder.encode(key) : key;
  const imported = await crypto.subtle.importKey("raw", raw as BufferSource, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", imported, encoder.encode(data)));
}

/** URI-encoding as AWS defines it: every byte but A–Z a–z 0–9 - _ . ~ is %XX, in capitals. */
export function encodeRfc3986(text: string): string {
  return encodeURIComponent(text).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

/** A path with each segment encoded once (S3 does not encode twice), the slashes kept. */
export function encodePath(path: string): string {
  return path.split("/").map(encodeRfc3986).join("/");
}

/** `20130524T000000Z` and `20130524`. */
export function amzDates(now: Date): { amzDate: string; dateStamp: string } {
  const iso = now.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  return { amzDate: iso, dateStamp: iso.slice(0, 8) };
}

export interface SignInput {
  method: string;
  /** The full address, its path already encoded the way it will be sent. */
  url: string;
  /** Headers that are part of the request and should be signed besides the three that always are (host, x-amz-content-sha256, x-amz-date). Names in any case. */
  headers?: Record<string, string>;
  /** The SHA-256 of the body in hex, or "UNSIGNED-PAYLOAD" where the store allows it. */
  payloadHash: string;
  region: string;
  service?: string;
  credentials: SigV4Credentials;
  now?: Date;
}

export interface SignedRequest {
  /** What to send: the headers given, plus the ones that were signed, plus Authorization. `host` is left out (a browser sets it, from the address). */
  headers: Record<string, string>;
  /** The signature alone, for a test to check against a published example. */
  signature: string;
  canonicalRequest: string;
  stringToSign: string;
}

function canonicalQuery(search: string): string {
  const params = [...new URLSearchParams(search).entries()].map(([k, v]) => [encodeRfc3986(k), encodeRfc3986(v)] as const);
  params.sort(([ak, av], [bk, bv]) => (ak < bk ? -1 : ak > bk ? 1 : av < bv ? -1 : av > bv ? 1 : 0));
  return params.map(([k, v]) => `${k}=${v}`).join("&");
}

export async function signRequest(input: SignInput): Promise<SignedRequest> {
  const url = new URL(input.url);
  const service = input.service ?? "s3";
  const { amzDate, dateStamp } = amzDates(input.now ?? new Date());
  const scope = `${dateStamp}/${input.region}/${service}/aws4_request`;

  const signed: Record<string, string> = {};
  for (const [name, value] of Object.entries(input.headers ?? {})) signed[name.toLowerCase()] = value.trim().replace(/\s+/g, " ");
  signed.host = url.host;
  signed["x-amz-content-sha256"] = input.payloadHash;
  signed["x-amz-date"] = amzDate;
  if (input.credentials.sessionToken) signed["x-amz-security-token"] = input.credentials.sessionToken;

  const names = Object.keys(signed).sort();
  const canonicalHeaders = names.map((name) => `${name}:${signed[name]}\n`).join("");
  const signedHeaders = names.join(";");
  const canonicalRequest = [input.method.toUpperCase(), url.pathname || "/", canonicalQuery(url.search), canonicalHeaders, signedHeaders, input.payloadHash].join("\n");
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, await sha256Hex(canonicalRequest)].join("\n");

  const kDate = await dateKey(input.credentials, dateStamp);
  const kRegion = await hmac(kDate, input.region);
  const kService = await hmac(kRegion, service);
  const kSigning = await hmac(kService, "aws4_request");
  const signature = toHex(await hmac(kSigning, stringToSign));

  // every header given is signed (with its value tidied the way it is signed), so what is sent is exactly what the signature covers
  const headers: Record<string, string> = {};
  for (const name of names) if (name !== "host") headers[name] = signed[name];
  headers.Authorization = `AWS4-HMAC-SHA256 Credential=${input.credentials.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  return { headers, signature, canonicalRequest, stringToSign };
}

export interface PresignInput {
  /** What the link may be used for: a link is signed for one method. */
  method: "GET" | "HEAD";
  /** The full address, its path already encoded the way it will be sent. A query on it (a listing's prefix) is signed with the rest. */
  url: string;
  region: string;
  service?: string;
  credentials: SigV4Credentials;
  /** How long the link works, in seconds. A link made for one request does not need long. */
  expiresInSeconds?: number;
  now?: Date;
}

/**
 * A signed link: the request's signature carried in its address, so the browser sends no header of its own (no `Authorization`, no `x-amz-…`) and a GET is a "simple" cross-site request
 * with no preflight round trip. Anyone holding the link can make that one request until it expires, so it is made when it is used, kept in memory and never shown or stored.
 */
export async function presignUrl(input: PresignInput): Promise<string> {
  const url = new URL(input.url);
  const service = input.service ?? "s3";
  const { amzDate, dateStamp } = amzDates(input.now ?? new Date());
  const scope = `${dateStamp}/${input.region}/${service}/aws4_request`;

  const params = new URLSearchParams(url.search);
  params.set("X-Amz-Algorithm", "AWS4-HMAC-SHA256");
  params.set("X-Amz-Credential", `${input.credentials.accessKeyId}/${scope}`);
  params.set("X-Amz-Date", amzDate);
  params.set("X-Amz-Expires", String(input.expiresInSeconds ?? 900));
  params.set("X-Amz-SignedHeaders", "host");
  if (input.credentials.sessionToken) params.set("X-Amz-Security-Token", input.credentials.sessionToken);

  const query = canonicalQuery(`?${params.toString()}`);
  const canonicalRequest = [input.method, url.pathname || "/", query, `host:${url.host}\n`, "host", "UNSIGNED-PAYLOAD"].join("\n");
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, await sha256Hex(canonicalRequest)].join("\n");

  const kDate = await dateKey(input.credentials, dateStamp);
  const kRegion = await hmac(kDate, input.region);
  const kService = await hmac(kRegion, service);
  const kSigning = await hmac(kService, "aws4_request");
  const signature = toHex(await hmac(kSigning, stringToSign));

  return `${url.origin}${url.pathname}?${query}&X-Amz-Signature=${signature}`;
}
