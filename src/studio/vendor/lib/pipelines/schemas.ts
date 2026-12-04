// Runtime (zod) validation for exactly what P0 validates at call time — not a schema per type in
// types.ts. Mirrors this repo's existing zod v4 style (e.g. app/api/studio/database/connections/
// route.ts's z.record(z.string(), z.unknown()) two-arg form).

import { z } from "zod";
import { canWriteTo } from "@/lib/database/write/policy";
import { parseFolderPath } from "./portability/folderPath";
import { LOCK_HASH, LOCK_PATH, MAX_MODULES_PER_PACKAGE } from "./code/lockedPackages";
import { MAX_PYTHON_LOCK_FILES, PYTHON_LOCK_HASH, PYTHON_LOCK_KEY } from "./code/pythonLock";

export const datasetVersionPolicySchema = z.discriminatedUnion("policy", [
  z.object({ policy: z.literal("pinned"), versionId: z.string().min(1) }),
  z.object({ policy: z.literal("latestReady") }),
]);

export type DatasetVersionPolicyInput = z.infer<typeof datasetVersionPolicySchema>;

export const datasetOutputPolicySchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("dedicated"), name: z.string().trim().min(1).max(120).optional() }),
  z.object({ mode: z.literal("existing"), datasetId: z.string().min(1) }),
]);

/** A node's own version pin/latest choice for one dataset it reads. */
export const datasetBindingSchema = z.object({
  datasetId: z.string().min(1),
  policy: datasetVersionPolicySchema,
});

export const recipeAdapterConfigSchema = z.object({
  projectId: z.string().min(1),
  datasetId: z.string().min(1),
  primary: datasetVersionPolicySchema,
  recipeAssetId: z.string().min(1),
  secondary: z.record(z.string(), datasetVersionPolicySchema).optional(),
  label: z.string().optional(),
  parameterValues: z.record(z.string(), z.unknown()).optional(),
  output: datasetOutputPolicySchema.optional(),
});

export type RecipeAdapterConfigInput = z.infer<typeof recipeAdapterConfigSchema>;

export const readDatasetAdapterConfigSchema = z.object({
  projectId: z.string().min(1),
  datasetId: z.string().min(1),
  policy: datasetVersionPolicySchema,
});

export type ReadDatasetAdapterConfigInput = z.infer<typeof readDatasetAdapterConfigSchema>;

export const prepFlowGraphAdapterConfigSchema = z.object({
  projectId: z.string().min(1),
  prepFlowAssetId: z.string().min(1),
  /** Keyed by the saved graph's source node id: which dataset (and version) feeds that source. */
  sources: z.record(z.string(), datasetBindingSchema),
  output: datasetOutputPolicySchema.optional(),
});

export type PrepFlowGraphAdapterConfigInput = z.infer<typeof prepFlowGraphAdapterConfigSchema>;

export const readModelAdapterConfigSchema = z.object({
  projectId: z.string().min(1),
  modelAssetId: z.string().min(1),
});

export type ReadModelAdapterConfigInput = z.infer<typeof readModelAdapterConfigSchema>;

export const splitDatasetAdapterConfigSchema = z
  .object({
    projectId: z.string().min(1),
    /** The test partition is whatever the train and validation fractions leave over. */
    trainFraction: z.number().min(0.01).max(0.98),
    valFraction: z.number().min(0).max(0.98),
    splitMode: z.enum(["random", "stratified", "sequential"]),
    randomSeed: z.number().int(),
    /** The class column a stratified split keeps in proportion across partitions. */
    stratifyColumn: z.string().min(1).optional(),
    output: datasetOutputPolicySchema.optional(),
  })
  .refine((c) => c.trainFraction + c.valFraction < 1, { message: "The train and validation fractions must leave some rows for the test set." })
  .refine((c) => c.splitMode !== "stratified" || !!c.stratifyColumn, { message: "Pick the column to stratify on." });

export type SplitDatasetAdapterConfigInput = z.infer<typeof splitDatasetAdapterConfigSchema>;

export const trainModelGraphAdapterConfigSchema = z.object({
  projectId: z.string().min(1),
  /** The Model Builder graph (a `modelGraph` asset) to train; its layers and training settings are read at run time. */
  modelGraphAssetId: z.string().min(1),
  modelName: z.string().trim().min(1).max(80).optional(),
});

export type TrainModelGraphAdapterConfigInput = z.infer<typeof trainModelGraphAdapterConfigSchema>;

export const trainClassicalAdapterConfigSchema = z.object({
  projectId: z.string().min(1),
  /** The Model Builder graph (a `modelGraph` asset) holding one classical-ML node. */
  modelGraphAssetId: z.string().min(1),
  /** The partition it is scored on; the "train" rows fit it. */
  evaluateOn: z.enum(["test", "val"]),
  /** Seeds the shuffles and samples inside the algorithm: the same seed on the same rows trains the same model. */
  seed: z.number().int().min(0).max(4294967295).optional(),
});

export type TrainClassicalAdapterConfigInput = z.infer<typeof trainClassicalAdapterConfigSchema>;

export const tuneClassicalAdapterConfigSchema = z.object({
  projectId: z.string().min(1),
  /** The Model Builder graph (a `modelGraph` asset) holding one classical-ML node to tune. */
  modelGraphAssetId: z.string().min(1),
  method: z.enum(["random", "tpe", "grid", "hill-climb", "annealing", "genetic"]),
  metric: z.enum(["accuracy", "f1_macro", "roc_auc", "log_loss", "rmse", "mae", "r2"]).optional(),
  trials: z.number().int().min(1).max(500),
  timeLimitMinutes: z.number().min(0.1).max(720).optional(),
  validation: z.enum(["validation", "3", "5", "loo"]),
  seed: z.number().int().min(0).max(4294967295),
});

export type TuneClassicalAdapterConfigInput = z.infer<typeof tuneClassicalAdapterConfigSchema>;

export const tuneNeuralAdapterConfigSchema = z.object({
  projectId: z.string().min(1),
  /** The Model Builder graph (a `modelGraph` asset) holding a neural network to tune. */
  modelGraphAssetId: z.string().min(1),
  method: z.enum(["random", "tpe"]),
  metric: z.enum(["val_loss", "val_accuracy"]).optional(),
  trials: z.number().int().min(1).max(200),
  timeLimitMinutes: z.number().min(0.1).max(720).optional(),
  stopPoorTrials: z.enum(["off", "median", "halving"]).optional(),
  seed: z.number().int().min(0).max(4294967295),
});

