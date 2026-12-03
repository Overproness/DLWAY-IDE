// Which of the project's datasets can be fine-tuned on, and — for the ones that cannot — why, so a
// short list is never a mystery. A fine-tune reads a table that is held in memory in full:
//   - a document, an audio or video manifest, a tensor or a geo dataset is not a table;
//   - a dataset read in pages (a database table, a very large file) is not in memory at all;
//   - one whose rows were too many to keep inline holds only a preview of them in the registry, and
//     tuning on a preview would quietly train on a slice.
// The first two kinds are read when they are chosen (lib/fineTune/load.ts), if they are versions of a
// dataset the project keeps; a read that came straight from a database has no version to read again.

import type { DataSource, InlineDataSource } from "@/lib/dataHub/types";

export interface HiddenDataset {
  name: string;
  reason: "not-a-table" | "paged" | "preview-only";
}

/** A table that is not in memory in full but can be read, up to a limit, when it is chosen. */
export interface LargeDataset {
  id: string;
  name: string;
  versionId: string;
  /** How many rows it has, when the registry knows. */
  rows: number | null;
}

export interface FineTuneDatasets {
  /** Tables held in memory in full. */
  usable: InlineDataSource[];
  /** Tables that are read when chosen. */
  large: LargeDataset[];
  hidden: HiddenDataset[];
}

export function splitFineTuneDatasets(sources: readonly DataSource[]): FineTuneDatasets {
  const usable: InlineDataSource[] = [];
  const large: LargeDataset[] = [];
  const hidden: HiddenDataset[] = [];
  for (const source of sources) {
    const kind = source.kind ?? "tabular";
    const notInMemory = source.access !== "inline" ? "paged" : source.inlineSpillKey ? "preview-only" : null;
    if (kind !== "tabular") hidden.push({ name: source.name, reason: "not-a-table" });
    else if (notInMemory === null) usable.push(source as InlineDataSource);
    else if (source.versionId && !source.queryBacked && !source.databaseToken) large.push({ id: source.id, name: source.name, versionId: source.versionId, rows: source.access === "cursor" ? source.totalRows : (source.rowCountEstimate ?? null) });
    else hidden.push({ name: source.name, reason: notInMemory });
  }
  return { usable, large, hidden };
}

const REASON_TEXT: Record<HiddenDataset["reason"], (count: number) => string> = {
  "not-a-table": (count) => `${count} ${count === 1 ? "is a document, media or other non-table dataset" : "are documents, media or other non-table datasets"}`,
  paged: (count) => `${count} ${count === 1 ? "is" : "are"} read in pages (too large to hold in memory)`,
  "preview-only": (count) => `${count} ${count === 1 ? "has" : "have"} only a preview of ${count === 1 ? "its" : "their"} rows in memory`,
};

/** "3 more datasets are not offered: 2 are documents…, 1 is read in pages…"; null when nothing is hidden. */
export function describeHiddenDatasets(hidden: readonly HiddenDataset[]): string | null {
  if (hidden.length === 0) return null;
  const counts = new Map<HiddenDataset["reason"], number>();
  for (const dataset of hidden) counts.set(dataset.reason, (counts.get(dataset.reason) ?? 0) + 1);
  const parts = [...counts.entries()].map(([reason, count]) => REASON_TEXT[reason](count));
  return `${hidden.length} other dataset${hidden.length === 1 ? " is" : "s are"} not offered: ${parts.join("; ")}.`;
}
