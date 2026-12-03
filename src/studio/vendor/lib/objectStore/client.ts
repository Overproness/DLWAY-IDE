// One way to read any connected store, whatever its provider: everything that lists or reads a bucket (the wizard, the download job, the ranged reader, updates, query in place) calls
// these, and they hand the request to the provider's own client. Writing stays with each provider's client (s3Client's putObject for the pipelines' Save to bucket, and the export).

import * as azure from "./azureClient";
import * as gcs from "./gcsClient";
import * as s3 from "./s3Client";
import { presignUrl } from "./sigv4";
import { isS3Secret, type ConnectionTest, type ListOptions, type ObjectEntry, type ObjectListing, type ObjectStoreRequest } from "./types";

export function listObjects(request: ObjectStoreRequest, options: ListOptions = {}): Promise<ObjectListing> {
  switch (request.connection.provider) {
    case "azure":
      return azure.listObjects(request, options);
    case "gcs":
      return gcs.listObjects(request, options);
    default:
      return s3.listObjects(request, options);
  }
}

/** Every object under a prefix, page by page, stopping at `limit` and saying so. */
export function listAll(request: ObjectStoreRequest, prefix: string, options: { limit?: number; onPage?: (count: number) => void } = {}): Promise<{ objects: ObjectEntry[]; truncated: boolean }> {
  switch (request.connection.provider) {
    case "azure":
      return azure.listAll(request, prefix, options);
    case "gcs":
      return gcs.listAll(request, prefix, options);
    default:
      return s3.listAll(request, prefix, options);
  }
}

/** An object, all of it or a byte range, with its body unread. */
export function openObject(request: ObjectStoreRequest, key: string, options: { range?: { start: number; end: number } } = {}): Promise<Response> {
  switch (request.connection.provider) {
    case "azure":
      return azure.openObject(request, key, options);
    case "gcs":
      return gcs.openObject(request, key, options);
    default:
      return s3.openObject(request, key, options);
  }
}

export function testRead(request: ObjectStoreRequest, options: { prefix?: string } = {}): Promise<ConnectionTest> {
  switch (request.connection.provider) {
    case "azure":
      return azure.testRead(request, options);
    case "gcs":
      return gcs.testRead(request, options);
    default:
      return s3.testRead(request, options);
  }
}

/**
 * A link to one object that a reader which cannot sign (DuckDB's HTTP mode) can be handed. For Azure it carries the SAS; for Google, the token; for S3, a signed link good for 15
 * minutes — which DuckDB cannot use for ranged reads (measured 29 Nov 2026), so private S3 objects are read in place through DuckDB's own S3 mode instead. Never stored or shown.
 */
export async function objectLink(request: ObjectStoreRequest, key: string): Promise<string> {
  switch (request.connection.provider) {
    case "azure":
      return azure.objectLink(request, key);
    case "gcs":
      return gcs.objectLink(request, key);
    default: {
      const url = s3.objectUrl(request.connection, key);
      return isS3Secret(request.secret) ? presignUrl({ method: "GET", url, region: request.connection.region, credentials: request.secret, now: request.now?.() }) : url;
    }
  }
}

/** The address of a store, without any key, for a message. */
export function describeStore(request: Pick<ObjectStoreRequest, "connection">): string {
  const { connection } = request;
  if (connection.provider === "azure") return `${azure.accountName(connection) || "Azure"}/${connection.bucket}`;
  if (connection.provider === "gcs") return `gs://${connection.bucket}`;
  return connection.endpoint ? `${connection.bucket} at ${new URL(connection.endpoint).host}` : `s3://${connection.bucket}`;
}
