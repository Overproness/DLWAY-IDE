"use client";
// Tune: find better settings for the model on the canvas. The search tries many settings (grid, random, or Bayesian TPE), scores each on the validation rows
// (or by k-fold cross-validation) and never touches the test rows, then offers the best settings to apply to the graph. Each search is kept in the
// project, so a stopped one can be continued.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { useShallow } from "zustand/react/shallow";
import { subscribeProject } from "@/lib/project-store";
import { selectJobsForProject, useJobStore } from "@/lib/jobs/jobStore";
import { awaitJob, cancelJobById } from "@/lib/jobs/enqueueAndAwait";
import { enqueueLiveJob, pauseJob, resumeJob } from "@/lib/jobs/liveWork";
import { connectionLabel } from "@/lib/runtime/jupyter/connection";
import { useRemoteRuntimeStore } from "@/lib/runtime/remoteRuntimeStore";
import { remoteKernelSession } from "@/lib/ml/tune/remoteKernelSession";
import type { BuilderNodeData, Connection, SharedDataset, TrainingSettings } from "@/components/studio/builder/types";
import { settingImportance } from "@/lib/ml/tune/analysis";
import { defaultPoolSize } from "@/lib/ml/tune/classicalWorker";
import { tuneTarget, taskOfNode } from "@/lib/ml/tune/graphTarget";
import { defaultMetric, metricInfo, metricsFor, type TuneMetric } from "@/lib/ml/tune/metrics";
import { listStudies, settle, type StudyRecord } from "@/lib/ml/tune/record";
import { bestPatch, checkClassicalTune, runClassicalTune } from "@/lib/ml/tune/run";
import { checkNeuralTune, runNeuralTune, splitParams, type NeuralCheck, type NeuralGraph } from "@/lib/ml/tune/neural";
import { gridSize } from "@/lib/ml/tune/samplers";
import { formatParam } from "@/lib/ml/tune/space";
import { applyEdits, editProblem, type SpaceEdits, type SpecEdit } from "@/lib/ml/tune/spaceEdits";
import type { ParamSpec, SearchSpace, TuneMethod } from "@/lib/ml/tune/types";
import type { ValidationPlan } from "@/lib/ml/tune/data";
import { HubButton, ProgressBar, Segmented } from "../../datahub/ui/hub";
import { ImpactBars } from "../explain/plots";
import { ParallelPlot, ProgressPlot } from "./plots";
import { AutoMlPanel } from "./AutoMlPanel";

const METHODS: { value: TuneMethod; label: string; title: string }[] = [
  { value: "tpe", label: "Bayesian", title: "Learns from earlier trials where good settings lie (TPE, the method Optuna uses by default). Best when each trial is slow." },
  { value: "random", label: "Random", title: "Draws settings at random over the ranges. A strong baseline." },
  { value: "grid", label: "Grid", title: "Tries every combination of a few values per setting, in a shuffled order." },
  { value: "hill-climb", label: "Hill climbing", title: "Keeps the best settings so far and tries a small change to one setting at a time; starts again somewhere else when it stops improving." },
  { value: "annealing", label: "Annealing", title: "Simulated annealing: takes small steps, sometimes accepting a worse result early on so it does not get stuck, and settles as it cools." },
  { value: "genetic", label: "Genetic", title: "Breeds new settings from two good earlier ones (taking each setting from one parent or the other), with an occasional mutation." },
  { value: "optuna", label: "Optuna", title: "The Optuna library (its TPE sampler), run in Python in your browser, or in a connected Jupyter kernel. In the browser the first use downloads Python and Optuna (tens of megabytes)." },
];

const VALIDATIONS: { value: string; label: string; plan: ValidationPlan }[] = [
  { value: "validation", label: "Validation rows", plan: { kind: "validation" } },
  { value: "3", label: "3-fold", plan: { kind: "folds", folds: 3 } },
  { value: "5", label: "5-fold", plan: { kind: "folds", folds: 5 } },
  { value: "10", label: "10-fold", plan: { kind: "folds", folds: 10 } },
  { value: "loo", label: "Leave one out", plan: { kind: "leave-one-out" } },
];

const selectClass = "h-7 w-full min-w-0 rounded-md border border-input bg-background px-2 text-xs";
const inputClass = "h-7 w-full min-w-0 rounded-md border border-input bg-background px-2 text-xs tabular-nums";
const labelClass = "flex min-w-0 flex-col gap-1 text-[10.5px] uppercase tracking-wide text-muted-foreground";

