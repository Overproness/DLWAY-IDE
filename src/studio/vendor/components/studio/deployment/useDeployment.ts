"use client";

// The Deployment screen's state: which deployment is open, what the model's signature is, the page being designed, the bundle built from
// both, and what the checks and the preview have said about it. The sections of the screen read this and change it; none of them builds
// anything itself.
//
// One rule for the build: it runs after the person stops changing things (not on every keystroke), is refused up front when the browser has no
// room for it, and is stored as the deployment's latest unpublished build, trimming the ones before it (deployment_module_plan.md, 4.11).

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { getActiveProjectId, getAsset, subscribeProject, type ProjectAsset } from "@/lib/project-store";
import { getSavedModels, requestSavedModels, subscribeSavedModels } from "@/lib/workspace-store";
import { browserModelAssetId, importDiskModel, isBrowserModelPath, readBrowserModelArtifact, browserModelPath, registerBrowserModel } from "@/lib/ml/browserModels";
import { readSavedModel } from "@/lib/ml/readSavedModel";
import { designOfModel, openModelDesign, type ModelDesign } from "@/lib/ml/modelSaving";
import type { ModelArtifactFile } from "@/lib/ml/modelArtifact";
import type { ModelRegistryEntry } from "@/lib/ml/modelRegistry";
import { consumeOpenViewRequest, OPEN_VIEW_EVENT, peekOpenViewRequest } from "@/lib/studioNavigation";
import { defaultAppSpec } from "@/lib/deploy/app/defaults";
import { defaultHubAppSpec } from "@/lib/deploy/hub/app";
import { isHubBundle } from "@/lib/deploy/hub/bundle";
import { reviewHubBundle } from "@/lib/deploy/hub/review";
import { buildHubTarget, hubIframeSnippet } from "@/lib/deploy/hub/targets";
import type { HubSource } from "@/lib/deploy/hub/source";
import { resolveAppSpec, type AppSpec } from "@/lib/deploy/app/spec";
import { buildBundle, type BuiltBundle } from "@/lib/deploy/bundle/build";
import { loadPythonRuntime, loadRuntimeFiles, type PythonRuntimeFiles } from "@/lib/deploy/bundle/runtimeFiles";
import { zipBundle } from "@/lib/deploy/bundle/zip";
import { gatherCardFacts } from "@/lib/deploy/facts";
import { recordedAnswersOf, type RunOnnx } from "@/lib/deploy/native";
import { profileForModel, type ModelProfile } from "@/lib/deploy/profile";
import { gatherHeldOut, recordedScore } from "@/lib/deploy/heldOut/gather";
import type { HeldOutInput } from "@/lib/deploy/heldOut/score";
import { findPrep, type FoundPrep } from "@/lib/deploy/prep/find";
import { lowerPrep, type Lowered } from "@/lib/deploy/prep/lower";
import { tokenizerFromPrep } from "@/lib/deploy/prep/tokenizer";
import { checkResult, runChecks, type CheckResult } from "@/lib/deploy/checks/run";
import { reviewBundle, type ReviewItem } from "@/lib/deploy/checks/review";
import { quantizeArtifact } from "@/lib/deploy/quantize";
import {
  DEFAULT_FORMAT,
  DEFAULT_TARGETS,
  ensureDeployment,
  ensureHubDeployment,
  ensureOnnxDeployment,
  getDeployment,
  listDeployments,
  readOnnxFileBytes,
  removeDeployment,
  repointModel,
  stateOf,
  saveCorrections,
  saveRelease,
  saveSettings,
  trimReleases,
  type Deployment,
  type ModelFormat,
  type ReleaseRecord,
} from "@/lib/deploy/records";
import { readOnnxFile } from "@/lib/deploy/import/onnxReader";
import { resolveOnnxSignature } from "@/lib/deploy/import/onnxSignature";
import { resolveSignature } from "@/lib/deploy/signature/resolve";
import type { ResolvedSignature, SignatureCorrections } from "@/lib/deploy/signature/types";
import { estimateBuildBytes, roomForBuild } from "@/lib/deploy/storage";
import { buildTarget, iframeSnippet, type TargetId } from "@/lib/deploy/targets";
import { isPythonTarget, type PythonTargetId } from "@/lib/deploy/targets/python";
import type { BackendMeasurement } from "@/lib/deploy/runtime/measure";
import type { SelfTestReport } from "@/lib/deploy/hub/runtime/app";
import type { TestReport } from "@/lib/deploy/runtime/model";
import { listPipelinePackages, type PipelinePackage } from "@/lib/ml/deploymentPackages";
import { downloadBlob } from "@/lib/download";
import { findNewerModel, type NewerModel } from "@/lib/deploy/newerModel";
import { GitHubPublishError } from "@/lib/deploy/publish/github";
import { HfPublishError } from "@/lib/deploy/publish/huggingface";
import { publishToGitHubPages, publishToGitHubRepo, publishToHuggingFace, publishToHuggingFaceApp, publishToHuggingFaceModel, publishToProjectFolder, unpublishFromGitHubPages, unpublishFromHuggingFace, unpublishFromHuggingFaceApp, unpublishFromHuggingFaceModel, type Destination, type PublishContext, type Sendable } from "@/lib/deploy/publish/run";
import { BLOCKED_BUILD, IDLE_BUILD, NO_VARIANTS, type BuildState } from "./buildState";
import { useOnnxGate } from "./useOnnxGate";
import { useOnnxImportBuild } from "./useOnnxImport";
import { useClassicalBuild, useClassicalModel } from "./useClassical";
import { isClassicalModelAsset } from "@/lib/ml/classical/register";
import { loadKey } from "./previewKey";
import { loadTf } from "./studioTf";
import { useHubBuild, useHubController, useHubFacts, type HubController } from "./useHub";

