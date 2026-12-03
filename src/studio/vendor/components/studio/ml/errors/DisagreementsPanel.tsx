"use client";
// Two models on the same rows: where both are right, where only one is, and where both are wrong, with McNemar's test on the rows where exactly one was right. Each cell opens its rows,
// with the other model's answer beside the first's.

import { useState } from "react";
import type { Disagreements } from "@/lib/ml/errors/disagreements";
import type { EvaluationErrors } from "@/lib/ml/errors/job";
import type { ErrorsDataset } from "@/lib/ml/errors/sources";
import type { RowPredictions } from "@/lib/ml/errors/types";
import { RowsTable, type OpenedRows } from "./RowsTable";

export const pText = (p: number): string => (p < 0.001 ? "p < 0.001" : `p = ${p.toFixed(p < 0.01 ? 3 : 2)}`);

/** What McNemar's test says, in words. */
export function mcnemarReading(result: Disagreements, a: string = "this model", b: string = "the other model"): string {
  const changed = result.aOnly.length + result.bOnly.length;
  if (changed === 0) return "The two models are right and wrong on exactly the same rows.";
  const better = result.aOnly.length >= result.bOnly.length ? a : b;
  return result.mcnemar.p < 0.05
    ? `The difference is more than chance would usually give (McNemar ${pText(result.mcnemar.p)}): on the ${changed.toLocaleString()} rows where only one is right, ${better} is the one more often.`
    : `The difference could easily be chance (McNemar ${pText(result.mcnemar.p)}) on the ${changed.toLocaleString()} rows where only one is right.`;
}

export function DisagreementsPanel({ result, other, comparison, dataset }: { result: EvaluationErrors; other: RowPredictions; comparison: Disagreements; dataset: ErrorsDataset | null }) {
  const [opened, setOpened] = useState<OpenedRows | null>(null);
  const answerOfOther = (at: number): string => {
    const j = comparison.bIndexOfA.get(at);
    return j === undefined ? "–" : (other.classes[other.predicted[j]] ?? String(other.predicted[j]));
  };
  const cells: { title: string; at: number[] }[] = [
    { title: "Both right", at: comparison.bothRight },
    // "This model" is the evaluation chosen above; "the other" the one picked to compare with (two runs of one design share a name).
    { title: "Only this model right", at: comparison.aOnly },
    { title: "Only the other right", at: comparison.bOnly },
    { title: "Both wrong", at: comparison.bothWrong },
  ];
  return (
    <div className="space-y-3">
      <p className="text-sm">{mcnemarReading(comparison)}</p>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {cells.map((cell) => (
          <button
            key={cell.title}
            type="button"
            disabled={cell.at.length === 0}
            onClick={() => setOpened({ title: cell.title, at: cell.at })}
            className="rounded-md border border-border px-3 py-2 text-left hover:bg-foreground/[0.04] disabled:opacity-60 disabled:hover:bg-transparent"
          >
            <span className="block truncate text-[11px] text-muted-foreground" title={cell.title}>
              {cell.title}
            </span>
            <span className="block text-lg font-semibold tabular-nums">{cell.at.length.toLocaleString()}</span>
            <span className="block text-[11px] text-muted-foreground">{((cell.at.length / comparison.rows) * 100).toFixed(1)}% of rows</span>
          </button>
        ))}
      </div>
      <p className="text-[11px] text-muted-foreground">
        {comparison.rows.toLocaleString()} rows scored by both{comparison.unmatched > 0 ? `; ${comparison.unmatched.toLocaleString()} scored by only one are left out` : ""}.
      </p>
      {opened && <RowsTable opened={opened} result={result} dataset={dataset} onClose={() => setOpened(null)} other={{ label: "The other", answer: answerOfOther }} />}
    </div>
  );
}
