// Recipe parameters — a pipeline declares named values (`min_age`, `prefix`) and step params refer
// to them as `{{min_age}}`. Pure: no React, no store, no I/O.
//
// Substitution happens on each step's params *object*, before anything reads it — PipelineRunner,
// compileSteps, the pandas codegen, column binding. Nothing ever text-substitutes into generated
// SQL, so a parameter value goes through exactly the same quoteLiteral/quoteIdent path a typed-in
// value does.
//
// Reference forms:
//  - whole value  `"{{min_age}}"`        → the parameter's value with its type (21, not "21")
//  - embedded     `"{{prefix}}_scaled"`  → string interpolation
//
// The pipeline stored as a recipe keeps its references; the values used for one run are stored on
// the version (DatasetVersion.recipeRef.parameterValues), so a template hashes the same no matter
// what values it's applied with.

import type { PipelineStep, PreprocessingPipeline, RecipeParameter, StepValidationIssue } from "../../ml/preprocessing/types";

export type { RecipeParameter, RecipeParameterType } from "../../ml/preprocessing/types";

export type ParameterValues = Record<string, unknown>;

export const PARAMETER_NAME_PATTERN = /^[a-z_][a-z0-9_]*$/;
const WHOLE_REFERENCE = /^\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}$/;
const EMBEDDED_REFERENCE = /\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g;

export function referenceFor(name: string): string {
  return `{{${name}}}`;
}

/** The parameter name when `value` is exactly one whole-value reference, else null. */
export function wholeReferenceName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const match = WHOLE_REFERENCE.exec(value);
  return match ? match[1] : null;
}

function mapStrings(value: unknown, fn: (s: string) => unknown): unknown {
  if (typeof value === "string") return fn(value);
  if (Array.isArray(value)) {
    let changed = false;
    const next = value.map((item) => {
      const mapped = mapStrings(item, fn);
      if (mapped !== item) changed = true;
      return mapped;
    });
    return changed ? next : value;
  }
  if (value && typeof value === "object") {
    let changed = false;
    const next: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      const mapped = mapStrings(item, fn);
      if (mapped !== item) changed = true;
      next[key] = mapped;
    }
    return changed ? next : value;
  }
  return value;
}

function namesIn(s: string): string[] {
  return [...s.matchAll(EMBEDDED_REFERENCE)].map((m) => m[1]);
}

/** parameter name → ids of the steps that reference it (each id once, in step order). */
export function extractReferences(pipeline: Pick<PreprocessingPipeline, "steps">): Record<string, string[]> {
  const refs: Record<string, string[]> = {};
  for (const step of pipeline.steps) {
    mapStrings(step.params, (s) => {
      for (const name of namesIn(s)) {
        const list = (refs[name] ??= []);
        if (!list.includes(step.id)) list.push(step.id);
      }
      return s;
    });
  }
  return refs;
}

export function pipelineHasReferences(pipeline: Pick<PreprocessingPipeline, "steps">): boolean {
  return Object.keys(extractReferences(pipeline)).length > 0;
}

export type CoerceResult = { ok: true; value: unknown } | { ok: false; message: string };

/** Checks and normalises one value for a parameter — "21" becomes 21 for a number parameter. */
export function coerceParameterValue(param: RecipeParameter, raw: unknown): CoerceResult {
  if (raw === undefined || raw === null || raw === "") return { ok: false, message: `Parameter ${param.name} has no value.` };
  switch (param.type) {
    case "number": {
      const n = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw.trim()) : NaN;
      if (!Number.isFinite(n)) return { ok: false, message: `Parameter ${param.name} must be a number.` };
      if (param.min !== undefined && n < param.min) return { ok: false, message: `Parameter ${param.name} must be at least ${param.min}.` };
      if (param.max !== undefined && n > param.max) return { ok: false, message: `Parameter ${param.name} must be at most ${param.max}.` };
      return { ok: true, value: n };
    }
    case "boolean":
      if (typeof raw === "boolean") return { ok: true, value: raw };
      if (raw === "true" || raw === "false") return { ok: true, value: raw === "true" };
      return { ok: false, message: `Parameter ${param.name} must be true or false.` };
    case "enum": {
      const s = String(raw);
      if (param.options && param.options.length > 0 && !param.options.includes(s)) {
        return { ok: false, message: `Parameter ${param.name} must be one of ${param.options.join(", ")}.` };
      }
      return { ok: true, value: s };
    }
    case "string":
    case "column":
      return typeof raw === "string" || typeof raw === "number" ? { ok: true, value: String(raw) } : { ok: false, message: `Parameter ${param.name} must be text.` };
  }
}

