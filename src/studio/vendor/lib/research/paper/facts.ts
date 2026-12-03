// The numbers a paper reports, from the extraction records and the person (M9, §4.2). A number read from the paper waits for a person to confirm it before anything is compared with it;
// reading the paper again never undoes what a person confirmed, rejected or typed.

import { newId } from "../hash";
import { canonicalName } from "../compare/metrics";
import type { ReportedResult } from "../compare/compare";
import type { ExtractionRecord, PaperFacts, ReportedEntry, ReportedExtraction, ResearchSession, ResearchSpec } from "../types";

type Extracted = ReportedExtraction["results"][number];

/** What makes two reported numbers the same one: the experiment, the metric by its one name, the split, the averaging, the variant and the number as written. */
export const reportedKey = (entry: Pick<ReportedEntry, "experimentId" | "metric" | "split" | "averaging" | "variant" | "value" | "unit">) =>
  [entry.experimentId, canonicalName(entry.metric), entry.split, entry.averaging, (entry.variant ?? "").trim().toLowerCase(), entry.value, entry.unit].join("|");

export function entryOfExtraction(item: Extracted): ReportedEntry {
  return {
    id: newId("reported"), experimentId: item.experimentId, metric: item.metric || "accuracy", split: item.split, unit: item.unit, averaging: item.averaging,
    value: item.value, aggregate: item.aggregate, runs: item.runs,
    spread: item.spreadKind === "none" ? null : { kind: item.spreadKind, value: Math.abs(item.spreadValue) },
    variant: item.variant.trim() || null, conditions: item.conditions.trim() || null,
    evidence: item.evidence, status: "needs-review", origin: "paper",
  };
}

export function mergeReported(previous: PaperFacts, session: ResearchSession, spec: ResearchSpec, records: ExtractionRecord[]): PaperFacts {
  const included = session.assignments.filter((a) => a.included);
  const primary = included.find((a) => a.role === "primary")?.documentId;
  // A supplement may report the paper's numbers; a reference paper's numbers are its own.
  const eligible = new Set(included.filter((a) => a.role === "primary" || (a.role === "supplement" && a.parentId === primary)).map((a) => a.documentId));
  const experiments = new Set(spec.experiments.map((e) => e.id));
  const found = new Map<string, ReportedEntry>();
  for (const record of records.filter((r) => r.stage === "results" && eligible.has(r.documentId))) {
    for (const item of record.reported ?? []) {
      if (!experiments.has(item.experimentId)) continue;
      const entry = entryOfExtraction(item);
      const key = reportedKey(entry);
      const same = found.get(key);
      if (same) same.evidence = [...same.evidence, ...entry.evidence].slice(0, 20);
      else found.set(key, entry);
    }
  }
  const kept = previous.reported.filter((entry) => experiments.has(entry.experimentId) && (entry.origin === "user" || entry.status !== "needs-review" || found.has(reportedKey(entry))));
  const known = new Set(kept.map(reportedKey));
  return {
    schemaVersion: 1,
    reported: [...kept, ...[...found.values()].filter((entry) => !known.has(reportedKey(entry)))].slice(0, 200),
    protocols: previous.protocols.filter((protocol) => experiments.has(protocol.experimentId)),
    ...(previous.baselines ? { baselines: previous.baselines.filter((baseline) => experiments.has(baseline.experimentId)) } : {}),
  };
}

/** Whether the number is written in one of its quotes. A quote can be real and still not hold the number a model attached to it, so Review says so before a person confirms it. */
export function quoteHoldsValue(entry: Pick<ReportedEntry, "value" | "evidence">): boolean {
  return entry.evidence.some((ref) => (ref.quote.replace(/(\d),(?=\d{3}(?!\d))/g, "$1").match(/\d*\.?\d+/g) ?? []).some((written) => Math.abs(Number(written) - Math.abs(entry.value)) < 1e-9));
}

/** The confirmed numbers of one experiment, which are the only ones compared. */
export const confirmedOf = (facts: PaperFacts, experimentId: string) => facts.reported.filter((entry) => entry.experimentId === experimentId && entry.status === "confirmed");

export const toReportedResult = (entry: ReportedEntry): ReportedResult => ({
  metric: { name: entry.metric, value: entry.value, unit: entry.unit },
  aggregate: entry.aggregate,
  runs: entry.runs,
  spread: entry.spread,
});
