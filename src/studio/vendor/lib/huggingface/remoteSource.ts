// Query-in-place for Hugging Face Parquet: registers each file with DuckDB-wasm as an HTTP file so
// SQL reads only the byte ranges it needs.
//
// Public datasets: the stable URL is handed to DuckDB as-is (its HTTP reader follows the Hub's
// redirect to storage).
//
// Private and gated datasets: DuckDB's HTTP reader can't attach an Authorization header, so the
// browser resolves each stable URL once with the token — a one-byte range request — and hands
// DuckDB the short-lived signed storage URL it redirected to. The token itself never reaches
// DuckDB. Signed links expire, so they're cached for a limited time and re-derived per session.

import { quoteLiteral } from "../dataHub/engine/sql";
import type { EngineHandle } from "../dataHub/engine/types";
import type { RemoteParquetRef } from "../dataHub/model/types";
import { HfError, hfFetch, isHfHost, type HfRequestOptions } from "./hubClient";

/** Comfortably inside the Hub's signed-URL lifetime. */
const SIGNED_URL_TTL_MS = 30 * 60 * 1000;
const signedCache = new Map<string, { url: string; at: number }>();

export async function resolveSignedUrl(url: string, opts: HfRequestOptions & { now?: number } = {}): Promise<string> {
  const now = opts.now ?? Date.now();
  const cached = signedCache.get(url);
  if (cached && now - cached.at < SIGNED_URL_TTL_MS) return cached.url;

  const res = await hfFetch(url, { ...opts, headers: { Range: "bytes=0-0" } });
  if (!res.ok && res.status !== 206) {
    if (res.status === 401) throw new HfError("Hugging Face rejected the token for this dataset. Update it in the Hugging Face source.", 401, "auth");
    if (res.status === 403) throw new HfError("This dataset's terms haven't been accepted for your account. Accept them on huggingface.co, then reopen it.", 403, "gated");
    throw new HfError(`Hugging Face returned ${res.status} for a Parquet file.`, res.status, "other");
  }
  await res.body?.cancel().catch(() => {});
  const finalUrl = res.url || url;
  if (isHfHost(finalUrl)) {
    // No redirect happened, so the file is only readable with the token — which DuckDB can't send.
    throw new HfError("This private dataset can't be queried in place because its files aren't served from signed links. Download it into DLWAY instead.", null, "other");
  }
  signedCache.set(url, { url: finalUrl, at: now });
  return finalUrl;
}

/** Registers every file of a remote asset and returns a FROM-clause reference over all of them. */
export async function registerRemoteParquet(
  engine: EngineHandle,
  remote: RemoteParquetRef,
  nameBase: string,
  opts: HfRequestOptions = {},
): Promise<string> {
  if (remote.files.length === 0) throw new Error("This remote dataset lists no Parquet files.");
  if (remote.requiresToken && !opts.token) {
    throw new HfError("This dataset is private or gated. Add your Hugging Face token (Add data → Hugging Face) to open it.", 401, "auth");
  }
  const names: string[] = [];
  for (let i = 0; i < remote.files.length; i++) {
    const file = remote.files[i];
    const url = remote.requiresToken ? await resolveSignedUrl(file.url, opts) : file.url;
    const name = `${nameBase}-${i}.parquet`;
    await engine.registerFileURL(name, url);
    names.push(name);
  }
  return `read_parquet([${names.map(quoteLiteral).join(", ")}], union_by_name = true)`;
}

/** Test-only. */
export function clearSignedUrlCacheForTests(): void {
  signedCache.clear();
}
