import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
export function localPdfOptions() {
  if (typeof self === 'undefined') return {};
  const base = '/pdfjs/' + pdfjs.version + '/';
  pdfjs.GlobalWorkerOptions.workerSrc = base + 'pdf.worker.mjs';
  // PDFWorker's browser factory assumes window/document. Parsing runs in a dedicated
  // worker, so supply its child worker explicitly rather than invoking that factory.
  if (typeof document === 'undefined' && typeof Worker !== 'undefined' && !pdfjs.GlobalWorkerOptions.workerPort) pdfjs.GlobalWorkerOptions.workerPort = new Worker(new URL(base + 'pdf.worker.mjs', self.location.origin), { type: 'module' });
  return { useWorkerFetch: true, standardFontDataUrl: base + 'standard_fonts/', cMapUrl: base + 'cmaps/', cMapPacked: true, wasmUrl: base + 'wasm/' };
}
