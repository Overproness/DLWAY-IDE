"use client";
import { useId } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import type { RefreshHuggingFaceAdapterConfig } from "@/lib/pipelines/adapters/refreshHuggingFaceAdapter";
import { huggingFaceDatasetProblem, repoPathProblem, revisionProblem } from "@/lib/pipelines/data/huggingFaceRef";
import { OutputDatasetSection } from "./OutputDatasetSection";

const FIELD = "text-[11px] font-semibold uppercase tracking-wider text-muted-foreground";

export function RefreshHuggingFaceForm({ config, update }: { config: RefreshHuggingFaceAdapterConfig; update: (config: RefreshHuggingFaceAdapterConfig) => void }) {
  const id = useId();
  const datasetProblem = config.dataset.trim() ? huggingFaceDatasetProblem(config.dataset) : null;
  const fileProblem = repoPathProblem(config.file);
  const revisionIssue = revisionProblem(config.revision);

  return (
    <>
      <p className="text-xs text-muted-foreground">
        Follows a Hugging Face dataset. Each run asks the Hub for the dataset&rsquo;s latest commit; when there is a newer one, it downloads one table file at that exact commit and publishes it as the next version of a
        dataset. When nothing is newer since the last successful run, nothing is downloaded.
      </p>

      <div className="space-y-1">
        <Label htmlFor={`${id}-dataset`} className={FIELD}>
          Hugging Face dataset
        </Label>
        <Input id={`${id}-dataset`} value={config.dataset} onChange={(e) => update({ ...config, dataset: e.target.value })} placeholder="owner/name, or its huggingface.co address" className="h-8 text-xs" />
        {datasetProblem && <p className="text-[11px] text-destructive">{datasetProblem}</p>}
      </div>

      <div className="space-y-1">
        <Label htmlFor={`${id}-file`} className={FIELD}>
          File to read (optional)
        </Label>
        <Input id={`${id}-file`} value={config.file ?? ""} onChange={(e) => update({ ...config, file: e.target.value || undefined })} placeholder="data/train.csv" className="h-8 text-xs" />
        {fileProblem && <p className="text-[11px] text-destructive">{fileProblem}</p>}
        <p className="text-[10px] text-muted-foreground">Leave it empty when the dataset holds one table file. When it holds several, say which one. The step lists them if you don&rsquo;t.</p>
      </div>

      <div className="space-y-1">
        <Label htmlFor={`${id}-revision`} className={FIELD}>
          Branch, tag or commit (optional)
        </Label>
        <Input id={`${id}-revision`} value={config.revision ?? ""} onChange={(e) => update({ ...config, revision: e.target.value || undefined })} placeholder="main" className="h-8 text-xs" />
        {revisionIssue && <p className="text-[11px] text-destructive">{revisionIssue}</p>}
        <p className="text-[10px] text-muted-foreground">A commit never changes, so it keeps this step on exactly that version of the data.</p>
      </div>

      <div className="space-y-1">
        <label className="flex items-start gap-2 text-xs">
          <input type="checkbox" className="mt-0.5" checked={!!config.useSavedToken} onChange={(e) => update({ ...config, useSavedToken: e.target.checked ? true : undefined })} />
          <span>Use my Hugging Face token (private or gated dataset)</span>
        </label>
        <p className="text-[10px] leading-snug text-muted-foreground">
          Reads with the token saved in this browser (Data Hub → Add data → Hugging Face). It is sent to huggingface.co and nowhere else, and is never kept in this step, the saved pipeline or an export. Only this choice is. A gated dataset also needs its terms accepted on
          huggingface.co with the account that owns the token. Leave it off for a public dataset.
        </p>
      </div>

      <p className="text-[10px] leading-snug text-muted-foreground">Tables up to 100 MB (CSV, JSON, Parquet, Excel…). It runs in your browser, so nothing is refreshed while Studio is closed.</p>

      <div className="space-y-2">
        <Label className={FIELD}>When the dataset has nothing newer</Label>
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
