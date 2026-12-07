// The schemas of the portable project format (docs/project-format.md): what `dlway.json`, `ir.json`, `config.json`, `run.json`, `events.jsonl`,
// a dataset's `manifest.json` and `env/environment.json` may hold. They are the one definition of the format. The JSON Schemas that Python and Rust
// validate against are generated from them (scripts/build-portable-schema.mjs -> public/schemas/portable/v1/), and a test keeps the two in step.
//
// Three rules shape every schema here:
//  - Objects are LOOSE: a field a newer writer added is kept, not stripped and not refused, so reading and rewriting a file never loses it.
//    What a newer writer may NOT do is change the meaning of a field: that is a new `formatVersion`, which an older reader refuses to write.
//  - Hashes are written `sha256:<64 hex>`, never bare, so a value says what it is.
//  - Paths are relative to the project folder, with `/` separators, no `..`, and no drive letter.
//
// This file imports nothing but zod, so the build script can bundle it by itself.

import { z } from "zod";

export const PROJECT_FORMAT = "dlway-project" as const;
export const PROJECT_FORMAT_VERSION = 1 as const;
export const IR_VERSION = 1 as const;
export const RUNNER_TEMPLATE = "portable-runner@1" as const;

// ─── Small pieces ────────────────────────────────────────────────────────────────────────────────

/** `sha256:` and 64 lowercase hex digits. */
export const hashRef = z.string().regex(/^sha256:[0-9a-f]{64}$/, "a hash is written sha256:<64 hex digits>");

/** True for a path that stays inside the project folder: relative, `/`-separated, no `.` or `..` segment, no drive letter, no control character. */
export function isSafeRelativePath(path: string): boolean {
  if (path.length === 0 || path.length > 512) return false;
  if (path.startsWith("/") || path.includes("\\") || path.includes(":") || /[\u0000-\u001f]/.test(path)) return false;
  return path.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..");
}

/** A relative path. The pattern is the part a JSON Schema validator in any language can check; the `..` rule needs `isSafeRelativePath`. */
export const relativePath = z
  .string()
  .min(1)
  .max(512)
  .regex(/^[^/\\:\u0000-\u001f][^\\:\u0000-\u001f]*$/, "a path is relative to the project folder")
  .refine(isSafeRelativePath, "a path may not contain . or .. segments or empty segments");

export const slug = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/, "a slug is lowercase letters, digits, dot, dash and underscore");
const isoTime = z.iso.datetime();
const nonNegInt = z.number().int().min(0);
const posInt = z.number().int().min(1);
const name = z.string().min(1).max(200);
const identifier = z.string().min(1).max(160);

export const writerSchema = z.looseObject({
  app: z.enum(["web-studio", "desktop", "runner"]),
  version: z.string().min(1).max(64),
  at: isoTime,
});

// ─── dlway.json: the marker and index at the project folder's root ───────────────────────────────

export const notPortableSchema = z.looseObject({ nodeId: z.string().min(1), reason: z.string().min(1).max(500) });

export const designEntrySchema = z.looseObject({
  id: identifier,
  slug,
  path: relativePath,
  irHash: hashRef,
  portable: z.boolean(),
  notPortable: z.array(notPortableSchema),
});

export const datasetVersionEntrySchema = z.looseObject({
  id: identifier,
  number: posInt,
  path: relativePath,
  treeId: z.string().min(1).max(200),
  contentHash: hashRef,
  rows: nonNegInt.nullable(),
  bytes: nonNegInt,
  /** `folder`: the files are in the project folder. `external`: too large to copy; the manifest's `source` says where to get them. */
  storage: z.enum(["folder", "external"]),
});

export const datasetEntrySchema = z.looseObject({ id: identifier, slug, versions: z.array(datasetVersionEntrySchema) });

export const runEntrySchema = z.looseObject({
  id: identifier,
  path: relativePath,
  designId: identifier,
  datasetVersionId: identifier,
  runtime: z.enum(["browser-tfjs", "native-pytorch"]),
  status: z.enum(["completed", "failed", "stopped"]),
});

