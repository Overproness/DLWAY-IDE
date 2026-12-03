// The Microsoft Graph calls the app makes, from the browser, with the person's own token.
//
// Downloads: asking Graph for a file's content redirects, and the redirect fails the browser's cross-origin check; the file's short-lived "download address" is asked for instead and
// fetched without a token (Microsoft's own advice).

import { encodeShareUrl } from "../links";
import { DriveError, type DriveItem, type DriveItemHandle } from "../types";

export const GRAPH_API = "https://graph.microsoft.com/v1.0";
export const ITEM_SELECT = "id,name,size,folder,file,cTag,eTag,lastModifiedDateTime,parentReference,remoteItem,package";
/** A folder taken whole is listed up to this many files: a dataset of more is better imported as an archive. */
export const MAX_FOLDER_FILES = 10_000;

export interface GraphRequestOptions {
  accountId: string;
  token(): Promise<string>;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  signal?: AbortSignal;
  headers?: Record<string, string>;
}

export interface GraphErrorBody {
  error?: { code?: string; message?: string };
}

export function graphError(status: number, body: GraphErrorBody | null, accountId: string): DriveError {
  const message = body?.error?.message;
  const options = { status };
  if (status === 401) return new DriveError("auth", "Your Microsoft sign-in has expired. Sign in again.", { status, reauth: { provider: "microsoft", accountId } });
  if (status === 403) return new DriveError("forbidden", `You don't have access to this in OneDrive${message ? `: ${message}` : "."}`, options);
  if (status === 404) return new DriveError("not-found", "That file isn't in OneDrive any more (it may have been moved or deleted).", options);
  if (status === 423) return new DriveError("cannot-download", "OneDrive has this file locked. Try again later.", options);
  if (status === 429 || status === 503) return new DriveError("throttled", "Microsoft is limiting how fast DLWAY may ask. Try again in a moment.", options);
  return new DriveError("other", `OneDrive answered ${status}${message ? `: ${message}` : ""}.`, options);
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const MAX_TRIES = 5;

/** GET on Graph, waiting and trying again when Microsoft asks to slow down. `path` may be a full next-page address, which must be Graph's own. */
export async function graphJson<T>(path: string, options: GraphRequestOptions): Promise<T> {
  const url = path.startsWith("https://") ? path : `${GRAPH_API}${path}`;
  // the token goes only to Graph, whatever address an answer names
  if (new URL(url).origin !== new URL(GRAPH_API).origin) throw new DriveError("other", "OneDrive sent an address outside Microsoft Graph.");
  const doFetch = options.fetchImpl ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const sleep = options.sleep ?? wait;
  for (let attempt = 1; ; attempt++) {
    options.signal?.throwIfAborted();
    const headers = { Authorization: `Bearer ${await options.token()}`, ...options.headers };
    let response: Response;
    try {
      response = await doFetch(url, { headers, signal: options.signal });
    } catch (error) {
      if (options.signal?.aborted) throw error;
      if (attempt >= 3) throw new DriveError("network", "OneDrive couldn't be reached. Check your connection.");
      await sleep(1000 * 2 ** (attempt - 1));
      continue;
    }
    if (response.ok) return (await response.json()) as T;
    if ((response.status === 429 || response.status >= 500) && attempt < MAX_TRIES) {
      const after = Number(response.headers.get("retry-after"));
      await sleep(Number.isFinite(after) && after > 0 ? Math.min(after * 1000, 120_000) : 1000 * 2 ** (attempt - 1));
      continue;
    }
    throw graphError(response.status, (await response.json().catch(() => null)) as GraphErrorBody | null, options.accountId);
  }
}

export interface GraphItem {
  id: string;
  name?: string;
  size?: number;
  folder?: { childCount?: number };
  file?: { mimeType?: string; hashes?: { quickXorHash?: string; sha1Hash?: string } };
  cTag?: string;
  eTag?: string;
  lastModifiedDateTime?: string;
  parentReference?: { driveId?: string; path?: string };
  remoteItem?: GraphItem;
  package?: { type?: string };
  "@microsoft.graph.downloadUrl"?: string;
}

/** A shortcut to someone else's item ("remoteItem") is read through what it points at. */
export function toDriveItem(raw: GraphItem): DriveItem {
  const source = raw.remoteItem ?? raw;
  const shared = !!raw.remoteItem;
  const quickXor = source.file?.hashes?.quickXorHash;
  return {
    id: source.id,
    ...(source.parentReference?.driveId ?? raw.parentReference?.driveId ? { driveId: source.parentReference?.driveId ?? raw.parentReference?.driveId } : {}),
    ...(shared ? { shared: true } : {}),
    name: raw.name ?? source.name ?? source.id,
    folder: !!source.folder,
    ...(source.file?.mimeType ? { mimeType: source.file.mimeType } : {}),
    size: source.size ?? 0,
    revision: source.cTag ?? source.eTag ?? null,
    modifiedTime: source.lastModifiedDateTime ?? null,
    ...(quickXor ? { checksum: { kind: "quickXor" as const, value: quickXor } } : {}),
    // a OneNote notebook and the like are not files
    ...(source.package ? { canDownload: false } : {}),
  };
}

const itemPath = (handle: DriveItemHandle) => (handle.driveId ? `/drives/${encodeURIComponent(handle.driveId)}/items/${encodeURIComponent(handle.id)}` : `/me/drive/items/${encodeURIComponent(handle.id)}`);

export async function getItem(handle: DriveItemHandle, options: GraphRequestOptions): Promise<DriveItem> {
  const raw = await graphJson<GraphItem>(`${itemPath(handle)}?$select=${ITEM_SELECT}`, options);
  return { ...toDriveItem(raw), ...(handle.shared ? { shared: true } : {}) };
}

export interface ItemsPage {
  items: DriveItem[];
  /** The address of the next page, when there is one. */
  next: string | null;
}

async function itemsPage(path: string, options: GraphRequestOptions): Promise<ItemsPage> {
  const page = await graphJson<{ value?: GraphItem[]; "@odata.nextLink"?: string }>(path, options);
  return { items: (page.value ?? []).map(toDriveItem), next: page["@odata.nextLink"] ?? null };
}

/** One page of what is directly in a folder; the top of My files when no folder is given. What is inside a shared folder is shared too (reading it needs the wider permission). */
export async function listChildrenPage(folder: DriveItemHandle | null, options: GraphRequestOptions, next?: string | null): Promise<ItemsPage> {
  const page = await itemsPage(next ?? `${folder ? itemPath(folder) : "/me/drive/root"}/children?$select=${ITEM_SELECT}&$top=200`, options);
  return folder?.shared ? { ...page, items: page.items.map((item) => ({ ...item, shared: true })) } : page;
}

export async function listChildren(folder: DriveItemHandle | null, options: GraphRequestOptions): Promise<DriveItem[]> {
  const all: DriveItem[] = [];
  let next: string | null = null;
  do {
    const page: ItemsPage = await listChildrenPage(folder, options, next);
    all.push(...page.items);
    next = page.next;
  } while (next && all.length < MAX_FOLDER_FILES);
  return all;
}

/** Every file below a folder, each with its path relative to it. */
export async function listRecursive(folder: DriveItemHandle, options: GraphRequestOptions, limit = MAX_FOLDER_FILES): Promise<DriveItem[]> {
  const files: DriveItem[] = [];
  const queue: { folder: DriveItemHandle; prefix: string }[] = [{ folder, prefix: "" }];
  while (queue.length > 0) {
    options.signal?.throwIfAborted();
    const { folder: current, prefix } = queue.shift()!;
    for (const item of await listChildren(current, options)) {
      const path = `${prefix}${item.name}`;
      if (item.folder) queue.push({ folder: { id: item.id, driveId: item.driveId ?? current.driveId, shared: item.shared || current.shared }, prefix: `${path}/` });
      else {
        files.push({ ...item, path, ...(current.shared || folder.shared ? { shared: true } : {}) });
        if (files.length > limit) throw new DriveError("other", `That folder has more than ${limit.toLocaleString()} files. Zip it in OneDrive and pick the zip, or pick fewer folders.`);
      }
    }
  }
  return files;
}

export function searchPage(query: string, options: GraphRequestOptions): Promise<ItemsPage> {
  const quoted = encodeURIComponent(query.replace(/'/g, "''"));
  return itemsPage(`/me/drive/root/search(q='${quoted}')?$select=${ITEM_SELECT}&$top=100`, options);
}

/** What a share link points at. */
export async function getSharedItem(link: string, options: GraphRequestOptions): Promise<DriveItem> {
  const raw = await graphJson<GraphItem>(`/shares/${encodeShareUrl(link)}/driveItem?$select=${ITEM_SELECT}`, { ...options, headers: { Prefer: "redeemSharingLinkIfNecessary" } });
  return { ...toDriveItem(raw), shared: true };
}

export async function getDownloadUrl(handle: DriveItemHandle, options: GraphRequestOptions): Promise<string> {
  const raw = await graphJson<GraphItem>(`${itemPath(handle)}?select=id,@microsoft.graph.downloadUrl`, options);
  const url = raw["@microsoft.graph.downloadUrl"];
  if (!url) throw new DriveError("cannot-download", "OneDrive gave no download address for this file. Its owner may have turned off downloading.");
  return url;
}

export async function whoAmI(options: GraphRequestOptions): Promise<{ displayName?: string; userPrincipalName?: string; mail?: string }> {
  return graphJson("/me?$select=displayName,userPrincipalName,mail", options);
}
