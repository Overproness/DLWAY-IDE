"use client";

// Signing in with Dropbox: the OAuth authorization-code flow with PKCE, in the browser, with no server and no secret. A window opens on Dropbox's own consent page; Dropbox sends it back
// to /oauth/callback/dropbox, which hands the one-time code to this window (callbackProtocol.ts); this window swaps the code, with the secret half of the PKCE pair that never left it,
// for tokens. Dropbox gives an access token that lasts hours and a refresh token that doesn't expire by itself.
//
// The refresh token is what lets a run go on without a click, so it is guarded: it is kept only in this browser (IndexedDB when the person says "remember", memory otherwise), it is sent
// only to Dropbox's token address, and a remembered one is forgotten by DLWAY itself after 30 days without use (each renewal pushes that on). Disconnecting takes the permission back
// at Dropbox as well, which a browser app can do.

import { clearDriveToken, getDriveAccount, getDriveToken, listDriveAccounts, removeDriveAccount, saveDriveAccount, setDriveToken, type DriveToken } from "../accounts";
import { dropboxAppKey } from "../config";
import { DriveError, type DriveAccount } from "../types";
import { DROPBOX_API, whoAmI } from "./api";
import { DROPBOX_CALLBACK_PATH, dropboxAnswerChannel, isAnswerFor, type DropboxAnswer } from "./callbackProtocol";

export { DROPBOX_CALLBACK_PATH };

/** What signing in asks for: who the account is (to label it), and to read file names and contents. Nothing can be changed. */
export const DROPBOX_SCOPES = ["account_info.read", "files.metadata.read", "files.content.read"];
const REQUIRED_SCOPES = ["files.metadata.read", "files.content.read"];
const AUTHORIZE_URL = "https://www.dropbox.com/oauth2/authorize";
export const DROPBOX_TOKEN_URL = "https://api.dropboxapi.com/oauth2/token";
/** A token is taken as expired two minutes early, so one is not sent as it runs out. */
const EXPIRY_MARGIN_MS = 120_000;
/** A remembered sign-in is forgotten after this long without use. */
export const REMEMBER_MS = 30 * 24 * 60 * 60 * 1000;
/** The window is given this long to finish. */
const SIGN_IN_TIMEOUT_MS = 10 * 60 * 1000;

// ─── PKCE ────────────────────────────────────────────────────────────────────

