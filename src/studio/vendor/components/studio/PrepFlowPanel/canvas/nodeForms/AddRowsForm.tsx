"use client";
import { X } from "lucide-react";
import { newRowsOf } from "../../../../../lib/ml/preprocessing/transforms/structural/addRows";
import type { NodeFormProps } from "./types";

const show = (v: unknown) => (v === null || v === undefined || v === "" ? "(empty)" : String(v));

/** The "Added rows" step: every row typed or pasted below the table, one line each, with a way to take any of them back. Rows are added in the grid itself
 *  (type in the empty row under the last one); there is nothing to type here. */
export function AddRowsForm({ draftParams, onChange }: NodeFormProps) {
  const rows = newRowsOf(draftParams.rows);
  return (
    <div className="flex flex-col gap-2">
      {rows.length === 0 ? (
        <p className="text-xs text-muted-foreground">No rows added. Type in the empty row under the last row of the table.</p>
      ) : (
        <ul className="divide-y rounded-md border text-xs">
          {rows.map((row, i) => (
            <li key={i} className="flex items-center gap-2 px-2.5 py-1.5">
              <span className="min-w-0 flex-1 truncate">
                {Object.entries(row.values).filter(([, v]) => v !== null && v !== "").map(([k, v]) => `${k} = ${show(v)}`).join(", ") || "(empty row)"}
              </span>
              <button type="button" aria-label={`Take back the added row ${i + 1}`} title="Take this row back" onClick={() => onChange({ ...draftParams, rows: rows.filter((_, j) => j !== i) })}>
                <X className="h-3.5 w-3.5" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <p className="text-[11px] leading-snug text-muted-foreground">The rows are added at the end of the table. A column that was not given a value is left empty.</p>
    </div>
  );
}
