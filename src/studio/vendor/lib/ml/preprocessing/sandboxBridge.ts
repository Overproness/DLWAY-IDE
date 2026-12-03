// Non-hook clients for the existing Pyodide / JS sandbox Web Workers (public/pyodide-worker.js,
// public/js-sandbox-worker.js) — same postMessage protocol usePyodide()/useJSSandbox() already
// use, just without the React hook wrapper, since the custom_code transform runs from
// PipelineRunner (plain lib code), not a component. Reuses the sandboxes as-is rather than
// building a third execution environment (see PLAN 3.17's "reuse the Claude Code sandbox infra"
// instruction, and the deviation note in transforms/code/customCode.ts).

import { runtimeWorkerUrl } from "@/lib/ai/runtime-assets";
export type SandboxRow = Record<string, unknown>;

interface WorkerHandle {
  worker: Worker;
  ready: Promise<void>;
}

let pyodideHandle: WorkerHandle | null = null;
let jsHandle: WorkerHandle | null = null;
let runCounter = 0;
const REMOTE_RESULT_MARKER = "__DLWAY_PREPFLOW_RESULT__";

function ensurePyodideWorker(): WorkerHandle {
  if (!pyodideHandle) {
    const worker = new Worker(runtimeWorkerUrl("/pyodide-worker.js"));
    const ready = new Promise<void>((resolve, reject) => {
      const handler = (e: MessageEvent) => {
        if (e.data?.type === "ready") { worker.removeEventListener("message", handler); resolve(); }
        else if (e.data?.type === "init-error") { worker.removeEventListener("message", handler); reject(new Error(e.data.text || "Pyodide failed to initialize")); }
      };
      worker.addEventListener("message", handler);
    });
    pyodideHandle = { worker, ready };
  }
  return pyodideHandle;
}

function ensureJsWorker(): WorkerHandle {
  if (!jsHandle) {
    const worker = new Worker(runtimeWorkerUrl("/js-sandbox-worker.js"));
    const ready = new Promise<void>((resolve) => {
      const handler = (e: MessageEvent) => {
        if (e.data?.type === "ready") { worker.removeEventListener("message", handler); resolve(); }
      };
      worker.addEventListener("message", handler);
    });
    jsHandle = { worker, ready };
  }
  return jsHandle;
}

/** Runs Python code against `records` bound to a `df` global (a list of row dicts); the code
 *  must reassign `df` to the transformed rows, which are read back after execution. */
export async function runPythonOnRecords(code: string, records: SandboxRow[], timeoutMs = 30000, options: { loadPackages?: boolean } = {}): Promise<SandboxRow[]> {
  const { remoteRuntimeSummary, runRemotePython } = await import("@/lib/runtime/remoteRuntimeStore");
  if (remoteRuntimeSummary().attached) {
    const source = [
      "import base64 as __dlway_b64",
      "import json as __dlway_json",
      `df = __dlway_json.loads(${JSON.stringify(JSON.stringify(records))})`,
      code,
      "if hasattr(df, 'to_dict'):",
      "    df = df.to_dict(orient='records')",
      `print(${JSON.stringify(REMOTE_RESULT_MARKER)} + __dlway_b64.b64encode(__dlway_json.dumps(df, default=str).encode('utf-8')).decode('ascii'))`,
    ].join("\n");
    return new Promise<SandboxRow[]>((resolve, reject) => {
      let output = "";
      let error = "";
      const runId = runRemotePython(source, {
        onOutput(text) { output += text; },
        onError(text) { error += `${text}\n`; },
        onDone() {
          if (error.trim()) {
            reject(new Error(error.trim()));
            return;
          }
          const index = output.lastIndexOf(REMOTE_RESULT_MARKER);
          if (index < 0) {
            reject(new Error("The remote Python kernel finished without returning PrepFlow rows."));
            return;
          }
          try {
            const encoded = output.slice(index + REMOTE_RESULT_MARKER.length).trim().split(/\s/)[0];
            const value = JSON.parse(atob(encoded)) as unknown;
            if (!Array.isArray(value)) throw new Error("Custom Python must leave df as rows or a DataFrame.");
            resolve(value as SandboxRow[]);
          } catch (reason) {
            reject(reason instanceof Error ? reason : new Error("The remote PrepFlow result could not be decoded."));
          }
        },
      }, timeoutMs);
      if (!runId) reject(new Error("The attached remote Python kernel is not ready."));
    });
  }

  const { worker, ready } = ensurePyodideWorker();
  await ready;
  const id = String(++runCounter);
  return new Promise((resolve, reject) => {
    let settled = false;
    let resultData: SandboxRow[] | null = null;
    const timeout = setTimeout(() => {
      if (settled) return;
      settled = true;
      worker.removeEventListener("message", handler);
      reject(new Error("Custom Python step timed out"));
    }, timeoutMs);

    const handler = (e: MessageEvent) => {
      const msg = e.data;
      if (msg?.id !== id) return;
      if (msg.type === "data-result") {
        resultData = Array.isArray(msg.data) ? msg.data : [];
      } else if (msg.type === "error") {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        worker.removeEventListener("message", handler);
        reject(new Error(msg.text || "Python execution error"));
      } else if (msg.type === "done") {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        worker.removeEventListener("message", handler);
        resolve(resultData ?? []);
      }
    };
    worker.addEventListener("message", handler);
    // loadPackages: the packages the code imports (numpy, pandas, scipy, scikit-learn…) are fetched first, as they are on a Python kernel where they are just there.
    worker.postMessage({ type: "run", id, code, dataIn: records, dataInName: "df", captureVar: "df", ...(options.loadPackages ? { loadPackages: true } : {}) });
  });
}

/** Runs JS code against `records` exposed as the `hubData` global; the code must end with
 *  `return <transformed rows>`. */
export async function runJsOnRecords(code: string, records: SandboxRow[], timeoutMs = 30000): Promise<SandboxRow[]> {
  const { worker, ready } = ensureJsWorker();
  await ready;
  const id = String(++runCounter);
  return new Promise((resolve, reject) => {
    let settled = false;
    let resultData: SandboxRow[] | null = null;
    const timeout = setTimeout(() => {
      if (settled) return;
      settled = true;
      worker.removeEventListener("message", handler);
      reject(new Error("Custom JavaScript step timed out"));
    }, timeoutMs);

    const handler = (e: MessageEvent) => {
      const msg = e.data;
      if (msg?.id !== id) return;
      if (msg.type === "result") {
        resultData = Array.isArray(msg.data) ? msg.data : [];
      } else if (msg.type === "error") {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        worker.removeEventListener("message", handler);
        reject(new Error(msg.text || "JavaScript execution error"));
      } else if (msg.type === "done") {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        worker.removeEventListener("message", handler);
        resolve(resultData ?? []);
      }
    };
    worker.addEventListener("message", handler);
    worker.postMessage({ type: "run", id, code, hubData: records });
  });
}
