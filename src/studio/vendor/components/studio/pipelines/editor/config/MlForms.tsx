"use client";
import { useEffect, useId, useState, type ReactNode } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { hubSelectClass } from "@/components/studio/datahub/ui/hub";
import { useDatasetStore } from "@/lib/dataHub/store/datasetStore";
import { getAsset, getProjectAssets } from "@/lib/project-store";
import { traceLinearChain } from "@/lib/pipelines/assets/prepFlowSources";
import type { ApplyPreprocessingAdapterConfig } from "@/lib/pipelines/adapters/applyPreprocessingAdapter";
import type { FitPreprocessingAdapterConfig } from "@/lib/pipelines/adapters/fitPreprocessingAdapter";
import type { BatchPredictAdapterConfig } from "@/lib/pipelines/adapters/batchPredictAdapter";
import { partitionsOf, type EvaluateModelAdapterConfig } from "@/lib/pipelines/adapters/evaluateModelAdapter";
import type { SplitDatasetAdapterConfig } from "@/lib/pipelines/adapters/splitDatasetAdapter";
import type { TrainModelGraphAdapterConfig } from "@/lib/pipelines/adapters/trainModelGraphAdapter";
import type { TrainClassicalAdapterConfig } from "@/lib/pipelines/adapters/trainClassicalAdapter";
import type { TuneClassicalAdapterConfig } from "@/lib/pipelines/adapters/tuneClassicalAdapter";
import type { TuneNeuralAdapterConfig } from "@/lib/pipelines/adapters/tuneNeuralAdapter";
import type { QualityGateAdapterConfig } from "@/lib/pipelines/adapters/qualityGateAdapter";
import type { BuildPackageAdapterConfig } from "@/lib/pipelines/adapters/buildPackageAdapter";
import type { PackageTarget } from "@/lib/ml/deploymentPackages";
import type { FineTuneModelAdapterConfig } from "@/lib/pipelines/adapters/fineTuneModelAdapter";
import { saveFineTuneRecipe } from "@/lib/ml/fineTuneRecipes";
import type { ExportFineTuneScriptAdapterConfig } from "@/lib/pipelines/adapters/exportFineTuneScriptAdapter";
import { HF_TASK_OPTIONS } from "@/lib/ml/huggingFacePipeline";
import { isCausalLM } from "@/components/studio/builder/hfFineTuneCodeGenerator";
import { CLASSIFICATION_METRIC_OPTIONS, REGRESSION_METRIC_OPTIONS, metricOptionFor, type GateCondition, type GateOperator } from "@/lib/ml/qualityGate";
import type { SplitMode } from "@/lib/pipelines/ml/splitDefaults";
import { OutputDatasetSection } from "./OutputDatasetSection";

function FieldLabel({ children, htmlFor }: { children: ReactNode; htmlFor?: string }) {
  return (
    <Label htmlFor={htmlFor} className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
      {children}
    </Label>
  );
}

/** Column names of a dataset's current version, for suggestions — empty when unknown. */
function useDatasetColumns(datasetId: string | undefined): string[] {
  const [columns, setColumns] = useState<string[]>([]);
  useEffect(() => {
    if (!datasetId) return;
    let cancelled = false;
    (async () => {
      const state = useDatasetStore.getState();
      const dataset = state.datasets[datasetId];
      const version = dataset ? state.versions[dataset.currentVersionId] : undefined;
      if (!version?.primaryAssetPath) return;
      const asset = await state.getAsset(version.treeId, version.primaryAssetPath);
      if (!cancelled) setColumns(asset?.headers ?? []);
    })();
    return () => {
      cancelled = true;
    };
  }, [datasetId]);
  return datasetId ? columns : [];
}

const percent = (fraction: number) => Math.round(fraction * 100);

export function SplitDatasetForm({
  config,
  upstreamDatasetId,
  update,
}: {
  config: SplitDatasetAdapterConfig;
  /** The dataset feeding this step, when it is known before a run. */
  upstreamDatasetId: string | undefined;
  update: (config: SplitDatasetAdapterConfig) => void;
}) {
  const modeId = useId();
  const columns = useDatasetColumns(upstreamDatasetId);
  const datalistId = useId();
  const testPercent = 100 - percent(config.trainFraction) - percent(config.valFraction);

  const setFraction = (field: "trainFraction" | "valFraction", raw: string) => {
    const value = Math.min(98, Math.max(0, Number(raw) || 0));
    update({ ...config, [field]: value / 100 });
  };

  return (
    <>
      <div className="grid grid-cols-3 gap-2">
        <div className="space-y-1">
          <FieldLabel htmlFor={`${modeId}-train`}>Train %</FieldLabel>
          <Input id={`${modeId}-train`} type="number" min={1} max={98} value={percent(config.trainFraction)} onChange={(e) => setFraction("trainFraction", e.target.value)} className="h-8 text-xs" />
        </div>
        <div className="space-y-1">
          <FieldLabel htmlFor={`${modeId}-val`}>Validation %</FieldLabel>
          <Input id={`${modeId}-val`} type="number" min={0} max={98} value={percent(config.valFraction)} onChange={(e) => setFraction("valFraction", e.target.value)} className="h-8 text-xs" />
        </div>
        <div className="space-y-1">
          <FieldLabel>Test %</FieldLabel>
          <div className={`flex h-8 items-center rounded-md border border-border px-2 text-xs ${testPercent <= 0 ? "text-destructive" : "text-muted-foreground"}`}>{testPercent}</div>
        </div>
      </div>
      {testPercent <= 0 && <p className="text-[11px] text-destructive">Train and validation must leave some rows for the test set.</p>}

      <div className="space-y-1">
        <FieldLabel htmlFor={modeId}>Split mode</FieldLabel>
        <select id={modeId} className={`${hubSelectClass} w-full`} value={config.splitMode} onChange={(e) => update({ ...config, splitMode: e.target.value as SplitMode })}>
          <option value="random">Random (shuffled)</option>
          <option value="stratified">Balanced by class (each split gets the same share of every class)</option>
          <option value="sequential">Sequential (keeps row order, for time series)</option>
        </select>
      </div>

      {config.splitMode === "stratified" && (
        <div className="space-y-1">
          <FieldLabel htmlFor={`${modeId}-stratify`}>Balance on column</FieldLabel>
          <Input
            id={`${modeId}-stratify`}
            list={datalistId}
            value={config.stratifyColumn ?? ""}
            onChange={(e) => update({ ...config, stratifyColumn: e.target.value || undefined })}
            placeholder="the class column, e.g. species"
            className="h-8 text-xs"
          />
          <datalist id={datalistId}>
            {columns.map((c) => (
              <option key={c} value={c} />
            ))}
          </datalist>
          <p className="text-[10px] text-muted-foreground">Use the target you will train on. A column with a different value on nearly every row (an ID) is refused.</p>
        </div>
      )}

      <div className="space-y-1">
        <FieldLabel htmlFor={`${modeId}-seed`}>Random seed</FieldLabel>
        <Input id={`${modeId}-seed`} type="number" value={config.randomSeed} onChange={(e) => update({ ...config, randomSeed: Math.trunc(Number(e.target.value) || 0) })} className="h-8 w-32 text-xs" />
        <p className="text-[10px] text-muted-foreground">The same seed on the same rows always gives the same split.</p>
      </div>

      <OutputDatasetSection
        value={config.output}
        onChange={(output) => update({ ...config, output })}
        excludeDatasetIds={upstreamDatasetId ? [upstreamDatasetId] : []}
        defaultNameHint="<input dataset> (split)"
      />
    </>
  );
}

