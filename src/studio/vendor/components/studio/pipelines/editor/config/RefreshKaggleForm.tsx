"use client";
import { useEffect, useId, useState } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import type { RefreshKaggleAdapterConfig } from "@/lib/pipelines/adapters/refreshKaggleAdapter";
import { kaggleDatasetProblem } from "@/lib/pipelines/data/kaggleRef";
import { authorizedGet } from "./accountApi";
import { OutputDatasetSection } from "./OutputDatasetSection";

const FIELD = "text-[11px] font-semibold uppercase tracking-wider text-muted-foreground";

/** Whether the signed-in account has a Kaggle key saved (the step downloads with it). */
function useKaggleKey(): { state: "loading" } | { state: "saved"; username: string } | { state: "missing" } | { state: "error"; message: string } {
  const [result, setResult] = useState<ReturnType<typeof useKaggleKey>>({ state: "loading" });
  useEffect(() => {
    let cancelled = false;
    void authorizedGet("/api/studio/kaggle/credential").then((answer) => {
      if (cancelled) return;
      if (!answer.ok) return setResult({ state: "error", message: answer.message });
      const credential = answer.body.credential as { username?: string; hasCredential?: boolean } | null | undefined;
      setResult(credential?.hasCredential ? { state: "saved", username: credential.username ?? "" } : { state: "missing" });
    });
    return () => {
      cancelled = true;
    };
  }, []);
  return result;
}

export function RefreshKaggleForm({ config, update }: { config: RefreshKaggleAdapterConfig; update: (config: RefreshKaggleAdapterConfig) => void }) {
  const id = useId();
  const problem = config.dataset.trim() ? kaggleDatasetProblem(config.dataset) : null;
  const key = useKaggleKey();

  return (
    <>
      <p className="text-xs text-muted-foreground">
        Follows a Kaggle dataset. Each run asks Kaggle for its version; when there is a newer one, it downloads it, reads one table file from it and publishes that as the next version of a dataset. When Kaggle hasn&rsquo;t changed
        since the last successful run, nothing is downloaded.
      </p>

      <div className="space-y-1">
        <Label htmlFor={`${id}-dataset`} className={FIELD}>
          Kaggle dataset
        </Label>
        <Input id={`${id}-dataset`} value={config.dataset} onChange={(e) => update({ ...config, dataset: e.target.value })} placeholder="owner/dataset, or its kaggle.com address" className="h-8 text-xs" />
        {problem && <p className="text-[11px] text-destructive">{problem}</p>}
      </div>

      <div className="space-y-1">
        <Label htmlFor={`${id}-file`} className={FIELD}>
          File to read (optional)
        </Label>
        <Input id={`${id}-file`} value={config.fileName ?? ""} onChange={(e) => update({ ...config, fileName: e.target.value || undefined })} placeholder="data.csv" className="h-8 text-xs" />
        <p className="text-[10px] text-muted-foreground">Leave it empty when the download holds one table file. When it holds several, say which one. The step lists them if you don&rsquo;t.</p>
      </div>

      {key.state === "saved" && <p className="text-[11px] font-medium text-hub-success">Your Kaggle key is saved{key.username ? ` (${key.username})` : ""}, this step downloads with it.</p>}
      {key.state === "missing" && <p className="text-[11px] text-hub-warn">No Kaggle key is saved under your account, so this step will fail when it runs. Add one in Data Hub (Add data &rarr; Kaggle).</p>}
      {key.state === "error" && <p className="text-[11px] text-hub-warn">Couldn&rsquo;t check for a saved Kaggle key: {key.message}</p>}
      <p className="text-[10px] leading-snug text-muted-foreground">
        It uses the Kaggle key saved under your DLWAY account (the same as importing from Kaggle in Data Hub), so you have to be signed in. Downloads up to 150 MB, tables up to 100 MB. It runs in your browser, so nothing is refreshed
        while Studio is closed.
      </p>

      <div className="space-y-2">
        <Label className={FIELD}>When Kaggle has nothing newer</Label>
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

      <OutputDatasetSection value={config.output} onChange={(output) => update({ ...config, output })} excludeDatasetIds={[]} defaultNameHint="<file name in the download>" />
    </>
  );
}
