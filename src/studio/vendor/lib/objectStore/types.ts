// Cloud storage ("buckets"): where the browser can send files directly. What is kept here describes a bucket the person has connected; the key that signs the requests is kept
// apart, on this device only (connections.ts), and is never part of a pipeline, a bundle, a job's input, a log line or an error message.

export type ObjectStoreErrorKind =
  /** The browser blocked the answer: the bucket does not allow this site (CORS). The request may well have reached it. */
  | "cors"
  /** The key is wrong, or the secret does not match it. */
  | "auth"
  /** The key is right but may not do this. */
  | "forbidden"
  | "not-found"
  /** The computer's clock is too far from the store's: a signature is only good for a few minutes. */
  | "clock"
  /** The store could not be reached at all. */
  | "network"
  | "exists"
  /** The object is not the one that was listed: it was replaced or changed while it was being read. */
  | "changed"
  | "other";

/** What a store said that the caller can act on without asking the person: the region a bucket really lives in. */
export interface ObjectStoreHint {
  region?: string;
}

export class ObjectStoreError extends Error {
  constructor(
    readonly kind: ObjectStoreErrorKind,
    message: string,
    readonly status?: number,
    readonly hint?: ObjectStoreHint,
  ) {
    super(message);
    this.name = "ObjectStoreError";
  }
}

/**
 * How a store is spoken to.
 * - `s3`: the S3 protocol, signed with an access key. Amazon S3, Cloudflare R2, MinIO, Backblaze B2, Wasabi, DigitalOcean Spaces, and Google Cloud Storage's S3-compatible interface (an HMAC key).
 * - `azure`: Azure Blob Storage, with a SAS (the query string of a SAS link) or none for a public container.
 * - `gcs`: Google Cloud Storage's JSON interface, with a pasted access token or none for a public bucket. Google always lets a browser read this interface, so the bucket needs no CORS rule.
 */
export type ObjectStoreProvider = "s3" | "azure" | "gcs";

export const PROVIDER_LABEL: Record<ObjectStoreProvider, string> = { s3: "S3", azure: "Azure", gcs: "Google" };

export interface ObjectStoreConnection {
  id: string;
  /** What the person calls it. */
  name: string;
  provider: ObjectStoreProvider;
  /**
   * S3: the store's address, `https://…` (or `http://localhost…`); empty for Amazon S3 itself.
   * Azure: the storage account's Blob address, `https://<account>.blob.core.windows.net` (or an emulator's, `http://127.0.0.1:10000/devstoreaccount1`).
   * Google (`gcs`): unused.
   */
  endpoint?: string;
  /** S3: the bucket's region ("auto" for R2). Azure and Google: "auto". */
  region: string;
  /** The bucket; for Azure, the container. */
  bucket: string;
  /** `https://endpoint/bucket/key` rather than `https://bucket.endpoint/key`. Always so for a custom endpoint. */
  pathStyle?: boolean;
  /** A public bucket, read with no key: requests are sent unsigned. */
  anonymous?: boolean;
  /** Whether a pipeline may put files here. Off until the person turns it on: a connection made to read is not a licence to write. */
  allowWrites: boolean;
  /** When set, writes are only allowed under this folder of the bucket ("exports/"). */
  writePrefix?: string;
  /** How sensitive what is written here may be (lib/governance/privacy.ts); a pipeline will not send a more private dataset to it. */
  privacy?: "public" | "organizational" | "private";
  createdAt: number;
  /** The last time the connection was tried (connecting counts), and what it said; the message holds no key or signed link. */
  lastTest?: { at: number; ok: boolean; detail: string };
}

/**
 * An S3 access key. As typed it carries the secret itself; as kept on the device (connections.ts) the secret is turned into `signingKey`, a WebCrypto key that signs but cannot be read
 * back, unless the person allowed query in place of private files, which needs the secret itself inside DuckDB.
 */
export interface ObjectStoreSecret {
  accessKeyId: string;
  secretAccessKey?: string;
  signingKey?: CryptoKey;
  sessionToken?: string;
}

