// A preprocessing step a person writes themselves. It is described once (its name, the settings it asks for, its code) and then behaves like any step in the palette: it is added to a flow,
// configured through a form made from its settings, run on the table, saved in the flow, and run again by a pipeline. This file is the description and its rules; nothing here runs code.
//
// The code is Python or JavaScript, in functions the step's author writes:
//
//   fit(df, params)                    only for a step that LEARNS. Looks at the rows and returns what to remember (a mean, a vocabulary, a model's numbers): anything that is plain data.
//   transform(df, params, state)       always. Returns the table: rows added or taken away, columns added or changed, whatever the step is for. `state` is what fit returned (absent for a step that does not learn).
//   transform(df, other, params, state)  for a step that takes TWO tables.
//
// `df` is a list of rows, each a dict (Python) or an object (JavaScript) of column name to value. A function may return the rows, or a dict / object { rows, notes, passed }: `notes` are lines shown with
// the step, and `passed: false` makes the step fail the run with its notes as the reason, which is how a step checks the data.

import type { ParamsFieldSchema, ParamsSchema } from "../types";

export type CustomParamType = "number" | "text" | "boolean" | "choice" | "column" | "columns";

export interface CustomParam {
  /** The name the code reads it by: params["threshold"] / params.threshold. */
  key: string;
  label: string;
  type: CustomParamType;
  default?: string | number | boolean | string[];
  description?: string;
  /** For a choice. */
  options?: { value: string; label: string }[];
  /** For a number. */
  min?: number;
  max?: number;
  /** The step cannot run until it is given. */
  required?: boolean;
}

export type CustomLanguage = "python" | "javascript";

export interface CustomStepDefinition {
  /** `user-` and the name made safe, kept when the step is renamed so flows that use it still find it. */
  id: string;
  name: string;
  description: string;
  language: CustomLanguage;
  code: string;
  params: CustomParam[];
  /** Has a `fit`: learns something from the rows, which is kept and used on every row (and on new rows later). Fitted on the training rows when the table has been split. */
  learns: boolean;
  /** Takes a second table, like a join. */
  twoInputs: boolean;
  /** Works on the training rows only and does nothing when the model is used (a resampler). */
  trainingOnly: boolean;
  /** Counted up each time the step is saved. */
  version: number;
  createdAt: number;
  updatedAt: number;
}

export const CUSTOM_ID_PREFIX = "user-";
export const MAX_CODE_LENGTH = 100_000;
export const MAX_PARAMS = 30;
const KEY = /^[A-Za-z_][A-Za-z0-9_]{0,40}$/;
/** Names the wrapper around the code uses; a setting cannot take them. */
const RESERVED_KEYS = new Set(["df", "other", "params", "state", "fit", "transform", "hubData"]);

/** A name made into the lower-case words of an id. */
export function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "step"
  );
}

/** An id for a new step, not one of `taken`. */
export function newCustomStepId(name: string, taken: readonly string[]): string {
  const base = `${CUSTOM_ID_PREFIX}${slugify(name)}`;
  if (!taken.includes(base)) return base;
  for (let n = 2; ; n++) if (!taken.includes(`${base}-${n}`)) return `${base}-${n}`;
}

export const isCustomStepId = (id: string): boolean => id.startsWith(CUSTOM_ID_PREFIX);

/** The functions the code must define, for the step's settings. */
export function requiredFunctions(def: Pick<CustomStepDefinition, "learns">): string[] {
  return def.learns ? ["fit", "transform"] : ["transform"];
}

/** Whether the code defines a function of this name (a plain look at the text: the real check is running it). */
export function definesFunction(language: CustomLanguage, code: string, name: string): boolean {
  return language === "python"
    ? new RegExp(`^\\s*(async\\s+)?def\\s+${name}\\s*\\(`, "m").test(code)
    : new RegExp(`(^|[^A-Za-z0-9_$.])(async\\s+)?function\\s+${name}\\s*\\(|(const|let|var)\\s+${name}\\s*=`, "m").test(code);
}

