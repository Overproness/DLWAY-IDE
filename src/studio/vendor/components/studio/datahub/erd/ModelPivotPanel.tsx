"use client";

// A pivot table on the model, the way Excel builds one on a data model: pick the columns for the rows, optionally one for the columns, and the measures for the values; the model works each
// cell out in its own context (components/studio/dashboard/modelPivot.ts). The panel only asks and shows: `run` is what answers (the data engine where the question lowers to SQL, the
// evaluator for the rest, and which one it was is said under the table).

import { useMemo, useState } from "react";
import { Loader2, Play } from "lucide-react";
import type { ModelPivotResult, ModelPivotSpec } from "@/components/studio/dashboard/modelPivot";
import { HubButton, Hint, Pill, SectionLabel } from "../ui/hub";

export type PivotAnswer = ModelPivotResult & { via: "sql" | "interpreter"; refused?: string; /** The model's tables were cut to their first rows to make the answer. */ truncated?: boolean };

export interface ModelPivotPanelProps {
  /** Every column of the model as `Table[Column]`. */
  columns: string[];
  /** The model's measures by name. */
  measures: string[];
  run: (spec: ModelPivotSpec) => Promise<PivotAnswer>;
}

const number = (value: unknown, format?: string): string => {
  if (typeof value !== "number") return value === null || value === undefined ? "" : String(value);
  if (!Number.isFinite(value)) return "";
  const percent = !!format && /%/.test(format);
  return percent ? `${(value * 100).toLocaleString(undefined, { maximumFractionDigits: 2 })}%` : value.toLocaleString(undefined, { maximumFractionDigits: 4 });
};

const toggle = (list: string[], item: string) => (list.includes(item) ? list.filter((x) => x !== item) : [...list, item]);

export function ModelPivotPanel({ columns, measures, run }: ModelPivotPanelProps) {
  const [rows, setRows] = useState<string[]>([]);
  const [across, setAcross] = useState<string>("");
  const [values, setValues] = useState<string[]>([]);
  const [state, setState] = useState<{ status: "idle" } | { status: "running" } | { status: "error"; message: string } | { status: "done"; answer: PivotAnswer }>({ status: "idle" });

  // A column across the top turns its values into the series: one measure, as the Matrix's own rule.
  const problem = useMemo(() => {
    if (values.length === 0) return "Pick at least one measure for the values.";
    if (rows.length === 0 && !across) return "Pick a column for the rows or for the columns.";
    if (across && values.length !== 1) return "A column across the top needs exactly one measure.";
    return null;
  }, [rows, across, values]);

  const go = async () => {
    if (problem) return;
    setState({ status: "running" });
    try {
      const spec: ModelPivotSpec = { measures: values, ...(rows.length > 0 ? { rows } : {}), ...(across ? { columns: across } : {}) };
      setState({ status: "done", answer: await run(spec) });
    } catch (error) {
      setState({ status: "error", message: error instanceof Error ? error.message : String(error) });
    }
  };

  const pills = (items: string[], chosen: (item: string) => boolean, pick: (item: string) => void, label: string) => (
    <div className="flex flex-wrap gap-1.5" role="group" aria-label={label}>
      {items.length === 0 && <span className="text-xs text-muted-foreground">None in the model yet.</span>}
      {items.map((item) => (
        <Pill key={item} size="sm" active={chosen(item)} onClick={() => pick(item)}>
          {item}
        </Pill>
      ))}
    </div>
  );

  return (
    <div className="flex min-h-0 flex-col gap-2.5 text-[12px]">
      <SectionLabel>Rows</SectionLabel>
      {pills(columns, (c) => rows.includes(c), (c) => setRows((prev) => toggle(prev, c)), "Columns down the side")}
      <SectionLabel>Columns (optional, one)</SectionLabel>
      {pills(columns, (c) => across === c, (c) => setAcross((prev) => (prev === c ? "" : c)), "Column across the top")}
      <SectionLabel>Values</SectionLabel>
      {pills(measures, (m) => values.includes(m), (m) => setValues((prev) => toggle(prev, m)), "Measures")}
      <div className="flex items-center gap-2">
        <HubButton variant="gradient" size="sm" disabled={!!problem || state.status === "running"} onClick={() => void go()} title={problem ?? "Work the pivot out"}>
          {state.status === "running" ? <Loader2 className="h-3 w-3 animate-spin" /> : <Play className="h-3 w-3" />}
          Run pivot
        </HubButton>
        {problem && <span className="text-[11px] text-muted-foreground">{problem}</span>}
      </div>
      {state.status === "error" && <span role="alert" className="text-[11.5px] text-hub-danger">{state.message}</span>}
      {state.status === "done" && (
        <>
          {state.answer.chartData.length === 0 ? (
            <span className="text-xs text-muted-foreground">The pivot has no rows: every cell was empty.</span>
          ) : (
            <div className="min-h-0 overflow-auto rounded-lg border border-border">
              <table className="w-full border-collapse font-mono text-[11.5px]" aria-label="Pivot result">
                <thead>
                  <tr className="bg-card/70 text-left">
                    <th className="px-2.5 py-1.5 font-semibold">{rows.length > 0 ? rows.join(" · ") : across}</th>
                    {state.answer.measureKeys.map((key) => (
                      <th key={key} className="px-2.5 py-1.5 text-right font-semibold">{key}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {state.answer.chartData.map((row, i) => (
                    <tr key={`${row.name}-${i}`} className="border-t border-border/60">
                      <td className="px-2.5 py-1">{String(row.name)}</td>
                      {state.answer.measureKeys.map((key) => (
                        <td key={key} className="px-2.5 py-1 text-right">{number(row[key], state.answer.formats[key])}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <Hint>
            {state.answer.via === "sql" ? "Worked out in the data engine." : "Worked out by the model's own evaluator"}
            {state.answer.via === "interpreter" && state.answer.refused ? ` (the engine could not take it: ${state.answer.refused})` : state.answer.via === "interpreter" ? "." : ""}
            {state.answer.truncated ? " Over the first rows of each table." : ""}
          </Hint>
          <details className="rounded-lg border border-border/70 px-3 py-2">
            <summary className="cursor-pointer text-muted-foreground">The DAX behind it</summary>
            <pre className="mt-2 overflow-auto font-mono text-[11px]">{state.answer.dax.join("\n\n")}</pre>
          </details>
        </>
      )}
    </div>
  );
}
