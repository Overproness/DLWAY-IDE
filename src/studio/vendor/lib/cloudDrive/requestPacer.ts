// A speed limit on the calls DLWAY makes to a drive, for one person's account. Dropbox throttles each account that has linked an app (HTTP 429 with a Retry-After), and a folder of ten
// thousand files would otherwise ask for them all at once. The pacer lets only a few calls be in flight and starts them a little apart, so a big import goes steadily instead of in a
// burst that the drive turns away. It limits when a call STARTS and how many are waiting for an answer; the bytes of an answer that is being read do not hold a place.
//
// None of this is about money: every call goes from the person's browser to the drive with their own sign-in and no drive bills the app for it. It is about not being refused.

export interface RequestPacerOptions {
  /** Calls waiting for an answer at once. */
  maxConcurrent: number;
  /** The least time between the starts of two calls. */
  minGapMs: number;
  now?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

export interface RequestPacer {
  run<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T>;
}

/** Waits `ms`, or rejects at once when the signal is aborted. */
export function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal!.reason);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

interface Waiting {
  resolve: () => void;
  reject: (reason: unknown) => void;
}

export function createRequestPacer(options: RequestPacerOptions): RequestPacer {
  const clock = options.now ?? Date.now;
  const sleep = options.sleep ?? abortableSleep;
  const limit = Math.max(1, Math.floor(options.maxConcurrent));
  let active = 0;
  let nextStart = 0;
  const waiting: Waiting[] = [];

  const take = async (signal?: AbortSignal): Promise<void> => {
    if (active < limit && waiting.length === 0) {
      active++;
      return;
    }
    await new Promise<void>((resolve, reject) => {
      const entry: Waiting = { resolve, reject };
      waiting.push(entry);
      signal?.addEventListener(
        "abort",
        () => {
          const at = waiting.indexOf(entry);
          if (at >= 0) {
            waiting.splice(at, 1);
            reject(signal.reason);
          }
        },
        { once: true },
      );
    });
  };

  const release = () => {
    const next = waiting.shift();
    // the place is handed straight on, so it is never free for a call that arrives in between
    if (next) next.resolve();
    else active--;
  };

  return {
    async run<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
      signal?.throwIfAborted();
      await take(signal);
      try {
        const now = clock();
        const start = Math.max(now, nextStart);
        nextStart = start + options.minGapMs;
        if (start > now) await sleep(start - now, signal);
        signal?.throwIfAborted();
        return await work();
      } finally {
        release();
      }
    },
  };
}