export type TuneNeuralAdapterConfigInput = z.infer<typeof tuneNeuralAdapterConfigSchema>;

export const evaluateModelAdapterConfigSchema = z.object({
  projectId: z.string().min(1),
  /** The rows to score: "test" (never seen), "val" (used to tune), or "train" (what the model learned from, to see how far it overfits). */
  partition: z.enum(["test", "val", "train"]),
  /** Score several parts in one step, one record each. When set it replaces `partition`, which is kept so steps saved before still read. */
  partitions: z.array(z.enum(["test", "val", "train"])).min(1).max(3).optional(),
  targetColumn: z.string().trim().min(1).optional(),
  /** For a model with several outputs: which one to score, by name (the first when omitted). */
  head: z.string().trim().min(1).optional(),
  /** For a head on an encoder: the text (or `media_ref`) column it reads, when the model does not record one. */
  inputColumn: z.string().trim().min(1).optional(),
});

export type EvaluateModelAdapterConfigInput = z.infer<typeof evaluateModelAdapterConfigSchema>;

export const batchPredictAdapterConfigSchema = z.object({
  projectId: z.string().min(1),
  /** For a model with several outputs: which one to predict, by name (the first when omitted). */
  head: z.string().trim().min(1).optional(),
  /** For a head on an encoder: the text (or `media_ref`) column it reads, when the model does not record one. */
  inputColumn: z.string().trim().min(1).optional(),
  batchSize: z.number().int().min(1).max(50_000).optional(),
  includeProbabilities: z.boolean().optional(),
  onBadRows: z.enum(["mark", "fail"]).optional(),
  output: datasetOutputPolicySchema.optional(),
});

export type BatchPredictAdapterConfigInput = z.infer<typeof batchPredictAdapterConfigSchema>;

export const fitPreprocessingAdapterConfigSchema = z.object({
  projectId: z.string().min(1),
  prepFlowAssetId: z.string().min(1),
  output: datasetOutputPolicySchema.optional(),
});

export type FitPreprocessingAdapterConfigInput = z.infer<typeof fitPreprocessingAdapterConfigSchema>;

export const applyPreprocessingAdapterConfigSchema = z.object({
  projectId: z.string().min(1),
  output: datasetOutputPolicySchema.optional(),
});

export type ApplyPreprocessingAdapterConfigInput = z.infer<typeof applyPreprocessingAdapterConfigSchema>;

export const gateConditionSchema = z.object({
  metric: z.string().min(1),
  op: z.enum([">=", ">", "<=", "<"]),
  value: z.number().finite(),
  against: z.enum(["threshold", "baseline"]),
});

export const qualityGateAdapterConfigSchema = z.object({
  projectId: z.string().min(1),
  conditions: z.array(gateConditionSchema).min(1, "Add at least one condition.").max(20),
});

export type QualityGateAdapterConfigInput = z.infer<typeof qualityGateAdapterConfigSchema>;

// Control flow: a branch sends what it was given down its "then" or its "else" output, chosen by one condition.
export const branchConditionSchema = z.discriminatedUnion("kind", [
  // Metrics of an evaluation, compared with fixed thresholds (a baseline comparison belongs to a quality gate).
  z.object({ kind: z.literal("metric"), conditions: z.array(gateConditionSchema.extend({ against: z.literal("threshold") })).min(1, "Add at least one condition.").max(20) }),
  z.object({ kind: z.literal("rowCount"), op: z.enum([">=", ">", "<=", "<", "==", "!="]), value: z.number().int().min(0) }),
  // A fixed choice; bind it to a yes/no pipeline parameter to make it something a run can decide.
  z.object({ kind: z.literal("switch"), takeThen: z.boolean() }),
]);

export const branchAdapterConfigSchema = z.object({
  projectId: z.string().min(1),
  condition: branchConditionSchema,
});

export type BranchAdapterConfigInput = z.infer<typeof branchAdapterConfigSchema>;

export const mergeAdapterConfigSchema = z.object({ projectId: z.string().min(1) });

export const stopAdapterConfigSchema = z.object({
  projectId: z.string().min(1),
  outcome: z.enum(["succeeded", "failed"]),
  message: z.string().trim().min(1, "Say why the run stops here.").max(300),
});

export type StopAdapterConfigInput = z.infer<typeof stopAdapterConfigSchema>;

const variableNameSchema = z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,39}$/, "A variable name starts with a letter and uses letters, digits and _ (40 characters at most).");

// Run variables: a step sets them from a row of a table and from formulas over the parameters and the variables set before.
export const setVariablesAdapterConfigSchema = z
  .object({
    projectId: z.string().min(1),
    fromRow: z
      .object({
        rowNumber: z.number().int().min(1).max(1_000_000).optional(),
        columns: z.array(z.object({ column: z.string().trim().min(1, "Name the column to take."), variable: variableNameSchema })).min(1, "Pick at least one column to take.").max(30),
      })
      .optional(),
    assignments: z.array(z.object({ name: variableNameSchema, expression: z.string().trim().min(1, "Write the formula for this variable.").max(500) })).max(30).optional(),
  })
  .superRefine((value, ctx) => {
    if ((value.fromRow?.columns.length ?? 0) + (value.assignments?.length ?? 0) === 0) ctx.addIssue({ code: "custom", message: "Set at least one variable: take a column of a row, or write a formula." });
  });

export const variablesToTableAdapterConfigSchema = z.object({
  projectId: z.string().min(1),
  names: z.array(z.string().min(1).max(80)).max(60).optional(),
  output: datasetOutputPolicySchema.optional(),
});

const parameterNameSchema = z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,39}$/, "A parameter name starts with a letter and uses letters, digits and _.");

