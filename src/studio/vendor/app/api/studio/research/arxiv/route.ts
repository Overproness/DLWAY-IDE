import { NextRequest } from "next/server";
import { z } from "zod";
import { requireUser } from "@/lib/api-auth";
import { rateLimit } from "@/lib/rate-limit";
import { safeFetch } from "@/lib/net/safe-fetch";
import { boundedJson } from "@/lib/ai/http";
import { AIError, errorEnvelope } from "@/lib/ai/errors";
import { normalizeArxiv } from "@/lib/research/ingestion/arxivId";
import { RESEARCH_LIMITS } from "@/lib/research/limits";
export const runtime = "nodejs";
const bodySchema = z.object({ id: z.string().max(2048), action: z.enum(["metadata", "pdf"]) }).strict();
let chain = Promise.resolve(); let lastRequestAt = 0;
const cache = new Map<string, { at: number; value: { id: string; title: string; authors: string[]; summary: string } }>();
async function arxivFetch(url: string, bytes: number, signal: AbortSignal): Promise<Response> {
  const previous = chain; let release!: () => void; chain = new Promise(resolve => { release = resolve; });
  await previous;
  try {
    const wait = Math.max(0, 3000 - (Date.now() - lastRequestAt)); if (wait) await new Promise(resolve => setTimeout(resolve, wait));
    signal.throwIfAborted(); lastRequestAt = Date.now();
    return await safeFetch(url, { signal, maxBytes: bytes, headers: { "User-Agent": `DLWAY-Research/1.0 (${process.env.RESEARCH_ARXIV_CONTACT ?? "research paper reproduction; https://github.com/Overproness/DLWAY"})` }, redirectHosts: ["arxiv.org", "export.arxiv.org", "www.arxiv.org"] });
  } finally { release(); }
}
async function metadata(id: string, signal: AbortSignal) {
  const found = cache.get(id); if (found && Date.now() - found.at < 300000) return found.value;
  const response = await arxivFetch(`https://export.arxiv.org/api/query?id_list=${encodeURIComponent(id)}&max_results=1`, 512000, signal);
  if (!response.ok) throw new AIError("ARXIV_METADATA_FAILED", "arXiv metadata lookup failed.", true, 502);
  const xml = await response.text(); if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new AIError("SCHEMA_INVALID", "Unexpected arXiv XML.");
  const { XMLParser } = await import("fast-xml-parser"); const data = new XMLParser({ processEntities: false, ignoreAttributes: false }).parse(xml); const entry = Array.isArray(data.feed?.entry) ? data.feed.entry[0] : data.feed?.entry;
  if (!entry?.id || String(entry.id).includes("errors")) throw new AIError("PAPER_UNAVAILABLE", "arXiv identifier was not found.", false, 404);
  const resolved = normalizeArxiv(String(entry.id)); if (!/v\d+$/.test(resolved)) throw new AIError("SCHEMA_INVALID", "arXiv did not resolve an exact paper version.");
  if (resolved.replace(/v\d+$/, '') !== id.replace(/v\d+$/, '') || /v\d+$/.test(id) && resolved !== id) throw new AIError('SCHEMA_INVALID', 'arXiv metadata does not match the requested paper/version.');
  const authors = Array.isArray(entry.author) ? entry.author : [entry.author];
  const value = { id: resolved, title: String(entry.title ?? "").replace(/\s+/g, " ").trim().slice(0, 1000), authors: authors.slice(0, 100).map((author: { name?: string }) => String(author?.name ?? "").slice(0, 200)), summary: String(entry.summary ?? "").slice(0, 20000) };
  if (cache.size >= 200) cache.delete(cache.keys().next().value!); cache.set(id, { at: Date.now(), value }); return value;
}
export async function POST(request: NextRequest) {
  const auth = await requireUser(request); if (!auth.ok) return auth.response;
  try {
    if (!rateLimit(`research-arxiv:${auth.user.id}`, 6, 60000)) throw new AIError("RATE_LIMITED", "Wait before adding more arXiv papers.", true, 429);
    const parsed = bodySchema.safeParse(await boundedJson(request, 8192)); if (!parsed.success) throw new AIError("SCHEMA_INVALID", "Invalid arXiv request.");
    const id = normalizeArxiv(parsed.data.id), signal = AbortSignal.any([request.signal, AbortSignal.timeout(45000)]);
    let info: Awaited<ReturnType<typeof metadata>>;
    try { info = await metadata(id, signal); } catch (error) { if (parsed.data.action !== "pdf" || !/v\d+$/.test(id)) throw error; info = { id, title: "Metadata unavailable", authors: [], summary: "" }; }
    if (parsed.data.action === "metadata") return Response.json(info);
    const pdf = await arxivFetch(`https://arxiv.org/pdf/${info.id}`, RESEARCH_LIMITS.pdfBytes, signal);
    if (!pdf.ok) throw new AIError("ARXIV_DOWNLOAD_FAILED", "arXiv PDF download failed.", true, 502);
    const bytes = new Uint8Array(await pdf.arrayBuffer()); if (!new TextDecoder().decode(bytes.slice(0, 1024)).includes("%PDF-")) throw new AIError("PAPER_UNREADABLE", "arXiv returned a non-PDF response.");
    const attribution = Buffer.from(JSON.stringify({ title: info.title, authors: info.authors })).toString('base64');
    return new Response(bytes, { headers: { "Content-Type": "application/pdf", "Content-Length": String(bytes.length), "X-Arxiv-Id": info.id, ...(attribution.length <= 8000 ? { 'X-Arxiv-Attribution': attribution } : {}), "Cache-Control": "private, no-store" } });
  } catch (error) { return Response.json(errorEnvelope(error instanceof AIError ? error : new AIError("SCHEMA_INVALID", "Invalid arXiv identifier or response.")), { status: error instanceof AIError ? error.status : 400 }); }
}
