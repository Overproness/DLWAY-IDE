// The Dropbox calls the app makes, from the browser, with the person's own token. Dropbox allows this: its API answers cross-origin requests from a web page, including the
// `Authorization`, `Range` and `Dropbox-API-Arg` headers, and names `Content-Range` to the page. So a file is downloaded from Dropbox itself, a piece at a time, with the token in the
// header; no temporary address is needed (and none is kept).
//
// Dropbox throttles each person who has linked an app (429 with `Retry-After`). Every call is paced (requestPacer.ts) and a 429 is waited out, never retried at once.

import { createRequestPacer, type RequestPacer } from "../requestPacer";
import { DriveError, type DriveItem, type DriveItemHandle } from "../types";

export const DROPBOX_API = "https://api.dropboxapi.com/2";
export const DROPBOX_CONTENT = "https://content.dropboxapi.com/2";
/** A folder taken whole is listed up to this many files: a dataset of more is better imported as an archive. */
export const MAX_FOLDER_FILES = 10_000;

/** Calls waiting at once and the time between two starts, for one account: about ten a second, well inside what Dropbox lets a linked person do. */
export const DROPBOX_MAX_CONCURRENT = 4;
export const DROPBOX_MIN_GAP_MS = 100;

const pacers = new Map<string, RequestPacer>();
/** The one pacer of an account: every screen, job and pipeline step of this page shares it, so together they stay within the limit. */
export function dropboxPacerFor(accountId: string): RequestPacer {
  let pacer = pacers.get(accountId);
  if (!pacer) {
    pacer = createRequestPacer({ maxConcurrent: DROPBOX_MAX_CONCURRENT, minGapMs: DROPBOX_MIN_GAP_MS });
    pacers.set(accountId, pacer);
  }
  return pacer;
}

export interface DropboxRequestOptions {
  accountId: string;
  /** `force` asks for a new access token even if the held one looks valid (Dropbox said it has run out). */
  token(force?: boolean): Promise<string>;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  signal?: AbortSignal;
  pacer?: RequestPacer;
}

export interface DropboxErrorBody {
  error_summary?: string;
  error?: string | { ".tag"?: string; reason?: { ".tag"?: string }; retry_after?: number; required_scope?: string };
}

const tagOf = (body: DropboxErrorBody | null): string => {
  const error = body?.error;
  if (error && typeof error === "object") return error[".tag"] ?? "";
  return typeof error === "string" ? error : "";
};

/** What Dropbox's answer means, in the person's words. `summary` is Dropbox's own short name for it ("path/not_found/..."). */
export function dropboxError(status: number, body: DropboxErrorBody | null, accountId: string): DriveError {
  const summary = body?.error_summary ?? "";
  const tag = tagOf(body);
  const options = { status };
  const reauth = { provider: "dropbox" as const, accountId };
  if (status === 401) return new DriveError("auth", "Your Dropbox sign-in has expired. Sign in again.", { status, reauth });
  if (status === 403 || tag === "missing_scope") {
    if (tag === "missing_scope") return new DriveError("consent", "DLWAY needs your permission to read your Dropbox files. Sign in again and leave every permission on.", { status, reauth });
    return new DriveError("forbidden", "Dropbox refused access to this.", options);
  }
  if (status === 429 || tag === "too_many_requests" || tag === "too_many_write_operations") return new DriveError("throttled", "Dropbox is limiting how fast DLWAY may ask. Try again in a moment.", options);
  if (status === 409) {
    if (/not_found/.test(summary)) return new DriveError("not-found", "That file isn't in Dropbox any more (it may have been moved or deleted).", options);
    if (/restricted_content|unsupported_file|not_file/.test(summary)) return new DriveError("cannot-download", "Dropbox doesn't let apps download this file (a Paper doc, or a file Dropbox has blocked).", options);
    if (/reset/.test(summary) || tag === "reset") return new DriveError("other", "The folder changed while it was being listed. Open it again.", options);
    return new DriveError("other", `Dropbox couldn't do that${summary ? ` (${summary.split("/").slice(0, 2).join("/")})` : ""}.`, options);
  }
  return new DriveError("other", `Dropbox answered ${status}${summary ? ` (${summary.split("/").slice(0, 2).join("/")})` : ""}.`, options);
}

