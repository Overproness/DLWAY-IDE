"use client";

import { useMemo, useSyncExternalStore } from "react";
import { parseOcrPreferences, storedOcrPreferences, subscribeOcrPreferences, type OcrPreferences } from "@/lib/research/ocrPreferences";

/** The OCR preferences of this browser, current in every screen that shows them. */
export function useOcrPreferences(): OcrPreferences {
  const raw = useSyncExternalStore(subscribeOcrPreferences, storedOcrPreferences, () => null);
  return useMemo(() => parseOcrPreferences(raw), [raw]);
}
