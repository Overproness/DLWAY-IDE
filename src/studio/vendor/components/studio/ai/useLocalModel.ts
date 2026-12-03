"use client";
// The model server the person set on this computer, kept current as it changes (this tab or another). Read through useSyncExternalStore so a page rendered on the server
// and then hydrated agrees with itself: the server snapshot is "nothing set".

import { useSyncExternalStore } from "react";
import { getLocalModelName, getLocalModelOrigin } from "@/lib/ai/offline";
import { subscribeAiPolicy } from "@/lib/ai/policy-state";

function subscribe(notify: () => void): () => void {
  const stop = subscribeAiPolicy(notify);
  window.addEventListener("storage", notify);
  return () => {
    stop();
    window.removeEventListener("storage", notify);
  };
}

export function useLocalModelOrigin(): string | null {
  return useSyncExternalStore(subscribe, () => getLocalModelOrigin(), () => null);
}

export function useLocalModelName(): string | null {
  return useSyncExternalStore(subscribe, () => getLocalModelName(), () => null);
}
