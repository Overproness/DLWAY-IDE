import { AIError } from "./errors";
export async function boundedJson(request: Request, maxBytes: number): Promise<unknown> {
  if (Number(request.headers.get("content-length") ?? 0) > maxBytes) throw new AIError("REQUEST_TOO_LARGE", "Request exceeds the size limit.", false, 413);
  if (!request.body) throw new AIError("SCHEMA_INVALID", "Missing JSON request.");
  const reader = request.body.getReader(); const chunks: Uint8Array[] = []; let size = 0;
  try { while (true) { const { done, value } = await reader.read(); if (done) break; size += value.length; if (size > maxBytes) { await reader.cancel(); throw new AIError("REQUEST_TOO_LARGE", "Request exceeds the size limit.", false, 413); } chunks.push(value); } } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size); let offset = 0; for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); } catch { throw new AIError("SCHEMA_INVALID", "Request must contain valid UTF-8 JSON."); }
}