export function TrainModelForm({ config, update }: { config: TrainModelGraphAdapterConfig; update: (config: TrainModelGraphAdapterConfig) => void }) {
  const asset = config.modelGraphAssetId ? getAsset(config.modelGraphAssetId, config.projectId) : null;
  const graph = asset?.metadata?.graph as { nodes?: unknown[]; training?: { epochs?: number; batchSize?: number; modelName?: string } } | undefined;
  const nameId = useId();

  if (!asset) {
    return <p className="text-xs text-muted-foreground">This node&rsquo;s model graph no longer exists, drag a model graph from the &ldquo;Existing work&rdquo; tab to replace it.</p>;
  }
  return (
    <>
      <div className="rounded-md border border-border bg-card/55 p-2.5 text-xs">
        <p className="font-medium">{asset.name}</p>
        <p className="mt-0.5 text-[11px] text-muted-foreground">
          {graph?.nodes?.length ?? 0} nodes · {graph?.training?.epochs ?? 10} epochs · batch size {graph?.training?.batchSize ?? 32}
        </p>
      </div>
      <p className="text-[11px] text-muted-foreground">
        Layers, the target column, epochs and batch size come from this graph as it was when the pipeline was last published, change them in Model Builder, save, then Publish &amp; Run
        again to train the new version. Training uses the rows marked &ldquo;train&rdquo; by the connected Split step.
      </p>
      <div className="space-y-1">
        <FieldLabel htmlFor={nameId}>Model name</FieldLabel>
        <Input id={nameId} value={config.modelName ?? ""} onChange={(e) => update({ ...config, modelName: e.target.value || undefined })} placeholder={graph?.training?.modelName || asset.name} className="h-8 text-xs" />
      </div>
    </>
  );
}

export function TrainClassicalForm({ config, update }: { config: TrainClassicalAdapterConfig; update: (config: TrainClassicalAdapterConfig) => void }) {
  const asset = config.modelGraphAssetId ? getAsset(config.modelGraphAssetId, config.projectId) : null;
  const graph = asset?.metadata?.graph as { nodes?: { type?: string; config?: Record<string, unknown> }[] } | undefined;
  const algorithm = graph?.nodes?.find((n) => n.type && !["input", "output", "comment", "group_box"].includes(n.type))?.type;
  const target = graph?.nodes?.filter((n) => n.type === "output").map((n) => String(n.config?.targetColumn ?? "").trim()).find(Boolean);
  const selectId = useId();

  if (!asset) {
    return <p className="text-xs text-muted-foreground">This node&rsquo;s model graph no longer exists, drag a model graph from the &ldquo;Existing work&rdquo; tab to replace it.</p>;
  }
  return (
    <>
      <div className="rounded-md border border-border bg-card/55 p-2.5 text-xs">
        <p className="font-medium">{asset.name}</p>
        <p className="mt-0.5 text-[11px] text-muted-foreground">
          {algorithm ? algorithm.replace(/_/g, " ") : "classical-ML graph"} · {target ? `predicts ${target}` : "no target column set on an Output node"}
        </p>
      </div>
      <p className="text-[11px] text-muted-foreground">
        Fits the algorithm on the rows marked &ldquo;train&rdquo; by the connected Split step and scores it on the rows you choose below. It hands on the metrics (accuracy, F1 and ROC-AUC, or MAE and R²)
        and the fitted model, which an Evaluate step can score on the train, validation and test rows. The target comes from the graph&rsquo;s Output node or the Schema Editor.
      </p>
      <div className="space-y-1">
        <FieldLabel htmlFor={selectId}>Score it on</FieldLabel>
        <select id={selectId} className={`${hubSelectClass} w-full`} value={config.evaluateOn} onChange={(e) => update({ ...config, evaluateOn: e.target.value as TrainClassicalAdapterConfig["evaluateOn"] })}>
          <option value="test">The test rows</option>
          <option value="val">The validation rows</option>
        </select>
      </div>
      <div className="space-y-1">
        <FieldLabel htmlFor={`${selectId}-seed`}>Random seed</FieldLabel>
        <Input
          id={`${selectId}-seed`}
          type="number"
          min={0}
          step={1}
          value={config.seed ?? ""}
          onChange={(e) => update({ ...config, seed: e.target.value === "" ? undefined : Math.max(0, Math.floor(Number(e.target.value))) })}
          placeholder="42"
          className="h-8 text-xs"
        />
        <p className="text-[10px] text-muted-foreground">The same seed on the same rows trains the same model, so two runs can be compared fairly. Change it to see how much the result depends on chance.</p>
      </div>
    </>
  );
}

