"use client";
import { useId, useMemo } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { getProjectAssets } from "@/lib/project-store";
import { DEFAULT_MAX_SESSION_ROWS, signalFlowProblem, type ProcessSignalsAdapterConfig } from "@/lib/pipelines/adapters/processSignalsAdapter";
import { OutputDatasetSection } from "./OutputDatasetSection";

export function ProcessSignalsForm({ config, upstreamDatasetId, update }: { config: ProcessSignalsAdapterConfig; upstreamDatasetId: string | undefined; update: (config: ProcessSignalsAdapterConfig) => void }) {
  const id = useId();
  const flows = useMemo(() => (config.projectId ? getProjectAssets(config.projectId).filter((a) => a.type === "prepFlow") : []), [config.projectId]);
  const problem = config.prepFlowAssetId ? signalFlowProblem(config.projectId, config.prepFlowAssetId) : null;

  return (
    <>
      <p className="text-xs text-muted-foreground">
        Runs a PrepFlow flow of signal steps over a recording too big to hold, one session at a time: each session is read, filtered or summarised on its own and written out, so nothing but the biggest session is ever in
        memory. A filter never runs across two sessions anyway, so the result is the same as running the whole table; use Run PrepFlow for tables that fit.
      </p>

      <div className="space-y-1">
        <Label htmlFor={`${id}-flow`} className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
          PrepFlow flow
        </Label>
        <select id={`${id}-flow`} className="h-8 w-full rounded-md border border-border bg-background px-2 text-xs" value={config.prepFlowAssetId} onChange={(e) => update({ ...config, prepFlowAssetId: e.target.value })}>
          <option value="">Choose a flow…</option>
          {flows.map((flow) => (
            <option key={flow.id} value={flow.id}>
              {flow.name}
            </option>
          ))}
        </select>
        <p className="text-[10px] text-muted-foreground">A saved flow made only of signal steps, reading one table. Its table stands for the recording that arrives at this step.</p>
        {!config.prepFlowAssetId && <p className="text-[11px] text-destructive">Choose the flow to run.</p>}
        {problem && <p className="text-[11px] text-destructive">{problem}</p>}
      </div>

      <div className="space-y-1">
        <Label htmlFor={`${id}-max`} className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
          Longest session (samples)
        </Label>
        <Input id={`${id}-max`} type="number" min={1000} max={50_000_000} step={100_000} value={config.maxSessionRows} onChange={(e) => update({ ...config, maxSessionRows: Number(e.target.value) || DEFAULT_MAX_SESSION_ROWS })} className="h-8 text-xs" />
        <p className="text-[10px] text-muted-foreground">A session is processed whole, so this is what the browser needs memory for. A longer session stops the run and says which one.</p>
      </div>

      <OutputDatasetSection value={config.output} onChange={(output) => update({ ...config, output })} excludeDatasetIds={upstreamDatasetId ? [upstreamDatasetId] : []} defaultNameHint="<recording> (processed)" />
    </>
  );
}
