"use client";

// How the Transform window's panels are sized, remembered in this browser. Each size is a number of pixels the person dragged a panel to; a panel without one is
// automatic (it follows the window). Nothing here is needed to use the window, so storage that is blocked or holds something else is ignored.

import { useCallback, useEffect, useState } from "react";

export interface TransformLayout {
  /** Width of the left rail (queries, parameters, measures). */
  left?: number;
  /** Width of the applied steps rail. */
  right?: number;
  /** Height of the step editor under the table. */
  steps?: number;
  /** Height of the code panel's body. */
  code?: number;
}

const KEY = "dlway:transform:layout";
const FIELDS = ["left", "right", "steps", "code"] as const;
/** Nothing a person drags to is bigger than a screen; a number past this is not a size this code wrote. */
const LARGEST = 4000;

/** The layout stored as text; only sizes that are numbers a panel could have are kept. */
export function parseLayout(raw: string | null | undefined): TransformLayout {
  if (!raw) return {};
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object") return {};
    const layout: TransformLayout = {};
    for (const field of FIELDS) {
      const size = (value as Record<string, unknown>)[field];
      if (typeof size === "number" && Number.isFinite(size) && size > 0 && size <= LARGEST) layout[field] = Math.round(size);
    }
    return layout;
  } catch {
    return {};
  }
}

/** The layout as text to store: only the panels that have a size of their own. */
export function stringifyLayout(layout: TransformLayout): string {
  const kept: TransformLayout = {};
  for (const field of FIELDS) if (layout[field] !== undefined) kept[field] = layout[field];
  return JSON.stringify(kept);
}

/** The layout and a way to change some of it (a panel set to undefined goes back to automatic). Read after the window has mounted, written whenever it changes. */
export function useTransformLayout(): [TransformLayout, (patch: Partial<TransformLayout>) => void] {
  const [layout, setLayout] = useState<TransformLayout>({});
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let stored: string | null = null;
    try {
      stored = window.localStorage.getItem(KEY);
    } catch {
      // Storage is blocked: the sizes last as long as the window.
    }
    // eslint-disable-next-line react-hooks/set-state-in-effect -- a preference of this browser, which does not exist on the server render
    setLayout(parseLayout(stored));
    setLoaded(true);
  }, []);

  useEffect(() => {
    if (!loaded) return;
    try {
      window.localStorage.setItem(KEY, stringifyLayout(layout));
    } catch {
      // Not remembered this time; the sizes still apply.
    }
  }, [layout, loaded]);

  const change = useCallback((patch: Partial<TransformLayout>) => setLayout((current) => ({ ...current, ...patch })), []);
  return [layout, change];
}