// Loop: run another published pipeline once for each pass and collect the tables the passes make.
export const loopAdapterConfigSchema = z
  .object({
    projectId: z.string().min(1),
    pipelineId: z.string().min(1, "Choose the pipeline to run on each pass."),
    linkedRevisionId: z.string().max(120).optional(),
    mode: z.enum(["count", "values", "columns", "groups", "chunks", "repeat"]),
    count: z.number().int().min(1).max(200).optional(),
    values: z.array(z.string().max(200)).max(200).optional(),
    columnKind: z.enum(["all", "numeric", "text"]).optional(),
    groupColumn: z.string().max(200).optional(),
    chunkRows: z.number().int().min(1).max(10_000_000).optional(),
    maxPasses: z.number().int().min(1).max(200).optional(),
    stopWhen: z.enum(["noRows", "sameRowCount", "condition"]).optional(),
    stopCondition: z.string().max(300).optional(),
    itemParameter: parameterNameSchema.optional(),
    indexParameter: parameterNameSchema.optional(),
    datasetParameter: parameterNameSchema.optional(),
    versionParameter: parameterNameSchema.optional(),
    parameterValues: z.record(z.string().max(80), z.union([z.string().max(500), z.number(), z.boolean()])).optional(),
    resultStepId: z.string().min(1, "Choose which step's table each pass hands back."),
    resultPort: z.string().min(1, "Choose which output of that step."),
    collect: z.enum(["concatenate", "last"]),
    iterationColumn: z.string().max(80).optional(),
    itemColumn: z.string().max(80).optional(),
    parallel: z.number().int().min(1).max(3).optional(),
    onPassFailure: z.enum(["stop", "skip"]).optional(),
    output: datasetOutputPolicySchema.optional(),
  })
  .superRefine((value, ctx) => {
    if (value.mode === "count" && value.count === undefined) ctx.addIssue({ code: "custom", message: "Say how many passes." });
    if (value.mode === "values" && (value.values?.length ?? 0) === 0) ctx.addIssue({ code: "custom", message: "List the values, one for each pass." });
    if (value.mode === "groups" && !value.groupColumn) ctx.addIssue({ code: "custom", message: "Name the column whose groups each get a pass." });
    if (value.mode === "chunks" && value.chunkRows === undefined) ctx.addIssue({ code: "custom", message: "Say how many rows go in a chunk." });
    if (value.mode === "repeat" && value.stopWhen === "condition" && !value.stopCondition) ctx.addIssue({ code: "custom", message: "Write the condition that stops the repeat." });
    if (value.parallel && value.parallel > 1 && value.mode === "repeat") ctx.addIssue({ code: "custom", message: "A repeat works on the result of the pass before, so its passes can't go at the same time." });
  });

export const readFolderFileAdapterConfigSchema = z.object({
  projectId: z.string().min(1),
  path: z.string().trim().min(1, "Give the path of the file inside the project folder, such as incoming/orders.csv.").max(400),
  format: z.enum(["auto", "csv", "tsv", "json", "ndjson", "parquet"]),
  output: datasetOutputPolicySchema.optional(),
});

export const waitAdapterConfigSchema = z
  .object({
    projectId: z.string().min(1),
    until: z.enum(["seconds", "time", "file", "datasetVersion"]),
    seconds: z.number().min(0).max(24 * 3600).optional(),
    time: z.string().max(40).optional(),
    path: z.string().max(400).optional(),
    datasetId: z.string().max(200).optional(),
    checkEverySeconds: z.number().min(0.01).max(3600).optional(),
    giveUpAfterSeconds: z.number().min(0.01).max(24 * 3600).optional(),
    onTimeout: z.enum(["fail", "continue"]).optional(),
  })
  .superRefine((value, ctx) => {
    if (value.until === "seconds" && value.seconds === undefined) ctx.addIssue({ code: "custom", message: "Say how many seconds to wait." });
    if (value.until === "time" && !value.time) ctx.addIssue({ code: "custom", message: "Say the time to wait until, such as 07:30." });
    if (value.until === "file" && !value.path) ctx.addIssue({ code: "custom", message: "Give the path of the file to wait for." });
    if (value.until === "datasetVersion" && !value.datasetId) ctx.addIssue({ code: "custom", message: "Choose the dataset to wait for." });
  });

export const saveFilesAdapterConfigSchema = z.object({
  projectId: z.string().min(1),
  folder: z
    .string()
    .max(400)
    .superRefine((value, ctx) => {
      const parsed = parseFolderPath(value);
      if (!parsed.ok) ctx.addIssue({ code: "custom", message: parsed.message });
      else if (parsed.segments.length === 0) ctx.addIssue({ code: "custom", message: "Give a folder inside the project folder, such as pipeline-output." });
    }),
  onExisting: z.enum(["rename", "replace", "fail", "append"]),
  dataFormat: z.enum(["original", "csv", "json", "ndjson", "xml", "html", "xlsx", "xls", "xlsb", "xlsm", "ods", "arrow", "avro", "pdf", "docx", "pptx"]),
  /** Word and PowerPoint: the template in the project folder, and the values of its {{placeholders}}; the rows of the table fill the rows marked {{row.column}}. */
  document: z
    .object({
      template: z.string().min(1).max(400),
      values: z.record(z.string().min(1).max(80), z.union([z.string(), z.number().finite(), z.boolean(), z.null()])).optional(),
    })
    .optional(),
  /** PDF: how the table is printed. */
  print: z
    .object({
      paper: z.enum(["A4", "A3", "A5", "Letter", "Legal"]).optional(),
      orientation: z.enum(["portrait", "landscape"]).optional(),
      repeatHeader: z.boolean().optional(),
      fitToWidth: z.boolean().optional(),
      gridLines: z.boolean().optional(),
      rowNumbers: z.boolean().optional(),
      fontSize: z.number().min(5).max(24).optional(),
      pageBreaks: z.array(z.number().int().min(0)).max(500).optional(),
      header: z.object({ left: z.string().max(120).optional(), center: z.string().max(120).optional(), right: z.string().max(120).optional() }).optional(),
      footer: z.object({ left: z.string().max(120).optional(), center: z.string().max(120).optional(), right: z.string().max(120).optional() }).optional(),
    })
    .optional(),
  csv: z
    .object({
      delimiter: z.enum([",", ";", "\t", "|"]).optional(),
      quote: z.enum(["minimal", "all", "non-numeric", "none"]).optional(),
      lineEnding: z.enum(["lf", "crlf"]).optional(),
      bom: z.boolean().optional(),
      header: z.boolean().optional(),
      nullText: z.string().max(40).optional(),
      decimalSeparator: z.enum([".", ","]).optional(),
      dateFormat: z.string().max(40).optional(),
    })
    .optional(),
  excel: z
    .object({
      sheetName: z.string().max(31).optional(),
      startCell: z.string().regex(/^[A-Za-z]{1,3}\d{1,7}$/, "Write the start cell like B3.").optional(),
      freezeHeader: z.boolean().optional(),
      autofilter: z.boolean().optional(),
      autoSize: z.boolean().optional(),
      title: z.string().max(200).optional(),
      headerFill: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
      /** A workbook in the project folder whose look is kept: the table is written into it. */
      template: z.string().max(400).optional(),
      /** When the file is there and the step appends: a new sheet, the same sheet written again, or rows under its last row. */
      sheetMode: z.enum(["add", "replace", "append-rows"]).optional(),
      /** Values for single cells of the template, by address. */
      cells: z.record(z.string().regex(/^[A-Za-z]{1,3}\d{1,7}$/), z.union([z.string(), z.number().finite(), z.boolean(), z.null()])).optional(),
    })
    .optional(),
  /** Hive-style folders: columns (or "date_column:year|quarter|month|day") the files are divided by. */
  partitionBy: z.array(z.string().min(1).max(120)).max(5).optional(),
  /** One file for each value of this column, named after it. */
  fileNameFrom: z.string().max(120).optional(),
  /** A sensitivity label put in the files that can hold one. */
  label: z.string().max(60).optional(),
  /** The role the files are made for: what its masking rules hide from it is masked in them. */
  maskFor: z.string().max(60).optional(),
  /** With a file for each value: a list of the files, with who each is for, written beside them (distribution.csv) for whatever sends them. */
  manifest: z.object({ recipients: z.record(z.string().max(120), z.string().max(400)).optional() }).optional(),
});

