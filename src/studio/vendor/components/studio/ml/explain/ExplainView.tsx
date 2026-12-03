"use client";
// Explain: why a model gives the answers it does. Pick a model of this project and run SHAP (what each feature pushed each prediction by) or
// permutation importance (how much the score falls when a feature is shuffled). The result is kept with the project, so it is here the next time, and
// the "Feature impact" table it fills is offered to dashboards.
//
// Rows come from the dataset open in Model Builder: the rows the model did not train on are explained, and its train rows stand for the data.

import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { useShallow } from "zustand/react/shallow";
import { getAsset, subscribeProject } from "@/lib/project-store";
import { selectJobsForProject, useJobStore } from "@/lib/jobs/jobStore";
import { awaitJob, cancelJobById } from "@/lib/jobs/enqueueAndAwait";
import { enqueueLiveJob } from "@/lib/jobs/liveWork";
import { describeSetup, explainModel, listExplainableModels, permutationOfModel, type ExplainData, type ExplainPart, type ExplainSetup, type ExplainableModel } from "@/lib/ml/explain/run";
import { loadExplanation, saveExplanation } from "@/lib/ml/explain/record";
import { explanationAssetId, summaryOf } from "@/lib/ml/explain/summary";
import { SHAP_PRESETS, type ExplainedRow, type PermutationResult, type ShapExplanation, type ShapPreset } from "@/lib/ml/explain/types";
import { indexOfSource, knowsItsRows, presetOf, withExtraRows } from "@/lib/ml/explain/oneRow";
import { rankFeatures } from "@/lib/ml/explain/plotData";
import { HubButton, ProgressBar, Segmented } from "../../datahub/ui/hub";
import { Beeswarm, DependencePlot, PermutationBars, SummaryBars, Waterfall } from "./plots";
import { KernelShapPanel } from "./KernelShapPanel";
import { LocalPanel } from "./LocalPanel";
import { ImageExplainPanel } from "./ImageExplainPanel";
import { RegionsPanel } from "./RegionsPanel";
import { WordsPanel } from "./WordsPanel";

type View = "summary" | "beeswarm" | "dependence" | "row";

const METHOD_TEXT: Record<ShapExplanation["method"], string> = {
  "tree-shap": "Tree SHAP, exact for this model",
  linear: "Linear SHAP, exact for this model",
  "naive-bayes": "Naive Bayes SHAP, exact for this model",
  adaboost: "AdaBoost SHAP, exact for this model",
  "kernel-shap": "Kernel SHAP, an estimate that improves with the Detail setting",
  "expected-gradients": "Expected gradients, an estimate from the network's own gradients that improves with the Detail setting",
  "python-shap": "The Python shap library, run on the connected kernel",
};

const PART_TEXT: Record<ExplainPart, string> = { test: "test", val: "validation", train: "train" };

interface Running {
  kind: "shap" | "permutation" | "row";
  done: number;
  total: number;
}

const selectClass = "h-7 w-full min-w-0 rounded-md border border-input bg-background px-2 text-xs";
const labelClass = "flex min-w-0 flex-col gap-1 text-[10.5px] uppercase tracking-wide text-muted-foreground";