/** Each declared parameter's value for a run: the supplied value, else its default. */
export function effectiveParameterValues(parameters: RecipeParameter[] | undefined, values: ParameterValues | undefined): ParameterValues {
  const out: ParameterValues = {};
  for (const param of parameters ?? []) {
    const supplied = values?.[param.name];
    out[param.name] = supplied !== undefined && supplied !== "" ? supplied : param.default;
  }
  return out;
}

export interface ParameterIssue {
  /** Null for a problem with the parameter itself rather than one step's use of it. */
  stepId: string | null;
  parameter: string;
  message: string;
}

export interface ResolvePipelineResult {
  /** Same object as the input when there was nothing to substitute. */
  pipeline: PreprocessingPipeline;
  values: ParameterValues;
  issues: ParameterIssue[];
}

/** Substitutes every reference in every step. A reference that can't be resolved is left in place
 *  (so the step fails loudly downstream rather than running with a guessed value) and reported both
 *  in `issues` and on the step's own validationErrors. */
export function resolvePipeline(pipeline: PreprocessingPipeline, values?: ParameterValues): ResolvePipelineResult {
  const declared = new Map((pipeline.parameters ?? []).map((p) => [p.name, p]));
  const effective = effectiveParameterValues(pipeline.parameters, values);
  const issues: ParameterIssue[] = [];

  const resolved = new Map<string, CoerceResult>();
  for (const [name, param] of declared) {
    const result = coerceParameterValue(param, effective[name]);
    resolved.set(name, result);
    if (result.ok) effective[name] = result.value;
  }

  let anyChanged = false;
  const steps: PipelineStep[] = pipeline.steps.map((step) => {
    const stepIssues: StepValidationIssue[] = [];
    const note = (name: string, message: string) => {
      if (!issues.some((i) => i.stepId === step.id && i.parameter === name)) {
        issues.push({ stepId: step.id, parameter: name, message });
        stepIssues.push({ severity: "error", message });
      }
    };
    const lookup = (name: string): CoerceResult | null => {
      if (!declared.has(name)) {
        note(name, `Parameter ${name} isn't defined in this recipe.`);
        return null;
      }
      const result = resolved.get(name)!;
      if (!result.ok) {
        note(name, result.message);
        return null;
      }
      return result;
    };

    const params = mapStrings(step.params, (s) => {
      const whole = wholeReferenceName(s);
      if (whole) {
        const result = lookup(whole);
        return result && result.ok ? result.value : s;
      }
      if (!s.includes("{{")) return s;
      const replaced = s.replace(EMBEDDED_REFERENCE, (match, name: string) => {
        const result = lookup(name);
        if (!result || !result.ok) return match;
        return String(result.value);
      });
      return replaced;
    }) as Record<string, unknown>;

    if (params === step.params && stepIssues.length === 0) return step;
    anyChanged = true;
    return {
      ...step,
      params,
      ...(stepIssues.length > 0 ? { validationErrors: [...(step.validationErrors ?? []), ...stepIssues] } : {}),
    };
  });

  return { pipeline: anyChanged ? { ...pipeline, steps } : pipeline, values: effective, issues };
}

/** Rewrites every reference to `from` as `to` — used when a parameter is renamed. */
export function renameParameterReferences(steps: PipelineStep[], from: string, to: string): PipelineStep[] {
  const pattern = new RegExp(`\\{\\{\\s*${from}\\s*\\}\\}`, "g");
  return steps.map((step) => {
    const params = mapStrings(step.params, (s) => (s.includes("{{") ? s.replace(pattern, referenceFor(to)) : s)) as Record<string, unknown>;
    return params === step.params ? step : { ...step, params };
  });
}

/** A name for a new parameter that doesn't collide with any existing one. */
export function nextParameterName(parameters: RecipeParameter[] | undefined, base = "param"): string {
  const taken = new Set((parameters ?? []).map((p) => p.name));
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) if (!taken.has(`${base}_${i}`)) return `${base}_${i}`;
}