export function TuneClassicalForm({ config, update }: { config: TuneClassicalAdapterConfig; update: (config: TuneClassicalAdapterConfig) => void }) {
  const asset = config.modelGraphAssetId ? getAsset(config.modelGraphAssetId, config.projectId) : null;
  const graph = asset?.metadata?.graph as { nodes?: { type?: string }[] } | undefined;
  const algorithm = graph?.nodes?.find((n) => n.type && !["input", "output", "comment", "group_box"].includes(n.type))?.type;
  const id = useId();
  if (!asset) {
    return <p className="text-xs text-muted-foreground">This node&rsquo;s model graph no longer exists, drag a model graph from the &ldquo;Existing work&rdquo; tab to replace it.</p>;
  }
  return (
    <>
      <div className="rounded-md border border-border bg-card/55 p-2.5 text-xs">
        <p className="font-medium">{asset.name}</p>
        <p className="mt-0.5 text-[11px] text-muted-foreground">{algorithm ? algorithm.replace(/_/g, " ") : "classical-ML graph"}</p>
      </div>
      <p className="text-[11px] text-muted-foreground">
        Tries many settings of the algorithm, scores each on rows the model did not train on, and hands on the study with the best settings. The test rows are never used. It does not change the graph:
        apply the best settings in Model Builder&rsquo;s Tune tab.
      </p>
      <div className="space-y-1">
        <FieldLabel htmlFor={`${id}-method`}>Search</FieldLabel>
        <select id={`${id}-method`} className={`${hubSelectClass} w-full`} value={config.method} onChange={(e) => update({ ...config, method: e.target.value as TuneClassicalAdapterConfig["method"] })}>
          <option value="tpe">Bayesian (learns where good settings lie)</option>
          <option value="random">Random</option>
          <option value="grid">Grid (every combination of a few values)</option>
          <option value="hill-climb">Hill climbing (small changes to the best so far)</option>
          <option value="annealing">Simulated annealing</option>
          <option value="genetic">Genetic (breeds good settings)</option>
        </select>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <div className="space-y-1">
          <FieldLabel htmlFor={`${id}-trials`}>Trials</FieldLabel>
          <Input id={`${id}-trials`} type="number" min={1} max={500} step={1} value={config.trials} onChange={(e) => update({ ...config, trials: Math.max(1, Math.min(500, Math.floor(Number(e.target.value) || 1))) })} className="h-8 text-xs" />
        </div>
        <div className="space-y-1">
          <FieldLabel htmlFor={`${id}-minutes`}>Time limit (minutes)</FieldLabel>
          <Input id={`${id}-minutes`} type="number" min={0} step={1} value={config.timeLimitMinutes ?? ""} placeholder="none" onChange={(e) => update({ ...config, timeLimitMinutes: e.target.value === "" || Number(e.target.value) <= 0 ? undefined : Number(e.target.value) })} className="h-8 text-xs" />
        </div>
      </div>
      <div className="space-y-1">
        <FieldLabel htmlFor={`${id}-validation`}>Score each trial on</FieldLabel>
        <select id={`${id}-validation`} className={`${hubSelectClass} w-full`} value={config.validation} onChange={(e) => update({ ...config, validation: e.target.value as TuneClassicalAdapterConfig["validation"] })}>
          <option value="validation">The validation rows</option>
          <option value="3">3-fold cross-validation</option>
          <option value="5">5-fold cross-validation</option>
          <option value="loo">Leave-one-out cross-validation (up to 300 rows)</option>
        </select>
      </div>
      <div className="space-y-1">
        <FieldLabel htmlFor={`${id}-seed`}>Random seed</FieldLabel>
        <Input id={`${id}-seed`} type="number" min={0} step={1} value={config.seed} onChange={(e) => update({ ...config, seed: Math.max(0, Math.floor(Number(e.target.value) || 0)) })} className="h-8 text-xs" />
        <p className="text-[10px] text-muted-foreground">The same seed on the same rows tries the same settings and gets the same scores.</p>
      </div>
    </>
  );
}