const STOP_STATUS: Record<StudyRecord["status"], string> = { running: "Running", done: "Finished", stopped: "Stopped", failed: "Failed" };

const num = (text: string): number | undefined => (text.trim() === "" || Number.isNaN(Number(text)) ? undefined : Number(text));

export interface TuneViewProps {
  projectId: string;
  nodes: BuilderNodeData[];
  dataset: SharedDataset | null;
  active?: boolean;
  /** Put the best settings on the graph's node. */
  onApply: (nodeId: string, patch: Record<string, string | number>) => void;
  /** Start training the graph (after the settings were applied). */
  onTrain?: () => void;
  canEdit?: boolean;
  /** A network is tuned as the whole graph, with its training settings. */
  connections?: Connection[];
  training?: TrainingSettings;
  onApplyTraining?: (patch: Partial<TrainingSettings>) => void;
}

const CLASSICAL_NODE = /^(linear_regression|logistic_regression|decision_tree|random_forest|adaboost|gradient_boosting|knn|naive_bayes|svm|kmeans|density_estimation)$/;

export function TuneView({ projectId, nodes, dataset, active = true, onApply, onTrain, canEdit = true, connections = [], training, onApplyTraining }: TuneViewProps) {
  const engine: "classical" | "neural" = nodes.some((n) => CLASSICAL_NODE.test(n.type)) ? "classical" : "neural";
  const classical = useMemo(() => checkClassicalTune(nodes), [nodes]);
  const node = classical.ok ? classical.node : null;

  // A network is checked by the same planner that trains it, which loads its code generator on demand.
  const neuralGraph = useMemo<NeuralGraph>(() => ({ nodes, connections, training: { epochs: training?.epochs, batchSize: training?.batchSize, modelName: training?.modelName, shuffle: training?.shuffle, earlyStoppingEnabled: training?.earlyStoppingEnabled, earlyStoppingPatience: training?.earlyStoppingPatience } }), [connections, nodes, training]);
  const [neuralChecked, setNeuralChecked] = useState<NeuralCheck | null>(null);
  useEffect(() => {
    let live = true;
    if (engine !== "neural" || !active) return;
    void checkNeuralTune(neuralGraph).then((result) => live && setNeuralChecked(result));
    return () => {
      live = false;
    };
  }, [active, engine, neuralGraph]);
  const neural = engine === "neural" ? neuralChecked : null;
  const checked = useMemo<{ ok: true; space: SearchSpace } | { ok: false; message: string }>(
    () => (engine === "classical" ? (classical.ok ? { ok: true, space: classical.space } : classical) : neural ? neural : { ok: false, message: "Checking the graph…" }),
    [classical, engine, neural],
  );
  const outputNode = nodes.find((n) => n.type === "output");
  const task: "classification" | "regression" = engine === "classical" ? (node ? taskOfNode(node) : "classification") : String(outputNode?.config.taskType ?? "classification") === "regression" ? "regression" : "classification";
  const optimizer = nodes.find((n) => /^(adam|adamw|sgd|rmsprop)$/.test(n.type));
  /** What a setting is now, for "now …" beside it and for a category that is left out. */
  const currentOf = (name: string): string | number | undefined => {
    if (engine === "classical") return node?.config[name];
    if (name === "training.batchSize") return training?.batchSize;
    if (name === "training.epochs") return training?.epochs;
    const dot = name.lastIndexOf(".");
    return nodes.find((n) => n.id === name.slice(0, dot))?.config[name.slice(dot + 1)] ?? (optimizer && name.startsWith(`${optimizer.id}.`) ? optimizer.config.lr : undefined);
  };
  const target = useMemo(() => (dataset ? tuneTarget(nodes, dataset) : null), [nodes, dataset]);
  const classCount = useMemo(() => {
    if (!dataset || !target || task === "regression") return 0;
    return new Set(dataset.records.slice(0, 5000).map((r) => String(r[target]))).size;
  }, [dataset, target, task]);

  const [method, setMethod] = useState<TuneMethod>("tpe");
  // Optuna's Python can run on the Jupyter kernel the person connected (Kaggle, Colab, their own server) instead of in this page. Trials are still trained here.
  const remote = useRemoteRuntimeStore((s) => (s.config && s.kernel && s.status === "ready" ? connectionLabel(s.config) : null));
  const [optunaWhere, setOptunaWhere] = useState<"browser" | "remote">("browser");
  const optunaOnKernel = method === "optuna" && optunaWhere === "remote" && !!remote;
  const [metricChoice, setMetricChoice] = useState<TuneMetric | "">("");
  const metric: TuneMetric = metricChoice && metricInfo(metricChoice).engine === engine && (metricInfo(metricChoice).task === task || metricInfo(metricChoice).task === "any") ? metricChoice : defaultMetric(task, classCount, engine);
  const [trialsText, setTrialsText] = useState("30");
  const [minutesText, setMinutesText] = useState("");
  const [patienceText, setPatienceText] = useState("");
  // Stopping a trial that is clearly behind: a network is judged after each epoch, a classical model on a ninth and a third of the train rows first. Off for a classical model unless
  // asked, since a trial that goes the whole way costs a little more for the extra looks.
  const [stopChoice, setStopChoice] = useState<"auto" | "off" | "median" | "halving">("auto");
  const stopEarly: "off" | "median" | "halving" = stopChoice === "auto" ? (engine === "neural" ? "median" : "off") : stopChoice;
  const [validation, setValidation] = useState("validation");
  const [seedText, setSeedText] = useState("1");
  const [edits, setEdits] = useState<SpaceEdits>({});
  const [showRanges, setShowRanges] = useState(false);

  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!active) return;
    return subscribeProject(() => setTick((t) => t + 1));
  }, [active]);
  // A search is a job in the job centre: it goes on if this screen is left, and can be paused there. This screen finds its own job again from the job store.
  const activeJob = useJobStore(
    useShallow((s) => selectJobsForProject(s, projectId).find((j) => j.kind === "tune" && (j.state === "running" || j.state === "queued") && (j.input as { engine?: string } | undefined)?.engine === engine) ?? null),
  );
  const running = !!activeJob;
  const hasActiveJob = running;
  const status = activeJob?.pause === "paused" ? "Paused. Resume it here or in the job centre." : activeJob?.pause === "pausing" ? "Pausing once the running trial finishes…" : (activeJob?.progress.stage ?? "");
  const past = useMemo(() => {
    void tick;
    // A study saved as "running" is interrupted unless a search in the job centre is working on it now.
    return active ? listStudies(projectId).filter((s) => (engine === "classical" ? s.engine === "classical" && s.algorithm === node?.type : s.engine === "neural")).map((s, i) => (hasActiveJob && i === 0 && s.status === "running" ? s : settle(s))) : [];
  }, [active, engine, hasActiveJob, node, projectId, tick]);

  const [shownId, setShownId] = useState<string | null>(null);
  const [live, setLive] = useState<StudyRecord | null>(null);
  const shown = live && (shownId === null || shownId === live.id) ? live : (past.find((s) => s.id === shownId) ?? past[0] ?? null);
  const [error, setError] = useState<string | null>(null);

  const baseSpace = useMemo<SearchSpace>(() => (checked.ok ? checked.space : { params: [] }), [checked]);
  const currentConfig = useMemo(() => Object.fromEntries(baseSpace.params.flatMap((p) => { const v = currentOf(p.name); return v === undefined ? [] : [[p.name, v]]; })), [baseSpace, engine, node, nodes, training]); // eslint-disable-line react-hooks/exhaustive-deps
  const space = useMemo(() => applyEdits(baseSpace, edits, currentConfig), [baseSpace, edits, currentConfig]);
  const problems = useMemo(() => baseSpace.params.map((p) => editProblem(p, edits[p.name])).filter((p): p is string => !!p), [baseSpace, edits]);
  const maxTrials = Math.max(1, Math.floor(num(trialsText) ?? 30));
  const grid = method === "grid" ? gridSize(space) : 0;
  const plan = VALIDATIONS.find((v) => v.value === validation)!.plan;

  const patchEdit = (name: string, patch: SpecEdit) => setEdits((e) => ({ ...e, [name]: { ...e[name], ...patch } }));

  const start = useCallback(
    (resume?: StudyRecord) => {
      if (!dataset || !target || (engine === "classical" && !node)) return;
      setError(null);
      setShownId(null);
      const minutes = num(minutesText);
      const patience = num(patienceText);
      const common = {
        projectId,
        target,
        dataset: { name: dataset.name, headers: dataset.headers, records: dataset.records },
        method,
        metric,
        maxTrials: method === "grid" ? Math.min(maxTrials, Math.max(1, grid)) : maxTrials,
        timeBudgetMs: minutes && minutes > 0 ? minutes * 60_000 : undefined,
        patience: patience && patience > 0 ? Math.floor(patience) : undefined,
        seed: Math.floor(num(seedText) ?? 1),
        space,
        resume,
        mlSchema: dataset.mlSchema,
        pythonSession: optunaOnKernel ? () => remoteKernelSession() : undefined,
      };
      const job = enqueueLiveJob({
        projectId,
        kind: "tune",
        pausable: true,
        title: `Tune · ${engine === "classical" ? node!.type.replace(/_/g, " ") : "neural network"} · ${dataset.name}`,
        input: { engine, method, metric },
        run: async (ctx) => {
          const wired = {
            ...common,
            signal: ctx.signal,
            pause: ctx.pause,
            onUpdate: (s: StudyRecord) => {
              setLive(s);
              ctx.report({ unit: "steps", done: s.trials.length, total: s.maxTrials, pct: (s.trials.length / Math.max(1, s.maxTrials)) * 100, stage: `Trial ${s.trials.length} of ${s.maxTrials}${s.best ? ` · best ${Number(s.best.value.toPrecision(4))}` : ""}` });
            },
            onStatus: (message: string) => {
              if (message) ctx.report({ stage: message });
            },
          };
          const result =
            engine === "classical"
              ? await runClassicalTune({ ...wired, nodes, nodeId: node!.id, plan, stopEarly })
              : await runNeuralTune({ ...wired, graph: neuralGraph, regression: task === "regression", prune: stopEarly !== "off", pruner: stopEarly === "halving" ? "halving" : "median" });
          setLive(result);
          return { studyId: result.id };
        },
      });
      void awaitJob(job.id).then((finished) => {
        if (finished.state === "failed") setError(finished.error?.message ?? "The search failed.");
      });
    },
    [dataset, engine, grid, maxTrials, metric, method, minutesText, neuralGraph, node, nodes, optunaOnKernel, patienceText, plan, projectId, seedText, space, stopEarly, target, task],
  );

  const latestTrain = useRef(onTrain);
  useEffect(() => {
    latestTrain.current = onTrain;
  });

  const apply = (andTrain: boolean) => {
    if (!shown) return;
    const patch = bestPatch(shown);
    if (!patch) return;
    if (shown.engine === "classical") {
      if (!node) return;
      onApply(node.id, patch);
    } else {
      // A network's settings belong to several layers and to the training settings.
      const split = splitParams(shown.best!.params);
      for (const [nodeId, config] of Object.entries(split.nodes)) onApply(nodeId, config);
      if (Object.keys(split.training).length > 0) onApplyTraining?.(split.training);
    }
    toast.success("Applied the best settings to the graph.", { description: Object.entries(patch).map(([k, v]) => `${k} ${formatParam(v)}`).join(", ") });
    // The graph updates on the next render; training reads the new settings after it.
    if (andTrain) setTimeout(() => latestTrain.current?.(), 150);
  };

  const importance = useMemo(() => (shown ? settingImportance(shown.trials, shown.space) : []), [shown]);
  const [sortBy, setSortBy] = useState<"score" | "trial">("score");

  if (!checked.ok) {
    return <p className="rounded-md border border-dashed p-4 text-xs text-muted-foreground">{checked.message}</p>;
  }

  const blocked = !dataset ? "Choose a dataset above: the search scores each trial on its rows." : dataset.queryBacked ? "This dataset is read in pages, so it cannot be searched on as it is." : !target ? "The dataset has no column to predict." : null;
  const info = metricInfo(metric);
  const done = shown?.trials.length ?? 0;
  const orderedTrials = shown ? [...shown.trials].sort((a, b) => (sortBy === "trial" ? a.number - b.number : (shown.direction === "maximize" ? (b.value ?? -Infinity) - (a.value ?? -Infinity) : (a.value ?? Infinity) - (b.value ?? Infinity)) || a.number - b.number)) : [];
  const gain = shown?.best && shown.baseline ? (shown.direction === "maximize" ? shown.best.value - shown.baseline.value : shown.baseline.value - shown.best.value) : null;
  const settingNames = shown?.space.params.map((p) => p.name) ?? [];
  const canContinue = !!shown && !running && (engine === "neural" ? shown.engine === "neural" : shown.algorithm === node?.type) && shown.trials.length < maxTrials && shown.stopped !== "grid-done";

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-x-4 gap-y-2.5">
        <div className={labelClass}>
          Method
          <Segmented<TuneMethod> size="sm" value={method} onChange={setMethod} options={METHODS.map((m) => ({ value: m.value, label: m.label, title: m.title }))} />
        </div>
        {method === "optuna" && remote && (
          <label className={`${labelClass} w-44`}>
            Run Optuna in
            <select className={selectClass} value={optunaWhere} onChange={(e) => setOptunaWhere(e.target.value as "browser" | "remote")} aria-label="Where Optuna runs" title="Optuna runs in Python. Each trial is still trained in this page.">
              <option value="browser">This browser</option>
              <option value="remote">Connected kernel ({remote})</option>
            </select>
          </label>
        )}
        <label className={`${labelClass} w-36`}>
          Score
          <select className={selectClass} value={metric} onChange={(e) => setMetricChoice(e.target.value as TuneMetric)} aria-label="Score to improve" title={info.note}>
            {metricsFor(task, engine).map((m) => (
              <option key={m.id} value={m.id}>
                {m.label} ({m.direction === "maximize" ? "higher" : "lower"} is better)
              </option>
            ))}
          </select>
        </label>
        <label className={`${labelClass} w-24`}>
          Trials
          <input className={inputClass} inputMode="numeric" value={trialsText} onChange={(e) => setTrialsText(e.target.value)} aria-label="Number of trials" />
        </label>
        <label className={`${labelClass} w-28`}>
          Time limit (min)
          <input className={inputClass} inputMode="decimal" placeholder="none" value={minutesText} onChange={(e) => setMinutesText(e.target.value)} aria-label="Time limit in minutes" />
        </label>
        <label className={`${labelClass} w-28`} title="Stop when this many trials in a row have not beaten the best">
          Stop after (idle)
          <input className={inputClass} inputMode="numeric" placeholder="never" value={patienceText} onChange={(e) => setPatienceText(e.target.value)} aria-label="Stop after trials without improvement" />
        </label>
        <label className={`${labelClass} w-44`} title={engine === "classical" ? "Each trial is tried on a ninth and then a third of the train rows first; one that is clearly behind the others there is stopped, and the time goes to a new trial." : "A trial is judged after some of its epochs; one that is clearly behind the others at that point is stopped, and the time goes to a new trial."}>
          Stop poor trials
          <select className={selectClass} value={stopChoice} onChange={(e) => setStopChoice(e.target.value as typeof stopChoice)} aria-label="Stop poor trials early">
            <option value="auto">{engine === "neural" ? "Below the median (default)" : "Off (default)"}</option>
            {engine === "neural" ? <option value="off">Off</option> : null}
            {engine === "classical" ? <option value="median">Below the median</option> : null}
            <option value="halving">Successive halving</option>
          </select>
        </label>
        <div className={labelClass}>
          Scored on
          {engine === "classical" ? (
            <Segmented<string> size="sm" value={validation} onChange={setValidation} options={VALIDATIONS.map((v) => ({ value: v.value, label: v.label }))} />
          ) : (
            <span className="flex h-7 items-center text-xs normal-case tracking-normal text-foreground" title="Training a network once per fold is too slow, so every trial is scored on the validation rows.">
              Validation rows
            </span>
          )}
        </div>
        <label className={`${labelClass} w-20`}>
          Seed
          <input className={inputClass} inputMode="numeric" value={seedText} onChange={(e) => setSeedText(e.target.value)} aria-label="Seed" />
        </label>
        <div className="flex flex-wrap gap-2">
          <HubButton variant="gradient" size="sm" disabled={!!blocked || running || problems.length > 0} onClick={() => start()}>
            Start search
          </HubButton>
          {canContinue && (
            <HubButton variant="outline" size="sm" onClick={() => start(shown!)}>
              Continue to {maxTrials} trials
            </HubButton>
          )}
          {running && activeJob && (
            <>
              <HubButton variant="outline" size="sm" onClick={() => (activeJob.pause ? resumeJob(activeJob.id) : pauseJob(activeJob.id))}>
                {activeJob.pause ? "Resume" : "Pause"}
              </HubButton>
              <HubButton variant="danger" size="sm" onClick={() => cancelJobById(activeJob.id)}>
                Stop
              </HubButton>
            </>
          )}
        </div>
      </div>

      <div className="text-[11px] text-muted-foreground">
        Tuning <strong className="text-foreground">{engine === "classical" ? node!.type.replace(/_/g, " ") : "the neural network"}</strong> to predict <strong className="text-foreground">{target ?? "?"}</strong>. The test rows are never used. {info.note}
        {method === "grid" && grid > 0 && ` The grid has ${grid} combinations${grid > maxTrials ? `; ${maxTrials} of them are tried, in a shuffled order` : ""}.`}
        <button type="button" className="ml-2 text-primary hover:underline" onClick={() => setShowRanges((v) => !v)}>
          {showRanges ? "Hide settings to search" : "Settings to search"}
        </button>
      </div>

      {showRanges && checked.ok && (
        <div className="grid gap-x-6 gap-y-2 md:grid-cols-2" aria-label="Settings to search">
          {checked.space.params.map((spec) => (
            <RangeRow key={spec.name} spec={spec} edit={edits[spec.name]} current={currentOf(spec.name)} onChange={(patch) => patchEdit(spec.name, patch)} />
          ))}
        </div>
      )}

      {blocked && <p className="text-[11px] text-hub-warn">{blocked}</p>}
      {problems.length > 0 && <p className="text-[11px] text-hub-warn">{problems[0]}</p>}
      {error && (
        <p role="alert" className="text-[11px] text-hub-danger">
          {error}
        </p>
      )}

      {past.length > 1 && (
        <label className="flex items-center gap-2 text-[11px] text-muted-foreground">
          Earlier searches
          <select className={`${selectClass} !w-auto`} value={shown?.id ?? ""} onChange={(e) => setShownId(e.target.value)} aria-label="Earlier searches">
            {past.map((s) => (
              <option key={s.id} value={s.id}>
                {new Date(s.startedAt).toLocaleString()} · {s.method} · {s.trials.length} trials · {s.best ? Number(s.best.value.toPrecision(4)) : "no result"}
              </option>
            ))}
          </select>
        </label>
      )}

      {!shown && !running && (
        <p className="rounded-md border border-dashed p-4 text-xs text-muted-foreground">
          A search tries many settings of this model and keeps the best. Pick a method and a score above and press <strong>Start search</strong>. The settings the model has now are scored first, as the number to beat.
        </p>
      )}

      {shown && (
        <section aria-label="Search result" className="max-w-4xl space-y-4">
          <div>
            <ProgressBar pct={(done / Math.max(1, shown.maxTrials)) * 100} tone={shown.status === "failed" ? "warn" : "gradient"} />
            <p aria-live="polite" className="mt-1 text-[11px] text-muted-foreground">
              {STOP_STATUS[shown.status]} · {done} of {shown.maxTrials} trials · {shown.method === "tpe" ? "Bayesian" : shown.method === "optuna" ? "Optuna" : shown.method} · {shown.validation}
              {running && (shown.engine === "neural" ? " · one at a time" : ` · ${defaultPoolSize()} at a time`)}
            </p>
            {status && <p className="mt-0.5 text-[11px] text-muted-foreground">{status}</p>}
            {shown.message && !running && <p className="mt-0.5 text-[11px] text-muted-foreground">{shown.message}</p>}
          </div>

          <div className="flex flex-wrap items-stretch gap-3">
            <Stat label={`Best ${metricInfo(shown.metric as TuneMetric).label}`} value={shown.best ? fmtScore(shown.best.value) : "–"} />
            <Stat label="Current settings" value={shown.baseline ? fmtScore(shown.baseline.value) : "–"} />
            <Stat label="Change" value={gain === null ? "–" : `${gain >= 0 ? "+" : ""}${fmtScore(gain)}`} tone={gain === null ? undefined : gain > 0 ? "good" : "flat"} />
            {shown.testScore && <Stat label={`On ${shown.testScore.rows.toLocaleString()} test rows`} value={fmtScore(shown.testScore.value)} />}
          </div>
          {shown.testScore && (
            <p className="text-[11px] text-muted-foreground" aria-label="About the test score">
              The test score is the best settings tried once on rows no trial was scored on, so it was not used to choose them. It is the honest number; the best score above is the luckiest of {done} tries.
            </p>
          )}
          {!shown.testScore && shown.testNote && !running && <p className="text-[11px] text-muted-foreground">{shown.testNote}</p>}
          {shown.crossValidation && (
            <div aria-label="Score in each fold" className="space-y-1">
              <p className="text-[11px] text-muted-foreground">
                {shown.crossValidation.leaveOneOut
                  ? `The best settings with each of ${shown.crossValidation.folds.length.toLocaleString()} rows left out in turn: scored over all their predictions together, ${fmtScore(shown.crossValidation.pooled ?? Number.NaN)}.`
                  : `The best settings in each fold: mean ${fmtScore(shown.crossValidation.mean ?? Number.NaN)}${shown.crossValidation.sd !== null ? `, standard deviation ${fmtScore(shown.crossValidation.sd)}` : ""}; over all the folds' predictions together ${fmtScore(shown.crossValidation.pooled ?? Number.NaN)}.`}
              </p>
              {!shown.crossValidation.leaveOneOut && (
                <table className="text-[11px] tabular-nums">
                  <thead>
                    <tr className="text-left text-muted-foreground">
                      <th className="pr-4 font-normal">Fold</th>
                      <th className="pr-4 font-normal">Train rows</th>
                      <th className="pr-4 font-normal">Validation rows</th>
                      <th className="font-normal">{metricInfo(shown.metric as TuneMetric).label}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {shown.crossValidation.folds.map((f) => (
                      <tr key={f.fold}>
                        <td className="pr-4">{f.fold}</td>
                        <td className="pr-4">{f.trainRows.toLocaleString()}</td>
                        <td className="pr-4">{f.validationRows.toLocaleString()}</td>
                        <td>{f.score === null ? "–" : fmtScore(f.score)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          )}
          {shown.warning && (
            <p role="note" className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs">
              {shown.warning}
            </p>
          )}

          {shown.best && (
            <div className="space-y-2">
              <h3 className="text-xs font-semibold">Best settings found (trial {shown.best.number + 1})</h3>
              {gain !== null && gain <= 0 && (
                <p role="note" className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs">
                  None of the {done} trials beat the settings the model has now ({fmtScore(shown.baseline!.value)}). The best of them is shown below. Try more trials, a wider range, or another method before applying anything.
                </p>
              )}
              <table className="text-xs" aria-label="Best settings">
                <tbody>
                  {Object.entries(shown.best.params).map(([name, value]) => (
                    <tr key={name}>
                      <td className="py-0.5 pr-4 text-muted-foreground">{shown.space.params.find((p) => p.name === name)?.label ?? name}</td>
                      <td className="py-0.5 pr-4 font-mono tabular-nums">{formatParam(value)}</td>
                      <td className="py-0.5 text-muted-foreground">{shown.baseline?.params[name] !== undefined ? `now ${formatParam(shown.baseline.params[name])}` : ""}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="flex flex-wrap gap-2">
                <HubButton variant={gain !== null && gain <= 0 ? "outline" : "solid"} size="sm" disabled={!canEdit} onClick={() => apply(false)} title="Put these settings on the graph">
                  {gain !== null && gain <= 0 ? "Apply anyway" : "Apply best settings"}
                </HubButton>
                {onTrain && (
                  <HubButton variant="outline" size="sm" disabled={!canEdit} onClick={() => apply(true)} title="Apply them, then train the model">
                    {gain !== null && gain <= 0 ? "Apply anyway and train" : "Apply and train"}
                  </HubButton>
                )}
              </div>
            </div>
          )}

          <div>
            <h3 className="mb-1 text-xs font-semibold">Score by trial</h3>
            <ProgressPlot trials={shown.trials} direction={shown.direction} baseline={shown.baseline?.value} />
          </div>

          {settingNames.length > 1 && shown.trials.filter((t) => t.value !== null).length >= 2 && (
            <div>
              <h3 className="mb-1 text-xs font-semibold">Every trial across its settings</h3>
              <ParallelPlot trials={shown.trials} space={shown.space} direction={shown.direction} />
              <p className="mt-1 text-[10.5px] text-muted-foreground">One line per trial; the best is drawn thick. A line that skips a setting did not use it (gamma only exists for some kernels).</p>
            </div>
          )}

          {importance.some((i) => i.importance > 0) && (
            <div>
              <h3 className="mb-1 text-xs font-semibold">Which settings matter</h3>
              <ImpactBars items={importance.map((i) => ({ feature: i.label, value: i.importance }))} label="Share of the score's spread explained by each setting" />
              <p className="mt-1 text-[10.5px] text-muted-foreground">A guide from the trials so far: how much of the difference between scores lines up with each setting. More trials make it steadier.</p>
            </div>
          )}

          <div>
            <div className="mb-1 flex items-center gap-3">
              <h3 className="text-xs font-semibold">Trials</h3>
              <Segmented<"score" | "trial"> size="sm" value={sortBy} onChange={setSortBy} options={[{ value: "score", label: "Best first" }, { value: "trial", label: "In order" }]} />
            </div>
            <div className="max-h-64 overflow-auto rounded-md border">
              <table className="w-full text-xs" aria-label="Trials">
                <thead className="sticky top-0 bg-background">
                  <tr className="border-b text-left text-[10px] uppercase tracking-wide text-muted-foreground">
                    <th className="px-2 py-1 font-medium">#</th>
                    <th className="px-2 py-1 text-right font-medium">Score</th>
                    {settingNames.map((n) => (
                      <th key={n} className="px-2 py-1 font-medium">
                        {shown.space.params.find((p) => p.name === n)?.label ?? n}
                      </th>
                    ))}
                    <th className="px-2 py-1 text-right font-medium">Time</th>
                  </tr>
                </thead>
                <tbody>
                  {orderedTrials.map((t) => (
                    <tr key={t.number} className={`border-b last:border-0 ${shown.best?.number === t.number ? "bg-primary/10 font-medium" : ""} ${t.state === "failed" ? "text-hub-danger" : ""}`} title={t.error}>
                      <td className="px-2 py-1 tabular-nums">{t.number + 1}</td>
                      <td className="px-2 py-1 text-right font-mono tabular-nums">{t.value === null ? "failed" : `${fmtScore(t.value)}${t.state === "pruned" ? " (stopped)" : ""}`}</td>
                      {settingNames.map((n) => (
                        <td key={n} className="px-2 py-1 font-mono tabular-nums">
                          {t.params[n] === undefined ? "–" : formatParam(t.params[n])}
                        </td>
                      ))}
                      <td className="px-2 py-1 text-right tabular-nums text-muted-foreground">{(t.durationMs / 1000).toFixed(1)}s</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      )}
      {engine === "classical" && dataset && target && (
        <AutoMlPanel projectId={projectId} target={target} dataset={dataset} metric={metric} plan={plan} method={method} trialsPerAlgorithm={Math.min(maxTrials, 12)} seed={Math.floor(num(seedText) ?? 1)} disabled={!!blocked || running} />
      )}
    </div>
  );
}

const shownNumber = (v: number): string | number => (Number.isNaN(v) ? "" : v);

const fmtScore = (v: number): string => String(Number(v.toPrecision(4)));

function Stat({ label, value, tone }: { label: string; value: string; tone?: "good" | "flat" }) {
  return (
    <span className="flex min-w-[8rem] flex-col gap-0.5 rounded-[9px] border border-border px-3 py-2">
      <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-muted-foreground/80">{label}</span>
      <span className={`font-mono text-sm tabular-nums ${tone === "good" ? "text-hub-success" : ""}`}>{value}</span>
    </span>
  );
}

function RangeRow({ spec, edit, current, onChange }: { spec: ParamSpec; edit: SpecEdit | undefined; current: string | number | undefined; onChange: (patch: SpecEdit) => void }) {
  const off = !!edit?.off;
  const problem = editProblem(spec, edit);
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <label className="flex w-48 items-center gap-2">
        <input type="checkbox" checked={!off} onChange={(e) => onChange({ off: !e.target.checked })} aria-label={`Search ${spec.label ?? spec.name}`} />
        <span className="truncate" title={spec.name}>
          {spec.label ?? spec.name}
        </span>
      </label>
      {spec.kind === "categorical" ? (
        <span className={`flex flex-wrap gap-x-3 gap-y-1 ${off ? "opacity-40" : ""}`}>
          {spec.choices.map((c) => {
            const chosen = edit?.choices ? edit.choices.includes(c) : true;
            return (
              <label key={String(c)} className="flex items-center gap-1">
                <input
                  type="checkbox"
                  disabled={off}
                  checked={chosen}
                  onChange={(e) => {
                    const base = edit?.choices ?? spec.choices;
                    onChange({ choices: e.target.checked ? spec.choices.filter((x) => x === c || base.includes(x)) : base.filter((x) => x !== c) });
                  }}
                />
                {String(c)}
              </label>
            );
          })}
        </span>
      ) : (
        <span className={`flex items-center gap-1.5 ${off ? "opacity-40" : ""}`}>
          <input className={`${inputClass} !w-20`} disabled={off} inputMode="decimal" value={shownNumber(edit?.min ?? spec.min)} onChange={(e) => onChange({ min: num(e.target.value) ?? Number.NaN })} aria-label={`${spec.label ?? spec.name} smallest`} />
          to
          <input className={`${inputClass} !w-20`} disabled={off} inputMode="decimal" value={shownNumber(edit?.max ?? spec.max)} onChange={(e) => onChange({ max: num(e.target.value) ?? Number.NaN })} aria-label={`${spec.label ?? spec.name} largest`} />
          {spec.log && <span className="text-[10px] text-muted-foreground">by ratio</span>}
        </span>
      )}
      {current !== undefined && <span className="text-[10.5px] text-muted-foreground">now {String(current)}</span>}
      {problem && <span className="w-full text-[10.5px] text-hub-warn">{problem}</span>}
    </div>
  );
}
