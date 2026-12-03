"use client";

import { useMemo } from "react";
import type { StepNote } from "@/lib/ml/preprocessing/pipeline";
import type { DataFrame } from "@/lib/ml/preprocessing/types";
import { describeStepEffect } from "@/lib/dataHub/transform/stepEffect";
import { cn } from "@/lib/utils";

/** What the selected step did in the preview, in two parts: what it did to the table (worked out from the table before and after, so every tool says it: "Removes 11 rows",
 *  "Changes 120 cells in tenure. For example…") and what the tool said about its own run ("Dropped 2 empty columns: b, c", "There is no row 9"), and, for a check, whether it held.
 *  All of it is about the rows of the preview, which may be a part of the table. A step still being set up says what it WILL do. */
export function StepNotes({ note, failedError, rowsInPreview, before, after, draft }: { note?: StepNote; failedError?: string | null; rowsInPreview?: number; before?: DataFrame | null; after?: DataFrame | null; draft?: boolean }) {
  const effect = useMemo(() => (before && after && !failedError ? describeStepEffect(before, after) : []), [before, after, failedError]);
  if (failedError) {
    return (
      <p role="alert" className="rounded-md border border-hub-danger/50 bg-hub-danger/[0.07] px-2.5 py-1.5 text-[11.5px] leading-snug text-hub-danger">
        This step could not run: {failedError.replace(/^Error:\s*/, "")}
      </p>
    );
  }
  const own = (note?.messages ?? []).filter((m) => m.trim() !== "");
  const messages = [...effect, ...own];
  if (messages.length === 0) return null;
  const failed = note?.assertionPassed === false;
  return (
    <div
      aria-label="What this step did"
      className={cn("rounded-md border px-2.5 py-1.5 text-[11.5px] leading-snug", failed ? "border-hub-warn/50 bg-hub-warn/[0.08]" : "border-border/60 bg-foreground/[0.03]")}
    >
      <p className="mb-0.5 text-[10.5px] font-medium uppercase tracking-wide text-muted-foreground">
        {failed ? "This check did not hold" : draft ? "What it will do" : "What it did"}
        {rowsInPreview !== undefined ? ` · in the ${rowsInPreview.toLocaleString()} rows of the preview` : ""}
      </p>
      <ul className="space-y-0.5">
        {messages.map((message, i) => (
          <li key={i} className={cn(/^FAIL/.test(message) ? "font-medium text-hub-warn" : /^PASS/.test(message) ? "text-foreground/80" : "text-foreground/80")}>
            {message}
          </li>
        ))}
      </ul>
    </div>
  );
}