export type SaveFilesAdapterConfigInput = z.infer<typeof saveFilesAdapterConfigSchema>;

/** Save Files with a bucket for a place: the same things to save and the same ways to write them, a saved connection and a folder of the bucket instead of a folder of the project. */
export const saveToBucketAdapterConfigSchema = saveFilesAdapterConfigSchema.omit({ folder: true, onExisting: true }).extend({
  /** The saved bucket connection (kept in this browser, never in the pipeline). */
  connectionId: z.string().min(1, "Choose the bucket to save into."),
  /** A folder of the bucket the files go under, such as exports/weekly; empty for the top. */
  prefix: z
    .string()
    .max(400)
    .refine((value) => !value.split("/").some((part) => part.trim() === ".."), "A folder name cannot contain \"..\"."),
  onExisting: z.enum(["rename", "replace", "fail"]),
});

export type SaveToBucketAdapterConfigInput = z.infer<typeof saveToBucketAdapterConfigSchema>;

export const runPipelineAdapterConfigSchema = z
  .object({
    projectId: z.string().min(1),
    pipelineId: z.string().trim().min(1, "Pick the pipeline to run."),
    parameterValues: z.record(z.string().min(1), z.union([z.string(), z.number().finite(), z.boolean()])).optional(),
    resultStepId: z.string().min(1).optional(),
    resultPort: z.string().min(1).optional(),
    linkedRevisionId: z.string().max(120).optional(),
  })
  .refine((c) => (c.resultStepId === undefined) === (c.resultPort === undefined), { message: "Pick both a step and its output for the result, or neither." });

export type RunPipelineAdapterConfigInput = z.infer<typeof runPipelineAdapterConfigSchema>;

export const fineTuneModelAdapterConfigSchema = z.object({
  projectId: z.string().min(1),
  epochs: z.number().int().min(1).max(1000),
  batchSize: z.number().int().min(1).max(4096),
  learningRate: z.number().gt(0).max(1),
  /** 0 keeps every layer trainable; N trains only the last N layers and freezes the rest (transfer learning). */
  trainableLayers: z.number().int().min(0).max(100),
  /** Stop when the validation loss has not improved for this many epochs (0: never). Absent: the Fine-Tune screen's default. */
  earlyStopPatience: z.number().int().min(0).max(50).optional(),
  /** The column to fit against; a model that records its own target needs none. */
  targetColumn: z.string().trim().min(1).optional(),
  modelName: z.string().trim().min(1).max(80).optional(),
  /** The saved fine-tune recipe this step was made from, kept as provenance. */
  recipeAssetId: z.string().min(1).optional(),
});

export type FineTuneModelAdapterConfigInput = z.infer<typeof fineTuneModelAdapterConfigSchema>;

/** Train a classifier on text or pictures: a pretrained encoder from the Hugging Face Hub reads each row, and a small head is trained on its vectors. */
export const trainHeadAdapterConfigSchema = z.object({
  projectId: z.string().min(1),
  encoderModelId: z.string().trim().regex(/^[\w.-]+\/[\w.-]+$/, 'Enter the encoder as a Hugging Face model id such as "Xenova/all-MiniLM-L6-v2".'),
  encoderKind: z.enum(["text", "image"]),
  encoderDtype: z.enum(["q8", "fp32"]).optional(),
  inputColumn: z.string().trim().min(1, "Pick the column that holds the text (or names each picture's file)."),
  labelColumn: z.string().trim().min(1, "Pick the column that holds the class to predict."),
  hidden: z.number().int().min(0).max(1024).optional(),
  epochs: z.number().int().min(1).max(1000).optional(),
  learningRate: z.number().gt(0).max(1).optional(),
  batchSize: z.number().int().min(1).max(4096).optional(),
  modelName: z.string().trim().min(1).max(80).optional(),
});

export type TrainHeadAdapterConfigInput = z.infer<typeof trainHeadAdapterConfigSchema>;

export const exportFineTuneScriptAdapterConfigSchema = z.object({
  projectId: z.string().min(1),
  /** A Hugging Face Hub model id such as "distilbert-base-uncased" or "org/model". */
  hfModelId: z.string().trim().regex(/^[\w.-]+(\/[\w.-]+)?$/, 'Enter a Hugging Face model id such as "distilbert-base-uncased" or "org/model".'),
  task: z.string().trim().min(1),
  textColumn: z.string().trim().min(1, "Pick the column that holds the text."),
  labelColumn: z.string().trim().min(1).optional(),
  epochs: z.number().int().min(1).max(1000),
  batchSize: z.number().int().min(1).max(1024),
  learningRate: z.number().gt(0).max(1),
  loraR: z.number().int().min(1).max(256),
  loraAlpha: z.number().int().min(1).max(1024),
  loraDropout: z.number().min(0).max(0.9),
  outputName: z.string().trim().min(1).max(80).optional(),
});

