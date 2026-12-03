// Runs one code step's script in its OWN sandbox worker (the existing JS sandbox or Pyodide worker),
// spawned for the step and terminated when it ends — and the moment the step is cancelled or times
// out, since a running script has no cooperative cancellation. Speaks those workers' existing
// postMessage protocols (see public/js-sandbox-worker.js and public/pyodide-worker.js) rather than
// adding a third one; the PrepFlow "custom code" transform's shared workers can't be cancelled, which
// is why a pipeline step doesn't reuse them.
//
// A worker separates the script from the page; it is NOT a security boundary — the script can still
// make network requests and use as much CPU and memory as the browser allows.

import { runtimeWorkerUrl } from "@/lib/ai/runtime-assets";
export type CodeRuntime = "javascript" | "python";

export interface CodeWorkerLike {
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: ((event: { message?: string }) => void) | null;
  postMessage(message: unknown): void;
  terminate(): void;
}

export class CodeRunCancelled extends Error {
  constructor() {
    super("Cancelled.");
    this.name = "CodeRunCancelled";
  }
}

type Rows = Record<string, unknown>[];
/** What a script hands back: rows, or — for a step with several outputs — an object of rows by output name. */
export type CodeResult = Rows | Record<string, unknown>;

export interface CodeRunInput {
  runtime: CodeRuntime;
  /** The complete script to run (any preamble already added). */
  code: string;
  /** The entry file's name — a JavaScript script's relative `require()`s resolve from it. */
  filename?: string;
  /** Local files a JavaScript script may `require()`, by project path. */
  files?: Record<string, string>;
  /** npm packages (`name@1.2.3`) a JavaScript script may `require()`; the worker loads them before the script runs. */
  packages?: string[];
  /** Where each package (by its "name@1.2.3" entry) has already been loaded to and verified, when it is locked: the worker imports from
   *  these addresses instead of the CDN. */
  packageUrls?: Record<string, string>;
  /** The rows the script reads, or several tables by input name (the step has extra inputs). */
  rows: Rows | Record<string, Rows>;
  timeoutMs: number;
  signal?: AbortSignal;
  /** Test seam: supply an in-memory worker instead of the real one. */
  workerFactory?: (runtime: CodeRuntime) => CodeWorkerLike;
  onOutput?: (text: string, level: "info" | "warn" | "error") => void;
}

const REMOTE_RESULT_MARKER = "__DLWAY_PIPELINE_RESULT__";

/** Whether a Python step would run on an attached remote kernel instead of the browser's own Python. */
export async function pythonRunsRemotely(): Promise<boolean> {
  const { remoteRuntimeSummary } = await import("@/lib/runtime/remoteRuntimeStore");
  return remoteRuntimeSummary().attached;
}

async function runPythonOnAttachedKernel(input: CodeRunInput): Promise<CodeResult | null> {
  if (input.runtime !== "python" || input.workerFactory) return null;
  const { remoteRuntimeSummary, runRemotePython, useRemoteRuntimeStore } = await import("@/lib/runtime/remoteRuntimeStore");
  if (!remoteRuntimeSummary().attached) return null;
  if (input.signal?.aborted) throw new CodeRunCancelled();

  const initialRows = JSON.stringify(input.rows);
  const capture = [
    "import base64 as __dlway_b64",
    "import json as __dlway_json_out",
    "def __dlway_rows(value):",
    "    if hasattr(value, 'to_dict'):",
    "        try: return value.to_dict(orient='records')",
    "        except TypeError: return value.to_dict()",
    "    if isinstance(value, dict): return {str(k): __dlway_rows(v) for k, v in value.items()}",
    "    if isinstance(value, (list, tuple)): return [__dlway_rows(v) for v in value]",
    "    return value",
    `print(${JSON.stringify(REMOTE_RESULT_MARKER)} + __dlway_b64.b64encode(__dlway_json_out.dumps(__dlway_rows(df), default=str).encode('utf-8')).decode('ascii'))`,
  ].join("\n");
  const code = [
    "import json as __dlway_json_in",
    `df = __dlway_json_in.loads(${JSON.stringify(initialRows)})`,
    input.code,
    capture,
  ].join("\n");

  return new Promise<CodeResult>((resolve, reject) => {
    let output = "";
    let error = "";
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      input.signal?.removeEventListener("abort", abort);
      fn();
    };
    const abort = () => {
      void useRemoteRuntimeStore.getState().interrupt();
      finish(() => reject(new CodeRunCancelled()));
    };
    input.signal?.addEventListener("abort", abort, { once: true });
    const runId = runRemotePython(code, {
      onOutput(text) { output += text; },
      onError(text) { error += `${text}\n`; },
      onDone() {
        finish(() => {
          const markerIndex = output.lastIndexOf(REMOTE_RESULT_MARKER);
          const ordinaryOutput = markerIndex >= 0 ? output.slice(0, markerIndex) : output;
          if (ordinaryOutput.trim()) input.onOutput?.(ordinaryOutput, "info");
          if (error.trim()) {
            reject(new Error(error.trim()));
            return;
          }
          if (markerIndex < 0) {
            reject(new Error("The remote Python kernel finished without returning pipeline rows."));
            return;
          }
          const encoded = output.slice(markerIndex + REMOTE_RESULT_MARKER.length).trim().split(/\s/)[0];
          try {
            const json = atob(encoded);
            resolve(JSON.parse(json) as CodeResult);
          } catch {
            reject(new Error("The remote Python result could not be decoded."));
          }
        });
      },
    }, input.timeoutMs);
    if (!runId) {
      input.signal?.removeEventListener("abort", abort);
      reject(new Error("The attached remote Python kernel is not ready."));
    }
  });
}

