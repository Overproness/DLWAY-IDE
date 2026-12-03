// Google's sign-in and file-picker code. Neither can be copied onto this site (Google serves them and changes them), so they are loaded from Google, only when the person opens the Google
// Drive source. The page's content security policy allows scripts our own scripts add (it carries a nonce and 'strict-dynamic'), and the picker's frames (proxy.ts).

import { DriveError } from "../types";

const loaded = new Map<string, Promise<void>>();

export function loadScript(src: string): Promise<void> {
  let promise = loaded.get(src);
  if (!promise) {
    promise = new Promise<void>((resolve, reject) => {
      const script = document.createElement("script");
      script.src = src;
      script.async = true;
      const nonce = document.querySelector<HTMLMetaElement>('meta[name="csp-nonce"]')?.content;
      if (nonce) script.nonce = nonce;
      script.onload = () => resolve();
      script.onerror = () => {
        loaded.delete(src);
        script.remove();
        reject(new DriveError("unavailable", "Google's code couldn't be loaded. Check your connection, or whether a content blocker is stopping it."));
      };
      document.head.appendChild(script);
    });
    loaded.set(src, promise);
  }
  return promise;
}

export const loadGoogleSignIn = () => loadScript("https://accounts.google.com/gsi/client");

export async function loadGooglePicker(): Promise<void> {
  await loadScript("https://apis.google.com/js/api.js");
  const gapi = (window as unknown as { gapi?: { load(name: string, options: { callback: () => void; onerror: () => void }): void } }).gapi;
  if (!gapi) throw new DriveError("unavailable", "Google's picker couldn't be loaded.");
  await new Promise<void>((resolve, reject) => gapi.load("picker", { callback: () => resolve(), onerror: () => reject(new DriveError("unavailable", "Google's picker couldn't be loaded.")) }));
}
