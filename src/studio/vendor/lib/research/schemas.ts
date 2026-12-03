import { z } from "zod";
import { RESEARCH_LIMITS } from "./limits";

const id = z.string().min(1).max(160);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const blobHash = z.string().regex(/^(sha256|mrkl)-[a-f0-9]{64}$/);
export const scalarSchema = z.union([z.string().max(4096), z.number().finite(), z.boolean(), z.null(), z.array(z.union([z.string().max(256), z.number().finite()])).max(512)]);
export const evidenceSchema = z.object({
  documentId: id, documentHash: hash, page: z.number().int().positive().max(200), blockId: id,
  start: z.number().int().nonnegative(), end: z.number().int().nonnegative(), quote: z.string().min(1).max(500),
  method: z.enum(["text", "manual", "ocr", "vision"]),
}).strict();
export const candidateSchema = z.object({
  id, experimentId: id, path: z.string().min(1).max(256), value: scalarSchema,
  unit: z.string().max(80), evidence: z.array(evidenceSchema).min(1).max(20),
}).strict();
export const resolvedValueSchema = z.object({
  effectiveValue: scalarSchema, origin: z.enum(["reported", "derived", "dlway-default", "user-override"]),
  status: z.enum(["accepted", "needs-review", "conflict", "blocking"]),
  /** When a reader confirmed a value that was read from page images against the page. */
  confirmedAt: z.number().optional(),
  reportedCandidates: z.array(candidateSchema), evidence: z.array(evidenceSchema),
  defaultRule: z.object({ id, version: z.string(), reason: z.string(), value: scalarSchema }).nullable(),
  derivation: z.object({ formula: z.string(), inputs: z.array(z.string()) }).nullable(),
  overrides: z.array(z.object({ previousValue: scalarSchema, previousOrigin: z.string(), reason: z.string(), at: z.number() })),
}).strict();
const bbox = z.tuple([z.number(), z.number(), z.number(), z.number()]);
/** What the parser measured on a page, so the interface can say why it was (or was not) called a scan. */
export const scanSchema = z.object({
  chars: z.number().int().nonnegative(), imageCoverage: z.number().min(0).max(1), textQuality: z.number().min(0).max(1),
  /** Effective resolution of the page's main image, when it has one. */
  dpi: z.number().positive().optional(),
  reason: z.enum(["no-text", "scan", "garbled", "hidden-text"]).nullable(),
}).strict();
export const ocrInfoSchema = z.object({
  engine: z.string().max(80), engineVersion: z.string().max(80), languages: z.array(z.string().max(16)).max(8),
  dpi: z.number().positive(), meanConfidence: z.number().min(0).max(100), at: z.number(),
}).strict();
/** A page read by the user's own AI provider from an image of it: which model, and how its numbers compared with the local reading. */
export const visionInfoSchema = z.object({
  provider: z.string().max(80), model: z.string().max(200), at: z.number(),
  /** Numbers in the model's text that were looked for in the local reading, and how many of those were not there. */
  numbers: z.number().int().nonnegative(), differing: z.number().int().nonnegative(),
}).strict();
export const paperPageSchema = z.object({
  page: z.number().int().positive(), width: z.number().positive(), height: z.number().positive(), rotation: z.number(),
  // `origin` is absent for the PDF's own text layer. For OCR and vision blocks `confidence` is 0-100,
  // `uncertain` lists the [start, end) ranges of the text to double-check, and `lines` gives each
  // line's range in the block text and its box, so a cited line can be marked on the page.
  blocks: z.array(z.object({
    id, text: z.string().max(100_000), bbox,
    origin: z.enum(["ocr", "vision", "manual"]).optional(), confidence: z.number().min(0).max(100).optional(),
    uncertain: z.array(z.tuple([z.number().int().nonnegative(), z.number().int().nonnegative()])).max(5000).optional(),
    lines: z.array(z.object({ start: z.number().int().nonnegative(), end: z.number().int().nonnegative(), bbox })).max(5000).optional(),
  })),
  needsOcr: z.boolean(), warnings: z.array(z.string()),
  scan: scanSchema.optional(), ocr: ocrInfoSchema.optional(),
  // When a reader last corrected this page's text by hand (the corrected blocks have origin "manual").
  editedAt: z.number().optional(),
  vision: visionInfoSchema.optional(),
}).strict();
export const documentSchema = z.object({
  schemaVersion: z.literal(1), id, projectId: id, hash, blobHash: blobHash.nullable(), parsedHash: blobHash.nullable(),
  filename: z.string().max(512), source: z.enum(["pdf", "arxiv", "manual"]), sourceInput: z.string().max(2048),
  arxivId: z.string().max(100).nullable(), title: z.string().max(1000), authors: z.array(z.string().max(200)),
  size: z.number().int().nonnegative(), pageCount: z.number().int().nonnegative().max(200), parserVersion: z.string(),
  status: z.enum(["parsing", "ready", "needs_ocr", "failed"]), diagnostics: z.array(z.string()), createdAt: z.number(),
  // Absent for a source with no scanned pages. `pending` pages still have no usable text.
  ocr: z.object({ pending: z.number().int().nonnegative(), read: z.number().int().nonnegative(), engine: z.string().max(80).optional(), meanConfidence: z.number().min(0).max(100).optional(), at: z.number().optional(), vision: z.number().int().nonnegative().optional(), edited: z.number().int().nonnegative().optional() }).strict().optional(),
}).strict();
export const assignmentSchema = z.object({
  documentId: id, role: z.enum(["primary", "supplement", "reference", "comparison"]), included: z.boolean(), parentId: id.nullable(),
}).strict();
export const sessionStates = ["draft", "parsing", "extracting", "reconciling", "review_required", "spec_ready", "generating", "static_validating", "generated", "runtime_required", "awaiting_run", "smoke_testing", "smoke_passed", "training", "evaluating", "results_ready", "cancelled", "failed", "interrupted", "awaiting_credentials", "budget_stopped"] as const;
export const sessionSchema = z.object({
  schemaVersion: z.literal(1), id, projectId: id, title: z.string().min(1).max(300), mode: z.enum(["reproduce", "compare", "hybrid"]),
  assignments: z.array(assignmentSchema).max(RESEARCH_LIMITS.documents), selectedExperimentId: id.nullable(), latestSpecId: id.nullable(),
  state: z.enum(sessionStates), revision: z.number().int().positive(), diagnostic: z.string().nullable(), createdAt: z.number(), updatedAt: z.number(),
}).strict();
// Operation kinds remain strings so unknown mathematics is retained and diagnosed by the compiler.
export const operationSchema = z.object({ id, kind: z.string().min(1).max(80), inputs: z.array(id).max(16), params: z.record(z.string(), scalarSchema), evidence: z.array(evidenceSchema) }).strict();
// A paper does not always write its whole network down: an input size, layers or output that were not read are left empty, and nothing can be generated until they are known.
export const architectureSchema = z.object({
  inputShape: z.array(z.number().int().positive()).max(3), layout: z.enum(["NC", "NCHW", "NHWC"]),
  operations: z.array(operationSchema).max(200), outputId: z.string().max(160), output: z.enum(["logits", "probabilities", "values"]),
}).strict();
export const completeArchitecture = (architecture: { inputShape: readonly number[]; operations: readonly unknown[]; outputId: string }) => architecture.inputShape.length > 0 && architecture.operations.length > 0 && architecture.outputId !== "";
export const metricSchema = z.object({ name: z.string().min(1).max(80), definition: z.string().max(500), unit: z.enum(["fraction", "percent", "count", "value"]), split: z.enum(["train", "validation", "test"]), averaging: z.enum(["none", "macro", "micro", "weighted"]), direction: z.enum(["higher", "lower"])}).strict();
export const figureSchema = z.object({
  id, label: z.string().max(100), panel: z.string().max(20), title: z.string().max(300), caption: z.string().max(2000),
  evidence: z.array(evidenceSchema), kind: z.enum(["learning_curve", "confusion_matrix", "method_comparison", "roc", "pr", "regression_scatter", "residuals", "ablation", "architecture", "unknown"]),
  experimentIds: z.array(id).min(1).max(20), metric: metricSchema, xLabel: z.string().max(200), yLabel: z.string().max(200),
  normalization: z.enum(["none", "row", "column", "all"]), supported: z.boolean(), included: z.boolean(), diagnostic: z.string().nullable(),
  positiveClass: z.string().max(200).nullable().optional(),
  reported: z.array(z.object({ method: z.string().max(100), value: z.number().finite(), evidence: z.array(evidenceSchema).min(1) })),
}).strict();
export const experimentSchema = z.object({
  id, title: z.string().max(300), task: z.enum(["tabular_classification", "tabular_regression", "image_classification", "classical_classification", "unsupported"]),
  sourceDocumentId: id, architecture: architectureSchema,
  parameters: z.record(z.string(), resolvedValueSchema),
  dataset: z.object({ name: z.string().max(300), version: z.string().max(200), protocol: z.string().max(2000), preprocessing: z.string().max(2000) }).strict(),
  metrics: z.array(metricSchema),
  /** A variant made in DLWAY of this experiment (M9, §4.6): the same data and protocol, another network. */
  variantOf: id.optional(),
}).strict();
export const conflictSchema = z.object({ id, experimentId: id, path: z.string(), candidates: z.array(candidateSchema).min(2), severity: z.enum(["blocking", "warning"]), selectedCandidateId: id.nullable(), userValue: scalarSchema, reason: z.string(), resolvedAt: z.number().nullable() }).strict();
export const specSchema = z.object({
  schemaVersion: z.literal(1), id, sessionId: id, projectId: id, revision: z.number().int().positive(), hash: z.string(), title: z.string().max(300),
  sources: z.array(z.object({ documentId: id, hash, title: z.string(), role: assignmentSchema.shape.role, arxivId: z.string().nullable() })).max(10),
  experiments: z.array(experimentSchema).min(1).max(20), figures: z.array(figureSchema).max(100), conflicts: z.array(conflictSchema),
  assumptions: z.array(z.string()), createdAt: z.number(),
}).strict();

