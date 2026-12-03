"use client";

// The Fine-Tune screen's state: which base model and dataset are chosen, the settings, the plan that
// follows from them (lib/fineTune/plan.ts), and the run — started, stopped, recorded. The screen is
// a view of this; nothing else starts a fine-tune from the UI.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { splitFineTuneDatasets } from "@/lib/fineTune/datasets";
import { FINE_TUNE_DEFAULTS } from "@/lib/fineTune/defaults";
import { loadDatasetRows } from "@/lib/fineTune/load";
import { planFineTune, type BaseChoice, type DatasetChoice, type FineTunePlan } from "@/lib/fineTune/plan";
import { recordFineTune, recordScriptExport } from "@/lib/fineTune/records";
import { fetchHubDetail, type HubModelDetail } from "@/lib/fineTune/hubSearch";
import { runFineTune, type FineTuneSettings } from "@/lib/fineTune/run";
import { listFineTuneRecipes, readFineTuneRecipe, saveFineTuneRecipe } from "@/lib/ml/fineTuneRecipes";
import type { HFModelSelection } from "@/lib/ml/huggingFacePipeline";
import type { ModelArtifactFile } from "@/lib/ml/modelArtifact";
import type { ModelRegistryEntry } from "@/lib/ml/modelRegistry";
import { designOfModel } from "@/lib/ml/modelSaving";
import { getActiveProject, getAsset, getProjectAssets, subscribeProject, type ProjectAsset } from "@/lib/project-store";
import type { DataRegistry } from "@/lib/dataHub/types";
import { OPEN_VIEW_EVENT, consumeOpenViewRequest, peekOpenViewRequest } from "@/lib/studioNavigation";
import { getSavedModels, requestModelArtifact, requestSavedModels, subscribeModelArtifact, subscribeSavedModels } from "@/lib/workspace-store";
import { isFineTuneRunAsset, viewFromAsset, viewFromLive, type LiveRun, type RunStatus, type RunView } from "./runView";
import { useHeadTune, type RunSlot } from "./useHeadTune";
import { useKernelRun } from "./useKernelRun";

/** What a project model's own record says: the target and classes its training run noted. */
function recordedFor(entry: ModelRegistryEntry | undefined) {
  const metadata = entry?.assetId ? getAsset(entry.assetId)?.metadata : undefined;
  return {
    targetColumn: typeof metadata?.targetColumn === "string" ? metadata.targetColumn : undefined,
    classNames: Array.isArray(metadata?.classNames) ? (metadata.classNames as string[]) : undefined,
    featureNames: Array.isArray(metadata?.featureNames) ? (metadata.featureNames as string[]) : undefined,
  };
}

export type ArtifactState = { path: string; status: "loading" | "ready" | "missing"; file: ModelArtifactFile | null };

export type Screen = { kind: "setup" } | { kind: "run"; key: string };

/** What the person set for a Hugging Face script. A column left null falls back to one the dataset suggests;
 *  `labelColumn` undefined means "not chosen yet", and null means "none". */
export interface HubScriptSettings {
  task: string | null;
  textColumn: string | null;
  labelColumn: string | null | undefined;
  loraR: number;
  loraAlpha: number;
  loraDropout: number;
  epochs: number;
  batchSize: number;
  learningRate: number;
}

