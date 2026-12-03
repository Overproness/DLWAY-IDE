// Google Drive behind the DriveProvider interface the import job, the check for updates and the pipeline step use.

import { resourceKeysFor } from "../accounts";
import { plainHeaders, requestedRange, withContentRange } from "../rangeFetch";
import { DriveError, type DriveItem, type DriveProvider } from "../types";
import { describeGoogleFile, exportUrl, googleError, isRateLimited, mediaUrl, type GoogleErrorBody } from "./driveApi";
import { exportChoices, isGoogleNative, unsupportedReason } from "./exportFormats";
import { googleToken } from "./auth";

export interface GoogleProviderDeps {
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  token?: (accountId: string) => Promise<string>;
  resourceKeys?: (accountId: string) => Promise<Record<string, string>>;
}

export function createGoogleProvider(deps: GoogleProviderDeps = {}): DriveProvider {
  const tokenFor = deps.token ?? ((accountId: string) => googleToken(accountId));
  const keysFor = deps.resourceKeys ?? resourceKeysFor;

  return {
    id: "google",
    async ensureSignedIn(accountId) {
      await tokenFor(accountId);
    },
    async describe(accountId, handle, signal) {
      return describeGoogleFile(handle, { accountId, token: () => tokenFor(accountId), fetchImpl: deps.fetchImpl, sleep: deps.sleep, signal, resourceKeys: await keysFor(accountId) });
    },
    // Folders are not read: it is not documented that choosing a folder grants its files, so none is recorded for Google.
    readPlan(accountId, item: DriveItem, options = {}) {
      const native = isGoogleNative(item.mimeType);
      let url: string;
      if (native) {
        const mimeType = options.exportAs ?? exportChoices(item.mimeType)[0]?.mimeType;
        if (!mimeType) throw new DriveError("cannot-download", unsupportedReason(item.mimeType) ?? "Google doesn't let apps download this kind of file.");
        url = exportUrl(item.id, mimeType, item.revision);
      } else {
        url = mediaUrl(item.id, item.revision);
      }

      let lastError: DriveError | null = null;
      const authorised = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const headers = plainHeaders(init);
        let token: string;
        try {
          token = await tokenFor(accountId);
        } catch (error) {
          if (!(error instanceof DriveError)) throw error;
          // answered rather than thrown: a thrown error is retried by the download manager, and this one cannot be waited out
          lastError = error;
          return new Response(null, { status: 401 });
        }
        headers.set("Authorization", `Bearer ${token}`);
        const resourceKey = (await keysFor(accountId))[item.id];
        if (resourceKey) headers.set("X-Goog-Drive-Resource-Keys", `${item.id}/${resourceKey}`);
        const response = await (deps.fetchImpl ?? fetch)(String(input).split("#")[0], { ...init, headers });
        if (response.status >= 400) {
          const body = (await response.clone().json().catch(() => null)) as GoogleErrorBody | null;
          if (response.status === 403 && isRateLimited(body)) return new Response(null, { status: 429, headers: { "retry-after": response.headers.get("retry-after") ?? "5" } });
          if (response.status !== 429 && response.status < 500 && response.status !== 416) lastError = googleError(response.status, body, accountId);
        }
        return withContentRange(response, requestedRange(headers), item.size);
      }) as typeof fetch;

      return {
        url,
        fetch: authorised,
        expectedSha256: !native && item.checksum?.kind === "sha256" ? item.checksum.value : null,
        generated: native,
        failure(reason, status) {
          if (lastError) return lastError;
          if (/checksum/i.test(reason)) return new DriveError("changed", `${item.name} didn't match Google's checksum. It may have changed while it was being read; import it again.`);
          const code = status ?? Number(/\((\d{3})\)/.exec(reason)?.[1]);
          if (code) return googleError(code, null, accountId);
          if (/not found/i.test(reason)) return googleError(404, null, accountId);
          return new DriveError("other", `Downloading ${item.name} failed: ${reason}`);
        },
      };
    },
  };
}

export const googleProvider = createGoogleProvider();