export function TuneNeuralForm({ config, update }: { config: TuneNeuralAdapterConfig; update: (config: TuneNeuralAdapterConfig) => void }) {
  const asset = config.modelGraphAssetId ? getAsset(config.modelGraphAssetId, config.projectId) : null;
  const id = useId();
  if (!asset) {
    return <p className="text-xs text-muted-foreground">This node&rsquo;s model graph no longer exists, drag a model graph from the &ldquo;Existing work&rdquo; tab to replace it.</p>;
  }
  const graph = asset.metadata?.graph as { nodes?: { type?: string; config?: Record<string, unknown> }[] } | undefined;
  const regression = graph?.nodes?.some((n) => n.type === "output" && String(n.config?.taskType ?? "") === "regression");
  return (
    <>
      <div className="rounded-md border border-border bg-card/55 p-2.5 text-xs">
        <p className="font-medium">{asset.name}</p>
        <p className="mt-0.5 text-[11px] text-muted-foreground">neural-network graph</p>
      </div>
      <p className="text-[11px] text-muted-foreground">
        Trains the network with many settings (learning rate, batch size, epochs, each hidden layer&rsquo;s units, each dropout&rsquo;s rate) on the train rows, scores each on the validation rows, and hands on the study with
        the best settings. The test rows are never used. It does not change the graph: apply the best settings in Model Builder&rsquo;s Tune tab. Trials run one after another, the network taking the GPU for itself.
      </p>
      <div className="space-y-1">
        <FieldLabel htmlFor={`${id}-method`}>Search</FieldLabel>
        <select id={`${id}-method`} className={`${hubSelectClass} w-full`} value={config.method} onChange={(e) => update({ ...config, method: e.target.value as TuneNeuralAdapterConfig["method"] })}>
          <option value="tpe">Bayesian (learns where good settings lie)</option>
          <option value="random">Random</option>
        </select>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <div className="space-y-1">
          <FieldLabel htmlFor={`${id}-trials`}>Trials</FieldLabel>
          <Input id={`${id}-trials`} type="number" min={1} max={200} step={1} value={config.trials} onChange={(e) => update({ ...config, trials: Math.max(1, Math.min(200, Math.floor(Number(e.target.value) || 1))) })} className="h-8 text-xs" />
        </div>
        <div className="space-y-1">
          <FieldLabel htmlFor={`${id}-minutes`}>Time limit (minutes)</FieldLabel>
          <Input id={`${id}-minutes`} type="number" min={0} step={1} value={config.timeLimitMinutes ?? ""} placeholder="none" onChange={(e) => update({ ...config, timeLimitMinutes: e.target.value === "" || Number(e.target.value) <= 0 ? undefined : Number(e.target.value) })} className="h-8 text-xs" />
        </div>
      </div>
      <div className="space-y-1">
        <FieldLabel htmlFor={`${id}-metric`}>Score each trial by</FieldLabel>
        <select id={`${id}-metric`} className={`${hubSelectClass} w-full`} value={regression ? "val_loss" : (config.metric ?? "val_loss")} disabled={regression} onChange={(e) => update({ ...config, metric: e.target.value as NonNullable<TuneNeuralAdapterConfig["metric"]> })}>
          <option value="val_loss">Validation loss (lower is better)</option>
          {!regression && <option value="val_accuracy">Validation accuracy (higher is better)</option>}
        </select>
        <p className="text-[10px] text-muted-foreground">The score after the last epoch, on the validation rows.</p>
      </div>
      <div className="space-y-1">
        <FieldLabel htmlFor={`${id}-stop`}>Stop poor trials</FieldLabel>
        <select id={`${id}-stop`} className={`${hubSelectClass} w-full`} value={config.stopPoorTrials ?? "median"} onChange={(e) => update({ ...config, stopPoorTrials: e.target.value as NonNullable<TuneNeuralAdapterConfig["stopPoorTrials"]> })}>
          <option value="median">When below the median of the earlier trials</option>
          <option value="halving">By successive halving (only the best third go on)</option>
          <option value="off">Never</option>
        </select>
        <p className="text-[10px] text-muted-foreground">A trial clearly behind the others is stopped after an epoch or two and its time goes to a new one.</p>
      </div>
      <div className="space-y-1">
        <FieldLabel htmlFor={`${id}-seed`}>Random seed</FieldLabel>
        <Input id={`${id}-seed`} type="number" min={0} step={1} value={config.seed} onChange={(e) => update({ ...config, seed: Math.max(0, Math.floor(Number(e.target.value) || 0)) })} className="h-8 text-xs" />
      </div>
    </>
  );
}

const EVALUATE_PARTITIONS: { value: EvaluateModelAdapterConfig["partition"]; label: string }[] = [
  { value: "train", label: "The train rows (what it learned from)" },
  { value: "val", label: "The validation rows" },
  { value: "test", label: "The test rows (never seen)" },
];

export function EvaluateModelForm({ config, update }: { config: EvaluateModelAdapterConfig; update: (config: EvaluateModelAdapterConfig) => void }) {
  const groupId = useId();
  const chosen = partitionsOf(config);
  const toggle = (value: EvaluateModelAdapterConfig["partition"], on: boolean) => {
    const next = EVALUATE_PARTITIONS.map((p) => p.value).filter((p) => (p === value ? on : chosen.includes(p)));
    // At least one part must stay ticked. `partition` follows the first so a step read by older code still scores something.
    if (next.length === 0) return;
    const headline = (["test", "val", "train"] as const).find((p) => next.includes(p)) ?? "test";
    update({ ...config, partition: headline, partitions: next });
  };
  return (
    <div className="space-y-2">
      <FieldLabel>Score the model on</FieldLabel>
      <div className="space-y-1.5">
        {EVALUATE_PARTITIONS.map(({ value, label }) => (
          <div key={value} className="flex items-center gap-2">
            <Checkbox id={`${groupId}-${value}`} checked={chosen.includes(value)} onCheckedChange={(on) => toggle(value, on === true)} />
            <Label htmlFor={`${groupId}-${value}`} className="text-xs font-normal">
              {label}
            </Label>
          </div>
        ))}
      </div>
      <p className="text-[10px] text-muted-foreground">
        Each one gets its own score. Train against validation shows how far a model overfits; test is rows it never saw. A part the data has no rows for is skipped. The step hands on the test score, else validation, else train.
      </p>
      <div className="space-y-1">
        <FieldLabel htmlFor={`${groupId}-head`}>Output to score (optional)</FieldLabel>
        <Input
          id={`${groupId}-head`}
          value={config.head ?? ""}
          onChange={(e) => update({ ...config, head: e.target.value.trim() || undefined })}
          placeholder="only for a model with several outputs"
          className="h-8 text-xs"
        />
        <p className="text-[10px] text-muted-foreground">A model with several outputs is scored one at a time, by the output&rsquo;s name (the first when this is empty), add a step per output to score them all.</p>
      </div>
      <div className="space-y-1">
        <FieldLabel htmlFor={`${groupId}-input`}>Input column (optional)</FieldLabel>
        <Input
          id={`${groupId}-input`}
          value={config.inputColumn ?? ""}
          onChange={(e) => update({ ...config, inputColumn: e.target.value.trim() || undefined })}
          placeholder="only for a head on a text or picture encoder"
          className="h-8 text-xs"
        />
        <p className="text-[10px] text-muted-foreground">A head tuned on a pretrained encoder reads one text (or one picture, named in <code>media_ref</code>) per row, through that encoder. The model remembers its column; name it here if it does not.</p>
      </div>
      <div className="space-y-1">
        <FieldLabel htmlFor={`${groupId}-target`}>Target column (optional)</FieldLabel>
        <Input
          id={`${groupId}-target`}
          value={config.targetColumn ?? ""}
          onChange={(e) => update({ ...config, targetColumn: e.target.value || undefined })}
          placeholder="only for models that don't record theirs"
          className="h-8 text-xs"
        />
      </div>
      <p className="text-[11px] text-muted-foreground">Connect the trained model and the same Split step&rsquo;s partitions. Rows with no target value are left out and counted.</p>
    </div>
  );
}