/** Dropbox's error body, if the answer has one (a content endpoint may answer in plain text). */
export async function errorBodyOf(response: Response): Promise<DropboxErrorBody | null> {
  try {
    const text = await response.clone().text();
    try {
      return JSON.parse(text) as DropboxErrorBody;
    } catch {
      return text ? { error_summary: text.slice(0, 200) } : null;
    }
  } catch {
    return null;
  }
}

/** Seconds Dropbox asks to be left alone for, from the header or the body. */
export function retryAfterSeconds(response: Response, body: DropboxErrorBody | null): number {
  const header = Number(response.headers.get("retry-after"));
  if (Number.isFinite(header) && header > 0) return header;
  const error = body?.error;
  const fromBody = error && typeof error === "object" ? Number(error.retry_after) : NaN;
  return Number.isFinite(fromBody) && fromBody > 0 ? fromBody : 0;
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const MAX_TRIES = 5;
const inFlight = new Map<string, Promise<unknown>>();

/**
 * POST to an RPC endpoint with a JSON body, waiting and trying again when Dropbox asks to slow down or has a passing fault. Two identical calls made at the same moment share one
 * answer (Dropbox itself refuses the second of two identical folder listings).
 */
export function dropboxRpc<T>(endpoint: string, body: unknown, options: DropboxRequestOptions): Promise<T> {
  // a call with its own signal is not shared: one caller stopping must not fail the other
  const key = options.signal ? null : `${options.accountId}|${endpoint}|${body === undefined ? "" : JSON.stringify(body)}`;
  if (key) {
    const running = inFlight.get(key);
    if (running) return running as Promise<T>;
  }
  const call = rpcOnce<T>(endpoint, body, options);
  if (key) {
    inFlight.set(key, call);
    const forget = () => void (inFlight.get(key) === call && inFlight.delete(key));
    call.then(forget, forget);
  }
  return call;
}

async function rpcOnce<T>(endpoint: string, body: unknown, options: DropboxRequestOptions): Promise<T> {
  const doFetch = options.fetchImpl ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const sleep = options.sleep ?? wait;
  const pacer = options.pacer ?? dropboxPacerFor(options.accountId);
  let forceToken = false;
  let renewed = false;
  for (let attempt = 1; ; attempt++) {
    options.signal?.throwIfAborted();
    const headers: Record<string, string> = { Authorization: `Bearer ${await options.token(forceToken)}` };
    forceToken = false;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    let response: Response;
    try {
      response = await pacer.run(() => doFetch(`${DROPBOX_API}${endpoint}`, { method: "POST", headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}), signal: options.signal, credentials: "omit" }), options.signal);
    } catch (error) {
      if (options.signal?.aborted) throw error;
      if (attempt >= 3) throw new DriveError("network", "Dropbox couldn't be reached. Check your connection.");
      await sleep(1000 * 2 ** (attempt - 1));
      continue;
    }
    if (response.ok) return (await response.json()) as T;
    const errorBody = await errorBodyOf(response);
    // the token ran out a moment early: one new token, once
    if (response.status === 401 && !renewed) {
      renewed = true;
      forceToken = true;
      continue;
    }
    if ((response.status === 429 || response.status >= 500) && attempt < MAX_TRIES) {
      const after = retryAfterSeconds(response, errorBody);
      await sleep(after > 0 ? Math.min(after * 1000, 120_000) : 1000 * 2 ** (attempt - 1));
      continue;
    }
    throw dropboxError(response.status, errorBody, options.accountId);
  }
}

// ─── Items ──────────────────────────────────────────────────────────────────

export interface DropboxEntry {
  ".tag": "file" | "folder" | "deleted";
  id?: string;
  name: string;
  path_lower?: string;
  path_display?: string;
  rev?: string;
  size?: number;
  server_modified?: string;
  client_modified?: string;
  content_hash?: string;
  /** False for a Paper doc and the like. */
  is_downloadable?: boolean;
}

export function toDriveItem(entry: DropboxEntry): DriveItem {
  return {
    id: entry.id ?? entry.path_lower ?? entry.name,
    name: entry.name,
    folder: entry[".tag"] === "folder",
    size: entry.size ?? 0,
    revision: entry.rev ?? null,
    modifiedTime: entry.server_modified ?? entry.client_modified ?? null,
    ...(entry.is_downloadable === false ? { canDownload: false } : {}),
  };
}

export async function getItem(handle: DriveItemHandle, options: DropboxRequestOptions): Promise<DriveItem> {
  const entry = await dropboxRpc<DropboxEntry>("/files/get_metadata", { path: handle.id }, options);
  if (entry[".tag"] === "deleted") throw new DriveError("not-found", `${entry.name} is deleted in Dropbox.`);
  return toDriveItem(entry);
}

