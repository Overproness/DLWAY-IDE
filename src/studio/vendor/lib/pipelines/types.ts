// Pipelines module — P0 contracts spike. Pure TypeScript interfaces, zero runtime logic and zero
// imports beyond types, so this file is safe to import from anywhere (adapters, future UI, tests)
// without pulling in a runtime dependency. See pipelines_module_plan.md sections 6.2, 8.1, 8.3, 9.3.
//
// Scope: this is the P0 "contracts and integration spike" — define the shared vocabulary the rest
// of the plan's adapters/resolver/coordinator will use, and prove it against one real adapter
// (adapters/recipeAdapter.ts). It does not implement storage, a DAG compiler, or a run coordinator.

// ── §8.3 Typed artifact/port kinds ──────────────────────────────────────────────────────────────

export type ArtifactKind =
  | "Dataset"
  | "DatasetPartitions"
  | "FittedPreprocessing"
  | "ModelArtifact"
  | "MetricSet"
  | "ValidationReport"
  | "PredictionDataset"
  | "ReportSnapshot"
  | "FileSet"
  | "DeploymentPackage"
  | "Decision";

/** A reference to a produced or consumed artifact — never the bytes themselves. Large content
 *  (dataset rows, model weights) stays in existing project storage; this only points at it. */
export interface ArtifactReference {
  kind: ArtifactKind;
  projectId: string;
  assetId?: string;
  versionId?: string;
  contentHash?: string;
  path?: string;
  producedByOperationId?: string;
  completeness?: "full" | "sample" | "unknown";
  /** A short human description of what this artifact is ("3 steps · fitted on 105 train rows"),
   *  shown in run details; never used to identify or resolve it. */
  label?: string;
}

// ── §6.2 Shared operation/adapter contract ──────────────────────────────────────────────────────

/** What a port carries. "Any" is only for control-flow steps (branch, merge): whatever arrives keeps its own kind. */
export type PortKind = ArtifactKind | "Any";

export interface PortSchema {
  name: string;
  kind: PortKind;
  required: boolean;
}

export type SideEffectClass = "read-only" | "writes-artifact" | "external-write";

export interface ValidateIssue {
  severity: "error" | "warning";
  message: string;
  portName?: string;
}

export interface ValidateResult {
  ok: boolean;
  issues: ValidateIssue[];
}

/** What an adapter's validate() may need to know about the node's place in its graph. */
export interface ValidateContext {
  /** Names of this node's input ports that have an incoming data edge. */
  connectedInputPorts: string[];
}

/** Where a node publishes its output dataset. `dedicated` (the default) uses a dataset created for
 *  this node on its first run and appends a version on every later run — inputs are never written
 *  to; `existing` appends to a dataset the user picked (never one of the node's own inputs). */
export type DatasetOutputPolicy =
  | { mode: "dedicated"; name?: string }
  | { mode: "existing"; datasetId: string };

/** §11.1's capability matrix rows — see capabilities.ts for the actual data. */
export type CapabilityName =
  | "manualExecution"
  | "continueWhenPanelOpen"
  | "executeWhileProjectSwitched"
  | "runWhileBrowserClosed"
  | "wallClockSchedule"
  | "datasetVersionEvent"
  | "arbitraryFileWatching"
  | "incomingWebhookCdc"
  | "nativePythonCuda";

export interface ExecuteContext<TConfig = unknown> {
  projectId: string;
  /** The pipeline definition this run belongs to — keys a node's dedicated output dataset. */
  definitionId: string;
  runId: string;
  nodeId: string;
  attemptId: string;
  config: TConfig;
  inputs: Record<string, ArtifactReference>;
  parameters?: Record<string, unknown>;
  /** The run's variables so far: what the steps before this one set (a "Set variables" step), on top of the parameter values. */
  variables?: Record<string, ParameterValue>;
  /** Adapter-specific runtime dependencies (e.g. an EngineHandle for a Data Hub adapter). Typed
   *  loosely here on purpose — P1's coordinator is what will standardize this per adapter kind. */
  runtimeServices?: Record<string, unknown>;
  /** The graphs (Model Builder, PrepFlow) the revision pinned when it was published, by asset id. A step reads
   *  its graph from here in preference to the live asset, so editing the source never changes a published revision. */
  pinnedAssets?: Record<string, unknown>;
  cancellationSignal?: AbortSignal;
  onProgress?: (fraction: number | null, message?: string) => void;
  onLog?: (level: "info" | "warn" | "error", message: string) => void;
  /** Required for any adapter whose sideEffects is not "read-only" — lets a future coordinator
   *  retry safely without double-committing an output. Unused by P0's adapters, which run once. */
  idempotencyKey?: string;
}

