// Running the code of a step a person wrote. The code is put inside a small program that reads the rows, the settings and what the step learned, calls fit or transform, and hands everything
// back as one JSON text in one row (the sandboxes pass rows, not values). The same program runs in Pyodide, on a remote Python kernel and in the JavaScript sandbox, because it goes through
// the same two functions the Custom Code step uses (sandboxBridge.ts). Tests give their own runner, so the program itself is what they check.

import type { CustomStepDefinition } from "./types";
import { paramsForCode } from "./types";

export type CustomRunMode = "fit" | "transform";
export type CustomRow = Record<string, unknown>;

/** What a run gives back. */
export interface CustomRunResult {
  /** What fit returned (a fit run). */
  state?: unknown;
  /** The table (a transform run). */
  rows?: CustomRow[];
  notes: string[];
  /** false: the step says the data failed its check. */
  passed: boolean | null;
}

export interface CustomRunInput {
  mode: CustomRunMode;
  rows: CustomRow[];
  /** The second table of a step that takes two. */
  other?: CustomRow[];
  /** The settings as the person set them (the form's values). */
  values: Record<string, unknown>;
  state?: unknown;
}

/** Runs source against rows and returns the rows the sandbox read back (the one row that carries the answer). */
export type CustomSourceRunner = (language: CustomStepDefinition["language"], source: string, rows: CustomRow[]) => Promise<CustomRow[]>;

const RESULT_KEY = "__dlway";

const asLiteral = (value: unknown): string => JSON.stringify(JSON.stringify(value));

/** The whole Python program for one run: the person's code, then the lines that call it. `df` is already the rows, given by the sandbox. */
export function pythonSource(def: CustomStepDefinition, input: Omit<CustomRunInput, "rows" | "values"> & { params: Record<string, unknown> }): string {
  const payload = asLiteral({ mode: input.mode, params: input.params, state: input.state ?? null, other: input.other ?? null, two: def.twoInputs });
  return [
    def.code,
    "",
    "import json as __dlway_json",
    "import math as __dlway_math",
    "import inspect as __dlway_inspect",
    `__dlway_in = __dlway_json.loads(${payload})`,
    "",
    "def __dlway_plain(v):",
    "    if isinstance(v, float):",
    "        return None if (__dlway_math.isnan(v) or __dlway_math.isinf(v)) else v",
    "    if isinstance(v, dict):",
    "        return {str(k): __dlway_plain(x) for k, x in v.items()}",
    "    if isinstance(v, (list, tuple, set)):",
    "        return [__dlway_plain(x) for x in v]",
    "    if v is None or isinstance(v, (bool, int, str)):",
    "        return v",
    "    if hasattr(v, 'item'):",
    "        try:",
    "            return __dlway_plain(v.item())",
    "        except Exception:",
    "            return str(v)",
    "    return str(v)",
    "",
    "def __dlway_call(fn, *args):",
    "    # A function lists the arguments it wants; the ones it does not list are not passed.",
    "    try:",
    "        parameters = list(__dlway_inspect.signature(fn).parameters.values())",
    "    except (TypeError, ValueError):",
    "        return fn(*args)",
    "    if any(p.kind == p.VAR_POSITIONAL for p in parameters):",
    "        return fn(*args)",
    "    return fn(*args[:max(1, len(parameters))])",
    "",
    "def __dlway_run():",
    "    mode = __dlway_in['mode']",
    "    params = __dlway_in['params']",
    "    state = __dlway_in['state']",
    "    other = __dlway_in['other']",
    "    if mode == 'fit':",
    "        return {'state': __dlway_plain(__dlway_call(fit, df, params))}",
    "    if __dlway_in['two']:",
    "        value = __dlway_call(transform, df, other, params, state)",
    "    else:",
    "        value = __dlway_call(transform, df, params, state)",
    "    notes = []",
    "    passed = None",
    "    if isinstance(value, dict) and 'rows' in value:",
    "        notes = [str(n) for n in (value.get('notes') or [])]",
    "        passed = value.get('passed')",
    "        value = value['rows']",
    "    if hasattr(value, 'to_dict'):",
    "        value = value.to_dict(orient='records')",
    "    if value is None:",
    "        raise ValueError('transform returned nothing. Return the rows (a list of dicts) or a DataFrame.')",
    "    return {'rows': __dlway_plain([dict(r) for r in value]), 'notes': notes, 'passed': passed}",
    "",
    `df = [{${JSON.stringify(RESULT_KEY)}: __dlway_json.dumps(__dlway_run(), allow_nan=False)}]`,
  ].join("\n");
}

