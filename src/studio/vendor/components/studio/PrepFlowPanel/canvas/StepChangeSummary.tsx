"use client";
import { useMemo } from "react";
import type { DataFrame } from "../../../../lib/ml/preprocessing/types";
import {
  nothingChanged,
  stepChanges,
} from "../../../../lib/ml/preprocessing/stepChanges";
import { formatStat } from "../../../../lib/ml/preprocessing/columnStats";
import { typeLabel } from "../../../../lib/ml/preprocessing/castAnalysis";

const MAX_COLUMNS = 8;

/** The whole table before and after the step being configured: rows, columns, and for each column that changed what changed in it. The grid below shows only a few rows, so a step that
 *  fills 11 cells out of 7,043 rows would otherwise show nothing at all. */
export function StepChangeSummary({
  before,
  after,
  prepared,
}: {
  before: DataFrame | undefined;
  after: DataFrame | null;
  prepared?: ReturnType<typeof stepChanges>;
}) {
  const changes = useMemo(
    () => prepared ?? (before && after ? stepChanges(before, after) : null),
    [before, after, prepared],
  );
  if (!changes) return null;
  const rowsLine =
    changes.rowsBefore === changes.rowsAfter
      ? `Same ${changes.rowsAfter.toLocaleString()} rows`
      : `${changes.rowsBefore.toLocaleString()} rows → ${changes.rowsAfter.toLocaleString()} rows (${Math.abs(changes.rowsAfter - changes.rowsBefore).toLocaleString()} ${changes.rowsAfter < changes.rowsBefore ? "removed" : "added"})`;
  const shown = changes.changed.slice(0, MAX_COLUMNS);
  return (
    <div
      className="rounded-md border px-2.5 py-2 text-xs"
      data-testid="step-change-summary"
    >
      <p className="mb-1 font-medium text-muted-foreground">
        What this step changes
      </p>
      <p>{rowsLine}</p>
      {changes.added.length > 0 && (
        <p>
          <span className="text-muted-foreground">Adds </span>
          {changes.added.slice(0, 6).join(", ")}
          {changes.added.length > 6
            ? `, and ${changes.added.length - 6} more`
            : ""}
        </p>
      )}
      {changes.removed.length > 0 && (
        <p>
          <span className="text-muted-foreground">Drops </span>
          {changes.removed.slice(0, 6).join(", ")}
          {changes.removed.length > 6
            ? `, and ${changes.removed.length - 6} more`
            : ""}
        </p>
      )}
      {shown.map((c) => {
        const parts: string[] = [];
        if (c.typeBefore !== c.typeAfter)
          parts.push(`${typeLabel(c.typeBefore)} → ${typeLabel(c.typeAfter)}`);
        else if (c.cellsChanged)
          parts.push(
            `${c.cellsChanged.toLocaleString()} cell${c.cellsChanged === 1 ? "" : "s"} changed`,
          );
        if (c.emptyBefore !== c.emptyAfter)
          parts.push(
            `empty ${c.emptyBefore.toLocaleString()} → ${c.emptyAfter.toLocaleString()}`,
          );
        if (
          c.meanBefore !== undefined &&
          c.meanAfter !== undefined &&
          c.meanBefore !== c.meanAfter
        )
          parts.push(
            `mean ${formatStat(c.meanBefore)} → ${formatStat(c.meanAfter)}`,
          );
        return (
          <p key={c.name} className="mt-0.5 flex flex-wrap gap-x-1.5">
            <span className="font-medium">{c.name}</span>
            <span className="text-muted-foreground">
              {parts.length > 0 ? parts.join(" · ") : "changed"}
            </span>
          </p>
        );
      })}
      {changes.changed.length > MAX_COLUMNS && (
        <p className="mt-0.5 text-muted-foreground">
          and {changes.changed.length - MAX_COLUMNS} more columns
        </p>
      )}
      {nothingChanged(changes) && (
        <p className="text-muted-foreground">
          Nothing in the table is different, so this step has no effect yet.
        </p>
      )}
    </div>
  );
}