export type TabId = "inputs" | "app" | "targets" | "checks" | "publish";
export type StartTab = "trained" | "hub" | "file";

const SECTIONS: TabId[] = ["inputs", "app", "targets", "checks", "publish"];
/** The section of a deployment that an open-view request names (from a command in the palette, say). */
const sectionOf = (request: { tab?: string } | null): TabId | null => (request?.tab && (SECTIONS as string[]).includes(request.tab) ? (request.tab as TabId) : null);
export type Screen = { kind: "start" } | { kind: "deployment"; id: string } | { kind: "package"; id: string };

/** How a model on the start screen stands, from its record alone (reading it costs a look at its weights, so it is done lazily). */
export interface Readiness {
  state: "checking" | "ready" | "warning" | "blocked";
  /** One line: what is missing or worth knowing. */
  note: string;
}

/** What the preview frame has said about the bundle it was given. */
export interface FrameState {
  loaded: boolean;
  backend: string | null;
  loadMs: number | null;
  /** The time of the last prediction made in the preview. */
  lastMs: number | null;
  error: string | null;
  tests: TestReport | null;
  measured: BackendMeasurement[] | null;
  /** For a Hugging Face model: what the page's own question to the model came to, on this device. */
  selfTest: SelfTestReport | null;
}

/** What is typed into the page's form in the preview. */
export interface Entered {
  values: Record<string, string | number | boolean>;
  text: string;
}

export interface PreviewApi {
  measure(): Promise<BackendMeasurement[]>;
  runTests(): Promise<TestReport>;
  entered(): Promise<Entered>;
  /** Loads the model if it is not loaded and asks it a question of its own. */
  selfTest(): Promise<SelfTestReport>;
}

export interface Working {
  deployment: Deployment;
  entry: ModelRegistryEntry | null;
  artifact: ModelArtifactFile | null;
  profile: ModelProfile | null;
  resolved: ResolvedSignature | null;
  design: ModelDesign | null;
  /** The newer model of the same name that has been saved since, if there is one. */
  loading: boolean;
  error: string | null;
  /** The algorithm of a classical model; null for any other kind of model. */
  classical: string | null;
}

/** What happened the last time something was sent somewhere, in words: a link when it worked, what to do when it did not. */
export type PublishNote = { destination: Destination; kind: "ok"; message: string } | { destination: Destination; kind: "error"; message: string; fix?: string; link?: string };

export type { BuildState, HubController };
const EMPTY_CORRECTIONS: SignatureCorrections = {};
const EMPTY_FRAME: FrameState = { loaded: false, backend: null, loadMs: null, lastMs: null, error: null, tests: null, measured: null, selfTest: null };
const BUILD_DELAY_MS = 600;

function weightBytesOf(artifact: ModelArtifactFile): number {
  return Math.floor((artifact.weightDataBase64.length * 3) / 4);
}

/** The screen an open-view request asks for: a deployment (by its id), or the pipeline packages; the start screen otherwise. */
function screenFor(request: { tab?: string; target?: Record<string, string> } | null, projectId: string | null, packages: PipelinePackage[]): Screen {
  if (!request) return { kind: "start" };
  const id = request.target?.deploymentId ?? request.target?.assetId;
  if (id && projectId && getDeployment(projectId, id)) return { kind: "deployment", id };
  if (request.tab === "packages" && packages[0]) return { kind: "package", id: packages[0].asset.id };
  return { kind: "start" };
}

/** The Python runtime, read once. A failure is not kept, so the next ask tries again. */
let pythonRuntimeLoad: Promise<PythonRuntimeFiles> | null = null;
function getPythonRuntime(): Promise<PythonRuntimeFiles> {
  if (!pythonRuntimeLoad) {
    pythonRuntimeLoad = loadPythonRuntime().catch((error) => {
      pythonRuntimeLoad = null;
      throw error;
    });
  }
  return pythonRuntimeLoad;
}