export function BatchPredictForm({
  config,
  upstreamDatasetId,
  update,
}: {
  config: BatchPredictAdapterConfig;
  upstreamDatasetId: string | undefined;
  update: (config: BatchPredictAdapterConfig) => void;
}) {
  const id = useId();
  return (
    <>
      <div className="space-y-1">
        <FieldLabel htmlFor={`${id}-head`}>Output to predict (optional)</FieldLabel>
        <Input
          id={`${id}-head`}
          value={config.head ?? ""}
          onChange={(e) => update({ ...config, head: e.target.value.trim() || undefined })}
          placeholder="only for a model with several outputs"
          className="h-8 text-xs"
        />
        <p className="text-[10px] text-muted-foreground">A model with several outputs adds one output&rsquo;s columns per step, named for it (prediction_&lt;output&gt;); the first output when this is empty.</p>
      </div>

      <div className="space-y-1">
        <FieldLabel htmlFor={`${id}-input`}>Input column (optional)</FieldLabel>
        <Input
          id={`${id}-input`}
          value={config.inputColumn ?? ""}
          onChange={(e) => update({ ...config, inputColumn: e.target.value.trim() || undefined })}
          placeholder="only for a head on a text or picture encoder"
          className="h-8 text-xs"
        />
        <p className="text-[10px] text-muted-foreground">A head tuned on a pretrained encoder reads one text (or one picture, named in <code>media_ref</code>) per row, through that encoder. The model remembers its column; name it here if it does not.</p>
      </div>

      <div className="space-y-1">
        <FieldLabel htmlFor={`${id}-batch`}>Rows per batch</FieldLabel>
        <Input
          id={`${id}-batch`}
          type="number"
          min={1}
          max={50000}
          value={config.batchSize ?? 2000}
          onChange={(e) => update({ ...config, batchSize: Math.min(50000, Math.max(1, Math.trunc(Number(e.target.value) || 2000))) })}
          className="h-8 w-32 text-xs"
        />
        <p className="text-[10px] text-muted-foreground">Rows are predicted in batches so a large dataset never has to fit in memory at once, and a cancel stops between batches.</p>
      </div>

      <label className="flex items-center gap-2 text-xs">
        <input type="checkbox" checked={config.includeProbabilities !== false} onChange={(e) => update({ ...config, includeProbabilities: e.target.checked })} />
        Add a probability column for each class
      </label>

      <div className="space-y-2">
        <FieldLabel>A row with a missing or non-numeric feature</FieldLabel>
        <RadioGroup value={config.onBadRows ?? "mark"} onValueChange={(onBadRows) => update({ ...config, onBadRows: onBadRows as "mark" | "fail" })}>
          <div className="flex items-center gap-2">
            <RadioGroupItem value="mark" id={`${id}-mark`} />
            <Label htmlFor={`${id}-mark`} className="text-xs font-normal">
              Keep it without a prediction and mark it
            </Label>
          </div>
          <div className="flex items-center gap-2">
            <RadioGroupItem value="fail" id={`${id}-fail`} />
            <Label htmlFor={`${id}-fail`} className="text-xs font-normal">
              Fail the step
            </Label>
          </div>
        </RadioGroup>
        <p className="text-[10px] text-muted-foreground">A missing value is never treated as zero. Every input row stays in the output, with a row_id and a prediction_status column.</p>
      </div>

      <OutputDatasetSection
        value={config.output}
        onChange={(output) => update({ ...config, output })}
        excludeDatasetIds={upstreamDatasetId ? [upstreamDatasetId] : []}
        defaultNameHint="<input dataset> (predictions)"
      />
    </>
  );
}

/** Saved PrepFlow workflows a fit step can use: their output must trace back to one source through a single chain of steps. */
function fittableWorkflows(projectId: string | undefined) {
  if (!projectId) return [];
  return getProjectAssets(projectId)
    .filter((a) => a.type === "prepFlow" && !!a.metadata?.graph)
    .map((a) => ({ id: a.id, name: a.name, chain: traceLinearChain(a.metadata?.graph) }));
}

export function FitPreprocessingForm({
  config,
  upstreamDatasetId,
  update,
}: {
  config: FitPreprocessingAdapterConfig;
  upstreamDatasetId: string | undefined;
  update: (config: FitPreprocessingAdapterConfig) => void;
}) {
  const id = useId();
  const workflows = fittableWorkflows(config.projectId);
  return (
    <>
      <div className="space-y-1">
        <FieldLabel htmlFor={`${id}-workflow`}>PrepFlow workflow to fit</FieldLabel>
        <select id={`${id}-workflow`} className={`${hubSelectClass} w-full`} value={config.prepFlowAssetId} onChange={(e) => update({ ...config, prepFlowAssetId: e.target.value })}>
          <option value="">Choose a workflow…</option>
          {workflows.map((w) => (
            <option key={w.id} value={w.id} disabled={!w.chain.ok}>
              {w.name}
              {w.chain.ok ? ` · ${w.chain.stepCount} step${w.chain.stepCount === 1 ? "" : "s"}` : `: ${w.chain.reason}, can't be fitted`}
            </option>
          ))}
          {config.prepFlowAssetId && !workflows.some((w) => w.id === config.prepFlowAssetId) && <option value={config.prepFlowAssetId}>Unavailable workflow</option>}
        </select>
        <p className="text-[10px] text-muted-foreground">
          The workflow&rsquo;s steps are fitted on the rows marked &ldquo;train&rdquo; and then applied, unchanged, to the validation and test rows, so held-out data can&rsquo;t leak into
          means, encodings or scaling. Steps that only make sense while training (oversampling) run on the train rows alone. Only a single chain of steps can be fitted.
        </p>
      </div>
      <OutputDatasetSection
        value={config.output}
        onChange={(output) => update({ ...config, output })}
        excludeDatasetIds={upstreamDatasetId ? [upstreamDatasetId] : []}
        defaultNameHint="<input dataset> (preprocessed)"
      />
    </>
  );
}

