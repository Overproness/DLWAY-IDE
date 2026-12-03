// lib/dataHub/transform/changeLog.ts
// "Show changes": what has been done to a table, cell by cell for the cells edited by hand and step by step for everything else, in the order it was done, with when. The edits are steps of the
// recipe, so nothing is recorded twice: this reads the steps.
import type { CellValue, PipelineStep } from "../../ml/preprocessing/types";
import { editsOf } from "../../ml/preprocessing/transforms/structural/editCells";
import { newRowsOf } from "../../ml/preprocessing/transforms/structural/addRows";
import { describeStep } from "./stepNames";

export interface ChangeEntry {
  stepId: string;
  /** When the step was added or last changed; null for a step saved before steps were dated. */
  at: number | null;
  kind: "cell" | "row" | "step";
  /** The change in words. */
  text: string;
  column?: string;
  /** For a cell: the row (from 1) it was in, and the key that finds it again. */
  row?: number;
  key?: { column: string; value: CellValue };
  from?: CellValue;
  to?: CellValue;
  disabled: boolean;
}

const show = (v: CellValue | undefined): string => (v === null || v === undefined || v === "" ? "(empty)" : String(v));

/** Every change the steps make, in order. A step turned off is listed as off. */
export function changeLog(steps: readonly PipelineStep[], names: (step: PipelineStep) => string = (s) => describeStep(s) ?? s.transformId): ChangeEntry[] {
  const out: ChangeEntry[] = [];
  for (const step of steps) {
    const at = step.changedAt ?? null;
    const disabled = !step.enabled;
    if (step.transformId === "edit-cells") {
      for (const e of editsOf(step.params.edits)) {
        const where = e.key ? `${e.key.column} ${show(e.key.value)}` : `row ${e.row + 1}`;
        out.push({ stepId: step.id, at, kind: "cell", text: `${e.column} of ${where}: ${show(e.from)} → ${show(e.to)}`, column: e.column, row: e.row + 1, ...(e.key ? { key: e.key } : {}), from: e.from, to: e.to, disabled });
      }
    } else if (step.transformId === "add-rows") {
      newRowsOf(step.params.rows).forEach((r, i) => out.push({ stepId: step.id, at, kind: "row", text: `Row added: ${Object.entries(r.values).filter(([, v]) => v !== null && v !== "").map(([k, v]) => `${k} = ${show(v)}`).join(", ") || "(empty)"}`, row: i + 1, disabled }));
    } else {
      out.push({ stepId: step.id, at, kind: "step", text: step.label?.trim() || names(step), disabled });
    }
  }
  return out;
}

const cell = (v: string): string => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

/** The changes as a CSV file: when, what kind, column, row, before, after, the words. */
export function changeLogCsv(entries: readonly ChangeEntry[]): string {
  const rows = entries.map((e) => [e.at ? new Date(e.at).toISOString() : "", e.kind, e.column ?? "", e.row ?? "", e.kind === "cell" ? show(e.from) : "", e.kind === "cell" ? show(e.to) : "", e.disabled ? `${e.text} (off)` : e.text].map((v) => cell(String(v))).join(","));
  return ["when,kind,column,row,before,after,change", ...rows].join("\n");
}