export function useDeployment() {
  const projectId = getActiveProjectId();

  // ── The project's records ──
  const [revision, setRevision] = useState(0);
  useEffect(() => subscribeProject(() => setRevision((n) => n + 1)), []);
  const deployments = useMemo(() => {
    void revision;
    return projectId ? listDeployments(projectId) : [];
  }, [projectId, revision]);
  const packages = useMemo<PipelinePackage[]>(() => {
    void revision;
    return projectId ? listPipelinePackages(projectId) : [];
  }, [projectId, revision]);

  const [models, setModels] = useState<ModelRegistryEntry[]>(() => getSavedModels());
  useEffect(() => subscribeSavedModels(setModels), []);
  useEffect(() => {
    requestSavedModels();
  }, []);

  // ── Which screen ──
  // A request to open this view with something chosen (a pipeline's "Open in Deployment", a finished run's "Deploy", the storage manager's way
  // in) is read while rendering, because a lazily loaded view may render more than once before it mounts; it is cleared once mounted.
  const [initial] = useState(() => (typeof window === "undefined" ? null : peekOpenViewRequest("deploy")));
  const [screen, setScreen] = useState<Screen>(() => screenFor(initial, projectId, packages));
  const [tab, setTab] = useState<TabId>(() => sectionOf(initial) ?? "inputs");
  // Which kind of model the start screen is about to take: one you trained, one from Hugging Face, or a file made elsewhere.
  const [startTab, setStartTab] = useState<StartTab>(() => (initial?.tab === "import" ? "file" : "trained"));
  const [starting, setStarting] = useState<string | null>(null);

  const open = useCallback((id: string, nextTab?: TabId) => {
    setScreen({ kind: "deployment", id });
    if (nextTab) setTab(nextTab);
  }, []);

  /** Makes (or finds) the deployment of a model and opens it. A model kept only in the project folder is copied into browser storage first. */
  const deploy = useCallback(
    async (entry: ModelRegistryEntry): Promise<void> => {
      if (!projectId) return void toast.error("Open a project first.");
      setStarting(entry.path);
      try {
        let assetId = entry.assetId ?? (isBrowserModelPath(entry.path) ? browserModelAssetId(entry.path) : null);
        if (!assetId) {
          const artifact = await readSavedModel(entry.path);
          if (!artifact) return void toast.error(`Could not read ${entry.name} from the project folder.`);
          const imported = await importDiskModel(projectId, entry, artifact);
          assetId = imported?.asset.id ?? null;
        }
        if (!assetId) return void toast.error(`${entry.name} could not be kept in this browser, so it cannot be deployed.`);
        const deployment = ensureDeployment(projectId, { modelAssetId: assetId, modelName: entry.name });
        if (!deployment) return void toast.error("The deployment could not be created.");
        open(deployment.asset.id, "inputs");
      } catch (error) {
        toast.error(`Could not start the deployment: ${error instanceof Error ? error.message : String(error)}`);
      } finally {
        setStarting(null);
      }
    },
    [projectId, open],
  );

  /** Deploys the model a project asset holds (a package's model). */
  const deployModelAsset = useCallback(
    async (assetId: string): Promise<void> => {
      const found = models.find((m) => m.path === browserModelPath(assetId));
      if (!found) return void toast.error("That model is not in this browser's model list any more.");
      await deploy(found);
    },
    [models, deploy],
  );

  /** Keeps a model that was brought in from files in this browser, makes its deployment (with what the file could say of how its page should ask) and opens it. */
  const deployImported = useCallback(
    async (artifact: ModelArtifactFile, imported: SignatureCorrections = {}): Promise<boolean> => {
      if (!projectId) {
        toast.error("Open a project first.");
        return false;
      }
      setStarting(artifact.modelName);
      try {
        const registered = await registerBrowserModel(projectId, artifact, { module: "deployment", reuseExisting: true, metadata: { importedFrom: "files" } });
        if (!registered) {
          toast.error(`${artifact.modelName} could not be kept in this browser, so it cannot be deployed.`);
          return false;
        }
        requestSavedModels();
        const deployment = ensureDeployment(projectId, { modelAssetId: registered.asset.id, modelName: artifact.modelName });
        if (!deployment) {
          toast.error("The deployment could not be created.");
          return false;
        }
        if (Object.keys(imported).length > 0 && Object.keys(deployment.corrections).length === 0) saveCorrections(projectId, deployment.asset.id, imported);
        open(deployment.asset.id, "inputs");
        return true;
      } catch (error) {
        toast.error(`Could not bring the model in: ${error instanceof Error ? error.message : String(error)}`);
        return false;
      } finally {
        setStarting(null);
      }
    },
    [projectId, open],
  );

  // The same requests, while the view is mounted, arrive as an event.
  const pendingModel = useRef<string | null>(initial?.target?.modelPath ?? null);
  // Counted up with each request, so what answers it runs even when the list of models did not change.
  const [asked, setAsked] = useState(0);
  useEffect(() => {
    consumeOpenViewRequest("deploy");
    const onOpenView = () => {
      const request = consumeOpenViewRequest("deploy");
      if (!request) return;
      if (request.tab === "import") {
        setScreen({ kind: "start" });
        setStartTab("file");
        return;
      }
      const next = screenFor(request, projectId, packages);
      if (next.kind !== "start") setScreen(next);
      const section = sectionOf(request);
      if (section) setTab(section);
      if (request.target?.modelPath) {
        pendingModel.current = request.target.modelPath;
        setAsked((count) => count + 1);
      }
    };
    window.addEventListener(OPEN_VIEW_EVENT, onOpenView);
    return () => window.removeEventListener(OPEN_VIEW_EVENT, onOpenView);
  }, [projectId, packages]);
  // A model asked for by path is deployed as soon as the model list has it.
  useEffect(() => {
    const wanted = pendingModel.current;
    if (!wanted) return;
    const entry = models.find((m) => m.path === wanted);
    if (entry) {
      pendingModel.current = null;
      void deploy(entry);
    }
  }, [models, deploy]);

  // ── The open deployment ──
  const current = screen.kind === "deployment" ? (deployments.find((d) => d.asset.id === screen.id) ?? null) : null;
  const currentId = current?.asset.id ?? null;
  const modelAssetId = current?.modelAssetId ?? null;
  const entry = modelAssetId ? (models.find((m) => m.path === browserModelPath(modelAssetId)) ?? null) : null;
  // A Hugging Face model's deployment holds what to load and how; the Hub says the rest.
  const hubRecord = current?.hub ?? null;
  const hubSource: HubSource | null = hubRecord?.source ?? null;
  const hubFacts = useHubFacts(hubSource?.modelId ?? null);
  // An ONNX file that was brought in is the deployment's model: there is no TensorFlow.js model behind it.
  const onnxSource = current?.onnx ?? null;

  // The model's files and the profile of its data, read when a deployment is opened. What was read says which model it is for, so a
  // deployment opened next never shows the one before it while its own is still being read.
  const [loaded, setLoaded] = useState<{ id: string; artifact: ModelArtifactFile | null; profile: ModelProfile | null; prep: FoundPrep | null; error: string | null } | null>(null);
  // A classical model is not a TensorFlow.js file: it is read, described and built on its own path.
  const isClassical = !!(projectId && modelAssetId && isClassicalModelAsset(getAsset(modelAssetId, projectId)));
  useEffect(() => {
    if (!projectId || !modelAssetId || isClassical) return;
    let cancelled = false;
    (async () => {
      const file = await readBrowserModelArtifact(projectId, browserModelPath(modelAssetId));
      if (cancelled) return;
      if (!file) {
        setLoaded({ id: modelAssetId, artifact: null, profile: null, prep: null, error: "This model's files are no longer in this browser's storage. Deploy it again from the model list." });
        return;
      }
      const found = await profileForModel(projectId, modelAssetId).catch(() => null);
      // The preprocessing the model was trained behind, where the project says what it was.
      const prep = await findPrep(projectId, modelAssetId, file).catch(() => null);
      if (!cancelled) setLoaded({ id: modelAssetId, artifact: file, profile: found, prep, error: null });
    })().catch((error) => !cancelled && setLoaded({ id: modelAssetId, artifact: null, profile: null, prep: null, error: error instanceof Error ? error.message : String(error) }));
    return () => {
      cancelled = true;
    };
  }, [projectId, modelAssetId, isClassical]);
  const read = loaded && loaded.id === modelAssetId ? loaded : null;
  const artifact = read?.artifact ?? null;
  const profile = read?.profile ?? null;
  const foundPrep = read?.prep ?? null;
  const loadError = read?.error ?? null;
  const loading = !!modelAssetId && !isClassical && !read;

  const modelAsset: ProjectAsset | undefined = (projectId && modelAssetId ? getAsset(modelAssetId, projectId) : undefined) ?? undefined;
  const modelMetadata = modelAsset?.metadata;
  const corrections: SignatureCorrections = current?.corrections ?? EMPTY_CORRECTIONS;
  // The preprocessing written as a program, or the steps that stop it, when the model has a table and the project knows how it was prepared.
  const lowered = useMemo<Lowered | null>(() => (foundPrep && artifact?.featureNames?.length && artifact.modality.input === "tabular" ? lowerPrep(foundPrep.source, artifact.featureNames) : null), [foundPrep, artifact]);
  const prepTokenizer = foundPrep && artifact?.modality.input === "text" ? tokenizerFromPrep(foundPrep.source) : null;
  const prepProgram = lowered?.ok || prepTokenizer ? { lowered: lowered?.ok ? lowered : undefined, rawProfile: foundPrep?.rawProfile, tokenizer: prepTokenizer ?? undefined } : undefined;
  const resolvedTrained = useMemo<ResolvedSignature | null>(
    () => (artifact ? resolveSignature({ artifact, metadata: modelMetadata, profile: profile?.profile, corrections, prep: prepProgram }) : null),
    // `prepProgram` is rebuilt every render from `lowered` and `foundPrep`, which are what it changes with.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [artifact, modelMetadata, profile, corrections, lowered, foundPrep, prepTokenizer],
  );
  const resolvedOnnx = useMemo<ResolvedSignature | null>(() => (onnxSource ? resolveOnnxSignature(onnxSource.info, corrections) : null), [onnxSource, corrections]);
  const classical = useClassicalModel(projectId, isClassical ? modelAssetId : null, corrections);
  const resolved = onnxSource ? resolvedOnnx : isClassical ? classical.resolved : resolvedTrained;
  const usingRaw = !!(resolved && resolved.signature.input.kind === "tabular" && resolved.signature.input.prep);

  const design = modelAssetId ? designOfModel(browserModelPath(modelAssetId)) : null;
  const graphEditedSince = !!design?.changedSince;

  /** What visitors enter: the values as they are in the data, or the numbers the model reads. */
  const setInputMode = useCallback(
    (mode: "raw" | "features") => {
      if (projectId && currentId) saveCorrections(projectId, currentId, { ...corrections, inputs: mode });
    },
    [projectId, currentId, corrections],
  );

  const setCorrections = useCallback(
    (next: SignatureCorrections) => {
      if (projectId && currentId) saveCorrections(projectId, currentId, next);
    },
    [projectId, currentId],
  );

  // ── The page being designed ──
  // What the person has done to the page in this session, by deployment. Before they touch it, the deployment's saved description is the draft.
  const [edited, setEdited] = useState<{ id: string; value: unknown } | null>(null);
  const draft = edited && edited.id === currentId ? edited.value : current?.app;
  const name = current?.name ?? "";
  const hubLicense = hubFacts.facts?.license ?? "";
  const app = useMemo<AppSpec | null>(
    () => (hubSource ? resolveAppSpec(draft, defaultHubAppSpec(hubSource, name, hubLicense)) : resolved ? resolveAppSpec(draft, defaultAppSpec(resolved.signature, name)) : null),
    [hubSource, hubLicense, resolved, draft, name],
  );
  const updateApp = useCallback(
    (change: (spec: AppSpec) => AppSpec) => {
      if (currentId && app) setEdited({ id: currentId, value: change(app) });
    },
    [app, currentId],
  );
  const resetApp = useCallback(() => currentId && setEdited({ id: currentId, value: null }), [currentId]);
  // Only what the person edited is saved: a deployment they have not touched keeps drawing its page from the model.
  const savable = edited && edited.id === currentId ? edited.value : undefined;
  useEffect(() => {
    if (!projectId || !currentId || savable === undefined) return;
    const id = currentId;
    const timer = setTimeout(() => saveSettings(projectId, id, { app: savable }), 500);
    return () => clearTimeout(timer);
  }, [savable, projectId, currentId]);

  // The Python runtime is a few small files read once, for the Python targets.
  const [pythonRuntime, setPythonRuntime] = useState<PythonRuntimeFiles | null>(null);
  useEffect(() => {
    let alive = true;
    void getPythonRuntime().then(
      (runtime) => alive && setPythonRuntime(runtime),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, []);

  // What runs the model and how its weights are stored.
  const format: ModelFormat = current?.format ?? DEFAULT_FORMAT;
  const setFormat = useCallback(
    (patch: Partial<ModelFormat>) => {
      if (projectId && currentId) saveSettings(projectId, currentId, { format: patch });
    },
    [projectId, currentId],
  );
  // The model as it is built: its weights stored at the precision chosen. Every bundle, the ONNX export and the checks are made from this one, so they all give the same numbers.
  const builtArtifact = useMemo(() => {
    if (!artifact) return null;
    try {
      return quantizeArtifact(artifact, format.weights);
    } catch {
      return artifact;
    }
  }, [artifact, format.weights]);
  const gate = useOnnxGate({
    artifact: builtArtifact,
    signature: resolved?.ready && resolved.signature.input.kind !== "audio" ? resolved.signature : null,
    name,
    enabled: !!(builtArtifact && !hubSource),
    identity: [modelAssetId, artifact?.savedAt, format.weights].join("|"),
  });
  const onnxPassed = gate.state.status === "passed";
  const webOnnx = format.web === "onnx" && onnxPassed;
  const pythonOnnx = format.python === "auto" && onnxPassed;

  const targets: TargetId[] = current?.targets ?? DEFAULT_TARGETS;
  const setTargets = useCallback(
    (next: TargetId[]) => {
      if (projectId && currentId) saveSettings(projectId, currentId, { targets: next.length > 0 ? next : DEFAULT_TARGETS });
    },
    [projectId, currentId],
  );
  const rename = useCallback(
    (next: string) => {
      if (projectId && currentId && next.trim()) saveSettings(projectId, currentId, { name: next.trim() });
    },
    [projectId, currentId],
  );

  // ── The build ──
  // The result of the last build, with the key of what it was made from. What is shown follows the inputs: a build that no longer matches
  // them is "building" (the one before it stays in view until the next arrives, so the preview does not blank on every keystroke).
  const [built, setBuilt] = useState<{ key: string; state: BuildState } | null>(null);
  const [nonce, setNonce] = useState(0);
  const signatureKey = resolved ? JSON.stringify(resolved.signature) : "";
  const appKey = app ? JSON.stringify(app) : "";
  // The score the Evaluate step recorded for the model: a run in Model Builder writes it a moment after the model is kept, so a build made before it is made again when it lands.
  const evaluationStamp = projectId && modelAssetId ? (recordedScore(projectId, modelAssetId)?.record.updatedAt ?? 0) : 0;
  const buildKey = [currentId, artifact?.savedAt, signatureKey, appKey, name, nonce, format.weights, webOnnx, pythonOnnx, onnxPassed, format.webgpu, evaluationStamp].join("|");
  const inputsReady = !!(projectId && currentId && artifact && resolved && app);
  const sameDeployment = !!built && built.key.startsWith(`${currentId}|`);
  const trainedBuild: BuildState = !inputsReady ? IDLE_BUILD : !resolved.ready ? BLOCKED_BUILD : built && built.key === buildKey ? built.state : { ...(sameDeployment ? built.state : IDLE_BUILD), status: "building", error: null };
  useEffect(() => {
    if (!projectId || !currentId || !modelAssetId || !artifact || !builtArtifact || !resolved || !app || !resolved.ready) return;
    let cancelled = false;
    const done = (state: BuildState) => !cancelled && setBuilt({ key: buildKey, state });
    const run = async () => {
      try {
        const room = await roomForBuild(projectId, estimateBuildBytes(weightBytesOf(builtArtifact)));
        if (cancelled) return;
        if (!room.ok) return void done({ status: "refused", bundle: null, report: null, error: null, refused: room });
        const tf = await loadTf();
        const runtime = await loadRuntimeFiles();
        const input = { artifact: builtArtifact, signature: resolved.signature, name, app, runtime };
        const bundle = await buildBundle({ ...input, backend: webOnnx ? "onnx" : "tfjs", webgpu: format.webgpu }, tf);
        // The model is loaded here, in TensorFlow.js, to be checked. A bundle that runs on ONNX Runtime is checked on TensorFlow.js's side by this, and on its own by the gate (which ran it in a frame).
        const checked: BuiltBundle = webOnnx ? await buildBundle(input, tf) : bundle;
        // The ONNX form, for the Python apps and the model files, once the export has passed.
        let onnxBundle: BuiltBundle | null = null;
        if (onnxPassed) onnxBundle = webOnnx ? bundle : await buildBundle({ ...input, backend: "onnx" }, tf);
        if (cancelled) return;
        const used = [webOnnx ? "the web app" : "", pythonOnnx ? "the Python apps" : ""].filter(Boolean);
        const extra: CheckResult[] =
          gate.state.status === "passed" && used.length > 0 ? [checkResult("onnx", "ONNX Runtime gives TensorFlow.js's numbers", "passed", `${gate.state.verdict.message} ${used.join(" and ").replace(/^./, (c) => c.toUpperCase())} run${used.length > 1 ? "" : "s"} on it.`)] : [];
        // Rows the model did not learn from, to hold the bundle's score to the one the Evaluate step recorded.
        const gathered = await gatherHeldOut({ projectId, modelAssetId, artifact, signature: resolved.signature, rawVersionId: usingRaw ? foundPrep?.rawVersionId : undefined, changedTargets: usingRaw && lowered?.ok ? lowered.changedTargets : undefined }).catch((error) => ({ ok: false as const, reason: `The held-out rows could not be read: ${error instanceof Error ? error.message : String(error)}`, quiet: false }));
        if (cancelled) return;
        const heldOut: HeldOutInput | string | undefined = gathered.ok ? gathered.input : gathered.quiet ? undefined : gathered.reason;
        const report = await runChecks({ bundle: checked, tf, findings: resolved.findings, prep: usingRaw ? foundPrep?.source : undefined, heldOut, recorded: usingRaw ? null : recordedAnswersOf(projectId, modelAssetId, format.weights), extra });
        if (cancelled) return;
        done({ status: "ready", bundle, report, error: null, refused: null, variants: { python: pythonOnnx ? onnxBundle : null, onnxFile: onnxBundle?.files.find((f) => f.path === "model/model.onnx") ?? null } });
        // Kept as the deployment's latest build, so it shows in the storage manager; the builds before it are let go.
        await saveRelease(projectId, currentId, bundle, report, { modelHash: typeof modelMetadata?.hash === "string" ? modelMetadata.hash : null, destination: "build" });
        await trimReleases(projectId, currentId, getDeployment(projectId, currentId)?.trim);
      } catch (error) {
        done({ status: "error", bundle: null, report: null, error: error instanceof Error ? error.message : String(error), refused: null });
      }
    };
    const timer = setTimeout(run, BUILD_DELAY_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // The deployment record changes whenever a release is stored; only what goes into the build restarts it, which `buildKey` names.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [buildKey, projectId]);
  const rebuild = useCallback(() => setNonce((n) => n + 1), []);
  const hubBuilt = useHubBuild({ projectId, deploymentId: currentId, name, source: hubSource, strings: hubRecord?.strings, app: hubSource ? app : null, facts: hubFacts, nonce });
  const onnxBuilt = useOnnxImportBuild({ projectId, deploymentId: currentId, onnx: onnxSource, resolved: onnxSource ? resolved : null, name, app: onnxSource ? app : null, nonce, webgpu: format.webgpu });
  const classicalBuilt = useClassicalBuild({ projectId, deploymentId: currentId, file: classical.file, modelHash: typeof modelMetadata?.hash === "string" ? modelMetadata.hash : null, resolved: isClassical ? resolved : null, name, app: isClassical ? app : null, nonce });
  const build: BuildState = hubSource ? hubBuilt.build : onnxSource ? onnxBuilt.build : isClassical ? classicalBuilt : trainedBuild;

  // ── What the preview says ──
  // The frame's state belongs to what it was given to run: a page redrawn in place keeps it, a new model or runtime starts it afresh.
  const frameKey = build.bundle ? loadKey(build.bundle) : null;
  const [frameState, setFrameState] = useState<{ key: string | null; state: FrameState }>({ key: null, state: EMPTY_FRAME });
  const frame = frameState.key === frameKey ? frameState.state : EMPTY_FRAME;
  const previewApi = useRef<PreviewApi | null>(null);
  const currentFrameKey = useRef(frameKey);
  useEffect(() => {
    currentFrameKey.current = frameKey;
  });
  const onFrame = useCallback(
    (patch: Partial<FrameState>) =>
      setFrameState((previous) => {
        const key = currentFrameKey.current;
        return { key, state: { ...(previous.key === key ? previous.state : EMPTY_FRAME), ...patch } };
      }),
    [],
  );
  const measure = useCallback(async () => {
    const api = previewApi.current;
    if (!api) return;
    try {
      onFrame({ measured: await api.measure() });
    } catch (error) {
      toast.error(`Could not measure: ${error instanceof Error ? error.message : String(error)}`);
    }
  }, [onFrame]);
  const runFrameTests = useCallback(async () => {
    const api = previewApi.current;
    if (!api) return;
    try {
      onFrame({ tests: await api.runTests() });
    } catch (error) {
      onFrame({ error: error instanceof Error ? error.message : String(error) });
    }
  }, [onFrame]);
  // The bundle's own sample inputs, run in the preview as soon as it has loaded the model.
  useEffect(() => {
    if (!hubSource && frame.loaded && !frame.tests && !frame.error) void runFrameTests();
  }, [hubSource, frame.loaded, frame.tests, frame.error, runFrameTests]);
  // A Hugging Face model is asked a question of its own: once it has loaded by itself (a small one does), and whenever the person asks.
  const runSelfTest = useCallback(async () => {
    const api = previewApi.current;
    if (!api) return;
    try {
      onFrame({ selfTest: await api.selfTest() });
    } catch (error) {
      onFrame({ selfTest: { ok: false, ms: 0, device: "", summary: "", error: error instanceof Error ? error.message : String(error) } });
    }
  }, [onFrame]);
  useEffect(() => {
    if (hubSource && frame.loaded && !frame.selfTest) void runSelfTest();
  }, [hubSource, frame.loaded, frame.selfTest, runSelfTest]);

  const facts = useMemo(() => {
    void revision;
    return projectId && modelAssetId ? gatherCardFacts(projectId, modelAssetId) : {};
  }, [projectId, modelAssetId, revision]);

  const review = useMemo<ReviewItem[]>(() => {
    if (!build.bundle || !app) return [];
    return isHubBundle(build.bundle) ? reviewHubBundle({ bundle: build.bundle, app, targets }) : reviewBundle({ bundle: build.bundle, app, targets, graphEditedSince });
  }, [build.bundle, app, targets, graphEditedSince]);

  // ── What a person does with the result ──
  const download = useCallback(
    async (target?: TargetId) => {
      const bundle = build.status === "ready" ? build.bundle : null;
      if (!bundle || !projectId || !currentId) return;
      const id = target ?? targets[0] ?? "webApp";
      try {
        const out = isHubBundle(bundle) ? buildHubTarget(id, bundle) : buildTarget(id, bundle, facts, isPythonTarget(id) ? await getPythonRuntime() : undefined, build.variants ?? NO_VARIANTS);
        const blob = out.zipped ? new Blob([(await zipBundle(out.files, bundle.stem)) as BlobPart], { type: "application/zip" }) : new Blob([out.files[0].bytes as BlobPart], { type: out.files[0].contentType });
        downloadBlob(blob, out.downloadName);
        if (build.report) {
          await saveRelease(projectId, currentId, bundle, build.report, { modelHash: typeof modelAsset?.metadata?.hash === "string" ? modelAsset.metadata.hash : null, destination: "download" });
          await trimReleases(projectId, currentId, getDeployment(projectId, currentId)?.trim);
        }
      } catch (error) {
        toast.error(`Could not make the download: ${error instanceof Error ? error.message : String(error)}`);
      }
    },
    [build.status, build.bundle, build.report, build.variants, projectId, currentId, targets, facts, modelAsset],
  );

  const copyEmbed = useCallback(async () => {
    if (!build.bundle) return;
    try {
      await navigator.clipboard.writeText(isHubBundle(build.bundle) ? hubIframeSnippet(build.bundle) : iframeSnippet(build.bundle.manifest));
      toast.success("Embed code copied. Replace YOUR-SITE with the address you publish to.");
    } catch {
      toast.error("The browser did not allow copying. Open the Targets section and copy it from there.");
    }
  }, [build.bundle]);

  const remove = useCallback(
    async (id: string) => {
      if (!projectId) return;
      await removeDeployment(projectId, id);
      setScreen({ kind: "start" });
    },
    [projectId],
  );

  // ── Sending it somewhere ──
  const [publishing, setPublishing] = useState<{ destination: Destination; message: string } | null>(null);
  const [publishNote, setPublishNote] = useState<PublishNote | null>(null);
  const publishContext: PublishContext | null = projectId && currentId && app ? { projectId, deploymentId: currentId, modelHash: typeof modelAsset?.metadata?.hash === "string" ? modelAsset.metadata.hash : null, app, facts, python: pythonRuntime ?? undefined, variants: build.variants } : null;
  const noteError = (destination: Destination, error: unknown): PublishNote => {
    if (error instanceof HfPublishError || error instanceof GitHubPublishError) return { destination, kind: "error", message: error.message, fix: error.fix, link: error.link };
    return { destination, kind: "error", message: error instanceof Error ? error.message : String(error) };
  };
  const run = useCallback(
    async (destination: Destination, action: (context: PublishContext, report: (message: string) => void) => Promise<string>) => {
      if (!publishContext || publishing) return;
      setPublishNote(null);
      setPublishing({ destination, message: "Starting…" });
      try {
        const message = await action(publishContext, (progress) => setPublishing({ destination, message: progress }));
        setPublishNote({ destination, kind: "ok", message });
      } catch (error) {
        setPublishNote(noteError(destination, error));
      } finally {
        setPublishing(null);
      }
    },
    // The context is rebuilt each render from values that are in the dependency list below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [publishContext?.projectId, publishContext?.deploymentId, publishContext?.modelHash, appKey, facts, pythonRuntime, publishing, build.variants],
  );
  /** The release to send: what was just built (when its checks passed), or one kept from before. */
  const sendable = (release?: ReleaseRecord): Sendable | null => {
    if (release) return { kind: "release", release };
    // Not a build that an edit has already made out of date: the one before stays in view while the next is made, and is not what the person means.
    if (build.status === "ready" && build.bundle && build.report?.ok) return { kind: "build", bundle: build.bundle, report: build.report };
    return null;
  };
  const publishTo = useCallback(
    (destination: Destination, options: { release?: ReleaseRecord; name?: string; target?: PythonTargetId } = {}) => {
      const what = sendable(options.release);
      if (!what) return setPublishNote({ destination, kind: "error", message: build.status === "building" ? "The page is still being built." : "Publishing is blocked until the checks pass.", fix: build.status === "building" ? "It takes a moment after a change. Try again when the preview has caught up." : "See the Checks section." });
      return run(destination, async (context, report) => {
        const publication =
          destination === "huggingface-space"
            ? await publishToHuggingFace(context, what, { name: options.name, onProgress: report })
            : destination === "huggingface-model"
              ? await publishToHuggingFaceModel(context, what, { name: options.name, onProgress: report })
              : destination === "huggingface-app"
                ? await publishToHuggingFaceApp(context, what, { name: options.name, target: options.target, onProgress: report })
                : destination === "github-repo"
                  ? await publishToGitHubRepo(context, what, { name: options.name, onProgress: report })
                  : destination === "github-pages"
                    ? await publishToGitHubPages(context, what, { name: options.name, onProgress: report })
                    : await publishToProjectFolder(context, what, { name: options.name, onProgress: report });
        return destination === "project-folder" ? `Written to ${publication.url}.` : destination === "huggingface-model" || destination === "github-repo" ? `Published at ${publication.url}.` : `Live at ${publication.url}.`;
      });
    },
    // `sendable` reads the build, which is in the list.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [run, build.status, build.bundle, build.report],
  );
  const unpublishFrom = useCallback(
    (destination: Destination) =>
      run(destination, async (context) => {
        if (destination === "huggingface-space") await unpublishFromHuggingFace(context);
        else if (destination === "huggingface-model") await unpublishFromHuggingFaceModel(context);
        else if (destination === "huggingface-app") await unpublishFromHuggingFaceApp(context);
        else if (destination === "github-pages") await unpublishFromGitHubPages(context);
        return destination === "github-pages" ? "GitHub Pages is switched off. The repository stays." : destination === "huggingface-model" ? "The repository is deleted." : "The Space is deleted.";
      }),
    [run],
  );

  // A later model of the same line, offered with its numbers beside this one's.
  const newer: NewerModel | null = useMemo(() => {
    void revision;
    return projectId && modelAssetId ? findNewerModel(projectId, modelAssetId) : null;
  }, [projectId, modelAssetId, revision]);
  const newerFor = useCallback((deployment: Deployment): NewerModel | null => (projectId && stateOf(deployment) === "published" ? findNewerModel(projectId, deployment.modelAssetId) : null), [projectId]);
  const updateToNewer = useCallback(() => {
    if (projectId && currentId && newer) repointModel(projectId, currentId, { modelAssetId: newer.assetId, modelName: newer.name });
  }, [projectId, currentId, newer]);

  // ── A Hugging Face model ──
  const hub = useHubController({ projectId, deploymentId: currentId, source: hubSource, strings: hubRecord?.strings, facts: hubFacts, built: hubBuilt });

  /** Makes (or finds) the deployment of a classical model and opens it. */
  const deployClassical = useCallback(
    (assetId: string, modelName: string) => {
      if (!projectId) return void toast.error("Open a project first.");
      const deployment = ensureDeployment(projectId, { modelAssetId: assetId, modelName });
      if (!deployment) return void toast.error("The deployment could not be created.");
      open(deployment.asset.id, "inputs");
    },
    [projectId, open],
  );

  // A classical model asked for by path (the Runs tab's Deploy, a pipeline run's): it is not in the model list, and has its own way in.
  useEffect(() => {
    const wanted = pendingModel.current;
    if (!wanted || !projectId || !isBrowserModelPath(wanted)) return;
    const asset = getAsset(browserModelAssetId(wanted), projectId);
    if (!asset || !isClassicalModelAsset(asset)) return;
    pendingModel.current = null;
    deployClassical(asset.id, asset.name);
  }, [asked, projectId, deployClassical]);

  /** Makes (or finds) the deployment of a Hugging Face model for a task and opens it. */
  const deployHub = useCallback(
    (source: HubSource, name?: string): boolean => {
      if (!projectId) {
        toast.error("Open a project first.");
        return false;
      }
      const deployment = ensureHubDeployment(projectId, { source, name });
      if (!deployment) {
        toast.error("The deployment could not be created.");
        return false;
      }
      open(deployment.asset.id, "inputs");
      return true;
    },
    [projectId, open],
  );

  /** Makes (or finds) the deployment of the ONNX file a native run exported, which the project keeps, and opens it. */
  const deployRunOnnx = useCallback(
    async (run: RunOnnx, classNames?: string[]): Promise<boolean> => {
      if (!projectId) {
        toast.error("Open a project first.");
        return false;
      }
      setStarting(run.runAssetId);
      try {
        const bytes = await readOnnxFileBytes(projectId, { fileName: run.fileName, hash: run.hash, size: run.size, info: run.info });
        if (!bytes) {
          toast.error("The ONNX file this run exported is no longer in this browser's storage. Look at the project folder again to bring it back.");
          return false;
        }
        const deployment = await ensureOnnxDeployment(projectId, { fileName: run.fileName, bytes, info: run.info, name: run.runName.replace(/, training$/, ""), runAssetId: run.runAssetId, ...(classNames && classNames.length > 0 ? { corrections: { classNames } } : {}) });
        if (!deployment) {
          toast.error("The exported file could not be kept in this browser, so it cannot be deployed.");
          return false;
        }
        open(deployment.asset.id, "inputs");
        return true;
      } finally {
        setStarting(null);
      }
    },
    [projectId, open],
  );

  /** Keeps an ONNX file that was brought in, makes its deployment and opens it. */
  const deployOnnx = useCallback(
    async (fileName: string, bytes: Uint8Array): Promise<boolean> => {
      if (!projectId) {
        toast.error("Open a project first.");
        return false;
      }
      setStarting(fileName);
      try {
        const deployment = await ensureOnnxDeployment(projectId, { fileName, bytes, info: readOnnxFile(bytes) });
        if (!deployment) {
          toast.error(`${fileName} could not be kept in this browser, so it cannot be deployed.`);
          return false;
        }
        open(deployment.asset.id, "inputs");
        return true;
      } catch (error) {
        toast.error(`Could not bring the model in: ${error instanceof Error ? error.message : String(error)}`);
        return false;
      } finally {
        setStarting(null);
      }
    },
    [projectId, open],
  );

  const working: Working | null = current ? { deployment: current, entry, artifact, profile: isClassical ? classical.profile : profile, resolved, design, loading: isClassical ? classical.loading : loading, error: loadError ?? classical.error ?? onnxBuilt.fileError, classical: isClassical ? (classical.file?.algorithm ?? "") : null } : null;

  return {
    projectId,
    models,
    deployments,
    packages,
    screen,
    setScreen,
    tab,
    setTab,
    startTab,
    setStartTab,
    starting,
    open,
    deploy,
    deployModelAsset,
    deployImported,
    deployOnnx,
    deployRunOnnx,
    deployClassical,
    deployHub,
    hub,
    runSelfTest,
    working,
    corrections,
    setCorrections,
    app,
    updateApp,
    resetApp,
    targets,
    setTargets,
    /** What runs the model (TensorFlow.js or ONNX Runtime) and how its weights are stored, and whether the ONNX export has passed the check that holds it to TensorFlow.js. */
    format,
    setFormat,
    gate,
    /** The model as it is built, with its weights at the chosen precision. */
    builtArtifact,
    rename,
    build,
    rebuild,
    frame,
    onFrame,
    previewApi,
    measure,
    review,
    facts,
    pythonRuntime,
    /** The preprocessing the model was trained behind: what was found, whether it could be written as a program (and which steps stop it when not), and which form visitors are asked for. */
    prep: isClassical ? { found: classical.found, lowered: classical.lowered, usingRaw } : { found: foundPrep, lowered, usingRaw },
    setInputMode,
    download,
    publishing,
    publishNote,
    publishTo,
    unpublishFrom,
    newer,
    newerFor,
    updateToNewer,
    copyEmbed,
    remove,
    openDesign: openModelDesign,
  };
}

export type DeploymentController = ReturnType<typeof useDeployment>;