export interface ExecuteResult {
  ok: boolean;
  /** On a failure: it was the kind that can pass by itself (a worker that couldn't start), so the step may be tried again. */
  transient?: boolean;
  outputs: Record<string, ArtifactReference>;
  diagnostics: string[];
  reason?: string;
  /** Set only by a quality-gate step. A rejection is not a failure — the step succeeded and its
   *  decision is recorded — but the steps that depend on its Decision output are withheld and the
   *  run ends "gated" (plan §9.2). */
  gate?: { approved: boolean; message: string };
  /** Findings that don't stop the step: it succeeded, and the run ends "succeeded with warnings". */
  warnings?: string[];
  /** Set by a "Set variables" step: the variables it set. Later steps read them (see runtime/variables.ts). */
  variables?: Record<string, ParameterValue>;
  /** What the step decided, in words, shown in run details ("Took the else path — 42 rows is not ≥ 100"). */
  note?: string;
  /** Set only by a stop step: the run ends here. Steps that have not started are skipped. */
  stopRun?: { outcome: "succeeded" | "failed"; message: string };
  /** Set only by an incremental step: how far it has read. It is kept with the step's result and only counts once the
   *  whole run has succeeded — a run that fails, is cancelled or is gated never moves the step forward. */
  watermark?: Watermark;
}

/** How far an incremental step has read: the exact dataset version it consumed, and the settings that reading was for
 *  (a different signature means the step was pointed somewhere else, so it reads everything again). */
export interface Watermark {
  signature: string;
  datasetId: string;
  versionId: string;
  versionNumber?: number;
  rows?: number;
  /** For a step that fetches from outside: the content hash of what it last delivered, to tell whether it changed. */
  contentHash?: string;
  /** For a step that refreshes from a service that numbers its versions (Kaggle): which upstream version it last delivered. */
  upstream?: { version: number | null; lastUpdated: string | null; /** For a service that names versions by commit (Hugging Face). */ commit?: string };
  /** For an incremental database read: the highest value of its growing column among the rows read, where the next read starts (less its overlap window). */
  position?: { column: string; value: string | number };
}

/** What an adapter actually supports — missing support is a capability restriction, not a silent
 *  gap (plan §6.2: "An adapter must never turn an error into an empty successful output"). */
export interface OperationCapabilities {
  cancellation: boolean;
  resume: boolean;
  batching: boolean;
  retries: boolean;
  samplePreview: boolean;
  deterministicCaching: boolean;
  fitApplyModes: boolean;
}