export const projectSchema = z.looseObject({
  format: z.literal(PROJECT_FORMAT),
  formatVersion: z.literal(PROJECT_FORMAT_VERSION),
  id: identifier,
  name,
  /** Bumped by every writer. Two writers that saw the same revision and both wrote have conflicted. */
  revision: nonNegInt,
  writer: writerSchema,
  designs: z.array(designEntrySchema),
  datasets: z.array(datasetEntrySchema),
  runs: z.array(runEntrySchema),
  /** Every file a DLWAY writer produced, with the hash it wrote. A different hash on disk means somebody edited it. */
  files: z.record(relativePath, hashRef),
});

/** What a reader checks first, before trusting anything else in the file: is this a project, and is it a version this reader understands? */
export const projectHeaderSchema = z.looseObject({ format: z.literal(PROJECT_FORMAT), formatVersion: posInt });

export type ProjectCompatibility = "ok" | "newer" | "invalid";

/** "newer": a project written by a newer major version. Read it if you can, never write it. */
export function projectCompatibility(json: unknown): ProjectCompatibility {
  const header = projectHeaderSchema.safeParse(json);
  if (!header.success) return "invalid";
  return header.data.formatVersion > PROJECT_FORMAT_VERSION ? "newer" : "ok";
}

/** Things that must hold between the parts of an index, but that a stale index may break without being unreadable. Returned, not thrown. */
export function projectConsistencyProblems(project: z.infer<typeof projectSchema>): string[] {
  const problems: string[] = [];
  const seen = (what: string, values: string[]) => {
    const duplicate = values.find((value, index) => values.indexOf(value) !== index);
    if (duplicate !== undefined) problems.push(`${what} "${duplicate}" appears more than once`);
  };
  seen("design id", project.designs.map((d) => d.id));
  seen("design slug", project.designs.map((d) => d.slug));
  seen("dataset id", project.datasets.map((d) => d.id));
  seen("dataset slug", project.datasets.map((d) => d.slug));
  seen("run id", project.runs.map((r) => r.id));
  const versionIds = project.datasets.flatMap((d) => d.versions.map((v) => v.id));
  seen("dataset version id", versionIds);
  const designIds = new Set(project.designs.map((d) => d.id));
  for (const run of project.runs) {
    if (!designIds.has(run.designId)) problems.push(`run ${run.id} names design ${run.designId}, which is not in the index`);
    if (!versionIds.includes(run.datasetVersionId)) problems.push(`run ${run.id} names dataset version ${run.datasetVersionId}, which is not in the index`);
  }
  for (const design of project.designs) {
    if (design.portable && design.notPortable.length > 0) problems.push(`design ${design.id} is marked portable but lists ${design.notPortable.length} blocker(s)`);
    if (!design.portable && design.notPortable.length === 0) problems.push(`design ${design.id} is marked not portable but lists no reason`);
  }
  return problems;
}

// ─── ir.json: the portable model ─────────────────────────────────────────────────────────────────
// Parameters of each op are fixed here for the v1 portable subset (docs/project-format.md "The IR"). Every default is written out: an IR never
// relies on what a library does when a value is left off.

const pair = z.tuple([posInt, posInt]);
/** TensorFlow's "same" with a stride above 1 pads unevenly, so padding is always written as four explicit amounts: top, left, bottom, right. */
export const paddingSchema = z.looseObject({ mode: z.literal("explicit"), pads: z.tuple([nonNegInt, nonNegInt, nonNegInt, nonNegInt]) });

/** A convolution or pooling along one axis: the amounts added before and after (a "same" with a stride above 1 adds an odd one after, as TensorFlow does). */
export const padding1dSchema = z.looseObject({ mode: z.literal("explicit"), pads: z.tuple([nonNegInt, nonNegInt]) });

const opId = z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/, "an op id is a Python-style identifier");
const unary = z.array(z.string().min(1)).length(1);
const merge = z.array(z.string().min(1)).min(2);
const two = z.array(z.string().min(1)).length(2);

