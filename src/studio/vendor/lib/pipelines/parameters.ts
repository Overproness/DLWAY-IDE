// Pipeline parameters (plan §8.4): named values a person can change per run without editing the
// pipeline. Precedence: what the step is saved with → a parameter's default (when bound) → the value
// given for this run. Unknown parameters, wrong types and out-of-range values are rejected, and a
// binding can only replace a setting that already exists with the same kind of value — so a typo or
// a stale binding fails loudly instead of being silently ignored. A parameter is a VALUE for a
// setting; it is never spliced into SQL, a shell command or code, and the settings that decide what
// code runs (or which project a step belongs to) can't be bound at all.

import type { ParameterValue, PipelineNode, PipelineParameter, PipelineRevision } from "./types";
import { declaredVariables } from "./variables";
import { dialogProblems } from "./parameterDialog";

export const MAX_PARAMETERS = 30;
export const PARAMETER_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;
const PATH_SEGMENT = /^[A-Za-z0-9_-]{1,80}$/;
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const MAX_TEXT = 500;
const MAX_OPTIONS = 50;

/** First path segments no parameter may set, on any step. */
const NEVER_BOUND = new Set(["projectId", "trust"]);
/** …and on a code step, everything that decides what code runs. */
const CODE_STEP_NEVER_BOUND = new Set(["code", "runtime", "packages", "files", "source", "inputNames", "outputNames"]);