export function ApplyPreprocessingForm({
  config,
  upstreamDatasetId,
  update,
}: {
  config: ApplyPreprocessingAdapterConfig;
  upstreamDatasetId: string | undefined;
  update: (config: ApplyPreprocessingAdapterConfig) => void;
}) {
  return (
    <>
      <p className="text-xs text-muted-foreground">
        Applies the fitted preprocessing connected to this step&rsquo;s <em>fitted</em> input to the dataset connected to <em>data</em>. It never re-fits, so the model sees features built exactly as
        they were when it was trained. The dataset needs the columns the preprocessing was fitted on.
      </p>
      <OutputDatasetSection
        value={config.output}
        onChange={(output) => update({ ...config, output })}
        excludeDatasetIds={upstreamDatasetId ? [upstreamDatasetId] : []}
        defaultNameHint="<input dataset> (preprocessed)"
      />
    </>
  );
}

export function QualityGateForm({ config, baselineConnected, update }: { config: QualityGateAdapterConfig; baselineConnected: boolean; update: (config: QualityGateAdapterConfig) => void }) {
  const id = useId();
  const setCondition = (index: number, patch: Partial<GateCondition>) => update({ ...config, conditions: config.conditions.map((c, i) => (i === index ? { ...c, ...patch } : c)) });
  const removeCondition = (index: number) => update({ ...config, conditions: config.conditions.filter((_, i) => i !== index) });
  const addCondition = () => update({ ...config, conditions: [...config.conditions, { metric: "accuracy", op: ">=", value: 0.9, against: "threshold" }] });

  return (
    <>
      <p className="text-xs text-muted-foreground">
        Every condition must hold for the gate to approve. A metric that is missing or has no value counts as not met. When the gate rejects, the steps connected to its <em>decision</em> output are
        withheld and the run ends as &ldquo;gated&rdquo; not failed.
      </p>
      <div className="space-y-2">
        {config.conditions.map((condition, index) => {
          const option = metricOptionFor(condition.metric);
          const fraction = option?.fraction ?? false;
          return (
            <div key={index} className="space-y-1.5 rounded-md border border-border bg-card/55 p-2">
              <div className="flex items-center gap-1.5">
                <select
                  aria-label={`Metric ${index + 1}`}
                  className={`${hubSelectClass} min-w-0 flex-1`}
                  value={condition.metric}
                  onChange={(e) => setCondition(index, { metric: e.target.value })}
                >
                  <optgroup label="Classification">
                    {CLASSIFICATION_METRIC_OPTIONS.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label}
                      </option>
                    ))}
                  </optgroup>
                  <optgroup label="Regression">
                    {REGRESSION_METRIC_OPTIONS.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label}
                      </option>
                    ))}
                  </optgroup>
                </select>
                <button type="button" onClick={() => removeCondition(index)} className="rounded px-1.5 text-xs text-muted-foreground hover:bg-muted hover:text-destructive" aria-label={`Remove condition ${index + 1}`}>
                  Remove
                </button>
              </div>
              <div className="flex items-center gap-1.5">
                <select aria-label={`Comparison ${index + 1}`} className={`${hubSelectClass} w-40`} value={condition.against} onChange={(e) => setCondition(index, { against: e.target.value as GateCondition["against"] })}>
                  <option value="threshold">is</option>
                  <option value="baseline" disabled={!baselineConnected && condition.against !== "baseline"}>
                    differs from the baseline by
                  </option>
                </select>
                <select aria-label={`Operator ${index + 1}`} className={`${hubSelectClass} w-16`} value={condition.op} onChange={(e) => setCondition(index, { op: e.target.value as GateOperator })}>
                  <option value=">=">≥</option>
                  <option value=">">&gt;</option>
                  <option value="<=">≤</option>
                  <option value="<">&lt;</option>
                </select>
                <Input
                  aria-label={`Value ${index + 1}`}
                  type="number"
                  step="any"
                  value={Number.isFinite(condition.value) ? condition.value : ""}
                  onChange={(e) => setCondition(index, { value: Number(e.target.value) })}
                  className="h-8 w-24 text-xs"
                />
              </div>
              <p className="text-[10px] text-muted-foreground">
                {option ? `${option.label}: ${option.better} is better.` : "Unknown metric."}
                {fraction ? " Enter a fraction, 0.9 means 90%." : ""}
                {condition.against === "baseline" ? " The value is the change from the baseline (0 = no worse, for a higher-is-better metric)." : ""}
              </p>
            </div>
          );
        })}
        {config.conditions.length === 0 && <p className="text-[11px] text-destructive">Add at least one condition.</p>}
      </div>
      <button type="button" onClick={addCondition} className="rounded-md border border-dashed border-border px-2 py-1.5 text-xs text-muted-foreground hover:bg-muted/50">
        Add a condition
      </button>
      <p id={`${id}-baseline`} className="text-[10px] text-muted-foreground">
        {baselineConnected
          ? "A baseline evaluation is connected. It is only compared when it scored the same rows on the same partition with the same classes; otherwise those conditions are not met."
          : "Connect an earlier model's evaluation to the baseline input to compare against it."}
      </p>
    </>
  );
}

const PACKAGE_TARGET_OPTIONS: { id: PackageTarget; label: string; detail: string }[] = [
  { id: "browserDemo", label: "Browser demo", detail: "One HTML page that loads the model and lets anyone try it. No server needed." },
  { id: "modelFile", label: "Model file", detail: "The trained model as a single .dlway-model.json file." },
];