function op<K extends string, P extends z.ZodType>(kind: K, params: P, inputs: z.ZodArray<z.ZodString> = unary) {
  // `nodeId` is the canvas node an op was compiled from (a Dense node with an activation becomes two ops that share it). Optional: an IR need not come from a canvas.
  // `pytorchOnly` is set on the ops of a layer the browser has no TF.js layer for (plan 19 L, D4): PyTorch trains it and ONNX deploys it, and no TF.js model can be built of the design.
  return z.looseObject({ id: opId, nodeId: z.string().min(1).optional(), kind: z.literal(kind), inputs, params, pytorchOnly: z.literal(true).optional() });
}
const none = z.looseObject({});
const recurrent = z.looseObject({ units: posInt, returnSequences: z.boolean(), bidirectional: z.boolean(), dropout: z.number().gte(0).lt(1) });

export const opSchema = z.discriminatedUnion("kind", [
  op("dense", z.looseObject({ units: posInt, bias: z.boolean() })),
  op("conv2d", z.looseObject({ filters: posInt, kernel: pair, stride: pair, padding: paddingSchema, dilation: pair, bias: z.boolean() })),
  op("maxpool2d", z.looseObject({ kernel: pair, stride: pair, padding: paddingSchema })),
  op("avgpool2d", z.looseObject({ kernel: pair, stride: pair, padding: paddingSchema, countIncludePad: z.boolean() })),
  op("globalavgpool2d", none),
  op("flatten", none),
  // A vector or sequence read as another vector or sequence of the same size, row-major (what turns a table row of 6 into 3 steps of 2).
  op("reshape", z.looseObject({ shape: z.array(posInt).min(1).max(2) })),
  op("batchnorm", z.looseObject({ epsilon: z.number().positive(), runningAverageDecay: z.number().gte(0).lt(1) })),
  op("layernorm", z.looseObject({ epsilon: z.number().positive() })),
  op("dropout", z.looseObject({ rate: z.number().gte(0).lt(1) })),
  op("relu", none),
  op("leaky_relu", z.looseObject({ negativeSlope: z.number() })),
  op("gelu", z.looseObject({ approximate: z.enum(["none", "tanh"]) })),
  op("silu", none),
  op("sigmoid", none),
  op("tanh", none),
  op("softmax", none),
  op("add", none, merge),
  op("concat", z.looseObject({ axis: z.number().int() }), merge),
  // Recurrent layers over [steps, features], as TensorFlow.js computes them (a hard-sigmoid gate; GRU's reset gate applied before the recurrent weights).
  op("lstm", recurrent),
  op("gru", recurrent),
  op("simple_rnn", recurrent),
  // Token ids: a vector of whole numbers (as the numbers a table holds) read as a sequence of `dim` numbers each (plan 19 L, group 1).
  op("embedding", z.looseObject({ vocab: posInt, dim: posInt })),
  // Along the steps of a [steps, channels] sequence (group 2). Pooling windows are never padded: the browser builds them "valid".
  op("conv1d", z.looseObject({ filters: posInt, kernel: posInt, stride: posInt, padding: padding1dSchema, dilation: posInt, bias: z.boolean() })),
  op("maxpool1d", z.looseObject({ kernel: posInt, stride: posInt })),
  op("avgpool1d", z.looseObject({ kernel: posInt, stride: posInt })),
  op("globalmaxpool2d", none),
  // Group 3 (plan 19 L). A depthwise convolution gives each channel its own kernel (TensorFlow.js's depth multiplier is 1); a separable one is that followed by a 1×1 convolution.
  op("depthwiseconv2d", z.looseObject({ kernel: pair, stride: pair, padding: paddingSchema, bias: z.boolean() })),
  op("separableconv2d", z.looseObject({ filters: posInt, kernel: pair, stride: pair, padding: paddingSchema, bias: z.boolean() })),
  // A transposed convolution: `crop` is what is cut from the edges of the full result (top, left, bottom, right), `outputPadding` the cells added after it that only the bias reaches.
  op("convtranspose2d", z.looseObject({ filters: posInt, kernel: pair, stride: pair, crop: paddingSchema, outputPadding: z.tuple([nonNegInt, nonNegInt]), bias: z.boolean() })),
  // Whole channels of a [steps, channels] sequence dropped together; and dropout that keeps a SELU network's mean and variance. Both are the identity when the model is used.
  op("spatialdropout1d", z.looseObject({ rate: z.number().gte(0).lt(1) })),
  op("alphadropout", z.looseObject({ rate: z.number().gte(0).lt(1) })),
  // Group 4 to 6. Multiply and Average join like Add (TF.js has both); the rest have no TF.js layer (`pytorchOnly`) except `attention`, which is the browser's own attention helper.
  op("multiply", none, merge),
  op("average", none, merge),
  op("subtract", none, two),
  op("mish", none),
  op("groupnorm", z.looseObject({ groups: posInt, epsilon: z.number().positive() })),
  op("instancenorm", z.looseObject({ epsilon: z.number().positive() })),
  op("rmsnorm", z.looseObject({ epsilon: z.number().positive() })),
  op("adaptiveavgpool2d", z.looseObject({ output: pair })),
  // The sample's axes in a new order, counting from 1 (the batch is axis 0 and stays).
  op("permute", z.looseObject({ dims: z.array(posInt).min(2).max(3) })),
  // A vector read as `n` identical steps.
  op("repeatvector", z.looseObject({ n: posInt })),
  // A Dense layer applied to every step of a [steps, features] sequence.
  op("timedense", z.looseObject({ units: posInt, bias: z.boolean() })),
  op("convtranspose1d", z.looseObject({ filters: posInt, kernel: posInt, stride: posInt, crop: padding1dSchema, outputPadding: nonNegInt, bias: z.boolean() })),
  // Multi-head self-attention as the browser builds it (tfCodeGenerator's ATTENTION_HELPER): a query, key and value projection for each head, the heads joined and projected to `dim`.
  op("attention", z.looseObject({ heads: posInt, dim: posInt, dropout: z.number().gte(0).lt(1) })),
  op("crossattention", z.looseObject({ heads: posInt, dim: posInt }), two),
  // Sinusoidal positions added to a [steps, features] sequence.
  op("positionalencoding", z.looseObject({ maxLen: posInt })),
  op("transformerencoder", z.looseObject({ dModel: posInt, heads: posInt, layers: posInt, ff: posInt, dropout: z.number().gte(0).lt(1) })),
  op("transformerdecoder", z.looseObject({ dModel: posInt, heads: posInt, layers: posInt, ff: posInt, dropout: z.number().gte(0).lt(1) }), two),
  op("feedforward", z.looseObject({ dModel: posInt, ff: posInt, activation: z.enum(["relu", "gelu", "silu", "sigmoid", "tanh", "mish", "none"]), dropout: z.number().gte(0).lt(1) })),
]);