export interface OperationAdapter<TConfig = unknown> {
  operationId: string;
  operationVersion: number;
  owningModule: string;
  inputPorts: PortSchema[];
  outputPorts: PortSchema[];
  /** For a step whose ports depend on its settings (a code step with named inputs and outputs): the ports this step has. Use
   *  `portsOf` (adapters/registry.ts) rather than reading inputPorts/outputPorts directly. */
  portsFor?(config: unknown): { inputs: PortSchema[]; outputs: PortSchema[] };
  requiredCapabilities: CapabilityName[];
  sideEffects: SideEffectClass;
  capabilities: OperationCapabilities;
  /** False when execute() never needs `runtimeServices.engine` (a DuckDB connection) — the step
   *  runner then doesn't open one. Defaults to true. A function decides from the step's settings. */
  usesEngine?: boolean | ((config: unknown) => boolean);
  /** Opt in to reusing this step's result when its inputs and settings are unchanged (see
   *  runtime/resultCache.ts). Only for deterministic steps that write from connected inputs — never code, training or
   *  anything that reaches outside the project. */
  cacheResult?: boolean;
  /** For a step that opted in to `cacheResult` and whose result depends on more than its settings and connected inputs (the version a "latest" setting points at now, the datasets a join reads): what its result depends on, which
   *  becomes part of the key — or null when this step, as it is set up, would not give the same result again (a query that reads the clock), so it always runs. */
  cacheIdentity?(ctx: { projectId: string; config: TConfig; inputs: Record<string, ArtifactReference> }): Promise<unknown | null>;
  /** Marks a control-flow step. A branch hands its input down ONE of its outputs (the others are "not taken" and what
   *  depends on them is skipped); a merge runs when at least one of its inputs arrived; a stop ends the run; a subrun runs
   *  another pipeline (it executes inside the coordinator, not as a job, so it never holds a job slot while it waits).
   *  `passThrough` names the input ports whose kind the "Any" output ports take. An "optional" step may finish having
   *  produced nothing on purpose (an incremental read with nothing new): what depends on it is skipped, not failed. */
  control?: { role: "branch" | "merge" | "stop" | "subrun" | "optional"; passThrough?: string[] };
  /** For a step that is not a control step but hands its input on unchanged: the inputs whose kind its "Any" outputs take. */
  passThrough?: string[];
  /** Must not execute the operation or mutate anything (plan §9.1) — a read-only resolvability
   *  check (does this asset/version still exist) is fine and expected; async because that check
   *  is real I/O (IndexedDB), not a pure schema check alone. */
  validate(config: TConfig, context?: ValidateContext): Promise<ValidateResult>;
  execute(ctx: ExecuteContext<TConfig>): Promise<ExecuteResult>;
}

// ── §8.1 Core entities ───────────────────────────────────────────────────────────────────────────
// Persisted as of P1 — see lib/idb/schema.ts's v2 stores (pipelineDefinitions, pipelineRevisions,
// assetSnapshots, pipelineRuns, nodeRuns, nodeAttempts, runEvents) and lib/pipelines/{definitions,
// runs,runtime}/*. CRUD lives in those modules, not here — this file stays pure types.

/** The editable working copy of a pipeline: the executable graph plus canvas layout. `contentHash`
 *  covers only the executable graph (never layout), so moving a node doesn't count as a change. */
/** A value a pipeline's steps can take from the person running it (plan §8.4). Bound to step settings
 *  by `PipelineNode.parameterBindings`; the default applies unless a run overrides it. */
export type ParameterType = "string" | "number" | "boolean" | "enum";
export type ParameterValue = string | number | boolean;

export interface PipelineParameter {
  name: string;
  type: ParameterType;
  default: ParameterValue;
  label?: string;
  description?: string;
  /** The allowed values of an "enum". */
  options?: string[];
  /** Limits of a "number". */
  min?: number;
  max?: number;
  integer?: boolean;
  /** Where the field comes in the dialog that asks for the parameters; without one, by name (lib/pipelines/parameterDialog.ts). */
  order?: number;
  /** The heading the field sits under when the parameters are asked for. */
  group?: string;
  /** The field is shown only while another parameter (one above it) has this value. */
  showWhen?: { parameter: string; equals: ParameterValue };
}

export interface PipelineDraft {
  nodes: PipelineNode[];
  edges: PipelineEdge[];
  parameters?: PipelineParameter[];
  layout: Record<string, { x: number; y: number }>;
  /** Annotations and groups of steps on the canvas; the picture only, not part of what the pipeline does. */
  canvas?: import("./canvasObjects").CanvasObjects;
  contentHash: string;
  savedAt: number;
}

/** When a pipeline runs by itself. Best effort, and only while the project is open in a browser tab —
 *  see runtime/scheduler.ts. Runs use the published revision. */
interface TriggerCommon {
  enabled: boolean;
  lastTriggeredAt?: number;
  lastMessage?: string;
  /** Values for the pipeline's parameters in the automatic runs; a parameter left out uses its default. */
  parameterValues?: Record<string, ParameterValue>;
}

/** A trigger that fires at times: what to do about the ones that passed while nothing was running. */
interface TimedTrigger extends TriggerCommon {
  nextDueAt?: number;
  /** "once" (the default): a missed time runs once when the project is open again. "skip": it doesn't run. */
  catchUp?: "once" | "skip";
  /** The time zone the times are read in (an IANA name); without one, the clock of the computer the project is open on. */
  timeZone?: string;
  /** Days the schedule does not run on (weekends, holidays), and what a run due on one does. */
  calendar?: import("./schedule").BusinessCalendar;
}

