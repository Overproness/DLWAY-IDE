import { parsePdfDocument } from "@/lib/dataHub/parse/pdfDocument";
self.onmessage = async (event: MessageEvent<{ buffer: ArrayBuffer; maxPages: number }>) => {
  try { const pages = await parsePdfDocument(event.data.buffer, { maxPages: event.data.maxPages, onPage: (page, total) => self.postMessage({ type: "progress", page, total }) }); self.postMessage({ type: "done", pages }); }
  catch (error) { self.postMessage({ type: "error", message: error instanceof Error ? error.message : "PDF parsing failed." }); }
};
