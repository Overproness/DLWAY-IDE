"use client";
// AutoML: try several algorithms on the open dataset, tune each a little with the search settings above, and rank them on a leaderboard. The same rows and score are used for every algorithm,
// and each one's best settings are scored once on the test rows no search saw. Nothing is applied to the graph: the leaderboard says which algorithm to add, and with what settings.

import { useRef, useState } from "react";
import { runAutoMl, type AutoMlResult, type AutoMlRow } from "@/lib/ml/tune/automl";
import { metricInfo, type TuneMetric } from "@/lib/ml/tune/metrics";
import type { ValidationPlan } from "@/lib/ml/tune/data";
import type { TuneMethod } from "@/lib/ml/tune/types";
import type { DatasetMLSchema } from "@/lib/dataHub/schema/mlSchema";
import { HubButton } from "../../datahub/ui/hub";

interface Props {
  projectId: string;
  target: string;
  dataset: { name: string; headers: readonly string[]; records: readonly Record<string, unknown>[]; mlSchema?: DatasetMLSchema };
  metric: TuneMetric;
  plan: ValidationPlan;
  method: TuneMethod;
  trialsPerAlgorithm: number;
  seed: number;
  disabled?: boolean;
}

const fmt = (v: number | null): string => (v === null || !Number.isFinite(v) ? "–" : String(Number(v.toPrecision(4))));

export function AutoMlPanel({ projectId, target, dataset, metric, plan, method, trialsPerAlgorithm, seed, disabled }: Props) {
  const [running, setRunning] = useState(false);
  const [rows, setRows] = useState<AutoMlRow[]>([]);
  const [result, setResult] = useState<AutoMlResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  const info = metricInfo(metric);

  const start = async (): Promise<void> => {
    abort.current = new AbortController();
    setRunning(true);
    setError(null);
    setRows([]);
    setResult(null);
    try {
      const out = await runAutoMl({
        projectId,
        target,
        dataset: { name: dataset.name, headers: dataset.headers, records: dataset.records },
        metric,
        plan,
        seed,
        method: method === "optuna" || method === "grid" ? "random" : method,
        trialsPerAlgorithm,
        mlSchema: dataset.mlSchema,
        signal: abort.current.signal,
        onRow: (row) => setRows((r) => [...r, row]),
      });
      setResult(out);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRunning(false);
    }
  };

  const shown = result?.leaderboard ?? rows;
  return (
    <section aria-label="AutoML" className="space-y-2 rounded-md border p-3">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-xs font-semibold">Try several algorithms (AutoML)</h3>
        <HubButton variant="outline" size="sm" busy={running} disabled={disabled || running} onClick={() => void start()}>
          Rank the algorithms
        </HubButton>
        {running && (
          <HubButton variant="outline" size="sm" onClick={() => abort.current?.abort()}>
            Stop
          </HubButton>
        )}
      </div>
      <p className="text-[11px] text-muted-foreground">
        Each algorithm that suits the target is tuned with {trialsPerAlgorithm} trial{trialsPerAlgorithm === 1 ? "" : "s"} of the search above, on the same rows, scored by {info.label} ({info.direction === "maximize" ? "higher" : "lower"} is better).
        Its best settings are then scored once on the test rows.
      </p>
      {error && <p className="text-xs text-destructive">{error}</p>}
      {shown.length > 0 && (
        <table className="w-full text-[11px]">
          <thead>
            <tr className="border-b text-left text-muted-foreground">
              <th className="px-2 py-1 font-medium">#</th>
              <th className="px-2 py-1 font-medium">Algorithm</th>
              <th className="px-2 py-1 text-right font-medium">{info.label}</th>
              <th className="px-2 py-1 text-right font-medium">As it comes</th>
              <th className="px-2 py-1 text-right font-medium">On test rows</th>
              <th className="px-2 py-1 font-medium">Best settings</th>
              <th className="px-2 py-1 text-right font-medium">Trials</th>
              <th className="px-2 py-1 text-right font-medium">Time</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((r, i) => (
              <tr key={r.algorithm} className={`border-b last:border-0 ${result?.best === r ? "bg-primary/10 font-medium" : ""} ${r.status !== "done" ? "text-muted-foreground" : ""}`}>
                <td className="px-2 py-1 tabular-nums">{r.status === "done" ? i + 1 : "–"}</td>
                <td className="px-2 py-1">{r.label}</td>
                <td className="px-2 py-1 text-right font-mono tabular-nums">{fmt(r.score)}</td>
                <td className="px-2 py-1 text-right font-mono tabular-nums">{fmt(r.baseline)}</td>
                <td className="px-2 py-1 text-right font-mono tabular-nums">{fmt(r.testScore)}</td>
                <td className="px-2 py-1">{r.status === "done" ? Object.entries(r.settings ?? {}).map(([k, v]) => `${k} ${typeof v === "number" ? Number(v.toPrecision(3)) : v}`).join(", ") || r.note : r.note}</td>
                <td className="px-2 py-1 text-right tabular-nums">{r.trials || "–"}</td>
                <td className="px-2 py-1 text-right tabular-nums">{r.seconds.toFixed(1)}s</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {result?.best && (
        <p className="text-[11px]">
          Best: <strong>{result.best.label}</strong>. Add that algorithm to the graph, with the settings above, and train it.
        </p>
      )}
    </section>
  );
}
