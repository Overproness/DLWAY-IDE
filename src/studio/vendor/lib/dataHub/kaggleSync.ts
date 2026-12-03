// "Check for updates" for a Kaggle-imported dataset — design artboard 7a ("new Kaggle versions
// show as a sync diff"). The M3 sketch lists this as "Kaggle re-sync with update-available."
//
// This is DETECTION ONLY. It calls the already-built (previously caller-less)
// `GET /api/studio/kaggle/datasets/{owner}/{slug}` detail route, reads Kaggle's own
// `currentVersionNumber` / `lastUpdated`, and compares against the markers captured in
// `kaggleRef` at import time. It does NOT poll on a timer (this is a local-first, browser-only
// app — see the plan's "Honest limits of local-first": no cron) and it does NOT re-download or
// create a new version — that's a separate, disclosed follow-on. The user clicks "check," gets
// an honest answer, and re-imports through the existing Kaggle panel if they want the newer data.

export interface KaggleUpdateStatus {
  state: "up-to-date" | "update-available" | "unknown";
  /** A short human-readable explanation of how the verdict was reached. */
  reason: string;
  importedVersionNumber?: number | null;
  currentVersionNumber?: number | null;
  importedLastUpdated?: string | null;
  currentLastUpdated?: string | null;
}

export interface KaggleRefMarker {
  ownerSlug: string;
  datasetSlug: string;
  versionNumber?: number | null;
  upstreamLastUpdated?: string | null;
}

interface KaggleDetailResponse {
  dataset?: {
    currentVersionNumber?: number | null;
    lastUpdated?: string | null;
  };
  error?: string;
}

/**
 * @param token a DLWAY account bearer token (from useAccountStore().getValidToken()) — every
 *              Kaggle route requires one.
 * @param fetchImpl injectable for tests; defaults to the global fetch.
 */
export async function checkKaggleUpdate(
  ref: KaggleRefMarker,
  token: string,
  fetchImpl: typeof fetch = fetch,
): Promise<KaggleUpdateStatus> {
  let body: KaggleDetailResponse;
  try {
    const res = await fetchImpl(
      `/api/studio/kaggle/datasets/${encodeURIComponent(ref.ownerSlug)}/${encodeURIComponent(ref.datasetSlug)}`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    body = (await res.json().catch(() => ({}))) as KaggleDetailResponse;
    if (!res.ok) {
      return { state: "unknown", reason: body.error || `Kaggle lookup failed (${res.status}).` };
    }
  } catch (err) {
    return { state: "unknown", reason: err instanceof Error ? err.message : "Kaggle lookup failed." };
  }

  const currentVersionNumber = body.dataset?.currentVersionNumber ?? null;
  const currentLastUpdated = body.dataset?.lastUpdated ?? null;
  const importedVersionNumber = ref.versionNumber ?? null;
  const importedLastUpdated = ref.upstreamLastUpdated ?? null;

  const shared = { importedVersionNumber, currentVersionNumber, importedLastUpdated, currentLastUpdated };

  // Prefer the version number — it's Kaggle's own monotonic counter, unambiguous.
  if (importedVersionNumber != null && currentVersionNumber != null) {
    if (currentVersionNumber > importedVersionNumber) {
      return { ...shared, state: "update-available", reason: `Kaggle is on version ${currentVersionNumber}; you imported version ${importedVersionNumber}.` };
    }
    return { ...shared, state: "up-to-date", reason: `You have the latest version (${currentVersionNumber}).` };
  }

  // Fall back to the lastUpdated timestamps when a version number isn't on both sides.
  if (importedLastUpdated && currentLastUpdated) {
    const importedTime = Date.parse(importedLastUpdated);
    const currentTime = Date.parse(currentLastUpdated);
    if (Number.isFinite(importedTime) && Number.isFinite(currentTime)) {
      if (currentTime > importedTime) {
        return { ...shared, state: "update-available", reason: `Kaggle updated this dataset after your import.` };
      }
      return { ...shared, state: "up-to-date", reason: `No upstream changes since your import.` };
    }
  }

  return {
    ...shared,
    state: "unknown",
    reason: importedVersionNumber == null && !importedLastUpdated
      ? "This dataset was imported before an upstream version marker was recorded, re-import it to enable update checks."
      : "Kaggle didn't return a version marker to compare against.",
  };
}
