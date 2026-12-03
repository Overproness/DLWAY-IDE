"use client";

// Signing in with Microsoft for OneDrive, with MSAL: the authorization code flow with PKCE, in the browser, with no server and no secret. Tokens are MSAL's to keep (in this browser's
// storage, or for the tab only when the person doesn't want to be remembered). A refresh token for a browser app lasts 24 hours; after that a click signs in again. The hidden-frame
// renewal is never used (the page can't be framed, and third-party cookies are often blocked), so renewal is the refresh token or a click.

import { getDriveAccount, listDriveAccounts, removeDriveAccount, saveDriveAccount } from "../accounts";
import { microsoftClientId } from "../config";
import { DriveError, type DriveAccount } from "../types";

// types only: the library itself is loaded when sign-in is (scripts/check-bundle-discipline.mjs keeps it so)
type PublicClientApplication = import("@azure/msal-browser").PublicClientApplication;
type AccountInfo = import("@azure/msal-browser").AccountInfo;

export const MS_CALLBACK_PATH = "/oauth/callback/microsoft";
/** What signing in asks for. `offline_access` and the identity scopes are added by MSAL. */
export const MS_SCOPES = ["User.Read", "Files.Read"];
/** Asked for only when the person opens a file someone shared with them. */
export const MS_SHARED_SCOPES = [...MS_SCOPES, "Files.Read.All"];

const instances = new Map<boolean, Promise<PublicClientApplication>>();
const ready = new Map<boolean, PublicClientApplication>();

/** The MSAL instance whose storage matches the person's choice. Loading it before the click lets the click open the sign-in window. */
export function msalApp(remember: boolean): Promise<PublicClientApplication> {
  let instance = instances.get(remember);
  if (!instance) {
    instance = (async () => {
      const clientId = microsoftClientId();
      if (!clientId) throw new DriveError("unavailable", "OneDrive is not set up on this copy of DLWAY.");
      const { PublicClientApplication } = await import("@azure/msal-browser");
      const app = new PublicClientApplication({
        auth: { clientId, authority: "https://login.microsoftonline.com/common", redirectUri: `${window.location.origin}${MS_CALLBACK_PATH}` },
        cache: { cacheLocation: remember ? "localStorage" : "sessionStorage" },
      });
      await app.initialize();
      ready.set(remember, app);
      return app;
    })();
    instance.catch(() => instances.delete(remember));
    instances.set(remember, instance);
  }
  return instance;
}

export async function prepareMicrosoftSignIn(remember: boolean): Promise<void> {
  await msalApp(remember);
}

interface MsalLikeError {
  name?: string;
  errorCode?: string;
  errorMessage?: string;
  subError?: string;
  message?: string;
}

/** What MSAL's or Microsoft's error means, in the person's words. */
export function microsoftError(error: unknown, accountId = "", shared = false): DriveError {
  if (error instanceof DriveError) return error;
  const e = (error ?? {}) as MsalLikeError;
  const code = e.errorCode ?? "";
  const text = `${e.errorMessage ?? ""} ${e.message ?? ""} ${e.subError ?? ""}`;
  const reauth = { provider: "microsoft" as const, accountId, ...(shared ? { shared: true } : {}) };
  if (/AADSTS90094|AADSTS900971|admin[_ ]?(consent|approval)/i.test(text))
    return new DriveError("admin-approval", "Your organisation needs an administrator to approve DLWAY before you can use OneDrive here. Ask them to allow the app DLWAY with permission to read your files.");
  if (/AADSTS50020|AADSTS50194/i.test(text)) return new DriveError("forbidden", "This kind of Microsoft account can't be used with DLWAY's app registration.");
  if (code === "popup_window_error" || code === "empty_window_error") return new DriveError("popup-blocked", "Your browser blocked the sign-in window. Allow pop-ups for this site and try again.");
  if (code === "user_cancelled") return new DriveError("cancelled", "Sign-in was closed before it finished. If Microsoft said your organisation has to approve DLWAY, ask an administrator.");
  if (/AADSTS65004|access_denied/i.test(`${code} ${text}`)) return new DriveError("cancelled", "Sign-in was cancelled. Nothing was shared.");
  if (code === "interaction_in_progress") return new DriveError("other", "A Microsoft sign-in window is already open. Finish or close it, then try again.");
  if (code === "consent_required" || /AADSTS65001|consent_required/i.test(text)) return new DriveError("consent", "Microsoft needs your consent first.", { reauth });
  if (e.name === "InteractionRequiredAuthError" || /^(interaction_required|login_required|no_tokens_found|token_refresh_required|refresh_token_expired|no_account_error)$/.test(code))
    return new DriveError("auth", "Your Microsoft sign-in has expired. Sign in again.", { reauth });
  if (code === "no_network_connectivity" || code === "post_request_failed" || code === "get_request_failed") return new DriveError("network", "Microsoft couldn't be reached. Check your connection.");
  return new DriveError("other", `Microsoft sign-in failed${e.errorMessage || e.message ? `: ${e.errorMessage ?? e.message}` : "."}`);
}

