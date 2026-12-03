// The Google Drive API calls the app makes, from the browser, with the person's own token. With the `drive.file` permission only the files picked in Google's picker can be seen: a file
// that was not picked answers "not found".

import { DriveError, type DriveItem, type DriveItemHandle } from "../types";
import { GOOGLE_FOLDER, GOOGLE_SHORTCUT, isGoogleNative } from "./exportFormats";

export const DRIVE_API = "https://www.googleapis.com/drive/v3";

export const ITEM_FIELDS = "id,name,mimeType,size,md5Checksum,sha256Checksum,headRevisionId,modifiedTime,driveId,trashed,capabilities(canDownload),shortcutDetails(targetId,targetMimeType)";

export interface GoogleRequestOptions {
  accountId: string;
  token(): Promise<string>;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  signal?: AbortSignal;
  /** Link-shared files need their key (accounts.ts), by file id. */
  resourceKeys?: Record<string, string>;
}

export interface GoogleErrorBody {
  error?: { code?: number; message?: string; errors?: { reason?: string; message?: string }[] };
}

const RATE_REASONS = new Set(["rateLimitExceeded", "userRateLimitExceeded", "sharingRateLimitExceeded"]);
export const isRateLimited = (body: GoogleErrorBody | null): boolean => !!body?.error?.errors?.some((e) => e.reason && RATE_REASONS.has(e.reason));

