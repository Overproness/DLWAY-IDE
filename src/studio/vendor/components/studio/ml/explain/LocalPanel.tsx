"use client";
// Two more ways to read one row of a classical model, beside its SHAP waterfall: a local surrogate (LIME), the weights of a small straight-line model fitted around this row, and the counterfactuals,
// the smallest changes that would take the chance of the class to a level. Both are worked out when asked for, on this row, against the model's own train rows.

import { useState } from "react";
import { counterfactualsOfModel, limeOfModel, type ExplainData, type ExplainPart } from "@/lib/ml/explain/run";
import type { ClassicalCounterfactuals, ClassicalLimeExplanation } from "@/lib/ml/explain/classical";
import { HubButton } from "../../datahub/ui/hub";

interface Props {
  projectId: string;
  modelAssetId: string;
  data: ExplainData;
  part?: ExplainPart;
  positiveClass?: string;
  /** The row, by its place among the rows being explained. */
  rowAt: number;
  /** Counterfactuals say what would change a class, so they are for classifiers. */
  regression: boolean;
}

const fmt = (v: number): string => (v === 0 ? "0" : Math.abs(v) >= 1000 || Math.abs(v) < 0.001 ? v.toExponential(2) : String(Number(v.toPrecision(3))));

export function LocalPanel({ projectId, modelAssetId, data, part, positiveClass, rowAt, regression }: Props) {
  const [lime, setLime] = useState<ClassicalLimeExplanation | null>(null);
  const [cf, setCf] = useState<ClassicalCounterfactuals | null>(null);
  const [busy, setBusy] = useState<"lime" | "cf" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const job = { projectId, modelAssetId, data, part, positiveClass, rowAt };
  const go = async (which: "lime" | "cf"): Promise<void> => {
    setBusy(which);
    setError(null);
    try {
      if (which === "lime") setLime(await limeOfModel({ ...job, samples: 1000 }));
      else setCf(await counterfactualsOfModel(job));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };
  const top = lime ? [...lime.result.weights].sort((a, b) => Math.abs(b.weight) - Math.abs(a.weight)).slice(0, 8) : [];
  const biggest = top[0] ? Math.abs(top[0].weight) || 1 : 1;
  return (
    <div className="space-y-2 rounded-md border p-3" aria-label="Other ways to read this row">
      <div className="flex flex-wrap items-center gap-2">
        <HubButton variant="outline" size="sm" busy={busy === "lime"} disabled={busy !== null} onClick={() => void go("lime")}>
          Local surrogate (LIME)
        </HubButton>
        <HubButton variant="outline" size="sm" busy={busy === "cf"} disabled={busy !== null || regression} onClick={() => void go("cf")} title={regression ? "A counterfactual says what would change a class; this model predicts a number." : undefined}>
          What would change it?
        </HubButton>
      </div>
      {error && <p className="text-xs text-destructive">{error}</p>}
      {lime && (
        <div className="space-y-1" aria-label="Local surrogate">
          <p className="text-[11px] text-muted-foreground">
            A small straight-line model fitted to the answers of {lime.result.samples.toLocaleString()} rows drawn around this one (fit R² {lime.result.r2.toFixed(2)}). The model says {fmt(lime.result.prediction)}; the surrogate says {fmt(lime.result.surrogate)}.
            Weights are the change in the answer for one standard deviation of a number, or for a category taking this row&apos;s value.
          </p>
          <table className="w-full text-[11px]">
            <tbody>
              {top.map((w) => (
                <tr key={w.feature}>
                  <td className="w-40 truncate pr-2">{lime.features[w.feature]}</td>
                  <td className="w-24 pr-2 tabular-nums text-muted-foreground">{String(lime.values[w.feature] ?? "missing")}</td>
                  <td className="pr-2">
                    <div className="h-2 rounded-sm" style={{ width: `${(Math.abs(w.weight) / biggest) * 100}%`, background: w.weight >= 0 ? "var(--chart-1, #e11d48)" : "var(--chart-2, #2563eb)" }} />
                  </td>
                  <td className="w-16 text-right tabular-nums">{w.weight >= 0 ? "+" : ""}{fmt(w.weight)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {cf && (
        <div className="space-y-1" aria-label="Counterfactuals">
          <p className="text-[11px] text-muted-foreground">
            The chance of {cf.positiveClass} is {fmt(cf.original)} now.{" "}
            {cf.original >= 0.5 ? "It is already at 0.5 or more, so nothing needs to change." : cf.found.length === 0 ? "No change of up to three features reaches 0.5." : "The smallest changes that take it to 0.5 or more:"}
          </p>
          <ul className="space-y-0.5 text-[11px]">
            {cf.found.map((c, i) => (
              <li key={i} className="rounded border px-2 py-1">
                {c.changeText.join("; ")} <span className="text-muted-foreground">→ chance {fmt(c.probability)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