/** The op kinds of the v1 portable subset, in the order the spec lists them. */
export const V1_OP_KINDS = opSchema.options.map((option) => option.shape.kind.value) as readonly string[];

export const parameterSchema = z.looseObject({
  /** `<op id>.<leaf>`, exactly the key PyTorch's `state_dict()` uses. A layer made of modules (a separable convolution, attention, a transformer block) has the path to the module between: `<op id>.layers.0.linear1.weight`. */
  name: z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,63}(\.[A-Za-z0-9_]{1,64}){0,6}\.(weight|bias|running_mean|running_var|num_batches_tracked|in_proj_weight|in_proj_bias|(forward_|backward_)?(kernel|recurrent_kernel|bias))$/),
  shape: z.array(posInt).max(5),
  dtype: z.enum(["float32", "int64"]),
  /** A buffer is kept in the model but not trained (batch-norm statistics). */
  buffer: z.boolean().optional(),
  /** Where this tensor lives in a TF.js model, and how to turn it into the canonical (PyTorch) layout. Absent for tensors TF.js does not have. */
  tfjs: z
    .looseObject({
      layer: z.string().min(1),
      var: z.string().min(1),
      perm: z.array(nonNegInt).max(5).optional(),
      /** The first Dense after a Flatten of an NHWC tensor: its input rows go from H*W*C order to C*H*W order. */
      flattenFrom: z.looseObject({ hwc: z.tuple([posInt, posInt, posInt]) }).optional(),
    })
    .optional(),
});