export function BuildPackageForm({ config, decisionConnected, update }: { config: BuildPackageAdapterConfig; decisionConnected: boolean; update: (config: BuildPackageAdapterConfig) => void }) {
  const id = useId();
  const toggle = (target: PackageTarget, checked: boolean) => {
    const targets = PACKAGE_TARGET_OPTIONS.map((o) => o.id).filter((t) => (t === target ? checked : config.targets.includes(t)));
    update({ ...config, targets });
  };
  return (
    <>
      <div className="space-y-2">
        <FieldLabel>Package</FieldLabel>
        {PACKAGE_TARGET_OPTIONS.map((option) => (
          <label key={option.id} className="flex items-start gap-2 text-xs">
            <input type="checkbox" className="mt-0.5" checked={config.targets.includes(option.id)} onChange={(e) => toggle(option.id, e.target.checked)} />
            <span>
              {option.label}
              <span className="block text-[10px] text-muted-foreground">{option.detail}</span>
            </span>
          </label>
        ))}
        {config.targets.length === 0 && <p className="text-[11px] text-destructive">Pick at least one thing to package.</p>}
      </div>

      <div className="space-y-1">
        <FieldLabel htmlFor={`${id}-name`}>Package name (optional)</FieldLabel>
        <Input id={`${id}-name`} value={config.packageName ?? ""} onChange={(e) => update({ ...config, packageName: e.target.value || undefined })} placeholder="the model's own name" className="h-8 text-xs" />
      </div>

      <label className="flex items-start gap-2 text-xs">
        <input type="checkbox" className="mt-0.5" checked={config.smokeCheck} onChange={(e) => update({ ...config, smokeCheck: e.target.checked })} />
        <span>
          Smoke-check the model first
          <span className="block text-[10px] text-muted-foreground">
            Runs the model once on a placeholder input and refuses to build a package it can&rsquo;t answer, or that answers with the wrong number of scores. It checks the output&rsquo;s shape, not its accuracy.
            Only models that take table columns can be checked here.
          </span>
        </span>
      </label>

      <p className="text-[11px] text-muted-foreground">
        {decisionConnected
          ? "A quality gate is connected: the package is only built if the gate approved this model."
          : "Connect a Quality Gate's decision to build only models that pass it. Without one, any connected model is packaged."}
      </p>
      <p className="text-[10px] text-muted-foreground">The result is a ready-to-use file set in Deployment &rarr; Pipeline packages. It is not a running endpoint.</p>
    </>
  );
}

function numberField(raw: string, fallback: number): number {
  const value = Number(raw);
  return Number.isFinite(value) ? value : fallback;
}

export function FineTuneModelForm({ config, update }: { config: FineTuneModelAdapterConfig; update: (config: FineTuneModelAdapterConfig) => void }) {
  const id = useId();
  const [recipeName, setRecipeName] = useState("");
  const [saved, setSaved] = useState<string | null>(null);

  const saveRecipe = () => {
    const recipe = saveFineTuneRecipe(config.projectId, recipeName, {
      epochs: config.epochs,
      batchSize: config.batchSize,
      learningRate: config.learningRate,
      trainableLayers: config.trainableLayers,
      targetColumn: config.targetColumn,
    });
    if (!recipe) return;
    update({ ...config, recipeAssetId: recipe.id });
    setSaved(recipe.name);
    setRecipeName("");
  };
  const recipeName0 = config.recipeAssetId ? getAsset(config.recipeAssetId, config.projectId)?.name : undefined;

  return (
    <>
      <p className="text-xs text-muted-foreground">
        Continues training the model connected to <em>model</em> on the rows marked &ldquo;train&rdquo; in the partitions connected to <em>data</em>. The &ldquo;val&rdquo; rows, if any, are used
        to watch progress. The result is a <strong>new</strong> model, the model you started from is never changed. Only tabular models can be fine-tuned here.
      </p>

      <div className="grid grid-cols-2 gap-2">
        <div className="space-y-1">
          <FieldLabel htmlFor={`${id}-epochs`}>Epochs</FieldLabel>
          <Input id={`${id}-epochs`} type="number" min={1} max={1000} value={config.epochs} onChange={(e) => update({ ...config, epochs: Math.max(1, Math.min(1000, Math.trunc(numberField(e.target.value, config.epochs)))) })} className="h-8 text-xs" />
        </div>
        <div className="space-y-1">
          <FieldLabel htmlFor={`${id}-batch`}>Batch size</FieldLabel>
          <Input id={`${id}-batch`} type="number" min={1} max={4096} value={config.batchSize} onChange={(e) => update({ ...config, batchSize: Math.max(1, Math.min(4096, Math.trunc(numberField(e.target.value, config.batchSize)))) })} className="h-8 text-xs" />
        </div>
        <div className="space-y-1">
          <FieldLabel htmlFor={`${id}-lr`}>Learning rate</FieldLabel>
          <Input id={`${id}-lr`} type="number" step="any" min={0} max={1} value={config.learningRate} onChange={(e) => update({ ...config, learningRate: numberField(e.target.value, config.learningRate) })} className="h-8 text-xs" />
        </div>
        <div className="space-y-1">
          <FieldLabel htmlFor={`${id}-layers`}>Trainable layers</FieldLabel>
          <Input id={`${id}-layers`} type="number" min={0} max={100} value={config.trainableLayers} onChange={(e) => update({ ...config, trainableLayers: Math.max(0, Math.min(100, Math.trunc(numberField(e.target.value, config.trainableLayers)))) })} className="h-8 text-xs" />
        </div>
      </div>
      <p className="text-[10px] text-muted-foreground">
        Trainable layers: 0 trains every layer. A number N trains only the last N layers and freezes the rest (transfer learning). A smaller learning rate than the original training is usual.
      </p>

      <div className="space-y-1">
        <FieldLabel htmlFor={`${id}-target`}>Target column (optional)</FieldLabel>
        <Input id={`${id}-target`} value={config.targetColumn ?? ""} onChange={(e) => update({ ...config, targetColumn: e.target.value || undefined })} placeholder="the column the model already predicts" className="h-8 text-xs" />
      </div>
      <div className="space-y-1">
        <FieldLabel htmlFor={`${id}-name`}>New model name (optional)</FieldLabel>
        <Input id={`${id}-name`} value={config.modelName ?? ""} onChange={(e) => update({ ...config, modelName: e.target.value || undefined })} placeholder="<model> (fine-tuned)" className="h-8 text-xs" />
      </div>

      <div className="space-y-1.5 rounded-md border border-border bg-card/55 p-2.5">
        <FieldLabel>Save these settings as a recipe</FieldLabel>
        <p className="text-[10px] text-muted-foreground">
          {recipeName0 ? `Made from the recipe "${recipeName0}". ` : ""}A recipe keeps the epochs, batch size, learning rate and trainable layers so any pipeline can start from them. It does not pin a model or a dataset.
        </p>
        <div className="flex items-center gap-1.5">
          <Input aria-label="Recipe name" value={recipeName} onChange={(e) => { setRecipeName(e.target.value); setSaved(null); }} placeholder="Recipe name" className="h-8 flex-1 text-xs" />
          <button type="button" onClick={saveRecipe} disabled={!recipeName.trim()} className="rounded-md border border-border px-2 py-1 text-xs hover:bg-muted disabled:opacity-50">
            Save recipe
          </button>
        </div>
        {saved && <p className="text-[10px] text-hub-success">Saved &ldquo;{saved}&rdquo; find it under Existing work.</p>}
      </div>
    </>
  );
}