export interface ItemsPage {
  items: DriveItem[];
  /** What to ask for the next page with, when there is one. */
  next: string | null;
}

interface ListResult {
  entries: DropboxEntry[];
  cursor: string;
  has_more: boolean;
}

/** Folders first, then names, so a folder of a few hundred things reads like a file manager. */
const byFolderThenName = (a: DriveItem, b: DriveItem) => Number(b.folder) - Number(a.folder) || a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });

/** One page of what is directly in a folder; the top of the Dropbox when no folder is given. */
export async function listChildrenPage(folder: DriveItemHandle | null, options: DropboxRequestOptions, cursor?: string | null): Promise<ItemsPage> {
  const result = cursor
    ? await dropboxRpc<ListResult>("/files/list_folder/continue", { cursor }, options)
    : await dropboxRpc<ListResult>("/files/list_folder", { path: folder?.id ?? "", recursive: false, limit: 500, include_non_downloadable_files: true }, options);
  return { items: result.entries.filter((e) => e[".tag"] !== "deleted").map(toDriveItem).sort(byFolderThenName), next: result.has_more ? result.cursor : null };
}

/** The part of a path that is below a folder: `base` is how many segments the folder's own path has. */
const relativePath = (entry: DropboxEntry, baseSegments: number): string => {
  const segments = (entry.path_display ?? entry.path_lower ?? entry.name).split("/").filter(Boolean);
  return segments.slice(baseSegments).join("/") || entry.name;
};

/** Every file below a folder, each with its path relative to it. */
export async function listRecursive(folder: DriveItemHandle, options: DropboxRequestOptions, limit = MAX_FOLDER_FILES): Promise<DriveItem[]> {
  const base = await dropboxRpc<DropboxEntry>("/files/get_metadata", { path: folder.id }, options);
  if (base[".tag"] !== "folder") throw new DriveError("other", `${base.name} isn't a folder.`);
  const baseSegments = (base.path_lower ?? base.path_display ?? "").split("/").filter(Boolean).length;
  const files: DriveItem[] = [];
  let result = await dropboxRpc<ListResult>("/files/list_folder", { path: folder.id, recursive: true, limit: 2000, include_non_downloadable_files: true }, options);
  for (;;) {
    options.signal?.throwIfAborted();
    for (const entry of result.entries) {
      if (entry[".tag"] !== "file") continue;
      files.push({ ...toDriveItem(entry), path: relativePath(entry, baseSegments) });
      if (files.length > limit) throw new DriveError("other", `That folder has more than ${limit.toLocaleString()} files. Zip it in Dropbox and pick the zip, or pick fewer folders.`);
    }
    if (!result.has_more) return files;
    result = await dropboxRpc<ListResult>("/files/list_folder/continue", { cursor: result.cursor }, options);
  }
}

interface SearchResult {
  matches: { metadata?: { ".tag"?: string; metadata?: DropboxEntry } }[];
  has_more: boolean;
  cursor?: string;
}

/** Files and folders whose names match, 100 a page. */
export async function searchPage(query: string, options: DropboxRequestOptions, cursor?: string | null): Promise<ItemsPage> {
  const result = cursor
    ? await dropboxRpc<SearchResult>("/files/search/continue_v2", { cursor }, options)
    : await dropboxRpc<SearchResult>("/files/search_v2", { query, options: { max_results: 100, file_status: "active", filename_only: true } }, options);
  const items = result.matches.flatMap((match) => (match.metadata?.metadata && match.metadata.metadata[".tag"] !== "deleted" ? [toDriveItem(match.metadata.metadata)] : []));
  return { items, next: result.has_more && result.cursor ? result.cursor : null };
}

export interface DropboxUser {
  account_id?: string;
  email?: string;
  name?: { display_name?: string };
}

export function whoAmI(options: DropboxRequestOptions): Promise<DropboxUser> {
  return dropboxRpc<DropboxUser>("/users/get_current_account", undefined, options);
}

/** A stable name for a file's bytes: never fetched itself, and it holds no token. The revision makes it change when the content does, so parts of two versions are never joined. */
export const downloadName = (id: string, revision: string | null) => `${DROPBOX_CONTENT}/files/download/${encodeURIComponent(id)}#rev=${encodeURIComponent(revision ?? "")}`;