/** Why a definition cannot be saved, in words, or null. */
export function validateDefinition(def: CustomStepDefinition): string | null {
  if (!def.name.trim()) return "Give the step a name.";
  if (def.name.length > 80) return "The name is too long (80 letters at most).";
  if (!def.id.startsWith(CUSTOM_ID_PREFIX)) return `The id must start with "${CUSTOM_ID_PREFIX}".`;
  if (def.language !== "python" && def.language !== "javascript") return "Choose Python or JavaScript.";
  if (!def.code.trim()) return "Write the code.";
  if (def.code.length > MAX_CODE_LENGTH) return `The code is longer than ${MAX_CODE_LENGTH.toLocaleString()} characters.`;
  for (const fn of requiredFunctions(def)) {
    if (!definesFunction(def.language, def.code, fn)) {
      return def.language === "python" ? `The code must define a function named ${fn}: def ${fn}(df, params${fn === "transform" && def.learns ? ", state" : ""}):` : `The code must define a function named ${fn}.`;
    }
  }
  if (!def.learns && definesFunction(def.language, def.code, "fit")) return "The code defines fit, but the step is not set to learn. Turn on “Learns from the data”, or remove fit.";
  if (def.params.length > MAX_PARAMS) return `A step can ask for ${MAX_PARAMS} settings at most.`;
  const seen = new Set<string>();
  for (const p of def.params) {
    if (!KEY.test(p.key)) return `The setting name “${p.key}” must be letters, digits and underscores, starting with a letter.`;
    if (RESERVED_KEYS.has(p.key)) return `“${p.key}” is used by the code around yours; choose another name for that setting.`;
    if (seen.has(p.key)) return `Two settings are called “${p.key}”.`;
    seen.add(p.key);
    if (!p.label.trim()) return `Give the setting “${p.key}” a label.`;
    if (p.type === "choice") {
      if (!p.options || p.options.length < 2) return `The choice “${p.label}” needs at least two options.`;
      if (new Set(p.options.map((o) => o.value)).size !== p.options.length) return `The choice “${p.label}” has an option twice.`;
      if (p.default !== undefined && !p.options.some((o) => o.value === p.default)) return `The default of “${p.label}” is not one of its options.`;
    }
    if (p.type === "number") {
      if (p.default !== undefined && typeof p.default !== "number") return `The default of “${p.label}” must be a number.`;
      if (p.min !== undefined && p.max !== undefined && p.min > p.max) return `“${p.label}” has a smallest value above its largest.`;
    }
    if (p.type === "boolean" && p.default !== undefined && typeof p.default !== "boolean") return `The default of “${p.label}” must be yes or no.`;
  }
  if (def.trainingOnly && def.twoInputs) return "A training-only step takes one table.";
  return null;
}

/** The settings form of a step: one field for each setting the author declared. */
export function paramsSchemaOf(def: Pick<CustomStepDefinition, "params">): ParamsSchema {
  const properties: Record<string, ParamsFieldSchema> = {};
  const required: string[] = [];
  for (const p of def.params) {
    const base = { label: p.label, description: p.description, required: p.required || undefined } as const;
    switch (p.type) {
      case "number":
        properties[p.key] = { ...base, type: "number", default: typeof p.default === "number" ? p.default : undefined, minimum: p.min, maximum: p.max };
        break;
      case "boolean":
        properties[p.key] = { ...base, type: "boolean", default: typeof p.default === "boolean" ? p.default : false };
        break;
      case "choice":
        properties[p.key] = { ...base, type: "select", enum: (p.options ?? []).map((o) => o.value), options: p.options, default: typeof p.default === "string" ? p.default : p.options?.[0]?.value };
        break;
      case "column":
        properties[p.key] = { ...base, type: "columns", columnRole: "input", minColumns: p.required ? 1 : 0, maxColumns: 1, default: [] };
        break;
      case "columns":
        properties[p.key] = { ...base, type: "columns", columnRole: "input", minColumns: p.required ? 1 : 0, default: Array.isArray(p.default) ? p.default : [] };
        break;
      default:
        properties[p.key] = { ...base, type: "string", default: typeof p.default === "string" ? p.default : "" };
    }
    if (p.required) required.push(p.key);
  }
  return { properties, required };
}

