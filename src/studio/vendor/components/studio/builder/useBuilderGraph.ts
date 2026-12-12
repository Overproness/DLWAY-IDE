"use client";

// One editing session over a model graph: the graph with its history and selection
// (editorState.ts), the training settings, what the project has stored, and the code generated
// from it all. The canvas and its panels are views of this; nothing else writes the graph.
//
// The graph is a project asset. It is saved shortly after every change, and replaced when the
// project makes a different graph the active one — another project opened, or Research pinning
// the architecture it generated. A pinned architecture is shown, never edited or saved from here:
// its source code is the authority.

import { useCallback, useEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore } from "react";
import { useReactFlow } from "@xyflow/react";
import { toast } from "sonner";
import { activeGraphIsPinned, saveModelGraph } from "@/lib/ml/modelDesigns";
import { getActiveProject, peekProject, subscribeProject, upsertAsset, type ProjectAsset, type StudioProject } from "@/lib/project-store";
import { OPEN_VIEW_EVENT, consumeOpenViewRequest, peekOpenViewRequest } from "@/lib/studioNavigation";
import { applyFileChanges } from "@/lib/workspace-store";
import { EMPTY_GRAPH, editorReducer, initialEditorState, type AddItem } from "./editorState";
import type { Proposal } from "./canvasProposal";
import { connectionRefusal, headDatasetShell, headDimensionFromConfig, headGraphToModelGraph, headInputKind, hubClassNames, hubColumns, hubFamily, hubParts, hubScriptFromGraph, hubTask, hubTaskIsLabelled, isHubGraph, type HeadInput, type HubScript } from "./hubGraph";
import { encoderSupport, type EncoderSupport } from "@/lib/fineTune/head/encoderSupport";
import { embedGraphRows, graphEncoderSpec, type GraphPhase } from "@/lib/fineTune/head/graphData";
import type { ModelEncoderRef } from "@/lib/ml/modelArtifact";
import type { RunDataset } from "@/lib/studio/runConsole";
import { hubFigures, type HubFigures } from "./hubParams";
import { useHubInfo, type HubInfo } from "./useHubInfo";
import { autoLayout, freezeThrough, frozenLayers, nextConnectionId, nextNodeId, parseGraphJson, reachableFromInputs, serializeGraph, subgraph, unfreezeAll, type Area, type ParsedGraph } from "./graph";
import { formatBytes } from "../datahub/ui/format";
import { useMemoryBudget } from "./memoryBudget";
import { applyMemoryFixes as applyFixes, estimateTrainingMemory, type MemoryEstimate, type MemoryFix } from "./memoryEstimate";
import { FIT_VIEW, GRID, NODE_WIDTH } from "./nodeMeta";
import { generatePythonModelCode } from "./pythonCodeGenerator";
import { estimateModelResources, type ModelEstimate } from "./resourceEstimator";
import { useStartingModel } from "./useStartingModel";
import { TEMPLATES, instantiateTemplate } from "./templates";
import { generateTFJSCode, type GenerateTFJSCodeOptions } from "./tfCodeGenerator";
import { trainingFromSaved, type BuilderNodeData, type ModelGraph, type PersistedModelGraph, type RuntimeTarget, type SharedDataset, type TrainingSettings } from "./types";
import { portabilityOf, type Portability } from "@/lib/portable/ir/fromBuilderGraph";
import { onTrainsOnPyTorchChange, trainsOnPyTorch } from "@/lib/portable/engine";
import { inferGraphShapes, shapeContextFor, type GraphFix, type ShapeReport } from "./shapes";
import { validateGraph, type GraphProblem } from "./validation";

const SAVE_DELAY_MS = 350;

export type Generated =
  | { ok: true; code: string; filename: string; requirements: string | null; requirementsFilename: string | null }
  | { ok: false; error: string };

// ─── What the project has stored ────────────────────────────────────────────

const isPinned = activeGraphIsPinned;

const readPinned = () => isPinned(getActiveProject());

function keyOf(project: StudioProject | null): string {
  return `${project?.id ?? ""}|${project?.active.modelGraphId ?? ""}`;
}

interface Stored {
  key: string;
  assetId: string | null;
  /** False when the active asset holds nothing that reads as a graph. */
  valid: boolean;
  graph: ModelGraph;
  training: TrainingSettings;
  gridSnap: boolean;
  viewport: { x: number; y: number; zoom: number } | null;
  savedAt: number | null;
}

function readStored(project: StudioProject | null): Stored {
  const assetId = project?.active.modelGraphId ?? null;
  const asset = assetId ? project?.assets[assetId] : undefined;
  const raw = asset?.metadata.graph as Partial<PersistedModelGraph> | undefined;
  const valid = !!raw && Array.isArray(raw.nodes) && Array.isArray(raw.connections);
  let graph: ModelGraph = valid ? { nodes: raw.nodes!, connections: raw.connections! } : EMPTY_GRAPH;
  // Research writes its architecture as a left-to-right strip; here every model reads top to
  // bottom. Positions of a pinned graph are display only — it is never saved back.
  if (valid && isPinned(project)) graph = autoLayout(graph);
  return {
    key: keyOf(project),
    assetId,
    valid,
    graph,
    training: trainingFromSaved(raw?.training),
    gridSnap: raw?.viewport?.gridSnap ?? true,
    viewport: valid && raw.viewport && !isPinned(project) ? { x: raw.viewport.pan?.x ?? 0, y: raw.viewport.pan?.y ?? 0, zoom: raw.viewport.zoom ?? 1 } : null,
    savedAt: valid ? (asset?.updatedAt ?? null) : null,
  };
}

