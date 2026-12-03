// OneDrive behind the DriveProvider interface the import job, the check for updates and the pipeline step use.

import { plainHeaders, requestedRange, withContentRange } from "../rangeFetch";
import { DriveError, type DriveItem, type DriveItemHandle, type DriveProvider } from "../types";
import { GRAPH_API, getDownloadUrl, getItem, graphError, listRecursive, type GraphRequestOptions } from "./graph";
import { microsoftToken } from "./msal";

export interface MicrosoftProviderDeps {
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  token?: (accountId: string, shared: boolean) => Promise<string>;
}

export function createMicrosoftProvider(deps: MicrosoftProviderDeps = {}): DriveProvider {
  const tokenFor = deps.token ?? microsoftToken;
  const request = (accountId: string, handle: Pick<DriveItemHandle, "shared">, signal?: AbortSignal): GraphRequestOptions => ({
    accountId,
    token: () => tokenFor(accountId, !!handle.shared),
    fetchImpl: deps.fetchImpl,
    sleep: deps.sleep,
    signal,
  });

  return {
    id: "microsoft",
    async ensureSignedIn(accountId, options) {
      await tokenFor(accountId, !!options?.shared);
    },
    async describe(accountId, handle, signal) {
      return getItem(handle, request(accountId, handle, signal));
    },
    async listFolder(accountId, folder, signal) {
      return listRecursive(folder, request(accountId, folder, signal));
    },
    readPlan(accountId, item: DriveItem) {
      const doFetch = deps.fetchImpl ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
      let address: string | null = null;
      let lastError: DriveError | null = null;
      const renew = async (signal?: AbortSignal) => getDownloadUrl(item, request(accountId, item, signal));
      const download = (async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const headers = plainHeaders(init);
        const signal = init?.signal ?? undefined;
        try {
          address ??= await renew(signal);
          // the download address carries its own permission: no token goes with it
          let response = await doFetch(address, { headers, signal, credentials: "omit" });
          if (response.status === 401 || response.status === 403 || response.status === 410) {
            address = await renew(signal);
            response = await doFetch(address, { headers, signal, credentials: "omit" });
          }
          if (response.status >= 400 && response.status !== 429 && response.status < 500 && response.status !== 416) lastError = graphError(response.status, null, accountId);
          return withContentRange(response, requestedRange(headers), item.size);
        } catch (error) {
          // a passing fault is the download manager's to wait out; one that cannot be waited out is answered
          if (!(error instanceof DriveError) || error.kind === "network" || error.kind === "throttled") throw error;
          lastError = error;
          return new Response(null, { status: error.status && error.status >= 400 ? error.status : 401 });
        }
      }) as typeof fetch;

      return {
        // never fetched itself: a stable name for these bytes, which holds no token
        url: `${GRAPH_API}/drives/${encodeURIComponent(item.driveId ?? "me")}/items/${encodeURIComponent(item.id)}/content#rev=${encodeURIComponent(item.revision ?? "")}`,
        fetch: download,
        expectedSha256: null,
        generated: false,
        failure(reason, status) {
          if (lastError) return lastError;
          const code = status ?? Number(/\((\d{3})\)/.exec(reason)?.[1]);
          if (code) return graphError(code, null, accountId);
          if (/not found/i.test(reason)) return graphError(404, null, accountId);
          return new DriveError("other", `Downloading ${item.name} failed: ${reason}`);
        },
      };
    },
  };
}

export const microsoftProvider = createMicrosoftProvider();