/** What the code is given as `params`: each setting by its key, a single column as its name (not a list). */
export function paramsForCode(def: Pick<CustomStepDefinition, "params">, values: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const p of def.params) {
    let v = values[p.key];
    if (v === undefined || v === null) v = p.default;
    if (p.type === "column") v = Array.isArray(v) ? (v[0] ?? null) : v === "" ? null : v;
    else if (p.type === "columns") v = Array.isArray(v) ? v : v ? [v] : [];
    else if (p.type === "number") v = v === "" || v === undefined ? null : Number(v);
    else if (p.type === "boolean") v = !!v;
    else if (p.type === "text") v = v === undefined ? "" : String(v);
    out[p.key] = v ?? null;
  }
  return out;
}

/** Why the settings a step was given cannot run it, or null. */
export function paramsProblem(def: Pick<CustomStepDefinition, "params">, values: Record<string, unknown>): string | null {
  for (const p of def.params) {
    const v = paramsForCode(def, values)[p.key];
    const empty = v === null || v === "" || (Array.isArray(v) && v.length === 0);
    if (p.required && empty) return `“${p.label}” needs a value.`;
    if (p.type === "number" && v !== null) {
      if (!Number.isFinite(v as number)) return `“${p.label}” must be a number.`;
      if (p.min !== undefined && (v as number) < p.min) return `“${p.label}” must be at least ${p.min}.`;
      if (p.max !== undefined && (v as number) > p.max) return `“${p.label}” must be at most ${p.max}.`;
    }
    if (p.type === "choice" && v !== null && p.options && !p.options.some((o) => o.value === v)) return `“${p.label}” is not one of its options.`;
  }
  return null;
}

/** A definition in the form it is shared in: a file with a marker and what is needed to run the step, nothing about where it was made. */
export interface SharedCustomStep {
  kind: "dlway-custom-step";
  version: 1;
  step: Omit<CustomStepDefinition, "version" | "createdAt" | "updatedAt">;
}

export function toShared(def: CustomStepDefinition): SharedCustomStep {
  const { version: _v, createdAt: _c, updatedAt: _u, ...step } = def;
  void _v;
  void _c;
  void _u;
  return { kind: "dlway-custom-step", version: 1, step };
}

/** A shared step read back, or why the text is not one. The id is the file's: the caller gives a free one if it is taken. */
export function parseShared(text: string): { ok: true; step: SharedCustomStep["step"] } | { ok: false; message: string } {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { ok: false, message: "That is not a step file: it is not valid JSON." };
  }
  const shared = value as Partial<SharedCustomStep> | null;
  if (!shared || shared.kind !== "dlway-custom-step" || shared.version !== 1 || !shared.step || typeof shared.step !== "object") return { ok: false, message: "That file is not a DLWAY step." };
  const s = shared.step as Partial<SharedCustomStep["step"]>;
  const step: SharedCustomStep["step"] = {
    id: typeof s.id === "string" && s.id.startsWith(CUSTOM_ID_PREFIX) ? s.id : `${CUSTOM_ID_PREFIX}${slugify(String(s.name ?? "step"))}`,
    name: String(s.name ?? ""),
    description: String(s.description ?? ""),
    language: s.language === "javascript" ? "javascript" : "python",
    code: String(s.code ?? ""),
    params: Array.isArray(s.params) ? (s.params as CustomParam[]).map((p) => ({ ...p, key: String(p.key), label: String(p.label ?? p.key) })) : [],
    learns: !!s.learns,
    twoInputs: !!s.twoInputs,
    trainingOnly: !!s.trainingOnly,
  };
  const problem = validateDefinition({ ...step, version: 1, createdAt: 0, updatedAt: 0 });
  return problem ? { ok: false, message: problem } : { ok: true, step };
}
