"use client";

import { useState } from "react";
import { AlertTriangle, ChevronDown, ChevronRight } from "lucide-react";
import type { D4Finding } from "./d4Impact";

/** The notice a dashboard shows the first time it opens after decision D4 changed how formulas treat empty cells, text in arithmetic and a division by 0: which visuals may show other
 *  numbers than before, and why. Dismissed once and gone for good (the dashboard remembers). */
export function D4Notice({ findings, onDismiss, onShow }: { findings: D4Finding[]; onDismiss: () => void; onShow?: (finding: D4Finding) => void }) {
  const [open, setOpen] = useState(false);
  if (findings.length === 0) return null;
  return (
    <div role="status" aria-label="Some numbers on this dashboard may have changed" className="flex-shrink-0 border-b border-hub-warn/40 bg-hub-warn/[0.07] px-3 py-1.5 text-xs">
      <div className="flex items-center gap-2">
        <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-hub-warn" />
        <span className="min-w-0 flex-1">
          <span className="font-medium">
            {findings.length === 1 ? "1 visual" : `${findings.length} visuals`} on this dashboard may show different numbers than before.
          </span>{" "}
          A division by 0 or text in a sum is now an empty cell, not 0, and empty cells are left out of averages and counts.
        </span>
        <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="flex shrink-0 items-center gap-0.5 text-primary hover:underline">
          {open ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
          {open ? "Hide the list" : "Which ones"}
        </button>
        <button type="button" onClick={onDismiss} className="shrink-0 rounded border border-border px-2 py-0.5 hover:bg-foreground/5">
          Got it
        </button>
      </div>
      {open && (
        <ul className="mt-1.5 flex max-h-48 flex-col gap-1 overflow-y-auto pl-5">
          {findings.map((f) => (
            <li key={f.widgetId} className="leading-snug">
              {onShow ? (
                <button type="button" onClick={() => onShow(f)} className="font-medium text-primary hover:underline">
                  {f.pageName} · {f.visual}
                </button>
              ) : (
                <span className="font-medium">
                  {f.pageName} · {f.visual}
                </span>
              )}
              <ul className="list-disc pl-4 text-muted-foreground">
                {f.reasons.map((reason) => (
                  <li key={reason}>{reason}</li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
