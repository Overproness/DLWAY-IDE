// A response body read to the end, with the three things a long download needs: its progress, a way to stop it, and a speed cap. Used where the whole file comes through one
// request (a link pasted by hand, the Kaggle archive when the browser cannot keep it in parts); a download in parts has its own (lib/net/downloads).

export interface ReadBodyOptions {
  signal?: AbortSignal;
  /** Hold the read to about this many bytes a second. Null or absent: as fast as the connection gives it. */
  bytesPerSecond?: number | null;
  /** Bytes so far, and the length the server announced (absent when it did not). */
  onProgress?: (done: number, total: number | undefined) => void;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/** The length a response announces, or undefined (a compressed response announces the compressed length, so it is only a guide). */
export function announcedLength(response: Response): number | undefined {
  const value = Number(response.headers.get("content-length"));
  return Number.isFinite(value) && value > 0 ? value : undefined;
}

export async function readBody(response: Response, options: ReadBodyOptions = {}): Promise<Blob> {
  const { signal, bytesPerSecond, onProgress } = options;
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const total = announcedLength(response);
  if (!response.body) {
    const blob = await response.blob();
    onProgress?.(blob.size, total ?? blob.size);
    return blob;
  }
  const reader = response.body.getReader();
  const chunks: BlobPart[] = [];
  let received = 0;
  const startedAt = now();
  try {
    for (;;) {
      signal?.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value as BlobPart);
      received += value.byteLength;
      onProgress?.(received, total);
      if (bytesPerSecond && bytesPerSecond > 0) {
        // Not reading on is what slows the connection: the browser stops asking the network for more once its own buffer is full.
        const wait = (received / bytesPerSecond) * 1000 - (now() - startedAt);
        if (wait > 0) await sleep(wait);
      }
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  }
  return new Blob(chunks, { type: response.headers.get("content-type") ?? "" });
}
