"use client";
// Whether Data saver is on, kept current as the setting or the connection changes.

import { useSyncExternalStore } from "react";
import { browserConnection, currentDataSaver, subscribeDataSaver } from "@/lib/net/dataSaverSetting";
import type { DataSaverState } from "@/lib/net/dataSaver";

function subscribe(notify: () => void): () => void {
  const stop = subscribeDataSaver(notify);
  window.addEventListener("storage", notify);
  const connection = browserConnection() as (EventTarget | null);
  connection?.addEventListener?.("change", notify);
  return () => {
    stop();
    window.removeEventListener("storage", notify);
    connection?.removeEventListener?.("change", notify);
  };
}

const OFF = JSON.stringify({ active: false, reason: null });

export function useDataSaver(): DataSaverState {
  const raw = useSyncExternalStore(subscribe, () => JSON.stringify(currentDataSaver()), () => OFF);
  return JSON.parse(raw) as DataSaverState;
}
