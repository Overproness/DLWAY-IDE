// The page's side of the worker: one promise for loading the model, one for each answer, and the text of an answer as it is written. It knows nothing of the
// page; given anything that posts and receives messages like a Worker, it is tested without a browser.

import type { HubOptionValue } from "../tasks";
import type { FromWorker, HubOutput, ProgressMessage, RunInput, ToWorker, WorkerConfig } from "./protocol";

export interface WorkerLike {
  postMessage(message: ToWorker, transfer?: Transferable[]): void;
  addEventListener(type: "message", listener: (event: MessageEvent<FromWorker>) => void): void;
  addEventListener(type: "error", listener: (event: ErrorEvent) => void): void;
  terminate(): void;
}

export type Loaded = Extract<FromWorker, { type: "loaded" }>;

export interface Answer {
  output: HubOutput;
  ms: number;
}

export interface Engine {
  /** Loads the model. Rejects with the worker's own words when it cannot. Asking again while loading waits for the same load. */
  load(config: WorkerConfig, onProgress?: (progress: ProgressMessage) => void): Promise<Loaded>;
  /** What the last load said, or null before one has finished. */
  readonly loaded: Loaded | null;
  run(input: RunInput, options: Record<string, HubOptionValue>, onToken?: (text: string) => void): Promise<Answer>;
  /** Asks the model to stop writing. The answer so far still arrives. */
  stop(): void;
  dispose(): void;
}

interface Waiting {
  resolve: (answer: Answer) => void;
  reject: (error: Error) => void;
  onToken?: (text: string) => void;
}

/** `onLoaded` is told of every load, including the second one the worker makes by itself when the graphics chip fails and the model moves to the processor. */
export function createEngine(worker: WorkerLike, hooks: { onLoaded?: (loaded: Loaded) => void } = {}): Engine {
  let loading: { promise: Promise<Loaded>; resolve: (loaded: Loaded) => void; reject: (error: Error) => void; onProgress?: (progress: ProgressMessage) => void } | null = null;
  let loaded: Loaded | null = null;
  let counter = 0;
  let latest = 0;
  let broken: Error | null = null;
  const waiting = new Map<number, Waiting>();

  const failAll = (error: Error) => {
    broken = error;
    loading?.reject(error);
    loading = null;
    for (const w of waiting.values()) w.reject(error);
    waiting.clear();
  };

  worker.addEventListener("message", (event) => {
    const message = event.data;
    switch (message.type) {
      case "progress":
        loading?.onProgress?.(message);
        break;
      case "loaded":
        loaded = message;
        loading?.resolve(message);
        hooks.onLoaded?.(message);
        break;
      case "token":
        waiting.get(message.id)?.onToken?.(message.text);
        break;
      case "result": {
        const w = waiting.get(message.id);
        waiting.delete(message.id);
        w?.resolve({ output: message.output, ms: message.ms });
        break;
      }
      case "error": {
        const error = new Error(message.message);
        if (message.id === undefined) {
          loading?.reject(error);
          loading = null;
        } else {
          const w = waiting.get(message.id);
          waiting.delete(message.id);
          w?.reject(error);
        }
        break;
      }
    }
  });
  worker.addEventListener("error", (event) => failAll(new Error(event.message || "The worker that runs the model stopped.")));

  return {
    get loaded() {
      return loaded;
    },
    load(config, onProgress) {
      if (broken) return Promise.reject(broken);
      if (loading) {
        loading.onProgress = onProgress ?? loading.onProgress;
        return loading.promise;
      }
      let resolve!: (value: Loaded) => void;
      let reject!: (error: Error) => void;
      const promise = new Promise<Loaded>((a, b) => {
        resolve = a;
        reject = b;
      });
      loading = { promise, resolve, reject, onProgress };
      // The next ask is a new load when this one fails, and the same one while it is going.
      promise.then(
        () => {
          loading = null;
        },
        () => {
          loading = null;
        },
      );
      worker.postMessage({ type: "load", config });
      return promise;
    },
    run(input, options, onToken) {
      if (broken) return Promise.reject(broken);
      const id = ++counter;
      latest = id;
      return new Promise<Answer>((resolve, reject) => {
        waiting.set(id, { resolve, reject, onToken });
        worker.postMessage({ type: "run", id, input, options });
      });
    },
    stop() {
      if (latest && waiting.has(latest)) worker.postMessage({ type: "stop", id: latest });
    },
    dispose() {
      worker.postMessage({ type: "dispose" });
      worker.terminate();
      failAll(new Error("The page was closed."));
    },
  };
}
