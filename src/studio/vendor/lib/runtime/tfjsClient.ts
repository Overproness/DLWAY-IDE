// Standalone, non-React extraction of hooks/use-tfjs.tsx's pure id-correlated postMessage/
// onmessage protocol against public/tfjs-worker.js — a supported operation can run with no
// CodeEditor (or any React component) mounted. The Pipelines module's training and evaluation
// steps run through this.
//
// hooks/use-tfjs.tsx and components/studio/CodeEditor.tsx are NOT changed to use it — they're live,
// working features, and consolidating the Code editor onto this shared client is separate follow-on
// work (ticket PIPE-004). The worker's additions for this client (`payload`, `captureModelArtifacts`,
// "model-artifact", "run-error") are additive: use-tfjs.tsx ignores message types it doesn't know.
//
// The message shapes below — outbound "run"; inbound ready/init-error/status/resource-stats/
// output/error/model-saved/model-artifact/metrics/run-error/done — are the wire format of
// use-tfjs.tsx's own protocol, since this talks to the exact same worker script.

/** The worker couldn't load TensorFlow.js or pick a backend (it loads from a CDN). Nothing had run yet, so
 *  trying again is safe, and a dropped connection often mends itself — this is the one failure pipelines retry. */
import { runtimeWorkerUrl } from "@/lib/ai/runtime-assets";
export class TfjsInitError extends Error {
  constructor(message = "TF.js worker failed to initialize.") {
    super(message);
    this.name = "TfjsInitError";
  }
}

export type TfjsClientStatus = "loading" | "ready" | "running" | "error";

export interface TfjsResourceStats {
  numTensors: number;
  numBytes: number;
  numDataBuffers: number;
  numBytesInGPU: number;
  numBytesInGPUAllocated: number;
  numBytesInGPUFree: number;
  backend: string;
  unreliable: boolean;
}

export interface ModelSavedInfo {
  path: string;
  kind: "model" | "checkpoint";
  name: string;
}

/** A model the worker serialized and handed back (see `captureModelArtifacts`). `artifact` is a
 *  lib/ml/modelArtifact.ts ModelArtifactFile; typed loosely so this file stays free of tf imports. */
export interface CapturedModelArtifact {
  name: string;
  artifact: unknown;
}

export interface TfjsRunHandlers {
  onOutput?: (text: string, level?: string) => void;
  onError?: (text: string) => void;
  onDone?: () => void;
  onModelSaved?: (info: ModelSavedInfo) => void;
  onModelArtifact?: (captured: CapturedModelArtifact) => void;
  onMetrics?: (metrics: unknown) => void;
  /** What the run ran on (backend, TensorFlow.js version, flags) and the seed it was seeded with, as the worker says it at the start of a run. */
  onRunInfo?: (info: Record<string, unknown>) => void;
  /** Answers what the script asks with `dlway.pull(request)`: a page of a table, say, so the script need not hold the table. Typed arrays in `value` are moved, not copied, when listed in `transfer`. Throwing sends the error to the script. */
  onPull?: (request: unknown) => Promise<{ value: unknown; transfer?: Transferable[] }> | { value: unknown; transfer?: Transferable[] };
}

export interface TfjsDiskHandles {
  modelsDirHandle?: unknown;
  checkpointsDirHandle?: unknown;
}

export interface TfjsRunRequest {
  code: string;
  isTypeScript?: boolean;
  filename?: string;
  diskHandles?: TfjsDiskHandles | null;
  /** Structured-cloneable data exposed to the script as `dlway.payload`. */
  payload?: unknown;
  /** Have `dlway.saveModel` send the serialized model back through `onModelArtifact`. */
  captureModelArtifacts?: boolean;
}

/** The narrow slice of the real DOM Worker interface this client needs — lets a test supply an
 *  in-memory fake instead of a real Worker, which doesn't exist under Vitest's Node environment
 *  (confirmed: no Playwright/e2e harness, no Worker shim anywhere in __tests__/helpers/). */
