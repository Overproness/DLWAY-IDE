"use client";

// The auto-refresh controller of autoRefresh.ts as a hook: the settings are kept for this browser and project (a viewer's choice, like a remembered tab), the timer follows them, a hidden tab pauses it, and the dashboard's own
// reads are passed in as `probe` and `apply`, held in refs so the timer always calls the newest ones.
import { useCallback, useEffect, useRef, useState } from "react";
import { AutoRefresher, DEFAULT_AUTO_REFRESH, INITIAL_REFRESH_STATE, normalizeAutoRefresh, type AutoRefreshSettings, type AutoRefreshState, type ProbeResult } from "./autoRefresh";

const keyOf = (projectId: string | null): string => `dlway:dashboard:autoRefresh:${projectId ?? "none"}`;

export function loadAutoRefresh(projectId: string | null): AutoRefreshSettings {
  try {
    const raw = localStorage.getItem(keyOf(projectId));
    return raw ? normalizeAutoRefresh(JSON.parse(raw) as Partial<AutoRefreshSettings>) : DEFAULT_AUTO_REFRESH;
  } catch {
    return DEFAULT_AUTO_REFRESH;
  }
}

export interface UseAutoRefresh {
  settings: AutoRefreshSettings;
  setSettings: (patch: Partial<AutoRefreshSettings>) => void;
  state: AutoRefreshState;
  refreshNow: () => void;
  /** Tells the controller the fingerprint of a dataset the dashboard has loaded, so the first check does not take it for new. */
  seed: (known: Record<string, string>) => void;
}

export function useAutoRefresh<T>(options: { projectId: string | null; probe: () => Promise<ProbeResult<T>[]>; apply: (changed: ProbeResult<T>[]) => void }): UseAutoRefresh {
  const { projectId } = options;
  const [settings, setSettingsState] = useState<AutoRefreshSettings>(DEFAULT_AUTO_REFRESH);
  const [state, setState] = useState<AutoRefreshState>(INITIAL_REFRESH_STATE);
  const settingsRef = useRef(settings);
  const [refresher] = useState<AutoRefresher<T> | null>(() =>
    typeof window === "undefined"
      ? null
      : new AutoRefresher<T>({
          probe: async () => [],
          apply: () => {},
          onState: setState,
          isHidden: () => typeof document !== "undefined" && document.visibilityState === "hidden",
        }),
  );
  // the timer calls the newest probe and apply
  useEffect(() => {
    refresher?.setHandlers(options.probe, options.apply);
  });

  // the settings kept for this project
  useEffect(() => {
    const loaded = loadAutoRefresh(projectId);
    settingsRef.current = loaded;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- restoring a client-only preference post-mount
    setSettingsState(loaded);
    refresher?.configure(loaded);
  }, [projectId, refresher]);

  useEffect(() => {
    const onVisible = () => refresher?.visibilityChanged();
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [refresher]);

  useEffect(() => () => refresher?.dispose(), [refresher]);

  const setSettings = useCallback(
    (patch: Partial<AutoRefreshSettings>) => {
      const next = normalizeAutoRefresh({ ...settingsRef.current, ...patch });
      settingsRef.current = next;
      setSettingsState(next);
      try {
        localStorage.setItem(keyOf(projectId), JSON.stringify(next));
      } catch {
        // a private window keeps the choice for the session only
      }
      refresher?.configure(next);
    },
    [projectId, refresher],
  );

  const refreshNow = useCallback(() => void refresher?.tick(), [refresher]);
  const seed = useCallback((known: Record<string, string>) => refresher?.seed(known), [refresher]);
  return { settings, setSettings, state, refreshNow, seed };
}
