// Running classical-model training scripts for a search, several at a time. A classical script is plain JavaScript (no TensorFlow.js), so it does not need
// the TF.js worker, which starts slowly and takes the GPU for itself. This is a light worker, built from a string so there is no file to serve, that takes
// a script and the rows, runs it, and hands back what the script reported. A pool of them runs trials side by side.
//
// The source is one string used everywhere: in a real Web Worker, and in-process (for tests and as a fallback where workers are unavailable), so what is
// tested is what runs.

export const CLASSICAL_WORKER_SOURCE = `
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const quiet = { log() {}, warn() {}, error() {}, info() {} };
self.onmessage = async (event) => {
  const { id, code, hubData, dataHeaders } = event.data;
  let reported = null;
  const dlway = { payload: { hubData, dataHeaders }, reportMetrics: (p) => { reported = p; } };
  try {
    await new AsyncFunction("dlway", "console", "hubData", "dataHeaders", code)(dlway, quiet, hubData, dataHeaders);
    if (reported === null) self.postMessage({ id, ok: false, message: "The script finished without reporting any results." });
    else self.postMessage({ id, ok: true, payload: reported });
  } catch (err) {
    self.postMessage({ id, ok: false, message: String(err && err.message ? err.message : err) });
  }
};
`;

/** The slice of a worker the pool uses; a test supplies its own. */
export interface ClassicalWorkerLike {
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: ((event: { message?: string }) => void) | null;
  postMessage(message: unknown): void;
  terminate(): void;
}

export type ClassicalWorkerFactory = () => ClassicalWorkerLike;

/** A real Web Worker running the source. */
export const webWorkerFactory: ClassicalWorkerFactory = () => {
  const url = URL.createObjectURL(new Blob([CLASSICAL_WORKER_SOURCE], { type: "text/javascript" }));
  const worker = new Worker(url);
  URL.revokeObjectURL(url);
  return worker as unknown as ClassicalWorkerLike;
};

/** The same source run in this thread: slower for a search (trials cannot overlap) but always available. */
export const inProcessWorkerFactory: ClassicalWorkerFactory = () => {
  const scope: { onmessage: ((event: { data: unknown }) => void | Promise<void>) | null; postMessage: (message: unknown) => void } = { onmessage: null, postMessage: () => {} };
  new Function("self", CLASSICAL_WORKER_SOURCE)(scope);
  const worker: ClassicalWorkerLike = {
    onmessage: null,
    onerror: null,
    postMessage(message) {
      scope.postMessage = (reply) => queueMicrotask(() => worker.onmessage?.({ data: reply }));
      void scope.onmessage?.({ data: message });
    },
    terminate() {},
  };
  return worker;
};

export interface ClassicalJob {
  code: string;
  hubData: readonly Record<string, unknown>[];
  dataHeaders: readonly string[];
  signal?: AbortSignal;
}

interface Slot {
  worker: ClassicalWorkerLike | null;
  busy: boolean;
}

export class PoolCancelled extends Error {
  constructor() {
    super("Cancelled.");
    this.name = "PoolCancelled";
  }
}

/** A fixed number of workers; jobs wait for a free one. Cancelling a running job ends its worker (a script cannot be interrupted) and a new one is
 *  started for the next job. */
export class ClassicalPool {
  private readonly slots: Slot[];
  private readonly waiting: (() => void)[] = [];
  private nextId = 1;
  private closed = false;

  constructor(
    size: number,
    private readonly factory: ClassicalWorkerFactory = webWorkerFactory,
  ) {
    this.slots = Array.from({ length: Math.max(1, size) }, () => ({ worker: null, busy: false }));
  }

  get size(): number {
    return this.slots.length;
  }

  private async claim(signal?: AbortSignal): Promise<Slot> {
    for (;;) {
      if (signal?.aborted || this.closed) throw new PoolCancelled();
      const free = this.slots.find((s) => !s.busy);
      if (free) {
        free.busy = true;
        return free;
      }
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    }
  }

  private release(slot: Slot): void {
    slot.busy = false;
    this.waiting.shift()?.();
  }

  /** Runs a script; resolves with what it reported. */
  async run(job: ClassicalJob): Promise<unknown> {
    const slot = await this.claim(job.signal);
    const id = this.nextId++;
    try {
      slot.worker ??= this.factory();
      const worker = slot.worker;
      return await new Promise<unknown>((resolve, reject) => {
        const onAbort = () => {
          worker.terminate();
          slot.worker = null;
          reject(new PoolCancelled());
        };
        job.signal?.addEventListener("abort", onAbort, { once: true });
        const done = () => job.signal?.removeEventListener("abort", onAbort);
        worker.onmessage = (event) => {
          const reply = event.data as { id?: number; ok?: boolean; payload?: unknown; message?: string };
          if (reply?.id !== id) return;
          done();
          if (reply.ok) resolve(reply.payload);
          else reject(new Error(reply.message ?? "The script failed."));
        };
        worker.onerror = (event) => {
          done();
          worker.terminate();
          slot.worker = null;
          reject(new Error(event.message ?? "The worker failed."));
        };
        worker.postMessage({ id, code: job.code, hubData: job.hubData, dataHeaders: job.dataHeaders });
      });
    } finally {
      this.release(slot);
    }
  }

  terminate(): void {
    this.closed = true;
    for (const slot of this.slots) {
      slot.worker?.terminate();
      slot.worker = null;
    }
    for (const wake of this.waiting.splice(0)) wake();
  }
}

/** How many workers a search uses by default: one fewer than the cores (the page needs one), between 1 and 8. */
export function defaultPoolSize(cores: number | undefined = typeof navigator === "undefined" ? undefined : navigator.hardwareConcurrency): number {
  return Math.max(1, Math.min(8, (cores ?? 4) - 1));
}