/** The whole JavaScript program for one run. The sandbox gives the rows as `hubData`, and the program's return value is read back. */
export function javascriptSource(def: CustomStepDefinition, input: Omit<CustomRunInput, "rows" | "values"> & { params: Record<string, unknown> }): string {
  const payload = asLiteral({ mode: input.mode, params: input.params, state: input.state ?? null, other: input.other ?? null, two: def.twoInputs });
  return [
    def.code,
    "",
    `return (async () => {`,
    `  const __in = JSON.parse(${payload});`,
    "  // A function lists the arguments it wants; the ones it does not list are not passed.",
    "  const __call = (fn, ...args) => (fn.length >= args.length ? fn(...args) : fn(...args.slice(0, Math.max(1, fn.length))));",
    "  const df = hubData;",
    "  if (__in.mode === 'fit') {",
    "    if (typeof fit !== 'function') throw new Error('The code must define a function named fit.');",
    "    const learned = await __call(fit, df, __in.params);",
    `    return [{ ${JSON.stringify(RESULT_KEY)}: JSON.stringify({ state: learned === undefined ? null : learned }) }];`,
    "  }",
    "  if (typeof transform !== 'function') throw new Error('The code must define a function named transform.');",
    "  let value = await (__in.two ? __call(transform, df, __in.other, __in.params, __in.state) : __call(transform, df, __in.params, __in.state));",
    "  let notes = [];",
    "  let passed = null;",
    "  if (value && !Array.isArray(value) && Array.isArray(value.rows)) {",
    "    notes = (value.notes || []).map(String);",
    "    passed = value.passed === undefined ? null : value.passed;",
    "    value = value.rows;",
    "  }",
    "  if (!Array.isArray(value)) throw new Error('transform must return the rows: an array of objects.');",
    `  return [{ ${JSON.stringify(RESULT_KEY)}: JSON.stringify({ rows: value, notes, passed }) }];`,
    "})();",
  ].join("\n");
}

/** What the sandbox read back, as a result; throws with the reason when the program did not answer. */
export function decodeResult(rows: CustomRow[]): CustomRunResult {
  const text = rows?.[0]?.[RESULT_KEY];
  if (typeof text !== "string") throw new Error("The step did not give an answer back.");
  let value: { state?: unknown; rows?: CustomRow[]; notes?: unknown; passed?: unknown };
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error("The step's answer could not be read back.");
  }
  return { state: value.state, rows: value.rows, notes: Array.isArray(value.notes) ? value.notes.map(String) : [], passed: typeof value.passed === "boolean" ? value.passed : null };
}

let runner: CustomSourceRunner | null = null;

/** For tests: how source is run. Null goes back to the browser's sandboxes. */
export function setCustomSourceRunner(next: CustomSourceRunner | null): void {
  runner = next;
}

async function defaultRunner(language: CustomStepDefinition["language"], source: string, rows: CustomRow[]): Promise<CustomRow[]> {
  // Loaded when first needed: the sandboxes need a browser, and a step's definition is read in places that have none.
  const bridge = await import("../sandboxBridge");
  return language === "python" ? bridge.runPythonOnRecords(source, rows, 120_000, { loadPackages: true }) : bridge.runJsOnRecords(source, rows, 120_000);
}

/** Runs one stage of a step on rows. */
export async function runCustomStep(def: CustomStepDefinition, input: CustomRunInput): Promise<CustomRunResult> {
  const params = paramsForCode(def, input.values);
  const build = def.language === "python" ? pythonSource : javascriptSource;
  const source = build(def, { mode: input.mode, params, state: input.state, other: input.other });
  const answer = await (runner ?? defaultRunner)(def.language, source, input.rows);
  return decodeResult(answer);
}