export const trainingSchema = z.looseObject({
  loss: z.looseObject({
    kind: z.enum(["cross_entropy", "bce", "mse", "mae", "huber"]),
    from: z.enum(["logits", "probabilities", "values"]),
    labelSmoothing: z.number().min(0).max(1).optional(),
  }),
  optimizer: z.looseObject({
    kind: z.enum(["adam", "adamw", "sgd", "rmsprop"]),
    lr: z.number().positive(),
    beta1: z.number().optional(),
    beta2: z.number().optional(),
    epsilon: z.number().positive().optional(),
    weightDecay: z.number().min(0).optional(),
    momentum: z.number().min(0).optional(),
    nesterov: z.boolean().optional(),
    /** RMSProp's decay (PyTorch calls it alpha). */
    rho: z.number().optional(),
    centered: z.boolean().optional(),
  }),
  epochs: posInt,
  batchSize: posInt,
  shuffle: z.boolean(),
  seed: z.number().int().min(0).max(0xffffffff),
  earlyStopping: z.looseObject({ monitor: z.enum(["loss", "val_loss", "accuracy", "val_accuracy"]), patience: posInt }).nullable(),
});

export const dataSchema = z.looseObject({
  task: z.enum(["classification", "binary", "regression"]),
  /** Column names, read in this order and reshaped row-major into `input.shape`; or an image column. */
  features: z.union([z.array(z.string().min(1)).min(1), z.looseObject({ image: z.looseObject({ column: z.string().min(1), shape: z.array(posInt).length(3) }) })]),
  target: z.string().min(1),
  /** The class order the model's outputs are in. Python never derives it. Empty for regression. */
  classes: z.array(z.string()),
  split: z.union([z.looseObject({ column: z.string().min(1) }), z.looseObject({ file: relativePath })]),
});

export const irSchema = z
  .looseObject({
    irVersion: z.literal(IR_VERSION),
    designId: identifier,
    input: z.looseObject({ shape: z.array(posInt).min(1).max(4), layout: z.enum(["NC", "NTC", "NHWC", "NCHW"]) }),
    /** In topological order: an op's inputs are `input` or ops listed before it. */
    ops: z.array(opSchema).min(1).max(500),
    output: z.looseObject({ id: opId, kind: z.enum(["logits", "probabilities", "values"]) }),
    parameters: z.array(parameterSchema),
    training: trainingSchema,
    data: dataSchema,
    provenance: z.looseObject({ graphHash: hashRef, compiler: z.string().min(1).max(64) }),
  })
  .superRefine((ir, ctx) => {
    const problem = (message: string, path: (string | number)[] = []) => ctx.addIssue({ code: "custom", message, path });
    const known = new Set<string>(["input"]);
    ir.ops.forEach((op, index) => {
      if (op.id === "input") problem('"input" names the model input and cannot be an op id', ["ops", index, "id"]);
      if (known.has(op.id)) problem(`op id "${op.id}" is used twice`, ["ops", index, "id"]);
      for (const source of op.inputs) if (!known.has(source)) problem(`op "${op.id}" reads "${source}", which is not "input" or an earlier op`, ["ops", index, "inputs"]);
      known.add(op.id);
    });
    if (!known.has(ir.output.id) || ir.output.id === "input") problem(`the output "${ir.output.id}" is not an op`, ["output", "id"]);
    const opIds = new Set(ir.ops.map((o) => o.id));
    const names = new Set<string>();
    ir.parameters.forEach((parameter, index) => {
      if (names.has(parameter.name)) problem(`parameter "${parameter.name}" is listed twice`, ["parameters", index, "name"]);
      names.add(parameter.name);
      if (!opIds.has(parameter.name.split(".")[0])) problem(`parameter "${parameter.name}" belongs to no op`, ["parameters", index, "name"]);
    });
    const classes = ir.data.classes.length;
    if (ir.data.task === "regression" && classes !== 0) problem("a regression has no classes", ["data", "classes"]);
    if (ir.data.task === "binary" && classes !== 2) problem("a binary task has exactly two classes", ["data", "classes"]);
    if (ir.data.task === "classification" && classes < 2) problem("a classification has at least two classes", ["data", "classes"]);
    if (new Set(ir.data.classes).size !== classes) problem("class names must be distinct", ["data", "classes"]);
  });