export type PipelineTriggerConfig =
  | (TimedTrigger & { kind: "daily"; /** Minutes after local midnight, 0–1439. */ atMinutes: number })
  | (TimedTrigger & { kind: "interval"; everyMinutes: number })
  | (TimedTrigger & { kind: "cron"; /** Five fields, in local time (lib/pipelines/cron.ts). */ expression: string })
  | (TriggerCommon & { kind: "datasetVersion"; datasetId: string; lastVersionId?: string })
  /** A file turns up in a folder of the project folder: a run starts for it, and the file's name goes to a parameter. */
  | (TriggerCommon & { kind: "fileArrival"; folder: string; /** Only names that match, such as *.csv. */ pattern?: string; /** The text parameter that receives the new file's path. */ fileParameter?: string; /** The files that were there when it last looked. */ seen?: string[] });

/** The triggers that come due at times. */
export type TimedTriggerConfig = Extract<PipelineTriggerConfig, { kind: "daily" | "interval" | "cron" }>;

export interface PipelineDefinition {
  id: string;
  projectId: string;
  name: string;
  description?: string;
  tags?: string[];
  schemaVersion: number;
  draft: PipelineDraft | null;
  publishedRevisionId?: string;
  /** contentHash of the published revision — compared with `draft.contentHash` to tell whether
   *  there are unpublished changes. */
  publishedContentHash?: string;
  /** Automatic runs: on an interval, or when a dataset gets a new version. */
  trigger?: PipelineTriggerConfig;
  createdAt: number;
  updatedAt: number;
  archived: boolean;
}

export interface AssetBinding {
  projectId: string;
  assetId: string;
  policy: "pinned" | "latestAtAdmission";
  expectedType: string;
  versionId?: string;
  configSnapshotHash?: string;
}

export interface AssetSnapshot {
  projectId: string;
  contentHash: string;
  originalAssetId: string;
  originalAssetVersion: number;
  serialized: unknown;
  schemaVersion: number;
  adapterVersion: number;
}

export interface RetryPolicy {
  /** Attempts in all, 1 (no retries) to 5. */
  maxAttempts: number;
  /** The first wait before trying again, in ms; it doubles each time. */
  baseDelayMs?: number;
}

export interface PipelineNode {
  id: string;
  operationId: string;
  operationVersion: number;
  binding?: AssetBinding;
  config: unknown;
  inputs: string[];
  outputs: string[];
  /** Setting path ("randomSeed", "output.name") -> the name of the parameter that supplies it. */
  parameterBindings?: Record<string, string>;
  /** How many times the step may be tried when it fails in a way that can pass by itself. Only steps whose adapter supports retries. */
  retryPolicy?: RetryPolicy;
  /** How long the step may run before it is stopped and fails (plan §9.5). Only for steps that can be interrupted. */
  timeoutMs?: number;
  cachePolicy?: unknown;
  /** Steps that must have finished (and succeeded) before this one starts, though no data passes between them. */
  runAfter?: string[];
  /** What happens when the step fails: nothing (the run fails, the default), or the run carries on with a fallback table in its place and the message in a variable. */
  onFailure?: StepFailureHandling;
  /** Stops the run before this step so it can be looked at; the person resumes it or cancels. */
  breakpoint?: StepBreakpoint;
  /** A note on the step, shown on the canvas. Not part of what the pipeline does. */
  comment?: string;
}

/** The run carries on when the step fails. `fallback` is a table handed on in place of the step's output; without one, what depends on the step is skipped. */
export interface StepFailureHandling {
  action: "continue";
  fallback?: { datasetId: string; /** The output of the step it stands in for (its first table output when not given). */ port?: string };
  /** A variable that takes the message of the failure, for a later step to use. */
  messageVariable?: string;
}

/** When to stop before a step: always, when the table coming in has fewer or more rows than a number, or when an expression over the run's variables and parameters is true. */
export interface StepBreakpoint {
  when: "always" | "rowsBelow" | "rowsAbove" | "expression";
  port?: string;
  rows?: number;
  expression?: string;
}

export interface PipelineEdge {
  sourceNodeId: string;
  sourcePort: string;
  targetNodeId: string;
  targetPort: string;
  kind: "data" | "control";
}

