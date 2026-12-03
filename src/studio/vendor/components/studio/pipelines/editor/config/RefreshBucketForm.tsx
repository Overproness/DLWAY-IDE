"use client";

// Settings of "Refresh from bucket": which connection (kept in this browser; the step keeps only its id) and which file, and what to do when the file has not changed.

import { useId } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { bucketKeyProblem, type RefreshBucketAdapterConfig } from "@/lib/pipelines/adapters/refreshBucketAdapter";
import { PROVIDER_LABEL } from "@/lib/objectStore/types";
import { useBucketConnections } from "@/lib/objectStore/useBucketConnections";
import { OutputDatasetSection } from "./OutputDatasetSection";

const FIELD = "text-[11px] font-semibold uppercase tracking-wider text-muted-foreground";

export function RefreshBucketForm({ config, update }: { config: RefreshBucketAdapterConfig; update: (config: RefreshBucketAdapterConfig) => void }) {
  const id = useId();
  const connections = useBucketConnections();
  const chosen = connections.find((c) => c.id === config.connectionId);
  const keyProblem = config.key.trim() ? bucketKeyProblem(config.key) : null;

  return (
    <>
      <p className="text-xs text-muted-foreground">
        Follows one file in a cloud bucket. Each run looks at the file&rsquo;s tag (ETag); when it changed since the last successful run, the file is downloaded and published as the next version of a dataset. When it did not, nothing is downloaded.
      </p>

      <div className="space-y-1">
        <Label htmlFor={`${id}-connection`} className={FIELD}>
          Bucket
        </Label>
        <select
          id={`${id}-connection`}
          className="h-8 w-full rounded-md border border-border bg-background px-2 text-xs"
          value={config.connectionId}
          onChange={(e) => {
            const c = connections.find((x) => x.id === e.target.value);
            update({ ...config, connectionId: e.target.value, connectionName: c ? `${c.name} · ${c.bucket}` : undefined });
          }}
        >
          <option value="">Choose a connection…</option>
          {connections.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name} · {PROVIDER_LABEL[c.provider]} · {c.bucket}
            </option>
          ))}
        </select>
        {!chosen && config.connectionId && <p className="text-[11px] text-destructive">The connection {config.connectionName ?? config.connectionId} is not in this browser. Add the bucket in Data Hub (Add data → Cloud bucket), then choose it here.</p>}
        {connections.length === 0 && <p className="text-[10px] text-muted-foreground">No bucket yet: add one in Data Hub (Add data → Cloud bucket). Its key stays in this browser; this step keeps only which connection it is.</p>}
      </div>

      <div className="space-y-1">
        <Label htmlFor={`${id}-key`} className={FIELD}>
          File
        </Label>
        <Input id={`${id}-key`} value={config.key} onChange={(e) => update({ ...config, key: e.target.value })} placeholder="exports/daily/sales.csv" className="h-8 text-xs" />
        {keyProblem && <p className="text-[11px] text-destructive">{keyProblem}</p>}
      </div>

      <p className="text-[10px] leading-snug text-muted-foreground">
        One table file up to 100 MB (CSV, JSON, Parquet, Excel…). It runs in your browser, with the key kept here, so nothing is refreshed while Studio is closed, and a scheduled run needs the key remembered on this device.
      </p>

      <div className="space-y-2">
        <Label className={FIELD}>When the file has not changed</Label>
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
          Publish again on the next run, even if nothing changed
        </button>
        {(config.restartToken ?? 0) > 0 && <p className="text-[10px] text-muted-foreground">Requested, it takes effect on the next run.</p>}
      </div>

      <OutputDatasetSection value={config.output} onChange={(output) => update({ ...config, output })} excludeDatasetIds={[]} defaultNameHint="<file name in the dataset>" />
    </>
  );
}
