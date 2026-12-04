// Google Drive, OneDrive and Dropbox as Data Hub sources. The browser talks to Google, Microsoft and Dropbox directly: no DLWAY server route ever carries a file or a token. What the
// providers share lives here; each provider's own calls are in google/, microsoft/ and dropbox/ and are loaded only when the person uses them (provider.ts).

import type { DriveProviderId } from "@/lib/dataHub/model/types";
import { redactText } from "@/lib/objectStore/redact";

export type { DriveProviderId };

export const PROVIDER_NAME: Record<DriveProviderId, string> = { google: "Google Drive", microsoft: "OneDrive", dropbox: "Dropbox" };
export const PROVIDER_COMPANY: Record<DriveProviderId, string> = { google: "Google", microsoft: "Microsoft", dropbox: "Dropbox" };
/** The two letters on a drive's badge and in the command palette. */
export const PROVIDER_GLYPH: Record<DriveProviderId, string> = { google: "GD", microsoft: "OD", dropbox: "DX" };

export type DriveErrorKind =
  /** No usable sign-in (never signed in here, expired, or revoked): signing in again fixes it. */
  | "auth"
  /** Signed in, but a permission the person has not agreed to is needed. */
  | "consent"
  /** The organisation requires an administrator to approve the app. */
  | "admin-approval"
  /** The person closed the sign-in or picker window. */
  | "cancelled"
  | "popup-blocked"
  | "not-found"
  | "forbidden"
  | "too-big-to-export"
  | "cannot-download"
  /** The file is not the one that was picked: it changed while it was being read. */
  | "changed"
  | "throttled"
  | "network"
  /** This provider cannot be used here at all (not set up, offline, blocked by policy). */
  | "unavailable"
  | "other";

/** What a screen needs to offer "Sign in again" for a failed job. */
export interface DriveReauth {
  provider: DriveProviderId;
  accountId: string;
  /** The wider (shared files) permission is needed too. */
  shared?: boolean;
}

export class DriveError extends Error {
  readonly status?: number;
  /** Set when signing in again would fix it; the job screens read this off the thrown error. */
  readonly reauth?: DriveReauth;
  constructor(
    readonly kind: DriveErrorKind,
    message: string,
    options: { status?: number; reauth?: DriveReauth } = {},
  ) {
    // a provider's message can quote an address or a token: nothing reaching a screen or a log may hold either
    super(redactText(message));
    this.name = "DriveError";
    this.status = options.status;
    this.reauth = options.reauth;
  }
}

/** What identifies an item to a provider. */
export interface DriveItemHandle {
  id: string;
  /** OneDrive's drive id; a Google shared drive id. */
  driveId?: string;
  /** Reached through a share link or a shortcut: OneDrive needs the wider permission to read it. */
  shared?: boolean;
}

export interface DriveChecksum {
  kind: "sha256" | "md5" | "quickXor" | "sha1";
  value: string;
}

/** One item as a provider describes it. */
export interface DriveItem extends DriveItemHandle {
  name: string;
  folder: boolean;
  mimeType?: string;
  /** 0 for a Google-native file, which has no size until it is exported. */
  size: number;
  /** What identifies the content: it changes when the content does. */
  revision: string | null;
  modifiedTime: string | null;
  checksum?: DriveChecksum;
  /** False when the owner does not let this account download it. */
  canDownload?: boolean;
  /** Below the folder that was listed (listFolder), or the item's own name. */
  path?: string;
}

/** How the bytes of one item are read. */
export interface ReadPlan {
  /** What the download manager is given: a stable name for these bytes that holds no token. The request it really makes is `fetch`'s business. */
  url: string;
  fetch: typeof fetch;
  expectedSha256: string | null;
  /** Made on request (a Google export): read in one go, it cannot be resumed. */
  generated: boolean;
  /** The error to raise for a download that failed, in the person's words. */
  failure(reason: string, status?: number | null): DriveError;
}

export interface ReadPlanOptions {
  /** A Google-native file: the MIME type to export it as. */
  exportAs?: string;
}

/** What the import job, the pull and the pipeline step need from a drive. Another drive (Box, say) implements this and nothing else changes. */
export interface DriveProvider {
  id: DriveProviderId;
  /** Throws DriveError("auth" | "consent") with `reauth` when this browser holds no usable sign-in. Never opens a window. */
  ensureSignedIn(accountId: string, options?: { shared?: boolean }): Promise<void>;
  describe(accountId: string, handle: DriveItemHandle, signal?: AbortSignal): Promise<DriveItem>;
  /** Every file below a folder, with `path` relative to it. Absent where folders cannot be read (Google Drive, until it is known that picking a folder grants its files). */
  listFolder?(accountId: string, folder: DriveItemHandle, signal?: AbortSignal): Promise<DriveItem[]>;
  readPlan(accountId: string, item: DriveItem, options?: ReadPlanOptions): ReadPlan;
}

/** One account this browser has signed in to. The tokens are kept apart (accounts.ts). */
export interface DriveAccount {
  /** "google:<id>", "microsoft:<id>" or "dropbox:<id>": the same person signing in again gets the same id, so datasets stay linked to them. */
  id: string;
  provider: DriveProviderId;
  /** Usually the email address. */
  label: string;
  providerUserId: string;
  /** Kept on this device, rather than only until the page is closed. */
  remember: boolean;
  createdAt: number;
  lastUsedAt: number;
  /** OneDrive: the wider "files shared with you" permission has been granted. */
  sharedAccess?: boolean;
}