export function normalizeParameters(list: PipelineParameter[] | undefined): PipelineParameter[] | undefined {
  if (!list || list.length === 0) return undefined;
  return [...list].sort((a, b) => (a.order ?? Number.MAX_SAFE_INTEGER) - (b.order ?? Number.MAX_SAFE_INTEGER) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** What is wrong with one parameter's own definition, or null. */
function definitionProblem(p: PipelineParameter): string | null {
  if (!PARAMETER_NAME_PATTERN.test(p.name)) return "the name must start with a letter and use only letters, digits and _ (40 characters at most)";
  if (p.label !== undefined && p.label.length > 80) return "the label is too long";
  if (p.description !== undefined && p.description.length > 300) return "the description is too long";
  switch (p.type) {
    case "string":
      if (typeof p.default !== "string") return "the default must be text";
      if (p.default.length > MAX_TEXT) return `the default is longer than ${MAX_TEXT} characters`;
      return null;
    case "boolean":
      return typeof p.default === "boolean" ? null : "the default must be true or false";
    case "enum": {
      const options = p.options ?? [];
      if (options.length === 0) return "list at least one option";
      if (options.length > MAX_OPTIONS) return `at most ${MAX_OPTIONS} options`;
      if (options.some((o) => typeof o !== "string" || o.trim() === "" || o.length > 100)) return "options must be non-empty text of at most 100 characters";
      if (new Set(options).size !== options.length) return "options must be different from each other";
      return typeof p.default === "string" && options.includes(p.default) ? null : "the default must be one of the options";
    }
    case "number": {
      if (!isFiniteNumber(p.default)) return "the default must be a number";
      if (p.min !== undefined && !isFiniteNumber(p.min)) return "the minimum must be a number";
      if (p.max !== undefined && !isFiniteNumber(p.max)) return "the maximum must be a number";
      if (p.min !== undefined && p.max !== undefined && p.min > p.max) return "the minimum is above the maximum";
      if (p.integer && !Number.isInteger(p.default)) return "the default must be a whole number";
      if (p.min !== undefined && p.default < p.min) return `the default is below the minimum (${p.min})`;
      if (p.max !== undefined && p.default > p.max) return `the default is above the maximum (${p.max})`;
      return null;
    }
    default:
      return "unknown type";
  }
}

/** Problems with a pipeline's parameter definitions, as sentences; empty when they are fine. */
export function validateParameterDefinitions(list: PipelineParameter[] | undefined): string[] {
  if (!list) return [];
  const problems: string[] = [];
  if (list.length > MAX_PARAMETERS) problems.push(`A pipeline can have at most ${MAX_PARAMETERS} parameters.`);
  const seen = new Set<string>();
  for (const p of list) {
    if (seen.has(p.name)) problems.push(`Two parameters are named "${p.name}".`);
    seen.add(p.name);
    const problem = definitionProblem(p);
    if (problem) problems.push(`Parameter "${p.name || "(unnamed)"}": ${problem}.`);
  }
  problems.push(...dialogProblems(list));
  return problems;
}

export type Coerced = { ok: true; value: ParameterValue } | { ok: false; message: string };

/** A value for a parameter from what a person or a tool supplied — a number may arrive as text from an input box. */
export function coerceParameterValue(p: PipelineParameter, raw: unknown): Coerced {
  const fail = (message: string): Coerced => ({ ok: false, message: `Parameter "${p.name}": ${message}` });
  switch (p.type) {
    case "number": {
      const n = typeof raw === "string" ? (raw.trim() === "" ? NaN : Number(raw)) : raw;
      if (!isFiniteNumber(n)) return fail("give a number.");
      if (p.integer && !Number.isInteger(n)) return fail("give a whole number.");
      if (p.min !== undefined && n < p.min) return fail(`${n} is below the minimum (${p.min}).`);
      if (p.max !== undefined && n > p.max) return fail(`${n} is above the maximum (${p.max}).`);
      return { ok: true, value: n };
    }
    case "boolean": {
      if (typeof raw === "boolean") return { ok: true, value: raw };
      if (raw === "true") return { ok: true, value: true };
      if (raw === "false") return { ok: true, value: false };
      return fail("give true or false.");
    }
    case "enum": {
      if (typeof raw === "string" && (p.options ?? []).includes(raw)) return { ok: true, value: raw };
      return fail(`choose one of: ${(p.options ?? []).join(", ")}.`);
    }
    case "string": {
      if (typeof raw !== "string") return fail("give text.");
      if (raw.length > MAX_TEXT) return fail(`the text is longer than ${MAX_TEXT} characters.`);
      return { ok: true, value: raw };
    }
  }
}

export type ResolvedValues = { ok: true; values: Record<string, ParameterValue> } | { ok: false; issues: string[] };

/** Every parameter's value for a run: the default, unless the run overrides it. */
export function resolveParameterValues(list: PipelineParameter[] | undefined, overrides: Record<string, unknown> | undefined): ResolvedValues {
  const params = list ?? [];
  const issues: string[] = [];
  const byName = new Map(params.map((p) => [p.name, p]));
  for (const name of Object.keys(overrides ?? {})) {
    if (!byName.has(name)) issues.push(`Unknown parameter "${name}"${params.length > 0 ? ` (this pipeline has: ${params.map((p) => p.name).join(", ")})` : " (this pipeline has no parameters)"}.`);
  }
  const values: Record<string, ParameterValue> = {};
  for (const p of params) {
    if (overrides && Object.prototype.hasOwnProperty.call(overrides, p.name)) {
      const coerced = coerceParameterValue(p, overrides[p.name]);
      if (coerced.ok) values[p.name] = coerced.value;
      else issues.push(coerced.message);
    } else {
      values[p.name] = p.default;
    }
  }
  return issues.length > 0 ? { ok: false, issues } : { ok: true, values };
}

function bindingPathProblem(node: PipelineNode, path: string): string | null {
  const segments = path.split(".");
  if (segments.some((s) => !PATH_SEGMENT.test(s) || FORBIDDEN_KEYS.has(s))) return `"${path}" isn't a valid setting path`;
  const first = segments[0];
  if (NEVER_BOUND.has(first)) return `"${path}" can't be set by a parameter`;
  if (node.operationId === "code.runScript" && CODE_STEP_NEVER_BOUND.has(first)) return `"${path}" decides what code runs, so a parameter can't set it`;
  return null;
}

/** Sets `value` at `path` inside `config` (mutating it). The setting must already exist with the same kind of value. */
function setAtPath(config: unknown, path: string, value: ParameterValue): string | null {
  const segments = path.split(".");
  let container: unknown = config;
  for (let i = 0; i < segments.length - 1; i++) {
    const next: unknown = childOf(container, segments[i]);
    if (next === undefined || next === null || typeof next !== "object") return `"${path}" isn't a setting of this step`;
    container = next;
  }
  const last = segments[segments.length - 1];
  const existing = childOf(container, last);
  if (existing === undefined) return `"${path}" isn't a setting of this step`;
  if (typeof existing !== typeof value) return `"${path}" holds ${describe(existing)}, but the parameter is ${describe(value)}`;
  if (Array.isArray(container)) (container as unknown[])[Number(last)] = value;
  else (container as Record<string, unknown>)[last] = value;
  return null;
}

function childOf(container: unknown, key: string): unknown {
  if (Array.isArray(container)) return /^\d+$/.test(key) ? container[Number(key)] : undefined;
  if (container && typeof container === "object" && Object.prototype.hasOwnProperty.call(container, key)) return (container as Record<string, unknown>)[key];
  return undefined;
}

function describe(value: unknown): string {
  return typeof value === "number" ? "a number" : typeof value === "boolean" ? "true/false" : typeof value === "string" ? "text" : "something else";
}

export type Applied = { ok: true; nodes: PipelineNode[] } | { ok: false; issues: string[] };

/** The steps with every bound setting replaced by its parameter's value. Steps without bindings are returned as they are. */
export function applyParameterBindings(nodes: PipelineNode[], list: PipelineParameter[] | undefined, values: Record<string, ParameterValue>): Applied {
  const known = new Set((list ?? []).map((p) => p.name));
  // a setting bound to a variable takes its value when the step starts (runtime/coordinator.ts), not now
  const variables = declaredVariables(nodes);
  const issues: string[] = [];
  const out = nodes.map((node) => {
    const bindings = node.parameterBindings;
    if (!bindings || Object.keys(bindings).length === 0) return node;
    const config = structuredClone(node.config);
    for (const [path, name] of Object.entries(bindings)) {
      if (!known.has(name) && variables.has(name)) {
        const problem = bindingPathProblem(node, path);
        if (problem) issues.push(`Step "${node.id}": ${problem}.`);
        continue;
      }
      if (!known.has(name)) {
        issues.push(`Step "${node.id}": "${path}" is set from the parameter "${name}", which this pipeline doesn't have.`);
        continue;
      }
      const pathProblem = bindingPathProblem(node, path);
      const problem = pathProblem ?? setAtPath(config, path, values[name]);
      if (problem) issues.push(`Step "${node.id}": ${problem}.`);
    }
    return { ...node, config };
  });
  return issues.length > 0 ? { ok: false, issues } : { ok: true, nodes: out };
}

export type RunParameters = { ok: true; values: Record<string, ParameterValue>; nodes: PipelineNode[] } | { ok: false; issues: string[] };

/** Everything a run needs from its parameters: the effective values, and the steps with them applied. */
export function resolveRunParameters(revision: Pick<PipelineRevision, "nodes" | "parameterSchema">, overrides: Record<string, unknown> | undefined): RunParameters {
  const resolved = resolveParameterValues(revision.parameterSchema, overrides);
  if (!resolved.ok) return resolved;
  const applied = applyParameterBindings(revision.nodes, revision.parameterSchema, resolved.values);
  if (!applied.ok) return applied;
  return { ok: true, values: resolved.values, nodes: applied.nodes };
}

export interface ConfigLeaf {
  path: string;
  type: "string" | "number" | "boolean";
  value: string | number | boolean;
}

/** The settings of a step a parameter could take the place of: its numbers, text and true/false values. */
export function configLeaves(node: Pick<PipelineNode, "operationId" | "config">): ConfigLeaf[] {
  const leaves: ConfigLeaf[] = [];
  const walk = (value: unknown, path: string, depth: number) => {
    if (leaves.length >= 200 || depth > 6) return;
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      if (typeof value === "number" && !Number.isFinite(value)) return;
      if (typeof value === "string" && value.length > 200) return;
      if (path && bindingPathProblem(node as PipelineNode, path) === null) leaves.push({ path, type: typeof value as ConfigLeaf["type"], value });
      return;
    }
    if (Array.isArray(value)) {
      value.forEach((item, i) => walk(item, path ? `${path}.${i}` : String(i), depth + 1));
      return;
    }
    if (value && typeof value === "object") {
      for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
        if (!PATH_SEGMENT.test(key) || FORBIDDEN_KEYS.has(key)) continue;
        walk(item, path ? `${path}.${key}` : key, depth + 1);
      }
    }
  };
  walk(node.config, "", 0);
  return leaves;
}

/** Whether a setting of this kind can take the parameter (an enum parameter fills text settings). */
export function parameterFitsLeaf(p: PipelineParameter, leaf: Pick<ConfigLeaf, "type">): boolean {
  return (p.type === "enum" ? "string" : p.type) === leaf.type;
}