// The provider schema avoids open-ended objects: JSON values are strings and validated locally.
export const extractionSchema = z.object({
  title: z.string().max(1000), authors: z.array(z.string().max(200)).max(100),
  experiments: z.array(z.object({
    id, title: z.string().max(300), task: experimentSchema.shape.task,
    inputShape: z.array(z.number().int().positive()).max(3), layout: architectureSchema.shape.layout,
    outputId: z.string().max(160), output: architectureSchema.shape.output,
    operations: z.array(z.object({ id, kind: z.string().max(80), inputs: z.array(id), params: z.array(z.object({ name: z.string().max(80), valueJson: z.string().max(4096) })), evidence: z.array(evidenceSchema) })).max(200),
    datasetName: z.string().max(300), datasetVersion: z.string().max(200), protocol: z.string().max(2000), preprocessing: z.string().max(2000),
  })).max(20),
  facts: z.array(z.object({ experimentId: id, path: z.string().max(256), valueJson: z.string().max(4096), unit: z.string().max(80), evidence: z.array(evidenceSchema).min(1).max(20) })).max(500),
  figures: z.array(figureSchema).max(100), diagnostics: z.array(z.string().max(500)).max(100),
}).strict();
// What the paper says it measured (M9, §4.2). A stage of its own with a schema of its own, so the other stages, and the records cached for them, are unchanged.
export const reportedExtractionSchema = z.object({
  results: z.array(z.object({
    experimentId: id, metric: z.string().max(80), split: z.enum(["train", "validation", "test"]), unit: z.enum(["fraction", "percent", "count", "value"]),
    averaging: z.enum(["none", "macro", "micro", "weighted"]), value: z.number().finite(),
    aggregate: z.enum(["single", "mean", "median", "best", "unknown"]), runs: z.number().int().positive().max(1000).nullable(),
    spreadKind: z.enum(["none", "std", "sem", "ci95", "range"]), spreadValue: z.number().finite(),
    variant: z.string().max(200), conditions: z.string().max(500),
    evidence: z.array(evidenceSchema).min(1).max(5),
  })).max(100),
  diagnostics: z.array(z.string().max(500)).max(50),
}).strict();
export const reportedResultSchema = z.object({
  id, experimentId: id, metric: z.string().min(1).max(80), split: z.enum(["train", "validation", "test"]), unit: z.enum(["fraction", "percent", "count", "value"]),
  averaging: z.enum(["none", "macro", "micro", "weighted"]), value: z.number().finite(),
  aggregate: z.enum(["single", "mean", "median", "best", "unknown"]), runs: z.number().int().positive().max(1000).nullable(),
  spread: z.object({ kind: z.enum(["std", "sem", "ci95", "range"]), value: z.number().finite().nonnegative() }).strict().nullable(),
  variant: z.string().max(200).nullable(), conditions: z.string().max(500).nullable(),
  evidence: z.array(evidenceSchema).max(20),
  /** Nothing is compared until a person has confirmed it (or typed it in themselves). */
  status: z.enum(["needs-review", "confirmed", "rejected"]), origin: z.enum(["paper", "user"]),
}).strict();
/** What a person has said about how the paper measured, and about their own data, per experiment. Null means not said. */
export const paperProtocolSchema = z.object({
  experimentId: id,
  split: z.enum(["official", "random", "kfold", "other"]).nullable(),
  augmentation: z.array(z.string().max(80)).max(20).nullable(),
  evaluation: z.string().max(80).nullable(),
  parameters: z.number().int().positive().nullable(),
  variant: z.string().max(200).nullable(),
  boundDataset: z.string().max(300).nullable(),
  boundSplitOfficial: z.boolean(),
}).strict();
/** A simple baseline trained on the experiment's own split (M9, §4.7). Never part of the paper comparison. */
export const paperBaselineSchema = z.object({
  experimentId: id,
  specHash: hash,
  model: z.enum(["majority", "mean", "logistic", "linear", "random_forest", "mlp", "logistic_pixels", "cnn"]),
  split: z.enum(["validation", "test"]),
  metrics: z.array(z.object({ name: z.string().max(40), value: z.number().finite() }).strict()).max(4),
  rows: z.number().int().nonnegative(),
  trainRows: z.number().int().nonnegative(),
  note: z.string().max(600).nullable(),
  at: z.number(),
}).strict();
export const paperFactsSchema = z.object({ schemaVersion: z.literal(1), reported: z.array(reportedResultSchema).max(200), protocols: z.array(paperProtocolSchema).max(20), baselines: z.array(paperBaselineSchema).max(100).optional() }).strict();
export const extractionRecordSchema = z.object({ id, projectId: id, sessionId: id, documentId: id, stage: z.string(), fingerprint: hash, data: extractionSchema, reported: reportedExtractionSchema.shape.results.optional(), provider: z.string(), model: z.string(), createdAt: z.number() }).strict();
export const generationSchema = z.object({
  schemaVersion: z.literal(1), id, projectId: id, sessionId: id, specId: id, specHash: hash, configHash: hash,
  revision: z.number().int().positive(), compilerVersion: z.string(), templateVersion: z.string(), target: z.enum(["pytorch", "tfjs", "sklearn"]),
  files: z.record(z.string(), z.string()), hashes: z.record(z.string(), hash), baseline: z.record(z.string(), z.string()),
  status: z.enum(["commit_pending", "committed", "rollback_required"]), validation: z.enum(["not_run", "static_passed", "smoke_passed", "failed"]),
  diagnostic: z.string().nullable(), createdAt: z.number(),
}).strict();
export const observationSchema = z.object({ epoch: z.number().finite().nonnegative(), split: metricSchema.shape.split, metric: z.string().max(80), value: z.number().finite(), unit: metricSchema.shape.unit }).strict();
export const runSchema = z.object({
  schemaVersion: z.literal(1), id, projectId: id, sessionId: id, experimentId: id, generationId: id, specHash: hash, configHash: hash, codeHash: hash, dataHash: hash,
  config: z.record(z.string(), scalarSchema), mode: z.enum(["smoke", "full"]), runtime: z.string().max(300), environment: z.record(z.string(), z.string()),
  status: z.enum(["running", "completed", "failed", "cancelled", "execution_unknown"]),
  history: z.array(observationSchema).max(100000), metrics: z.array(z.object({ metric: metricSchema, value: z.number().finite() })),
  classes: z.array(z.string().max(200)).max(512), confusion: z.array(z.array(z.number().int().nonnegative())),
  predictions: z.array(z.object({ rowId: z.string(), actual: z.number().finite(), predicted: z.number().finite(), scores: z.array(z.number().finite()) })).max(100000),
  artifacts: z.array(z.object({ path: z.string().max(256), hash, size: z.number().int().nonnegative(), kind: z.string().max(80), location: z.enum(["browser", "remote", "export"]), blobHash: blobHash.nullable() })),
  checks: z.array(z.object({ name: z.string(), passed: z.boolean(), detail: z.string() })),
  diagnostic: z.string().nullable(), startedAt: z.number(), finishedAt: z.number().nullable(),
  // What the out-of-memory guard did (lib/training/oom): each error and what was done about it, and the split the run finished with. Both are written only by a run that
  // ran out of memory, so every earlier run still reads.
  recoveries: z.array(z.record(z.string(), z.unknown())).max(400).optional(),
  finalTraining: z.object({ microBatch: z.number().int().positive(), accumulation: z.number().int().positive(), checkpointing: z.boolean(), precision: z.string().max(20) }).optional(),
  // What the integrity scan of the bound data found (M8), for a full run of a table. Optional: earlier runs have none.
  integrity: z.object({ score: z.number().int().min(0).max(100), blocking: z.array(z.string().max(400)).max(20), warnings: z.array(z.string().max(400)).max(20), rows: z.number().int().nonnegative(), split: z.enum(["column", "none"]) }).optional(),
}).strict().superRefine((run, ctx) => {
  const fail = (message: string) => ctx.addIssue({ code: 'custom', message });
  if (run.finishedAt !== null && run.finishedAt < run.startedAt) fail('Run completion precedes its start.');
  if (new Set(run.classes).size !== run.classes.length) fail('Class labels must be unique and ordered.');
  if (new Set(run.predictions.map(p => p.rowId)).size !== run.predictions.length) fail('Evaluation row IDs must be unique.');
  if (run.status !== 'completed') return;
  if (run.finishedAt === null || !run.predictions.length || !run.metrics.length || !run.checks.length || run.checks.some(check => !check.passed)) fail('Completed runs require evaluated rows, metrics and passed validation checks.');
  if (!run.classes.length) {
    if (run.confusion.length || run.predictions.some(p => p.scores.length)) fail('Regression runs cannot contain classification matrices or scores.');
    return;
  }
  const count = run.classes.length;
  if (run.confusion.length !== count || run.confusion.some(row => row.length !== count)) { fail('Confusion matrix must cover every declared class.'); return; }
  const measured = Array.from({ length: count }, () => Array(count).fill(0) as number[]);
  for (const prediction of run.predictions) {
    if (![prediction.actual, prediction.predicted].every(value => Number.isInteger(value) && value >= 0 && value < count)) { fail('Class indices are outside the declared vocabulary.'); continue; }
    if (prediction.scores.length !== count || prediction.scores.some(score => score < 0 || score > 1) || Math.abs(prediction.scores.reduce((a, b) => a + b, 0) - 1) > 0.001) fail('Classification predictions require a complete probability vector in declared class order.');
    measured[prediction.actual][prediction.predicted]++;
  }
  if (JSON.stringify(measured) !== JSON.stringify(run.confusion)) fail('Confusion counts disagree with the complete evaluation predictions.');
});
