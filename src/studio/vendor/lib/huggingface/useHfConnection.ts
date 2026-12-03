"use client";

// The Hugging Face connection as a screen reads it: who is connected and how, and when a sign-in will stop working. It follows the connection as it changes
// (a sign-in finished in a popup, a token pasted or removed, a sign-in in another tab) and re-reads when the sign-in expires, so "signed in" never outlives the token.

import { useEffect, useState } from "react";
import { HF_SIGNIN_CHANNEL } from "./oauthConfig";
import { getHfConnectionState, refreshHfConnection, subscribeHfConnection, type HfConnectionState } from "./token";

export function useHfConnection(): HfConnectionState | null {
  const [state, setState] = useState<HfConnectionState | null>(null);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = async () => {
      const next = await getHfConnectionState();
      if (cancelled) return;
      setState(next);
      if (timer) clearTimeout(timer);
      // The moment a sign-in expires the screen is told, so the button changes to "Sign in again" without a click.
      if (next.state === "signed-in") timer = setTimeout(() => void read(), Math.min(Math.max(next.expiresAt - Date.now() + 250, 250), 2_000_000_000));
    };
    void read();
    const stop = subscribeHfConnection(() => void read());
    // The popup's callback page runs in another window of this origin: it keeps the token in storage and says so here.
    let channel: BroadcastChannel | null = null;
    if (typeof BroadcastChannel !== "undefined") {
      channel = new BroadcastChannel(HF_SIGNIN_CHANNEL);
      channel.onmessage = () => refreshHfConnection();
    }
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      stop();
      channel?.close();
    };
  }, []);

  return state;
}