export type ExportFineTuneScriptAdapterConfigInput = z.infer<typeof exportFineTuneScriptAdapterConfigSchema>;

export const refreshDashboardAdapterConfigSchema = z.object({
  projectId: z.string().min(1),
  /** The dataset the dashboard's widgets read (the dashboard's data slot). */
  datasetId: z.string().min(1, "Pick the dataset the dashboard reads."),
  /** Also pin the dashboard to the version this refresh fed. */
  pinDashboard: z.boolean().optional(),
  /** Also keep the table behind each chart that reads a table kept in a database (asked of the database at the end of the run). On unless false. */
  includeDatabaseCharts: z.boolean().optional(),
});

export type RefreshDashboardAdapterConfigInput = z.infer<typeof refreshDashboardAdapterConfigSchema>;

const constraintBase = { id: z.string().min(1), column: z.string().trim().min(1, "Pick the column this rule checks."), severity: z.enum(["error", "warn", "info"]).optional() };
export const constraintSchema = z.discriminatedUnion("kind", [
  z.object({ ...constraintBase, kind: z.literal("in-list"), values: z.array(z.string()).min(1, "List at least one allowed value."), ignoreCase: z.boolean().optional() }),
  z.object({ ...constraintBase, kind: z.literal("length"), min: z.number().int().nonnegative().optional(), max: z.number().int().nonnegative().optional() }).refine((c) => c.min !== undefined || c.max !== undefined, { message: "A length rule needs a minimum, a maximum, or both." }),
  z.object({ ...constraintBase, kind: z.literal("range"), min: z.number().finite().optional(), max: z.number().finite().optional() }).refine((c) => c.min !== undefined || c.max !== undefined, { message: "A range rule needs a minimum, a maximum, or both." }),
  z.object({ ...constraintBase, kind: z.literal("unique") }),
  z.object({ ...constraintBase, kind: z.literal("not-null") }),
]);

export const validateDatasetAdapterConfigSchema = z.object({
  projectId: z.string().min(1),
  useDatasetConstraints: z.boolean(),
  requiredColumns: z.array(z.string().trim().min(1)).max(200),
  minRows: z.number().int().min(1).optional(),
  extraConstraints: z.array(constraintSchema).max(50),
  onViolation: z.enum(["fail", "warn"]),
  /** What a missing required column, and too few rows, mean. Errors unless set. */
  requiredSeverity: z.enum(["error", "warn", "info"]).optional(),
  minRowsSeverity: z.enum(["error", "warn", "info"]).optional(),
  /** The newest date in a column is recent enough. */
  freshness: z.object({ column: z.string().trim().min(1, "Pick the date column."), maxAgeDays: z.number().min(0), asOf: z.string().optional(), severity: z.enum(["error", "warn", "info"]).optional() }).optional(),
  /** This run has about as many rows as the last few runs of this step had. */
  volume: z.object({ tolerance: z.number().gt(0).max(10), lookback: z.number().int().min(1).max(50), minHistory: z.number().int().min(1).optional(), severity: z.enum(["error", "warn", "info"]).optional() }).optional(),
  /** Put the rows that break a row-level rule aside in a dataset of their own, and let the rest go on. */
  quarantine: z.object({ includeWarnings: z.boolean().optional() }).optional(),
  /** Keep the result of every rule of every run in a table of its own. */
  history: z.boolean().optional(),
});

export type ValidateDatasetAdapterConfigInput = z.infer<typeof validateDatasetAdapterConfigSchema>;

export const checkIntegrityAdapterConfigSchema = z.object({
  projectId: z.string().min(1),
  /** The column to predict; left out, the dataset's own target. */
  targetColumn: z.string().max(200).optional(),
  onViolation: z.enum(["fail", "warn"]),
  deep: z.boolean().optional(),
});

export const newRowsAdapterConfigSchema = z.object({
  projectId: z.string().min(1),
  keyColumns: z.array(z.string().trim().min(1)).max(10, "Use at most 10 key columns."),
  includeChanged: z.boolean(),
  restartToken: z.number().int().min(0).optional(),
  output: datasetOutputPolicySchema.optional(),
});

export type NewRowsAdapterConfigInput = z.infer<typeof newRowsAdapterConfigSchema>;

export const upsertRowsAdapterConfigSchema = z.object({
  projectId: z.string().min(1),
  keyColumns: z.array(z.string().trim().min(1)).min(1, "Pick at least one key column. It says which rows are the same row.").max(10, "Use at most 10 key columns."),
  /** What happens to a row that has been deleted at the source. Omitted: nothing — rows are never removed from the table. */
  deletes: z
    .discriminatedUnion("mode", [
      z.object({ mode: z.literal("flag"), column: z.string().trim().min(1, "Name the column that marks a delete."), value: z.string().trim().min(1, "Say what value in that column marks a delete.").max(100) }),
      z.object({ mode: z.literal("missing") }),
    ])
    .optional(),
  /** Keep the history of a row that changes instead of overwriting it (a slowly changing dimension of type 2): the row is closed and a new one starts. */
  history: z
    .object({
      trackColumns: z.array(z.string().trim().min(1)).max(100).optional(),
      validFromColumn: z.string().trim().min(1).max(100).optional(),
      validToColumn: z.string().trim().min(1).max(100).optional(),
      currentColumn: z.string().trim().min(1).max(100).optional(),
      /** The day a change takes effect (YYYY-MM-DD); today when not given. */
      asOf: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Write the date as YYYY-MM-DD.").optional(),
      closeMissing: z.boolean().optional(),
    })
    .optional(),
  output: datasetOutputPolicySchema.optional(),
});

export type UpsertRowsAdapterConfigInput = z.infer<typeof upsertRowsAdapterConfigSchema>;