// ─── Datasets ────────────────────────────────────────────────────────────────────────────────────

export const datasetManifestSchema = z.looseObject({
  formatVersion: z.literal(PROJECT_FORMAT_VERSION),
  datasetId: identifier,
  versionId: identifier,
  versionNumber: posInt,
  treeId: z.string().min(1).max(200),
  contentHash: hashRef,
  files: z.array(z.looseObject({ path: relativePath, sha256: hashRef, bytes: nonNegInt })).min(1),
  rows: nonNegInt.nullable(),
  schema: z.array(z.looseObject({ name: z.string().min(1), type: z.string().min(1) })),
  roles: z.looseObject({ features: z.array(z.string()), target: z.string().nullable(), split: z.string().nullable() }),
  classes: z.array(z.string()),
  /** Where the data came from, when it can be fetched again. */
  source: z
    .looseObject({ kind: z.enum(["kaggle", "huggingface", "url", "file", "database", "derived"]), ref: z.string().optional(), revision: z.string().optional(), fetchedAt: isoTime.optional() })
    .nullable(),
});

// ─── Runs ────────────────────────────────────────────────────────────────────────────────────────

/** `config.json`: what the runner is asked to do. Written before the run, never changed. */
export const runConfigSchema = z.looseObject({
  formatVersion: z.literal(PROJECT_FORMAT_VERSION),
  id: identifier,
  designId: identifier,
  irHash: hashRef,
  datasetVersionId: identifier,
  dataContentHash: hashRef,
  training: trainingSchema,
  /** `dlway/runs/<id>/weights.safetensors` of an earlier run to start from, or null. */
  startFrom: relativePath.nullable(),
  createdBy: writerSchema,
});

export const hardwareSchema = z.looseObject({
  device: z.string().min(1),
  name: z.string().optional(),
  memoryGB: z.number().min(0).optional(),
  cuda: z.string().optional(),
});

const artifactSchema = z.looseObject({ path: relativePath, sha256: hashRef });

/** `run.json`: what ran and what came of it. Written last, atomically, so its presence means the run is over. */
export const runSchema = z
  .looseObject({
    formatVersion: z.literal(PROJECT_FORMAT_VERSION),
    id: identifier,
    designId: identifier,
    irHash: hashRef,
    datasetVersionId: identifier,
    dataContentHash: hashRef,
    runtime: z.enum(["browser-tfjs", "native-pytorch"]),
    status: z.enum(["completed", "failed", "stopped"]),
    config: trainingSchema,
    seed: z.number().int().min(0).max(0xffffffff),
    hardware: hardwareSchema.nullable(),
    /** What the run actually ran with (python, torch, numpy, ... or the browser and TF.js), not what was asked for. */
    environment: z.record(z.string(), z.string()),
    startedAt: isoTime,
    finishedAt: isoTime,
    durationMs: nonNegInt,
    metrics: z.record(z.string(), z.number().finite()),
    artifacts: z.looseObject({ weights: artifactSchema.nullable(), onnx: artifactSchema.nullable() }),
    error: z.looseObject({ code: z.string().min(1), message: z.string() }).optional(),
    /** What the out-of-memory guard did, when the run ran out of memory and went on: each error and what was done about it (the same objects as the `oom` and `recovery` events). */
    recoveries: z.array(z.looseObject({ kind: z.enum(["oom", "recovery"]) })).max(200).optional(),
    /** The rows in each pass the run finished with, when it had to change them to fit. */
    finalTraining: z.looseObject({ microBatch: z.number().int().positive(), accumulation: z.number().int().positive(), checkpointing: z.boolean(), precision: z.string() }).optional(),
    writer: writerSchema,
  })
  .superRefine((run, ctx) => {
    if (Date.parse(run.finishedAt) < Date.parse(run.startedAt)) ctx.addIssue({ code: "custom", message: "the run finished before it started", path: ["finishedAt"] });
    if (run.status === "completed" && !run.artifacts.weights) ctx.addIssue({ code: "custom", message: "a completed run has weights", path: ["artifacts", "weights"] });
    if (run.status === "failed" && !run.error) ctx.addIssue({ code: "custom", message: "a failed run says why", path: ["error"] });
  });