/** What Google's answer means, in the person's words. */
export function googleError(status: number, body: GoogleErrorBody | null, accountId: string): DriveError {
  const reason = body?.error?.errors?.[0]?.reason;
  const options = { status };
  if (status === 401) return new DriveError("auth", "Your Google sign-in has expired (it lasts about an hour). Sign in again.", { status, reauth: { provider: "google", accountId } });
  if (reason === "exportSizeLimitExceeded") return new DriveError("too-big-to-export", "Google exports at most 10 MB. In Sheets use File → Download → .xlsx (or .csv), then drop the file here.", options);
  if (reason === "cannotDownloadAbusiveFile") return new DriveError("cannot-download", "Google flagged this file and only its owner can download it.", options);
  if (reason === "cannotDownloadFile" || reason === "cannotExportFile") return new DriveError("cannot-download", "The owner of this file turned off downloading for viewers.", options);
  if (reason === "downloadQuotaExceeded") return new DriveError("throttled", "Google has stopped downloads of this file for now because it was downloaded too often. Try again later.", options);
  if (reason === "appNotAuthorizedToFile") return new DriveError("not-found", "DLWAY can only open Drive files you choose in Google's picker. Choose this file again.", options);
  if (status === 429 || isRateLimited(body)) return new DriveError("throttled", "Google is limiting how fast DLWAY may ask. Try again in a moment.", options);
  if (status === 404) return new DriveError("not-found", "DLWAY can't see that file. It may have been moved or deleted, or it wasn't chosen in Google's picker with this account.", options);
  if (status === 403) return new DriveError("forbidden", `Google refused access${body?.error?.message ? `: ${body.error.message}` : "."}`, options);
  return new DriveError("other", `Google Drive answered ${status}${body?.error?.message ? `: ${body.error.message}` : ""}.`, options);
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const MAX_TRIES = 5;

/** GET on the Drive API, waiting and trying again when Google asks to slow down or has a passing fault. */
export async function driveJson<T>(path: string, params: Record<string, string>, options: GoogleRequestOptions, fileId?: string): Promise<T> {
  const url = new URL(`${DRIVE_API}${path}`);
  for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
  const doFetch = options.fetchImpl ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const sleep = options.sleep ?? wait;
  for (let attempt = 1; ; attempt++) {
    options.signal?.throwIfAborted();
    const headers: Record<string, string> = { Authorization: `Bearer ${await options.token()}` };
    const key = fileId ? options.resourceKeys?.[fileId] : undefined;
    if (key) headers["X-Goog-Drive-Resource-Keys"] = `${fileId}/${key}`;
    let response: Response;
    try {
      response = await doFetch(url.href, { headers, signal: options.signal });
    } catch (error) {
      if (options.signal?.aborted) throw error;
      if (attempt >= 3) throw new DriveError("network", "Google Drive couldn't be reached. Check your connection.");
      await sleep(1000 * 2 ** (attempt - 1));
      continue;
    }
    if (response.ok) return (await response.json()) as T;
    const body = (await response.json().catch(() => null)) as GoogleErrorBody | null;
    const passing = response.status === 429 || response.status >= 500 || (response.status === 403 && isRateLimited(body));
    if (passing && attempt < MAX_TRIES) {
      const after = Number(response.headers.get("retry-after"));
      await sleep(Number.isFinite(after) && after > 0 ? Math.min(after * 1000, 60_000) : 1000 * 2 ** (attempt - 1));
      continue;
    }
    throw googleError(response.status, body, options.accountId);
  }
}

export interface GoogleFile {
  id: string;
  name: string;
  mimeType: string;
  size?: string;
  md5Checksum?: string;
  sha256Checksum?: string;
  headRevisionId?: string;
  modifiedTime?: string;
  driveId?: string;
  trashed?: boolean;
  capabilities?: { canDownload?: boolean };
  shortcutDetails?: { targetId?: string; targetMimeType?: string };
}

export function toDriveItem(file: GoogleFile): DriveItem {
  const native = isGoogleNative(file.mimeType);
  return {
    id: file.id,
    ...(file.driveId ? { driveId: file.driveId } : {}),
    name: file.name,
    folder: file.mimeType === GOOGLE_FOLDER,
    mimeType: file.mimeType,
    size: Number(file.size ?? 0) || 0,
    // a Google-native file has no content revision of its own (its `version` counts every change, also ones that don't touch the content)
    revision: native ? (file.modifiedTime ?? null) : (file.headRevisionId ?? file.md5Checksum ?? file.modifiedTime ?? null),
    modifiedTime: file.modifiedTime ?? null,
    ...(file.sha256Checksum ? { checksum: { kind: "sha256" as const, value: file.sha256Checksum } } : file.md5Checksum ? { checksum: { kind: "md5" as const, value: file.md5Checksum } } : {}),
    ...(file.capabilities?.canDownload === false ? { canDownload: false } : {}),
  };
}

export async function getFile(id: string, options: GoogleRequestOptions): Promise<GoogleFile> {
  return driveJson<GoogleFile>(`/files/${encodeURIComponent(id)}`, { fields: ITEM_FIELDS, supportsAllDrives: "true" }, options, id);
}

/** One file as it is now. A shortcut is followed to what it points at; a file in the bin counts as gone. */
export async function describeGoogleFile(handle: DriveItemHandle, options: GoogleRequestOptions): Promise<DriveItem> {
  let file = await getFile(handle.id, options);
  if (file.mimeType === GOOGLE_SHORTCUT) {
    const target = file.shortcutDetails?.targetId;
    if (!target) throw new DriveError("not-found", `${file.name} is a shortcut that points nowhere.`);
    try {
      file = await getFile(target, options);
    } catch (error) {
      if (error instanceof DriveError && error.kind === "not-found") throw new DriveError("not-found", `DLWAY can't open the file ${file.name} points to. Pick the file itself in Google's picker.`);
      throw error;
    }
  }
  if (file.trashed) throw new DriveError("not-found", `${file.name} is in the Drive bin.`);
  return toDriveItem(file);
}

export interface GoogleUser {
  displayName?: string;
  emailAddress?: string;
  permissionId?: string;
}

export async function whoAmI(options: GoogleRequestOptions): Promise<GoogleUser> {
  const about = await driveJson<{ user?: GoogleUser }>("/about", { fields: "user(displayName,emailAddress,permissionId)" }, options);
  return about.user ?? {};
}

// The revision is a fragment (never sent): it makes the download's name change when the content does, so parts of two versions are never joined.
export const mediaUrl = (id: string, revision: string | null) => `${DRIVE_API}/files/${encodeURIComponent(id)}?alt=media&supportsAllDrives=true#rev=${encodeURIComponent(revision ?? "")}`;
export const exportUrl = (id: string, mimeType: string, revision: string | null) => `${DRIVE_API}/files/${encodeURIComponent(id)}/export?mimeType=${encodeURIComponent(mimeType)}#rev=${encodeURIComponent(revision ?? "")}`;
