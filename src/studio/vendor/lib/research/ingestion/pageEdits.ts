// Changing the text of one page of a stored source: correcting it by hand, or taking the PDF's own
// text back. Each writes the source's pages once, releases the file they replace, and detaches any
// analysis made from the old text.

import { getBlobByHash, releaseBlob } from "@/lib/dataHub/storage/opfs";
import type { ContentHash } from "@/lib/dataHub/model/types";
import { claimDocument, DOCUMENT_BUSY } from "../documentLock";
import { sha256 } from "../hash";
import { assertResearchOwner, listDocuments, saveDocument } from "../repository";
import { loadPages, storePages } from "../storage";
import type { PaperDocument, PaperPage } from "../types";
import { detachAnalyses } from "./detach";
import { documentAfterPages } from "./ocrPages";
import { applyPageEdit, isUnchanged, type BlockEdit } from "./pageText";

async function withPages(projectId: string, documentId: string, change: (pages: PaperPage[], document: PaperDocument) => Promise<PaperPage[] | null>): Promise<PaperDocument> {
  assertResearchOwner(projectId);
  const release = claimDocument(documentId);
  if (!release) throw new Error(DOCUMENT_BUSY);
  try {
    const document = (await listDocuments(projectId)).find((item) => item.id === documentId);
    if (!document) throw new Error("This source was removed.");
    const pages = await loadPages(document);
    const changed = await change(pages, document);
    if (!changed) return document;
    assertResearchOwner(projectId);
    const parsedHash = await storePages(projectId, document.id, changed);
    const next = documentAfterPages(document, pages, changed, parsedHash);
    await saveDocument(next);
    if (document.parsedHash && document.parsedHash !== parsedHash) await releaseBlob(projectId, document.parsedHash as ContentHash).catch(() => {});
    await detachAnalyses(projectId, document.id);
    return next;
  } finally {
    release();
  }
}

/** Replaces the blocks of one page with `edits`. Nothing is written when they change nothing. */
export function editPageText(projectId: string, documentId: string, pageNumber: number, edits: readonly BlockEdit[], at = Date.now()): Promise<PaperDocument> {
  return withPages(projectId, documentId, async (pages) => {
    const page = pages.find((item) => item.page === pageNumber);
    if (!page) throw new Error(`This source has no page ${pageNumber}.`);
    if (isUnchanged(page, edits)) return null;
    return pages.map((item) => (item.page === pageNumber ? applyPageEdit(item, edits, at) : item));
  });
}

/**
 * Takes one page back to what the PDF itself says: its text layer as the parser reads it, with the
 * page flagged again if it is a scan. An OCR reading, a model's reading and any corrections on the
 * page are dropped. The PDF is parsed again for this (the stored text no longer has the original).
 */
export function restorePageText(
  projectId: string,
  documentId: string,
  pageNumber: number,
  options: { signal?: AbortSignal; extract?: (bytes: ArrayBuffer, signal?: AbortSignal) => Promise<PaperPage[]> } = {},
): Promise<PaperDocument> {
  return withPages(projectId, documentId, async (pages, document) => {
    if (!document.blobHash) throw new Error("The original PDF is not stored in this browser, so the page cannot be read from it again.");
    const blob = await getBlobByHash(projectId, document.blobHash as ContentHash);
    if (!blob) throw new Error("The original PDF is no longer in this browser's storage. Add the PDF again.");
    const bytes = await blob.arrayBuffer();
    if ((await sha256(new Uint8Array(bytes))) !== document.hash) throw new Error("The stored PDF does not match this source. Add the PDF again.");
    const extract = options.extract ?? (async (buffer, signal) => (await import("../workers/dispatch")).extractPdf(buffer, signal));
    const original = (await extract(bytes, options.signal)).find((item) => item.page === pageNumber);
    if (!original) throw new Error(`The PDF has no page ${pageNumber}.`);
    return pages.map((item) => (item.page === pageNumber ? original : item));
  });
}
