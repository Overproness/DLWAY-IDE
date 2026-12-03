import { authenticatedPost } from "@/lib/ai/client";
import { RESEARCH_LIMITS } from "../limits";
import { normalizeArxiv } from "./arxivId";
export { normalizeArxiv } from "./arxivId";
export async function downloadArxiv(input: string, signal?: AbortSignal): Promise<{ file: File; id: string; metadata?: { title: string; authors: string[] } }> {
  const response = await authenticatedPost("/api/studio/research/arxiv", { id: normalizeArxiv(input), action: "pdf" }, signal);
  if (!response.ok) { const error = await response.json(); throw new Error(error.message ?? "arXiv download failed."); }
  const blob = await response.blob(); if (blob.size > RESEARCH_LIMITS.pdfBytes) throw new Error("arXiv PDF exceeds 25 MiB.");
  const id = response.headers.get("x-arxiv-id"); if (!id || !/v\d+$/.test(id)) throw new Error("arXiv response did not identify an exact version.");
  const encoded = response.headers.get('x-arxiv-attribution');
  const metadata = encoded ? JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(encoded), c => c.charCodeAt(0)))) : undefined;
  return { file: new File([blob], `${id.replace(/\//g, "-")}.pdf`, { type: "application/pdf" }), id, metadata };
}