export function ExplainView({ projectId, dataset, active = true }: { projectId: string; dataset: ExplainData & { name?: string } | null; active?: boolean }) {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!active) return;
    return subscribeProject(() => setTick((t) => t + 1));
  }, [active]);
  const models: ExplainableModel[] = useMemo(() => {
    void tick;
    return active ? listExplainableModels(projectId) : [];
  }, [active, projectId, tick]);

  const [chosen, setChosen] = useState<string>("");
  const modelId = models.some((m) => m.id === chosen) ? chosen : (models[0]?.id ?? "");
  const model = models.find((m) => m.id === modelId) ?? null;

  const [part, setPart] = useState<ExplainPart | "">("");
  const [preset, setPreset] = useState<ShapPreset>("quick");
  const [positive, setPositive] = useState("");
  const [groupOneHot, setGroupOneHot] = useState(true);
  const [neuralMethod, setNeuralMethod] = useState<"gradients" | "kernel">("gradients");
  const [setup, setSetup] = useState<ExplainSetup | null>(null);
  const [setupError, setSetupError] = useState<string | null>(null);
  // Explaining is a job in the job centre: it goes on if this screen is left. This screen finds its own job again from the job store.
  const activeJob = useJobStore(
    useShallow((s) => selectJobsForProject(s, projectId).find((j) => j.kind === "explain" && (j.state === "running" || j.state === "queued") && (j.input as { modelId?: string } | undefined)?.modelId === modelId) ?? null),
  );
  const running: Running | null = activeJob ? { kind: (activeJob.input as { what?: string }).what === "permutation" ? "permutation" : (activeJob.input as { what?: string }).what === "row" ? "row" : "shap", done: activeJob.progress.done, total: activeJob.progress.total ?? 0 } : null;
  // The rows explained on request, beside the sample the explanation was made on.
  const [extraRows, setExtraRows] = useState<ExplainedRow[]>([]);
  const [rowNumber, setRowNumber] = useState<number | null>(null);
  // An explanation worked out by the Python shap library on a kernel is shown here but not kept with the project.
  const [fromKernel, setFromKernel] = useState<string | null>(null);

  const [shap, setShap] = useState<ShapExplanation | null>(null);
  const [permutation, setPermutation] = useState<PermutationResult | null>(null);
  const [view, setView] = useState<View>("summary");
  const [featureIndex, setFeatureIndex] = useState(0);
  const [rowIndex, setRowIndex] = useState(0);
  const [error, setError] = useState<string | null>(null);

  // What the person can choose depends on the model and the open dataset.
  useEffect(() => {
    let live = true;
    // A head on a text or a picture encoder is explained one input at a time (WordsPanel, RegionsPanel), and a picture model by where it looks: none works on the rows of a table.
    if (!active || !modelId || !dataset || model?.kind === "images" || model?.kind === "text-head" || model?.kind === "picture-head") {
      queueMicrotask(() => live && setSetup(null));
      return () => {
        live = false;
      };
    }
    describeSetup({ projectId, modelAssetId: modelId, data: dataset, part: part || undefined, neuralMethod }).then(
      (next) => {
        if (!live) return;
        setSetup(next);
        setSetupError(null);
      },
      (err) => {
        if (!live) return;
        setSetup(null);
        setSetupError(err instanceof Error ? err.message : String(err));
      },
    );
    return () => {
      live = false;
    };
  }, [active, projectId, modelId, model?.kind, dataset, part, neuralMethod]);

  // The explanation kept with the model, when it has one. It is read again when a job saves a new one.
  const savedHash = useMemo(() => {
    void tick;
    return summaryOf(getAsset(explanationAssetId(modelId), projectId))?.hash ?? "";
  }, [modelId, projectId, tick]);
  useEffect(() => {
    let live = true;
    if (!active || !modelId) return;
    void loadExplanation(projectId, getAsset(explanationAssetId(modelId), projectId)).then((file) => {
      if (!live) return;
      setShap(file?.shap ?? null);
      setPermutation(file?.permutation ?? null);
      setFeatureIndex(0);
      setRowIndex(0);
      setRowNumber(null);
      setExtraRows([]);
      setFromKernel(null);
      setError(null);
    });
    return () => {
      live = false;
    };
  }, [active, projectId, modelId, savedHash]);

  // A setting the model cannot take (K-nearest neighbours on very many rows, Thorough) is replaced by Standard.
  const usedPreset: ShapPreset = setup?.presetBlocks[preset] ? "standard" : preset;

  const run = useCallback(
    (kind: "shap" | "permutation", rowAt?: number) => {
      if (!model || !dataset) return;
      setError(null);
      // A row asked for later is compared against the background rows the explanation was made with.
      const sameAs = rowAt !== undefined && shap ? shap : null;
      const base = {
        projectId,
        modelAssetId: model.id,
        data: dataset,
        part: part || undefined,
        preset: sameAs ? presetOf(sameAs, usedPreset) : usedPreset,
        positiveClass: (sameAs?.target.positiveClass ?? positive) || undefined,
        seed: sameAs?.settings.seed,
        groupOneHot,
        neuralMethod,
      };
      const what = rowAt !== undefined ? "row" : kind;
      const job = enqueueLiveJob({
        projectId,
        kind: "explain",
        title: rowAt !== undefined ? `Explain row ${rowAt + 1} · ${model.name}` : kind === "shap" ? `Explain · ${model.name}` : `Permutation importance · ${model.name}`,
        input: { modelId: model.id, what },
        run: async (ctx) => {
          const onProgress = (done: number, total: number) => ctx.report({ unit: "rows", done, total, pct: total > 0 ? (done / total) * 100 : undefined, stage: kind === "permutation" ? "Shuffling features" : "Explaining rows" });
          ctx.report({ unit: "rows", done: 0, stage: "Getting the rows ready…" });
          const job = { ...base, signal: ctx.signal, onProgress };
          if (rowAt !== undefined) {
            const out = await explainModel({ ...job, rowsAt: [rowAt] });
            setExtraRows((rows) => [...rows.filter((r) => r.source !== rowAt), ...out.explanation.rows]);
            return { row: rowAt };
          }
          if (kind === "shap") {
            const out = await explainModel(job);
            setShap(out.explanation);
            setFromKernel(null);
            setExtraRows([]);
            setFeatureIndex(0);
            setRowIndex(0);
            setRowNumber(null);
            setView((v) => (v === "dependence" || v === "row" || v === "beeswarm" ? v : "summary"));
            const saved = await saveExplanation(projectId, { model: { id: model.id, name: model.name }, shap: out.explanation });
            toast.success("Explained the model.", { description: "Kept with the project. The Feature impact table is available to dashboards." });
            return { explanationAssetId: saved?.id ?? explanationAssetId(model.id) };
          }
          const out = await permutationOfModel(job);
          setPermutation(out.result);
          const saved = await saveExplanation(projectId, { model: { id: model.id, name: model.name }, permutation: out.result });
          toast.success("Measured the importance of each feature.", { description: "Kept with the project. The Feature impact table is available to dashboards." });
          return { explanationAssetId: saved?.id ?? explanationAssetId(model.id) };
        },
      });
      void awaitJob(job.id).then((finished) => {
        if (finished.state === "cancelled") setError("Stopped.");
        else if (finished.state === "failed") setError(finished.error?.message ?? "The explanation failed.");
      });
    },
    [dataset, groupOneHot, model, neuralMethod, part, positive, projectId, shap, usedPreset],
  );

  const saved = useMemo(() => {
    void tick;
    return summaryOf(getAsset(explanationAssetId(modelId), projectId));
  }, [modelId, projectId, tick]);

  // A model that reads pictures is explained by where it looks, not by SHAP over feature columns.
  if (model?.kind === "images") return <ImageExplainPanel projectId={projectId} models={models} model={model} onChooseModel={setChosen} dataset={dataset} />;

  if (model?.kind === "text-head" || model?.kind === "picture-head") {
    return (
      <div className="space-y-4">
        <label className={`${labelClass} w-56`}>
          Model
          <select className={selectClass} value={modelId} onChange={(e) => setChosen(e.target.value)} aria-label="Model to explain">
            {models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name} · {m.algorithm}
              </option>
            ))}
          </select>
        </label>
        {model.kind === "text-head" ? <WordsPanel key={modelId} projectId={projectId} modelId={modelId} dataset={dataset} /> : <RegionsPanel key={modelId} projectId={projectId} modelId={modelId} dataset={dataset} />}
      </div>
    );
  }

  if (models.length === 0) {
    return (
      <p className="rounded-md border border-dashed p-4 text-xs text-muted-foreground">
        There is no model to explain yet. Train one in <strong>Model Builder</strong> (a classical model, a neural network on a table of numbers, or a model that reads pictures) or tune a head on a text or picture encoder in <strong>Fine-Tune</strong>. It is kept in this project and appears here.
      </p>
    );
  }

  // The row view: the explained rows, and rows asked for since. A row is found by where it sits among the rows it was drawn from.
  const combined = shap ? withExtraRows(shap, extraRows) : null;
  const rowsKnown = !!shap && knowsItsRows(shap);
  const rowTotal = setup?.rowsAvailable ?? shap?.settings.rowsExplained ?? 0;
  const chosenRow = rowNumber ?? (shap?.rows[0]?.source ?? 0);
  const chosenAt = combined ? indexOfSource(combined, chosenRow) : -1;
  const chosenInSample = chosenAt >= 0;
  const ranked = shap ? rankFeatures(shap) : [];
  const classes = setup?.classNames ?? model?.classNames ?? [];
  const blocked = !dataset ? "Choose a dataset above: its rows are what the model is explained on." : setup?.missingColumns.length ? `The open dataset has no ${setup.missingColumns.map((c) => `"${c}"`).join(", ")} column${setup.missingColumns.length > 1 ? "s" : ""}, which this model uses. Choose the dataset it was trained on.` : setupError;
  const partCounts = setup?.rows.counts;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-x-4 gap-y-2.5">
        <label className={`${labelClass} w-56`}>
          Model
          <select className={selectClass} value={modelId} onChange={(e) => setChosen(e.target.value)} aria-label="Model to explain">
            {models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name} · {m.algorithm}
              </option>
            ))}
          </select>
        </label>
        <label className={`${labelClass} w-44`}>
          Explain rows from
          <select className={selectClass} value={part || setup?.rows.part || "test"} onChange={(e) => setPart(e.target.value as ExplainPart)} aria-label="Rows to explain">
            {(["test", "val", "train"] as const).map((p) => (
              <option key={p} value={p} disabled={!!partCounts && partCounts[p] === 0}>
                {PART_TEXT[p]} rows{partCounts ? ` (${partCounts[p]})` : ""}
              </option>
            ))}
          </select>
        </label>
        {setup && !setup.regression && classes.length >= 2 && (
          <label className={`${labelClass} w-36`}>
            Explain the chance of
            <select className={selectClass} value={positive || setup.defaultClass} onChange={(e) => setPositive(e.target.value)} aria-label="Class to explain">
              {classes.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </label>
        )}
        {model?.kind === "neural" && (
          <label className={`${labelClass} w-44`}>
            SHAP method
            <select className={selectClass} value={neuralMethod} onChange={(e) => setNeuralMethod(e.target.value as "gradients" | "kernel")} aria-label="How to find a network's SHAP values">
              <option value="gradients">Gradients (fast)</option>
              <option value="kernel">Kernel SHAP (any network)</option>
            </select>
          </label>
        )}
        <div className={labelClass}>
          Detail
          <Segmented<ShapPreset>
            size="sm"
            value={usedPreset}
            onChange={setPreset}
            options={(Object.keys(SHAP_PRESETS) as ShapPreset[]).map((p) => ({
              value: p,
              label: SHAP_PRESETS[p].label,
              disabled: !!setup?.presetBlocks[p],
              title: setup?.presetBlocks[p] ?? `${SHAP_PRESETS[p].rows} rows explained against ${SHAP_PRESETS[p].background} background rows`,
            }))}
          />
        </div>
        {setup && setup.groups.length > 0 && (
          <label className="flex max-w-[16rem] items-start gap-2 pb-1 text-xs">
            <input type="checkbox" className="mt-0.5" checked={groupOneHot} onChange={(e) => setGroupOneHot(e.target.checked)} />
            <span>
              Show {setup.groups.map((g) => g.name).join(", ")} as one feature each
              <span className="block text-[10.5px] text-muted-foreground">Their columns look like one encoded column.</span>
            </span>
          </label>
        )}
        <div className="flex flex-wrap gap-2">
          <HubButton variant="gradient" size="sm" disabled={!!blocked || !!running || !setup} busy={running?.kind === "shap"} onClick={() => run("shap")}>
            Explain with SHAP
          </HubButton>
          <HubButton variant="outline" size="sm" disabled={!!blocked || !!running || !setup} busy={running?.kind === "permutation"} onClick={() => run("permutation")}>
            Permutation importance
          </HubButton>
          {running && activeJob && (
            <HubButton variant="danger" size="sm" onClick={() => cancelJobById(activeJob.id)}>
              Stop
            </HubButton>
          )}
        </div>
      </div>
      <KernelShapPanel
        projectId={projectId}
        preset={usedPreset}
        onExplained={(explanation, label) => {
          setShap(explanation);
          setFromKernel(label);
          setExtraRows([]);
          setFeatureIndex(0);
          setRowIndex(0);
          setRowNumber(null);
          setView("summary");
        }}
      />
      {running && (
        <div aria-live="polite" className="space-y-1">
          <ProgressBar pct={running.total > 0 ? (running.done / running.total) * 100 : 3} />
          <p className="text-[10.5px] text-muted-foreground">
            {running.kind === "permutation" ? "Shuffling" : "Explaining"} {running.total > 0 ? `${running.done} of ${running.total}` : "…"}. It runs in the job centre, so you can leave this screen.
          </p>
        </div>
      )}
      {!blocked && !running && setup && (
        <p className="max-w-3xl text-[10.5px] leading-snug text-muted-foreground" data-testid="explain-estimate">
          {setup.estimates[usedPreset].text}
          {setup.estimates[usedPreset].predictions !== null && setup.estimates[usedPreset].seconds > 120 ? " Choose a smaller Detail setting to finish sooner." : ""}
          {setup.presetBlocks.thorough && usedPreset !== "thorough" ? ` Thorough is off: ${setup.presetBlocks.thorough}` : ""}
        </p>
      )}
      {blocked && !running && <p className="text-[11px] text-hub-warn">{blocked}</p>}
      {error && (
        <p role="alert" className="text-[11px] text-hub-danger">
          {error}
        </p>
      )}
      {setup?.rows.trainedOn && !blocked && (
        <p className="text-[10.5px] text-muted-foreground">Nothing was held out of this model&apos;s data, so its own train rows are explained. Importance measured on rows a model learned from flatters it.</p>
      )}

      <div className="min-w-0 max-w-4xl space-y-4">
        {!shap && !permutation && !running && (
          <p className="rounded-md border border-dashed p-4 text-xs text-muted-foreground">
            <strong>SHAP</strong> shows, for each row, how far each feature moved the answer from the average one. <strong>Permutation importance</strong> shuffles one feature at a time and shows how much the model&apos;s score falls: a feature
            whose shuffling changes nothing is not being used. Run either above.
          </p>
        )}

        {shap && (
          <section aria-label="SHAP" className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <Segmented<View>
                size="sm"
                value={view}
                onChange={setView}
                options={[
                  { value: "summary", label: "Importance" },
                  { value: "beeswarm", label: "Every row" },
                  { value: "dependence", label: "One feature" },
                  { value: "row", label: "One row" },
                ]}
              />
              {view === "dependence" && (
                <select className={`${selectClass} !w-auto`} value={featureIndex} onChange={(e) => setFeatureIndex(Number(e.target.value))} aria-label="Feature">
                  {ranked.map((r) => (
                    <option key={r.feature} value={r.index}>
                      {r.feature}
                    </option>
                  ))}
                </select>
              )}
              {view === "row" && !rowsKnown && (
                <label className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                  Row
                  <input type="number" min={1} max={shap.rows.length} value={rowIndex + 1} onChange={(e) => setRowIndex(Math.max(0, Math.min(shap.rows.length - 1, Number(e.target.value) - 1 || 0)))} className="h-7 w-16 rounded-md border border-input bg-background px-2 text-xs" aria-label="Row number" />
                  of {shap.rows.length}
                </label>
              )}
              {view === "row" && rowsKnown && (
                <>
                  <label className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                    Row
                    <input
                      type="number"
                      min={1}
                      max={Math.max(1, rowTotal)}
                      value={chosenRow + 1}
                      onChange={(e) => setRowNumber(Math.max(0, Math.min(Math.max(0, rowTotal - 1), Math.floor(Number(e.target.value) || 1) - 1)))}
                      className="h-7 w-20 rounded-md border border-input bg-background px-2 text-xs"
                      aria-label="Row number"
                    />
                    of {rowTotal.toLocaleString()} {PART_TEXT[part || setup?.rows.part || "test"]} rows
                  </label>
                  <label className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                    or an explained row
                    <select className={`${selectClass} !w-auto`} value={chosenInSample ? chosenRow : ""} onChange={(e) => e.target.value !== "" && setRowNumber(Number(e.target.value))} aria-label="Explained row">
                      <option value="">{chosenInSample ? "" : "pick one"}</option>
                      {combined!.rows.map((r) => (
                        <option key={r.source} value={r.source}>
                          {(r.source ?? 0) + 1}
                          {extraRows.some((x) => x.source === r.source) ? " (asked for)" : ""}
                        </option>
                      ))}
                    </select>
                  </label>
                </>
              )}
            </div>
            {view === "summary" && <SummaryBars explanation={shap} />}
            {view === "beeswarm" && <Beeswarm explanation={shap} />}
            {view === "dependence" && <DependencePlot explanation={shap} featureIndex={Math.min(featureIndex, shap.features.length - 1)} />}
            {view === "row" && !rowsKnown && <Waterfall explanation={shap} rowIndex={rowIndex} />}
            {view === "row" && rowsKnown && chosenInSample && <Waterfall explanation={combined!} rowIndex={chosenAt} />}
            {view === "row" && rowsKnown && model?.kind === "classical" && dataset && !blocked && (
              <LocalPanel key={`${modelId}-${chosenRow}`} projectId={projectId} modelAssetId={modelId} data={dataset} part={part || undefined} positiveClass={(shap.target.positiveClass ?? positive) || undefined} rowAt={chosenRow} regression={!!setup?.regression} />
            )}
            {view === "row" && rowsKnown && !chosenInSample && (
              <div className="flex flex-wrap items-center gap-3 rounded-md border border-dashed p-3 text-xs text-muted-foreground" data-testid="row-not-explained">
                <span>
                  Row {chosenRow + 1} was not among the {shap.settings.rowsExplained.toLocaleString()} rows explained. It can be worked out now, against the same {shap.settings.backgroundRows} background rows.
                </span>
                <HubButton variant="outline" size="sm" disabled={!!running || !!blocked} busy={running?.kind === "row"} onClick={() => run("shap", chosenRow)}>
                  Explain row {chosenRow + 1}
                </HubButton>
              </div>
            )}
            <p className="text-[10.5px] leading-snug text-muted-foreground">
              {METHOD_TEXT[shap.method]}. {shap.settings.rowsExplained} rows against {shap.settings.backgroundRows} background rows. Values are changes in {shap.target.label}; the average prediction is {Number(shap.baseValue.toPrecision(3))}. Orange pushes
              it up, blue pushes it down.
              {shap.settings.gap !== undefined && ` The estimate was off by ${Number(shap.settings.gap.toPrecision(2))} on average before it was made to add up; a higher Detail setting shrinks that.`}
              {shap.settings.note && ` ${shap.settings.note}`}
            </p>
          </section>
        )}

        {permutation && (
          <section aria-label="Permutation importance" className="space-y-2">
            <h3 className="text-xs font-semibold">How much the {permutation.metric} falls when a feature is shuffled</h3>
            <PermutationBars result={permutation} />
            <p className="text-[10.5px] leading-snug text-muted-foreground">
              Score before shuffling: {Number(permutation.baseline.toPrecision(4))} {permutation.metric} on {permutation.settings.rows} rows, each feature shuffled {permutation.settings.repeats} times (the bar is the mean, the line one standard deviation). A bar at
              zero means the model does not use that feature; a negative one means shuffling it did not hurt.
            </p>
          </section>
        )}

        {fromKernel && <p className="text-[10.5px] text-muted-foreground">These values are from the Python shap library on the kernel, for {fromKernel}. They are shown here and are not kept with the project.</p>}
        {saved && !fromKernel && (shap || permutation) && <p className="text-[10.5px] text-muted-foreground">Kept with this project. Dashboards can draw it from the <strong>Feature impact</strong> table.</p>}
      </div>
    </div>
  );
}
