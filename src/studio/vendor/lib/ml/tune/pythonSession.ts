// A Python session that stays open between calls: the app's Pyodide worker (public/pyodide-worker.js), started once and spoken to over its existing
// messages. Python's globals persist from one call to the next, which is what lets an Optuna study live in Python while the models are trained in
// JavaScript (ask Python for settings, train, tell Python the score).
//
// The pipeline's Python step starts a fresh worker for every run, so it cannot hold a study; this is the long-lived counterpart. Calls run one after
// another.

export interface PythonWorkerLike {
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: ((event: { message?: string }) => void) | null;
  postMessage(message: unknown): void;
  terminate(): void;
}

export type PythonWorkerFactory = () => PythonWorkerLike;

/** What the Optuna driver needs of a Python that stays open between calls: the browser's (PythonSession) or a connected kernel's (./remoteKernelSession.ts). */
export interface PythonSessionLike {
  /** The packages Optuna needs installed, when they are not the browser's pinned ones (see ./optuna.ts). */
  readonly optunaPackages?: readonly string[];
  /** Starts Python (or checks the kernel) and waits until it answers. */
  start(signal?: AbortSignal): Promise<void>;
  /** Makes sure the packages are installed. */
  install(packages: string[], signal?: AbortSignal): Promise<void>;
  /** Runs code in the session's own namespace (variables persist); resolves with `captureVar`'s value when one was asked for. */
  run(code: string, options?: PythonRunOptions): Promise<unknown>;
  terminate(): void;
}

/** A new session each time: a search owns its session and ends it. */
export type PythonSessionFactory = () => PythonSessionLike;

import { runtimeWorkerUrl } from "@/lib/ai/runtime-assets";
export const pyodideWorkerFactory: PythonWorkerFactory = () => new Worker(runtimeWorkerUrl("/pyodide-worker.js")) as unknown as PythonWorkerLike;

export class PythonCancelled extends Error {
  constructor() {
    super("Cancelled.");
    this.name = "PythonCancelled";
  }
}

interface Pending {
  id: number;
  result: unknown;
  hasResult: boolean;
  errors: string[];
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  /** Installing finishes with `install-done`, running with `done`. */
  kind: "run" | "install";
}

export interface PythonRunOptions {
  /** A value handed to the code as a Python object under `dataInName`. */
  dataIn?: unknown;
  dataInName?: string;
  /** The name of a Python variable whose value is handed back (as plain data). */
  captureVar?: string;
  signal?: AbortSignal;
}

const START_TIMEOUT_MS = 180_000;

export class PythonSession implements PythonSessionLike {
  private worker: PythonWorkerLike | null = null;
  private nextId = 1;
  private current: Pending | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly output: string[] = [];

  constructor(private readonly factory: PythonWorkerFactory = pyodideWorkerFactory) {}

  /** Starts Python and waits until it is ready. First use downloads the interpreter. */
  start(signal?: AbortSignal): Promise<void> {
    if (this.worker) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      const worker = this.factory();
      this.worker = worker;
      const timer = setTimeout(() => fail(new Error("Python did not start in time. Check the network connection (the interpreter is downloaded the first time).")), START_TIMEOUT_MS);
      const onAbort = () => fail(new PythonCancelled());
      const cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
      };
      const fail = (error: Error) => {
        cleanup();
        this.terminate();
        reject(error);
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      if (signal?.aborted) return onAbort();
      worker.onmessage = (event) => {
        const message = event.data as { type?: string; text?: string };
        if (message?.type === "ready") {
          cleanup();
          worker.onmessage = (e) => this.onMessage(e.data as Record<string, unknown>);
          resolve();
        } else if (message?.type === "init-error") {
          fail(new Error(`Python could not start: ${message.text ?? "unknown error"}`));
        }
      };
      worker.onerror = (event) => fail(new Error(event.message ?? "The Python worker failed."));
    });
  }

  private onMessage(message: Record<string, unknown>): void {
    const pending = this.current;
    // What Python prints (stdout, and stderr, which the worker sends as an "error" without an id: warnings are not failures).
    if (message.type === "output" || (message.type === "error" && message.id === undefined)) {
      this.output.push(String(message.text ?? ""));
      return;
    }
    if (!pending || (message.id !== undefined && message.id !== pending.id)) return;
    if (message.type === "error") pending.errors.push(String(message.text ?? ""));
    else if (message.type === "data-result") {
      pending.result = message.data;
      pending.hasResult = true;
    } else if (message.type === "done" || message.type === "install-done") {
      this.current = null;
      const failed = pending.errors.length > 0 || (message.type === "install-done" && Array.isArray(message.installed) && message.installed.length === 0);
      if (failed) pending.reject(new Error(pending.errors.join("\n").trim() || "Python reported an error."));
      else pending.resolve(pending.result);
    }
  }

  private call(kind: Pending["kind"], message: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    const run = (): Promise<unknown> =>
      new Promise((resolve, reject) => {
        if (!this.worker) return reject(new Error("Python is not running."));
        if (signal?.aborted) return reject(new PythonCancelled());
        const id = this.nextId++;
        const onAbort = () => {
          // A running Python call cannot be interrupted: the session is ended.
          this.terminate();
          reject(new PythonCancelled());
        };
        signal?.addEventListener("abort", onAbort, { once: true });
        this.current = {
          id,
          kind,
          result: undefined,
          hasResult: false,
          errors: [],
          resolve: (v) => {
            signal?.removeEventListener("abort", onAbort);
            resolve(v);
          },
          reject: (e) => {
            signal?.removeEventListener("abort", onAbort);
            reject(e);
          },
        };
        this.worker.postMessage({ ...message, id });
      });
    const next = this.queue.then(run, run);
    this.queue = next.catch(() => undefined);
    return next;
  }

  /** Installs packages with micropip. */
  async install(packages: string[], signal?: AbortSignal): Promise<void> {
    await this.call("install", { type: "install", packages }, signal);
  }

  /** Runs Python code in the session's own namespace (variables persist). Resolves with `captureVar`'s value, if one was asked for. */
  run(code: string, options: PythonRunOptions = {}): Promise<unknown> {
    return this.call("run", { type: "run", code, ...(options.dataIn !== undefined ? { dataIn: options.dataIn, dataInName: options.dataInName ?? "df" } : {}), ...(options.captureVar ? { captureVar: options.captureVar } : {}) }, options.signal);
  }

  /** What Python printed so far (installs and warnings). */
  get log(): readonly string[] {
    return this.output;
  }

  terminate(): void {
    this.worker?.terminate();
    this.worker = null;
    const pending = this.current;
    this.current = null;
    pending?.reject(new PythonCancelled());
  }
}
