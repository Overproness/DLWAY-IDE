"use client";

import { useSyncExternalStore } from "react";
import { getProfileCacheRevision, subscribeProfileCache } from "@/lib/dataHub/profile/profileStore";

export function useProfileCacheRevision(): number {
  return useSyncExternalStore(subscribeProfileCache, getProfileCacheRevision, () => 0);
}
