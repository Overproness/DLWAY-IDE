// Browser-side helper wrapping the two authenticated fetches ("download the zip" + "look up the
// current version for update-tracking") that both real Kaggle-import call sites need:
// DataHub.tsx's own background "kaggleImport" job, and AddDataWizard.tsx's inline per-file-status
// flow. Extracted here once both needed the identical logic, rather than copy-pasted a second time.

import { canResumeDownloads, downloadId, fetchResumable, forgetDownload, sweepStaleDownloads } from "@/lib/net/downloads/fetchFile";
import { chunkBytesForLimit, downloadControls, getDownloadLimit } from "@/lib/net/importPace";
import { readBody } from "@/lib/net/readBody";

export interface KaggleDownloadResult {
  file: File;
  /**
   * The download's partial files stay in browser storage until the file has been read: call this when the import is done with `file` (it is safe to call twice, and to
   * not call; a download nobody asks for again is cleared after a week). Absent when the file was not kept that way.
   */
  release?: () => Promise<void>;
  /** Kaggle's own version number at import time, when the detail lookup succeeded — lets a later
   *  "check for updates" tell whether a newer version exists upstream. */
  versionNumber: number | null | undefined;
  upstreamLastUpdated: string | null | undefined;
  licenseName: string | null | undefined;
}

/** `getToken` is injected rather than imported directly since the two callers resolve it two
 *  different ways: a reactive `useAccountStore` hook value in a component, or a point-in-time
 *  `useAccountStore.getState().getValidToken()` read from inside a background job handler. */
/** The download in parts, kept in browser storage: a dropped connection or a reload carries on from the last whole part, and the dataset is not bounded by one request. */
async function downloadInParts(
  ownerSlug: string,
  datasetSlug: string,
  getToken: () => Promise<string | null>,
  signal: AbortSignal | undefined,
  onProgress: ((bytes: number, total: number | undefined) => void) | undefined,
  onWaiting: (() => void) | undefined,
): Promise<{ kind: "ok"; file: File; release: () => Promise<void> } | { kind: "unsupported" } | { kind: "failed"; reason: string }> {
  const id = downloadId("kaggle", `${ownerSlug}/${datasetSlug}`);
  let unsupported = false;
  let serverSaid: string | null = null;
  const result = await fetchResumable({
    id,
    url: `/api/studio/kaggle/datasets/download-range?ownerSlug=${encodeURIComponent(ownerSlug)}&datasetSlug=${encodeURIComponent(datasetSlug)}`,
    signal,
    // The person's speed cap (Settings → Data saver), if they set one.
    controls: downloadControls(),
    chunkBytes: chunkBytesForLimit(getDownloadLimit()),
    // The sign-in token is read again for every part: a long download outlives one token.
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const token = await getToken();
      if (!token) throw new Error("Sign in is required to import from Kaggle.");
      const response = await fetch(input, { ...init, headers: { ...(init?.headers as Record<string, string> | undefined), Authorization: `Bearer ${token}` } });
      if (!response.ok && response.status !== 416 && response.headers.get("content-type")?.includes("application/json")) {
        const body = (await response.clone().json().catch(() => null)) as { error?: string; code?: string } | null;
        if (body?.code === "range-unsupported") unsupported = true;
        else if (body?.error) serverSaid = body.error;
      }
      return response;
    }) as typeof fetch,
    onProgress: (done, total) => onProgress?.(done, total ?? undefined),
    onStatus: (record) => {
      if (record.status === "waiting-for-network") onWaiting?.();
    },
  });
  if (!result.ok) {
    if (unsupported) {
      await forgetDownload(id);
      return { kind: "unsupported" };
    }
    if (signal?.aborted) {
      await forgetDownload(id);
      throw new DOMException("Aborted", "AbortError");
    }
    return { kind: "failed", reason: serverSaid ?? result.reason };
  }
  return { kind: "ok", file: new File([result.blob], `${datasetSlug}.zip`, { type: "application/zip" }), release: () => forgetDownload(id) };
}

export async function downloadKaggleDataset(
  ownerSlug: string,
  datasetSlug: string,
  getToken: () => Promise<string | null>,
  signal?: AbortSignal,
  /** Bytes received so far, and the Content-Length when the response carries one. */
  onProgress?: (bytes: number, total: number | undefined) => void,
  /** The download is waiting for the connection to come back. */
  onWaiting?: () => void,
): Promise<KaggleDownloadResult> {
  const token = await getToken();
  if (!token) throw new Error("Sign in is required to import from Kaggle.");

  // In parts when this browser can keep them (no size cap, resumes); otherwise, or when Kaggle will not serve parts, the whole archive through one request as before.
  let file: File | null = null;
  let release: (() => Promise<void>) | undefined;
  if (canResumeDownloads()) {
    await sweepStaleDownloads().catch(() => {});
    const parts = await downloadInParts(ownerSlug, datasetSlug, getToken, signal, onProgress, onWaiting);
    if (parts.kind === "failed") throw new Error(parts.reason);
    if (parts.kind === "ok") ({ file, release } = parts);
  }
  if (!file) file = await downloadWhole(ownerSlug, datasetSlug, token, signal, onProgress);

  return { file, release, ...(await lookUpVersion(ownerSlug, datasetSlug, getToken)) };
}

async function downloadWhole(
  ownerSlug: string,
  datasetSlug: string,
  token: string,
  signal: AbortSignal | undefined,
  onProgress: ((bytes: number, total: number | undefined) => void) | undefined,
): Promise<File> {
  const res = await fetch("/api/studio/kaggle/datasets/download", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ ownerSlug, datasetSlug }),
    signal,
  });
  if (!res.ok) {
    const contentType = res.headers.get("content-type") || "";
    const body = contentType.includes("application/json") ? await res.json() : null;
    throw new Error(body?.error || `Download failed with ${res.status}`);
  }
  const blob = await readBody(res, { signal, bytesPerSecond: getDownloadLimit(), onProgress });
  return new File([blob], `${datasetSlug}.zip`, { type: "application/zip" });
}

async function lookUpVersion(
  ownerSlug: string,
  datasetSlug: string,
  getToken: () => Promise<string | null>,
): Promise<Pick<KaggleDownloadResult, "versionNumber" | "upstreamLastUpdated" | "licenseName">> {
  // Best-effort: a failed/rate-limited detail lookup must not block an import that already
  // succeeded — checkKaggleUpdate reports "unknown" honestly when these stay undefined.
  let versionNumber: number | null | undefined;
  let upstreamLastUpdated: string | null | undefined;
  let licenseName: string | null | undefined;
  try {
    const detailToken = await getToken();
    const detailRes = await fetch(
      `/api/studio/kaggle/datasets/${encodeURIComponent(ownerSlug)}/${encodeURIComponent(datasetSlug)}`,
      { headers: { Authorization: `Bearer ${detailToken}` } },
    );
    if (detailRes.ok) {
      const detail = await detailRes.json();
      versionNumber = detail.dataset?.currentVersionNumber;
      upstreamLastUpdated = detail.dataset?.lastUpdated;
      licenseName = detail.dataset?.licenseName ?? null;
    }
  } catch {
    // leave both undefined
  }

  return { versionNumber, upstreamLastUpdated, licenseName };
}
