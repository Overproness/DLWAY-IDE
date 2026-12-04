// Whether each drive can be used on this installation, right now. The ids are public values baked into the page at build time (like the Hugging Face client id): none of them is a secret.
// The Google API key is restricted by website address and to the Picker API in Google's console.

import { getAiPolicySnapshot } from "@/lib/ai/policy-state";
import { PROVIDER_NAME, type DriveProviderId } from "./types";

export interface GoogleConfig {
  clientId: string;
  apiKey: string;
  /** The Cloud project number: it is what lets a pick in Google's window grant this app access to the file. */
  appId: string;
}

// Next replaces `process.env.NEXT_PUBLIC_X` only where it is written out in full, so each is named here.
export function googleConfig(): GoogleConfig | null {
  const clientId = (process.env.NEXT_PUBLIC_GOOGLE_DRIVE_CLIENT_ID ?? "").trim();
  const apiKey = (process.env.NEXT_PUBLIC_GOOGLE_DRIVE_API_KEY ?? "").trim();
  const appId = (process.env.NEXT_PUBLIC_GOOGLE_DRIVE_APP_ID ?? "").trim();
  return clientId && apiKey && appId ? { clientId, apiKey, appId } : null;
}

export function microsoftClientId(): string | null {
  return (process.env.NEXT_PUBLIC_MS_CLIENT_ID ?? "").trim() || null;
}

/** Dropbox's "app key": the public name of the app. There is an "app secret" too, which this code never uses and which must never be put in a NEXT_PUBLIC_ variable. */
export function dropboxAppKey(): string | null {
  return (process.env.NEXT_PUBLIC_DROPBOX_APP_KEY ?? "").trim() || null;
}

/** The addresses a provider needs to reach; a company's network policy has to allow all of them. */
export const REQUIRED_ORIGINS: Record<DriveProviderId, string[]> = {
  google: ["https://www.googleapis.com", "https://accounts.google.com", "https://apis.google.com"],
  microsoft: ["https://login.microsoftonline.com", "https://graph.microsoft.com"],
  dropbox: ["https://www.dropbox.com", "https://api.dropboxapi.com", "https://content.dropboxapi.com"],
};

export type Availability = { ok: true } | { ok: false; reason: string };

export interface AvailabilityContext {
  online?: boolean;
  policy?: { mode: string; networkOrigins: string[] } | null;
  configured?: boolean;
}

export function driveAvailability(provider: DriveProviderId, context: AvailabilityContext = {}): Availability {
  const configured = context.configured ?? (provider === "google" ? googleConfig() !== null : provider === "microsoft" ? microsoftClientId() !== null : dropboxAppKey() !== null);
  if (!configured) return { ok: false, reason: `${PROVIDER_NAME[provider]} is not set up on this copy of DLWAY (its app registration has not been added to the site's settings).` };
  const online = context.online ?? (typeof navigator === "undefined" || navigator.onLine !== false);
  if (!online) return { ok: false, reason: `You're offline. ${PROVIDER_NAME[provider]} needs a connection.` };
  const policy = context.policy === undefined ? getAiPolicySnapshot() : context.policy;
  if (policy && policy.mode !== "normal") {
    const allowed = new Set(
      policy.networkOrigins.map((value) => {
        try {
          return new URL(value).origin;
        } catch {
          return value;
        }
      }),
    );
    if (!REQUIRED_ORIGINS[provider].every((origin) => allowed.has(origin))) return { ok: false, reason: `Your organisation's network policy doesn't allow ${PROVIDER_NAME[provider]}.` };
  }
  return { ok: true };
}
