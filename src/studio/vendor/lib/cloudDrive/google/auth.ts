"use client";

// Signing in with Google for Drive, with Google Identity Services' "token model": the browser asks Google for an access token in a pop-up. There is no server and no secret, and no refresh
// token: a token lasts about an hour and a new one needs a click. The scope is `drive.file`: only the files the person picks in Google's picker.

import { getDriveToken, listDriveAccounts, removeDriveAccount, saveDriveAccount, setDriveToken, type DriveToken } from "../accounts";
import { googleConfig } from "../config";
import { DriveError, type DriveAccount } from "../types";
import { whoAmI } from "./driveApi";
import { loadGoogleSignIn } from "./loadScripts";

export const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";
/** A token is taken as expired a minute early, so one is not sent as it runs out. */
const EXPIRY_MARGIN_MS = 60_000;

interface TokenResponse {
  access_token?: string;
  expires_in?: number | string;
  scope?: string;
  error?: string;
  error_description?: string;
}

interface OAuth2 {
  initTokenClient(config: {
    client_id: string;
    scope: string;
    login_hint?: string;
    callback: (response: TokenResponse) => void;
    error_callback?: (error: { type?: string; message?: string }) => void;
  }): { requestAccessToken(overrides?: { prompt?: string }): void };
  revoke(token: string, done?: () => void): void;
}

const oauth2 = (): OAuth2 | null => (typeof window === "undefined" ? null : ((window as unknown as { google?: { accounts?: { oauth2?: OAuth2 } } }).google?.accounts?.oauth2 ?? null));

export const prepareGoogleSignIn = loadGoogleSignIn;
export const googleSignInReady = (): boolean => oauth2() !== null;

/** The token to send, or DriveError("auth") when there is none that still works. Never opens a window. */
export async function googleToken(accountId: string, now = Date.now()): Promise<string> {
  const held = await getDriveToken(accountId);
  if (held && held.expiresAt - EXPIRY_MARGIN_MS > now) return held.token;
  throw new DriveError("auth", held ? "Your Google sign-in has expired (it lasts about an hour). Sign in again." : "Sign in to Google Drive again to continue.", { reauth: { provider: "google", accountId } });
}

/** Opens Google's window. Call it straight from a click, with Google's code already loaded, or the browser blocks the window. */
export function requestGoogleToken(options: { loginHint?: string; prompt?: string } = {}): Promise<DriveToken> {
  const api = oauth2();
  const config = googleConfig();
  if (!config) return Promise.reject(new DriveError("unavailable", "Google Drive is not set up on this copy of DLWAY."));
  if (!api) return Promise.reject(new DriveError("unavailable", "Google's sign-in hasn't loaded yet. Try again in a moment."));
  return new Promise<DriveToken>((resolve, reject) => {
    const client = api.initTokenClient({
      client_id: config.clientId,
      scope: DRIVE_SCOPE,
      ...(options.loginHint ? { login_hint: options.loginHint } : {}),
      callback: (response) => {
        if (response.error || !response.access_token) {
          reject(response.error === "access_denied" ? new DriveError("cancelled", "Sign-in was cancelled. Nothing was shared.") : new DriveError("other", `Google didn't sign you in${response.error ? ` (${response.error_description ?? response.error})` : ""}.`));
          return;
        }
        const scopes = (response.scope ?? "").split(/\s+/).filter(Boolean);
        // the consent screen lets a person untick a permission
        if (!scopes.includes(DRIVE_SCOPE)) {
          reject(new DriveError("consent", "DLWAY needs the Google Drive permission to open the files you choose. Sign in again and leave it ticked."));
          return;
        }
        resolve({ token: response.access_token, expiresAt: Date.now() + Number(response.expires_in ?? 3600) * 1000, scopes });
      },
      error_callback: (error) => {
        reject(
          error.type === "popup_failed_to_open"
            ? new DriveError("popup-blocked", "Your browser blocked the sign-in window. Allow pop-ups for this site and try again.")
            : error.type === "popup_closed"
              ? new DriveError("cancelled", "Sign-in was cancelled. Nothing was shared.")
              : new DriveError("other", "Google's sign-in window didn't finish."),
        );
      },
    });
    client.requestAccessToken({ prompt: options.prompt ?? "" });
  });
}

export interface GoogleSignInOptions {
  remember: boolean;
  /** Signing in again to a known account: its email, so Google doesn't ask which. */
  loginHint?: string;
  /** Signing in again: the account that has to come back. */
  expectAccountId?: string;
}

/** Signs in (from a click) and keeps the account and its token. */
export function signInGoogle(options: GoogleSignInOptions): Promise<DriveAccount> {
  // the window is asked for before anything is awaited
  const grant = requestGoogleToken({ loginHint: options.loginHint, prompt: options.loginHint ? "" : "select_account" });
  return grant.then(async (token) => {
    const user = await whoAmI({ accountId: "", token: async () => token.token }).catch(() => null);
    const providerUserId = user?.permissionId ?? user?.emailAddress;
    if (!providerUserId) throw new DriveError("other", "Google signed you in but didn't say which account it was. Try again.");
    const id = `google:${providerUserId}`;
    if (options.expectAccountId && id !== options.expectAccountId) throw new DriveError("auth", `You signed in as ${user?.emailAddress ?? "another account"}, which is not the account this needs.`, { reauth: { provider: "google", accountId: options.expectAccountId } });
    const existing = (await listDriveAccounts("google")).find((a) => a.id === id);
    const now = Date.now();
    const account: DriveAccount = { id, provider: "google", label: user?.emailAddress ?? user?.displayName ?? "Google account", providerUserId, remember: options.remember, createdAt: existing?.createdAt ?? now, lastUsedAt: now };
    await saveDriveAccount(account);
    await setDriveToken(id, token, options.remember);
    return account;
  });
}

/** Forgets the account here; with `revoke`, also takes back the permission at Google. `revoked` is false when the token had already expired. */
export async function disconnectGoogle(accountId: string, options: { revoke: boolean }): Promise<{ revoked: boolean }> {
  let revoked = false;
  if (options.revoke) {
    const held = await getDriveToken(accountId);
    if (held && held.expiresAt > Date.now()) {
      await prepareGoogleSignIn();
      const api = oauth2();
      if (api) {
        await new Promise<void>((resolve) => api.revoke(held.token, () => resolve()));
        revoked = true;
      }
    }
  }
  await removeDriveAccount(accountId);
  return { revoked };
}