const WORKER_URL: Record<CodeRuntime, string> = { javascript: "/js-sandbox-worker.js", python: "/pyodide-worker.js" };

function defaultWorker(runtime: CodeRuntime): CodeWorkerLike {
  return new Worker(runtimeWorkerUrl(WORKER_URL[runtime])) as unknown as CodeWorkerLike;
}

interface WorkerMessage {
  type?: string;
  id?: string;
  text?: string;
  data?: unknown;
}

function levelOf(text: string): "info" | "warn" | "error" {
  if (text.startsWith("[error]")) return "error";
  if (text.startsWith("[warn]")) return "warn";
  return "info";
}

/** Resolves to the rows the script produced. Rejects with the script's own error, a timeout message, or CodeRunCancelled. */
export async function runCodeInWorker(input: CodeRunInput): Promise<CodeResult> {
  if (input.signal?.aborted) return Promise.reject(new CodeRunCancelled());

  const remoteResult = await runPythonOnAttachedKernel(input);
  if (remoteResult !== null) return remoteResult;

  return new Promise((resolve, reject) => {
    const worker = (input.workerFactory ?? defaultWorker)(input.runtime);
    const id = `code-${Math.random().toString(36).slice(2, 10)}`;
    let settled = false;
    let started = false;
    let result: CodeResult | null = null;
    let errorText: string | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const finish = (action: () => void) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      input.signal?.removeEventListener("abort", onAbort);
      worker.onmessage = null;
      worker.onerror = null;
      worker.terminate();
      action();
    };
    const onAbort = () => finish(() => reject(new CodeRunCancelled()));
    input.signal?.addEventListener("abort", onAbort);

    // The clock starts when the script does, not while a Python runtime is still loading.
    const startRun = () => {
      if (started) return;
      started = true;
      timer = setTimeout(() => finish(() => reject(new Error(`The code didn't finish within ${Math.round(input.timeoutMs / 1000)} s and was stopped.`))), input.timeoutMs);
      worker.postMessage(
        input.runtime === "javascript"
          ? { type: "run", id, code: input.code, filename: input.filename, hubData: input.rows, fileContents: input.files, ...(input.packages?.length ? { packages: input.packages } : {}), ...(input.packageUrls ? { packageUrls: input.packageUrls } : {}) }
          : { type: "run", id, code: input.code, dataIn: input.rows, dataInName: "df", captureVar: "df" },
      );
    };

    worker.onerror = (event) => finish(() => reject(new Error(event.message ? `The code's worker failed: ${event.message}` : "The code's worker failed.")));
    worker.onmessage = (event) => {
      const m = (event.data ?? {}) as WorkerMessage;
      switch (m.type) {
        case "ready":
          startRun();
          return;
        case "init-error":
          finish(() => reject(new Error(`The ${input.runtime === "python" ? "Python" : "JavaScript"} runtime couldn't start: ${m.text ?? "unknown error"}`)));
          return;
        case "output":
          if (m.id === undefined || m.id === id) {
            const text = m.text ?? "";
            input.onOutput?.(text, levelOf(text));
          }
          return;
        case "result":
        case "data-result":
          if (m.id === id) result = Array.isArray(m.data) ? (m.data as Rows) : m.data !== null && typeof m.data === "object" ? (m.data as Record<string, unknown>) : [];
          return;
        case "error":
          // Python's stderr lines carry no run id; a script error always does.
          if (m.id === id) errorText ??= m.text ?? "The code failed.";
          else if (m.id === undefined && m.text) input.onOutput?.(m.text, "warn");
          return;
        case "done":
          if (m.id !== id) return;
          finish(() => {
            if (errorText !== null) reject(new Error(errorText));
            else if (result === null) reject(new Error(input.runtime === "javascript" ? "The code returned nothing, end it with `return rows;` (an array of row objects)." : "The code left `df` unset, assign the output rows (a list of dicts) to `df`."));
            else resolve(result);
          });
          return;
      }
    };
  });
}
