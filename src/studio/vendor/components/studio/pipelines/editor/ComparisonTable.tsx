"use client";
import { useMemo } from "react";
import { buildComparison, type RunSummary } from "@/lib/pipelines/runs/compare";
import { formatNumber, formatPercent } from "./runOutputs";

const STATUS_LABEL: Record<string, string> = {
  succeeded: "Succeeded",
  succeeded_with_warnings: "With warnings",
  gated: "Gated",
  failed: "Failed",
  cancelled: "Cancelled",
  interrupted: "Interrupted",
  blocked: "Blocked",
};

/** Accuracy and F1 read best as percentages; everything else (losses, errors) as plain numbers. */
function formatMetric(name: string, value: number): string {
  return /(accuracy|f1)$/i.test(name) ? formatPercent(value) : formatNumber(value);
}

/** Runs lined up: what each was given, what it produced, and the best value of every metric marked. */
export function ComparisonTable({ summaries }: { summaries: RunSummary[] }) {
  const table = useMemo(() => buildComparison(summaries), [summaries]);
  if (summaries.length === 0) return <p className="text-xs text-muted-foreground">No runs to compare yet.</p>;
  const hasColumns = table.parameterNames.length + table.metricNames.length + table.gateNames.length > 0;

  return (
    <div className="max-h-[50vh] overflow-auto rounded-md border border-border">
      <table className="w-full border-collapse text-[11px]" aria-label="Runs compared">
        <thead className="sticky top-0 bg-card text-left text-[10px] uppercase tracking-wide text-muted-foreground">
          <tr>
            <th className="px-2 py-1.5 font-medium">Run</th>
            <th className="px-2 py-1.5 font-medium">Result</th>
            {table.parameterNames.map((name) => (
              <th key={`p-${name}`} className="px-2 py-1.5 font-medium normal-case text-primary" title="Parameter">
                {name}
              </th>
            ))}
            {table.metricNames.map((name) => (
              <th key={`m-${name}`} className="px-2 py-1.5 font-medium normal-case">
                {name}
              </th>
            ))}
            {table.gateNames.map((name) => (
              <th key={`g-${name}`} className="px-2 py-1.5 font-medium normal-case">
                {name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.map((row) => (
            <tr key={row.runId} className="border-t border-border/60">
              <td className="whitespace-nowrap px-2 py-1.5 text-muted-foreground">{new Date(row.at).toLocaleString()}</td>
              <td className="whitespace-nowrap px-2 py-1.5">{STATUS_LABEL[row.status] ?? row.status}</td>
              {table.parameterNames.map((name) => (
                <td key={`p-${name}`} className="px-2 py-1.5 font-mono">
                  {name in row.parameters ? String(row.parameters[name]) : "-"}
                </td>
              ))}
              {table.metricNames.map((name) => {
                const value = row.metrics[name];
                const isBest = table.best[name]?.has(row.runId);
                return (
                  <td key={`m-${name}`} className={`px-2 py-1.5 font-mono ${isBest ? "bg-hub-success/10 font-semibold text-foreground" : ""}`} title={isBest ? "Best of these runs" : undefined}>
                    {value === undefined ? "-" : formatMetric(name, value)}
                  </td>
                );
              })}
              {table.gateNames.map((name) => (
                <td key={`g-${name}`} className={`px-2 py-1.5 ${row.gates[name] === "rejected" ? "text-hub-warn" : ""}`}>
                  {row.gates[name] ?? "-"}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {!hasColumns && <p className="px-2 py-2 text-[11px] text-muted-foreground">These runs produced no metrics or parameters to compare.</p>}
    </div>
  );
}
