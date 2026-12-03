// A model run in a sandboxed frame of its own, asked questions from here. The Studio has no ONNX Runtime of its own (its scripts are held to its own policy), and the page a model
// ships in loads ONNX Runtime Web, so whatever has to be known about an ONNX model (that it gives TensorFlow.js's numbers, what an imported one answers to the sample inputs, whether the
// checks pass) is asked of it where it will run: in the same frame the preview uses, given the bundle's own files, with ONNX Runtime's engine handed over because the frame may not
// fetch it. The frame is made for the question and goes when the model is let go.

import type { BundleFile } from "../bundle/files";
import type { BundleManifest } from "../bundle/manifest";
import { FRAME_CHANNEL, FRAME_SANDBOX, FRAME_SRC, filesOf } from "../frame";
import type { LoadedModel } from "../runtime/loaded";
import { loadOrtEngine } from "./engine";

const OPEN_MS = 180_000;
const CALL_MS = 120_000;

interface Pending {
  resolve: (value: never) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export interface RemoteOptions {
  /** Where the frame's page is. A test that has no browser passes its own. */
  document?: Document;
}

/** What a model run in a frame answers to: a loaded model, as the runtime makes one, whose work is done in the frame. */
export type RemoteModel = LoadedModel;

/** Loads an ONNX bundle's model in a frame of its own. Throws, with the frame's reason, when it does not load. */
export async function openRemoteModel(bundle: { files: BundleFile[]; manifest: BundleManifest }, options: RemoteOptions = {}): Promise<RemoteModel> {
  const doc = options.document ?? document;
  const frame = doc.createElement("iframe");
  frame.title = "A model, run to be checked";
  frame.setAttribute("sandbox", FRAME_SANDBOX);
  frame.setAttribute("aria-hidden", "true");
  frame.tabIndex = -1;
  // The query only tells this page from the preview in a list of frames; the frame is out of sight.
  frame.src = `${FRAME_SRC}?check`;
  Object.assign(frame.style, { position: "fixed", width: "1px", height: "1px", left: "-10px", top: "-10px", border: "0", opacity: "0", pointerEvents: "none" });
  doc.body.appendChild(frame);

  const pending = new Map<string, Pending>();
  let counter = 0;
  let closed = false;
  let onReady: () => void = () => undefined;
  const ready = new Promise<void>((resolve) => (onReady = resolve));

  const failAll = (error: Error) => {
    for (const [id, waiting] of pending) {
      clearTimeout(waiting.timer);
      waiting.reject(error);
      pending.delete(id);
    }
  };

  const onMessage = (event: MessageEvent) => {
    if (event.source !== frame.contentWindow) return;
    const data = event.data as { channel?: string; type?: string; id?: string; message?: string; value?: unknown; backend?: string; parameterCount?: number } | null;
    if (!data || data.channel !== FRAME_CHANNEL) return;
    if (data.type === "ready") return onReady();
    const waiting = data.id ? pending.get(data.id) : undefined;
    if (data.type === "error") {
      if (waiting && data.id) {
        clearTimeout(waiting.timer);
        pending.delete(data.id);
        waiting.reject(new Error(String(data.message ?? "An error in the frame.")));
      }
      return;
    }
    if (waiting && data.id && (data.type === "remote-opened" || data.type === "remote-result" || data.type === "remote-closed")) {
      clearTimeout(waiting.timer);
      pending.delete(data.id);
      waiting.resolve((data.type === "remote-opened" ? { backend: data.backend, parameterCount: data.parameterCount } : data.value) as never);
    }
  };
  window.addEventListener("message", onMessage);

  const dispose = () => {
    if (closed) return;
    closed = true;
    window.removeEventListener("message", onMessage);
    failAll(new Error("The model was let go."));
    frame.remove();
  };

  const ask = <T>(type: string, payload: Record<string, unknown>, ms: number): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      if (closed) return reject(new Error("The model was let go."));
      const id = `r${++counter}`;
      const timer = setTimeout(() => {
        if (pending.delete(id)) reject(new Error("The model did not answer in time."));
      }, ms);
      pending.set(id, { resolve: resolve as (value: never) => void, reject, timer });
      frame.contentWindow?.postMessage({ channel: FRAME_CHANNEL, type, id, ...payload }, "*");
    });

  try {
    await Promise.race([ready, new Promise<never>((_, reject) => setTimeout(() => reject(new Error("The frame did not start.")), OPEN_MS))]);
    const engine = await loadOrtEngine();
    const opened = await ask<{ backend: string; parameterCount: number }>("remote-open", { files: filesOf(bundle), ort: engine }, OPEN_MS);
    const call = <T>(method: string, ...args: unknown[]) => ask<T>("remote-call", { method, args }, CALL_MS);
    return {
      manifest: bundle.manifest,
      signature: bundle.manifest.signature,
      backend: opened.backend,
      parameterCount: opened.parameterCount,
      predictRaw: (input) => call("predictRaw", input),
      predictZeros: (shape) => call("predictZeros", shape),
      predictTensor: (input) => call("predictTensor", input),
      predict: (input) => call("predict", input),
      runTests: () => call("runTests"),
      dispose,
    };
  } catch (error) {
    dispose();
    throw error;
  }
}
