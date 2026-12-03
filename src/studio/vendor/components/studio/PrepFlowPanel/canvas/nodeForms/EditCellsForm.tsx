"use client";
import { X } from "lucide-react";
import { editsOf } from "../../../../../lib/ml/preprocessing/transforms/structural/editCells";
import type { NodeFormProps } from "./types";

const show = (v: unknown) => (v === null || v === undefined || v === "" ? "(empty)" : String(v));

/** The "Edited cells" step: every cell changed by hand, one line each, with a way to take any of them back. Cells are edited in the grid itself
 *  (double-click one); there is nothing to type here. */
export function EditCellsForm({ draftParams, onChange }: NodeFormProps) {
  const edits = editsOf(draftParams.edits);
  return (
    <div className="flex flex-col gap-2">
      {edits.length === 0 ? (
        <p className="text-xs text-muted-foreground">No cells edited. Double-click a cell in the table to change it.</p>
      ) : (
        <ul className="divide-y rounded-md border text-xs">
          {edits.map((edit, i) => (
            <li key={`${edit.column}:${edit.row}:${i}`} className="flex items-center gap-2 px-2.5 py-1.5">
              <span className="min-w-0 flex-1 truncate">
                <span className="font-medium">{edit.column}</span>
                <span className="text-muted-foreground"> · {edit.key ? `${edit.key.column} ${show(edit.key.value)}` : `row ${edit.row + 1}`} · </span>
                <span className="text-muted-foreground line-through">{show(edit.from)}</span>
                <span className="text-muted-foreground"> → </span>
                <span>{show(edit.to)}</span>
              </span>
              <button type="button" aria-label={`Undo the ${edit.column} edit`} title="Put the original value back" onClick={() => onChange({ ...draftParams, edits: edits.filter((_, j) => j !== i) })} className="shrink-0 rounded p-0.5 text-muted-foreground hover:bg-foreground/10 hover:text-foreground">
                <X className="h-3.5 w-3.5" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <p className="text-[11px] leading-snug text-muted-foreground">
        Each edit changes that one cell. {edits.some((e) => e.key) ? "A row is found by its id, so an edit follows it if earlier steps move it. " : "A row is found by its position, so keep this step before anything that reorders or removes rows. "}
        An edit is skipped, not misapplied, when its row or value is no longer there.
      </p>
    </div>
  );
}
