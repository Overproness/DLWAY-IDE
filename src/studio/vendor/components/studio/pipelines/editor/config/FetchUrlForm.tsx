"use client";
import { useId } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { urlProblem, type FetchUrlAdapterConfig } from "@/lib/pipelines/adapters/fetchUrlAdapter";
import { OutputDatasetSection } from "./OutputDatasetSection";

export function FetchUrlForm({ config, update }: { config: FetchUrlAdapterConfig; update: (config: FetchUrlAdapterConfig) => void }) {
  const id = useId();
  const problem = config.url.trim() ? urlProblem(config.url) : null;
  const hasQuery = (() => {
    try {
      return !!new URL(config.url).search;
    } catch {
      return false;
    }
  })();

  return (
    <>
      <p className="text-xs text-muted-foreground">
        Downloads a file from a public address each run and publishes it as the next version of a dataset, but only when its content changed since the last successful run. It reads any table format
        Data Hub reads (CSV, JSON, Parquet, Excel…).
      </p>

      <div className="space-y-1">
        <Label htmlFor={`${id}-url`} className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
          Address
        </Label>
        <Input id={`${id}-url`} type="url" inputMode="url" value={config.url} onChange={(e) => update({ ...config, url: e.target.value })} placeholder="https://raw.githubusercontent.com/…/data.csv" className="h-8 text-xs" />
        {problem && <p className="text-[11px] text-destructive">{problem}</p>}
        {hasQuery && <p className="text-[11px] text-hub-warn">This address has a query string. The address is saved in the pipeline and in anything exported from it, so don&rsquo;t put a secret in it.</p>}
        <p className="text-[10px] text-muted-foreground">
          It runs in your browser, so the server has to allow cross-origin reads, raw file hosts do; sites that need a login don&rsquo;t. Files up to 100 MB. Nothing is fetched while Studio is closed.
        </p>
      </div>

      <div className="space-y-2">
        <Label className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">When the file hasn&rsquo;t changed</Label>
        <RadioGroup value={config.whenUnchanged ?? "skip"} onValueChange={(v) => update({ ...config, whenUnchanged: v === "pass" ? "pass" : undefined })}>
          <div className="flex items-center gap-2">
            <RadioGroupItem value="skip" id={`${id}-skip`} />
            <Label htmlFor={`${id}-skip`} className="text-xs font-normal">
              Skip the steps after it
            </Label>
          </div>
          <div className="flex items-center gap-2">
            <RadioGroupItem value="pass" id={`${id}-pass`} />
            <Label htmlFor={`${id}-pass`} className="text-xs font-normal">
              Hand on the version it delivered last time
            </Label>
          </div>
        </RadioGroup>
        <button type="button" className="rounded-md border border-border px-2 py-1 text-xs hover:bg-muted/50" onClick={() => update({ ...config, restartToken: (config.restartToken ?? 0) + 1 })}>
          Publish again on the next run, even if unchanged
        </button>
        {(config.restartToken ?? 0) > 0 && <p className="text-[10px] text-muted-foreground">Requested, it takes effect on the next run.</p>}
      </div>

      <OutputDatasetSection value={config.output} onChange={(output) => update({ ...config, output })} excludeDatasetIds={[]} defaultNameHint="<file name from the address>" />
    </>
  );
}
