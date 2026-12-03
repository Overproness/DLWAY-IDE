"use client";

import { useSyncExternalStore } from "react";
import { cn } from "@/lib/utils";
import { DEFAULT_STDEV_BASIS, setStdevBasis, stdevBasis, subscribeStdevBasis, type StdevBasis } from "@/lib/dataHub/profile/stdev";

/** The standard deviation basis chosen in this browser, kept current across every view that shows one. */
export function useStdevBasis(): StdevBasis {
  return useSyncExternalStore(subscribeStdevBasis, stdevBasis, () => DEFAULT_STDEV_BASIS);
}

const OPTIONS: { value: StdevBasis; label: string; hint: string }[] = [
  { value: "population", label: "Population", hint: "Divide by n: the rows are all of the data (the default)" },
  { value: "sample", label: "Sample", hint: "Divide by n - 1: the rows are a sample of something larger (Excel's STDEV.S)" },
];

/** Two small buttons that switch every profile between the population and the sample standard deviation. */
export function StdevBasisToggle({ className }: { className?: string }) {
  const basis = useStdevBasis();
  return (
    <span className={cn("inline-flex items-center gap-1.5 text-[10px] text-muted-foreground", className)} role="group" aria-label="Standard deviation basis">
      <span>Std dev:</span>
      <span className="inline-flex overflow-hidden rounded-md border border-border">
        {OPTIONS.map((o) => (
          <button
            key={o.value}
            type="button"
            title={o.hint}
            aria-pressed={basis === o.value}
            onClick={() => setStdevBasis(o.value)}
            className={cn("px-1.5 py-0.5 transition-colors", basis === o.value ? "bg-primary/15 text-primary" : "hover:bg-muted/60")}
          >
            {o.label}
          </button>
        ))}
      </span>
    </span>
  );
}