async function accountInfo(account: DriveAccount): Promise<{ app: PublicClientApplication; info: AccountInfo | null }> {
  const app = await msalApp(account.remember);
  return { app, info: app.getAccount({ homeAccountId: account.providerUserId }) };
}

/** The token to send, taken without a window. DriveError("auth" | "consent") when that is not possible. */
export async function microsoftToken(accountId: string, shared = false): Promise<string> {
  const record = await getDriveAccount(accountId);
  const signedOut = () => new DriveError("auth", "Sign in to OneDrive again to continue.", { reauth: { provider: "microsoft", accountId, ...(shared ? { shared: true } : {}) } });
  if (!record) throw signedOut();
  const { app, info } = await accountInfo(record);
  if (!info) throw signedOut();
  const { CacheLookupPolicy } = await import("@azure/msal-browser");
  try {
    const result = await app.acquireTokenSilent({ scopes: shared ? MS_SHARED_SCOPES : MS_SCOPES, account: info, cacheLookupPolicy: CacheLookupPolicy.AccessTokenAndRefreshToken });
    return result.accessToken;
  } catch (error) {
    throw microsoftError(error, accountId, shared);
  }
}

export interface MicrosoftSignInOptions {
  remember: boolean;
  loginHint?: string;
  expectAccountId?: string;
  /** Ask for the shared-files permission as well (from a click, once the person opens a shared file). */
  shared?: boolean;
}

/** Signs in (from a click, with MSAL already prepared) and keeps the account. */
export function signInMicrosoft(options: MicrosoftSignInOptions): Promise<DriveAccount> {
  const popup = (app: PublicClientApplication) =>
    app.loginPopup({
      scopes: options.shared ? MS_SHARED_SCOPES : MS_SCOPES,
      redirectUri: `${window.location.origin}${MS_CALLBACK_PATH}`,
      ...(options.loginHint ? { loginHint: options.loginHint } : { prompt: "select_account" }),
    });
  const app = ready.get(options.remember);
  // already loaded: the window opens inside the click
  const signedIn = app ? popup(app) : msalApp(options.remember).then(popup);
  return signedIn.then(
    async (result) => {
      const info = result.account;
      const id = `microsoft:${info.homeAccountId}`;
      if (options.expectAccountId && id !== options.expectAccountId) throw new DriveError("auth", `You signed in as ${info.username}, which is not the account this needs.`, { reauth: { provider: "microsoft", accountId: options.expectAccountId } });
      const existing = (await listDriveAccounts("microsoft")).find((a) => a.id === id);
      const now = Date.now();
      const account: DriveAccount = {
        id,
        provider: "microsoft",
        label: info.username || info.name || "Microsoft account",
        providerUserId: info.homeAccountId,
        remember: options.remember,
        createdAt: existing?.createdAt ?? now,
        lastUsedAt: now,
        ...(options.shared || existing?.sharedAccess ? { sharedAccess: true } : {}),
      };
      await saveDriveAccount(account);
      return account;
    },
    (error) => {
      throw microsoftError(error, options.expectAccountId ?? "", options.shared);
    },
  );
}

/** Forgets the account and its tokens here. Microsoft offers no way for a browser to take back the permission; the person does that on their account page. */
export async function disconnectMicrosoft(accountId: string): Promise<void> {
  const record = await getDriveAccount(accountId);
  if (record) {
    try {
      const { app, info } = await accountInfo(record);
      if (info) await app.clearCache({ account: info });
    } catch {
      // the record is removed either way
    }
  }
  await removeDriveAccount(accountId);
}
