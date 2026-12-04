"use client";
import type { ReactNode } from "react";
import type { Node } from "@xyflow/react";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from "@/components/ui/sheet";
import { getAsset } from "@/lib/project-store";
import { listPrepFlowSources } from "@/lib/pipelines/assets/prepFlowSources";
import type { DatasetVersionPolicy } from "@/lib/pipelines/assets/resolveDatasetVersion";
import type { DatasetOutputPolicy, PipelineParameter } from "@/lib/pipelines/types";
import type { EvaluateModelAdapterConfig } from "@/lib/pipelines/adapters/evaluateModelAdapter";
import type { SplitDatasetAdapterConfig } from "@/lib/pipelines/adapters/splitDatasetAdapter";
import type { TrainModelGraphAdapterConfig } from "@/lib/pipelines/adapters/trainModelGraphAdapter";
import { DatasetVersionPicker } from "./config/DatasetVersionPicker";
import { PublishDeploymentForm } from "./config/PublishDeploymentForm";
import type { PublishAdapterConfig } from "@/lib/pipelines/adapters/publishAdapter";
import { ApplyPreprocessingForm, BatchPredictForm, BuildPackageForm, EvaluateModelForm, ExportFineTuneScriptForm, FineTuneModelForm, FitPreprocessingForm, QualityGateForm, SplitDatasetForm, TrainClassicalForm, TrainModelForm, TuneClassicalForm, TuneNeuralForm } from "./config/MlForms";
import type { TrainClassicalAdapterConfig } from "@/lib/pipelines/adapters/trainClassicalAdapter";
import type { TuneClassicalAdapterConfig } from "@/lib/pipelines/adapters/tuneClassicalAdapter";
import type { TuneNeuralAdapterConfig } from "@/lib/pipelines/adapters/tuneNeuralAdapter";
import type { FineTuneModelAdapterConfig } from "@/lib/pipelines/adapters/fineTuneModelAdapter";
import type { ExportFineTuneScriptAdapterConfig } from "@/lib/pipelines/adapters/exportFineTuneScriptAdapter";
import type { RunCodeAdapterConfig } from "@/lib/pipelines/adapters/runCodeAdapter";
import { CodeStepForm } from "./config/CodeStepForm";
import { RefreshDashboardForm } from "./config/RefreshDashboardForm";
import { ValidateDataForm } from "./config/ValidateDataForm";
import { CheckIntegrityForm } from "./config/CheckIntegrityForm";
import type { CheckIntegrityAdapterConfig } from "@/lib/pipelines/adapters/checkIntegrityAdapter";
import { NewRowsForm } from "./config/NewRowsForm";
import { UpsertRowsForm } from "./config/UpsertRowsForm";
import { RunSqlForm } from "./config/RunSqlForm";
import { FetchUrlForm } from "./config/FetchUrlForm";
import { CaptureWebSocketForm } from "./config/CaptureWebSocketForm";
import { CaptureDeviceForm } from "./config/CaptureDeviceForm";
import { ProcessSignalsForm } from "./config/ProcessSignalsForm";
import type { ProcessSignalsAdapterConfig } from "@/lib/pipelines/adapters/processSignalsAdapter";
import type { CaptureWebSocketAdapterConfig } from "@/lib/pipelines/adapters/captureWebSocketAdapter";
import type { CaptureDeviceAdapterConfig } from "@/lib/pipelines/adapters/captureDeviceAdapter";
import { CallApiForm } from "./config/CallApiForm";
import type { CallApiAdapterConfig } from "@/lib/pipelines/adapters/callApiAdapter";
import type { FetchUrlAdapterConfig } from "@/lib/pipelines/adapters/fetchUrlAdapter";
import { ReplacePartitionsForm } from "./config/ReplacePartitionsForm";
import type { ReplacePartitionsAdapterConfig } from "@/lib/pipelines/adapters/replacePartitionsAdapter";
import { RefreshKaggleForm } from "./config/RefreshKaggleForm";
import { RefreshHuggingFaceForm } from "./config/RefreshHuggingFaceForm";
import type { RefreshHuggingFaceAdapterConfig } from "@/lib/pipelines/adapters/refreshHuggingFaceAdapter";
import type { RefreshBucketAdapterConfig } from "@/lib/pipelines/adapters/refreshBucketAdapter";
import { RefreshBucketForm } from "./config/RefreshBucketForm";
import type { RefreshDriveAdapterConfig } from "@/lib/pipelines/adapters/refreshDriveAdapter";
import { RefreshDriveForm } from "./config/RefreshDriveForm";
import { RefreshDatabaseForm } from "./config/RefreshDatabaseForm";
import { WriteDatabaseForm } from "./config/WriteDatabaseForm";
import type { WriteDatabaseAdapterConfig } from "@/lib/pipelines/adapters/writeDatabaseAdapter";
import type { RefreshDatabaseAdapterConfig } from "@/lib/pipelines/adapters/refreshDatabaseAdapter";
import type { RefreshKaggleAdapterConfig } from "@/lib/pipelines/adapters/refreshKaggleAdapter";
import type { UpsertRowsAdapterConfig } from "@/lib/pipelines/adapters/upsertRowsAdapter";
import type { RunSqlAdapterConfig } from "@/lib/pipelines/adapters/runSqlAdapter";
import type { NewRowsAdapterConfig } from "@/lib/pipelines/adapters/newRowsAdapter";
import { BranchForm, PromoteModelForm, StopForm } from "./config/ControlForms";
import { ScoreEndpointForm } from "./config/ScoreEndpointForm";
import { SaveFilesForm } from "./config/SaveFilesForm";
import { RunPipelineForm } from "./config/RunPipelineForm";
import type { RunPipelineAdapterConfig } from "@/lib/pipelines/adapters/runPipelineAdapter";
import type { SaveFilesAdapterConfig } from "@/lib/pipelines/adapters/saveFilesAdapter";
import type { SaveToBucketAdapterConfig } from "@/lib/pipelines/adapters/saveToBucketAdapter";
import { SaveToBucketForm } from "./config/SaveToBucketForm";
import { TrainHeadForm } from "./config/TrainHeadForm";
import type { TrainHeadAdapterConfig } from "@/lib/pipelines/adapters/trainHeadAdapter";
import type { BranchAdapterConfig } from "@/lib/pipelines/adapters/branchAdapter";
import type { StopAdapterConfig } from "@/lib/pipelines/adapters/stopAdapter";
import { ParameterBindings } from "./config/ParameterBindings";
import { Retries } from "./config/Retries";
import { LoopForm, otherSteps, ReadFolderFileForm, SetVariablesForm, StepBehaviour, VariablesToTableForm, WaitForm } from "./config/WorkflowForms";
import type { ReadFolderFileConfig } from "@/lib/pipelines/adapters/readFolderFileAdapter";
import type { LoopConfig } from "@/lib/pipelines/adapters/loopAdapter";
import type { WaitConfig } from "@/lib/pipelines/adapters/waitAdapter";
import type { VariablesToTableConfig } from "@/lib/pipelines/adapters/variablesToTableAdapter";
import type { SetVariablesConfig } from "@/lib/pipelines/variables";
import { TimeLimit } from "./config/TimeLimit";
import { getOperationAdapter } from "@/lib/pipelines/adapters/registry";
import type { ValidateDatasetAdapterConfig } from "@/lib/pipelines/adapters/validateDatasetAdapter";
import type { RefreshDashboardAdapterConfig } from "@/lib/pipelines/adapters/refreshDashboardAdapter";
import type { BuildPackageAdapterConfig } from "@/lib/pipelines/adapters/buildPackageAdapter";
import type { QualityGateAdapterConfig } from "@/lib/pipelines/adapters/qualityGateAdapter";
import type { PromoteModelAdapterConfig } from "@/lib/pipelines/adapters/promoteModelAdapter";
import type { ScoreEndpointAdapterConfig } from "@/lib/pipelines/adapters/scoreEndpointAdapter";
import type { ApplyPreprocessingAdapterConfig } from "@/lib/pipelines/adapters/applyPreprocessingAdapter";
import type { FitPreprocessingAdapterConfig } from "@/lib/pipelines/adapters/fitPreprocessingAdapter";
import type { BatchPredictAdapterConfig } from "@/lib/pipelines/adapters/batchPredictAdapter";
import { OutputDatasetSection } from "./config/OutputDatasetSection";
import type { OperationNodeData } from "./graphMapping";
import { operationLabel } from "@/lib/pipelines/operations/operationInfo";

