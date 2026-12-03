"use client";
import { Label } from "@/components/ui/label";
import { hubSelectClass } from "@/components/studio/datahub/ui/hub";
import { usePipelineSettings } from "@/lib/pipelines/useSettings";
import { MAX_ATTEMPTS_LIMIT } from "@/lib/pipelines/graph/validateNodes";
import type { RetryPolicy } from "@/lib/pipelines/types";

/** How many times a step is tried when it fails in a way that can pass by itself — a TF.js worker that
 *  couldn't start (it loads from the internet). Failures with a real cause are never retried. */
export function Retries({ retryPolicy, onChange }: { retryPolicy: RetryPolicy | undefined; onChange: (retryPolicy: RetryPolicy | undefined) => void }) {
  const defaults = usePipelineSettings();
  return (
    <div className="space-y-1 border-t border-border pt-3">
      <Label htmlFor="pipeline-step-retries" className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
        If it fails to start
      </Label>
      <select
        id="pipeline-step-retries"
        className={`${hubSelectClass} w-full`}
        value={retryPolicy ? String(retryPolicy.maxAttempts) : ""}
        onChange={(e) => {
          const value = e.target.value;
          // The wait between attempts a step was given is kept when only the count changes.
          onChange(value === "" ? undefined : { ...retryPolicy, maxAttempts: Number(value) });
        }}
      >
        <option value="">Try up to {defaults.retryAttempts} times (default)</option>
        <option value="1">Don&rsquo;t try again</option>
        {Array.from({ length: MAX_ATTEMPTS_LIMIT - 1 }, (_, i) => i + 2).map((n) => (
          <option key={n} value={n}>
            Try up to {n} times
          </option>
        ))}
      </select>
      <p className="text-[10px] text-muted-foreground">
        Only when the step couldn&rsquo;t even start (for example, TensorFlow.js failed to load because the connection dropped). Each try waits longer than the last, and every attempt is shown in the run.
        Failures with a real cause, bad data, a wrong setting, are never retried.
      </p>
    </div>
  );
}