export const runSqlAdapterConfigSchema = z.object({
  projectId: z.string().min(1),
  sql: z.string().min(1, "Write the query to run.").max(20_000, "A query is limited to 20,000 characters."),
  maxRows: z.number().int().min(1).max(10_000_000).optional(),
  /** Publish a result with no rows instead of failing (a loop that runs until a pass finds nothing needs it). */
  allowEmpty: z.boolean().optional(),
  output: datasetOutputPolicySchema.optional(),
});

export type RunSqlAdapterConfigInput = z.infer<typeof runSqlAdapterConfigSchema>;

export const replacePartitionsAdapterConfigSchema = z.object({
  projectId: z.string().min(1),
  partitionColumn: z.string().trim().min(1, "Name the column that says which partition a row belongs to.").max(200),
  output: datasetOutputPolicySchema.optional(),
  /** "partitioned": keep the table as one Parquet file per partition, so a run writes only the partitions it replaces. Absent or "single": one file per version. */
  storage: z.enum(["single", "partitioned"]).optional(),
});

export type ReplacePartitionsAdapterConfigInput = z.infer<typeof replacePartitionsAdapterConfigSchema>;

export const scoreEndpointAdapterConfigSchema = z.object({
  projectId: z.string().min(1),
  url: z.string().trim().min(1, "Enter the address of the scoring service.").max(2000),
  headers: z.array(z.object({ name: z.string().max(200), value: z.string().max(4000) })).max(20).optional(),
  format: z.enum(["records", "instances", "columns-data", "csv"]),
  bodyKey: z.string().max(100).optional(),
  columns: z.array(z.string()).max(500).optional(),
  batchSize: z.number().int().min(1).max(10_000).optional(),
  responsePath: z.string().max(200).optional(),
  outputColumn: z.string().trim().max(100).optional(),
  output: datasetOutputPolicySchema.optional(),
});

export type ScoreEndpointAdapterConfigInput = z.infer<typeof scoreEndpointAdapterConfigSchema>;

export const promoteModelAdapterConfigSchema = z.object({
  projectId: z.string().min(1),
  slot: z.string().trim().min(1, "Name what the model is used for, such as churn.").max(100),
});

export type PromoteModelAdapterConfigInput = z.infer<typeof promoteModelAdapterConfigSchema>;

export const fetchUrlAdapterConfigSchema = z.object({
  projectId: z.string().min(1),
  url: z.string().trim().min(1, "Enter the address of the file to fetch.").max(2000),
  whenUnchanged: z.enum(["skip", "pass"]).optional(),
  restartToken: z.number().int().min(0).optional(),
  output: datasetOutputPolicySchema.optional(),
});

export type FetchUrlAdapterConfigInput = z.infer<typeof fetchUrlAdapterConfigSchema>;

export const captureWebSocketAdapterConfigSchema = z.object({
  projectId: z.string().min(1),
  url: z.string().trim().min(1).max(2000),
  format: z.enum(["jsonl", "text"]),
  durationSeconds: z.number().int().min(1).max(600),
  maxRecords: z.number().int().min(1).max(50_000),
  output: datasetOutputPolicySchema.optional(),
});

export const captureDeviceAdapterConfigSchema = z.object({
  projectId: z.string().min(1),
  transport: z.enum(["serial", "simulator", "websocket", "mqtt"]),
  portKey: z.string().trim().max(20).optional(),
  portIndex: z.number().int().min(0).max(32).optional(),
  topic: z.string().trim().max(500).optional(),
  username: z.string().max(200).optional(),
  passwordSecret: z.string().max(60).optional(),
  frameHeader: z.string().max(60).optional(),
  frameFields: z.string().max(2000).optional(),
  frameLittleEndian: z.boolean().optional(),
  frameChecksum: z.enum(["none", "sum8", "xor8", "crc8", "crc16-ccitt", "crc16-modbus"]).optional(),
  frameChecksumCovers: z.enum(["fields", "frame"]).optional(),
  baudRate: z.number().int().min(1).max(4_000_000).optional(),
  dataBits: z.union([z.literal(7), z.literal(8)]).optional(),
  stopBits: z.union([z.literal(1), z.literal(2)]).optional(),
  parity: z.enum(["none", "even", "odd"]).optional(),
  flowControl: z.enum(["none", "hardware"]).optional(),
  settleSeconds: z.number().min(0).max(30).optional(),
  sendOnConnect: z.string().max(200).optional(),
  scenario: z.enum(["motion", "mains", "temperature", "heartbeat"]).optional(),
  simulatorRateHz: z.number().min(1).max(2000).optional(),
  simulatorClock: z.boolean().optional(),
  url: z.string().trim().max(2000).optional(),
  format: z.enum(["auto", "plotter", "csv", "jsonl", "binary"]),
  delimiter: z.enum([",", "\t", ";", " "]).optional(),
  columns: z.string().max(1000).optional(),
  hasHeader: z.boolean().optional(),
  time: z.enum(["auto", "device", "rate", "computer"]),
  deviceColumn: z.string().max(60).optional(),
  deviceUnit: z.enum(["s", "ms", "us"]).optional(),
  declaredRateHz: z.number().positive().max(1_000_000).optional(),
  durationSeconds: z.number().int().min(1).max(21_600),
  maxRecords: z.number().int().min(1).max(1_000_000),
  session: z.string().max(100).optional(),
  label: z.string().max(60).optional(),
  append: z.boolean().optional(),
  output: datasetOutputPolicySchema.optional(),
});

export const processSignalsAdapterConfigSchema = z.object({
  projectId: z.string().min(1),
  prepFlowAssetId: z.string().min(1, "Choose the PrepFlow flow to run."),
  maxSessionRows: z.number().int().min(1000).max(50_000_000),
  output: datasetOutputPolicySchema.optional(),
});

export const callApiAdapterConfigSchema = z.object({
  projectId: z.string().min(1),
  connector: z.object({ baseUrl: z.string().min(1, "Choose or paste a connector: the file that says where the API is and how to read it.") }).passthrough(),
  table: z.string().trim().min(1, "Choose the table of the connector to read."),
  params: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
  secrets: z.record(z.string(), z.string()).optional(),
  maxRecords: z.number().int().min(1).optional(),
  whenUnchanged: z.enum(["skip", "pass"]).optional(),
  restartToken: z.number().int().min(0).optional(),
  output: datasetOutputPolicySchema.optional(),
});

