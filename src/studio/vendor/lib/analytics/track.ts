// A way for any part of the app to say "this was done" without importing the analytics client, which pulls in stores and toasts.
// It only raises a browser event; lib/analytics/browser.ts listens for it and sends it if collection is on. Outside a browser it does
// nothing, so server code and tests can call it freely.

import type { AnalyticsEventName } from "./events";

export const ANALYTICS_EVENT = "dlway:analytics";

export interface AnalyticsEventDetail {
  name: AnalyticsEventName;
  props?: Record<string, unknown>;
}

export function track(name: AnalyticsEventName, props: Record<string, unknown> = {}): void {
  if (typeof window === "undefined") return;
  try {
    window.dispatchEvent(new CustomEvent<AnalyticsEventDetail>(ANALYTICS_EVENT, { detail: { name, props } }));
  } catch {
    /* analytics must never get in a person's way */
  }
}