interface ReadConfig {
  datasetId?: string;
  policy?: DatasetVersionPolicy;
}

interface RecipeConfig {
  projectId?: string;
  datasetId?: string;
  primary?: DatasetVersionPolicy;
  output?: DatasetOutputPolicy;
}

interface PrepFlowConfig {
  projectId?: string;
  prepFlowAssetId?: string;
  sources?: Record<string, { datasetId: string; policy: DatasetVersionPolicy }>;
  output?: DatasetOutputPolicy;
}

const LATEST: DatasetVersionPolicy = { policy: "latestReady" };

const SHEET_DESCRIPTION: Record<string, string> = {
  "dataHub.readDataset": "Which version of the dataset this step reads.",
  "dataHub.applyRecipe": "Which dataset version this step transforms, and where its output goes.",
  "prepFlow.runGraph": "Which dataset version feeds each source, and where the output goes.",
  "ml.splitDataset": "How rows are assigned to train, validation and test partitions.",
  "ml.trainModelGraph": "Trains a Model Builder graph on the train partition.",
  "ml.trainClassical": "Fits a classical-ML node from Model Builder and scores it on held-out rows.",
  "ml.tuneClassical": "Searches for better settings of a classical-ML node, scored on validation rows. The test rows are never used.",
  "ml.tuneNeural": "Searches for better settings of a neural network, scored on validation rows. The test rows are never used.",
  "ml.evaluateModel": "Scores a trained model on held-out rows.",
  "ml.batchPredict": "Adds a model's predictions to every row of a dataset.",
  "ml.qualityGate": "Approves or rejects an evaluation against conditions you set.",
  "ml.scoreEndpoint": "Sends the rows to a hosted model and adds its predictions to them.",
  "ml.promoteModel": "Makes a model the champion of what it is used for when the quality gate approved it; the old champion is retired.",
  "ml.fineTuneModel": "Continues training a trained model on the train rows of a split dataset.",
  "ml.exportFineTuneScript": "Exports a fine-tuning script and its data to run outside DLWAY.",
  "code.runScript": "Runs your own script over a dataset and publishes the rows it returns.",
  "report.refreshDashboard": "Refreshes the project's dashboard from the connected data.",
  "data.validateDataset": "Checks a dataset against rules and records a report.",
  "data.checkIntegrity": "Stops the run before training on leaked or copied rows.",
  "data.newRows": "Passes on only the rows that are new since the last successful run.",
  "data.upsertRows": "Merges rows into a table by key.",
  "data.runSql": "Runs a SQL query over the connected datasets and publishes the result.",
  "data.replacePartitions": "Replaces whole partitions of a table with the connected rows.",
  "data.fetchUrl": "Downloads a file from a public address and publishes it when it changed.",
  "data.captureWebSocket": "Captures a bounded WebSocket window and saves the received records as a dataset version.",
  "data.captureDevice": "Records from a USB board, an MQTT topic, a WebSocket or a simulated board for a set time and saves it as a session of a sensor dataset.",
  "data.processSignals": "Runs a flow of signal steps over a big recording, one session at a time.",
  "data.callApi": "Reads a table from a web API (a REST service, a SharePoint list) and publishes it when its rows changed.",
  "data.refreshKaggle": "Downloads a Kaggle dataset when it has a newer version and publishes it.",
  "data.refreshHuggingFace": "Downloads a public Hugging Face dataset file when it has a newer commit and publishes it.",
  "data.refreshBucket": "Downloads a file from a cloud bucket when it changed (its ETag) and publishes it.",
  "data.refreshDrive": "Downloads a file from Google Drive, OneDrive or Dropbox when it changed and publishes it.",
  "data.refreshDatabase": "Reads a table of a saved database connection and publishes it when its rows changed.",
  "data.writeDatabase": "Writes the connected rows into a table of a saved database connection, once the connection allows pipeline writes.",
  "deploy.buildPackage": "Packages a trained model into a browser demo and a model file.",
  "deploy.publish": "Sends a deployment's newest build to where it is live (a Space, a repository, GitHub Pages or the project folder), after a quality gate approves.",
  "ml.readModel": "Uses a model already trained in this project.",
  "ml.fitPreprocessing": "Fits preprocessing on the training rows only.",
  "ml.applyPreprocessing": "Applies already-fitted preprocessing to a dataset.",
  "ml.readFitted": "Uses preprocessing fitted earlier in this project.",
  "control.branch": "Sends a result down one of two paths.",
  "control.merge": "Brings the paths of a branch back together.",
  "control.stop": "Ends the run at this point.",
  "files.saveToFolder": "Writes results into a folder inside the project folder on disk.",
  "ml.trainHead": "Trains a classifier on text or pictures: a pretrained encoder reads each row, and a small head is trained on what it makes of it.",
  "files.saveToBucket": "Sends results to a cloud bucket (Amazon S3 or a store that speaks its protocol), straight from this browser.",
  "pipeline.run": "Runs another published pipeline of this project and waits for it.",
  "pipeline.setVariables": "Works out values (from a row of a table, from formulas) that later steps use.",
  "pipeline.variablesToTable": "Puts the run's parameters and variables in a one-row table.",
  "control.wait": "Holds the run until a time passes, a file turns up or a dataset gets a new version.",
  "files.readFromFolder": "Reads a CSV, JSON or Parquet file of the project folder as a dataset.",
  "control.loop": "Runs another published pipeline once for each pass and collects what the passes make.",
};