/** One line of `events.jsonl`. Every line has a kind and a time; the kinds below add fields; a kind a reader does not know is skipped, not an error. */
export const eventSchema = z.looseObject({ kind: z.string().min(1), t: z.number().finite().min(0) });
export const KNOWN_EVENT_KINDS = ["started", "epoch", "checkpoint", "warning", "completed", "failed"] as const;
export const epochEventSchema = eventSchema.extend({
  kind: z.literal("epoch"),
  epoch: posInt,
  totalEpochs: posInt,
  loss: z.number().finite(),
  valLoss: z.number().finite().optional(),
  accuracy: z.number().finite().optional(),
  valAccuracy: z.number().finite().optional(),
});

// ─── env/environment.json ────────────────────────────────────────────────────────────────────────

export const environmentSchema = z.looseObject({
  formatVersion: z.literal(PROJECT_FORMAT_VERSION),
  python: z.string().min(1),
  torch: z.string().min(1),
  /** Which PyTorch build to install: `auto` lets the installer read the driver. */
  torchBackend: z.enum(["auto", "cpu", "cuda", "rocm", "mps", "xpu"]),
  packages: z.record(z.string(), z.string()),
  tfjs: z.string().min(1),
  runnerTemplate: z.string().min(1),
});

// ─── Types and the JSON Schemas ──────────────────────────────────────────────────────────────────

export type Project = z.infer<typeof projectSchema>;
export type Ir = z.infer<typeof irSchema>;
export type IrOp = z.infer<typeof opSchema>;
export type Training = z.infer<typeof trainingSchema>;
export type RunConfig = z.infer<typeof runConfigSchema>;
export type Run = z.infer<typeof runSchema>;
export type DatasetManifest = z.infer<typeof datasetManifestSchema>;
export type Environment = z.infer<typeof environmentSchema>;

/** The schemas that are published as JSON Schema, by file name. */
export const PUBLISHED_SCHEMAS = {
  "dlway.schema.json": { title: "DLWAY portable project (dlway.json)", schema: projectSchema },
  "ir.schema.json": { title: "DLWAY portable model (ir.json)", schema: irSchema },
  "run-config.schema.json": { title: "DLWAY run configuration (config.json)", schema: runConfigSchema },
  "run.schema.json": { title: "DLWAY run record (run.json)", schema: runSchema },
  "dataset-manifest.schema.json": { title: "DLWAY dataset version manifest (manifest.json)", schema: datasetManifestSchema },
  "environment.schema.json": { title: "DLWAY environment (env/environment.json)", schema: environmentSchema },
  "event.schema.json": { title: "DLWAY run event (one line of events.jsonl)", schema: eventSchema },
} as const;

export const SCHEMA_BASE_URL = "https://dlway.org/schemas/portable/v1/";

/** The JSON Schema of every published schema, ready to write to disk. Refinements (cross-field rules, the `..` path rule) cannot be expressed
 *  in JSON Schema; docs/project-format.md lists them, and readers in other languages apply them themselves. */
export function portableJsonSchemas(): Record<string, Record<string, unknown>> {
  const out: Record<string, Record<string, unknown>> = {};
  for (const [file, { title, schema }] of Object.entries(PUBLISHED_SCHEMAS)) {
    const json = z.toJSONSchema(schema, { target: "draft-2020-12", io: "input", unrepresentable: "any" }) as Record<string, unknown>;
    const { $schema, ...rest } = json;
    out[file] = { $schema, $id: SCHEMA_BASE_URL + file, title, ...rest };
  }
  return out;
}
