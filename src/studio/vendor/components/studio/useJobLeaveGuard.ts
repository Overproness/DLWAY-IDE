"use client";

// Imports, conversions and exports run inside this tab (lib/jobs/runner.ts); there is no server
// doing them in the background. Closing or reloading the tab stops them, and a job that was
// running comes back as "failed: interrupted" with a Retry button. So while one is running, ask
// the browser to confirm before the tab goes away.

import { useEffect } from "react";
import { useJobStore } from "@/lib/jobs/jobStore";
import type { JobKind } from "@/lib/jobs/types";

/** Work the person asked for and is waiting on. Housekeeping (gc, profile) isn't worth a prompt. */
const GUARDED: ReadonlySet<JobKind> = new Set(["import", "extract", "convert", "transform", "export", "sync", "archive", "ocr", "explain", "tune"]);

export function hasGuardedJobs(jobs: Record<string, { kind: JobKind; state: string; pause?: string }>): boolean {
  // A held job (a download held by a reload) loses nothing when the page goes: it is held again, with its parts.
  return Object.values(jobs).some((job) => GUARDED.has(job.kind) && (job.state === "running" || (job.state === "queued" && job.pause !== "paused")));
}

export function useJobLeaveGuard() {
  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!hasGuardedJobs(useJobStore.getState().jobs)) return;
      // The text is ignored by modern browsers, which show their own; preventDefault is what asks.
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, []);
}
