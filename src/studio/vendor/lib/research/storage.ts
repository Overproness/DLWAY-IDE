import { get, put } from "@/lib/idb/db";
import { openStudioDb } from "@/lib/idb/schema";
import { canUseOpfs, putBlob, getBlobByHash } from "@/lib/dataHub/storage/opfs";
import type { ContentHash } from "@/lib/dataHub/model/types";
import { hashBlob } from "@/lib/dataHub/storage/hash";
import { paperPageSchema } from "./schemas";
import type { PaperDocument, PaperPage } from "./types";

export async function storePages(projectId: string, documentId: string, pages: PaperPage[]): Promise<string | null> {
  const text = JSON.stringify(pages);
  if (canUseOpfs()) return (await putBlob(projectId, new Blob([text], { type: "application/json" }))).hash;
  // Parsed text stays in IndexedDB, never localStorage; raw PDF remains unavailable for export.
  await put(await openStudioDb(), "kv", { key: `research:pages:${documentId}`, projectId, value: pages }); return null;
}
export async function loadPages(document: PaperDocument): Promise<PaperPage[]> {
  let pages: unknown;
  if (document.parsedHash) {
    const blob = await getBlobByHash(document.projectId, document.parsedHash as ContentHash);
    if (!blob) throw new Error("Evidence file not included or browser storage was evicted.");
    const text = await blob.text(); if (await hashBlob(blob) !== document.parsedHash) throw new Error("Parsed source hash mismatch."); pages = JSON.parse(text);
  } else pages = (await get<{ value: unknown }>(await openStudioDb(), "kv", `research:pages:${document.id}`))?.value;
  if (!Array.isArray(pages)) throw new Error("Source text is unavailable. Reattach the paper to inspect evidence.");
  return pages.map(page => paperPageSchema.parse(page));
}