export type CallApiAdapterConfigInput = z.infer<typeof callApiAdapterConfigSchema>;

export const refreshKaggleAdapterConfigSchema = z.object({
  projectId: z.string().min(1),
  dataset: z.string().trim().min(1, "Enter the Kaggle dataset as owner/dataset.").max(200),
  fileName: z.string().trim().max(300).optional(),
  whenUnchanged: z.enum(["skip", "pass"]).optional(),
  restartToken: z.number().int().min(0).optional(),
  output: datasetOutputPolicySchema.optional(),
});

export type RefreshKaggleAdapterConfigInput = z.infer<typeof refreshKaggleAdapterConfigSchema>;

export const refreshHuggingFaceAdapterConfigSchema = z.object({
  projectId: z.string().min(1),
  dataset: z.string().trim().min(1, "Enter the Hugging Face dataset as owner/name.").max(200),
  file: z.string().trim().max(300).optional(),
  revision: z.string().trim().max(120).optional(),
  /** Read with the Hugging Face token saved in this browser (Data Hub → Hugging Face), for a private or gated dataset. Only the choice is kept here — never the token. */
  useSavedToken: z.boolean().optional(),
  whenUnchanged: z.enum(["skip", "pass"]).optional(),
  restartToken: z.number().int().min(0).optional(),
  output: datasetOutputPolicySchema.optional(),
});

export type RefreshHuggingFaceAdapterConfigInput = z.infer<typeof refreshHuggingFaceAdapterConfigSchema>;

export const refreshBucketAdapterConfigSchema = z.object({
  projectId: z.string().min(1),
  /** The bucket connection this browser holds (Data Hub → cloud storage). Only its id is kept here — never its key. */
  connectionId: z.string().trim().min(1, "Choose a bucket connection."),
  connectionName: z.string().max(200).optional(),
  key: z.string().trim().min(1, "Enter the file's key in the bucket.").max(1024),
  whenUnchanged: z.enum(["skip", "pass"]).optional(),
  restartToken: z.number().int().min(0).optional(),
  output: datasetOutputPolicySchema.optional(),
});

export type RefreshBucketAdapterConfigInput = z.infer<typeof refreshBucketAdapterConfigSchema>;

export const refreshDriveAdapterConfigSchema = z.object({
  projectId: z.string().min(1),
  provider: z.enum(["google", "microsoft", "dropbox"]),
  /** The signed-in account this browser holds (Data Hub → Google Drive or OneDrive). Only its id is kept here, never a token. */
  accountId: z.string().trim().min(1, "Choose an account."),
  accountLabel: z.string().max(200).optional(),
  fileId: z.string().trim().min(1, "Choose the file to follow.").max(512),
  driveId: z.string().max(512).optional(),
  fileName: z.string().max(300),
  exportAs: z.string().max(200).optional(),
  shared: z.boolean().optional(),
  whenUnchanged: z.enum(["skip", "pass"]).optional(),
  restartToken: z.number().int().min(0).optional(),
  output: datasetOutputPolicySchema.optional(),
});

export type RefreshDriveAdapterConfigInput = z.infer<typeof refreshDriveAdapterConfigSchema>;

const databaseTableRefSchema = z.object({
  engine: z.string().trim().min(1, "Choose a table.").max(40),
  kind: z.enum(["table", "view", "collection"]),
  database: z.string().max(200).optional(),
  schema: z.string().max(200).optional(),
  name: z.string().trim().min(1, "Choose a table.").max(300),
  displayName: z.string().max(400).optional(),
});

export const refreshDatabaseAdapterConfigSchema = z.object({
  projectId: z.string().min(1),
  connectionId: z.string().trim().min(1, "Choose a database connection.").max(200),
  connectionName: z.string().max(200).optional(),
  table: databaseTableRefSchema,
  maxRows: z.number().int().min(1).max(500_000).optional(),
  whenUnchanged: z.enum(["skip", "pass"]).optional(),
  restartToken: z.number().int().min(0).optional(),
  /** Columns that identify a row, to read in order by. Omitted: the table's primary key. */
  keyColumns: z.array(z.string().trim().min(1).max(200)).max(8).optional(),
  /** Read only what is past where the last run got to. */
  incremental: z
    .object({
      column: z.string().trim().min(1, "Choose the column that marks new rows.").max(200),
      overlap: z.number().min(0).max(10_000_000).optional(),
    })
    .optional(),
  output: datasetOutputPolicySchema.optional(),
});

export type RefreshDatabaseAdapterConfigInput = z.infer<typeof refreshDatabaseAdapterConfigSchema>;

export const writeDatabaseAdapterConfigSchema = z
  .object({
    projectId: z.string().min(1),
    connectionId: z.string().trim().min(1, "Choose a database connection.").max(200),
    connectionName: z.string().max(200).optional(),
    table: z.object({
      engine: z.string().trim().min(1, "Choose the table to write to.").max(40),
      schema: z.string().max(300).optional(),
      name: z.string().trim().min(1, "Choose the table to write to.").max(300),
      displayName: z.string().max(400).optional(),
    }),
    kind: z.enum(["append", "upsert", "replace"]),
    /** For an upsert: the columns that say which rows are the same row. */
    keyColumns: z.array(z.string().trim().min(1).max(300)).max(16).optional(),
  })
  .superRefine((value, ctx) => {
    if (value.table.engine && !canWriteTo(value.table.engine)) ctx.addIssue({ code: "custom", path: ["table", "engine"], message: "A pipeline can write to Postgres, MySQL and SQL Server tables." });
    if (value.kind === "upsert" && (value.keyColumns ?? []).length === 0) ctx.addIssue({ code: "custom", path: ["keyColumns"], message: "Name the key columns that say which rows are the same row." });
  });

export type WriteDatabaseAdapterConfigInput = z.infer<typeof writeDatabaseAdapterConfigSchema>;

export const CODE_MAX_CHARS = 200_000;

