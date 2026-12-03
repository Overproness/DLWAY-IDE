// A pasted bucket address, in any of the forms people copy, taken apart so the connection form can be filled in: s3://, gs:// and az:// links, and the https forms of Amazon S3, Cloudflare
// R2, Google Cloud Storage and Azure Blob Storage. Pure: nothing is contacted. What cannot be known from an address (the region of a bucket behind a bare `s3.amazonaws.com`) is left empty
// rather than guessed.

export type LocationProvider = "s3" | "gcs" | "azure";

export interface ParsedLocation {
  provider: LocationProvider;
  /** The bucket, or for Azure the container. */
  bucket: string;
  /** What comes after the bucket, no leading slash. A folder ends with "/"; anything else may be one object. Empty for the whole bucket. */
  prefix: string;
  /** For S3: the region the address names, when it names one. */
  region?: string;
  /** The store's own address, for one that is not Amazon S3 (`https://<account>.r2.cloudflarestorage.com`). */
  endpoint?: string;
  /** Azure: the storage account. */
  account?: string;
  /** Azure: a SAS token that came with the link (the query string). It is a key; the caller keeps it as one. */
  sas?: string;
  /** Which store the address names, for a note beside the form ("Cloudflare R2"). */
  store: "Amazon S3" | "Cloudflare R2" | "Google Cloud Storage" | "Azure Blob Storage" | "S3-compatible store";
}

const decode = (text: string): string => {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
};

const splitPath = (path: string): { first: string; rest: string } => {
  const trimmed = path.replace(/^\/+/, "");
  const slash = trimmed.indexOf("/");
  return slash < 0 ? { first: trimmed, rest: "" } : { first: trimmed.slice(0, slash), rest: trimmed.slice(slash + 1) };
};