export interface TfjsWorkerLike {
  postMessage(message: unknown): void;
  terminate(): void;
  onmessage: ((ev: { data: Record<string, unknown> }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
}

export class TfjsClient {
  private worker: TfjsWorkerLike | null = null;
  private readonly workerFactory: () => TfjsWorkerLike;
  private readonly callbacks = new Map<string, TfjsRunHandlers>();
  private readonly runErrors = new Map<string, string>();
  private readonly pendingRejects = new Set<(err: Error) => void>();
  private runIdCounter = 0;
  private currentStatus: TfjsClientStatus = "loading";
  private readonly statusListeners = new Set<(status: TfjsClientStatus) => void>();

  constructor(opts?: { workerFactory?: () => TfjsWorkerLike }) {
    this.workerFactory = opts?.workerFactory ?? (() => new Worker(runtimeWorkerUrl("/tfjs-worker.js")) as unknown as TfjsWorkerLike);
  }

  get status(): TfjsClientStatus {
    return this.currentStatus;
  }

  onStatusChange(cb: (status: TfjsClientStatus) => void): () => void {
    this.statusListeners.add(cb);
    return () => this.statusListeners.delete(cb);
  }

  private setStatus(status: TfjsClientStatus): void {
    this.currentStatus = status;
    for (const cb of this.statusListeners) cb(status);
  }

  spawn(): void {
    this.setStatus("loading");
    const worker = this.workerFactory();
    this.worker = worker;
    worker.onmessage = (e) => this.handleMessage(e.data);
    worker.onerror = () => {
      // An error before the worker said it was ready is a failure to start; later ones are the script's own.
      const starting = this.currentStatus === "loading";
      this.setStatus("error");
      this.rejectAllPending(starting ? new TfjsInitError("TF.js worker error while starting.") : new Error("TF.js worker error"));
    };
  }

  /** Resolves once the worker has loaded TensorFlow.js and picked a backend; rejects if it failed to
   *  initialize or is terminated first. A run posted earlier would be answered with "Worker not
   *  ready yet", so callers that spawn a fresh worker wait for this before running. */
  waitUntilReady(): Promise<void> {
    if (this.currentStatus === "ready" || this.currentStatus === "running") return Promise.resolve();
    if (this.currentStatus === "error") return Promise.reject(new TfjsInitError());
    return new Promise<void>((resolve, reject) => {
      const rejectOnTerminate = (err: Error) => {
        unsubscribe();
        reject(err);
      };
      const unsubscribe = this.onStatusChange((status) => {
        if (status === "ready" || status === "running") {
          unsubscribe();
          this.pendingRejects.delete(rejectOnTerminate);
          resolve();
        } else if (status === "error") {
          unsubscribe();
          this.pendingRejects.delete(rejectOnTerminate);
          reject(new TfjsInitError());
        }
      });
      this.pendingRejects.add(rejectOnTerminate);
    });
  }

  private rejectAllPending(err: Error): void {
    const pending = [...this.pendingRejects];
    this.pendingRejects.clear();
    for (const reject of pending) reject(err);
  }

  private handleMessage(data: Record<string, unknown>): void {
    const type = data.type as string;
    const id = data.id as string | undefined;

    if (type === "ready") return this.setStatus("ready");
    if (type === "init-error") {
      this.setStatus("error");
      this.rejectAllPending(new TfjsInitError());
      return;
    }
    // "status"/"resource-stats" carry backend/resource telemetry the real hook mirrors into React
    // state for display — no equivalent surface here; a caller that needs it can extend this switch.
    if (type === "status" || type === "resource-stats") return;

    const cb = id ? this.callbacks.get(id) : undefined;
    if (type === "output") {
      const text = data.text as string;
      const level = data.level as string | undefined;
      if (cb) cb.onOutput?.(text, level);
      else this.callbacks.forEach((c) => c.onOutput?.(text, level));
    } else if (type === "error") {
      cb?.onError?.(data.text as string);
    } else if (type === "model-saved") {
      cb?.onModelSaved?.(data as unknown as ModelSavedInfo);
    } else if (type === "model-artifact") {
      cb?.onModelArtifact?.({ name: data.name as string, artifact: data.artifact });
    } else if (type === "metrics") {
      cb?.onMetrics?.((data as { metrics: unknown }).metrics);
    } else if (type === "run-info") {
      cb?.onRunInfo?.((data.info ?? {}) as Record<string, unknown>);
    } else if (type === "pull") {
      this.answerPull(cb, data.requestId, data.request);
    } else if (type === "run-error") {
      if (id) this.runErrors.set(id, String(data.text ?? "The script failed."));
    } else if (type === "done") {
      this.setStatus("ready");
      if (cb && id) {
        cb.onDone?.();
        this.callbacks.delete(id);
      }
    }
  }

  /** The script asked the page for something (dlway.pull): the run's handler answers, or the script is told why it cannot. */
  private answerPull(cb: TfjsRunHandlers | undefined, requestId: unknown, request: unknown): void {
    const worker = this.worker;
    if (!worker) return;
    const reply = (message: Record<string, unknown>, transfer: Transferable[] = []) => {
      // a worker terminated meanwhile has nobody left to hear it
      try {
        (worker as unknown as { postMessage(m: unknown, t?: Transferable[]): void }).postMessage({ type: "pull-result", requestId, ...message }, transfer);
      } catch {
        /* the worker is gone */
      }
    };
    if (!cb?.onPull) return reply({ error: "This run has nothing to answer a pull." });
    void Promise.resolve()
      .then(() => cb.onPull!(request))
      .then(
        (answer) => reply({ value: answer.value }, answer.transfer),
        (err) => reply({ error: err instanceof Error ? err.message : String(err) }),
      );
  }

  /** Resolves once the worker reports "done" for this run, and rejects with the script's error when
   *  it reported one ("run-error") first. Mirrors use-tfjs.tsx's runCode's own id-correlation,
   *  wrapped in a Promise since there's no React re-render loop here to key off `status`. */
  run(request: TfjsRunRequest, handlers: TfjsRunHandlers = {}): Promise<void> {
    if (!this.worker) {
      return Promise.reject(new Error("TfjsClient.run: worker not spawned, call spawn() first."));
    }
    const id = String(++this.runIdCounter);
    const worker = this.worker;
    return new Promise<void>((resolve, reject) => {
      const rejectAndCleanup = (err: Error) => {
        this.pendingRejects.delete(rejectAndCleanup);
        this.callbacks.delete(id);
        this.runErrors.delete(id);
        reject(err);
      };
      this.pendingRejects.add(rejectAndCleanup);
      this.callbacks.set(id, {
        ...handlers,
        onDone: () => {
          this.pendingRejects.delete(rejectAndCleanup);
          const runError = this.runErrors.get(id);
          this.runErrors.delete(id);
          handlers.onDone?.();
          if (runError !== undefined) reject(new Error(runError));
          else resolve();
        },
      });
      this.setStatus("running");
      worker.postMessage({
        type: "run",
        code: request.code,
        id,
        isTypeScript: request.isTypeScript ?? false,
        filename: request.filename ?? "script.js",
        modelsDirHandle: request.diskHandles?.modelsDirHandle ?? null,
        checkpointsDirHandle: request.diskHandles?.checkpointsDirHandle ?? null,
        payload: request.payload,
        captureModelArtifacts: request.captureModelArtifacts === true,
      });
    });
  }

  /** Arbitrary user code runs inside an eval'd AsyncFunction in the worker with no cooperative
   *  cancellation hook (same limitation use-tfjs.tsx's own stop() documents) — the only reliable
   *  way to stop a run mid-flight is to kill the worker outright. Runs still in flight are rejected
   *  rather than left waiting for a "done" that will never come. */
  terminate(): void {
    this.worker?.terminate();
    this.worker = null;
    this.callbacks.clear();
    this.runErrors.clear();
    this.rejectAllPending(new Error("TF.js worker was terminated."));
    this.setStatus("loading");
  }
}
