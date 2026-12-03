// Writing to any connected store, whatever its provider (W8): ask whether a file is there, and put one, create-only when asked (the store refuses a name that is taken: S3's and Azure's
// If-None-Match, Google's ifGenerationMatch=0). Nothing here deletes. The callers — the pipelines' Save to bucket and Export to a bucket — check a connection allows writing, and where.

import * as azure from "./azureClient";
import * as gcs from "./gcsClient";
import * as s3 from "./s3Client";
import type { HeadResult, ObjectStoreRequest, PutResult } from "./types";

export interface PutOptions {
  contentType?: string;
  onProgress?: (sent: number, total: number) => void;
  /** Refuse to write over a file of that name (an ObjectStoreError of kind "exists"). */
  createOnly?: boolean;
  /** Kept with the object (S3 x-amz-meta-…, Azure x-ms-meta-…, Google's metadata): which run wrote it, and a hash of its bytes. Names: lowercase letters, digits, hyphens. */
  metadata?: Record<string, string>;
}

export function headObject(request: ObjectStoreRequest, key: string): Promise<HeadResult | null> {
  switch (request.connection.provider) {
    case "azure":
      return azure.headObject(request, key);
    case "gcs":
      return gcs.headObject(request, key);
    default:
      return s3.headObject(request, key);
  }
}

export function putObject(request: ObjectStoreRequest, key: string, body: Blob, options: PutOptions = {}): Promise<PutResult> {
  switch (request.connection.provider) {
    case "azure":
      return azure.putObject(request, key, body, options);
    case "gcs":
      return gcs.putObject(request, key, body, options);
    default:
      return s3.putObject(request, key, body, options);
  }
}
