// The integrity of the data a full Research run was bound to (M8, §4.5): copies of training rows in the test rows, a column that gives the answer away, and the rest, found by the same
// scan the Data Hub runs. Recorded on the run beside its checks, which keep meaning "the code and its numbers are sound": a problem in the data does not make a run fail.

import { runScan } from "@/lib/dataHub/integrity/versionScan";
import type { IntegrityInput } from "@/lib/dataHub/integrity/types";
import type { ResearchRun } from "../types";

export type RunIntegrity = NonNullable<ResearchRun["integrity"]>;

export function researchIntegrityInput(rows: Record<string, unknown>[], config: Record<string, unknown>): IntegrityInput | null {
  const label = typeof config.label === "string" ? config.label : "";
  if (!rows.length || !label || typeof rows[0]?.__pixels === "string") return null;
  const headers = [...new Set(rows.slice(0, 1000).flatMap((row) => Object.keys(row)))];
  if (!headers.includes(label)) return null;
  const split = typeof config.splitColumn === "string" && headers.includes(config.splitColumn) ? config.splitColumn : null;
  const features = Array.isArray(config.features) ? (config.features as unknown[]).filter((f): f is string => typeof f === "string" && headers.includes(f)) : undefined;
  return { headers, records: rows, target: label, splitColumn: split, ...(features?.length ? { features } : {}) };
}

/** Null when there is nothing to check (no label set, pictures, or the scan failed: a run is not stopped for it). */
export async function researchIntegrity(rows: Record<string, unknown>[], config: Record<string, unknown>): Promise<RunIntegrity | null> {
  const input = researchIntegrityInput(rows, config);
  if (!input) return null;
  try {
    const report = await runScan(input, false);
    const titles = (severity: "blocking" | "warning") => report.findings.filter((f) => f.severity === severity).map((f) => f.title.slice(0, 400)).slice(0, 20);
    return { score: report.score, blocking: titles("blocking"), warnings: titles("warning"), rows: report.context.rows, split: input.splitColumn ? "column" : "none" };
  } catch {
    return null;
  }
}

/** The lines REPRODUCTION.md gets about the data of the runs that were checked. */
export function integrityMarkdown(runs: readonly ResearchRun[]): string {
  const checked = runs.filter((run) => run.integrity);
  if (checked.length === 0) return "";
  return [
    "## Data integrity of the runs",
    "",
    ...checked.map((run) => {
      const i = run.integrity!;
      const problems = [...i.blocking.map((t) => `blocking: ${t}`), ...i.warnings.map((t) => `warning: ${t}`)];
      const split = i.split === "none" ? " The data had no split column, so the checks between training and test did not run." : "";
      return `- ${run.id}: score ${i.score} of 100 on ${i.rows.toLocaleString("en-US")} rows.${split}${problems.length ? ` ${problems.join("; ")}.` : " Nothing found."}`;
    }),
    "",
  ].join("\n");
}