interface NodeConfigSheetProps {
  node: Node<OperationNodeData> | null;
  /** Names of the node's input ports that have an edge into them. */
  connectedPorts: string[];
  /** The step's connections as form fields (what feeds each input), shown in the sheet. */
  connections?: ReactNode;
  /** The dataset feeding the node's input, when the node upstream reads a known one. */
  upstreamDatasetId?: string;
  /** The pipeline's parameters, which this step's settings can take their values from. */
  parameters: PipelineParameter[];
  /** The pipeline being edited (a Run Pipeline step can't choose it). */
  definitionId?: string;
  onClose: () => void;
  onChange: (nodeId: string, config: unknown) => void;
  onBindingsChange: (nodeId: string, bindings: Record<string, string> | undefined) => void;
  onTimeoutChange: (nodeId: string, timeoutMs: number | undefined) => void;
  onRetryChange: (nodeId: string, retryPolicy: OperationNodeData["retryPolicy"]) => void;
  /** Every step of the pipeline, for "Run after". */
  allSteps?: { id: string; operationId: string }[];
  /** What every step can be told apart from what it does: steps to run after, what to do on failure, a breakpoint, a note. */
  onExtrasChange?: (nodeId: string, extras: { runAfter?: string[]; onFailure?: OperationNodeData["onFailure"]; breakpoint?: OperationNodeData["breakpoint"]; comment?: string }) => void;
}

