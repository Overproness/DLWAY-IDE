/// <reference lib="webworker" />
import { buildLineIndex } from "../parse/lineIndex";
import { dispatchTabularParse } from "./tabularDispatch";
import { dispatchBinaryParse } from "./binaryDispatch";
import { dispatchMediaMeta } from "./mediaDispatch";
import type { ParseBinaryOptions, ParseRequest, ParseResponse, ParseTextOptions } from "./protocol";

const cancelled = new Set<string>();

function post(msg: ParseResponse): void {
  (self as unknown as { postMessage: (m: ParseResponse) => void }).postMessage(msg);
}

async function handleIndex(id: string, file: File, formatId?: string): Promise<void> {
  try {
    const result = await buildLineIndex(
      file,
      (rowsIndexed) => post({ type: "progress", id, stage: "indexing", done: rowsIndexed, unit: "rows" }),
      () => cancelled.has(id),
      { quoteAware: formatId !== "jsonl", ignoreEmptyLines: formatId === "jsonl" },
    );
    post({ type: "result", id, data: { kind: "index", ...result } });
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") return;
    post({ type: "error", id, message: err instanceof Error ? err.message : String(err) });
  } finally {
    cancelled.delete(id);
  }
}

function handleParseText(id: string, text: string, formatId: string, options?: ParseTextOptions): void {
  try {
    const data = dispatchTabularParse(formatId, text, options);
    post({ type: "result", id, data });
  } catch (err) {
    post({ type: "error", id, message: err instanceof Error ? err.message : String(err) });
  }
}

async function handleParseBinary(
  id: string,
  file: File,
  formatId: string,
  options?: ParseBinaryOptions,
): Promise<void> {
  try {
    post({ type: "progress", id, stage: "reading", done: 0, unit: "bytes" });
    const buffer = await file.arrayBuffer();
    post({ type: "progress", id, stage: "parsing", done: 0, unit: "rows" });
    const data = await dispatchBinaryParse(formatId, buffer, { ...options, fileName: options?.fileName ?? file.name });
    post({ type: "result", id, data });
  } catch (err) {
    post({ type: "error", id, message: err instanceof Error ? err.message : String(err) });
  }
}

async function handleParseMediaMeta(id: string, file: File, formatId: string): Promise<void> {
  try {
    const data = await dispatchMediaMeta(formatId, file);
    post({ type: "result", id, data });
  } catch (err) {
    post({ type: "error", id, message: err instanceof Error ? err.message : String(err) });
  }
}

self.onmessage = (e: MessageEvent<ParseRequest>) => {
  const req = e.data;
  if (req.type === "cancel") {
    cancelled.add(req.id);
    return;
  }
  if (req.type === "index") {
    void handleIndex(req.id, req.file, req.formatId);
    return;
  }
  if (req.type === "parse-text") {
    handleParseText(req.id, req.text, req.formatId, req.options);
    return;
  }
  if (req.type === "parse-binary") {
    void handleParseBinary(req.id, req.file, req.formatId, req.options);
    return;
  }
  if (req.type === "parse-media-meta") {
    void handleParseMediaMeta(req.id, req.file, req.formatId);
    return;
  }
};

post({ type: "ready" });
