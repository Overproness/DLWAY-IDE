"use client";
import { useSyncExternalStore } from "react";
import { getAiPolicyRevision, getAiPolicySnapshot, subscribeAiPolicy } from "@/lib/ai/policy-state";
export function useAiPolicy() {
  useSyncExternalStore(subscribeAiPolicy, getAiPolicyRevision, () => 0);
  return getAiPolicySnapshot();
}