/** A name a script uses for an extra input or output: a plain identifier that can't be one the script already has. */
export const RESERVED_CODE_NAMES = new Set(["data", "output", "inputs", "outputs", "params", "df"]);
export const MAX_EXTRA_CODE_PORTS = 4;
const codeAxisName = z
  .string()
  .regex(/^[A-Za-z][A-Za-z0-9_]{0,30}$/, "A name starts with a letter and uses only letters, digits and underscores.")
  .refine((name) => !RESERVED_CODE_NAMES.has(name.toLowerCase()), { message: "That name is already used by the script (data, output, inputs, outputs, params, df)." });
const codeNameList = z.array(codeAxisName).max(MAX_EXTRA_CODE_PORTS).refine((names) => new Set(names.map((n) => n.toLowerCase())).size === names.length, { message: "Each name can be used once." });

export const runCodeAdapterConfigSchema = z.object({
  projectId: z.string().min(1),
  runtime: z.enum(["javascript", "python"]),
  /** The script this step runs — its own copy, so editing the source file later never changes it. */
  code: z.string().min(1, "Enter the code to run.").max(CODE_MAX_CHARS),
  source: z.object({ origin: z.enum(["inline", "project-file"]), path: z.string().optional(), importedAt: z.number().optional() }),
  /** Local files a JavaScript script requires, copied along with it (project path -> content). */
  files: z.record(z.string(), z.string().max(CODE_MAX_CHARS)).optional(),
  /** Libraries loaded before the script: Pyodide packages and exact PyPI versions for Python, exact npm versions for JavaScript
   *  (see code/packages.ts, which also says what is wrong with an entry — it depends on the runtime). */
  packages: z.array(z.string().regex(/^[@A-Za-z0-9_.\/=+!~-]+$/, "That isn't a valid package entry.").max(120)).max(20).optional(),
  /** For JavaScript: a SHA-256 for every module the packages load (see code/lockedPackages.ts). With it the step runs those exact
   *  modules — from a copy saved on this device when there is one, so it can run offline. */
  packageLock: z
    .record(
      z.string().max(120),
      z
        .record(z.string().regex(LOCK_PATH, "That isn't a module path.").max(300), z.string().regex(LOCK_HASH, "That isn't a SHA-256 hash."))
        .refine((modules) => Object.keys(modules).length <= MAX_MODULES_PER_PACKAGE, { message: "A package lock lists too many modules." }),
    )
    .refine((lock) => Object.keys(lock).length <= 20, { message: "A lock covers too many packages." })
    .optional(),
  /** For Python: a SHA-256 for every file of the offline copy of Python kept on this device (see code/pythonLock.ts). With it the step runs
   *  only those exact files, and refuses to run if any has changed or is missing. */
  pythonLock: z
    .record(z.string().regex(PYTHON_LOCK_KEY, "That isn't a kept Python file.").max(600), z.string().regex(PYTHON_LOCK_HASH, "That isn't a SHA-256 hash."))
    .refine((lock) => Object.keys(lock).length >= 1 && Object.keys(lock).length <= MAX_PYTHON_LOCK_FILES, { message: "A Python lock lists between 1 and " + MAX_PYTHON_LOCK_FILES + " files." })
    .optional(),
  params: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])),
  timeoutSec: z.number().int().min(1).max(600),
  trust: z.object({ codeHash: z.string().min(1), trustedAt: z.number() }).optional(),
  output: datasetOutputPolicySchema.optional(),
  /** Datasets besides "data" the script reads, by name (`inputs.<name>`). Each is an input the step needs connected. */
  inputNames: codeNameList.optional(),
  /** Datasets besides "output" the script produces, by name; when there are any the script returns an object with one entry per output. */
  outputNames: codeNameList.optional(),
});

export type RunCodeAdapterConfigInput = z.infer<typeof runCodeAdapterConfigSchema>;

export const PACKAGE_TARGETS = ["browserDemo", "modelFile"] as const;

export const buildPackageAdapterConfigSchema = z.object({
  projectId: z.string().min(1),
  /** What the package contains: a standalone page that runs the model in a browser, and/or the model file itself. */
  targets: z
    .array(z.enum(PACKAGE_TARGETS))
    .min(1, "Pick at least one thing to package.")
    .refine((targets) => new Set(targets).size === targets.length, { message: "Each package target can be listed once." }),
  packageName: z.string().trim().min(1).max(80).optional(),
  /** Run the model once on a check input and refuse to build a package it can't answer. */
  smokeCheck: z.boolean(),
});

export type BuildPackageAdapterConfigInput = z.infer<typeof buildPackageAdapterConfigSchema>;

/** Where a pipeline can publish a deployment: the places the Deployment section's Publish section sends it to. */
export const PUBLISH_DESTINATIONS = ["huggingface-space", "huggingface-model", "huggingface-app", "github-pages", "github-repo", "project-folder"] as const;

export const publishAdapterConfigSchema = z
  .object({
    projectId: z.string().min(1),
    /** The deployment to publish: the page, the settings and where it is live are kept on it. */
    deploymentId: z.string().min(1, "Choose the deployment to publish."),
    destination: z.enum(PUBLISH_DESTINATIONS),
    /** For a Python Space: which app. */
    app: z.enum(["gradio", "streamlit", "api"]).optional(),
    name: z.string().trim().min(1).max(80).optional(),
    /** After sending it, ask the place whether it is up (a Space that builds, a Pages site that deploys). Absent: the step ends once the files are sent. */
    verify: z
      .object({
        /** How long to keep asking while the place is still building, in seconds. */
        waitSeconds: z.number().int().min(5).max(1800).optional(),
        /** What to do when the place says it is not working: put the release that was live before back, or leave the new one where it is. */
        onUnhealthy: z.enum(["keep", "rollBack"]).optional(),
      })
      .optional(),
  })
  .refine((config) => config.destination !== "huggingface-app" || !!config.app, { message: "Choose which app to publish: Gradio, Streamlit or the API.", path: ["app"] });

export type PublishAdapterConfigInput = z.infer<typeof publishAdapterConfigSchema>;

export const readFittedAdapterConfigSchema = z.object({
  projectId: z.string().min(1),
  fittedAssetId: z.string().min(1),
});

export type ReadFittedAdapterConfigInput = z.infer<typeof readFittedAdapterConfigSchema>;

export const capabilityDescriptorSchema = z.object({
  name: z.string(),
  label: z.string(),
  webStudioSession: z.object({ supported: z.boolean(), description: z.string() }),
});