function NoBinding() {
  return (
    <p className="text-xs text-muted-foreground">
      This node has no bound dataset, recreate it by dragging a dataset, recipe, or PrepFlow workflow from the &ldquo;Existing work&rdquo; panel.
    </p>
  );
}

function ReadDatasetForm({ config, update }: { config: ReadConfig; update: (config: ReadConfig) => void }) {
  if (!config.datasetId) return <NoBinding />;
  return <DatasetVersionPicker key={config.datasetId} datasetId={config.datasetId} policy={config.policy ?? LATEST} onChange={(policy) => update({ ...config, policy })} />;
}

function RecipeForm({ config, primaryConnected, update }: { config: RecipeConfig; primaryConnected: boolean; update: (config: RecipeConfig) => void }) {
  if (!config.datasetId) return <NoBinding />;
  return (
    <>
      {primaryConnected ? (
        <p className="text-xs text-muted-foreground">This step transforms the exact dataset version produced by the node connected to its input.</p>
      ) : (
        <div className="space-y-1.5">
          <h4 className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Input version</h4>
          <DatasetVersionPicker key={config.datasetId} datasetId={config.datasetId} policy={config.primary ?? LATEST} onChange={(primary) => update({ ...config, primary })} />
        </div>
      )}
      <OutputDatasetSection
        value={config.output}
        onChange={(output) => update({ ...config, output })}
        excludeDatasetIds={[config.datasetId]}
        defaultNameHint="<input dataset> (transformed)"
      />
    </>
  );
}

