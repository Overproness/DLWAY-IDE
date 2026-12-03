// Share links people paste: Google Drive and Docs addresses, and OneDrive / SharePoint-OneDrive ones. Pure, so every shape is tested without a network.
// Hosts are compared exactly (or by a real suffix), so "drive.google.com.example" is not taken for Google.

import type { DriveProviderId } from "./types";

export type DriveLink =
  | { provider: "google"; kind: "file" | "folder"; id: string; resourceKey?: string }
  | { provider: "microsoft"; kind: "share"; url: string }
  | { provider: DriveProviderId; kind: "unsupported"; reason: string };

const GOOGLE_ID = /^[A-Za-z0-9_-]{10,}$/;

function googleLink(url: URL): DriveLink | null {
  const host = url.hostname.toLowerCase();
  const parts = url.pathname.split("/").filter(Boolean);
  const resourceKey = url.searchParams.get("resourcekey") ?? undefined;
  const done = (kind: "file" | "folder", id: string | null | undefined): DriveLink | null =>
    id && GOOGLE_ID.test(id) ? { provider: "google", kind, id, ...(resourceKey ? { resourceKey } : {}) } : null;

  // ".../u/1/..." picks one of several signed-in accounts and is not part of what the link points at
  const rest = [...parts];
  const u = rest.indexOf("u");
  if (u >= 0 && /^\d+$/.test(rest[u + 1] ?? "")) rest.splice(u, 2);

  if (host === "drive.google.com") {
    if (rest[0] === "file" && rest[1] === "d") return done("file", rest[2]);
    if (rest[0] === "drive" && rest[1] === "folders") return done("folder", rest[2]);
    if (rest[0] === "folderview") return done("folder", url.searchParams.get("id"));
    if (rest[0] === "open" || rest[0] === "uc") return done("file", url.searchParams.get("id"));
    return null;
  }
  if (host === "docs.google.com") {
    const type = rest[0];
    if (!["spreadsheets", "document", "presentation", "drawings", "forms"].includes(type) || rest[1] !== "d") return null;
    // ".../d/e/2PACX-…" is a page published to the web, not a Drive file
    if (rest[2] === "e") return null;
    if (type === "forms") return { provider: "google", kind: "unsupported", reason: "Google Forms can't be downloaded. Link the form to a Google Sheet (Responses → Link to Sheets) and use that sheet." };
    return done("file", rest[2]);
  }
  return null;
}

function microsoftLink(url: URL): DriveLink | null {
  const host = url.hostname.toLowerCase();
  if (host === "1drv.ms" || host === "onedrive.live.com") return { provider: "microsoft", kind: "share", url: url.href };
  if (host.endsWith(".sharepoint.com")) {
    // "<tenant>-my.sharepoint.com" is a person's OneDrive for work; the others are team sites
    if (host.endsWith("-my.sharepoint.com")) return { provider: "microsoft", kind: "share", url: url.href };
    return { provider: "microsoft", kind: "unsupported", reason: "SharePoint team sites aren't supported yet. Download the file and drop it here." };
  }
  return null;
}

/** What a pasted address points at in a drive, or null when it is not a drive address. */
export function parseDriveLink(text: string): DriveLink | null {
  let url: URL;
  try {
    url = new URL(text.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  url.protocol = "https:";
  return googleLink(url) ?? microsoftLink(url);
}

/** The id Microsoft Graph takes a share link as: "u!" and the address in URL-safe base64. */
export function encodeShareUrl(link: string): string {
  let binary = "";
  for (const byte of new TextEncoder().encode(link)) binary += String.fromCharCode(byte);
  return `u!${btoa(binary).replace(/=+$/, "").replace(/\//g, "_").replace(/\+/g, "-")}`;
}
