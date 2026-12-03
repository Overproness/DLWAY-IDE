"use client";

// The integrity scan of the table the Builder would train on (lib/dataHub/integrity), run when the table, the target or the seed changes, a moment after, so typing in a field is not
// held up by it. Nothing is scanned that is too large to hold in the page, and the reason is said.

import { useEffect, useMemo, useState } from "react";
import { DEEP_ROW_LIMIT, IN_PAGE_ROW_LIMIT, integrityInputForBuilder } from "@/lib/dataHub/integrity/builder";
import { scanIntegrity } from "@/lib/dataHub/integrity/scan";
import type { IntegrityReport } from "@/lib/dataHub/integrity/types";
import type { BuilderNodeData, SharedDataset } from "./types";

export interface IntegrityState {
  report: IntegrityReport | null;
  /** True from a change until the scan of it is done. */
  scanning: boolean;
  /** Why there is no report, when there is none: no target, or too large. */
  reason: string | null;
}

export function useIntegrity(dataset: SharedDataset | null, nodes: BuilderNodeData[], seed: number | undefined): IntegrityState {
  const input = useMemo(
    () => (dataset ? integrityInputForBuilder({ headers: dataset.headers, records: dataset.records as Record<string, unknown>[], mlSchema: dataset.mlSchema, nodes, seed }) : null),
    [dataset, nodes, seed],
  );
  const tooLarge = !!dataset && dataset.records.length > IN_PAGE_ROW_LIMIT;
  const [done, setDone] = useState<{ input: unknown; report: IntegrityReport } | null>(null);

  useEffect(() => {
    if (!input || tooLarge) return;
    const handle = setTimeout(() => {
      try {
        setDone({ input, report: scanIntegrity(input, { deep: input.records.length <= DEEP_ROW_LIMIT }) });
      } catch {
        setDone(null);
      }
    }, 250);
    return () => clearTimeout(handle);
  }, [input, tooLarge]);

  if (!dataset) return { report: null, scanning: false, reason: null };
  if (tooLarge) return { report: null, scanning: false, reason: `This table has ${dataset.records.length.toLocaleString("en-US")} rows, more than the ${IN_PAGE_ROW_LIMIT.toLocaleString("en-US")} the page checks for itself.` };
  if (!input) return { report: null, scanning: false, reason: "The data cannot be checked until the Output layer names the column to predict." };
  const current = done && done.input === input ? done.report : null;
  return { report: current, scanning: !current, reason: null };
}
