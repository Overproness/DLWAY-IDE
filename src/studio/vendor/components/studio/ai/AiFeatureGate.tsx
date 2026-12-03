"use client";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { aiOffReason } from "@/lib/ai/switches";
import type { AiFeature } from "@/lib/ai/policy";
import { requestOpenView } from "@/lib/studioNavigation";
import { useAiPolicy } from "./useAiPolicy";
export function AiFeatureGate({ feature, projectId, children }: { feature: AiFeature; projectId?: string | null; children: ReactNode }) {
  useAiPolicy(); const reason = aiOffReason(feature, projectId);
  if (!reason) return children;
  return <div className="flex h-full flex-col items-start justify-center gap-3 p-8"><h2 className="text-lg font-semibold">{feature === "research" ? "Research is disabled" : feature === "copilot" ? "Copilot is disabled" : "AI is disabled"}</h2><p className="max-w-lg text-sm text-muted-foreground">{reason} Your existing work is retained.</p><Button variant="outline" onClick={() => requestOpenView({ view: "settings", target: { section: "ai" } })}>Open AI settings</Button></div>;
}