function PrepFlowForm({ config, update }: { config: PrepFlowConfig; update: (config: PrepFlowConfig) => void }) {
  const projectId = config.projectId;
  const asset = projectId && config.prepFlowAssetId ? getAsset(config.prepFlowAssetId, projectId) : undefined;
  const sourceInfo = listPrepFlowSources(asset?.metadata?.graph) ?? [];
  const sources = config.sources ?? {};
  const entries = Object.entries(sources);
  if (entries.length === 0) return <NoBinding />;

  return (
    <>
      {entries.map(([sourceNodeId, binding]) => {
        const info = sourceInfo.find((s) => s.nodeId === sourceNodeId);
        return (
          <div key={sourceNodeId} className="space-y-1.5">
            <h4 className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
              Source{entries.length > 1 ? `: ${info?.datasetName ?? sourceNodeId}` : ""}
            </h4>
            <DatasetVersionPicker
              key={binding.datasetId}
              datasetId={binding.datasetId}
              policy={binding.policy}
              onChange={(policy) => update({ ...config, sources: { ...sources, [sourceNodeId]: { ...binding, policy } } })}
            />
          </div>
        );
      })}
      <OutputDatasetSection
        value={config.output}
        onChange={(output) => update({ ...config, output })}
        excludeDatasetIds={entries.map(([, b]) => b.datasetId)}
        defaultNameHint={`${asset?.name ?? "PrepFlow"} output`}
      />
    </>
  );
}

/** Mirrors PrepFlowPanel/canvas/NodeConfigPanel.tsx's Sheet/SheetContent shape. WHICH recipe /
 *  dataset / workflow a node targets is fixed at the moment it's dragged onto the canvas
 *  (AssetDragPanel), the same way a PrepFlow Step node's transform identity is fixed at drop time
 *  and only its params are edited afterward; this sheet edits the orchestration choices around it —
 *  which dataset versions it reads and where its output goes. */