/** Azure: the query string of a SAS link (`sv=…&sp=rl&se=…&sig=…`), without the leading "?". It is a key: whoever holds it may do what it allows until it expires. */
export interface SasSecret {
  kind: "sas";
  sas: string;
}

/** Google: an OAuth access token (`gcloud auth print-access-token`), good for about an hour. */
export interface TokenSecret {
  kind: "token";
  token: string;
  /** When it was given (milliseconds): a token from gcloud lasts about an hour, and the screen says so. */
  givenAt: number;
}

/** Whatever signs or authorises a connection's requests. */
export type StoredSecret = ObjectStoreSecret | SasSecret | TokenSecret;

export const isS3Secret = (secret: StoredSecret | null | undefined): secret is ObjectStoreSecret => !!secret && "accessKeyId" in secret && !!secret.accessKeyId && (!!secret.secretAccessKey || !!secret.signingKey);
export const isSasSecret = (secret: StoredSecret | null | undefined): secret is SasSecret => !!secret && "kind" in secret && secret.kind === "sas" && !!secret.sas;
export const isTokenSecret = (secret: StoredSecret | null | undefined): secret is TokenSecret => !!secret && "kind" in secret && secret.kind === "token" && !!secret.token;

/** Whether a secret is the kind this provider takes. */
export function secretFits(provider: ObjectStoreProvider, secret: StoredSecret | null | undefined): boolean {
  return provider === "s3" ? isS3Secret(secret) : provider === "azure" ? isSasSecret(secret) : isTokenSecret(secret);
}

/** What a request needs: the connection, its key, and (for tests) what to send it with. */
export interface ObjectStoreRequest {
  connection: ObjectStoreConnection;
  /** Null for a public bucket (requests go unsigned). */
  secret: StoredSecret | null;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  now?: () => Date;
}

export interface PutResult {
  etag: string | null;
  size: number;
  /** How the file was sent: in one request, or in this many parts. */
  parts: number;
}

export interface HeadResult {
  size: number;
  etag: string | null;
  lastModified: string | null;
  /** The object's own metadata, by name without the store's prefix ("dlway-write"), when the store let the page read it (S3 only shows what its CORS rule exposes). */
  metadata?: Record<string, string>;
}

/** Metadata names this app writes: lowercase letters, digits and hyphens (each store's rules allow these, Azure's once hyphens become underscores). */
export const metadataNameOk = (name: string) => /^[a-z][a-z0-9-]*$/.test(name);

/** One object as a listing shows it. */
export interface ObjectEntry {
  key: string;
  size: number;
  etag: string | null;
  lastModified: string | null;
  /** STANDARD, GLACIER, DEEP_ARCHIVE (S3), Hot, Cool, Cold, Archive (Azure's access tier), STANDARD, NEARLINE… (Google), when the store says. An archived object cannot be read until it is restored. */
  storageClass?: string;
}

/** One page of a listing: the folders directly under the prefix (when a delimiter was given), the objects, and where the next page starts. */
export interface ObjectListing {
  folders: string[];
  objects: ObjectEntry[];
  nextToken: string | null;
}

/** Whether the store holds this object in an archive tier that has to be restored before it can be read. */
export const isArchived = (entry: Pick<ObjectEntry, "storageClass">): boolean => entry.storageClass === "GLACIER" || entry.storageClass === "DEEP_ARCHIVE" || entry.storageClass === "Archive";

/** Asking for one page of a listing. */
export interface ListOptions {
  /** Only keys that begin with this. A folder ends with "/". */
  prefix?: string;
  /** "/" lists one folder (its files, and the folders directly under it); omitted lists everything below the prefix. */
  delimiter?: string;
  maxKeys?: number;
  continuationToken?: string;
}

/** What trying a connection found. `hint` carries what the store said that the caller can act on (the region a bucket is really in). */
export type ConnectionTest = { ok: true; detail: string } | { ok: false; kind: ObjectStoreErrorKind; detail: string; hint?: ObjectStoreHint };
