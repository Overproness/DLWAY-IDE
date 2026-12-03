"use client";

// The pieces the checks sections share: a mark for each status, a row, a note about something worth knowing before publishing, and a duration in words.

import { Check, Loader2, TriangleAlert, X } from "lucide-react";
import type { ReviewItem } from "@/lib/deploy/checks/review";
import type { CheckResult } from "@/lib/deploy/checks/run";
import { Callout, HubButton } from "../datahub/ui/hub";

export function Mark({ status }: { status: CheckResult["status"] | "waiting" }) {
  if (status === "waiting") return <Loader2 aria-hidden className="mt-0.5 h-4 w-4 shrink-0 animate-spin text-primary" />;
  if (status === "failed") return <X aria-hidden className="mt-0.5 h-4 w-4 shrink-0 rounded-full border border-hub-danger/50 bg-hub-danger/10 p-0.5 text-hub-danger" />;
  if (status === "warning") return <TriangleAlert aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-hub-warn" />;
  if (status === "skipped") return <span aria-hidden className="mt-0.5 h-4 w-4 shrink-0 rounded-full border border-dashed border-muted-foreground/50" />;
  return <Check aria-hidden className="mt-0.5 h-4 w-4 shrink-0 rounded-full border border-hub-success/50 bg-hub-success/10 p-0.5 text-hub-success" />;
}

export function Row({ status, title, detail }: { status: CheckResult["status"] | "waiting"; title: string; detail: string }) {
  return (
    <li className="flex items-start gap-3 border-b border-border/70 py-3 last:border-b-0" data-check-status={status}>
      <Mark status={status} />
      <div className="min-w-0">
        <p className="text-[13px] font-semibold text-foreground">{title}</p>
        <p className="mt-0.5 break-words text-[12px] leading-snug text-muted-foreground">{detail}</p>
      </div>
    </li>
  );
}

export const ms = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)} s` : `${n < 10 ? n.toFixed(1) : Math.round(n)} ms`);

export function Review({ item, onFix }: { item: ReviewItem; onFix: (item: ReviewItem) => void }) {
  return (
    <Callout tone={item.severity === "warning" ? "warn" : "neutral"} actions={item.fix ? <HubButton variant="text" size="sm" onClick={() => onFix(item)}>{item.fix.label}</HubButton> : undefined}>
      {item.message}
    </Callout>
  );
}
