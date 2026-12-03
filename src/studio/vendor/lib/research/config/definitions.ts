import type { Experiment, GenerationTarget, Scalar } from "../types";
import { REGISTRY } from "../datasets/registry";

export type ParameterGroup = "Model" | "Data" | "Optimization" | "Training" | "Evaluation" | "Runtime";
export interface ParameterDefinition {
  id: string; label: string; group: ParameterGroup; type: "number" | "integer" | "boolean" | "enum" | "string" | "list";
  defaultValue: Scalar; reason: string; min?: number; max?: number; exclusiveMax?: number; options?: string[];
  log?: boolean; range?: [number, number]; step?: number;
  /** A setting added later: a configuration written before it is still valid without it, and means its default. */
  optional?: boolean;
  when?: { path: string; values: Scalar[] }; consumer: string; files: string[]; derived?: boolean;
}
const d = (id: string, label: string, group: ParameterGroup, type: ParameterDefinition["type"], defaultValue: Scalar, reason: string, extra: Partial<ParameterDefinition> = {}): ParameterDefinition => ({ id, label, group, type, defaultValue, reason, consumer: "config loader", files: ["configs/effective.json"], ...extra });
export function parameterDefinitions(experiment: Experiment, target: GenerationTarget): ParameterDefinition[] {
  const classification = experiment.task.includes("classification");
  if (target === 'sklearn') {
    if (experiment.task !== 'classical_classification' || experiment.architecture.operations.length !== 1 || experiment.architecture.operations[0].kind !== 'logistic_regression') throw new Error('Only an explicit logistic-regression baseline is verified for scikit-learn.');
    const op = experiment.architecture.operations[0];
    return [
      d('seed', 'Random seed', 'Training', 'integer', 42, 'Seeded stratified split and estimator random state.', { min: 0, max: 2147483647 }),
      d('dataPath', 'CSV data path', 'Data', 'string', '', 'Full data must be bound explicitly.'),
      d('features', 'Numeric feature columns', 'Data', 'list', [], 'Exact feature order.'),
      d('label', 'Target column', 'Data', 'string', 'label', 'Explicit target column.'),
      d('classOrder', 'Class order', 'Data', 'list', [], 'Class vocabulary is never learned from test labels.'),
      d('splitColumn', 'Split column', 'Data', 'string', '', 'Explicit train/validation/test labels when available.'),
      d('validationFraction', 'Validation fraction', 'Data', 'number', 0.2, 'Split before preprocessing.', { min: Number.MIN_VALUE, exclusiveMax: 1 }),
      d('testFraction', 'Test fraction', 'Data', 'number', 0.2, 'Held-out evaluation observations.', { min: Number.MIN_VALUE, exclusiveMax: 1 }),
      d('normalization', 'Normalization', 'Data', 'enum', 'standard', 'Fit statistics on training rows only.', { options: ['none', 'standard'] }),
      d('evaluationSplit', 'Evaluation split', 'Evaluation', 'enum', 'test', 'Held-out split.', { options: ['validation', 'test'] }),
      d('averaging', 'F1 averaging', 'Evaluation', 'enum', 'macro', 'Complete declared class vocabulary.', { options: ['macro', 'micro', 'weighted'] }),
      d('zeroDivision', 'Undefined F1 contribution', 'Evaluation', 'enum', 'zero', 'Absent classes contribute zero.', { options: ['zero'] }),
      ...[
        d('classes', 'Output classes', 'Model', 'integer', null, 'Core class count requires a specification.', { min: 2, max: 512 }),
        d('C', 'Inverse regularization strength', 'Optimization', 'number', 1, 'Explicit L2 strength.', { min: Number.MIN_VALUE, log: true, range: [0.001, 1000] }),
        d('tol', 'Solver tolerance', 'Optimization', 'number', 0.0001, 'Explicit stopping tolerance.', { min: Number.MIN_VALUE, log: true }),
        d('maxIter', 'Maximum solver iterations', 'Training', 'integer', 200, 'Bounded fit; nonconvergence is a validation failure.', { min: 1, max: 100000 }),
        d('fitIntercept', 'Fit intercept', 'Model', 'boolean', true, 'Explicit intercept.'),
        d('classWeight', 'Class weighting', 'Optimization', 'enum', 'none', 'No unstated weighting.', { options: ['none', 'balanced'] }),
        d('solver', 'Solver', 'Optimization', 'enum', 'lbfgs', 'Verified L2 multinomial solver.', { options: ['lbfgs'] }),
      ].map(def => ({ ...def, id: 'model.' + op.id + '.' + def.id, label: op.id + ' · ' + def.label, consumer: 'build_estimator', files: ['configs/effective.json', 'src/model.py'] })),
    ];
  }
  const defs: ParameterDefinition[] = [
    d("initialization", "Weight initialization", "Model", "enum", "xavier_uniform", "Explicit Xavier uniform initialization with gain one.", { options: ["xavier_uniform"] }),
    d("biasInitialization", "Bias initialization", "Model", "enum", "zeros", "Explicit zero initial bias.", { options: ["zeros"] }),
    d("loss", "Training loss", "Optimization", "enum", classification ? experiment.architecture.output === "probabilities" ? "categorical_cross_entropy" : "cross_entropy" : "mse", "Task/head-compatible loss; no implicit loss conversion.", { options: [classification ? experiment.architecture.output === "probabilities" ? "categorical_cross_entropy" : "cross_entropy" : "mse"] }),
    d("lossReduction", "Loss reduction", "Optimization", "enum", "mean", "Mean over actual observations; accumulation weights by batch size.", { options: ["mean"] }),
    d("zeroDivision", "Undefined F1 contribution", "Evaluation", "enum", "zero", "An absent-class F1 contribution is zero; the class remains in macro averaging.", { options: ["zero"] }),
    d("learningRate", "Learning rate", "Optimization", "number", 0.001, "Conservative initial learning rate; tune on validation data.", { min: Number.MIN_VALUE, log: true, range: [0.000001, 0.1] }),
    d("optimizer", "Optimizer", "Optimization", "enum", "adam", "Adam is the default optimizer for supported neural templates.", { options: ["adam", "sgd"] }),
    d("weightDecay", "Weight decay", "Optimization", "number", 0, "No unstated regularization.", { min: 0, range: [0, 0.1] }),
    d("beta1", "Adam beta 1", "Optimization", "number", 0.9, "Explicit Adam first-moment coefficient.", { min: 0, exclusiveMax: 1, when: { path: "optimizer", values: ["adam"] }, range: [0, 0.999] }),
    d("beta2", "Adam beta 2", "Optimization", "number", 0.999, "Explicit Adam second-moment coefficient.", { min: 0, exclusiveMax: 1, when: { path: "optimizer", values: ["adam"] }, range: [0, 0.9999] }),
    d("epsilon", "Adam epsilon", "Optimization", "number", 1e-8, "Explicit numerical stability constant.", { min: Number.MIN_VALUE, log: true, range: [1e-10, 1e-3], when: { path: "optimizer", values: ["adam"] } }),
    d("momentum", "SGD momentum", "Optimization", "number", 0, "SGD momentum is disabled unless stated.", { min: 0, exclusiveMax: 1, when: { path: "optimizer", values: ["sgd"] }, range: [0, 0.999] }),
    d("scheduler", "Learning-rate schedule", "Optimization", "enum", "none", "Use constant learning rate unless a schedule is specified.", { options: ["none", "step", "multistep", "cosine"] }),
    d("scheduleStep", "Schedule step (epochs)", "Optimization", "integer", 10, "Decay every ten epochs when step scheduling is selected.", { min: 1, when: { path: "scheduler", values: ["step"] } }),
    d("scheduleMilestones", "Schedule milestones (epochs)", "Optimization", "string", "", "The epochs after which the rate is multiplied, written as the paper writes them (iterations converted to epochs): for example 82, 123.", { when: { path: "scheduler", values: ["multistep"] } }),
    d("scheduleGamma", "Schedule multiplier", "Optimization", "number", 0.1, "Explicit decay multiplier.", { min: Number.MIN_VALUE, max: 1, when: { path: "scheduler", values: ["step", "multistep"] } }),
    d("scheduleMinimum", "Cosine schedule floor", "Optimization", "number", 0, "The learning rate the cosine schedule reaches at the last epoch.", { min: 0, when: { path: "scheduler", values: ["cosine"] } }),
    d("gradientClip", "Gradient clip norm (0 disables)", "Optimization", "number", 0, "No unstated gradient clipping.", { min: 0 }),
    d("accumulationSteps", "Gradient accumulation", "Optimization", "integer", 1, "One optimizer update per batch.", { min: 1 }),
    d("epochs", "Epochs", "Training", "integer", 20, "Small explicit starting training budget; not a claim about the paper.", { min: 1, max: 100000 }),
    d("batchSize", "Batch size", "Training", "integer", 32, "Small CPU-compatible starting batch size.", { min: 1, max: 100000 }),
    d("shuffle", "Shuffle training data", "Training", "boolean", true, "Shuffle only training rows."),
    d("seed", "Random seed", "Training", "integer", 42, "Stable seed for repeatable diagnostic runs.", { min: 0, max: 2147483647 }),
    d("earlyStoppingPatience", "Early stopping patience (0 disables)", "Training", "integer", 0, "No unstated early stopping.", { min: 0 }),
    d("checkpointSelection", "Checkpoint selection", "Training", "enum", "last", "Save the final epoch unless validation selection is requested.", { options: ["last", "best_validation"] }),
    d("dataPath", "Portable data path", "Data", "string", "", "Bind the actual data before a full run."),
    d("features", "Feature columns", "Data", "list", [], "Select explicit numeric feature columns."),
    d("label", "Target column", "Data", "string", "label", "Explicit target column; verify against the dataset."),
    d("classOrder", "Class order", "Data", "list", [], "Bind class vocabulary explicitly; never infer from test labels."),
    d("splitColumn", "Explicit split column", "Data", "string", "", "Use deterministic random splits only when paper splits are absent."),
    d("validationFraction", "Validation fraction", "Data", "number", 0.2, "Reserve held-out validation rows before preprocessing.", { min: Number.MIN_VALUE, exclusiveMax: 1, range: [0.01, 0.49] }),
    d("testFraction", "Test fraction", "Data", "number", 0.2, "Reserve held-out test rows before preprocessing.", { min: Number.MIN_VALUE, exclusiveMax: 1, range: [0.01, 0.49] }),
    d("normalization", "Numeric normalization", "Data", "enum", "standard", experiment.task === "image_classification" ? "standard: each pixel by its own training mean and deviation. pixel_mean: the training mean of each pixel subtracted. per_channel: one mean and deviation for each colour channel." : "Fit mean and standard deviation on training data only.", { options: experiment.task === "image_classification" ? ["none", "standard", "pixel_mean", "per_channel"] : ["none", "standard"] }),
    ...(experiment.task === "image_classification" ? [
      d("channelMean", "Channel means (empty: from the training pictures)", "Data", "string", "", "On the 0 to 1 scale, one per channel, separated by commas. Common values for a benchmark are not the paper's unless it states them.", { optional: true, when: { path: "normalization", values: ["per_channel"] } }),
      d("channelStd", "Channel deviations (empty: from the training pictures)", "Data", "string", "", "On the 0 to 1 scale, one per channel, separated by commas.", { optional: true, when: { path: "normalization", values: ["per_channel"] } }),
    ] : []),
    ...(experiment.task === "image_classification" ? [
      d("augmentFlip", "Random horizontal flip", "Data", "boolean", false, "Training pictures only, each mirrored with probability one half. Turn on when the paper flips.", { optional: true, consumer: "augment_images", files: ["configs/effective.json", target === "tfjs" ? "src/runtime.mjs" : "src/runtime.py"] }),
      d("augmentCrop", "Random crop after zero padding (pixels)", "Data", "integer", 0, "Training pictures only: shifted by up to this many pixels, zeros filling in. The usual \"pad 4 and crop\" is 4.", { min: 0, max: 32, optional: true, consumer: "augment_images", files: ["configs/effective.json", target === "tfjs" ? "src/runtime.mjs" : "src/runtime.py"] }),
    ] : []),
    ...(experiment.task === "image_classification" && target === "pytorch" ? [d("datasetSource", "Benchmark the machine downloads", "Data", "enum", "", "Empty: the image folders at the data path. A benchmark is downloaded by the machine that runs it from Hugging Face at a pinned revision, checked file by file and cached, with the official test set.", { options: ["", ...REGISTRY.map((entry) => entry.id)], optional: true, consumer: "load_data", files: ["configs/effective.json", "configs/dataset-source.json", "src/runtime.py"] })] : []),
    d("missingValues", "Missing values", "Data", "enum", "reject", "Reject incomplete numeric rows; do not silently impute.", { options: ["reject"] }),
    d("evaluationSplit", "Evaluation split", "Evaluation", "enum", "test", "Evaluate the held-out test split.", { options: ["test", "validation"] }),
    d("averaging", "Metric averaging", "Evaluation", "enum", classification ? "macro" : "none", "Explicit metric aggregation.", { options: classification ? ["macro", "micro", "weighted"] : ["none"] }),
    d("device", "Device", "Runtime", "enum", "cpu", target === "pytorch" ? "CPU is the tested portable default." : "CPU is the tested, repeatable default. gpu: the browser's graphics card (WebGL) for full runs, faster and not bit-for-bit repeatable; smoke checks stay on the CPU.", { options: target === "pytorch" ? ["cpu", "cuda"] : ["cpu", "gpu"] }),
    d("precision", "Precision", "Runtime", "enum", "float32", "Float32 is the supported tensor precision.", { options: ["float32"] }),
    ...(target === "pytorch" ? [d("oomRecovery", "If the GPU runs out of memory", "Runtime", "enum", "same-numbers", "Redo the step in smaller pieces of the same batch (the update is unchanged), then turn on activation checkpointing; half precision only when allowed, since it changes the numbers.", { options: ["same-numbers", "allow-precision-change", "off"], consumer: "src/dlway_oom.py", files: ["configs/effective.json", "src/runtime.py", "src/dlway_oom.py"] })] : []),
    d("deterministic", "Deterministic operations", "Runtime", "boolean", true, "Request deterministic execution; unsupported operations fail."),
    d("threads", "Runtime threads", "Runtime", "integer", 1, "Bound CPU threading for diagnostic runs.", { min: 1, max: target === "tfjs" ? 1 : 128 }),
  ];
  for (const op of experiment.architecture.operations) {
    const fields: Record<string, ParameterDefinition[]> = {
      dense: [d("units", "Output units", "Model", "integer", null, "A core model dimension requires evidence or an explicit user choice.", { min: 1 }), d("bias", "Bias", "Model", "boolean", true, "Explicit dense bias." )],
      conv2d: [d("filters", "Output channels", "Model", "integer", null, "A core model dimension cannot be guessed.", { min: 1 }), d("kernelSize", "Kernel size", "Model", "integer", null, "Kernel size defines the mathematical operation.", { min: 1 }), d("stride", "Stride", "Model", "integer", 1, "Unit convolution stride.", { min: 1 }), d("padding", "Padding", "Model", "enum", "valid", "No padding unless stated.", { options: ["valid", "same"] }), d("bias", "Bias", "Model", "boolean", true, "Explicit convolution bias.")],
      maxpool2d: [d("kernelSize", "Pool size", "Model", "integer", null, "Pooling dimensions require a specification.", { min: 1 }), d("stride", "Stride", "Model", "integer", op.params.kernelSize ?? null, "Nonoverlapping pooling unless stated.", { min: 1 }), d("padding", "Padding", "Model", "enum", "valid", "No padding unless stated.", { options: ["valid", "same"] })],
      avgpool2d: [d("kernelSize", "Pool size", "Model", "integer", null, "Pooling dimensions require a specification.", { min: 1 }), d("stride", "Stride", "Model", "integer", op.params.kernelSize ?? null, "Nonoverlapping pooling unless stated.", { min: 1 }), d("padding", "Padding", "Model", "enum", "valid", "No padding unless stated.", { options: ["valid", "same"] })],
      dropout: [d("rate", "Dropout", "Model", "number", 0, "No dropout unless stated.", { min: 0, exclusiveMax: 1, range: [0, 0.99] })],
      batchnorm: [d("epsilon", "Normalization epsilon", "Model", "number", 1e-5, "Explicit batch normalization stability constant.", { min: Number.MIN_VALUE, log: true }), d("momentum", "Running-statistic update rate", "Model", "number", 0.1, "Explicit new-statistic contribution (PyTorch convention).", { min: 0, max: 1 }), d("affine", "Learnable scale and offset", "Model", "boolean", true, "Explicit learnable normalization parameters.")],
      pad_channels: [d("channels", "Output channels (zeros fill the new ones)", "Model", "integer", null, "The channel count after the shortcut is part of the operation.", { min: 1 }), d("stride", "Spatial stride", "Model", "integer", 1, "No subsampling unless stated.", { min: 1 })],
      concat: [d("axis", "Concatenation axis (excluding batch)", "Model", "integer", null, "Axis is part of the operation semantics.", { min: 0, max: 2 })],
    };
    for (const field of fields[op.kind] ?? []) defs.push({ ...field, ...(field.id === 'padding' && typeof op.params.padding === 'number' && target === 'pytorch' ? { type: 'integer' as const, options: undefined, min: 0, defaultValue: 0 } : {}), id: `model.${op.id}.${field.id}`, label: `${op.id} · ${field.label}`, consumer: `model.${op.id}`, files: ["configs/effective.json", target === 'tfjs' ? "src/runtime.mjs" : "src/model.py", ".dlway/model/graph.json"] });
  }
  return defs;
}
