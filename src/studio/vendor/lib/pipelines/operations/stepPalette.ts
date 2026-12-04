// The operations that need no existing asset, offered on the editor's Steps tab. Each carries the
// config a freshly dropped node starts with.

import { DEFAULT_SPLIT_CONFIG } from "@/lib/pipelines/ml/splitDefaults";
import { DEFAULT_TUNE_CLASSICAL_CONFIG, DEFAULT_TUNE_NEURAL_CONFIG } from "@/lib/pipelines/ml/tuneDefaults";
import type { TuneClassicalAdapterConfig } from "@/lib/pipelines/adapters/tuneClassicalAdapter";
import type { TuneNeuralAdapterConfig } from "@/lib/pipelines/adapters/tuneNeuralAdapter";
import type { SplitDatasetAdapterConfig } from "@/lib/pipelines/adapters/splitDatasetAdapter";
import type { BatchPredictAdapterConfig } from "@/lib/pipelines/adapters/batchPredictAdapter";
import type { ApplyPreprocessingAdapterConfig } from "@/lib/pipelines/adapters/applyPreprocessingAdapter";
import type { FitPreprocessingAdapterConfig } from "@/lib/pipelines/adapters/fitPreprocessingAdapter";
import type { EvaluateModelAdapterConfig } from "@/lib/pipelines/adapters/evaluateModelAdapter";
import type { QualityGateAdapterConfig } from "@/lib/pipelines/adapters/qualityGateAdapter";
import type { BuildPackageAdapterConfig } from "@/lib/pipelines/adapters/buildPackageAdapter";
import type { PublishAdapterConfig } from "@/lib/pipelines/adapters/publishAdapter";
import type { RunSqlAdapterConfig } from "@/lib/pipelines/adapters/runSqlAdapter";
import { DEFAULT_FINE_TUNE_CONFIG, type FineTuneModelAdapterConfig } from "@/lib/pipelines/adapters/fineTuneModelAdapter";
import { DEFAULT_EXPORT_SCRIPT_CONFIG, type ExportFineTuneScriptAdapterConfig } from "@/lib/pipelines/adapters/exportFineTuneScriptAdapter";
import { DEFAULT_CODE_TIMEOUT_SEC, type RunCodeAdapterConfig } from "@/lib/pipelines/adapters/runCodeAdapter";
import { JS_TEMPLATE } from "@/lib/pipelines/code/codeSnapshot";
import type { RefreshDashboardAdapterConfig } from "@/lib/pipelines/adapters/refreshDashboardAdapter";
import type { ValidateDatasetAdapterConfig } from "@/lib/pipelines/adapters/validateDatasetAdapter";
import type { CheckIntegrityAdapterConfig } from "@/lib/pipelines/adapters/checkIntegrityAdapter";
import type { NewRowsAdapterConfig } from "@/lib/pipelines/adapters/newRowsAdapter";
import type { UpsertRowsAdapterConfig } from "@/lib/pipelines/adapters/upsertRowsAdapter";
import type { ReplacePartitionsAdapterConfig } from "@/lib/pipelines/adapters/replacePartitionsAdapter";
import type { FetchUrlAdapterConfig } from "@/lib/pipelines/adapters/fetchUrlAdapter";
import { DEFAULT_CAPTURE_DEVICE_CONFIG, type CaptureDeviceAdapterConfig } from "@/lib/pipelines/adapters/captureDeviceAdapter";
import { DEFAULT_MAX_SESSION_ROWS, type ProcessSignalsAdapterConfig } from "@/lib/pipelines/adapters/processSignalsAdapter";
import type { CallApiAdapterConfig } from "@/lib/pipelines/adapters/callApiAdapter";
import type { PromoteModelAdapterConfig } from "@/lib/pipelines/adapters/promoteModelAdapter";
import type { ScoreEndpointAdapterConfig } from "@/lib/pipelines/adapters/scoreEndpointAdapter";
import type { RefreshKaggleAdapterConfig } from "@/lib/pipelines/adapters/refreshKaggleAdapter";
import type { RefreshHuggingFaceAdapterConfig } from "@/lib/pipelines/adapters/refreshHuggingFaceAdapter";
import type { RefreshBucketAdapterConfig } from "@/lib/pipelines/adapters/refreshBucketAdapter";
import type { RefreshDriveAdapterConfig } from "@/lib/pipelines/adapters/refreshDriveAdapter";
import type { RefreshDatabaseAdapterConfig } from "@/lib/pipelines/adapters/refreshDatabaseAdapter";
import type { WriteDatabaseAdapterConfig } from "@/lib/pipelines/adapters/writeDatabaseAdapter";
import type { BranchAdapterConfig } from "@/lib/pipelines/adapters/branchAdapter";
import type { LoopConfig } from "@/lib/pipelines/adapters/loopAdapter";
import type { ReadFolderFileConfig } from "@/lib/pipelines/adapters/readFolderFileAdapter";
import type { WaitConfig } from "@/lib/pipelines/adapters/waitAdapter";
import type { VariablesToTableConfig } from "@/lib/pipelines/adapters/variablesToTableAdapter";
import type { SetVariablesConfig } from "@/lib/pipelines/variables";
import type { MergeAdapterConfig } from "@/lib/pipelines/adapters/mergeAdapter";
import type { StopAdapterConfig } from "@/lib/pipelines/adapters/stopAdapter";
import { DEFAULT_SAVE_FILES_CONFIG, type SaveFilesAdapterConfig } from "@/lib/pipelines/adapters/saveFilesAdapter";
import { DEFAULT_SAVE_TO_BUCKET_CONFIG, type SaveToBucketAdapterConfig } from "@/lib/pipelines/adapters/saveToBucketAdapter";
import { DEFAULT_TRAIN_HEAD_CONFIG, type TrainHeadAdapterConfig } from "@/lib/pipelines/adapters/trainHeadAdapter";
import type { RunPipelineAdapterConfig } from "@/lib/pipelines/adapters/runPipelineAdapter";
import { dashboardDatasetIds } from "@/lib/pipelines/report/dashboardBindings";

