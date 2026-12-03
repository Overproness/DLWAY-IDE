"use client";
// Errors: where a model fails. Pick an evaluation of a model of this project and see its confusion pairs, the rows it got wrong with the most
// confidence, whether its confidence can be trusted, the subgroups where it errs significantly more, and how it differs from another model on the
// same rows. Every count opens the rows behind it.
//
// The analysis is worked out once per evaluation (a job in the job centre) from the per-row predictions the evaluation kept, and kept with the
// evaluation. Row values and failure slices need the dataset the model was evaluated on; with another dataset open they are left out, and the view says so.

import { useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { useShallow } from "zustand/react/shallow";
import { getAsset, getProjectAssets, subscribeProject, upsertAsset } from "@/lib/project-store";
import { DECISION_THRESHOLD_KEY, describeChoice, readDecisionThreshold, type DecisionThreshold } from "@/lib/ml/errors/decisionThreshold";
import { selectJobsForProject, useJobStore } from "@/lib/jobs/jobStore";
import { awaitJob } from "@/lib/jobs/enqueueAndAwait";
import { enqueueLiveJob } from "@/lib/jobs/liveWork";
import { analyseEvaluation, evaluationChoices, type EvaluationErrors } from "@/lib/ml/errors/job";
import { analysisHighlights, type ErrorAnalysis } from "@/lib/ml/errors/analyze";
import type { ClassificationOverview, RegressionOverview } from "@/lib/ml/errors/overview";
import type { HardRow } from "@/lib/ml/errors/hardest";
import type { CalibrationResult, ThresholdExplorer } from "@/lib/ml/errors/calibration";
import { rowsOfBoundary, rowsOfCell } from "@/lib/ml/errors/confusion";
import { residualPoints } from "@/lib/ml/errors/regression";
import { rowsOfSlice, type FailureSlice } from "@/lib/ml/errors/slices";
import { rowsForKeys } from "@/lib/ml/errors/features";
import { clusterFailures, type ClusterResult } from "@/lib/ml/errors/clusters";
import { addErrorsToDashboard } from "@/lib/ml/errors/dashboardPage";
import { featureMatrix } from "@/lib/ml/errors/featureMatrix";
import { comparableEvaluations, evaluationLabels, pairPredictions, type ErrorsDataset } from "@/lib/ml/errors/sources";
import { loadRowPredictions } from "@/lib/ml/errors/store";
import { listExplainableModels } from "@/lib/ml/explain/run";
import type { RowPredictions } from "@/lib/ml/errors/types";
import { Callout, HubButton, ProgressBar, Segmented, StatBox, Tag } from "../../datahub/ui/hub";
import { ErrorsContext } from "./context";
import { DisagreementsPanel } from "./DisagreementsPanel";
import { num, pct, RowsTable, type OpenedRows } from "./RowsTable";
import { WhyDialog } from "./WhyDialog";
import { MediaThumb, mediaRefOf } from "./MediaThumb";
import { ClusterMap } from "./ClusterMap";
import { embeddingsUnavailable, modelEmbeddings } from "@/lib/ml/errors/embeddings";
import { describeSuspect, labelSuspectsOf, suspectChecks, type SuspectCheck } from "@/lib/ml/errors/labelSuspects";
import { storedScan, subscribeScans } from "@/lib/dataHub/integrity/versionScan";
import { sensitiveSliceLabel, writeErrorsPolicy } from "@/lib/ml/errors/sensitive";
import { compareGroups, type GroupComparison } from "@/lib/ml/errors/groups";

type Section = "overview" | "confusion" | "hardest" | "calibration" | "slices" | "clusters" | "residuals" | "compare";

const interval = (i: [number, number] | null): string => (i ? `${pct(i[0], 0)}–${pct(i[1], 0)}` : "–");

const selectClass = "h-7 w-full min-w-0 rounded-md border border-input bg-background px-2 text-xs";
const labelClass = "flex min-w-0 flex-col gap-1 text-[10.5px] uppercase tracking-wide text-muted-foreground";

/** Another model's answers on the same rows, which the analysis can be set beside. */
export interface ErrorsComparison {
  id: string;
  name: string;
  load: () => Promise<RowPredictions | null>;
}

export function ErrorsView({ projectId, dataset, active = true, initialEvaluationId, compareWith }: { projectId: string; dataset: ErrorsDataset | null; active?: boolean; initialEvaluationId?: string; compareWith?: string }) {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!active) return;
    return subscribeProject(() => setTick((t) => t + 1));
  }, [active]);
  const choices = useMemo(() => {
    void tick;
    return active ? evaluationChoices(getProjectAssets(projectId)) : [];
  }, [active, projectId, tick]);

  const [chosen, setChosen] = useState(initialEvaluationId ?? "");
  const evaluationId = choices.some((c) => c.id === chosen) ? chosen : (choices.find((c) => c.hasPredictions)?.id ?? choices[0]?.id ?? "");
  const choice = choices.find((c) => c.id === evaluationId) ?? null;
  const labels = useMemo(() => evaluationLabels(choices), [choices]);

  const [result, setResult] = useState<EvaluationErrors | null>(null);
  const [error, setError] = useState<string | null>(null);
  const activeJob = useJobStore(useShallow((s) => selectJobsForProject(s, projectId).find((j) => j.kind === "error-analysis" && (j.state === "running" || j.state === "queued") && (j.input as { evaluationId?: string } | undefined)?.evaluationId === evaluationId) ?? null));

  const stage = activeJob ? (activeJob.progress.stage ?? "Working…") : null;

  const run = useCallback(
    (force: boolean) => {
      if (!choice || !choice.hasPredictions) return;
      setError(null);
      const job = enqueueLiveJob({
        projectId,
        kind: "error-analysis",
        title: `Errors · ${choice.name}`,
        input: { evaluationId: choice.id },
        run: async (ctx) => {
          ctx.report({ unit: "rows", done: 0, stage: "Getting the rows ready…" });
          const out = await analyseEvaluation({ projectId, evaluationId: choice.id, dataset, force, onStage: (message) => ctx.report({ unit: "rows", done: 0, stage: message }) });
          setResult(out);
          return { evaluationId: choice.id, fromCache: out.fromCache };
        },
      });
      void awaitJob(job.id).then((finished) => {
        if (finished.state === "failed") setError(finished.error?.message ?? "The analysis failed.");
      });
    },
    [choice, dataset, projectId],
  );

  // Open an evaluation: its analysis is read (or worked out) when it is chosen, and again when the dataset open beside it changes.
  const datasetKey = dataset ? `${dataset.versionId ?? ""}:${dataset.records.length}` : "";
  useEffect(() => {
    if (!active || !choice?.hasPredictions) {
      queueMicrotask(() => setResult(null));
      return;
    }
    queueMicrotask(() => {
      setResult((r) => (r?.asset.id === choice.id ? r : null));
      run(false);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `run` changes with the dataset's identity, which `datasetKey` already tracks.
  }, [active, choice?.id, choice?.hasPredictions, datasetKey]);

  const comparisons: ErrorsComparison[] = useMemo(() => {
    void tick;
    if (!active || !evaluationId) return [];
    const assets = getProjectAssets(projectId);
    return comparableEvaluations(assets, evaluationId).map((other) => ({
      id: other.id,
      name: labels.get(other.id) ?? other.name,
      load: () => loadRowPredictions(projectId, assets.find((asset) => asset.id === other.id)?.metadata),
    }));
  }, [active, evaluationId, labels, projectId, tick]);

  if (choices.length === 0) {
    return (
      <div className="space-y-2 rounded-md border border-dashed p-4 text-xs text-muted-foreground">
        <p>
          There is no evaluation to analyse yet. Train a model in <strong>Model Builder</strong>, or add an <strong>Evaluate</strong> step to a pipeline: each evaluation keeps what the model predicted for every row, and this tab shows where it goes wrong.
        </p>
        <p>
          A run is scored when it ends, on the rows it used, so a <strong>dataset must be chosen</strong> in the Model Builder when you press Train, with a target column on an Output layer. A run made before this was added, or one with no dataset, has none: train it again. A model that reads pictures or text is scored with an Evaluate step in a pipeline instead.
        </p>
      </div>
    );
  }

  return (
    <ErrorsPanels
      projectId={projectId}
      result={result}
      dataset={dataset}
      onReanalyse={() => run(false)}
      comparisons={comparisons}
      compareWith={compareWith}
      lead={
        <label className={`${labelClass} w-80`}>
          Evaluation
          <select className={selectClass} value={evaluationId} onChange={(e) => setChosen(e.target.value)}>
            {choices.map((c) => (
              <option key={c.id} value={c.id}>
                {labels.get(c.id)} · {c.rows.toLocaleString()} rows{c.hasPredictions ? "" : " (no per-row predictions)"}
              </option>
            ))}
          </select>
        </label>
      }
      actions={
        result && (
          <HubButton size="sm" onClick={() => run(true)} disabled={!!activeJob} title="Work the analysis out again">
            Refresh
          </HubButton>
        )
      }
      status={
        <>
          {choice && !choice.hasPredictions && (
            <Callout tone="warn">This evaluation was made before per-row predictions were kept, or the browser could not store them. Evaluate the model again to open its errors.</Callout>
          )}
          {activeJob && (
            <div className="space-y-1">
              <p className="text-xs text-muted-foreground">{stage}</p>
              <ProgressBar pct={activeJob.progress.pct ?? 30} />
            </div>
          )}
          {error && <Callout tone="danger">{error}</Callout>}
        </>
      }
    />
  );
}

/** An analysis and its sections, for the Errors tab and for the analyses opened from a pipeline run, the Experiments table and Research. */
export function ErrorsPanels({ projectId, result, dataset, lead, actions, status, comparisons = [], compareWith, onReanalyse }: { projectId: string; result: EvaluationErrors | null; dataset: ErrorsDataset | null; lead?: ReactNode; actions?: ReactNode; status?: ReactNode; comparisons?: ErrorsComparison[]; compareWith?: string; onReanalyse?: () => void }) {
  // Asked to compare two models: open straight on the comparison.
  const [section, setSection] = useState<Section>(compareWith ? "compare" : "overview");
  const analysis = result?.analysis ?? null;
  const classification = analysis?.task === "classification";
  const slices = analysis?.slices ? `Slices${analysis.slices.slices.length ? ` (${analysis.slices.slices.length})` : ""}` : "Slices";
  const sections: { value: Section; label: string }[] = classification
    ? [
        { value: "overview", label: "Overview" },
        { value: "confusion", label: "Confusion" },
        { value: "hardest", label: "Hardest rows" },
        { value: "calibration", label: "Calibration" },
        { value: "slices", label: slices },
        { value: "clusters", label: "Clusters" },
        ...(comparisons.length ? [{ value: "compare" as const, label: "Against another model" }] : []),
      ]
    : [
        { value: "overview", label: "Overview" },
        { value: "hardest", label: "Hardest rows" },
        { value: "residuals", label: "Residuals" },
        { value: "slices", label: slices },
      ];
  const shown: Section = sections.some((s) => s.value === section) ? section : "overview";

  // "Why?" is offered when the model is one this app can explain (a picture model explains one picture; not one that is gone from the project).
  const modelAssetId = typeof result?.asset.metadata?.modelAssetId === "string" ? result.asset.metadata.modelAssetId : null;
  const explainable = useMemo(() => (modelAssetId ? (listExplainableModels(projectId).find((m) => m.id === modelAssetId && m.kind !== "picture-head") ?? null) : null), [modelAssetId, projectId]);
  const context = useMemo(() => ({ projectId, explainModelId: explainable?.id ?? null, explainKind: explainable?.kind === "text-head" ? ("text" as const) : explainable?.kind === "images" ? ("image" as const) : ("table" as const) }), [projectId, explainable]);

  return (
    <ErrorsContext.Provider value={context}>
      <div className="space-y-4">
        <div className="flex flex-wrap items-end gap-x-4 gap-y-2.5">
          {lead}
          {analysis && <Segmented size="sm" value={shown} onChange={setSection} options={sections} />}
          {actions}
          {result && classification && <AddToDashboard projectId={projectId} result={result} />}
        </div>

        {status}

        {analysis && result && (
          <>
            <Highlights analysis={analysis} />
            {analysis.rows.sampled && (
              <p className="text-[11px] text-muted-foreground">
                The evaluation scored {analysis.rows.evaluated.toLocaleString()} rows; this analysis keeps a sample of {analysis.rows.analysed.toLocaleString()}, drawn so every class keeps its share.
              </p>
            )}
            {shown === "overview" && <OverviewPanel overview={analysis.overview} />}
            {shown === "confusion" && analysis.confusion && classification && <ConfusionPanel analysis={analysis} result={result} dataset={dataset} />}
            {shown === "hardest" && <HardestPanel analysis={analysis} result={result} dataset={dataset} />}
            {shown === "calibration" && analysis.calibration && (
              <CalibrationPanel analysis={analysis} target={modelAssetId && getAsset(modelAssetId, projectId) ? { projectId, modelAssetId, evaluationId: result.asset.id, evaluationName: result.asset.name } : null} />
            )}
            {shown === "residuals" && <ResidualsPanel analysis={analysis} predictions={result.predictions} />}
            {shown === "slices" && <SlicesPanel analysis={analysis} result={result} dataset={dataset} onReanalyse={onReanalyse} />}
            {shown === "clusters" && classification && <ClustersPanel key={result.asset.id} result={result} dataset={dataset} />}
            {shown === "compare" && comparisons.length > 0 && <CompareSection key={result.asset.id} result={result} dataset={dataset} comparisons={comparisons} initial={compareWith} />}
          </>
        )}
      </div>
    </ErrorsContext.Provider>
  );
}

/** Choose another model's evaluation of the same rows and see where the two differ. */
function CompareSection({ result, dataset, comparisons, initial }: { result: EvaluationErrors; dataset: ErrorsDataset | null; comparisons: ErrorsComparison[]; initial?: string }) {
  const [chosen, setChosen] = useState(initial ?? "");
  const comparison = comparisons.find((c) => c.id === chosen) ?? comparisons[0];
  const [other, setOther] = useState<{ id: string; predictions: RowPredictions | null } | null>(null);
  useEffect(() => {
    let live = true;
    void comparison.load().then(
      (predictions) => live && setOther({ id: comparison.id, predictions }),
      () => live && setOther({ id: comparison.id, predictions: null }),
    );
    return () => {
      live = false;
    };
    // The list is made again whenever the project changes; the one chosen is read again only when the choice changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [comparison.id]);
  const loaded = other?.id === comparison.id ? other : null;
  const paired = useMemo(() => (loaded?.predictions ? pairPredictions(result.predictions, loaded.predictions) : null), [loaded, result.predictions]);
  return (
    <div className="space-y-3">
      <label className={`${labelClass} w-96 max-w-full`}>
        Compare with
        <select className={selectClass} value={comparison.id} onChange={(e) => setChosen(e.target.value)}>
          {comparisons.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      </label>
      {!loaded && <p className="text-xs text-muted-foreground">Reading its predictions…</p>}
      {loaded && !loaded.predictions && <Callout tone="warn">The other evaluation&apos;s kept predictions could not be read.</Callout>}
      {paired && !paired.ok && <Callout tone="warn">{paired.reason}</Callout>}
      {paired?.ok && loaded?.predictions && <DisagreementsPanel result={result} other={loaded.predictions} comparison={paired.result} dataset={dataset} />}
    </div>
  );
}

function Highlights({ analysis }: { analysis: ErrorAnalysis }) {
  const items = analysisHighlights(analysis);
  if (items.length === 0) return null;
  return (
    <p className="flex flex-wrap items-center gap-1.5 text-xs">
      <span className="text-muted-foreground">Worth a look:</span>
      {items.map((item) => (
        <span key={item} className="rounded-full border border-border bg-foreground/[0.04] px-2 py-0.5">
          {item}
        </span>
      ))}
    </p>
  );
}

// ---- overview ---------------------------------------------------------------------------------------------------------------------------

function OverviewPanel({ overview }: { overview: ClassificationOverview | RegressionOverview }) {
  if (overview.kind === "regression") {
    return (
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
        <StatBox label="Rows" value={overview.total.toLocaleString()} />
        <StatBox label="Mean abs. error" value={num(overview.mae, 4)} />
        <StatBox label="RMSE" value={num(overview.rmse, 4)} />
        <StatBox label="R²" value={num(overview.r2)} />
        <StatBox label="Bias" value={num(overview.bias, 4)} />
      </div>
    );
  }
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
        <StatBox label="Rows" value={overview.total.toLocaleString()} />
        <StatBox label="Accuracy" value={`${pct(overview.accuracy)} (${interval(overview.accuracyInterval)})`} />
        <StatBox label="Macro F1" value={num(overview.macroF1)} />
        <StatBox label="Cohen's kappa" value={num(overview.kappa)} />
        <StatBox label="Matthews (MCC)" value={num(overview.mcc)} />
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[560px] text-xs">
          <caption className="pb-1 text-left text-[11px] text-muted-foreground">Classes, the weakest first. Recall comes with a 95% interval; a class with few rows has a wide one.</caption>
          <thead className="text-left text-[10.5px] uppercase tracking-wide text-muted-foreground">
            <tr>
              <th className="py-1 pr-3">Class</th>
              <th className="pr-3 text-right">Rows</th>
              <th className="pr-3 text-right">Precision</th>
              <th className="pr-3 text-right">Recall</th>
              <th className="pr-3 text-right">Recall (95%)</th>
              <th className="pr-3 text-right">F1</th>
              <th className="text-right">Specificity</th>
            </tr>
          </thead>
          <tbody>
            {overview.classes.map((c) => (
              <tr key={c.index} className="border-t border-border/60">
                <td className="py-1 pr-3 font-medium">
                  {c.label}
                  {c.fewRows && <span className="ml-1.5 text-[10px] font-normal text-muted-foreground">few rows: wide interval</span>}
                </td>
                <td className="pr-3 text-right font-mono tabular-nums">{c.support.toLocaleString()}</td>
                <td className="pr-3 text-right font-mono tabular-nums">{pct(c.precision)}</td>
                <td className="pr-3 text-right font-mono tabular-nums">{pct(c.recall)}</td>
                <td className="pr-3 text-right font-mono tabular-nums text-muted-foreground">{interval(c.recallInterval)}</td>
                <td className="pr-3 text-right font-mono tabular-nums">{num(c.f1)}</td>
                <td className="text-right font-mono tabular-nums">{pct(c.specificity)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ---- confusion --------------------------------------------------------------------------------------------------------------------------

function ConfusionPanel({ analysis, result, dataset }: { analysis: ErrorAnalysis; result: EvaluationErrors; dataset: ErrorsDataset | null }) {
  const [opened, setOpened] = useState<OpenedRows | null>(null);
  const pairs = analysis.confusion?.pairs ?? [];
  const boundaries = analysis.confusion?.boundaries ?? [];
  if (pairs.length === 0) return <p className="text-xs text-muted-foreground">The model made no mistakes on these rows.</p>;
  return (
    <div className="space-y-3">
      <div className="grid gap-4 md:grid-cols-2">
        <div>
          <p className="mb-1 text-[11px] font-medium text-muted-foreground">Most common mistakes</p>
          <ul className="space-y-1">
            {pairs.slice(0, 10).map((pair) => (
              <li key={`${pair.actualIndex}-${pair.predictedIndex}`}>
                <button type="button" className="flex w-full items-baseline justify-between gap-3 rounded-md px-2 py-1 text-left text-xs hover:bg-foreground/[0.05]" onClick={() => setOpened({ title: `${pair.actual} called ${pair.predicted}`, at: rowsOfCell(result.predictions, pair.actualIndex, pair.predictedIndex) })}>
                  <span>
                    <span className="font-medium">{pair.actual}</span> → <span className="font-medium">{pair.predicted}</span>
                  </span>
                  <span className="font-mono tabular-nums text-muted-foreground">
                    {pair.count.toLocaleString()} · {pct(pair.shareOfActual, 0)} of {pair.actual}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
        <div>
          <p className="mb-1 text-[11px] font-medium text-muted-foreground">Classes the model mixes up (both directions)</p>
          <ul className="space-y-1">
            {boundaries.slice(0, 8).map((b) => (
              <li key={`${b.aIndex}-${b.bIndex}`}>
                <button type="button" className="flex w-full items-baseline justify-between gap-3 rounded-md px-2 py-1 text-left text-xs hover:bg-foreground/[0.05]" onClick={() => setOpened({ title: `${b.a} ↔ ${b.b}`, at: rowsOfBoundary(result.predictions, b.aIndex, b.bIndex) })}>
                  <span>
                    <span className="font-medium">{b.a}</span> ↔ <span className="font-medium">{b.b}</span>
                  </span>
                  <span className="font-mono tabular-nums text-muted-foreground">
                    {b.aAsB.toLocaleString()} + {b.bAsA.toLocaleString()}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      </div>
      {opened && <RowsTable opened={opened} result={result} dataset={dataset} onClose={() => setOpened(null)} />}
    </div>
  );
}

// ---- hardest rows -----------------------------------------------------------------------------------------------------------------------

type HardList = "confident" | "uncertain" | "loss" | "absolute" | "relative";

/** The rows the Data Hub's Health check (M8) marked as label suspects in the version these rows came from, read from the scan kept for it; `scanned` is false when there is none. */
function useLabelSuspects(projectId: string, versionId: string | undefined): { suspects: Map<number, SuspectCheck[]>; scanned: boolean } {
  const [state, setState] = useState<{ versionId: string; suspects: Map<number, SuspectCheck[]>; scanned: boolean } | null>(null);
  useEffect(() => {
    if (!versionId) return;
    let alive = true;
    const read = () =>
      void storedScan(projectId, versionId)
        .then((scan) => alive && setState({ versionId, suspects: labelSuspectsOf(scan?.report), scanned: !!scan }))
        .catch(() => {});
    read();
    const stop = subscribeScans(read);
    return () => {
      alive = false;
      stop();
    };
  }, [projectId, versionId]);
  return state && state.versionId === versionId ? state : { suspects: new Map(), scanned: false };
}

function HardestPanel({ analysis, result, dataset }: { analysis: ErrorAnalysis; result: EvaluationErrors; dataset: ErrorsDataset | null }) {
  const classification = analysis.task === "classification";
  const { projectId } = useContext(ErrorsContext);
  const { suspects, scanned } = useLabelSuspects(projectId, classification && result.rowsMatch ? dataset?.versionId : undefined);
  const [list, setList] = useState<HardList>(classification ? "confident" : "absolute");
  const [opened, setOpened] = useState<OpenedRows | null>(null);
  const lists: Record<HardList, { label: string; hint: string; rows: HardRow[] }> = {
    confident: { label: "Confident mistakes", hint: "Wrong, and sure of itself: the first rows to check, for a wrong label as much as a wrong model.", rows: analysis.hardest.confidentMistakes },
    uncertain: { label: "Uncertain rights", hint: "Right, by the smallest margin over the runner-up: answers that could easily have gone the other way.", rows: analysis.hardest.uncertainRights },
    loss: { label: "Highest loss", hint: classification ? "The largest cross-entropy: how badly the model's probabilities fit the truth." : "The largest squared error.", rows: analysis.hardest.highestLoss },
    absolute: { label: "Largest residuals", hint: "The biggest differences between the prediction and the true value.", rows: analysis.hardest.largestResiduals },
    relative: { label: "Largest relative", hint: "Biggest as a share of the true value (rows whose true value is 0 are left out).", rows: analysis.hardest.largestRelative },
  };
  const order: HardList[] = classification ? ["confident", "uncertain", "loss"] : ["absolute", "relative", "loss"];
  const current = lists[order.includes(list) ? list : order[0]];
  const p = result.predictions;
  const label = (value: number): string => (classification ? (p.classes[value] ?? String(value)) : num(value, 4));
  // A table of pictures (a `media_ref` column): the rows are shown as their pictures.
  const shownRows = current.rows.slice(0, 20);
  const pictures = !!dataset && result.rowsMatch && dataset.headers.includes("media_ref");
  const records = pictures && dataset ? rowsForKeys(dataset.records, shownRows.map((row) => row.key), p.keyKind) : null;
  const rowTitle = (row: HardRow) => `Row ${p.keyKind === "position" ? Number(row.key) + 1 : row.key}`;
  const suspectBadge = (row: HardRow) => {
    const checks = suspectChecks(suspects, row.key, p.keyKind);
    return checks ? (
      <Tag tone="warn" title={describeSuspect(checks)}>
        label suspect
      </Tag>
    ) : null;
  };
  const marked = shownRows.filter((row) => suspectChecks(suspects, row.key, p.keyKind)).length;
  return (
    <div className="space-y-3">
      <Segmented size="sm" value={order.includes(list) ? list : order[0]} onChange={setList} options={order.map((id) => ({ value: id, label: lists[id].label }))} />
      <p className="text-[11px] text-muted-foreground">
        {current.hint}
        {classification && result.rowsMatch && dataset?.versionId && p.keyKind === "position" && (
          <>
            {" "}
            {scanned
              ? marked > 0
                ? `${marked} of these ${marked === 1 ? "is" : "are"} marked as label suspects by the Data Hub's Health check.`
                : ""
              : "Run the Data Hub's Health check on this dataset (with its target set) and rows whose label looks wrong get a badge here."}
          </>
        )}
      </p>
      {current.rows.length === 0 ? (
        <p className="text-xs text-muted-foreground">Nothing to list.</p>
      ) : records ? (
        <ol className="grid grid-cols-2 gap-2 sm:grid-cols-4 xl:grid-cols-5" aria-label={`${current.label}, as pictures`}>
          {shownRows.map((row, i) => {
            const ref = mediaRefOf(records[i]);
            const name = typeof records[i]?.file_name === "string" ? String(records[i]?.file_name) : undefined;
            return (
              <li key={row.at}>
                <button type="button" className="flex w-full flex-col items-start gap-1 rounded-md p-1.5 text-left text-[11px] hover:bg-foreground/[0.05]" onClick={() => setOpened({ title: rowTitle(row), at: [row.at] })}>
                  {ref ? <MediaThumb mediaRef={ref} name={name} size={112} /> : <span className="grid h-28 w-28 place-items-center rounded border border-border text-muted-foreground">no file</span>}
                  <span className="w-full truncate">
                    {label(row.actual)} → <span className={row.actual !== row.predicted ? "text-hub-danger" : ""}>{label(row.predicted)}</span>
                  </span>
                  {suspectBadge(row)}
                  <span className="font-mono tabular-nums text-muted-foreground">{classification ? (list === "uncertain" ? `margin ${num(row.margin, 2)}` : `${pct(row.confidence, 0)} sure`) : list === "relative" ? pct(row.relativeError, 0) : num(row.residual, 3)}</span>
                </button>
              </li>
            );
          })}
        </ol>
      ) : (
        <ol className="grid gap-1 md:grid-cols-2">
          {shownRows.map((row) => (
            <li key={row.at}>
              <button type="button" className="flex w-full items-baseline justify-between gap-3 rounded-md px-2 py-1 text-left text-xs hover:bg-foreground/[0.05]" onClick={() => setOpened({ title: `Row ${p.keyKind === "position" ? Number(row.key) + 1 : row.key}`, at: [row.at] })}>
                <span>
                  <span className="font-mono text-muted-foreground">#{p.keyKind === "position" ? Number(row.key) + 1 : String(row.key)}</span> {label(row.actual)} → <span className={row.actual !== row.predicted ? "text-hub-danger" : ""}>{label(row.predicted)}</span> {suspectBadge(row)}
                </span>
                <span className="font-mono tabular-nums text-muted-foreground">
                  {classification ? (list === "uncertain" ? `margin ${num(row.margin, 2)}` : `${pct(row.confidence, 0)} sure`) : list === "relative" ? pct(row.relativeError, 0) : num(row.residual, 3)}
                </span>
              </button>
            </li>
          ))}
        </ol>
      )}
      {opened && <RowsTable opened={opened} result={result} dataset={dataset} onClose={() => setOpened(null)} />}
    </div>
  );
}

// ---- calibration ------------------------------------------------------------------------------------------------------------------------

function ReliabilityDiagram({ curve }: { curve: CalibrationResult }) {
  const size = 220;
  const pad = 28;
  const scale = (v: number) => pad + v * (size - 2 * pad);
  const flip = (v: number) => size - scale(v);
  const maxRows = Math.max(1, ...curve.bins.map((b) => b.rows));
  return (
    <svg viewBox={`0 0 ${size} ${size}`} className="h-56 w-56 shrink-0" role="img" aria-label="Reliability diagram: how often the model is right at each confidence">
      <rect x={pad} y={pad} width={size - 2 * pad} height={size - 2 * pad} fill="none" stroke="hsl(var(--border))" />
      <line x1={scale(0)} y1={flip(0)} x2={scale(1)} y2={flip(1)} stroke="hsl(var(--muted-foreground))" strokeDasharray="3 3" />
      <polyline fill="none" stroke="var(--viz-1)" strokeWidth={1.5} points={curve.bins.map((b) => `${scale(b.predicted)},${flip(b.observed)}`).join(" ")} />
      {curve.bins.map((b) => (
        <circle key={b.predicted} cx={scale(b.predicted)} cy={flip(b.observed)} r={2.5 + 4 * Math.sqrt(b.rows / maxRows)} fill="var(--viz-1)" fillOpacity={0.7}>
          <title>{`says ${pct(b.predicted, 0)} · right ${pct(b.observed, 0)} · ${b.rows.toLocaleString()} rows`}</title>
        </circle>
      ))}
      <text x={size / 2} y={size - 6} textAnchor="middle" fontSize={9} fill="hsl(var(--muted-foreground))">
        what the model says
      </text>
      <text x={9} y={size / 2} textAnchor="middle" fontSize={9} fill="hsl(var(--muted-foreground))" transform={`rotate(-90 9 ${size / 2})`}>
        how often it is right
      </text>
    </svg>
  );
}

/** The model and evaluation a cut-off is chosen for, so "Use it in Deployment" can record it on the model. */
interface ThresholdTarget {
  projectId: string;
  modelAssetId: string;
  evaluationId: string;
  evaluationName: string;
}

function ThresholdPanel({ explorer, target }: { explorer: ThresholdExplorer; target: ThresholdTarget | null }) {
  const [step, setStep] = useState(50);
  const [criterion, setCriterion] = useState<DecisionThreshold["criterion"]>("manual");
  const [recorded, setRecorded] = useState<DecisionThreshold | null>(() => (target ? readDecisionThreshold(getAsset(target.modelAssetId, target.projectId)?.metadata) : null));
  const point = explorer.points[Math.min(step, explorer.points.length - 1)];
  const choose = (next: number, how: DecisionThreshold["criterion"]) => {
    setStep(next);
    setCriterion(how);
  };
  const record = (choice: DecisionThreshold | null) => {
    if (!target) return;
    const asset = getAsset(target.modelAssetId, target.projectId);
    if (!asset) return void toast.error("The model is no longer in this project.");
    // Metadata is merged, so a cleared choice is written as null (read back as none).
    upsertAsset({ ...asset, metadata: { [DECISION_THRESHOLD_KEY]: choice } }, target.projectId);
    setRecorded(choice);
    toast.success(choice ? `Deployment will use ${choice.value.toFixed(2)} for “${choice.positiveClass}”` : "Deployment is back to 0.50", {
      description: choice ? "A published page and the Python apps call the class from this cut-off. A setting under Deployment → App → Results still wins." : undefined,
    });
  };
  return (
    <div className="space-y-2 rounded-md border border-border p-3">
      <p className="text-xs font-medium">
        Threshold for “{explorer.positiveClass}” <span className="font-normal text-muted-foreground">· a row is called {explorer.positiveClass} when the model gives it at least this</span>
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <input type="range" min={0} max={explorer.points.length - 1} value={step} onChange={(e) => choose(Number(e.target.value), "manual")} aria-label="Threshold" className="w-56" />
        <span className="w-12 font-mono text-sm tabular-nums">{point.threshold.toFixed(2)}</span>
        {explorer.best.f1 && (
          <HubButton size="sm" onClick={() => choose(Math.round(explorer.best.f1!.threshold * (explorer.points.length - 1)), "f1")}>
            Best F1 ({explorer.best.f1.threshold.toFixed(2)})
          </HubButton>
        )}
        {explorer.best.youden && (
          <HubButton size="sm" onClick={() => choose(Math.round(explorer.best.youden!.threshold * (explorer.points.length - 1)), "youden")}>
            Best Youden ({explorer.best.youden.threshold.toFixed(2)})
          </HubButton>
        )}
        <HubButton size="sm" onClick={() => choose(50, "manual")}>
          Today (0.50)
        </HubButton>
      </div>
      <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
        <StatBox label="Precision" value={pct(point.precision)} />
        <StatBox label="Recall" value={pct(point.recall)} />
        <StatBox label="F1" value={num(point.f1)} />
        <StatBox label="Caught (TP)" value={point.tp.toLocaleString()} />
        <StatBox label="False alarms (FP)" value={point.fp.toLocaleString()} />
        <StatBox label="Missed (FN)" value={point.fn.toLocaleString()} />
      </div>
      <p className="text-[11px] text-muted-foreground">Today&apos;s 0.50 gives F1 {num(explorer.current.f1)}, recall {pct(explorer.current.recall)} and {explorer.current.fp.toLocaleString()} false alarms. Moving the cut-off trades one kind of mistake for the other; the model itself does not change.</p>
      {target ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-border pt-2 text-[11.5px]">
          <HubButton
            size="sm"
            variant="outline"
            disabled={recorded?.value === point.threshold && recorded.positiveClass === explorer.positiveClass}
            onClick={() => record({ value: point.threshold, positiveClass: explorer.positiveClass, criterion, evaluationId: target.evaluationId, evaluationName: target.evaluationName, chosenAt: Date.now() })}
          >
            Use {point.threshold.toFixed(2)} in Deployment
          </HubButton>
          {recorded ? (
            <span className="text-muted-foreground">
              Deployment uses {describeChoice(recorded)}.{" "}
              <button type="button" className="text-primary hover:underline" onClick={() => record(null)}>
                Clear
              </button>
            </span>
          ) : (
            <span className="text-muted-foreground">Deployment uses 0.50 until you choose.</span>
          )}
          <span className="basis-full text-[11px] text-muted-foreground">
            It is kept on the model. A published page and the Python apps use it when the model answers with one probability (a sigmoid output); a model with two outputs names the larger score, so for it the cut-off is shown as advice. A setting under Deployment → App → Results still wins.
          </span>
        </div>
      ) : (
        <p className="text-[11px] text-muted-foreground">To use {point.threshold.toFixed(2)} on a published page, set <em>Counts as “{explorer.positiveClass}” from</em> to it under Deployment → App → Results.</p>
      )}
    </div>
  );
}

function CalibrationPanel({ analysis, target }: { analysis: ErrorAnalysis; target: ThresholdTarget | null }) {
  const curve = analysis.calibration?.topLabel ?? null;
  if (!curve) return <p className="text-xs text-muted-foreground">This evaluation kept no probabilities, so there is no calibration to show.</p>;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-start gap-4">
        <ReliabilityDiagram curve={curve} />
        <div className="min-w-[16rem] flex-1 space-y-2">
          <p className="text-sm">{curve.reading}</p>
          <div className="grid grid-cols-3 gap-2">
            <StatBox label="Calibration error" value={num(curve.ece)} />
            <StatBox label="Brier score" value={num(curve.brier)} />
            <StatBox label="Log loss" value={num(curve.logLoss)} />
          </div>
          <p className="text-[11px] text-muted-foreground">Dots on the dashed line are honest: when the model says 80%, it is right 80% of the time. Dots below it are over-confident. Dot size shows how many rows fall at that confidence.</p>
        </div>
      </div>
      {analysis.threshold && <ThresholdPanel key={target?.modelAssetId ?? ""} explorer={analysis.threshold} target={target} />}
    </div>
  );
}

// ---- regression -------------------------------------------------------------------------------------------------------------------------

function ResidualsPanel({ analysis, predictions }: { analysis: ErrorAnalysis; predictions: RowPredictions }) {
  const points = useMemo(() => residualPoints(predictions, 1500), [predictions]);
  const regression = analysis.regression;
  if (!regression || points.length === 0) return null;
  const xs = points.map((pt) => pt.predicted);
  const ys = points.map((pt) => pt.residual);
  const [x0, x1] = [Math.min(...xs), Math.max(...xs)];
  const bound = Math.max(1e-9, ...ys.map(Math.abs));
  const w = 360;
  const h = 200;
  const px = (v: number) => 32 + ((v - x0) / (x1 - x0 || 1)) * (w - 40);
  const py = (v: number) => h / 2 - (v / bound) * (h / 2 - 12);
  const maxError = Math.max(1e-12, ...regression.byDecile.map((d) => d.meanAbsoluteError));
  return (
    <div className="space-y-3">
      {regression.spread && <p className="text-sm">{regression.spread.reading}</p>}
      <div className="flex flex-wrap items-start gap-6">
        <svg viewBox={`0 0 ${w} ${h}`} className="h-52 w-[22rem] max-w-full" role="img" aria-label="Residual against prediction">
          <line x1={32} y1={py(0)} x2={w - 8} y2={py(0)} stroke="hsl(var(--muted-foreground))" strokeDasharray="3 3" />
          {points.map((pt) => (
            <circle key={pt.at} cx={px(pt.predicted)} cy={py(pt.residual)} r={1.6} fill="var(--viz-1)" fillOpacity={0.5} />
          ))}
          <text x={w / 2} y={h - 2} textAnchor="middle" fontSize={9} fill="hsl(var(--muted-foreground))">
            predicted
          </text>
          <text x={4} y={12} fontSize={9} fill="hsl(var(--muted-foreground))">
            predicted − actual
          </text>
        </svg>
        <div className="min-w-[14rem] flex-1">
          <p className="mb-1 text-[11px] font-medium text-muted-foreground">Mean absolute error by tenth of the true value</p>
          <ul className="space-y-1">
            {regression.byDecile.map((d, i) => (
              <li key={i} className="grid grid-cols-[7rem_1fr_4.5rem] items-center gap-2 text-[11px]">
                <span className="truncate font-mono text-muted-foreground">
                  {num(d.low, 2)}–{num(d.high, 2)}
                </span>
                <span className="relative block h-3 rounded-sm bg-foreground/[0.05]">
                  <span className="absolute inset-y-0 left-0 rounded-sm" style={{ width: `${(d.meanAbsoluteError / maxError) * 100}%`, background: "var(--viz-2)" }} />
                </span>
                <span className="text-right font-mono tabular-nums">{num(d.meanAbsoluteError, 3)}</span>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
}

// ---- slices -----------------------------------------------------------------------------------------------------------------------------

function SlicesPanel({ analysis, result, dataset, onReanalyse }: { analysis: ErrorAnalysis; result: EvaluationErrors; dataset: ErrorsDataset | null; onReanalyse?: () => void }) {
  const [opened, setOpened] = useState<OpenedRows | null>(null);
  const { projectId } = useContext(ErrorsContext);
  const sensitiveNames = new Set(result.sensitive.map((s) => s.name));
  // A slice on a column about people is worded as where the error rate differs, never as a verdict (M13 §3.4).
  const wording = (slice: FailureSlice) => (slice.conditions.some((c) => sensitiveNames.has(c.column)) ? sensitiveSliceLabel(slice.label) : slice.label);
  const { explainModelId, explainKind } = useContext(ErrorsContext);
  const [why, setWhy] = useState<{ title: string; records: Record<string, unknown>[] } | null>(null);
  const search = analysis.slices;
  const regression = analysis.task === "regression";
  if (!search) return <p className="text-xs text-muted-foreground">{result.featureNote ?? "Failure slices need the rows' input columns."}</p>;
  const open = (slice: FailureSlice) => setOpened({ title: slice.label, at: rowsOfSlice(slice, result.features) });
  const explain = (slice: FailureSlice) => {
    if (!dataset) return;
    const p = result.predictions;
    const records = rowsForKeys(dataset.records, rowsOfSlice(slice, result.features).map((at) => p.keys[at]), p.keyKind).filter((row): row is Record<string, unknown> => !!row);
    setWhy({ title: slice.label, records });
  };
  return (
    <div className="space-y-3">
      {search.slices.length === 0 ? (
        <p className="text-sm">
          No subgroup stands out. {search.candidatesTested === 1 ? "The one subgroup tested does not err" : `Among ${search.candidatesTested.toLocaleString()} subgroups tested, none errs`} significantly more than the rest once the number of groups looked at is allowed for.
        </p>
      ) : (
        <ul className="space-y-1.5">
          {search.slices.map((slice) => (
            <li key={slice.label} className="flex items-center gap-1.5">
              <button type="button" className="min-w-0 flex-1 rounded-md border border-border px-3 py-2 text-left hover:bg-foreground/[0.04]" onClick={() => open(slice)}>
                <span className="block text-sm font-medium">{wording(slice)}</span>
                <span className="block text-xs text-muted-foreground">
                  {regression ? `mean absolute error ${num(slice.rate, 3)} vs ${num(slice.restRate, 3)} elsewhere` : `${pct(slice.rate, 0)} wrong (95% interval ${interval(slice.interval)}) vs ${pct(slice.restRate, 0)} elsewhere`} · {slice.support.toLocaleString()} rows · {num(slice.lift, 1)}× the overall rate
                </span>
              </button>
              {explainModelId && explainKind === "table" && dataset && (
                <HubButton size="sm" onClick={() => explain(slice)} title="Permutation importance on these rows alone: what the model leans on here" aria-label={`Why does the model do worse where ${slice.label}?`}>
                  Why?
                </HubButton>
              )}
            </li>
          ))}
        </ul>
      )}
      <p className="text-[11px] text-muted-foreground">
        A slice says where the model errs, not why. Each was compared with the rows outside it and kept only if it passed a test corrected for the {search.familySize === 1 ? "one subgroup" : `${search.familySize.toLocaleString()} subgroups`} that could have been looked at (Holm, p &lt; 0.05).
        {search.sampledFrom ? ` The search ran on a sample of ${search.rows.toLocaleString()} of ${search.sampledFrom.toLocaleString()} rows.` : ""}
      </p>
      {result.sensitive.length > 0 && (
        <SensitiveNote
          result={result}
          onChange={async (include) => {
            await writeErrorsPolicy(projectId, { sensitiveInSlices: include });
            toast.success(include ? "Slices now look through the columns about people" : "Columns about people are left out of slices again", { description: onReanalyse ? "The analysis is worked out again." : "Open the analysis again to see the change." });
            onReanalyse?.();
          }}
        />
      )}
      {result.features.length > 0 && <GroupsSection result={result} />}
      {opened && <RowsTable opened={opened} result={result} dataset={dataset} onClose={() => setOpened(null)} />}
      {why && explainModelId && dataset && <WhyDialog modelAssetId={explainModelId} dataset={dataset} request={{ kind: "rows", title: why.title, records: why.records }} onClose={() => setWhy(null)} />}
    </div>
  );
}

/** Which input columns describe people, and whether this project lets the slices look through them. The setting is the project's. */
function SensitiveNote({ result, onChange }: { result: EvaluationErrors; onChange: (include: boolean) => void }) {
  const [busy, setBusy] = useState(false);
  const list = result.sensitive.map((s) => `${s.name} (${s.why})`).join(", ");
  const press = async (include: boolean) => {
    setBusy(true);
    try {
      await onChange(include);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-wrap items-start gap-2 rounded-md border border-border bg-muted/30 p-2.5 text-[11.5px]">
      <p className="min-w-0 flex-1 text-muted-foreground">
        {result.sensitiveInSlices ? (
          <>
            This project lets slices look through columns about people: {list}. A slice on one of them says where the error rate differs; it is not a verdict on bias, which depends on the use and on what the groups and labels mean.
          </>
        ) : (
          <>
            Left out of the slices by this project&apos;s setting, because they describe people: {list}. The model still reads them if they are among its inputs.
          </>
        )}
      </p>
      <HubButton size="xs" variant="outline" busy={busy} onClick={() => void press(!result.sensitiveInSlices)}>
        {result.sensitiveInSlices ? "Leave them out" : "Look through them too"}
      </HubButton>
    </div>
  );
}

/** The opt-in comparison of groups (the fairness report): only when the person picks a column. */
function GroupsSection({ result }: { result: EvaluationErrors }) {
  const [column, setColumn] = useState("");
  const sensitiveNames = new Set(result.sensitive.map((s) => s.name));
  const options = [...result.features].sort((a, b) => Number(sensitiveNames.has(b.name)) - Number(sensitiveNames.has(a.name)));
  const chosen = result.features.find((f) => f.name === column) ?? null;
  const comparison: GroupComparison | null = chosen ? compareGroups(result.predictions, chosen, { positiveIndex: result.analysis.threshold?.positiveIndex }) : null;
  const classification = result.predictions.task === "classification";
  const points = (v: number | null) => (v === null ? "–" : `${(v * 100).toFixed(1)} points`);
  return (
    <div className="space-y-2 border-t border-border pt-3">
      <label className="flex flex-wrap items-center gap-2 text-xs">
        <span className="font-medium">Compare groups by</span>
        <select className={`${selectClass} max-w-xs`} value={column} onChange={(e) => setColumn(e.target.value)} aria-label="Compare groups by a column">
          <option value="">choose a column…</option>
          {options.map((f) => (
            <option key={f.name} value={f.name}>
              {f.name}
              {sensitiveNames.has(f.name) ? " (about people)" : ""}
            </option>
          ))}
        </select>
        <span className="text-[11px] text-muted-foreground">How the model does for each group of one column, made only when you choose one.</span>
      </label>
      {chosen && !comparison && <p className="text-xs text-muted-foreground">“{chosen.name}” has fewer than two groups in these rows.</p>}
      {comparison && (
        <div className="space-y-2" aria-label={`Groups of ${comparison.column}`} role="region">
          <div className="max-h-64 overflow-auto">
            <table className="w-full min-w-[520px] text-xs">
              <thead className="sticky top-0 bg-background text-left text-[10.5px] uppercase tracking-wide text-muted-foreground">
                <tr>
                  <th className="py-1 pr-3">{comparison.column}</th>
                  <th className="pr-3 text-right">Rows</th>
                  {classification ? <th className="pr-3 text-right">Right (95% interval)</th> : <th className="pr-3 text-right">Mean absolute error</th>}
                  {comparison.binary && (
                    <>
                      <th className="pr-3 text-right">Called “{comparison.binary.positiveClass}”</th>
                      <th className="pr-3 text-right">True positive rate</th>
                      <th className="pr-3 text-right">False positive rate</th>
                      <th className="pr-3 text-right">Precision</th>
                    </>
                  )}
                </tr>
              </thead>
              <tbody>
                {comparison.groups.map((g) => {
                  const fair = comparison.binary?.groups.find((f) => f.group === g.group);
                  return (
                    <tr key={g.group} className="border-t border-border/50">
                      <td className="py-0.5 pr-3">
                        {g.group}
                        {g.small && <span className="text-muted-foreground"> · few rows</span>}
                      </td>
                      <td className="pr-3 text-right font-mono tabular-nums">{g.rows.toLocaleString()}</td>
                      {classification ? (
                        <td className="pr-3 text-right font-mono tabular-nums">
                          {pct(g.accuracy, 0)} ({g.accuracyInterval ? interval(g.accuracyInterval) : "–"})
                        </td>
                      ) : (
                        <td className="pr-3 text-right font-mono tabular-nums">{num(g.meanAbsoluteError, 3)}</td>
                      )}
                      {comparison.binary && (
                        <>
                          <td className="pr-3 text-right font-mono tabular-nums">{fair ? pct(fair.selectionRate, 0) : "–"}</td>
                          <td className="pr-3 text-right font-mono tabular-nums">{fair ? pct(fair.truePositiveRate, 0) : "–"}</td>
                          <td className="pr-3 text-right font-mono tabular-nums">{fair ? pct(fair.falsePositiveRate, 0) : "–"}</td>
                          <td className="pr-3 text-right font-mono tabular-nums">{fair ? pct(fair.precision, 0) : "–"}</td>
                        </>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="text-[11px] text-muted-foreground">
            {comparison.gap !== null && (classification ? `The share right differs by up to ${points(comparison.gap)} between groups of 30 rows or more. ` : `The mean absolute error differs by up to ${num(comparison.gap, 3)} between groups of 30 rows or more. `)}
            {comparison.binary &&
              `The share called “${comparison.binary.positiveClass}” differs by up to ${points(comparison.binary.demographicParityDifference)}${comparison.binary.disparateImpactRatio !== null ? ` (the lowest is ${(comparison.binary.disparateImpactRatio * 100).toFixed(0)}% of the highest)` : ""}; the true positive rate by up to ${points(comparison.binary.equalOpportunityDifference)}. `}
            {comparison.missing > 0 && `${comparison.missing.toLocaleString()} rows have no value in “${comparison.column}” and are not in a group. `}
            These numbers describe the model&apos;s answers on these rows, each with the rows behind it. They are not a verdict on whether the model is fair: that depends on the use, on what the groups mean and on how the labels were made.
          </p>
        </div>
      )}
    </div>
  );
}

// ---- clusters ---------------------------------------------------------------------------------------------------------------------------

/** Groups the evaluated rows by their input values and ranks the groups by how often the model is wrong in them. */
function ClustersPanel({ result, dataset }: { result: EvaluationErrors; dataset: ErrorsDataset | null }) {
  const matrix = useMemo(() => featureMatrix(result.features), [result.features]);
  const { projectId } = useContext(ErrorsContext);
  const modelAssetId = typeof result.asset.metadata?.modelAssetId === "string" ? result.asset.metadata.modelAssetId : null;
  // What the groups are made from: the rows' input values, or what the model learned inside (the layer before its answer).
  const [source, setSource] = useState<"inputs" | "learned">("inputs");
  const [found, setFound] = useState<{ result: ClusterResult | null; names: string[]; source: "inputs" | "learned"; layer?: string; vectors: readonly (readonly number[])[] } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [opened, setOpened] = useState<OpenedRows | null>(null);
  const canLearned = !!modelAssetId && !!dataset && result.rowsMatch;
  if (!matrix && !canLearned) {
    return <p className="text-xs text-muted-foreground">{result.featureNote ?? "Grouping rows needs the rows' numeric input columns, and this evaluation has none to use: open the dataset it was evaluated on, in the Model Builder."}</p>;
  }
  const run = async () => {
    setBusy(source === "learned" ? "Reading what the model learned…" : "Grouping…");
    setOpened(null);
    setProblem(null);
    // Give the screen a turn before the work, which takes a moment on a large table.
    await new Promise((resolve) => setTimeout(resolve, 30));
    try {
      if (source === "learned") {
        const why = await embeddingsUnavailable(projectId, modelAssetId);
        if (why || !dataset) throw new Error(why ?? "Open the dataset the model was evaluated on.");
        const p = result.predictions;
        const records = rowsForKeys(dataset.records, p.keys, p.keyKind);
        const learned = await modelEmbeddings({ projectId, modelAssetId: modelAssetId!, records, onProgress: (done, total) => setBusy(`Reading what the model learned… ${done.toLocaleString()} of ${total.toLocaleString()} rows`) });
        setBusy("Grouping…");
        await new Promise((resolve) => setTimeout(resolve, 30));
        setFound({ result: clusterFailures(p, learned.vectors, result.features), names: [], source, layer: learned.layer, vectors: learned.vectors });
      } else if (matrix) {
        setFound({ result: clusterFailures(result.predictions, matrix.matrix, result.features), names: matrix.names, source, vectors: matrix.matrix });
      }
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(null);
    }
  };
  const clusters = found?.result ?? null;
  const open = (title: string, at: number[]) => setOpened({ title, at });
  return (
    <div className="space-y-3">
      <p className="text-xs text-muted-foreground">
        {source === "inputs" && matrix ? (
          <>
            Groups the rows by their input values ({matrix.names.length} numeric column{matrix.names.length === 1 ? "" : "s"}: {matrix.names.slice(0, 6).join(", ")}
            {matrix.names.length > 6 ? ", …" : ""}) and ranks the groups by how often the model is wrong in them.
          </>
        ) : (
          <>Groups the rows by what the model has learned inside: the numbers its last hidden layer (the layer before its answer) gives for each row, read by running the model on them in this browser. Rows the model sees as alike are grouped together, whatever their columns say.</>
        )}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {canLearned && (
          <Segmented
            size="sm"
            value={source}
            onChange={(next) => setSource(next)}
            options={[
              ...(matrix ? [{ value: "inputs" as const, label: "By input values" }] : []),
              { value: "learned" as const, label: "By what the model learned" },
            ]}
          />
        )}
        <HubButton size="sm" variant="solid" busy={!!busy} disabled={!!busy || (source === "inputs" && !matrix)} onClick={() => void run()}>
          {found && found.source === source ? "Group again" : "Find groups"}
        </HubButton>
        {busy && <span className="text-[11px] text-muted-foreground">{busy}</span>}
      </div>
      {problem && <Callout tone="warn">{problem}</Callout>}
      {found && !clusters && <p className="text-sm">There are too few rows to group (at least 20 are needed).</p>}
      {clusters && (
        <>
          <p className="text-xs text-muted-foreground">
            {found?.source === "learned" && found.layer ? `From the layer “${found.layer}” (${found.vectors[0]?.length ?? 0} numbers a row). ` : ""}
            {clusters.k} groups, the number with the cleanest separation (silhouette {num(clusters.silhouette, 2)}), made from {clusters.rowsClustered.toLocaleString()}
            {clusters.rowsClustered < clusters.rowsAvailable ? ` of ${clusters.rowsAvailable.toLocaleString()}` : ""} rows. Overall the model is wrong on {pct(clusters.clusters[0]?.overallErrorRate, 1)}.
          </p>
          <ul className="space-y-2">
            {clusters.clusters.map((cluster) => {
              const lift = cluster.overallErrorRate > 0 ? cluster.errorRate / cluster.overallErrorRate : null;
              return (
                <li key={cluster.id} className="rounded-md border border-border p-3">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <p className="text-sm font-medium">
                      {pct(cluster.errorRate, 0)} wrong <span className="font-normal text-muted-foreground">(95% interval {interval(cluster.interval)}) · {cluster.size.toLocaleString()} rows{lift !== null ? ` · ${lift.toFixed(1)}× the overall rate` : ""}</span>
                    </p>
                    <div className="flex gap-1.5">
                      <HubButton size="sm" onClick={() => open(`group of ${cluster.size.toLocaleString()} rows, ${pct(cluster.errorRate, 0)} wrong`, clusters.assignments.filter((a) => a.cluster === cluster.id).map((a) => a.at))}>
                        Open rows
                      </HubButton>
                    </div>
                  </div>
                  {cluster.distinguishing.length > 0 && (
                    <p className="mt-1 text-xs text-muted-foreground">
                      What sets it apart:{" "}
                      {cluster.distinguishing.map((d) => `${d.feature} ${d.difference >= 0 ? "higher" : "lower"} (${d.difference >= 0 ? "+" : ""}${d.difference.toFixed(1)} SD)`).join(", ")}
                    </p>
                  )}
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    Classes that differ most from the whole: {cluster.classMix.slice(0, 2).map((c) => `${c.label} ${pct(c.share, 0)} of the group (${pct(c.overall, 0)} overall)`).join(", ")}
                    {cluster.commonConfusion ? `. Most common mix-up: ${cluster.commonConfusion.actual} called ${cluster.commonConfusion.predicted} (${cluster.commonConfusion.count}).` : "."}
                  </p>
                </li>
              );
            })}
          </ul>
          {found && (
            <ClusterMap
              rows={clusters.assignments.map((a) => ({ at: a.at, cluster: a.cluster, wrong: result.predictions.actual[a.at] !== result.predictions.predicted[a.at], vector: found.vectors[a.at] }))}
              onOpen={(title, at) => setOpened({ title, at })}
            />
          )}
          <p className="text-[11px] text-muted-foreground">
            Groups describe where the model errs, not why, and there is no significance test behind them: a small group with a high rate may be chance, which its interval shows. Slices are the tested ones.
          </p>
        </>
      )}
      {opened && <RowsTable opened={opened} result={result} dataset={dataset} onClose={() => setOpened(null)} />}
    </div>
  );
}

// ---- the Dashboard ----------------------------------------------------------------------------------------------------------------------

/** "Add to Dashboard": the analysis's tables saved as datasets and a Dashboard page with a chart for each, ordinary ones the person edits. */
function AddToDashboard({ projectId, result }: { projectId: string; result: EvaluationErrors }) {
  const [busy, setBusy] = useState(false);
  const add = async () => {
    setBusy(true);
    try {
      const added = await addErrorsToDashboard({ projectId, label: result.asset.name, analysis: result.analysis });
      toast.success(`Added the page “${added.pageTitle}” to the Dashboard`, { description: `${added.widgets} charts, from ${added.datasets.length} new dataset${added.datasets.length === 1 ? "" : "s"} in the Data Hub.` });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "The Dashboard page could not be made.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <HubButton size="sm" busy={busy} disabled={busy} onClick={() => void add()} title="Save the mistakes, classes, slices and calibration as datasets and chart them on a Dashboard page">
      Add to Dashboard
    </HubButton>
  );
}
