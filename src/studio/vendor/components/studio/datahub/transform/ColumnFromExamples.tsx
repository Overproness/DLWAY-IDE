"use client";

// Column from examples (Excel's Flash Fill): type the result you want for two or three rows and the tool works out the rule. The rule is an ordinary formula, so what it adds is a
// Custom column step: the formula is shown, can be edited later in the step, and gives the same cells in memory, in DuckDB and in the pandas code.

import { useMemo, useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { synthesizeFromExamples, type Row } from "@/lib/dataHub/transform/fromExamples";
import { HubButton, Callout } from "../ui/hub";

/** How many rows of the table are shown to type examples against (and used to check the rule). */
export const EXAMPLE_ROWS = 10;

const show = (value: unknown): string => (value === null || value === undefined ? "" : typeof value === "string" ? value : String(value));

export function ColumnFromExamples({
  open,
  onOpenChange,
  columns,
  rows,
  initialColumns,
  taken,
  onAdd,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The table's columns, in order. */
  columns: string[];
  /** A sample of the table's rows (the first ones). */
  rows: Row[];
  /** The columns the person had selected, which the rule starts out reading. */
  initialColumns: string[];
  /** The names the table already uses. */
  taken: ReadonlySet<string>;
  onAdd: (params: { outputName: string; formulaExpression: string }) => void;
}) {
  const sample = useMemo(() => rows.slice(0, EXAMPLE_ROWS), [rows]);
  const [name, setName] = useState("From examples");
  const [chosen, setChosen] = useState<string[]>(() => (initialColumns.length > 0 ? initialColumns : columns.slice(0, 3)));
  const [typed, setTyped] = useState<Record<number, string>>({});

  const examples = useMemo(() => Object.entries(typed).filter(([, text]) => text !== "").map(([row, output]) => ({ row: Number(row), output })), [typed]);
  const result = useMemo(() => (examples.length === 0 ? null : synthesizeFromExamples({ columns: chosen, rows: sample, examples })), [chosen, examples, sample]);

  const nameProblem = name.trim() === "" ? "Name the new column." : taken.has(name.trim()) ? `There is already a column called ${name.trim()}.` : null;
  const toggle = (column: string) => setChosen((current) => (current.includes(column) ? current.filter((c) => c !== column) : [...current, column]));
  const close = (next: boolean) => {
    onOpenChange(next);
    if (!next) setTyped({});
  };

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="max-w-3xl" aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>Column from examples</DialogTitle>
        </DialogHeader>
        <div className="flex flex-col gap-3 text-sm">
          <p className="text-muted-foreground">Type what the new column should hold for two or three rows. The tool works out the rule from them and fills in the rest.</p>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <label className="flex items-center gap-2 text-xs font-medium">
              New column
              <Input value={name} onChange={(e) => setName(e.target.value)} className="h-8 w-48 text-xs" aria-label="New column name" />
            </label>
            <fieldset className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs" aria-label="Columns the rule may read">
              <legend className="sr-only">Columns the rule may read</legend>
              <span className="font-medium">Made from</span>
              {columns.map((column) => (
                <label key={column} className="flex items-center gap-1">
                  <input type="checkbox" checked={chosen.includes(column)} onChange={() => toggle(column)} aria-label={`Read ${column}`} />
                  {column}
                </label>
              ))}
            </fieldset>
          </div>
          <div className="max-h-72 overflow-auto rounded-md border">
            <table className="w-full text-xs" aria-label="Rows to type examples against">
              <thead className="sticky top-0 bg-muted text-left">
                <tr>
                  {chosen.map((column) => (
                    <th key={column} className="px-2 py-1.5 font-medium">
                      {column}
                    </th>
                  ))}
                  <th className="px-2 py-1.5 font-medium">Your example</th>
                  <th className="px-2 py-1.5 font-medium">The rule gives</th>
                </tr>
              </thead>
              <tbody>
                {sample.map((row, i) => {
                  const given = typed[i] !== undefined && typed[i] !== "";
                  const asked = result?.ok && result.disagreements.includes(i);
                  const got = result?.ok ? result.outputs[i] : null;
                  return (
                    <tr key={i} className={cn("border-t", asked && "bg-amber-500/10")}>
                      {chosen.map((column) => (
                        <td key={column} className="max-w-[12rem] truncate px-2 py-1 font-mono" title={show(row[column])}>
                          {show(row[column])}
                        </td>
                      ))}
                      <td className="px-2 py-1">
                        <input
                          value={typed[i] ?? ""}
                          onChange={(e) => setTyped((current) => ({ ...current, [i]: e.target.value }))}
                          className="h-7 w-44 rounded-md border border-input bg-background px-2 text-xs"
                          placeholder={asked ? "type it here" : ""}
                          aria-label={`Example for row ${i + 1}`}
                        />
                      </td>
                      <td className={cn("max-w-[14rem] truncate px-2 py-1 font-mono", given ? "text-foreground" : "text-muted-foreground")} title={got ?? ""}>
                        {got === null || got === undefined ? "" : got}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {result?.ok === false && <Callout tone="warn">{result.reason}</Callout>}
          {result?.ok && (
            <div className="flex flex-col gap-1.5" data-testid="examples-rule">
              <p className="text-xs">
                <span className="font-medium">The rule:</span> {result.description}
              </p>
              <code className="block overflow-x-auto rounded-md bg-muted px-2 py-1.5 font-mono text-xs">{result.formula}</code>
              {result.disagreements.length > 0 && (
                <p className="text-xs text-amber-600 dark:text-amber-400">
                  More than one rule fits what you typed, and they part ways on row {result.disagreements.map((i) => i + 1).join(", ")} (shaded). Type the result you want there, and the tool will know which you mean.
                </p>
              )}
            </div>
          )}
          {nameProblem && examples.length > 0 && <p className="text-xs text-hub-danger">{nameProblem}</p>}
          <div className="flex justify-end gap-2">
            <HubButton variant="ghost" size="sm" onClick={() => close(false)}>
              Cancel
            </HubButton>
            <HubButton
              variant="solid"
              size="sm"
              disabled={!result?.ok || !!nameProblem}
              onClick={() => {
                if (!result?.ok) return;
                onAdd({ outputName: name.trim(), formulaExpression: result.formula });
                close(false);
              }}
            >
              Add column
            </HubButton>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
