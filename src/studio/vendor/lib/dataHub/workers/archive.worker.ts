/// <reference lib="webworker" />
import { dispatchArchiveExtract } from "./archiveDispatch";
import type { ParseRequest, ParseResponse } from "./protocol";

function post(msg: ParseResponse, transfer?: Transferable[]): void {
  (self as unknown as { postMessage: (m: ParseResponse, transfer?: Transferable[]) => void }).postMessage(
    msg,
    transfer,
  );
}

// One real AbortController per in-flight extraction — a genuine cancellation token threaded all
// the way into dispatchArchiveExtract/extractZip, not just a "don't bother posting the result"
// flag. A cancelled request's controller stays here only as long as extraction is running.
const controllers = new Map<string, AbortController>();

async function handleExtract(id: string, file: File, formatId: string): Promise<void> {
  const controller = new AbortController();
  controllers.set(id, controller);
  try {
    controller.signal.throwIfAborted();
    post({ type: "progress", id, stage: "reading", done: 0, unit: "bytes" });
    const buffer = new Uint8Array(await file.arrayBuffer());
    controller.signal.throwIfAborted();
    post({ type: "progress", id, stage: "extracting", done: 0, unit: "entries" });
    const data = await dispatchArchiveExtract(formatId, buffer, file.name, controller.signal);
    const transfer = data.entries.map((e) => e.data.buffer) as Transferable[];
    post({ type: "result", id, data }, transfer);
  } catch (err) {
    // A genuine cancellation is not an error — matches tabular.worker.ts's own handleIndex
    // precedent for the exact same AbortError-means-"just stop, no error toast" convention.
    if (err instanceof DOMException && err.name === "AbortError") return;
    post({ type: "error", id, message: err instanceof Error ? err.message : String(err) });
  } finally {
    controllers.delete(id);
  }
}

self.onmessage = (e: MessageEvent<ParseRequest>) => {
  const req = e.data;
  if (req.type === "cancel") {
    controllers.get(req.id)?.abort();
    return;
  }
  if (req.type === "extract-archive") {
    void handleExtract(req.id, req.file, req.formatId);
    return;
  }
};

post({ type: "ready" });