/** What a model read from JSON left out or could not place, for the message that says it loaded. */
function loadNotes(parsed: Extract<ParsedGraph, { ok: true }>): string[] {
  return [
    parsed.droppedConnections > 0 ? `${parsed.droppedConnections} connection${parsed.droppedConnections === 1 ? "" : "s"} pointing at missing layers left out` : "",
    parsed.unknownTypes.length > 0 ? `unknown layer type${parsed.unknownTypes.length === 1 ? "" : "s"}: ${parsed.unknownTypes.join(", ")}` : "",
  ].filter(Boolean);
}

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

// ─── The session ────────────────────────────────────────────────────────────

interface Options {
  dataset: SharedDataset | null;
  runtimeTarget: RuntimeTarget;
  onGenerateCode?: (code: string, filename?: string) => void;
  /** A training run started from here is in flight; the graph it was generated from stays as it is. */
  runLocked: boolean;
  /** The canvas element: where an unplaced layer lands, and what a fit waits on to be visible. */
  canvas: HTMLElement | null;
}

export function useBuilderGraph({ dataset, runtimeTarget, onGenerateCode, runLocked, canvas }: Options) {
  const { getViewport, setViewport, fitView, screenToFlowPosition } = useReactFlow();

  // A model another view asked the builder to begin from (Fine-Tune's "Tune it as a graph") is the starting
  // weights from the first render. What the project stored stays as it is until the change is saved.
  const [boot] = useState(() => {
    const stored = readStored(getActiveProject());
    const asked = typeof window === "undefined" ? undefined : peekOpenViewRequest("model")?.target?.startFrom;
    return asked && stored.valid ? { ...stored, training: { ...stored.training, startFrom: asked }, savedTraining: stored.training } : { ...stored, savedTraining: stored.training };
  });
  const [state, dispatch] = useReducer(editorReducer, boot.graph, initialEditorState);
  const [training, setTrainingState] = useState(boot.training);
  const [gridSnap, setGridSnap] = useState(boot.gridSnap);
  const [userLocked, setUserLocked] = useState(false);
  const [savedAt, setSavedAt] = useState<number | null>(boot.savedAt);
  const pinned = useSyncExternalStore(subscribeProject, readPinned, () => false);

  const { graph, selected } = state;
  const readOnly = pinned || userLocked || runLocked;

  // What the project last stored or handed over; a save is due when any of these is a new object.
  const savedRef = useRef({ graph: boot.graph, training: boot.savedTraining, gridSnap: boot.gridSnap });
  const adoptedKey = useRef(boot.key);
  const assetIdRef = useRef(boot.assetId);
  const saving = useRef(false);

  // ── Follow the project ────────────────────────────────────────────────────
  useEffect(() => {
    if (boot.viewport) void setViewport(boot.viewport, { duration: 0 });
    else if (boot.graph.nodes.length > 0) void fitView({ ...FIT_VIEW, duration: 0 });
  }, [boot, setViewport, fitView]);

  // Bring the model into view whenever the whole picture changes. This view stays mounted while
  // another one is shown; a fit asked for then waits until the canvas has a size again.
  const revision = state.revision;
  const fitPending = useRef(false);
  useEffect(() => {
    if (revision === 0) return;
    if (canvas && canvas.clientWidth > 0 && canvas.clientHeight > 0) void fitView({ ...FIT_VIEW, duration: 220 });
    else fitPending.current = true;
    // The canvas element is set once, at mount; a fit is asked for by `revision` alone.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revision, fitView]);
  useEffect(() => {
    if (!canvas) return;
    const observer = new ResizeObserver(() => {
      if (!fitPending.current || canvas.clientWidth === 0 || canvas.clientHeight === 0) return;
      fitPending.current = false;
      void fitView({ ...FIT_VIEW, duration: 0 });
    });
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [canvas, fitView]);


  // The request is cleared once this view has mounted, and answered as it arrives while it is open.
  useEffect(() => {
    consumeOpenViewRequest("model");
    const onOpenView = () => {
      const startFrom = consumeOpenViewRequest("model")?.target?.startFrom;
      if (startFrom && !isPinned(getActiveProject())) setTrainingState((current) => ({ ...current, startFrom }));
    };
    window.addEventListener(OPEN_VIEW_EVENT, onOpenView);
    return () => window.removeEventListener(OPEN_VIEW_EVENT, onOpenView);
  }, []);

  /** Writes the graph to the project as its active model graph. Null when there is no project, or
   *  the active graph is a pinned Research architecture. */
  const persist = useCallback((): ProjectAsset | null => {
    const project = getActiveProject();
    if (!project || isPinned(project)) return null;
    saving.current = true;
    try {
      const asset = saveModelGraph(project.id, assetIdRef.current, { graph, training, gridSnap, viewport: getViewport() }, { activate: true });
      if (!asset) return null;
      adoptedKey.current = `${project.id}|${asset.id}`;
      assetIdRef.current = asset.id;
      savedRef.current = { graph, training, gridSnap };
      setSavedAt(asset.updatedAt);
      return asset;
    } finally {
      saving.current = false;
    }
  }, [getViewport, graph, gridSnap, training]);

  // What is on the canvas, for a save that has to happen from an event rather than from a render.
  const latestRef = useRef({ graph, training, gridSnap });
  useEffect(() => {
    latestRef.current = { graph, training, gridSnap };
  });
  /** Saves the graph on the canvas into the project and model it came from, if it has edits not yet saved.
   *  Called as another graph or project is about to take the canvas. */
  const flushLeaving = useCallback(() => {
    const latest = latestRef.current;
    const saved = savedRef.current;
    if (saved.graph === latest.graph && saved.training === latest.training && saved.gridSnap === latest.gridSnap) return;
    if (latest.graph.nodes.length === 0 && !assetIdRef.current) return;
    const [leavingProject] = adoptedKey.current.split("|");
    if (!leavingProject) return;
    saving.current = true;
    try {
      // Another project's open graph is its own business; a new graph in a project with none becomes that project's.
      const left = peekProject(leavingProject);
      const asset = saveModelGraph(leavingProject, assetIdRef.current, { ...latest, viewport: getViewport() }, { activate: !left?.active.modelGraphId });
      if (asset) savedRef.current = latest;
    } finally {
      saving.current = false;
    }
  }, [getViewport]);

  useEffect(
    () =>
      subscribeProject((project) => {
        // Every change to the project arrives here. A different active graph takes the canvas below; an edit made to the open one by something else (the Studio Agent's
        // builder.edit) is taken in as one undoable edit when the canvas has nothing unsaved, so the next autosave cannot write the old graph over it.
        if (saving.current) return;
        if (keyOf(project) === adoptedKey.current) {
          const stored = readStored(project);
          const clean = latestRef.current.graph === savedRef.current.graph && latestRef.current.training === savedRef.current.training;
          if (!stored.valid || !stored.assetId || !clean) return;
          const changed = JSON.stringify(stored.graph) !== JSON.stringify(savedRef.current.graph) || JSON.stringify(stored.training) !== JSON.stringify(trainingFromSaved(savedRef.current.training));
          if (!changed) return;
          savedRef.current = { graph: stored.graph, training: stored.training, gridSnap: savedRef.current.gridSnap };
          dispatch({ type: "edit", graph: stored.graph });
          setTrainingState(stored.training);
          setSavedAt(stored.savedAt);
          return;
        }
        // Edits the autosave timer has not written yet belong to the graph being left. Write them to it,
        // in the project it is in, before another graph takes the canvas.
        flushLeaving();
        const stored = readStored(project);
        // An active asset with no graph in it yet is left alone until it has one.
        if (stored.assetId && !stored.valid) return;
        adoptedKey.current = stored.key;
        assetIdRef.current = stored.assetId;
        savedRef.current = { graph: stored.graph, training: stored.training, gridSnap: stored.gridSnap };
        dispatch({ type: "reset", graph: stored.graph, fit: !stored.viewport });
        setTrainingState(stored.training);
        setGridSnap(stored.gridSnap);
        setSavedAt(stored.savedAt);
        if (stored.viewport) void setViewport(stored.viewport, { duration: 0 });
      }),
    [flushLeaving, setViewport],
  );

  // Autosave. An emptied canvas is saved too once the graph has an asset, so clearing it sticks.
  useEffect(() => {
    if (pinned) return;
    // The graph this save is for belongs to the project graph adopted now. If another one has
    // taken over by the time the timer fires — a project switched in between — this graph must
    // not be written into it.
    const scheduledFor = adoptedKey.current;
    const timer = window.setTimeout(() => {
      if (adoptedKey.current !== scheduledFor) return;
      const saved = savedRef.current;
      if (saved.graph === graph && saved.training === training && saved.gridSnap === gridSnap) return;
      if (graph.nodes.length === 0 && !assetIdRef.current) return;
      persist();
    }, SAVE_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [graph, gridSnap, persist, pinned, training]);

  // ── What the Hugging Face blocks make of the graph ─────────────────────────
  // A graph of the blocks is one of two kinds (hubGraph.ts's hubFamily). With an adapter and a Task head it is written as a Python script and
  // run elsewhere. With layers of its own after the Pretrained model it is a head on the encoder: it trains in the browser, as the ordinary graph
  // that has the encoder's vector for its Input, on a table of the vectors the encoder makes of the texts (or the pictures).
  const hubGraph = useMemo(() => isHubGraph(graph.nodes), [graph.nodes]);
  const headGraph = useMemo(() => hubGraph && hubFamily(graph.nodes) === "head", [graph.nodes, hubGraph]);
  // What the head reads: the encoder chosen has to read the same.
  const inputKind: HeadInput = useMemo(() => headInputKind(graph), [graph]);
  const hubParameters = useMemo(() => (hubGraph ? hubParts(graph) : null), [graph, hubGraph]);
  const hubModelId = String(hubParameters?.model[0]?.config.modelId ?? "").trim();
  const hubInfo = useHubInfo(hubGraph ? hubModelId : "");
  // Whether the chosen model can be an encoder here, once the Hub has said; undefined until then, null when it could not.
  const support = useMemo<EncoderSupport | null | undefined>(() => (!headGraph || !hubModelId ? undefined : hubInfo === undefined ? undefined : hubInfo?.detail ? encoderSupport(hubInfo.detail) : null), [headGraph, hubInfo, hubModelId]);
  // How many numbers the encoder makes of a text or a picture: from its config until it has run, and then as it said.
  const [measured, setMeasured] = useState<{ modelId: string; dimension: number } | null>(null);
  const headDimension = measured && measured.modelId === hubModelId ? measured.dimension : headDimensionFromConfig(hubInfo?.config);
  const encoderRef = useMemo<ModelEncoderRef | null>(
    () => (headGraph && hubModelId && support?.usable && support.kind === inputKind && headDimension ? { ...graphEncoderSpec(inputKind, hubModelId, support.options[0].dtype), dimension: headDimension } : null),
    [headDimension, headGraph, hubModelId, inputKind, support],
  );
  /** The graph the estimate, the memory check, the problems and the code are about: the one the model trains as. */
  const modelGraph = useMemo<ModelGraph>(() => (headGraph ? headGraphToModelGraph(graph, headDimension ?? 1) : graph), [graph, headDimension, headGraph]);
  const modelDataset = useMemo<SharedDataset | null>(() => (headGraph ? headDatasetShell(dataset, graph, headDimension ?? 1) : dataset), [dataset, graph, headDimension, headGraph]);

  // ── Derived ───────────────────────────────────────────────────────────────
  const estimate = useMemo<ModelEstimate | null>(() => (graph.nodes.length === 0 ? null : estimateModelResources(modelGraph.nodes, modelGraph.connections)), [graph.nodes.length, modelGraph]);
  const reachable = useMemo(() => reachableFromInputs(modelGraph), [modelGraph]);
  // What a run needs at the chosen batch size, against what it may use (memoryEstimate.ts, memoryBudget.ts).
  const memory = useMemo<MemoryEstimate | null>(() => (estimate ? estimateTrainingMemory(modelGraph, estimate, training.batchSize) : null), [estimate, modelGraph, training.batchSize]);
  const memoryBudget = useMemoryBudget(runtimeTarget);
  const overBudget = !!memory && memoryBudget.bytes !== null && memory.totalBytes > memoryBudget.bytes;

  // The saved model a run starts from, and which layers would take its weights. The Python target
  // is not handed weights yet, so it never starts from one.
  const start = useStartingModel(training.startFrom, modelGraph, estimate);
  const startName = runtimeTarget === "browser" ? start.name : null;

  // A LoRA graph is not trained here: it is written as a Python script, with the model's
  // own architecture read from the Hub, and what an adapter on it trains worked out from its config.
  const scriptGraph = hubGraph && !headGraph;
  const hubScript = useMemo<HubScript | null>(
    () => (scriptGraph ? hubScriptFromGraph(graph, { epochs: training.epochs, batchSize: training.batchSize, outputDir: training.modelName.trim() || "finetuned-model" }, dataset, hubInfo?.detail ?? null) : null),
    [dataset, graph, hubInfo, scriptGraph, training.batchSize, training.epochs, training.modelName],
  );
  const hub = useMemo<HubSummary | null>(() => {
    if (!scriptGraph || !hubParameters) return null;
    const adapter = hubParameters.adapter[0];
    const { labelColumn } = hubColumns(graph);
    const task = hubTask(graph);
    const classes = labelColumn && dataset?.headers.includes(labelColumn) ? hubClassNames(dataset, labelColumn).length : null;
    const targets = String(adapter?.config.targetModules ?? "")
      .split(",")
      .map((name) => name.trim())
      .filter(Boolean);
    const figures = adapter
      ? hubFigures({ modelType: hubInfo?.detail?.modelType, config: hubInfo?.config, r: Number(adapter.config.r) || 8, targets, task, classes, labelled: hubTaskIsLabelled(task) })
      : null;
    return { modelId: hubModelId, info: hubInfo, script: hubScript, figures, parameters: hubInfo?.detail?.parameters ?? null, hasAdapter: !!adapter };
  }, [dataset, graph, hubInfo, hubModelId, hubParameters, hubScript, scriptGraph]);
  /** What the canvas shows of a head on an encoder: the model, whether it can run here, and the size of its vectors. */
  const head = useMemo<HeadSummary | null>(
    () => (headGraph ? { modelId: hubModelId, input: inputKind, info: hubInfo, support, dimension: headDimension, parameters: hubInfo?.detail?.parameters ?? null, encoder: encoderRef } : null),
    [encoderRef, headDimension, headGraph, hubInfo, hubModelId, inputKind, support],
  );

  const codegenOptions = useMemo<GenerateTFJSCodeOptions>(
    () => ({
      modelName: training.modelName,
      checkpointFrequency: training.checkpointFrequency,
      resume: training.resume,
      epochs: training.epochs,
      batchSize: training.batchSize,
      shuffle: training.shuffle,
      ...(training.xray ? { xray: true, xrayDetailed: !!training.xrayDetailed } : null),
      ...(training.seed !== undefined ? { seed: training.seed } : null),
      earlyStopping: { enabled: training.earlyStoppingEnabled, patience: training.earlyStoppingPatience },
      ...(startName ? { startFrom: { name: startName } } : null),
    }),
    [startName, training],
  );

  /** The training code for the graph as it is now, for the chosen runtime. The generators refuse
   *  some graphs (a branch with no single input, a layer with no faithful mapping); that refusal
   *  is returned, not thrown. */
  const generate = useCallback((overrides?: { modelName?: string; seed?: number; splitSeed?: number }): Generated => {
    const options = overrides ? { ...codegenOptions, ...(overrides.modelName ? { modelName: overrides.modelName } : null), ...(overrides.seed !== undefined ? { seed: overrides.seed } : null), ...(overrides.splitSeed !== undefined ? { splitSeed: overrides.splitSeed } : null) } : codegenOptions;
    try {
      if (hubScript) {
        return hubScript.ok
          ? { ok: true, code: hubScript.bundle.script, filename: "finetune.py", requirements: hubScript.bundle.requirementsTxt, requirementsFilename: "requirements-finetune.txt" }
          : { ok: false, error: hubScript.error };
      }
      if (headGraph) {
        if (!encoderRef) return { ok: false, error: support?.usable === false ? `${hubModelId} cannot be an encoder here. ${support.reason}` : !hubModelId ? "Choose the encoder in the Pretrained model." : support === undefined ? "Reading what the model holds…" : support?.usable && support.kind !== inputKind ? `${hubModelId} reads ${support.kind === "image" ? "pictures" : "text"}, and the ${inputKind === "image" ? "Picture" : "Text"} input reads ${inputKind === "image" ? "pictures" : "text"}. Choose ${inputKind === "image" ? "a picture" : "a text"} encoder.` : !headDimension ? "The size of the encoder's vectors is not known until it has run; Train reads it." : "This encoder cannot be used here." };
        return { ok: true, code: generateTFJSCode(modelGraph.nodes, modelGraph.connections, modelDataset, { ...options, encoder: encoderRef }), filename: "generated_model.js", requirements: null, requirementsFilename: null };
      }
      if (runtimeTarget === "remote") {
        const python = generatePythonModelCode(graph.nodes, graph.connections, dataset, options);
        return { ok: true, code: python.code, filename: python.filename, requirements: python.requirements, requirementsFilename: python.requirementsFilename };
      }
      return { ok: true, code: generateTFJSCode(graph.nodes, graph.connections, dataset, options), filename: "generated_model.js", requirements: null, requirementsFilename: null };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }, [codegenOptions, dataset, encoderRef, graph, headDimension, headGraph, hubModelId, hubScript, inputKind, modelDataset, modelGraph, runtimeTarget, support]);

  // Regenerated a moment after the graph settles, and handed to the Code editor's
  // generated_model file. Debounced: it reaches the Studio's top-level state, which re-renders
  // every mounted view.
  const [generated, setGenerated] = useState<Generated | null>(null);
  // What the editor was last handed. The same code is not handed over twice: the editor saves its
  // session when a file is set, and a save is a project change.
  const pushed = useRef<{ code: string; filename: string } | null>(null);
  const push = useCallback(
    (result: Generated) => {
      setGenerated((current) => (current && current.ok && result.ok && current.code === result.code && current.filename === result.filename ? current : result));
      // A Hugging Face script is offered from the Code tab, with its rows and requirements; it is not written into the project on every edit.
      if (!result.ok || result.filename === "finetune.py" || (pushed.current?.code === result.code && pushed.current.filename === result.filename)) return;
      pushed.current = { code: result.code, filename: result.filename };
      onGenerateCode?.(result.code, result.filename);
    },
    [onGenerateCode],
  );
  useEffect(() => {
    if (pinned || graph.nodes.length === 0) return;
    const timer = window.setTimeout(() => push(generate()), SAVE_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [generate, graph.nodes.length, pinned, push]);
  const code = !pinned && graph.nodes.length > 0 ? generated : null;

  // Whether the design can be carried to another runtime, and what keeps it from being: worked out again on every edit, beside the problems.
  const portability = useMemo<Portability>(() => portabilityOf(graph), [graph]);

  // What flows through every connection, and what is wrong with it: the engine in shapes/, worked out again on every edit.
  // Where Train runs PyTorch, the layers TF.js has no layer for are built and checked by the portable format; the shape report follows that choice.
  const onPyTorch = useSyncExternalStore(onTrainsOnPyTorchChange, trainsOnPyTorch, () => false);
  const shapeReport = useMemo<ShapeReport>(() => inferGraphShapes(graph, shapeContextFor(dataset, graph.nodes, onPyTorch)), [graph, dataset, onPyTorch]);

  const problems = useMemo<GraphProblem[]>(() => {
    const found = validateGraph(graph, dataset, { dimension: headDimension, encoder: support === undefined ? undefined : support ? { usable: support.usable, reason: support.reason, kind: support.kind } : null }, shapeReport, runtimeTarget);
    // A Hugging Face graph says what is wrong itself, in the list below.
    if (code && !code.ok && (!hubGraph || (headGraph && encoderRef))) found.unshift({ id: "codegen", severity: "error", message: `Training code cannot be generated: ${code.error}` });
    for (const [index, warning] of (estimate?.warnings ?? []).entries()) found.push({ id: `resource:${index}`, severity: "warning", message: warning });
    if (overBudget && memory && memoryBudget.bytes !== null) {
      found.push({
        id: "memory",
        severity: "warning",
        message: `Training needs about ${formatBytes(memory.totalBytes)} at batch ${memory.batchSize}, more than the ${formatBytes(memoryBudget.bytes)} budget${memoryBudget.assumed ? " assumed for this device" : ""}. Train shows what would lower it.`,
      });
    }
    if (training.startFrom) {
      const from = start.name ?? "the saved model";
      if (runtimeTarget !== "browser") {
        found.push({ id: "start:runtime", severity: "warning", message: `Starting from ${from} works in the browser runtime only; this run starts from random weights.` });
      } else if (start.status === "missing") {
        found.push({ id: "start:missing", severity: "warning", message: `${from} could not be read, so training would start from random weights. Choose another model in Training, or start from random weights.` });
      } else if (start.plan && start.plan.warm === 0) {
        found.push({ id: "start:none", severity: "warning", message: `None of ${from}'s layers match this graph by name, so training would start from random weights. Open its design from Fine-Tune or Deployment to keep the names.` });
      }
    }
    return found;
  }, [code, dataset, encoderRef, estimate, graph, headDimension, headGraph, hubGraph, memory, memoryBudget, overBudget, runtimeTarget, shapeReport, start, support, training.startFrom]);

  // ── Editing ───────────────────────────────────────────────────────────────

  /** The middle of what the canvas shows, as a point on the canvas. */
  const viewMiddle = useCallback(() => {
    const rect = canvas?.getBoundingClientRect();
    return screenToFlowPosition(rect ? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 } : { x: 400, y: 300 });
  }, [canvas, screenToFlowPosition]);

  /** The part of the canvas on screen that is clear of what floats over its edges — the title,
   *  the toolbar — as a rectangle of the canvas. Null while the canvas is not shown. */
  const viewArea = useCallback((): Area | null => {
    const rect = canvas?.getBoundingClientRect();
    if (!rect || rect.width === 0 || rect.height === 0) return null;
    const from = screenToFlowPosition({ x: rect.left + 24, y: rect.top + 84 }, { snapToGrid: false });
    const to = screenToFlowPosition({ x: rect.right - 24, y: rect.bottom - 76 }, { snapToGrid: false });
    return { left: from.x, top: from.y, right: to.x, bottom: to.y };
  }, [canvas, screenToFlowPosition]);

  /** The canvas point new layers land on when they attach to nothing: the middle of what is shown,
   *  on the grid when layers snap to it. */
  const viewCenter = useCallback(() => {
    const point = viewMiddle();
    const place = (value: number) => (gridSnap ? Math.round(value / GRID) * GRID : Math.round(value));
    return { x: place(point.x - NODE_WIDTH / 2), y: place(point.y - 28) };
  }, [gridSnap, viewMiddle]);

  const addLayers = useCallback(
    (layers: { layer: string; config?: BuilderNodeData["config"]; position?: { x: number; y: number } }[]) => {
      if (readOnly || layers.length === 0) return;
      const items: AddItem[] = layers.map((entry) => ({ ...entry, id: nextNodeId(), connectionId: nextConnectionId() }));
      dispatch({ type: "add", items, center: viewCenter() });
    },
    [readOnly, viewCenter],
  );

  const addLayer = useCallback(
    (layer: string, options?: { config?: BuilderNodeData["config"]; position?: { x: number; y: number } }) => addLayers([{ layer, ...options }]),
    [addLayers],
  );

  const insertLayer = useCallback(
    (connectionId: string, layer: string) => {
      if (readOnly) return;
      dispatch({ type: "insert", connectionId, item: { layer, id: nextNodeId(), connectionId: nextConnectionId() } });
    },
    [readOnly],
  );

  /** A fix the shape engine offered, as one undoable edit. */
  const applyShapeFix = useCallback(
    (fix: GraphFix) => {
      if (readOnly) return;
      dispatch({ type: "fix", fix, ids: { node: nextNodeId(), connection: nextConnectionId() } });
    },
    [readOnly],
  );

  /** A proposal from the command bar (canvasProposal.ts) as one undoable edit. False when the canvas is no longer the one the proposal was made from, or cannot be edited. */
  const applyProposal = useCallback(
    (proposal: Proposal): boolean => {
      if (readOnly || proposal.before !== graph) return false;
      if (proposal.graph !== graph) {
        dispatch({ type: "edit", graph: proposal.graph });
        if (proposal.added.length > 0) dispatch({ type: "select", ids: proposal.added });
      }
      if (proposal.training) setTrainingState((current) => ({ ...current, ...proposal.training }));
      return true;
    },
    [graph, readOnly],
  );

  const remove = useCallback(
    (ids: string[], connections: string[] = []) => {
      if (!readOnly) dispatch({ type: "remove", ids, connections });
    },
    [readOnly],
  );

  const duplicateSelected = useCallback(() => {
    if (!readOnly) dispatch({ type: "duplicate", seed: nextNodeId() });
  }, [readOnly]);

  const updateConfig = useCallback(
    (id: string, patch: BuilderNodeData["config"]) => {
      if (!readOnly) dispatch({ type: "config", id, patch, at: Date.now() });
    },
    [readOnly],
  );

  const connect = useCallback(
    (from: string, fromPort: number, to: string, toPort: number) => {
      if (readOnly) return;
      // The Hugging Face blocks have rules about what meets what (a LoRA fine-tune, or a head on the encoder); say why a link is not made.
      const reason = connectionRefusal(graph.nodes, from, to, graph.connections);
      if (reason) {
        toast.error(`Not connected. ${reason}`);
        return;
      }
      dispatch({ type: "connect", id: nextConnectionId(), from, fromPort, to, toPort });
    },
    [graph.connections, graph.nodes, readOnly],
  );

  const moveNodes = useCallback(
    (positions: Record<string, { x: number; y: number }>) => {
      if (!readOnly) dispatch({ type: "move", positions });
    },
    [readOnly],
  );

  /** Freezes a layer and everything above it: a model's earlier layers kept as a base to build on. One undo step. */
  const freezeAbove = useCallback(
    (id: string) => {
      if (!readOnly) dispatch({ type: "edit", graph: freezeThrough(graph, id) });
    },
    [graph, readOnly],
  );
  /** Every layer trains again. */
  const unfreeze = useCallback(() => {
    if (!readOnly) dispatch({ type: "edit", graph: unfreezeAll(graph) });
  }, [graph, readOnly]);
  const frozenCount = useMemo(() => frozenLayers(graph).length, [graph]);

  const select = useCallback((ids: string[]) => dispatch({ type: "select", ids }), []);
  /** The canvas saying what was picked on it; `select` is for everything else. */
  const selectOnCanvas = useCallback((ids: string[]) => dispatch({ type: "select", ids, fromCanvas: true }), []);
  const selectAll = useCallback(() => dispatch({ type: "select", ids: graph.nodes.map((node) => node.id) }), [graph]);
  const undo = useCallback(() => {
    if (!readOnly) dispatch({ type: "undo" });
  }, [readOnly]);
  const redo = useCallback(() => {
    if (!readOnly) dispatch({ type: "redo" });
  }, [readOnly]);
  const layout = useCallback(() => {
    if (!readOnly) dispatch({ type: "layout" });
  }, [readOnly]);

  const loadTemplate = useCallback(
    (index: number) => {
      const template = TEMPLATES[index];
      if (!template || readOnly) return;
      // Templates carry their own, wider-spaced coordinates; they go on the canvas in the builder's grid.
      dispatch({ type: "replace", graph: autoLayout(instantiateTemplate(template)) });
      // A template that is meant to be run with particular settings brings them.
      if (template.training) setTrainingState((current) => ({ ...current, ...template.training }));
      toast.success(`Loaded the ${template.name} template`);
    },
    [readOnly],
  );

  /** Replaces the canvas with an exported model. Returns what stopped it, or null once loaded. */
  const importJson = useCallback(
    (text: string): string | null => {
      if (readOnly) return "This canvas is read-only right now.";
      const parsed = parseGraphJson(text);
      if (!parsed.ok) return parsed.error;
      dispatch({ type: "replace", graph: parsed.graph });
      const notes = loadNotes(parsed);
      const summary = `Loaded ${parsed.graph.nodes.length} layers and ${parsed.graph.connections.length} connections`;
      if (notes.length > 0) toast.warning(`${summary}: ${notes.join("; ")}.`);
      else toast.success(`${summary}.`);
      return null;
    },
    [readOnly],
  );

  const exportJson = useCallback(() => serializeGraph(graph), [graph]);

  /** Makes memory fixes: the graph edits as one undo step, and the batch size. False when nothing changed. */
  const applyMemoryFixes = useCallback(
    (fixes: readonly MemoryFix[]): boolean => {
      if (readOnly || fixes.length === 0) return false;
      const next = applyFixes(graph, training.batchSize, fixes, () => ({ node: nextNodeId(), connection: nextConnectionId() }));
      const changed = next.graph !== graph || next.batchSize !== training.batchSize;
      if (next.graph !== graph) dispatch({ type: "edit", graph: next.graph });
      if (next.batchSize !== training.batchSize) setTrainingState((current) => ({ ...current, batchSize: next.batchSize }));
      return changed;
    },
    [graph, readOnly, training.batchSize],
  );

  /** The selected layers and the connections between them, as the JSON an export writes — what a
   *  copy puts on the clipboard. Null with nothing selected. */
  const copySelection = useCallback((): { json: string; layers: number } | null => {
    const part = subgraph(graph, new Set(selected));
    return part.nodes.length === 0 ? null : { json: serializeGraph(part), layers: part.nodes.length };
  }, [graph, selected]);

  /** Adds the layers in `text` — a copy, or a whole exported model — to what is on the canvas:
   *  around `at` (a point on the screen) when there is one, else in the middle of what is shown.
   *  Returns what stopped it, or null once they are there, selected. */
  const pasteJson = useCallback(
    (text: string, at?: { x: number; y: number } | null): string | null => {
      if (readOnly) return "This canvas is read-only right now.";
      const parsed = parseGraphJson(text);
      if (!parsed.ok) return parsed.error;
      if (parsed.graph.nodes.length === 0) return "That model has no layers in it.";
      dispatch({ type: "paste", graph: parsed.graph, center: at ? screenToFlowPosition(at, { snapToGrid: false }) : viewMiddle(), seed: nextNodeId(), grid: gridSnap ? GRID : null, within: viewArea() });
      const notes = loadNotes(parsed);
      const links = parsed.graph.connections.length;
      const summary = `Pasted ${count(parsed.graph.nodes.length, "layer")}${links > 0 ? ` and ${count(links, "connection")}` : ""}`;
      if (notes.length > 0) toast.warning(`${summary}: ${notes.join("; ")}.`);
      else toast.success(`${summary}.`);
      return null;
    },
    [gridSnap, readOnly, screenToFlowPosition, viewArea, viewMiddle],
  );

  const setTraining = useCallback(
    (patch: Partial<TrainingSettings>) => {
      if (!pinned) setTrainingState((current) => ({ ...current, ...patch }));
    },
    [pinned],
  );

  /** "Generate Code": saves the graph, records the generated file as a project asset derived from
   *  it, and writes the Python requirements next to a remote target's script. */
  const publishCode = useCallback((): Generated | null => {
    if (pinned) {
      toast.info("Edit the pinned model in Research Configuration or Code.");
      return null;
    }
    const result = generate();
    if (!result.ok) {
      toast.error(`Training code cannot be generated: ${result.error}`);
      return result;
    }
    // A Hugging Face fine-tune leaves as a bundle — script, requirements, rows — from the Code tab.
    if (hubGraph) {
      persist();
      toast.info("The script is in the Code tab: add it to the project with its rows, or download it as a script or a notebook.");
      return result;
    }
    const graphAsset = persist();
    const project = getActiveProject();
    if (graphAsset && project) {
      const existing = Object.values(project.assets).find((asset) => asset.type === "generatedCode" && asset.metadata.modelGraphId === graphAsset.id);
      upsertAsset({
        id: existing?.id,
        type: "generatedCode",
        name: `${training.modelName.trim() || "Model"} training code`,
        status: "ready",
        module: "code",
        inputs: [graphAsset.id, ...(project.active.datasetId ? [project.active.datasetId] : [])],
        metadata: { path: result.filename, modelGraphId: graphAsset.id, datasetId: project.active.datasetId, generatedAt: Date.now() },
      });
    }
    if (result.requirements && result.requirementsFilename) applyFileChanges({ [result.requirementsFilename]: result.requirements });
    // Asked for by name, so the editor gets the file even if it already has this code.
    pushed.current = null;
    push(result);
    toast.success(runtimeTarget === "remote" ? "Python training code generated with remote requirements." : "TF.js training code generated for the browser.");
    return result;
  }, [generate, hubGraph, persist, pinned, push, runtimeTarget, training.modelName]);

  /** For a head on an encoder, what Train does before it runs anything: the encoder reads the dataset's texts or pictures (downloaded the first time),
   *  and the training code is generated for the table of vectors that makes. Nothing is read for any other graph. */
  const prepareHeadRun = useCallback(
    async (onPhase?: (phase: GraphPhase) => void, signal?: AbortSignal, overrides?: { modelName?: string; seed?: number }): Promise<{ ok: true; generated: Extract<Generated, { ok: true }>; dataset: RunDataset; rows: number; dropped: number; unreadable: number } | { ok: false; error: string }> => {
      if (!headGraph) return { ok: false, error: "This graph is not a head on an encoder." };
      const noun = inputKind === "image" ? "pictures" : "texts";
      if (!dataset) return { ok: false, error: `Bind a dataset: the encoder reads its ${noun}.` };
      if (!hubModelId || !support?.usable || support.kind !== inputKind) return { ok: false, error: support?.usable === false ? `${hubModelId} cannot be an encoder here. ${support.reason}` : `Choose ${inputKind === "image" ? "a picture" : "a text"} encoder in the Pretrained model.` };
      const { inputColumn, labelColumn } = hubColumns(graph);
      if (!inputColumn || !labelColumn) return { ok: false, error: inputKind === "image" ? "Choose the picture column in the Picture input, and the column of classes in the Output." : "Choose the text column in the Text input, and the column of classes in the Output." };
      try {
        const embedded = await embedGraphRows({
          spec: graphEncoderSpec(inputKind, hubModelId, support.options[0].dtype),
          dataset,
          inputColumn,
          labelColumn,
          onPhase,
          signal,
        });
        setMeasured({ modelId: hubModelId, dimension: embedded.encoder.dimension });
        const ordinary = headGraphToModelGraph(graph, embedded.encoder.dimension);
        const table = { ...embedded.dataset, rows: embedded.dataset.records.map((record) => embedded.dataset.headers.map((header) => record[header])) };
        const code = generateTFJSCode(ordinary.nodes, ordinary.connections, table, { ...codegenOptions, ...(overrides?.modelName ? { modelName: overrides.modelName } : null), ...(overrides?.seed !== undefined ? { seed: overrides.seed } : null), encoder: embedded.encoder });
        return { ok: true, generated: { ok: true, code, filename: "generated_model.js", requirements: null, requirementsFilename: null }, dataset: embedded.dataset, rows: embedded.rows, dropped: embedded.dropped, unreadable: embedded.unreadable };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    },
    [codegenOptions, dataset, graph, headGraph, hubModelId, inputKind, support],
  );

  return {
    graph,
    nodes: graph.nodes,
    connections: graph.connections,
    selected,
    selectionRevision: state.selectionRevision,
    canUndo: state.past.length > 0,
    canRedo: state.future.length > 0,
    estimate,
    start,
    hub,
    head,
    prepareHeadRun,
    codegenOptions,
    memory,
    memoryBudget,
    overBudget,
    applyMemoryFixes,
    reachable,
    problems,
    shapeReport,
    portability,
    code,
    training,
    setTraining,
    gridSnap,
    setGridSnap,
    userLocked,
    setUserLocked,
    pinned,
    readOnly,
    savedAt,
    addLayer,
    addLayers,
    insertLayer,
    applyShapeFix,
    applyProposal,
    remove,
    duplicateSelected,
    freezeAbove,
    unfreeze,
    frozenCount,
    updateConfig,
    connect,
    moveNodes,
    select,
    selectOnCanvas,
    selectAll,
    undo,
    redo,
    layout,
    loadTemplate,
    importJson,
    exportJson,
    copySelection,
    pasteJson,
    generate,
    publishCode,
    persist,
  };
}

/** What the canvas shows of a Hugging Face graph: the model, the script it is written as, and the sizes. */
export interface HubSummary {
  modelId: string;
  /** What the Hub says about the model: undefined while it is being read, null when it has nothing. */
  info: HubInfo | null | undefined;
  script: HubScript | null;
  /** What the adapter trains, worked out from the model's config; null where that cannot be said exactly. */
  figures: HubFigures | null;
  /** The model's own total, as the Hub reports it. */
  parameters: number | null;
  hasAdapter: boolean;
}

/** What the canvas shows of a head on an encoder. */
export interface HeadSummary {
  modelId: string;
  /** What the head reads: texts, or pictures (a Picture input). */
  input: HeadInput;
  /** What the Hub says about the model: undefined while it is being read, null when it has nothing. */
  info: HubInfo | null | undefined;
  /** Whether it can be an encoder here: undefined while the Hub is being asked, null when it could not say. */
  support: EncoderSupport | null | undefined;
  /** How many numbers the encoder makes of a text or a picture; null until its config (or a run) says. */
  dimension: number | null;
  /** The model's own total, as the Hub reports it. */
  parameters: number | null;
  /** The encoder as a model trained on it would record it; null while anything it needs is not known. */
  encoder: ModelEncoderRef | null;
}

export type BuilderController = ReturnType<typeof useBuilderGraph>;
