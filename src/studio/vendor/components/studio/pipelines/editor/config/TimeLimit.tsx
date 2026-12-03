"use client";
import { useState } from "react";
import { Label } from "@/components/ui/label";
import { hubInputClass } from "@/components/studio/datahub/ui/hub";

const MAX_MINUTES = 24 * 60;

const toText = (ms: number | undefined) => (ms === undefined ? "" : String(+(ms / 60_000).toFixed(2)));

/** How long a step that can be interrupted (training, evaluation, packaging…) may run before it is stopped
 *  and the run fails. Blank means no limit. The clock starts when the step starts, not while it waits. */
export function TimeLimit({ timeoutMs, onChange }: { timeoutMs: number | undefined; onChange: (timeoutMs: number | undefined) => void }) {
  const [text, setText] = useState(toText(timeoutMs));
  const minutes = text.trim() === "" ? null : Number(text);
  const invalid = minutes !== null && (!Number.isFinite(minutes) || minutes <= 0 || minutes > MAX_MINUTES);

  return (
    <div className="space-y-1 border-t border-border pt-3">
      <Label htmlFor="pipeline-step-time-limit" className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
        Time limit (minutes)
      </Label>
      <input
        id="pipeline-step-time-limit"
        className={hubInputClass}
        inputMode="decimal"
        placeholder="No limit"
        value={text}
        onChange={(e) => {
          const next = e.target.value;
          setText(next);
          if (next.trim() === "") return onChange(undefined);
          const n = Number(next);
          if (Number.isFinite(n) && n > 0 && n <= MAX_MINUTES) onChange(Math.max(1, Math.round(n * 60_000)));
        }}
      />
      {invalid ? (
        <p className="text-[11px] text-destructive">Give a number of minutes between 0 and {MAX_MINUTES} (24 hours), or leave it blank for no limit.</p>
      ) : (
        <p className="text-[10px] text-muted-foreground">If this step is still running after this long it is stopped and the run fails. The clock starts when the step starts running, including any wait for another TensorFlow.js run to finish.</p>
      )}
    </div>
  );
}