export function NodeConfigSheet({ node, connectedPorts, connections, upstreamDatasetId, parameters, definitionId, onClose, onChange, onBindingsChange, onTimeoutChange, onRetryChange, allSteps, onExtrasChange }: NodeConfigSheetProps) {
  if (!node) return null;
  const update = (config: unknown) => onChange(node.id, config);
  const config = node.data.config;

  let body: ReactNode;
  switch (node.data.operationId) {
    case "dataHub.readDataset":
      body = <ReadDatasetForm config={(config ?? {}) as ReadConfig} update={update} />;
      break;
    case "dataHub.applyRecipe":
      body = <RecipeForm config={(config ?? {}) as RecipeConfig} primaryConnected={connectedPorts.includes("primary")} update={update} />;
      break;
    case "prepFlow.runGraph":
      body = <PrepFlowForm config={(config ?? {}) as PrepFlowConfig} update={update} />;
      break;
    case "ml.splitDataset":
      body = <SplitDatasetForm config={config as SplitDatasetAdapterConfig} upstreamDatasetId={upstreamDatasetId} update={update} />;
      break;
    case "ml.trainModelGraph":
      body = <TrainModelForm config={config as TrainModelGraphAdapterConfig} update={update} />;
      break;
    case "ml.trainClassical":
      body = <TrainClassicalForm config={config as TrainClassicalAdapterConfig} update={update} />;
      break;
    case "ml.tuneClassical":
      body = <TuneClassicalForm config={config as TuneClassicalAdapterConfig} update={update} />;
      break;
    case "ml.tuneNeural":
      body = <TuneNeuralForm config={config as TuneNeuralAdapterConfig} update={update} />;
      break;
    case "ml.evaluateModel":
      body = <EvaluateModelForm config={config as EvaluateModelAdapterConfig} update={update} />;
      break;
    case "ml.batchPredict":
      body = <BatchPredictForm config={config as BatchPredictAdapterConfig} upstreamDatasetId={upstreamDatasetId} update={update} />;
      break;
    case "ml.fitPreprocessing":
      body = <FitPreprocessingForm config={config as FitPreprocessingAdapterConfig} upstreamDatasetId={upstreamDatasetId} update={update} />;
      break;
    case "ml.applyPreprocessing":
      body = <ApplyPreprocessingForm config={config as ApplyPreprocessingAdapterConfig} upstreamDatasetId={upstreamDatasetId} update={update} />;
      break;
    case "data.fetchUrl":
      body = <FetchUrlForm key={`form-${node.id}`} config={config as FetchUrlAdapterConfig} update={update} />;
      break;
    case "data.captureWebSocket":
      body = <CaptureWebSocketForm key={`form-${node.id}`} config={config as CaptureWebSocketAdapterConfig} update={update} />;
      break;
    case "data.captureDevice":
      body = <CaptureDeviceForm key={`form-${node.id}`} config={config as CaptureDeviceAdapterConfig} update={update} />;
      break;
    case "data.processSignals":
      body = <ProcessSignalsForm key={`form-${node.id}`} config={config as ProcessSignalsAdapterConfig} upstreamDatasetId={upstreamDatasetId} update={update} />;
      break;
    case "data.callApi":
      body = <CallApiForm key={`form-${node.id}`} config={config as CallApiAdapterConfig} update={update} />;
      break;
    case "data.refreshKaggle":
      body = <RefreshKaggleForm key={`form-${node.id}`} config={config as RefreshKaggleAdapterConfig} update={update} />;
      break;
    case "data.refreshHuggingFace":
      body = <RefreshHuggingFaceForm key={`form-${node.id}`} config={config as RefreshHuggingFaceAdapterConfig} update={update} />;
      break;
    case "data.refreshBucket":
      body = <RefreshBucketForm key={`form-${node.id}`} config={config as RefreshBucketAdapterConfig} update={update} />;
      break;
    case "data.refreshDrive":
      body = <RefreshDriveForm key={`form-${node.id}`} config={config as RefreshDriveAdapterConfig} update={update} />;
      break;
    case "data.refreshDatabase":
      body = <RefreshDatabaseForm key={`form-${node.id}`} config={config as RefreshDatabaseAdapterConfig} update={update} />;
      break;
    case "data.writeDatabase":
      body = <WriteDatabaseForm key={`form-${node.id}`} config={config as WriteDatabaseAdapterConfig} update={update} />;
      break;
    case "data.replacePartitions":
      body = <ReplacePartitionsForm key={`form-${node.id}`} config={config as ReplacePartitionsAdapterConfig} upstreamDatasetId={upstreamDatasetId} update={update} />;
      break;
    case "data.runSql":
      body = <RunSqlForm key={`form-${node.id}`} config={config as RunSqlAdapterConfig} upstreamDatasetId={upstreamDatasetId} update={update} />;
      break;
    case "data.upsertRows":
      body = <UpsertRowsForm key={`form-${node.id}`} config={config as UpsertRowsAdapterConfig} upstreamDatasetId={upstreamDatasetId} update={update} />;
      break;
    case "data.newRows":
      body = <NewRowsForm key={`form-${node.id}`} config={config as NewRowsAdapterConfig} upstreamDatasetId={upstreamDatasetId} update={update} />;
      break;
    case "data.checkIntegrity":
      body = <CheckIntegrityForm key={`form-${node.id}`} config={config as CheckIntegrityAdapterConfig} upstreamDatasetId={upstreamDatasetId} update={update} />;
      break;
    case "data.validateDataset":
      body = <ValidateDataForm config={config as ValidateDatasetAdapterConfig} upstreamDatasetId={upstreamDatasetId} update={update} />;
      break;
    case "report.refreshDashboard":
      body = <RefreshDashboardForm config={config as RefreshDashboardAdapterConfig} upstreamDatasetId={upstreamDatasetId} update={update} />;
      break;
    case "code.runScript":
      body = <CodeStepForm key={`form-${node.id}`} config={config as RunCodeAdapterConfig} upstreamDatasetId={upstreamDatasetId} update={update} />;
      break;
    case "ml.exportFineTuneScript":
      body = <ExportFineTuneScriptForm config={config as ExportFineTuneScriptAdapterConfig} upstreamDatasetId={upstreamDatasetId} update={update} />;
      break;
    case "ml.fineTuneModel":
      body = <FineTuneModelForm config={config as FineTuneModelAdapterConfig} update={update} />;
      break;
    case "deploy.buildPackage":
      body = <BuildPackageForm config={config as BuildPackageAdapterConfig} decisionConnected={connectedPorts.includes("decision")} update={update} />;
      break;
    case "deploy.publish":
      body = <PublishDeploymentForm config={config as PublishAdapterConfig} modelConnected={connectedPorts.includes("model")} decisionConnected={connectedPorts.includes("decision")} update={update} />;
      break;
    case "ml.qualityGate":
      body = <QualityGateForm config={config as QualityGateAdapterConfig} baselineConnected={connectedPorts.includes("baseline")} update={update} />;
      break;
    case "ml.scoreEndpoint":
      body = <ScoreEndpointForm key={`form-${node.id}`} config={config as ScoreEndpointAdapterConfig} upstreamDatasetId={upstreamDatasetId} update={update} />;
      break;
    case "ml.promoteModel":
      body = <PromoteModelForm config={config as PromoteModelAdapterConfig} update={update} />;
      break;
    case "control.branch":
      body = <BranchForm config={config as BranchAdapterConfig} testConnected={connectedPorts.includes("check")} update={update} />;
      break;
    case "pipeline.run":
      body = <RunPipelineForm key={`form-${node.id}`} config={config as RunPipelineAdapterConfig} definitionId={definitionId} update={update} />;
      break;
    case "files.saveToFolder":
      body = <SaveFilesForm config={config as SaveFilesAdapterConfig} connectedPorts={connectedPorts} update={update} />;
      break;
    case "ml.trainHead":
      body = <TrainHeadForm key={`form-${node.id}`} config={config as TrainHeadAdapterConfig} update={update} />;
      break;
    case "files.saveToBucket":
      body = <SaveToBucketForm config={config as SaveToBucketAdapterConfig} connectedPorts={connectedPorts} update={update} />;
      break;
    case "pipeline.setVariables":
      body = <SetVariablesForm config={config as SetVariablesConfig} tableConnected={connectedPorts.includes("data")} update={update} />;
      break;
    case "pipeline.variablesToTable":
      body = <VariablesToTableForm config={config as VariablesToTableConfig} update={update} />;
      break;
    case "control.wait":
      body = <WaitForm config={config as WaitConfig} update={update} />;
      break;
    case "files.readFromFolder":
      body = <ReadFolderFileForm config={config as ReadFolderFileConfig} update={update} />;
      break;
    case "control.loop":
      body = <LoopForm key={`form-${node.id}`} config={config as LoopConfig} definitionId={definitionId} update={update} />;
      break;
    case "control.merge":
      body = <p className="text-xs text-muted-foreground">Continues with whichever connected path produced a result. The path a branch did not take is simply absent. Connect the two paths to its inputs. Nothing to configure.</p>;
      break;
    case "control.stop":
      body = <StopForm config={config as StopAdapterConfig} update={update} />;
      break;
    case "ml.readFitted":
      body = <p className="text-xs text-muted-foreground">Hands this fitted preprocessing to the steps connected after it. Nothing to configure.</p>;
      break;
    case "ml.readModel":
      body = <p className="text-xs text-muted-foreground">Hands this trained model to the steps connected after it. Nothing to configure, the model is read from browser storage each run.</p>;
      break;
    default:
      body = <p className="text-xs text-muted-foreground">This operation has no settings.</p>;
  }

  return (
    <Sheet open onOpenChange={(open) => !open && onClose()}>
      <SheetContent
        className="flex w-[420px] flex-col gap-4 overflow-y-auto"
        // Google's file picker is drawn on the page body: a click in it is not a click away from this panel
        onInteractOutside={(event) => {
          if ((event.target as Element | null)?.closest?.(".picker-dialog, .picker-dialog-bg")) event.preventDefault();
        }}
      >
        <SheetHeader>
          <SheetTitle>{operationLabel(node.data.operationId)}</SheetTitle>
          <SheetDescription>{SHEET_DESCRIPTION[node.data.operationId] ?? "Settings for this step."}</SheetDescription>
        </SheetHeader>
        {body}
        {connections && (
          <div className="space-y-1 border-t border-border pt-3">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Connections</p>
            {connections}
          </div>
        )}
        {/* Steps that can be interrupted can be given a time limit; code steps have their own in their settings. */}
        {getOperationAdapter(node.data.operationId)?.capabilities.cancellation && node.data.operationId !== "code.runScript" && (
          <TimeLimit key={`limit-${node.id}`} timeoutMs={node.data.timeoutMs} onChange={(ms) => onTimeoutChange(node.id, ms)} />
        )}
        {/* Steps that run a TF.js worker can be tried again when it fails to start. */}
        {getOperationAdapter(node.data.operationId)?.capabilities.retries && getOperationAdapter(node.data.operationId)?.capabilities.cancellation && node.data.operationId !== "code.runScript" && (
          <Retries key={`retries-${node.id}`} retryPolicy={node.data.retryPolicy} onChange={(policy) => onRetryChange(node.id, policy)} />
        )}
        {onExtrasChange && (
          <StepBehaviour
            key={`extras-${node.id}`}
            extras={{ runAfter: node.data.runAfter, onFailure: node.data.onFailure, breakpoint: node.data.breakpoint, comment: node.data.comment }}
            others={otherSteps(allSteps ?? [], node.id)}
            projectId={(node.data.config as { projectId?: string } | undefined)?.projectId}
            onChange={(extras) => onExtrasChange(node.id, extras)}
          />
        )}
        <ParameterBindings
          key={node.id}
          operationId={node.data.operationId}
          config={node.data.config}
          bindings={node.data.parameterBindings}
          parameters={parameters}
          onChange={(bindings) => onBindingsChange(node.id, bindings)}
        />
      </SheetContent>
    </Sheet>
  );
}
