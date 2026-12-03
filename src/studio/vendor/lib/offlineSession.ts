// Opening the Studio without a connection (trust_and_gpu_plan.md, W4). It is off unless the person switches it on for this browser
// (Settings > Compute > Open without a connection); off, the Studio needs a connection to open, as it always did. The session normally has to be confirmed by the server before
// the Studio opens (components/auth/StudioAuthGate.tsx). With no connection it cannot be, so the Studio may open on this device's
// projects when this browser was signed in to an account within the last week, the life of a sign-in. Nothing the server would do is
// allowed meanwhile: there is no access token, so AI, Kaggle, databases and the rest wait until the connection returns and the session
// is confirmed (or, if it was ended elsewhere, the person is sent to sign in).
//
// What is kept, only while it is switched on: the account's id, name and email, and when it was last confirmed, in this browser's local
// storage. Signing out, the server saying the session is over, or switching it off removes it.

import type { AuthUser } from "./auth";

const KEY = "dlway:verified-session";
const CHOICE_KEY = "dlway:offline-studio";
const listeners = new Set<() => void>();

/** Whether the person switched on opening the Studio without a connection, in this browser. Off by default. */
export function offlineStudioChosen(): boolean {
  try {
    return typeof localStorage !== "undefined" && localStorage.getItem(CHOICE_KEY) === "on";
  } catch {
    return false;
  }
}

export function setOfflineStudioChosen(on: boolean): void {
  try {
    if (on) localStorage.setItem(CHOICE_KEY, "on");
    else {
      localStorage.removeItem(CHOICE_KEY);
      localStorage.removeItem(KEY);
    }
  } catch {
    // Storage blocked: the choice cannot be kept, so it stays off.
  }
  for (const listener of listeners) listener();
}

export function subscribeOfflineStudioChoice(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
export const OFFLINE_SESSION_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

interface Marker {
  user: AuthUser;
  at: number;
}

function read(): Marker | null {
  try {
    if (typeof localStorage === "undefined") return null;
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "null") as Marker | null;
    if (!raw || typeof raw.at !== "number" || !raw.user || typeof raw.user.id !== "string") return null;
    return raw;
  } catch {
    return null;
  }
}

export function rememberVerifiedSession(user: AuthUser, now = Date.now()): void {
  if (!offlineStudioChosen()) return;
  try {
    localStorage.setItem(KEY, JSON.stringify({ user: { id: user.id, email: user.email, name: user.name }, at: now }));
  } catch {
    // Storage blocked: the Studio then needs a connection to open, as before.
  }
}

export function forgetVerifiedSession(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // Nothing to forget.
  }
}

/** The account to open the Studio as while offline, or null. A user already in memory must be the same account as the one remembered. */
export function offlineSessionUser(current: AuthUser | null, now = Date.now()): AuthUser | null {
  if (!offlineStudioChosen()) return null;
  const marker = read();
  if (!marker || now - marker.at > OFFLINE_SESSION_MAX_AGE_MS || marker.at > now + 60_000) return null;
  if (current && current.id !== marker.user.id) return null;
  return marker.user;
}