/** `null` when the text is not an address of a bucket. */
export function parseLocation(input: string): ParsedLocation | null {
  const text = input.trim();
  if (!text) return null;

  const scheme = /^(s3|s3a|s3n|gs|az|abfss?|wasbs?):\/\/(.*)$/i.exec(text);
  if (scheme) {
    const kind = scheme[1].toLowerCase();
    const body = scheme[2];
    if (kind.startsWith("s3")) {
      const { first, rest } = splitPath(body);
      return first ? { provider: "s3", bucket: first, prefix: decode(rest), store: "Amazon S3" } : null;
    }
    if (kind === "gs") {
      const { first, rest } = splitPath(body);
      return first ? { provider: "gcs", bucket: first, prefix: decode(rest), store: "Google Cloud Storage" } : null;
    }
    // abfss://container@account.dfs.core.windows.net/path, wasbs://container@account.blob.core.windows.net/path
    const adl = /^([^@/]+)@([^./]+)\.(?:dfs|blob)\.core\.windows\.net\/?(.*)$/i.exec(body);
    if (adl) return { provider: "azure", bucket: adl[1], account: adl[2], prefix: decode(adl[3]), store: "Azure Blob Storage" };
    // az://container/path (the account is entered apart)
    const { first, rest } = splitPath(body);
    return first ? { provider: "azure", bucket: first, prefix: decode(rest), store: "Azure Blob Storage" } : null;
  }

  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const host = url.hostname.toLowerCase();
  const path = url.pathname;

  // Azure: https://<account>.blob.core.windows.net/<container>/<prefix>?<sas>
  const azure = /^([^.]+)\.blob\.core\.windows\.net$/.exec(host);
  if (azure) {
    const { first, rest } = splitPath(path);
    if (!first) return null;
    const sas = url.search.length > 1 ? url.search.slice(1) : undefined;
    return { provider: "azure", bucket: decode(first), account: azure[1], prefix: decode(rest), ...(sas ? { sas } : {}), store: "Azure Blob Storage" };
  }

  // Google: console, path style, the browser-download host, and bucket.storage.googleapis.com
  if (host === "console.cloud.google.com") {
    const match = /^\/storage\/browser\/(.+)$/.exec(path);
    if (!match) return null;
    const { first, rest } = splitPath(match[1]);
    return first ? { provider: "gcs", bucket: first, prefix: decode(rest), store: "Google Cloud Storage" } : null;
  }
  if (host === "storage.googleapis.com" || host === "storage.cloud.google.com") {
    const { first, rest } = splitPath(path);
    return first ? { provider: "gcs", bucket: decode(first), prefix: decode(rest), store: "Google Cloud Storage" } : null;
  }
  const gcsVirtual = /^(.+)\.storage\.googleapis\.com$/.exec(host);
  if (gcsVirtual) return { provider: "gcs", bucket: gcsVirtual[1], prefix: decode(path.replace(/^\/+/, "")), store: "Google Cloud Storage" };

  // Amazon S3
  const virtual = /^(.+)\.s3(?:[.-]([a-z0-9-]+))?\.amazonaws\.com(?:\.cn)?$/.exec(host);
  if (virtual) {
    const region = virtual[2] && virtual[2] !== "external-1" && virtual[2] !== "dualstack" ? virtual[2] : undefined;
    return { provider: "s3", bucket: virtual[1], prefix: decode(path.replace(/^\/+/, "")), ...(region ? { region } : {}), store: "Amazon S3" };
  }
  const pathStyle = /^s3(?:[.-]([a-z0-9-]+))?\.amazonaws\.com(?:\.cn)?$/.exec(host);
  if (pathStyle) {
    const { first, rest } = splitPath(path);
    if (!first) return null;
    const region = pathStyle[1] && pathStyle[1] !== "external-1" && pathStyle[1] !== "dualstack" ? pathStyle[1] : undefined;
    return { provider: "s3", bucket: decode(first), prefix: decode(rest), ...(region ? { region } : {}), store: "Amazon S3" };
  }

  // Cloudflare R2: https://<account>.r2.cloudflarestorage.com/<bucket>/<prefix> (also the eu and fedramp jurisdictions)
  if (/\.r2\.cloudflarestorage\.com$/.test(host)) {
    const { first, rest } = splitPath(path);
    return first ? { provider: "s3", bucket: decode(first), prefix: decode(rest), endpoint: url.origin, region: "auto", store: "Cloudflare R2" } : null;
  }

  // Any other store: an address on its own host with the bucket as the first folder (MinIO, Backblaze B2, Wasabi, Spaces, Ceph…).
  const { first, rest } = splitPath(path);
  if (!first) return null;
  const b2 = /^s3\.([a-z0-9-]+)\.backblazeb2\.com$/.exec(host);
  const wasabi = /^s3\.([a-z0-9-]+)\.wasabisys\.com$/.exec(host);
  const region = b2?.[1] ?? wasabi?.[1];
  return { provider: "s3", bucket: decode(first), prefix: decode(rest), endpoint: url.origin, ...(region ? { region } : {}), store: "S3-compatible store" };
}

/** The folder to open for a location: the prefix itself when it is a folder, else the folder it sits in. */
export function folderOf(prefix: string): string {
  if (!prefix || prefix.endsWith("/")) return prefix;
  const slash = prefix.lastIndexOf("/");
  return slash < 0 ? "" : prefix.slice(0, slash + 1);
}

/**
 * A pasted address that names a bucket rather than a file a browser can just fetch: an s3://, gs:// or az:// link, or an address on Amazon S3, Google Cloud Storage, Cloudflare R2 or
 * Azure Blob Storage. From URL offers to open it in the Cloud bucket source, where a key can be given and a whole folder taken.
 */
export function bucketAddress(text: string): ParsedLocation | null {
  const trimmed = text.trim();
  const parsed = parseLocation(trimmed);
  if (!parsed) return null;
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(trimmed)?.[1]?.toLowerCase();
  if (scheme && scheme !== "http" && scheme !== "https") return parsed;
  return parsed.store === "S3-compatible store" ? null : parsed;
}
