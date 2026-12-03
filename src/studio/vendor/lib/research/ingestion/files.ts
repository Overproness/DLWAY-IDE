import { putBlob, canUseOpfs, releaseBlob } from "@/lib/dataHub/storage/opfs";
import type { ContentHash } from "@/lib/dataHub/model/types";
import { RESEARCH_LIMITS, RESEARCH_VERSIONS } from "../limits";
import { sha256, newId } from "../hash";
import { listDocuments, saveDocument, updateSession, assertResearchOwner } from "../repository";
import { storePages } from "../storage";
import { extractPdf } from "../workers/dispatch";
import { documentOcrState, ocrDiagnostics } from "./ocrPages";
import type { PaperDocument, ResearchSession } from "../types";

export async function validatePdf(file: File): Promise<void> {
  if (file.size === 0 || file.size > RESEARCH_LIMITS.pdfBytes) throw new Error("PDF must be nonempty and at most 25 MiB.");
  if (file.type && !["application/pdf", "application/octet-stream"].includes(file.type)) throw new Error("Expected a PDF file.");
  if (!new TextDecoder().decode(await file.slice(0, 1024).arrayBuffer()).includes("%PDF-")) throw new Error("File does not contain a PDF header.");
}
export interface IngestOutcome { filename: string; document?: PaperDocument; error?: string; duplicate?: boolean; }
export async function ingestFiles(session: ResearchSession, files: File[], options: { signal?: AbortSignal; onProgress?: (file: string, page: number, total: number) => void; arxivId?: string; sourceInput?: string; metadata?: { title: string; authors: string[] } } = {}): Promise<{ session: ResearchSession; outcomes: IngestOutcome[] }> {
  const documents = await listDocuments(session.projectId); const outcomes: IngestOutcome[] = [];
  let next = session; let totalBytes = documents.filter(d => session.assignments.some(a => a.documentId === d.id)).reduce((sum, d) => sum + d.size, 0);
  let totalPages = documents.filter(d => session.assignments.some(a => a.documentId === d.id)).reduce((sum, d) => sum + d.pageCount, 0);
  // Sequential admission bounds buffers and makes incremental byte/page accounting exact.
  for (const file of files) {
    let storedHash: ContentHash | null = null; let parsedHash: string | null = null; let durableDocument = false;
    try {
      options.signal?.throwIfAborted(); assertResearchOwner(session.projectId); await validatePdf(file);
      const bytes = await file.arrayBuffer(); const hash = await sha256(new Uint8Array(bytes));
      const duplicate = documents.find(d => d.hash === hash);
      if (duplicate) {
        if (!next.assignments.some(a => a.documentId === duplicate.id)) { if (next.assignments.length >= RESEARCH_LIMITS.documents || totalBytes + duplicate.size > RESEARCH_LIMITS.sourceBytes || totalPages + duplicate.pageCount > RESEARCH_LIMITS.sessionPages) throw new Error("Session source limits exceeded."); next = await updateSession(next, { assignments: [...next.assignments, { documentId: duplicate.id, role: "reference", parentId: null, included: true }], state: "draft", latestSpecId: null }); totalBytes += duplicate.size; totalPages += duplicate.pageCount; }
        outcomes.push({ filename: file.name, document: duplicate, duplicate: true }); continue;
      }
      if (next.assignments.length >= RESEARCH_LIMITS.documents || totalBytes + file.size > RESEARCH_LIMITS.sourceBytes) throw new Error("Session source limits exceeded.");
      const pages = await extractPdf(bytes, options.signal, (page, total) => options.onProgress?.(file.name, page, total));
      if (totalPages + pages.length > RESEARCH_LIMITS.sessionPages) throw new Error("Session exceeds the 500-page limit.");
      assertResearchOwner(session.projectId);
      if (canUseOpfs()) storedHash = (await putBlob(session.projectId, file, { signal: options.signal })).hash;
      const documentId = newId("paper"); parsedHash = await storePages(session.projectId, documentId, pages);
      const document: PaperDocument = { schemaVersion: 1, id: documentId, projectId: session.projectId, hash, blobHash: storedHash, parsedHash, filename: file.name, source: options.arxivId ? "arxiv" : "pdf", sourceInput: options.sourceInput ?? file.name, arxivId: options.arxivId ?? null, title: options.metadata?.title || pages[0]?.blocks.find(b => b.text.length > 10)?.text || file.name, authors: options.metadata?.authors ?? [], size: file.size, pageCount: pages.length, parserVersion: RESEARCH_VERSIONS.parser, status: pages.every(p => p.needsOcr) ? "needs_ocr" : "ready", diagnostics: [...ocrDiagnostics(pages), ...(!storedHash ? ["Source only: PDF bytes could not be persisted; parsed text is saved in IndexedDB."] : [])], ocr: documentOcrState(pages), createdAt: Date.now() };
      await saveDocument(document); durableDocument = true; documents.push(document);
      next = await updateSession(next, { assignments: [...next.assignments, { documentId: document.id, role: "reference", parentId: null, included: true }], latestSpecId: null, state: "draft" });
      totalBytes += file.size; totalPages += pages.length; outcomes.push({ filename: file.name, document });
    } catch (error) {
      if (storedHash && !durableDocument) await releaseBlob(session.projectId, storedHash);
      if (parsedHash && !durableDocument) await releaseBlob(session.projectId, parsedHash as ContentHash);
      if (options.signal?.aborted) break;
      outcomes.push({ filename: file.name, error: error instanceof Error ? error.message : "Paper import failed." });
    }
  }
  return { session: next, outcomes };
}