const base64Url = (bytes: Uint8Array) => {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

/** Random URL-safe text: 32 bytes make 43 characters, which is the shortest a PKCE verifier may be. */
export function randomText(byteCount = 32): string {
  return base64Url(globalThis.crypto.getRandomValues(new Uint8Array(byteCount)));
}

/** The PKCE challenge for a verifier: its SHA-256, in URL-safe base64 (RFC 7636, "S256"). */
export async function challengeFor(verifier: string): Promise<string> {
  return base64Url(new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
}

export function buildAuthorizeUrl(options: { appKey: string; redirectUri: string; challenge: string; state: string; forceReauthentication?: boolean }): string {
  const url = new URL(AUTHORIZE_URL);
  url.searchParams.set("client_id", options.appKey);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("redirect_uri", options.redirectUri);
  url.searchParams.set("token_access_type", "offline");
  url.searchParams.set("scope", DROPBOX_SCOPES.join(" "));
  url.searchParams.set("code_challenge", options.challenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("state", options.state);
  // adding a second account: ask Dropbox to show its sign-in again instead of using the one it already knows
  if (options.forceReauthentication) url.searchParams.set("force_reauthentication", "true");
  return url.href;
}

// ─── Tokens ──────────────────────────────────────────────────────────────────

interface TokenResponse {
  access_token?: string;
  expires_in?: number | string;
  refresh_token?: string;
  scope?: string;
  account_id?: string;
  error?: string;
  error_description?: string;
}

export interface DropboxAuthDeps {
  fetchImpl?: typeof fetch;
  now?: () => number;
}

const doFetch = (deps: DropboxAuthDeps) => deps.fetchImpl ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
const clock = (deps: DropboxAuthDeps) => (deps.now ?? Date.now)();
const signedOut = (accountId: string, text: string) => new DriveError("auth", text, { reauth: { provider: "dropbox", accountId } });

async function postToken(body: Record<string, string>, deps: DropboxAuthDeps): Promise<{ response: Response; json: TokenResponse | null }> {
  let response: Response;
  try {
    response = await doFetch(deps)(DROPBOX_TOKEN_URL, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(body).toString(), credentials: "omit" });
  } catch {
    throw new DriveError("network", "Dropbox couldn't be reached. Check your connection.");
  }
  return { response, json: (await response.json().catch(() => null)) as TokenResponse | null };
}

const refreshing = new Map<string, Promise<string>>();

async function refresh(accountId: string, held: DriveToken, deps: DropboxAuthDeps): Promise<string> {
  const record = await getDriveAccount(accountId);
  if (!record) throw signedOut(accountId, "Sign in to Dropbox again to continue.");
  const appKey = dropboxAppKey();
  if (!appKey) throw new DriveError("unavailable", "Dropbox is not set up on this copy of DLWAY.");
  const { response, json } = await postToken({ grant_type: "refresh_token", refresh_token: held.refreshToken!, client_id: appKey }, deps);
  if (!response.ok || !json?.access_token) {
    if (response.status === 429) throw new DriveError("throttled", "Dropbox is limiting how fast DLWAY may ask. Try again in a moment.", { status: 429 });
    if (response.status >= 500) throw new DriveError("network", "Dropbox is not answering right now. Try again in a moment.", { status: response.status });
    // Dropbox no longer knows the refresh token: it was revoked (here or in the person's Dropbox settings)
    await clearDriveToken(accountId);
    throw signedOut(accountId, "Dropbox no longer accepts this sign-in (it was taken back, or you were signed out). Sign in again.");
  }
  const now = clock(deps);
  const next: DriveToken = {
    ...held,
    token: json.access_token,
    expiresAt: now + Number(json.expires_in ?? 14_400) * 1000,
    ...(record.remember ? { refreshUntil: now + REMEMBER_MS } : {}),
  };
  await setDriveToken(accountId, next, record.remember);
  return next.token;
}

/** The token to send, renewed with the refresh token when it has run out. Never opens a window: DriveError("auth") when only a click can fix it. */
export async function dropboxToken(accountId: string, options: { force?: boolean } & DropboxAuthDeps = {}): Promise<string> {
  const held = await getDriveToken(accountId);
  if (!held) throw signedOut(accountId, "Sign in to Dropbox again to continue.");
  const now = clock(options);
  if (!options.force && held.expiresAt - EXPIRY_MARGIN_MS > now) return held.token;
  if (!held.refreshToken) throw signedOut(accountId, "Your Dropbox sign-in has expired. Sign in again.");
  if (held.refreshUntil && held.refreshUntil < now) {
    await clearDriveToken(accountId);
    throw signedOut(accountId, "DLWAY hasn't used this Dropbox sign-in for 30 days, so it was forgotten on this device. Sign in again.");
  }
  // several downloads asking at once share one renewal
  let running = refreshing.get(accountId);
  if (!running) {
    running = refresh(accountId, held, options).finally(() => refreshing.delete(accountId));
    refreshing.set(accountId, running);
  }
  return running;
}

export const prepareDropboxSignIn = async (): Promise<void> => {};

// ─── Sign-in window ──────────────────────────────────────────────────────────

export interface PopupLike {
  closed: boolean;
  close(): void;
  location: { href: string };
}

interface ChannelLike {
  onmessage: ((event: { data: unknown }) => void) | null;
  close(): void;
}

export interface DropboxSignInDeps extends DropboxAuthDeps {
  openWindow?: () => PopupLike | null;
  createChannel?: (name: string) => ChannelLike | null;
  /** How often the window is looked at to see whether the person closed it. */
  pollMs?: number;
  /** How long after the window closes an answer is still waited for. */
  graceMs?: number;
  timeoutMs?: number;
}

const openPopup = (): PopupLike | null => window.open("about:blank", "dlway-dropbox", "popup,width=520,height=720") as PopupLike | null;
const openChannel = (name: string): ChannelLike | null => (typeof BroadcastChannel === "undefined" ? null : (new BroadcastChannel(name) as unknown as ChannelLike));

function waitForAnswer(state: string, popup: PopupLike, deps: DropboxSignInDeps): Promise<DropboxAnswer> {
  return new Promise<DropboxAnswer>((resolve, reject) => {
    const channel = (deps.createChannel ?? openChannel)(dropboxAnswerChannel(state));
    const graceMs = deps.graceMs ?? 1500;
    let closedAt = 0;
    let finished = false;
    const finish = (settle: () => void) => {
      if (finished) return;
      finished = true;
      clearInterval(poll);
      clearTimeout(timeout);
      window.removeEventListener("message", onMessage);
      if (channel) {
        channel.onmessage = null;
        channel.close();
      }
      settle();
    };
    const accept = (data: unknown) => {
      if (isAnswerFor(data, state)) finish(() => resolve(data));
    };
    const onMessage = (event: MessageEvent) => {
      if (event.origin === window.location.origin) accept(event.data);
    };
    if (channel) channel.onmessage = (event) => accept(event.data);
    window.addEventListener("message", onMessage);
    const poll = setInterval(() => {
      let closed = false;
      try {
        closed = popup.closed;
      } catch {
        // a window that can't be asked is taken to be still open: the time limit ends the wait
      }
      if (!closed) return;
      closedAt ||= Date.now();
      if (Date.now() - closedAt > graceMs) finish(() => reject(new DriveError("cancelled", "Sign-in was closed before it finished. Nothing was shared.")));
    }, deps.pollMs ?? 500);
    const timeout = setTimeout(
      () =>
        finish(() => {
          try {
            popup.close();
          } catch {
            // already gone
          }
          reject(new DriveError("cancelled", "The Dropbox sign-in took too long and was stopped. Try again."));
        }),
      deps.timeoutMs ?? SIGN_IN_TIMEOUT_MS,
    );
  });
}

export interface DropboxSignInOptions {
  remember: boolean;
  /** Signing in again to a known account: the account that has to come back. */
  expectAccountId?: string;
  /** Adding another account: Dropbox is asked to show its sign-in again. */
  addAnother?: boolean;
}

/** Takes the permission back at Dropbox (and so every token of this app for this person, on every device). */
export async function revokeDropboxToken(token: string, deps: DropboxAuthDeps = {}): Promise<boolean> {
  try {
    const response = await doFetch(deps)(`${DROPBOX_API}/auth/token/revoke`, { method: "POST", headers: { Authorization: `Bearer ${token}` }, credentials: "omit" });
    return response.ok;
  } catch {
    return false;
  }
}

/**
 * Signs in (from a click) and keeps the account and its tokens. The window is opened before anything is awaited, or the browser would block it.
 */
export function signInDropbox(options: DropboxSignInOptions, deps: DropboxSignInDeps = {}): Promise<DriveAccount> {
  const appKey = dropboxAppKey();
  if (!appKey) return Promise.reject(new DriveError("unavailable", "Dropbox is not set up on this copy of DLWAY."));
  const popup = (deps.openWindow ?? openPopup)();
  if (!popup) return Promise.reject(new DriveError("popup-blocked", "Your browser blocked the sign-in window. Allow pop-ups for this site and try again."));

  return (async () => {
    try {
      const verifier = randomText(32);
      const state = randomText(24);
      const redirectUri = `${window.location.origin}${DROPBOX_CALLBACK_PATH}`;
      const challenge = await challengeFor(verifier);
      const answered = waitForAnswer(state, popup, deps);
      popup.location.href = buildAuthorizeUrl({ appKey, redirectUri, challenge, state, forceReauthentication: options.addAnother });
      const answer = await answered;
      if (answer.error) {
        if (answer.error === "access_denied") throw new DriveError("cancelled", "Sign-in was cancelled. Nothing was shared.");
        throw new DriveError("other", `Dropbox didn't sign you in${answer.errorDescription ? `: ${answer.errorDescription}` : "."}`);
      }

      const { response, json } = await postToken({ grant_type: "authorization_code", code: answer.code!, redirect_uri: redirectUri, code_verifier: verifier, client_id: appKey }, deps);
      if (!response.ok || !json?.access_token || !json.account_id) {
        throw new DriveError("other", `Dropbox didn't accept the sign-in${json?.error_description ? `: ${json.error_description}` : json?.error ? ` (${json.error})` : "."}`);
      }
      const granted = (json.scope ?? "").split(/\s+/).filter(Boolean);
      // the consent screen shows each permission, and a scoped app is only given what it was granted
      if (granted.length > 0 && !REQUIRED_SCOPES.every((scope) => granted.includes(scope))) {
        await revokeDropboxToken(json.access_token, deps);
        throw new DriveError("consent", "DLWAY needs permission to read your Dropbox files. Sign in again and leave every permission on.");
      }

      const id = `dropbox:${json.account_id}`;
      if (options.expectAccountId && id !== options.expectAccountId) {
        // a different account than the one this needs: DLWAY keeps nothing of it
        await revokeDropboxToken(json.access_token, deps);
        throw new DriveError("auth", "You signed in to a different Dropbox account than the one this needs.", { reauth: { provider: "dropbox", accountId: options.expectAccountId } });
      }

      const now = clock(deps);
      const user = await whoAmI({ accountId: id, token: async () => json.access_token!, fetchImpl: deps.fetchImpl }).catch(() => null);
      const existing = (await listDriveAccounts("dropbox")).find((a) => a.id === id);
      const account: DriveAccount = {
        id,
        provider: "dropbox",
        label: user?.email ?? user?.name?.display_name ?? "Dropbox account",
        providerUserId: json.account_id,
        remember: options.remember,
        createdAt: existing?.createdAt ?? now,
        lastUsedAt: now,
      };
      await saveDriveAccount(account);
      await setDriveToken(
        id,
        {
          token: json.access_token,
          expiresAt: now + Number(json.expires_in ?? 14_400) * 1000,
          scopes: granted,
          ...(json.refresh_token ? { refreshToken: json.refresh_token } : {}),
          ...(json.refresh_token && options.remember ? { refreshUntil: now + REMEMBER_MS } : {}),
        },
        options.remember,
      );
      return account;
    } finally {
      try {
        popup.close();
      } catch {
        // already closed
      }
    }
  })();
}

/** Forgets the account here; with `revoke`, also takes back the permission at Dropbox. `revoked` is false when that could not be done (offline, or the sign-in had already ended). */
export async function disconnectDropbox(accountId: string, options: { revoke: boolean } & DropboxAuthDeps): Promise<{ revoked: boolean }> {
  let revoked = false;
  if (options.revoke) {
    const token = await dropboxToken(accountId, options).catch(() => null);
    if (token) revoked = await revokeDropboxToken(token, options);
  }
  await removeDriveAccount(accountId);
  return { revoked };
}
