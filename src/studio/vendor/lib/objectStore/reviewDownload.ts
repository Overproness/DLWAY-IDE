// One small delimited file from a bucket, fetched before it is imported, so the wizard can show the same "parse options" step a file dropped from the computer gets (delimiter, header row,
// quote, encoding, a live preview) instead of importing it with whatever is detected. A semicolon-separated file or one without a header is then put right before it becomes a dataset.
// The bytes are read in ranged parts like any other bucket read, held in memory (the file is small by definition here), and the dataset is still marked as coming from the bucket.

import type { BucketRef } from "@/lib/dataHub/model/types";
import { hashBlob } from "@/lib/dataHub/storage/hash";
import { requestForConnection } from "./connections";
import type { BucketImportJobInput } from "./importJob";
import { commonFolder } from "./importJob";
import { openRangedStream } from "./rangedReader";

/** A delimited file up to this size gets the review step; a bigger one is imported by the background job with detected settings (as a big dropped file is streamed). */
export const PARSE_STEP_MAX_BYTES = 64 * 1024 * 1024;

const DELIMITED = /\.(csv|tsv|psv)$/i;

/** Whether this pick is one small delimited file, which is shown for review before it is imported. */
export function wantsParseStep(input: Pick<BucketImportJobInput, "objects">): boolean {
  return input.objects.length === 1 && DELIMITED.test(input.objects[0].key) && input.objects[0].size <= PARSE_STEP_MAX_BYTES;
}

/** Fetches the one file, and says where it came from (with its content hash) for the dataset it becomes. */
export async function downloadForReview(input: BucketImportJobInput, options: { signal?: AbortSignal; fetchImpl?: typeof fetch } = {}): Promise<{ file: File; bucketRef: BucketRef }> {
  if (!wantsParseStep(input)) throw new Error("Only one small delimited file is fetched for review.");
  const request = await requestForConnection(input.connectionId, options);
  const [object] = input.objects;
  const parts: Uint8Array[] = [];
  const reader = openRangedStream(request, { entry: object, signal: options.signal }).getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
  }
  const name = object.key.split("/").pop() || object.key;
  const file = new File(parts as BlobPart[], name, { type: /\.tsv$/i.test(name) ? "text/tab-separated-values" : "text/csv", lastModified: object.lastModified ? Date.parse(object.lastModified) || Date.now() : Date.now() });
  const { connection } = request;
  const bucketRef: BucketRef = {
    provider: connection.provider,
    connectionId: connection.id,
    connectionName: connection.name,
    ...(connection.endpoint ? { endpoint: connection.endpoint } : {}),
    region: connection.region,
    bucket: connection.bucket,
    prefix: commonFolder([object.key]),
    mode: "import",
    objects: [{ key: object.key, size: object.size, etag: object.etag, lastModified: object.lastModified, path: name, hash: await hashBlob(file) }],
    importedAt: Date.now(),
  };
  return { file, bucketRef };
}
