import type { EffectiveConfig, Experiment, GenerationTarget, ResolvedValue, Scalar } from "../types";
import { parameterDefinitions, type ParameterDefinition } from "./definitions";
import { canonicalReportedValue } from './reported';
import { REGISTRY } from '../datasets/registry';

export function activeDefinition(def: ParameterDefinition, values: EffectiveConfig): boolean { return !def.when || def.when.values.some(value => value === values[def.when!.path]); }
export function defaultValue(def: ParameterDefinition): ResolvedValue {
  return { effectiveValue: def.defaultValue, origin: "dlway-default", status: def.defaultValue === null ? "blocking" : "accepted", reportedCandidates: [], evidence: [], derivation: null, overrides: [], defaultRule: { id: `research.${def.id}`, version: "1", reason: def.reason, value: def.defaultValue } };
}
export function resolveConfig(experiment: Experiment, target: GenerationTarget): { config: EffectiveConfig; provenance: Record<string, ResolvedValue>; definitions: ParameterDefinition[] } {
  const definitions = parameterDefinitions(experiment, target);
  const provenance: Record<string, ResolvedValue> = {};
  for (const def of definitions) {
    const existing = experiment.parameters[def.id];
    const parts = def.id.split(".");
    const operation = parts[0] === "model" ? experiment.architecture.operations.find(op => op.id === parts[1]) : null;
    const value = operation?.params[parts[2]];
    if (existing) provenance[def.id] = structuredClone(existing);
    else if (value !== undefined && operation) {
      // Imported IR values without paper evidence are explicit user inputs, never reported facts.
      provenance[def.id] = { ...defaultValue(def), effectiveValue: value, origin: "user-override", status: "accepted", defaultRule: null, evidence: operation.evidence };
    } else provenance[def.id] = defaultValue(def);
  }
  const all = Object.fromEntries(Object.entries(provenance).map(([key, v]) => [key, v.effectiveValue]));
  const config = Object.fromEntries(definitions.filter(def => activeDefinition(def, all)).map(def => [def.id, all[def.id]]));
  return { config, provenance, definitions };
}
export function validateConfig(experiment: Experiment, target: GenerationTarget, config: EffectiveConfig): Record<string, string> {
  const errors: Record<string, string> = {};
  const defs = parameterDefinitions(experiment, target);
  const known = new Set(defs.map(def => def.id));
  for (const key of Object.keys(config)) if (!known.has(key)) errors[key] = "Unsupported parameter; no runtime binding exists.";
  for (const def of defs.filter(def => activeDefinition(def, config))) {
    const value = config[def.id];
    if (value === undefined && def.optional) continue;
    if (value === null || value === undefined) { errors[def.id] = "A concrete value is required."; continue; }
    if ((def.type === "number" || def.type === "integer") && (typeof value !== "number" || !Number.isFinite(value) || (def.type === "integer" && !Number.isInteger(value)) || (def.min !== undefined && value < def.min) || (def.max !== undefined && value > def.max) || (def.exclusiveMax !== undefined && value >= def.exclusiveMax))) errors[def.id] = "Value is outside the supported numeric domain.";
    if (def.type === "boolean" && typeof value !== "boolean") errors[def.id] = "Expected true or false.";
    if (def.type === "string" && typeof value !== "string") errors[def.id] = "Expected text.";
    if (def.type === "enum" && !def.options?.includes(String(value))) errors[def.id] = "Unsupported option.";
    if (def.type === "list" && (!Array.isArray(value) || value.some(v => typeof v !== "string"))) errors[def.id] = "Expected a list of column/class names.";
  }
  if (config.scheduler === "multistep") {
    const milestones = milestonesOf(config.scheduleMilestones);
    if (milestones === null) errors.scheduleMilestones = "Write the epochs as whole numbers separated by commas, increasing, for example 82, 123.";
    else if (milestones.length === 0) errors.scheduleMilestones = "A multistep schedule needs at least one epoch to multiply the rate after.";
    else if (typeof config.epochs === "number" && milestones.some(epoch => epoch >= (config.epochs as number))) errors.scheduleMilestones = "Every milestone has to be before the last epoch.";
  }
  if (typeof config.datasetSource === "string" && config.datasetSource) {
    const entry = REGISTRY.find(item => item.id === config.datasetSource), shape = experiment.architecture.inputShape;
    if (config.dataPath) errors.datasetSource = "Choose one: image folders at the data path, or a downloaded benchmark (leave the path empty).";
    else if (entry?.inputShape && (shape.length !== 3 || shape[0] !== entry.inputShape[2] || shape[1] !== entry.inputShape[0] || shape[2] !== entry.inputShape[1])) errors.datasetSource = `${entry.name} pictures are ${entry.inputShape[2]} × ${entry.inputShape[0]} × ${entry.inputShape[1]} (channels, height, width); the model reads ${shape.join(" × ")}.`;
  }
  if (config.normalization === "per_channel") {
    const shape = experiment.architecture.inputShape, channels = experiment.architecture.layout === "NCHW" ? shape[0] : shape[2];
    for (const [path, positive] of [["channelMean", false], ["channelStd", true]] as const) {
      const values = channelValues(config[path]);
      if (values === null || (values.length > 0 && (values.length !== channels || (positive && values.some(value => value <= 0))))) errors[path] = `Write ${channels} number(s) separated by commas${positive ? ", each above 0" : ""}, or leave it empty.`;
    }
  }
  if (config.scheduler === "cosine" && typeof config.scheduleMinimum === "number" && typeof config.learningRate === "number" && config.scheduleMinimum > config.learningRate) errors.scheduleMinimum = "The floor cannot be above the starting learning rate.";
  if (Number(config.validationFraction) + Number(config.testFraction) >= 1) errors.validationFraction = "Validation and test fractions must leave training data.";
  for (const path of ['features', 'classOrder']) if (Array.isArray(config[path]) && new Set(config[path]).size !== config[path].length) errors[path] = 'Names must be unique and ordered.';
  if (target === "tfjs") {
    if (config.deterministic !== true) errors.deterministic = 'The verified browser CPU template requires seeded deterministic operation.';
    if (config.gradientClip !== 0) errors.gradientClip = "Browser template currently supports clipping disabled only.";
    if (config.accumulationSteps !== 1) errors.accumulationSteps = "Browser template currently supports one update per batch.";
    if (config.weightDecay !== 0) errors.weightDecay = "Browser template currently supports weight decay disabled only.";
  }
  return errors;
}
/** Per-channel numbers written separated by commas: empty for no text, null when it is not numbers. */
export function channelValues(value: unknown): number[] | null {
  const text = String(value ?? "").trim();
  if (!text) return [];
  const parts = text.split(/\s*,\s*/).map(part => (part === "" ? NaN : Number(part)));
  return parts.every(Number.isFinite) ? parts : null;
}
/** The epochs a multistep schedule decays after: whole numbers, increasing, written separated by commas. Null when the text is not that; empty for no text. */
export function milestonesOf(value: unknown): number[] | null {
  const text = String(value ?? "").trim();
  if (!text) return [];
  const parts = text.split(/\s*,\s*/);
  if (!parts.every(part => /^\d+$/.test(part))) return null;
  const epochs = parts.map(Number);
  return epochs.every((epoch, i) => epoch > 0 && (i === 0 || epoch > epochs[i - 1])) ? epochs : null;
}
export function applyParameter(experiment: Experiment, path: string, value: Scalar, reason = "Edited in Project configuration"): Experiment {
  const previous = experiment.parameters[path];
  if (!previous) throw new Error(`Unknown parameter: ${path}`);
  return { ...experiment, parameters: { ...experiment.parameters, [path]: { ...previous, effectiveValue: value, origin: "user-override", status: "accepted", overrides: [...previous.overrides, { previousValue: previous.effectiveValue, previousOrigin: previous.origin, reason, at: Date.now() }] } } };
}
export function resetParameter(value: ResolvedValue): ResolvedValue {
  const candidate = value.reportedCandidates[0];
  const baseline = candidate ? canonicalReportedValue(candidate.path, candidate.value) : value.defaultRule?.value;
  if (baseline === undefined) throw new Error("No pinned reported/default baseline is available.");
  const competing = new Set(value.reportedCandidates.map(candidate => JSON.stringify(canonicalReportedValue(candidate.path, candidate.value)))).size > 1;
  return { ...value, effectiveValue: baseline, origin: value.reportedCandidates.length ? "reported" : "dlway-default", status: competing ? 'conflict' : "accepted", overrides: [] };
}
export function acceptExternalConfig(experiment: Experiment, target: GenerationTarget, config: EffectiveConfig): Experiment {
  const errors = validateConfig(experiment, target, config);
  if (Object.keys(errors).length) throw new Error(Object.entries(errors).map(([path, error]) => path + ': ' + error).join('\n'));
  let draft = { ...experiment, parameters: resolveConfig(experiment, target).provenance };
  for (const [path, value] of Object.entries(config)) if (JSON.stringify(draft.parameters[path].effectiveValue) !== JSON.stringify(value)) draft = applyParameter(draft, path, value, 'Accepted edited configs/effective.json');
  return draft;
}
export function configuredArchitecture(experiment: Experiment, config: EffectiveConfig): Experiment["architecture"] {
  return { ...experiment.architecture, operations: experiment.architecture.operations.map(op => ({ ...op, params: { ...op.params, ...Object.fromEntries(Object.entries(config).filter(([key]) => key.startsWith(`model.${op.id}.`)).map(([key, value]) => [key.slice(`model.${op.id}.`.length), value])) } })) };
}
