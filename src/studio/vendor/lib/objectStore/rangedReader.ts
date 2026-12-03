// An object as a stream, read in parts: each part is its own ranged request, so a connection that drops costs one part, not the file, and the part is asked for again. Memory holds a part
// or two, whatever the object's size, so a 2 GB object streams into browser storage the way a small one does.
//
// Two checks keep the bytes honest. Every part must come from the same version of the object (its ETag is the same, and a Content-Range names the size that was listed): an object replaced
// while it is being read stops the read with "changed" instead of giving a file that is half one version and half another. And a part must have the length that was asked for.

import { openObject } from "./client";
import { ObjectStoreError, type ObjectEntry, type ObjectStoreRequest } from "./types";

/** The size of each ranged request. */
export const READ_PART_BYTES = 8 * 1024 * 1024;

export interface RangedReadOptions {
  entry: Pick<ObjectEntry, "key" | "size" | "etag">;
  partBytes?: number;
  /** How many times a part is tried before the read gives up (waits grow from a second to half a minute, so the default rides out a connection that is down for a minute or two). */
  attempts?: number;
  signal?: AbortSignal;
  /** For tests: how to wait. */
  sleep?: (ms: number) => Promise<void>;
  /** Called when a part is about to be asked for again. */
  onRetry?: (info: { key: string; part: number; attempt: number; error: Error }) => void;
  /**
   * Whether this store is already known to let the page read it (another object of the same job came through). A browser reports a dropped connection and a missing CORS rule the
   * same way, and a CORS rule holds for the whole bucket, so once one read has come through, a "blocked" first part is a dropped connection and is asked for again. Seen at scale on
   * 29 Nov 2026: one dropped request among 2,000 small files ended the whole import.
   */
  storeKnownReachable?: () => boolean;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Whether asking again may help: the connection, a busy store, a part that came short. A wrong key, a missing object and a changed object will not get better. */
function transient(error: unknown, partIndex: number, reachable: boolean): boolean {
  if (error instanceof ObjectStoreError) {
    if (error.kind === "network") return true;
    // after a part has been read from this store, a blocked answer is a dropped connection, not a missing CORS rule
    if (error.kind === "cors") return partIndex > 0 || reachable;
    return error.status !== undefined && (error.status >= 500 || error.status === 429 || error.status === 408);
  }
  // a body that broke off mid-part surfaces as a TypeError from the stream
  return error instanceof TypeError || (error instanceof Error && error.name === "PartTooShort");
}

const sameEtag = (a: string | null, b: string | null) => a === null || b === null || a === b;

/** The parts of an object as one stream. */
export function openRangedStream(request: ObjectStoreRequest, options: RangedReadOptions): ReadableStream<Uint8Array> {
  const { entry } = options;
  const partBytes = options.partBytes ?? READ_PART_BYTES;
  const attempts = options.attempts ?? 8;
  const sleep = options.sleep ?? defaultSleep;
  const inner = new AbortController();
  const relay = () => inner.abort(options.signal?.reason);
  if (options.signal?.aborted) inner.abort(options.signal.reason);
  else options.signal?.addEventListener("abort", relay, { once: true });
  const scoped: ObjectStoreRequest = { ...request, signal: inner.signal };

  let nextStart = 0;
  let part = 0;
  let expectedEtag = entry.etag;
  let finished = false;
  // once the body of a whole-object answer has begun to be passed on, asking again would pass the start of it on twice
  let wholeBegun = false;

  const readPart = async (start: number, end: number): Promise<Uint8Array | Response> => {
    const response = await openObject(scoped, entry.key, { range: { start, end } });
    const etag = response.headers.get("etag")?.replace(/^W\//, "").replace(/"/g, "") ?? null;
    if (!sameEtag(expectedEtag, etag)) {
      await response.body?.cancel().catch(() => undefined);
      throw new ObjectStoreError("changed", `${entry.key} changed while it was being read (it was replaced in the bucket). Start the import again to read the new version.`);
    }
    expectedEtag ??= etag;
    const range = /^bytes (\d+)-(\d+)\/(\d+|\*)$/.exec(response.headers.get("content-range") ?? "");
    if (range && range[3] !== "*" && Number(range[3]) !== entry.size) {
      await response.body?.cancel().catch(() => undefined);
      throw new ObjectStoreError("changed", `${entry.key} is ${Number(range[3]).toLocaleString()} bytes now and was ${entry.size.toLocaleString()} when it was listed. Start the import again to read the new version.`);
    }
    // a store that ignores Range answers 200 with the whole object: only the first part can take that, and it then holds all of it
    if (response.status === 200 && !range) {
      if (start !== 0) {
        await response.body?.cancel().catch(() => undefined);
        throw new ObjectStoreError("other", `The store ignored the range asked of ${entry.key}.`);
      }
      return response;
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength !== end - start + 1) {
      const short = new Error(`Part ${part + 1} of ${entry.key} came back with ${bytes.byteLength} bytes instead of ${end - start + 1}.`);
      short.name = "PartTooShort";
      throw short;
    }
    return bytes;
  };

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (finished) return;
      if (entry.size === 0 || nextStart >= entry.size) {
        finished = true;
        options.signal?.removeEventListener("abort", relay);
        controller.close();
        return;
      }
      const start = nextStart;
      const end = Math.min(start + partBytes, entry.size) - 1;
      for (let attempt = 1; ; attempt++) {
        try {
          const got = await readPart(start, end);
          if (got instanceof Response) {
            // the whole object arrives as the body of this answer: pass it on as it comes
            const reader = got.body!.getReader();
            wholeBegun = true;
            let total = 0;
            for (;;) {
              const { done, value } = await reader.read();
              if (done) break;
              total += value.byteLength;
              controller.enqueue(value);
            }
            if (total !== entry.size) throw new ObjectStoreError("changed", `${entry.key} came back with ${total.toLocaleString()} bytes and was ${entry.size.toLocaleString()} when it was listed.`);
            nextStart = entry.size;
          } else {
            controller.enqueue(got);
            nextStart = end + 1;
            part++;
          }
          return;
        } catch (error) {
          if (inner.signal.aborted) throw options.signal?.reason ?? error;
          if (wholeBegun || !transient(error, part, options.storeKnownReachable?.() ?? false) || attempt >= attempts) {
            finished = true;
            options.signal?.removeEventListener("abort", relay);
            throw error;
          }
          options.onRetry?.({ key: entry.key, part: part + 1, attempt, error: error as Error });
          await sleep(Math.min(30_000, 1000 * 2 ** (attempt - 1)));
        }
      }
    },
    cancel() {
      finished = true;
      options.signal?.removeEventListener("abort", relay);
      inner.abort();
    },
  });
}