export function ExportFineTuneScriptForm({
  config,
  upstreamDatasetId,
  update,
}: {
  config: ExportFineTuneScriptAdapterConfig;
  upstreamDatasetId: string | undefined;
  update: (config: ExportFineTuneScriptAdapterConfig) => void;
}) {
  const id = useId();
  const columns = useDatasetColumns(upstreamDatasetId);
  const listId = useId();
  const needsLabel = !isCausalLM(config.task);
  const num = (raw: string, current: number) => (Number.isFinite(Number(raw)) ? Number(raw) : current);

  return (
    <>
      <p className="rounded-md border border-border bg-card/55 p-2.5 text-xs text-muted-foreground">
        <strong className="text-foreground">Export: DLWAY does not run this.</strong> A transformer can&rsquo;t be trained in the browser, so this step writes a Python fine-tuning script (transformers + PEFT/LoRA), the
        dataset it reads, a requirements file and a README. Download them from the run details and run them yourself.
      </p>

      <div className="space-y-1">
        <FieldLabel htmlFor={`${id}-model`}>Hugging Face model id</FieldLabel>
        <Input id={`${id}-model`} value={config.hfModelId} onChange={(e) => update({ ...config, hfModelId: e.target.value })} placeholder="distilbert-base-uncased" className="h-8 text-xs" />
      </div>
      <div className="space-y-1">
        <FieldLabel htmlFor={`${id}-task`}>Task</FieldLabel>
        <select id={`${id}-task`} className={`${hubSelectClass} w-full`} value={config.task} onChange={(e) => update({ ...config, task: e.target.value })}>
          {HF_TASK_OPTIONS.map((t) => (
            <option key={t.value} value={t.value}>
              {t.label}
            </option>
          ))}
        </select>
      </div>

      <div className="space-y-1">
        <FieldLabel htmlFor={`${id}-text`}>Text column</FieldLabel>
        <Input id={`${id}-text`} list={listId} value={config.textColumn} onChange={(e) => update({ ...config, textColumn: e.target.value })} placeholder="the column that holds the text" className="h-8 text-xs" />
        <datalist id={listId}>
          {columns.map((c) => (
            <option key={c} value={c} />
          ))}
        </datalist>
      </div>
      {needsLabel && (
        <div className="space-y-1">
          <FieldLabel htmlFor={`${id}-label`}>Label column</FieldLabel>
          <Input id={`${id}-label`} list={listId} value={config.labelColumn ?? ""} onChange={(e) => update({ ...config, labelColumn: e.target.value || undefined })} placeholder="the class to predict" className="h-8 text-xs" />
        </div>
      )}

      <div className="grid grid-cols-3 gap-2">
        <div className="space-y-1">
          <FieldLabel htmlFor={`${id}-epochs`}>Epochs</FieldLabel>
          <Input id={`${id}-epochs`} type="number" min={1} value={config.epochs} onChange={(e) => update({ ...config, epochs: Math.max(1, Math.trunc(num(e.target.value, config.epochs))) })} className="h-8 text-xs" />
        </div>
        <div className="space-y-1">
          <FieldLabel htmlFor={`${id}-batch`}>Batch size</FieldLabel>
          <Input id={`${id}-batch`} type="number" min={1} value={config.batchSize} onChange={(e) => update({ ...config, batchSize: Math.max(1, Math.trunc(num(e.target.value, config.batchSize))) })} className="h-8 text-xs" />
        </div>
        <div className="space-y-1">
          <FieldLabel htmlFor={`${id}-lr`}>Learning rate</FieldLabel>
          <Input id={`${id}-lr`} type="number" step="any" min={0} value={config.learningRate} onChange={(e) => update({ ...config, learningRate: num(e.target.value, config.learningRate) })} className="h-8 text-xs" />
        </div>
        <div className="space-y-1">
          <FieldLabel htmlFor={`${id}-r`}>LoRA rank</FieldLabel>
          <Input id={`${id}-r`} type="number" min={1} value={config.loraR} onChange={(e) => update({ ...config, loraR: Math.max(1, Math.trunc(num(e.target.value, config.loraR))) })} className="h-8 text-xs" />
        </div>
        <div className="space-y-1">
          <FieldLabel htmlFor={`${id}-alpha`}>LoRA alpha</FieldLabel>
          <Input id={`${id}-alpha`} type="number" min={1} value={config.loraAlpha} onChange={(e) => update({ ...config, loraAlpha: Math.max(1, Math.trunc(num(e.target.value, config.loraAlpha))) })} className="h-8 text-xs" />
        </div>
        <div className="space-y-1">
          <FieldLabel htmlFor={`${id}-dropout`}>LoRA dropout</FieldLabel>
          <Input id={`${id}-dropout`} type="number" step="any" min={0} max={0.9} value={config.loraDropout} onChange={(e) => update({ ...config, loraDropout: Math.min(0.9, Math.max(0, num(e.target.value, config.loraDropout))) })} className="h-8 text-xs" />
        </div>
      </div>

      <div className="space-y-1">
        <FieldLabel htmlFor={`${id}-out`}>Output folder name (optional)</FieldLabel>
        <Input id={`${id}-out`} value={config.outputName ?? ""} onChange={(e) => update({ ...config, outputName: e.target.value || undefined })} placeholder="finetuned-model" className="h-8 text-xs" />
      </div>
    </>
  );
}
