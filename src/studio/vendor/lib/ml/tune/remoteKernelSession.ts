// The same long-lived Python session as ./pythonSession.ts, but kept in the Jupyter kernel the person connected (Kaggle, Colab, their own server) instead of
// in the browser. Variables persist in the kernel between calls, so an Optuna study lives there while the models are trained in the browser.
//
// What it is for: Optuna's `pip install` and its whole sampler zoo on a real Python, with no interpreter to download into the page. Trials are still trained
// in the browser; only the choosing of settings happens on the kernel.
//
// Data goes in as base64 of JSON and is decoded by Python (never spliced into code); a value comes back as one marked line on stdout.

import { PythonCancelled, type PythonRunOptions, type PythonSessionLike } from "./pythonSession";

/** What the session needs of the remote runtime store: run code and stream its output, and stop a run. */
export interface RemoteKernelDeps {
  /** Starts running `code` and returns its id, or null when no kernel is connected. `onDone` is called once, last. */
  execute(code: string, handlers: { onOutput(text: string): void; onError(text: string): void; onDone(): void }, timeoutMs: number): string | null;
  interrupt(): Promise<void>;
}

/** The connected kernel, from the app's remote runtime store (loaded when needed: the store pulls in the whole remote-runtime client). */
async function storeDeps(): Promise<RemoteKernelDeps> {
  const { useRemoteRuntimeStore } = await import("@/lib/runtime/remoteRuntimeStore");
  return {
    // Not the project files: only a few lines of code and data go over, once per trial.
    execute: (code, handlers, timeoutMs) => {
      const state = useRemoteRuntimeStore.getState();
      if (!state.config || !state.kernel) return null;
      return state.execute(code, handlers, timeoutMs, { syncProject: false });
    },
    interrupt: () => useRemoteRuntimeStore.getState().interrupt(),
  };
}

export const RESULT_MARKER = "@@DLWAY-RESULT@@";
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;
const RUN_TIMEOUT_MS = 120_000;
/** Installing can take a few minutes on a fresh server. */
const INSTALL_TIMEOUT_MS = 900_000;

function toBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/** The Python that runs a call: decodes the data, runs the code, prints the captured value. Exported for tests. */
export function wrapCall(code: string, options: PythonRunOptions = {}): string {
  const lines = ["import base64 as _dlway_b64, json as _dlway_json"];
  if (options.dataIn !== undefined) {
    const name = options.dataInName ?? "df";
    if (!IDENTIFIER.test(name)) throw new Error(`"${name}" is not a Python name.`);
    lines.push(`${name} = _dlway_json.loads(_dlway_b64.b64decode("${toBase64(JSON.stringify(options.dataIn))}").decode("utf-8"))`);
  }
  lines.push(code);
  if (options.captureVar) {
    if (!IDENTIFIER.test(options.captureVar)) throw new Error(`"${options.captureVar}" is not a Python name.`);
    lines.push(`print(${JSON.stringify(RESULT_MARKER)} + _dlway_json.dumps(${options.captureVar}, default=str))`);
  }
  return lines.join("\n");
}

// Installs a package only when the kernel does not have it already (the import name is the package name without its version).
const INSTALL_CODE = `
import importlib.util as _dlway_iu, subprocess as _dlway_sp, sys as _dlway_sys
for _pkg in _dlway_pkgs:
    _name = _pkg.split("==")[0].split(">=")[0].replace("-", "_")
    if _dlway_iu.find_spec(_name) is None:
        print("Installing " + _pkg + "…")
        _dlway_sp.check_call([_dlway_sys.executable, "-m", "pip", "install", "--quiet", _pkg])
`;

export class RemoteKernelSession implements PythonSessionLike {
  /** A real environment takes whatever Optuna is current: only the browser's Python needs it pinned. */
  readonly optunaPackages = ["optuna"];

  private deps: RemoteKernelDeps | null;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly output: string[] = [];
  private ended = false;
  private interruptCurrent: (() => void) | null = null;

  constructor(deps?: RemoteKernelDeps) {
    this.deps = deps ?? null;
  }

  /** Checks that a kernel is connected and answering. */
  async start(signal?: AbortSignal): Promise<void> {
    this.deps ??= await storeDeps();
    await this.call("import sys\nprint('Python ' + sys.version.split()[0])", { signal }, RUN_TIMEOUT_MS);
  }

  async install(packages: string[], signal?: AbortSignal): Promise<void> {
    await this.call(INSTALL_CODE, { dataIn: packages, dataInName: "_dlway_pkgs", signal }, INSTALL_TIMEOUT_MS);
  }

  run(code: string, options: PythonRunOptions = {}): Promise<unknown> {
    return this.call(code, options, RUN_TIMEOUT_MS);
  }

  /** What the kernel printed (installs, warnings), without the captured values. */
  get log(): readonly string[] {
    return this.output;
  }

  /** Ends the session: stops a call in progress. The study stays in the kernel's memory until it restarts, which does no harm. */
  terminate(): void {
    this.ended = true;
    this.interruptCurrent?.();
  }

  private call(code: string, options: PythonRunOptions, timeoutMs: number): Promise<unknown> {
    const deps = this.deps;
    if (!deps) return Promise.reject(new Error("The remote kernel session was not started."));
    const wrapped = wrapCall(code, options);
    const { signal } = options;
    // One call at a time: the kernel refuses a second while one runs. A call that is stopped still holds its place until the kernel reports it done.
    let release!: () => void;
    const finished = new Promise<void>((resolve) => (release = resolve));
    const turn = this.queue;
    this.queue = turn.then(() => finished);
    return turn.then(
      () =>
        new Promise<unknown>((resolve, reject) => {
          if (this.ended || signal?.aborted) {
            release();
            return reject(new PythonCancelled());
          }
          let text = "";
          const errors: string[] = [];
          let stopped = false;
          const stop = () => {
            if (stopped) return;
            stopped = true;
            this.interruptCurrent = null;
            void deps.interrupt().catch(() => undefined);
            reject(new PythonCancelled());
          };
          this.interruptCurrent = stop;
          signal?.addEventListener("abort", stop, { once: true });
          const id = deps.execute(
            wrapped,
            {
              onOutput: (chunk) => {
                text += chunk;
              },
              onError: (message) => errors.push(message),
              onDone: () => {
                signal?.removeEventListener("abort", stop);
                this.interruptCurrent = null;
                release();
                if (stopped) return;
                if (errors.length > 0) return reject(new Error(errors.join("\n").trim() || "Python reported an error."));
                const at = text.lastIndexOf(RESULT_MARKER);
                const printed = at >= 0 ? text.slice(0, at) + text.slice(at + RESULT_MARKER.length).replace(/^[^\n]*\n?/, "") : text;
                for (const line of printed.split("\n")) if (line.trim()) this.output.push(line);
                if (at < 0) return resolve(undefined);
                try {
                  resolve(JSON.parse(text.slice(at + RESULT_MARKER.length).split("\n")[0]));
                } catch {
                  reject(new Error("The kernel's answer could not be read."));
                }
              },
            },
            timeoutMs,
          );
          if (id === null) {
            signal?.removeEventListener("abort", stop);
            this.interruptCurrent = null;
            release();
            stopped = true;
            reject(new Error("No remote Python kernel is connected. Connect one from the Python runtime button, or run Optuna in the browser."));
          }
        }),
    );
  }
}

/** A session for the connected kernel. */
export function remoteKernelSession(deps?: RemoteKernelDeps): PythonSessionLike {
  return new RemoteKernelSession(deps);
}
