"use client";

// Sign in with Hugging Face, with no server of DLWAY's in the way. Hugging Face allows OAuth apps that have no client secret and are secured with
// PKCE instead, so the browser builds the sign-in address, the person agrees on huggingface.co, Hugging Face sends the browser back to a page of ours
// (/oauth/callback/huggingface) with a one-time code, and that page swaps the code for a token with a request made by the browser itself. The token goes
// from Hugging Face to the browser and nowhere else (lib/huggingface/token.ts keeps it).
//
// What is asked for is only what publishing needs: `openid profile` (who it is) and `contribute-repos` (create repositories, and reach only the ones this
// app created). A feature that needs more asks for more when it is used.
//
// Two ways to be known to Hugging Face, in this order:
//   1. An app registered once in Hugging Face's settings, without a secret, whose client id is in NEXT_PUBLIC_HF_OAUTH_CLIENT_ID. Local development needs it
//      (Hugging Face cannot read a document on localhost), and so does any address the person has not registered.
//   2. Otherwise, on a public https address, a metadata document the site serves at /.well-known/oauth-cimd (app/.well-known/oauth-cimd/route.ts) that
//      Hugging Face reads and uses as the client id: nothing registered by hand, so a copy of DLWAY at another address works the same way.
// Neither holds a secret. The id is public.

import { HF_CALLBACK_PATH, HF_CIMD_PATH, HF_SIGNIN_CHANNEL, HF_SIGNIN_SCOPES } from "./oauthConfig";
import type { HfAccount } from "./token";
import { setHfSignIn } from "./token";

export { HF_CALLBACK_PATH, HF_CIMD_PATH, HF_SIGNIN_CHANNEL, HF_SIGNIN_SCOPES };

const LOOPBACK = /^(localhost|127\.0\.0\.1|\[::1\])$/;

/** What `window.location` has that sign-in needs, so it can be tested. */
export interface Place {
  origin: string;
  hostname: string;
  protocol: string;
}

/** The client id to sign in with at this address, or null when sign-in is not set up here (the pasted token is then the way). */
export function hfClientId(place: Place = location, registered: string | undefined = process.env.NEXT_PUBLIC_HF_OAUTH_CLIENT_ID): string | null {
  if (registered && registered.trim()) return registered.trim();
  if (place.protocol === "https:" && !LOOPBACK.test(place.hostname)) return `${place.origin}${HF_CIMD_PATH}`;
  return null;
}

export const hfSignInAvailable = (): boolean => typeof window !== "undefined" && hfClientId() !== null;

export const hfRedirectUrl = (place: Place = location): string => `${place.origin}${HF_CALLBACK_PATH}`;

/** What travels with the sign-in and comes back with it: where the person was, and how the page was opened. */
export interface SignInState {
  /** A path in this site to return to when the sign-in had to take over the whole page. */
  returnTo?: string;
  mode: "popup" | "redirect";
}

/** The address of Hugging Face's consent page for this app. */
export async function hfAuthorizeUrl(state: SignInState, scopes = HF_SIGNIN_SCOPES): Promise<string> {
  const clientId = hfClientId();
  if (!clientId) throw new Error("Sign in with Hugging Face is not set up on this address. Paste a token instead.");
  const { oauthLoginUrl } = await import("@huggingface/hub");
  return oauthLoginUrl({ clientId, redirectUrl: hfRedirectUrl(), scopes, state: JSON.stringify(state) });
}

export interface SignInMessage {
  type: "signin";
  ok: boolean;
  /** What went wrong, in words. Never holds the code Hugging Face sent. */
  error?: string;
  account?: HfAccount;
}

/** A path that is safe to send the browser back to: inside this site and not a protocol-relative address. */
export function safeReturnTo(value: unknown): string | undefined {
  return typeof value === "string" && /^\/(?!\/)[^\s]*$/.test(value) ? value : undefined;
}

/** Reads what travelled with the sign-in. Anything that is not ours reads as a popup with nowhere to go back to. */
export function parseSignInState(raw: string | null | undefined): SignInState {
  try {
    const parsed = JSON.parse(raw ?? "{}") as Partial<SignInState>;
    return { mode: parsed.mode === "redirect" ? "redirect" : "popup", returnTo: safeReturnTo(parsed.returnTo) };
  } catch {
    return { mode: "popup" };
  }
}

/** The account a user-info answer describes. */
export function accountOf(userInfo: { preferred_username?: string; name?: string; picture?: string }): HfAccount {
  return { name: userInfo.preferred_username ?? "", fullName: userInfo.name, avatarUrl: userInfo.picture };
}

/**
 * Finishes a sign-in on the callback page: swaps the code in `redirectedUrl` for a token, keeps it, and says who it is for. The caller has already taken
 * the code out of the page's own address.
 */
export async function completeHfSignIn(redirectedUrl: string): Promise<{ account: HfAccount; state: SignInState }> {
  const { oauthHandleRedirect } = await import("@huggingface/hub");
  const result = await oauthHandleRedirect({ redirectedUrl });
  const account = accountOf(result.userInfo);
  const scopes = result.scope.split(/\s+/).filter(Boolean);
  await setHfSignIn({ token: result.accessToken, expiresAt: result.accessTokenExpiresAt.getTime(), scopes, account });
  // The library hands back the state we put in the address.
  return { account, state: parseSignInState(result.state) };
}

export type SignInOutcome = { kind: "signed-in"; account: HfAccount } | { kind: "redirecting" } | { kind: "closed" } | { kind: "failed"; error: string };

/**
 * Starts a sign-in from a click. A popup opens at once (before anything is waited for, or the browser blocks it) and is sent to Hugging Face when the
 * address is ready; the Studio is never navigated away from, so nothing unsaved is at risk. A blocked popup falls back to taking over the page, which
 * comes back to `returnTo` when it is done.
 */
export async function signInWithHuggingFace(options: { scopes?: string; returnTo?: string } = {}): Promise<SignInOutcome> {
  const returnTo = safeReturnTo(options.returnTo ?? `${location.pathname}${location.search}`);
  const popup = window.open("", "dlway-hf-signin", "popup=yes,width=520,height=760");
  try {
    if (!popup) {
      window.location.assign(await hfAuthorizeUrl({ mode: "redirect", returnTo }, options.scopes));
      return { kind: "redirecting" };
    }
    popup.document.title = "Signing in with Hugging Face";
    popup.location.href = await hfAuthorizeUrl({ mode: "popup", returnTo }, options.scopes);
  } catch (error) {
    popup?.close();
    return { kind: "failed", error: error instanceof Error ? error.message : String(error) };
  }

  return new Promise<SignInOutcome>((resolve) => {
    const channel = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel(HF_SIGNIN_CHANNEL) : null;
    const finish = (outcome: SignInOutcome) => {
      window.clearInterval(watch);
      channel?.close();
      resolve(outcome);
    };
    // The popup closing with no message is the person cancelling.
    const watch = window.setInterval(() => {
      if (popup.closed) finish({ kind: "closed" });
    }, 500);
    if (channel) {
      channel.onmessage = (event: MessageEvent<SignInMessage>) => {
        const message = event.data;
        if (message?.type !== "signin") return;
        finish(message.ok && message.account ? { kind: "signed-in", account: message.account } : { kind: "failed", error: message.error ?? "The sign-in did not finish." });
      };
    }
  });
}
