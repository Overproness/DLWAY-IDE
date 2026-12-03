"use client";
import { useId } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { hubSelectClass } from "@/components/studio/datahub/ui/hub";
import { endpointProblem, REQUEST_FORMATS } from "@/lib/ml/endpointScoring";
import type { ScoreEndpointAdapterConfig } from "@/lib/pipelines/adapters/scoreEndpointAdapter";
import { OutputDatasetSection } from "./OutputDatasetSection";

const FieldLabel = ({ children, htmlFor }: { children: string; htmlFor?: string }) => (
  <Label htmlFor={htmlFor} className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
    {children}
  </Label>
);

export function ScoreEndpointForm({ config, upstreamDatasetId, update }: { config: ScoreEndpointAdapterConfig; upstreamDatasetId?: string; update: (config: ScoreEndpointAdapterConfig) => void }) {
  const id = useId();
  const problem = config.url.trim() ? endpointProblem(config.url) : null;
  const headers = config.headers ?? [];
  const setHeader = (index: number, patch: Partial<{ name: string; value: string }>) => update({ ...config, headers: headers.map((h, i) => (i === index ? { ...h, ...patch } : h)) });
  const format = REQUEST_FORMATS.find((f) => f.value === config.format);
  return (
    <>
      <p className="text-xs text-muted-foreground">
        Sends the rows to a model hosted elsewhere (Azure ML, SageMaker, Vertex AI, MLflow, TF Serving, or any HTTP service that takes rows and returns predictions) and adds what it says to each row.
        The rows leave this computer: use it on purpose.
      </p>
      <div className="space-y-1">
        <FieldLabel htmlFor={`${id}-url`}>Scoring address</FieldLabel>
        <Input id={`${id}-url`} type="url" inputMode="url" value={config.url} onChange={(e) => update({ ...config, url: e.target.value })} placeholder="https://my-endpoint.region.inference.ml.azure.com/score" className="h-8 text-xs" />
        {problem && <p className="text-[11px] text-destructive">{problem}</p>}
        <p className="text-[10px] text-muted-foreground">It runs in your browser, so the service has to allow calls from a web page (CORS) and be reachable over https.</p>
      </div>
      <div className="space-y-1.5">
        <FieldLabel>Headers (an access key, for example)</FieldLabel>
        {headers.map((h, i) => (
          <div key={i} className="flex items-center gap-1.5">
            <Input aria-label={`Header ${i + 1} name`} value={h.name} onChange={(e) => setHeader(i, { name: e.target.value })} placeholder="Authorization" className="h-8 min-w-0 flex-1 text-xs" />
            <Input aria-label={`Header ${i + 1} value`} value={h.value} onChange={(e) => setHeader(i, { value: e.target.value })} placeholder="Bearer …" className="h-8 min-w-0 flex-1 text-xs" />
            <button type="button" aria-label={`Remove header ${i + 1}`} className="rounded-md border border-border px-2 py-1 text-xs hover:bg-muted/50" onClick={() => update({ ...config, headers: headers.filter((_, k) => k !== i) })}>
              ×
            </button>
          </div>
        ))}
        <button type="button" className="rounded-md border border-border px-2 py-1 text-xs hover:bg-muted/50" onClick={() => update({ ...config, headers: [...headers, { name: "", value: "" }] })}>
          Add a header
        </button>
        {headers.length > 0 && <p className="text-[11px] text-hub-warn">Headers are saved in the pipeline, and in anything exported from it. Use a key that can only score.</p>}
      </div>
      <div className="space-y-1">
        <FieldLabel htmlFor={`${id}-format`}>The rows are sent as</FieldLabel>
        <select id={`${id}-format`} className={`${hubSelectClass} w-full`} value={config.format} onChange={(e) => update({ ...config, format: e.target.value as ScoreEndpointAdapterConfig["format"] })}>
          {REQUEST_FORMATS.map((f) => (
            <option key={f.value} value={f.value}>
              {f.label}
            </option>
          ))}
        </select>
        {format && <p className="text-[10px] text-muted-foreground">{format.hint}</p>}
      </div>
      <div className="grid grid-cols-2 gap-2">
        <div className="space-y-1">
          <FieldLabel htmlFor={`${id}-path`}>Predictions are at</FieldLabel>
          <Input id={`${id}-path`} value={config.responsePath ?? ""} onChange={(e) => update({ ...config, responsePath: e.target.value })} placeholder="predictions" className="h-8 text-xs" />
        </div>
        <div className="space-y-1">
          <FieldLabel htmlFor={`${id}-out`}>Name of the new column</FieldLabel>
          <Input id={`${id}-out`} value={config.outputColumn ?? ""} onChange={(e) => update({ ...config, outputColumn: e.target.value })} placeholder="prediction" className="h-8 text-xs" />
        </div>
        <div className="space-y-1">
          <FieldLabel htmlFor={`${id}-batch`}>Rows per request</FieldLabel>
          <Input id={`${id}-batch`} type="number" min={1} max={10000} value={config.batchSize ?? 100} onChange={(e) => update({ ...config, batchSize: Math.max(1, Math.floor(Number(e.target.value) || 100)) })} className="h-8 text-xs" />
        </div>
        <div className="space-y-1">
          <FieldLabel htmlFor={`${id}-key`}>Rows sit under the key</FieldLabel>
          <Input id={`${id}-key`} value={config.bodyKey ?? ""} onChange={(e) => update({ ...config, bodyKey: e.target.value })} placeholder="the usual one" className="h-8 text-xs" />
        </div>
      </div>
      <p className="text-[10px] text-muted-foreground">
        A list of numbers for each row (class probabilities) is added as the index of the largest plus one column for each; an object adds one column for each key. All the table&rsquo;s columns are sent.
      </p>
      <OutputDatasetSection value={config.output} onChange={(output) => update({ ...config, output })} excludeDatasetIds={upstreamDatasetId ? [upstreamDatasetId] : []} defaultNameHint="<input name> (scored)" />
    </>
  );
}