export interface PaletteStep {
  operationId: string;
  label: string;
  detail: string;
  icon: "split" | "fit" | "apply" | "evaluate" | "predict" | "gate" | "package" | "finetune" | "export" | "code" | "report" | "validate" | "branch" | "merge" | "stop" | "save" | "nested" | "increment" | "table" | "download" | "variable" | "wait" | "loop";
  defaultConfig: (projectId: string) => unknown;
}

export const STEP_PALETTE: PaletteStep[] = [
  {
    operationId: "data.captureDevice",
    label: "Record from a device",
    detail: "Record a USB board, an MQTT topic, a feed or a simulated board for a set time and save it as a session",
    icon: "download",
    defaultConfig: (projectId): CaptureDeviceAdapterConfig => ({ projectId, ...DEFAULT_CAPTURE_DEVICE_CONFIG }),
  },
  {
    operationId: "data.processSignals",
    label: "Process signals (big recordings)",
    detail: "Run a flow of signal steps over a recording too big to hold, one session at a time",
    icon: "table",
    defaultConfig: (projectId): ProcessSignalsAdapterConfig => ({ projectId, prepFlowAssetId: "", maxSessionRows: DEFAULT_MAX_SESSION_ROWS }),
  },
  {
    operationId: "data.captureWebSocket",
    label: "Capture WebSocket",
    detail: "Save a WSS stream window as a dataset for downstream steps",
    icon: "download",
    defaultConfig: (projectId) => ({ projectId, url: "", format: "jsonl", durationSeconds: 30, maxRecords: 10000 }),
  },
  {
    operationId: "ml.splitDataset",
    label: "Split dataset",
    detail: "Assign rows to train, validation and test partitions",
    icon: "split",
    defaultConfig: (projectId): SplitDatasetAdapterConfig => ({ projectId, ...DEFAULT_SPLIT_CONFIG }),
  },
  {
    operationId: "ml.fitPreprocessing",
    label: "Fit preprocessing",
    detail: "Fit a PrepFlow workflow on the training rows only",
    icon: "fit",
    defaultConfig: (projectId): FitPreprocessingAdapterConfig => ({ projectId, prepFlowAssetId: "" }),
  },
  {
    operationId: "ml.applyPreprocessing",
    label: "Apply preprocessing",
    detail: "Replay fitted preprocessing on a dataset, without re-fitting",
    icon: "apply",
    defaultConfig: (projectId): ApplyPreprocessingAdapterConfig => ({ projectId }),
  },
  {
    operationId: "ml.tuneClassical",
    label: "Tune classical model",
    detail: "Search for better settings of a classical model, scored on validation rows",
    icon: "fit",
    defaultConfig: (projectId): TuneClassicalAdapterConfig => ({ projectId, modelGraphAssetId: "", ...DEFAULT_TUNE_CLASSICAL_CONFIG }),
  },
  {
    operationId: "ml.tuneNeural",
    label: "Tune neural network",
    detail: "Search for better settings of a neural network, stopping poor trials early",
    icon: "fit",
    defaultConfig: (projectId): TuneNeuralAdapterConfig => ({ projectId, modelGraphAssetId: "", ...DEFAULT_TUNE_NEURAL_CONFIG }),
  },
  {
    operationId: "ml.evaluateModel",
    label: "Evaluate model",
    detail: "Score a trained model on held-out rows",
    icon: "evaluate",
    defaultConfig: (projectId): EvaluateModelAdapterConfig => ({ projectId, partition: "test", partitions: ["train", "val", "test"] }),
  },
  {
    operationId: "ml.batchPredict",
    label: "Batch predict",
    detail: "Add a model's predictions to every row of a dataset",
    icon: "predict",
    defaultConfig: (projectId): BatchPredictAdapterConfig => ({ projectId, batchSize: 2000, includeProbabilities: true, onBadRows: "mark" }),
  },
  {
    operationId: "ml.fineTuneModel",
    label: "Fine-tune model",
    detail: "Continue training a trained model on new train rows",
    icon: "finetune",
    defaultConfig: (projectId): FineTuneModelAdapterConfig => ({ projectId, ...DEFAULT_FINE_TUNE_CONFIG }),
  },
  {
    operationId: "ml.trainHead",
    label: "Train on text or pictures",
    detail: "Read each row's text or picture with a pretrained encoder and train a classifier on what it makes of it",
    icon: "finetune",
    defaultConfig: (projectId): TrainHeadAdapterConfig => ({ projectId, ...DEFAULT_TRAIN_HEAD_CONFIG }),
  },
  {
    operationId: "ml.exportFineTuneScript",
    label: "Export fine-tune script",
    detail: "Export a Hugging Face LoRA script and its data (not run by DLWAY)",
    icon: "export",
    defaultConfig: (projectId): ExportFineTuneScriptAdapterConfig => ({ projectId, ...DEFAULT_EXPORT_SCRIPT_CONFIG }),
  },
  {
    operationId: "code.runScript",
    label: "Run code",
    detail: "Run your own JavaScript or Python over a dataset",
    icon: "code",
    defaultConfig: (projectId): RunCodeAdapterConfig => ({ projectId, runtime: "javascript", code: JS_TEMPLATE, source: { origin: "inline" }, params: {}, timeoutSec: DEFAULT_CODE_TIMEOUT_SEC }),
  },
  {
    operationId: "report.refreshDashboard",
    label: "Refresh dashboard",
    detail: "Feed the dashboard new data, after checking its fields",
    icon: "report",
    defaultConfig: (projectId): RefreshDashboardAdapterConfig => ({ projectId, datasetId: dashboardDatasetIds(projectId)[0] ?? "" }),
  },
  {
    operationId: "data.validateDataset",
    label: "Validate data",
    detail: "Check a dataset against rules before anything relies on it",
    icon: "validate",
    defaultConfig: (projectId): ValidateDatasetAdapterConfig => ({ projectId, useDatasetConstraints: true, requiredColumns: [], extraConstraints: [], onViolation: "fail" }),
  },
  {
    operationId: "data.checkIntegrity",
    label: "Check data integrity",
    detail: "Stop before training on leaked or copied rows: the Health tab's checks, as a step",
    icon: "validate",
    defaultConfig: (projectId): CheckIntegrityAdapterConfig => ({ projectId, onViolation: "fail" }),
  },
  {
    operationId: "data.fetchUrl",
    label: "Fetch from URL",
    detail: "Download a file from a public address, only when it changed",
    icon: "download",
    defaultConfig: (projectId): FetchUrlAdapterConfig => ({ projectId, url: "" }),
  },
  {
    operationId: "data.callApi",
    label: "Read from an API",
    detail: "Read a table from a web API or a SharePoint list, with a key if it wants one",
    icon: "download",
    defaultConfig: (projectId): CallApiAdapterConfig => ({ projectId, connector: { schema: "dlway-connector/1", id: "", name: "", version: "1", baseUrl: "", tables: [] }, table: "" }),
  },
  {
    operationId: "data.refreshKaggle",
    label: "Refresh from Kaggle",
    detail: "Follow a Kaggle dataset: download it only when it has a newer version",
    icon: "download",
    defaultConfig: (projectId): RefreshKaggleAdapterConfig => ({ projectId, dataset: "" }),
  },
  {
    operationId: "data.refreshHuggingFace",
    label: "Refresh from Hugging Face",
    detail: "Follow a public Hugging Face dataset: download it only when it has a newer commit",
    icon: "download",
    defaultConfig: (projectId): RefreshHuggingFaceAdapterConfig => ({ projectId, dataset: "" }),
  },
  {
    operationId: "data.refreshBucket",
    label: "Refresh from bucket",
    detail: "Follow a file in a cloud bucket: download it only when it changed",
    icon: "download",
    defaultConfig: (projectId): RefreshBucketAdapterConfig => ({ projectId, connectionId: "", key: "" }),
  },
  {
    operationId: "data.refreshDrive",
    label: "Refresh from cloud drive",
    detail: "Follow a file in Google Drive, OneDrive or Dropbox: download it only when it changed",
    icon: "download",
    defaultConfig: (projectId): RefreshDriveAdapterConfig => ({ projectId, provider: "google", accountId: "", fileId: "", fileName: "" }),
  },
  {
    operationId: "data.refreshDatabase",
    label: "Refresh from database",
    detail: "Read a table of a saved connection, only when its rows changed",
    icon: "table",
    defaultConfig: (projectId): RefreshDatabaseAdapterConfig => ({ projectId, connectionId: "", table: { engine: "", kind: "table", name: "" } }),
  },
  {
    operationId: "data.writeDatabase",
    label: "Write to database",
    detail: "Put the rows into a table of a saved connection, after you allow writing on it",
    icon: "table",
    defaultConfig: (projectId): WriteDatabaseAdapterConfig => ({ projectId, connectionId: "", table: { engine: "", name: "" }, kind: "append" }),
  },
  {
    operationId: "data.newRows",
    label: "New rows only",
    detail: "Pass on only the rows that arrived since the last successful run",
    icon: "increment",
    defaultConfig: (projectId): NewRowsAdapterConfig => ({ projectId, keyColumns: [], includeChanged: false }),
  },
  {
    operationId: "data.runSql",
    label: "Run SQL",
    detail: "Query the connected datasets with SQL and publish the result",
    icon: "table",
    defaultConfig: (projectId): RunSqlAdapterConfig => ({ projectId, sql: "select *\nfrom data\nlimit 1000" }),
  },
  {
    operationId: "data.upsertRows",
    label: "Upsert rows",
    detail: "Merge rows into a table by key: replace matching rows, add new ones",
    icon: "table",
    defaultConfig: (projectId): UpsertRowsAdapterConfig => ({ projectId, keyColumns: [] }),
  },
  {
    operationId: "data.replacePartitions",
    label: "Replace partitions",
    detail: "Keep a table in partitions: rows of a partition that arrives again replace the old ones",
    icon: "table",
    defaultConfig: (projectId): ReplacePartitionsAdapterConfig => ({ projectId, partitionColumn: "" }),
  },
  {
    operationId: "ml.qualityGate",
    label: "Quality gate",
    detail: "Approve or reject an evaluation against conditions you set",
    icon: "gate",
    defaultConfig: (projectId): QualityGateAdapterConfig => ({ projectId, conditions: [{ metric: "accuracy", op: ">=", value: 0.9, against: "threshold" }] }),
  },
  {
    operationId: "ml.scoreEndpoint",
    label: "Score with endpoint",
    detail: "Send the rows to a hosted model (Azure ML, SageMaker, Vertex AI, MLflow) and add its predictions",
    icon: "predict",
    defaultConfig: (projectId): ScoreEndpointAdapterConfig => ({ projectId, url: "", format: "records", responsePath: "predictions", outputColumn: "prediction", batchSize: 100 }),
  },
  {
    operationId: "ml.promoteModel",
    label: "Promote model",
    detail: "Make a model the champion of what it is used for when a quality gate approves it over the current one",
    icon: "gate",
    defaultConfig: (projectId): PromoteModelAdapterConfig => ({ projectId, slot: "" }),
  },
  {
    operationId: "deploy.buildPackage",
    label: "Build package",
    detail: "Package a model as a browser demo and a model file",
    icon: "package",
    defaultConfig: (projectId): BuildPackageAdapterConfig => ({ projectId, targets: ["browserDemo", "modelFile"], smokeCheck: true }),
  },
  {
    operationId: "deploy.publish",
    label: "Publish deployment",
    detail: "Send a deployment's newest build to the place it is live: a Space, a repository, GitHub Pages or the project folder",
    icon: "package",
    defaultConfig: (projectId): PublishAdapterConfig => ({ projectId, deploymentId: "", destination: "huggingface-space" }),
  },
  {
    operationId: "control.branch",
    label: "Branch",
    detail: "Send a result down one of two paths, by a condition",
    icon: "branch",
    defaultConfig: (projectId): BranchAdapterConfig => ({ projectId, condition: { kind: "switch", takeThen: true } }),
  },
  {
    operationId: "control.merge",
    label: "Merge",
    detail: "Bring the paths of a branch back together",
    icon: "merge",
    defaultConfig: (projectId): MergeAdapterConfig => ({ projectId }),
  },
  {
    operationId: "control.stop",
    label: "Stop",
    detail: "End the run here, as a success or a failure",
    icon: "stop",
    defaultConfig: (projectId): StopAdapterConfig => ({ projectId, outcome: "succeeded", message: "Nothing more to do." }),
  },
  {
    operationId: "files.saveToFolder",
    label: "Save files",
    detail: "Write a dataset, model, metrics or exported files into the project folder",
    icon: "save",
    defaultConfig: (projectId): SaveFilesAdapterConfig => ({ projectId, ...DEFAULT_SAVE_FILES_CONFIG }),
  },
  {
    operationId: "files.saveToBucket",
    label: "Save to bucket",
    detail: "Send a dataset, model, metrics or exported files to a cloud bucket (Amazon S3 or compatible)",
    icon: "save",
    defaultConfig: (projectId): SaveToBucketAdapterConfig => ({ projectId, connectionId: "", ...DEFAULT_SAVE_TO_BUCKET_CONFIG }),
  },
  {
    operationId: "pipeline.setVariables",
    label: "Set variables",
    detail: "Work out values for later steps: from a row of a table, or by formulas",
    icon: "variable",
    defaultConfig: (projectId): SetVariablesConfig => ({ projectId, assignments: [{ name: "today_text", expression: "TEXT(TODAY(), \"yyyy-mm-dd\")" }] }),
  },
  {
    operationId: "pipeline.variablesToTable",
    label: "Variables to table",
    detail: "Put the run's parameters and variables in a table of one row",
    icon: "variable",
    defaultConfig: (projectId): VariablesToTableConfig => ({ projectId }),
  },
  {
    operationId: "files.readFromFolder",
    label: "Read file",
    detail: "Read a CSV, JSON or Parquet file of the project folder as a dataset; a 'new file' trigger can hand it the file that arrived",
    icon: "download",
    defaultConfig: (projectId): ReadFolderFileConfig => ({ projectId, path: "incoming/data.csv", format: "auto" }),
  },
  {
    operationId: "control.wait",
    label: "Wait",
    detail: "Hold the run until a time passes, a file turns up or a dataset gets a new version",
    icon: "wait",
    defaultConfig: (projectId): WaitConfig => ({ projectId, until: "seconds", seconds: 60 }),
  },
  {
    operationId: "control.loop",
    label: "Loop",
    detail: "Run another pipeline once for each pass (a count, values, columns, groups, chunks, or until a condition) and collect the results",
    icon: "loop",
    defaultConfig: (projectId): LoopConfig => ({ projectId, pipelineId: "", mode: "count", count: 3, resultStepId: "", resultPort: "", collect: "concatenate" }),
  },
  {
    operationId: "pipeline.run",
    label: "Run pipeline",
    detail: "Run another published pipeline of this project and wait for it",
    icon: "nested",
    defaultConfig: (projectId): RunPipelineAdapterConfig => ({ projectId, pipelineId: "" }),
  },
];