export function useFineTune(dataRegistry: DataRegistry) {
  // ── Models ────────────────────────────────────────────────────────────────
  const [savedModels, setSavedModels] = useState<ModelRegistryEntry[]>(getSavedModels);
  useEffect(() => {
    const stop = subscribeSavedModels(setSavedModels);
    requestSavedModels();
    return stop;
  }, []);

  const [source, setSource] = useState<"project" | "huggingface">("project");
  // A model another view asked for (a finished run's "Fine-tune") is chosen from the start; the read
  // of it begins as soon as the screen does.
  const [requestedPath] = useState<string | null>(() => (typeof window === "undefined" ? null : (peekOpenViewRequest("finetune")?.target?.modelPath ?? null)));
  const [selectedPath, setSelectedPath] = useState<string | null>(requestedPath);
  const [artifactState, setArtifactState] = useState<ArtifactState | null>(requestedPath ? { path: requestedPath, status: "loading", file: null } : null);
  const [reading, setReading] = useState(0);
  useEffect(() => {
    if (!selectedPath) return;
    requestModelArtifact(selectedPath);
    return subscribeModelArtifact((snapshot) => {
      if (snapshot?.path !== selectedPath) return;
      setArtifactState({ path: selectedPath, status: snapshot.file ? "ready" : "missing", file: snapshot.file });
    });
  }, [selectedPath, reading]);

  // The screen stays mounted, so the same model can be chosen again; every choice reads it afresh.
  const selectModel = useCallback((path: string | null) => {
    setSelectedPath(path);
    setArtifactState(path ? { path, status: "loading", file: null } : null);
    setReading((n) => n + 1);
  }, []);
  const rereadModel = useCallback(() => {
    if (!selectedPath) return;
    setArtifactState({ path: selectedPath, status: "loading", file: null });
    setReading((n) => n + 1);
  }, [selectedPath]);

  const [hub, setHub] = useState<{ selection: HFModelSelection; pipelineTag: string | null } | null>(null);
  // What the Hub says about the chosen model: its size, licence and architecture.
  const [hubDetailState, setHubDetailState] = useState<{ modelId: string; detail: HubModelDetail | null } | null>(null);
  const hubModelId = hub?.selection.modelId;
  useEffect(() => {
    if (!hubModelId) return;
    let cancelled = false;
    fetchHubDetail(hubModelId)
      .then((detail) => !cancelled && setHubDetailState({ modelId: hubModelId, detail }))
      .catch(() => !cancelled && setHubDetailState({ modelId: hubModelId, detail: null }));
    return () => {
      cancelled = true;
    };
  }, [hubModelId]);
  /** Undefined while it is being read; null when the Hub could not say. */
  const hubDetail = hubDetailState && hubDetailState.modelId === hubModelId ? hubDetailState.detail : undefined;
  const entry = savedModels.find((model) => model.path === selectedPath);
  const artifact = artifactState?.path === selectedPath && artifactState.status === "ready" ? artifactState.file : null;

  // ── Data ──────────────────────────────────────────────────────────────────
  const { usable, large, hidden } = useMemo(() => splitFineTuneDatasets(dataRegistry.sources), [dataRegistry.sources]);
  const [datasetId, setDatasetId] = useState<string | null>(null);
  const dataSource = usable.find((candidate) => candidate.id === datasetId) ?? null;
  // A dataset too large for the registry is read when it is chosen, up to a limit (lib/fineTune/load.ts).
  const largeSource = large.find((candidate) => candidate.id === datasetId) ?? null;
  const [largeState, setLargeState] = useState<{ id: string; status: "loading" | "ready" | "failed"; headers: string[]; records: Record<string, unknown>[]; message: string | null } | null>(null);
  const largeId = largeSource?.id;
  const largeVersion = largeSource?.versionId;
  useEffect(() => {
    const projectId = getActiveProject()?.id;
    if (!largeId || !largeVersion || !projectId) return;
    let cancelled = false;
    void loadDatasetRows(projectId, largeId, largeVersion).then((loaded) => {
      if (cancelled) return;
      setLargeState(loaded.ok ? { id: largeId, status: "ready", headers: loaded.headers, records: loaded.records, message: null } : { id: largeId, status: "failed", headers: [], records: [], message: loaded.message });
    });
    return () => {
      cancelled = true;
    };
  }, [largeId, largeVersion]);
  const largeLoad = useMemo(
    () => (largeSource ? (largeState?.id === largeSource.id ? largeState : { id: largeSource.id, status: "loading" as const, headers: [] as string[], records: [] as Record<string, unknown>[], message: null }) : null),
    [largeSource, largeState],
  );
  const dataset = useMemo<DatasetChoice | null>(() => {
    if (dataSource) return { name: dataSource.name, headers: dataSource.headers, records: dataSource.records };
    if (largeSource && largeLoad?.status === "ready") return { name: largeSource.name, headers: largeLoad.headers, records: largeLoad.records };
    return null;
  }, [dataSource, largeSource, largeLoad]);
  /** Where the chosen dataset's rows are in the registry — the id its records are linked to in the project. */
  const datasetAssetId = dataSource?.id ?? largeSource?.id ?? null;

  // ── Settings ──────────────────────────────────────────────────────────────
  const [epochs, setEpochs] = useState<number>(FINE_TUNE_DEFAULTS.epochs);
  const [batchSize, setBatchSize] = useState<number>(FINE_TUNE_DEFAULTS.batchSize);
  const [learningRate, setLearningRate] = useState<number>(FINE_TUNE_DEFAULTS.learningRate);
  const [trainableLayers, setTrainableLayers] = useState<number>(FINE_TUNE_DEFAULTS.trainableLayers);
  const [earlyStopPatience, setEarlyStopPatience] = useState<number>(FINE_TUNE_DEFAULTS.earlyStopPatience);
  const [customName, setCustomName] = useState<string | null>(null);
  const [targetChoice, setTargetChoice] = useState<string | null>(null);
  const settings = useMemo<FineTuneSettings>(() => ({ epochs, batchSize, learningRate, trainableLayers, earlyStopPatience }), [epochs, batchSize, learningRate, trainableLayers, earlyStopPatience]);

  const baseName = hub ? hub.selection.modelId.split("/").pop() : (entry?.name ?? artifact?.modelName);
  const outputName = customName ?? (baseName ? `${baseName}-finetuned` : "finetuned-model");
  // A target the person picked counts only while the dataset still has that column.
  const targetColumn = targetChoice && dataset?.headers.includes(targetChoice) ? targetChoice : null;

  const [hubScript, setHubScript] = useState<HubScriptSettings>({
    task: null,
    textColumn: null,
    labelColumn: undefined,
    loraR: 8,
    loraAlpha: 16,
    loraDropout: 0.05,
    // LoRA runs are short, and take a larger learning rate than continuing a small network.
    epochs: 3,
    batchSize: 8,
    learningRate: 0.0002,
  });

  // ── The plan ──────────────────────────────────────────────────────────────
  const base = useMemo<BaseChoice | null>(() => {
    if (source === "huggingface") return hub ? { source: "huggingface", selection: hub.selection } : null;
    return entry ? { source: "project", entry, artifact, recorded: recordedFor(entry) } : null;
  }, [source, hub, entry, artifact]);
  const plan: FineTunePlan = useMemo(() => planFineTune({ base, dataset, targetColumn }), [base, dataset, targetColumn]);

  // ── The run ───────────────────────────────────────────────────────────────
  const [screen, setScreen] = useState<Screen>({ kind: "setup" });
  const [live, setLive] = useState<LiveRun | null>(null);
  const [waiting, setWaiting] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  const stopper = useRef<(() => void) | null>(null);
  const running = live?.status === "running";

  const start = useCallback(async () => {
    if (running || plan.method !== "continue" || !plan.ready || !plan.facts || !plan.prepared || !artifact || !datasetAssetId) return;
    const facts = plan.facts;
    const rows = plan.prepared;
    const controller = new AbortController();
    abort.current = controller;
    const projectId = getActiveProject()?.id;
    const baseAssetId = entry?.assetId ?? null;
    const classNames = facts.heads[0]?.classNames ?? [];
    const rowSummary = { train: rows.train.length, val: rows.val.length, split: rows.split, droppedMissingTarget: rows.droppedMissingTarget, droppedUnseenLabel: rows.droppedUnseenLabel, leftOut: rows.leftOut };
    const runSettings = settings;
    const name = outputName;
    setWaiting(null);
    setLive({ status: "running", method: "continue", title: name, baseModelName: facts.modelName, encoder: null, phase: null, epochs: [], base: null, outcome: null, settings: runSettings, hyperparams: { epochs: runSettings.epochs, batchSize: runSettings.batchSize, learningRate: runSettings.learningRate, trainableLayers: runSettings.trainableLayers }, classNames, rows: rowSummary, tunedModelAssetId: null, runAssetId: null });
    setScreen({ kind: "run", key: "current" });

    const outcome = await runFineTune({
      artifact,
      facts,
      rows,
      settings: runSettings,
      outputName: name,
      signal: controller.signal,
      onWaiting: setWaiting,
      onEpoch: (point) => {
        setWaiting(null);
        setLive((current) => (current ? { ...current, epochs: [...current.epochs, point] } : current));
      },
      onBase: (measured) => setLive((current) => (current ? { ...current, base: measured } : current)),
    });
    abort.current = null;
    setWaiting(null);
    const recorded = await recordFineTune({ base: { assetId: baseAssetId, name: facts.modelName }, datasetAssetId, facts, rows, settings: runSettings, outputName: name, outcome }, projectId);
    const status: RunStatus = outcome.error ? "failed" : outcome.stopped ? "stopped" : "done";
    setLive((current) =>
      current ? { ...current, status, outcome, tunedModelAssetId: recorded.model?.id ?? null, runAssetId: recorded.trainingRun?.id ?? null } : current,
    );
    if (outcome.error) toast.error("The fine-tune failed.", { description: outcome.error });
    else if (recorded.model) toast.success(`“${recorded.model.name}” was saved in this browser`, { description: outcome.stopped ? "Stopped by you; this is the best epoch so far." : "It is in Deployment, and can be tuned again." });
    else if (outcome.stopped) toast("Stopped. Nothing was kept, there was no validation to say which epoch was best.");
    else if (!outcome.artifact) toast.error("The run finished without producing a model.");
  }, [running, plan, artifact, datasetAssetId, entry, settings, outputName]);

  const stop = useCallback(() => (stopper.current ? stopper.current() : abort.current?.abort()), []);

  // A head tuned on an encoder's vectors makes its run in the same place, and is shown by the same panels.
  const slot = useMemo<RunSlot>(
    () => ({
      running,
      begin: (run) => {
        setLive(run);
        setScreen({ kind: "run", key: "current" });
      },
      patch: (update) => setLive((current) => (current ? update(current) : current)),
      setWaiting,
      setAbort: (controller) => {
        abort.current = controller;
      },
      setStopper: (stopRun) => {
        stopper.current = stopRun;
      },
      clear: () => {
        abort.current = null;
        stopper.current = null;
        setLive(null);
        setScreen({ kind: "setup" });
      },
    }),
    [running],
  );
  const head = useHeadTune({ hub, hubDetail, dataset, datasetAssetId, outputName, slot });
  const kernel = useKernelRun({ slot });

  // ── Runs the project has recorded ─────────────────────────────────────────
  const [revision, setRevision] = useState(0);
  useEffect(() => subscribeProject(() => setRevision((n) => n + 1)), []);
  const recorded = useMemo<RunView[]>(
    () => {
      void revision;
      return getProjectAssets()
        .filter(isFineTuneRunAsset)
        .map((asset) => viewFromAsset(asset, (id) => getAsset(id)))
        .sort((a, b) => b.at - a.at);
    },
    [revision],
  );

  const currentView: RunView | null = live ? viewFromLive(live) : null;
  // The run in this session is shown from its live state; once recorded, the list has it too.
  const listed = recorded.filter((view) => view.key !== live?.runAssetId);
  const viewed: RunView | null = screen.kind === "run" ? (screen.key === "current" ? currentView : (recorded.find((view) => view.key === screen.key) ?? null)) : null;

  const newFineTune = useCallback(() => setScreen({ kind: "setup" }), []);
  const showRun = useCallback((key: string) => setScreen({ kind: "run", key }), []);

  /** Starts a new fine-tune from a model this screen made (or any model of the project). */
  const tuneAgain = useCallback(
    (modelAssetId: string) => {
      const path = savedModels.find((model) => model.assetId === modelAssetId)?.path;
      setSource("project");
      if (path) selectModel(path);
      setCustomName(null);
      setScreen({ kind: "setup" });
    },
    [savedModels, selectModel],
  );

  // The same request, made while the screen is already open.
  useEffect(() => {
    consumeOpenViewRequest("finetune");
    const onOpenView = () => {
      const path = consumeOpenViewRequest("finetune")?.target?.modelPath;
      if (!path) return;
      setSource("project");
      selectModel(path);
      setCustomName(null);
      setScreen({ kind: "setup" });
    };
    window.addEventListener(OPEN_VIEW_EVENT, onOpenView);
    return () => window.removeEventListener(OPEN_VIEW_EVENT, onOpenView);
  }, [selectModel]);

  /** The model graph the chosen model was trained from, when the project still has it. */
  const design = useMemo(() => {
    void savedModels;
    return selectedPath ? designOfModel(selectedPath) : null;
  }, [selectedPath, savedModels]);

  // ── Recipes ───────────────────────────────────────────────────────────────
  const projectId = getActiveProject()?.id ?? null;
  const [recipeRevision, setRecipeRevision] = useState(0);
  const recipes = useMemo<ProjectAsset[]>(() => {
    void recipeRevision;
    void revision;
    return projectId ? listFineTuneRecipes(projectId) : [];
  }, [projectId, recipeRevision, revision]);
  const applyRecipe = useCallback(
    (assetId: string) => {
      const found = projectId ? readFineTuneRecipe(projectId, assetId) : null;
      if (!found) return;
      setEpochs(found.epochs);
      setBatchSize(found.batchSize);
      setLearningRate(found.learningRate);
      setTrainableLayers(found.trainableLayers);
      if (found.targetColumn) setTargetChoice(found.targetColumn);
    },
    [projectId],
  );
  const saveRecipe = useCallback(
    (name: string): boolean => {
      if (!projectId) return false;
      const saved = saveFineTuneRecipe(projectId, name, { epochs, batchSize, learningRate, trainableLayers, ...(targetColumn ? { targetColumn } : {}) });
      setRecipeRevision((n) => n + 1);
      return !!saved;
    },
    [projectId, epochs, batchSize, learningRate, trainableLayers, targetColumn],
  );

  /** Records that the Hugging Face script was exported. */
  const noteScriptExport = useCallback(
    (how: "project" | "zip" | "notebook", task: string) => {
      if (!hub) return;
      const asset = recordScriptExport({
        modelId: hub.selection.modelId,
        task,
        outputName,
        datasetAssetId,
        hyperparams: { epochs: hubScript.epochs, batchSize: hubScript.batchSize, learningRate: hubScript.learningRate, loraR: hubScript.loraR, loraAlpha: hubScript.loraAlpha, loraDropout: hubScript.loraDropout },
        how,
      });
      if (asset) setRevision((n) => n + 1);
    },
    [hub, outputName, datasetAssetId, hubScript],
  );

  return {
    // models
    source,
    setSource,
    savedModels,
    selectedPath,
    selectModel,
    rereadModel,
    artifactState,
    entry,
    hub,
    setHub,
    hubDetail,
    // data
    usable,
    large,
    hidden,
    datasetId,
    setDatasetId,
    dataSource,
    datasetAssetId,
    largeSource,
    largeLoad,
    dataset,
    // settings
    settings,
    setEpochs,
    setBatchSize,
    setLearningRate,
    setTrainableLayers,
    setEarlyStopPatience,
    outputName,
    setCustomName,
    targetColumn,
    setTargetChoice,
    hubScript,
    setHubScript,
    // plan and run
    head,
    kernel,
    plan,
    live,
    running,
    waiting,
    start,
    stop,
    // runs
    listed,
    currentView,
    viewed,
    screen,
    newFineTune,
    showRun,
    tuneAgain,
    design,
    // recipes
    recipes,
    applyRecipe,
    saveRecipe,
    noteScriptExport,
  };
}

export type FineTuneController = ReturnType<typeof useFineTune>;
