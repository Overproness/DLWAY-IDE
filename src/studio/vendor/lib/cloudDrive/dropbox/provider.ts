// Dropbox behind the DriveProvider interface the import job, the check for updates and the pipeline step use.
//
// A file is read with `POST content.dropboxapi.com/2/files/download`, the token and the file's id in headers and the piece wanted in `Range`. Unlike OneDrive there is no temporary address
// to ask for first, and unlike Google the id (not a path) names the file, so a rename or a move does not break a dataset that follows it.

import type { RequestPacer } from "../requestPacer";
import { plainHeaders, requestedRange, withContentRange } from "../rangeFetch";
import { DriveError, type DriveItem, type DriveItemHandle, type DriveProvider } from "../types";
import { DROPBOX_CONTENT, downloadName, dropboxError, dropboxPacerFor, errorBodyOf, getItem, listRecursive, retryAfterSeconds, type DropboxRequestOptions } from "./api";
import { dropboxToken } from "./auth";

export interface DropboxProviderDeps {
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  token?: (accountId: string, force?: boolean) => Promise<string>;
  pacer?: RequestPacer;
}

export function createDropboxProvider(deps: DropboxProviderDeps = {}): DriveProvider {
  const tokenFor = deps.token ?? ((accountId: string, force?: boolean) => dropboxToken(accountId, { force }));
  const request = (accountId: string, signal?: AbortSignal): DropboxRequestOptions => ({
    accountId,
    token: (force) => tokenFor(accountId, force),
    fetchImpl: deps.fetchImpl,
    sleep: deps.sleep,
    pacer: deps.pacer,
    signal,
  });

  return {
    id: "dropbox",
    async ensureSignedIn(accountId) {
      await tokenFor(accountId);
    },
    async describe(accountId, handle: DriveItemHandle, signal) {
      return getItem(handle, request(accountId, signal));
    },
    async listFolder(accountId, folder, signal) {
      return listRecursive(folder, request(accountId, signal));
    },
    readPlan(accountId, item: DriveItem) {
      const doFetch = deps.fetchImpl ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
      const pacer = deps.pacer ?? dropboxPacerFor(accountId);
      let lastError: DriveError | null = null;

      const send = async (headers: Headers, signal: AbortSignal | undefined, force: boolean): Promise<Response> => {
        const sent = new Headers(headers);
        sent.set("Authorization", `Bearer ${await tokenFor(accountId, force)}`);
        // the id is plain ASCII, so it needs no escaping in a header
        sent.set("Dropbox-API-Arg", JSON.stringify({ path: item.id }));
        return pacer.run(() => doFetch(`${DROPBOX_CONTENT}/files/download`, { method: "POST", headers: sent, signal, credentials: "omit" }), signal);
      };

      const download = (async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const headers = plainHeaders(init);
        const signal = init?.signal ?? undefined;
        try {
          let response = await send(headers, signal, false);
          // the token ran out a moment early: one new token, once
          if (response.status === 401) response = await send(headers, signal, true);
          if (response.status >= 400 && response.status !== 416) {
            const body = await errorBodyOf(response);
            if (response.status === 429) {
              // answered rather than thrown, with the wait Dropbox asked for, which the download manager honours
              const seconds = retryAfterSeconds(response, body) || 5;
              return new Response(null, { status: 429, headers: { "retry-after": String(seconds) } });
            }
            if (response.status < 500) lastError = dropboxError(response.status, body, accountId);
          }
          return withContentRange(response, requestedRange(headers), item.size);
        } catch (error) {
          // a passing fault is the download manager's to wait out; one that cannot be waited out is answered
          if (signal?.aborted || !(error instanceof DriveError) || error.kind === "network" || error.kind === "throttled") throw error;
          lastError = error;
          return new Response(null, { status: error.status && error.status >= 400 ? error.status : 401 });
        }
      }) as typeof fetch;

      return {
        // never fetched itself: a stable name for these bytes, which holds no token
        url: downloadName(item.id, item.revision),
        fetch: download,
        expectedSha256: null,
        generated: false,
        failure(reason, status) {
          if (lastError) return lastError;
          const code = status ?? Number(/\((\d{3})\)/.exec(reason)?.[1]);
          if (code) return dropboxError(code, null, accountId);
          if (/not found/i.test(reason)) return dropboxError(409, { error_summary: "path/not_found" }, accountId);
          return new DriveError("other", `Downloading ${item.name} failed: ${reason}`);
        },
      };
    },
  };
}

export const dropboxProvider = createDropboxProvider();