export interface PipelineRevision {
  id: string;
  projectId: string;
  definitionId: string;
  revisionNumber: number;
  contentHash: string;
  nodes: PipelineNode[];
  edges: PipelineEdge[];
  parameterSchema?: PipelineParameter[];
  dependencySnapshots: AssetSnapshot[];
  requiredCapabilities: CapabilityName[];
  createdAt: number;
}

export interface PipelineRun {
  id: string;
  projectId: string;
  definitionId: string;
  revisionId: string;
  triggerContext: unknown;
  resolvedInputManifest: Record<string, ArtifactReference>;
  parameterValues: Record<string, unknown>;
  runtimeFingerprint: string;
  status: PipelineRunStatus;
  createdAt: number;
  updatedAt: number;
  leaseOwner?: string;
  fencingToken?: number;
  outputRefs: ArtifactReference[];
  failureSummary?: string;
  /** Set when the run succeeded: the incremental steps whose reading progress this run committed. */
  watermarkNodeIds?: string[];
}

export interface NodeRun {
  runId: string;
  nodeId: string;
  resolvedInputHashes: Record<string, string>;
  status: NodeRunStatus;
  attempt: number;
  startedAt?: number;
  endedAt?: number;
  resourceEstimate?: unknown;
  resourceMeasured?: unknown;
  outputCommitRefs: ArtifactReference[];
  /** The same outputs by port name — what a later partial run hands to the steps after this one. */
  outputsByPort?: Record<string, ArtifactReference>;
  /** Why the node failed or was blocked/cancelled, shown in run details. */
  errorMessage?: string;
  /** Non-fatal findings of a step that succeeded (a warn-only validation that found a problem). */
  warnings?: string[];
  /** What the step decided (which way a branch went, why a stop stopped the run). */
  note?: string;
  /** Where an incremental step got to. Honoured only when its run succeeded (see runs/watermark.ts). */
  watermark?: Watermark;
  /** The run variables the step set. */
  variables?: Record<string, ParameterValue>;
}

export interface NodeAttempt {
  attemptId: string;
  runId: string;
  nodeId: string;
  attemptNumber: number;
  runtimeJobId?: string;
  startedAt: number;
  endedAt?: number;
  errorClass?: string;
  metrics?: Record<string, number>;
  logRefs: string[];
  idempotencyKey: string;
  checkpoint?: unknown;
  reconciliation?: unknown;
}

export interface PipelineTrigger {
  definitionRevisionId: string;
  kind: "manual" | "interval" | "daily" | "cron" | "datasetVersionEvent";
  config: unknown;
  enabled: boolean;
  assignedRuntime: string;
  nextDueAt?: number;
  overlapPolicy: "skip" | "queueOne";
  lastObservedAt?: number;
  admissionKey?: string;
}

export interface RunEvent {
  runId: string;
  nodeId?: string;
  attemptId?: string;
  sequence: number;
  timestamp: number;
  type: string;
  payload: Record<string, unknown>;
}

export interface IncrementalState {
  sourceId: string;
  destinationId: string;
  watermark?: unknown;
  partitionManifest?: unknown;
  configHash: string;
  lastCommittedRunId: string;
}

// ── §9.3 Execution states (verbatim from the plan's table) ─────────────────────────────────────

export type PipelineRunStatus =
  | "queued"
  | "validating"
  | "running"
  | "cancelling"
  | "succeeded"
  | "succeeded_with_warnings"
  | "gated"
  | "failed"
  | "cancelled"
  | "interrupted"
  | "blocked";

export type NodeRunStatus =
  | "pending"
  | "ready"
  | "running"
  | "retry_wait"
  | "paused"
  | "recovered"
  | "succeeded"
  | "cached"
  | "skipped"
  | "blocked"
  | "failed"
  | "cancelled"
  | "interrupted"
  | "needs_reconciliation";

export type ArtifactPublicationStatus = "staging" | "committed" | "abandoned";

// ── Asset catalogue (used by assets/catalogue.ts) ───────────────────────────────────────────────

export type AssetCatalogueBucket =
  | "reusable-executable"
  | "historical-evidence-only"
  | "unavailable"
  | "unsupported-no-adapter-yet";

export interface AssetCatalogueEntry {
  assetId: string;
  type: string;
  bucket: AssetCatalogueBucket;
  reason: string;
}
