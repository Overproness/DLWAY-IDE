"use client";

// Per-device notification preferences. They live in this browser's IndexedDB `kv` store — not in
// EditorSettings or on the server — because desktop-alert permission and a webhook URL are both
// facts about this browser profile, and jobs only ever run in this browser anyway.

import { create } from "zustand";
import { get as idbGet, put as idbPut } from "@/lib/idb/db";
import { openStudioDb } from "@/lib/idb/schema";
import type { WebhookFormat } from "./webhookFormat";

export interface NotificationPrefs {
  /** Desktop (OS) alerts through the browser Notifications API. */
  desktop: boolean;
  /** Only alert while DLWAY's tab is in the background — in-app toasts cover the rest. */
  onlyWhenHidden: boolean;
  onDone: boolean;
  onFailed: boolean;
  /** Jobs shorter than this never alert: a two-second import finishing is not news. */
  minDurationSec: number;
  webhook: {
    enabled: boolean;
    url: string;
    onDone: boolean;
    onFailed: boolean;
    /** How the message is laid out: a plain JSON summary, a Slack message or a Microsoft Teams card. */
    format?: WebhookFormat;
  };
}

export const DEFAULT_NOTIFICATION_PREFS: NotificationPrefs = {
  desktop: false,
  onlyWhenHidden: true,
  onDone: true,
  onFailed: true,
  minDurationSec: 10,
  webhook: { enabled: false, url: "", onDone: true, onFailed: true, format: "generic" },
};

const KV_KEY = "notifications.prefs";

function withDefaults(stored: Partial<NotificationPrefs> | undefined): NotificationPrefs {
  return {
    ...DEFAULT_NOTIFICATION_PREFS,
    ...stored,
    webhook: { ...DEFAULT_NOTIFICATION_PREFS.webhook, ...stored?.webhook },
  };
}

interface NotificationPrefsState {
  prefs: NotificationPrefs;
  loaded: boolean;
  load(): Promise<void>;
  update(patch: Partial<Omit<NotificationPrefs, "webhook">> & { webhook?: Partial<NotificationPrefs["webhook"]> }): Promise<void>;
}

export const useNotificationPrefs = create<NotificationPrefsState>()((set, get) => ({
  prefs: DEFAULT_NOTIFICATION_PREFS,
  loaded: false,

  async load() {
    if (get().loaded) return;
    try {
      const db = await openStudioDb();
      const row = await idbGet<{ key: string; value: Partial<NotificationPrefs> }>(db, "kv", KV_KEY);
      set({ prefs: withDefaults(row?.value), loaded: true });
    } catch {
      set({ loaded: true }); // private mode or blocked storage: run on defaults (alerts off)
    }
  },

  async update(patch) {
    const current = get().prefs;
    const next: NotificationPrefs = { ...current, ...patch, webhook: { ...current.webhook, ...patch.webhook } };
    set({ prefs: next });
    try {
      const db = await openStudioDb();
      await idbPut(db, "kv", { key: KV_KEY, value: next });
    } catch {
      // Keeps working for this session even if the write fails.
    }
  },
}));
