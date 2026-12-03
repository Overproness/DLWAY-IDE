// Run variables. A parameter is a value the person starting a run chooses; a variable is a value the run itself works out and later steps use: the first row of a table (the date of the latest file, the region to
// report on), or a formula over parameters and other variables (CONCAT("sales_", [region]), UPPER([region])). A "Set variables" step sets them; any step setting that could be bound to a parameter can be bound to a
// variable in the same way, and takes its value when the step starts. A variable is set by one step and is read by steps that run after it — along the wires or by "Run after" — which the pipeline's check enforces.
import { evaluateCalculatedField } from "@/lib/formula/engine";
import type { ParameterValue, PipelineEdge, PipelineNode, PipelineParameter } from "./types";

export const SET_VARIABLES_OPERATION = "pipeline.setVariables";
const PARAMETER_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;

export interface VariableAssignment {
  name: string;
  /** A formula; the parameters and variables so far, and the columns taken from the row, are its fields: [region]. */
  expression: string;
}

export interface SetVariablesConfig {
  projectId: string;
  /** Variables taken from one row of the connected table. */
  fromRow?: { rowNumber?: number; columns: { column: string; variable: string }[] };
  /** Variables worked out by formulas, in order: a later one can use an earlier one. */
  assignments?: VariableAssignment[];
}

const MAX_VARIABLES = 30;

type VariableSetter = Pick<PipelineNode, "operationId" | "config"> & Partial<Pick<PipelineNode, "onFailure">>;

/** The names a step sets: a "Set variables" step's variables, and the variable that takes the message of a failure the step is set to carry on past. */
export function variableNamesOf(node: VariableSetter): string[] {
  const failure = node.onFailure?.messageVariable ? [node.onFailure.messageVariable] : [];
  if (node.operationId !== SET_VARIABLES_OPERATION) return failure;
  const config = (node.config ?? {}) as Partial<SetVariablesConfig>;
  return [...(config.fromRow?.columns ?? []).map((c) => c.variable), ...(config.assignments ?? []).map((a) => a.name), ...failure].filter((n) => typeof n === "string" && n !== "");
}

/** Every variable of a pipeline and the step that sets it. */
export function declaredVariables(nodes: readonly (VariableSetter & Pick<PipelineNode, "id">)[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const node of nodes) for (const name of variableNamesOf(node)) if (!out.has(name)) out.set(name, node.id);
  return out;
}

/** The settings of a step that take a variable's value, as [setting path, variable]. */
export function lateBindingsOf(node: Pick<PipelineNode, "parameterBindings">, declared: ReadonlyMap<string, string>): [string, string][] {
  return Object.entries(node.parameterBindings ?? {}).filter(([, name]) => declared.has(name));
}

/** Problems with the variables of a pipeline, as sentences: a name used twice or taken by a parameter, a setting bound to a variable no step sets, and a step that is not after the step that sets what it uses. */
export function variableProblems(nodes: readonly PipelineNode[], edges: readonly PipelineEdge[], parameters: readonly PipelineParameter[] | undefined): string[] {
  const problems: string[] = [];
  const paramNames = new Set((parameters ?? []).map((p) => p.name));
  const seen = new Map<string, string>();
  let count = 0;
  for (const node of nodes) {
    for (const name of variableNamesOf(node)) {
      count++;
      if (!PARAMETER_NAME_PATTERN.test(name)) problems.push(`Step "${node.id}": "${name}" isn't a valid variable name, use letters, digits and _ and start with a letter.`);
      else if (paramNames.has(name)) problems.push(`Step "${node.id}": "${name}" is already a parameter of this pipeline, give the variable another name.`);
      else if (seen.has(name) && seen.get(name) !== node.id) problems.push(`The variable "${name}" is set by both "${seen.get(name)}" and "${node.id}", a variable has one step that sets it.`);
      seen.set(name, node.id);
    }
  }
  if (count > MAX_VARIABLES) problems.push(`A pipeline can have at most ${MAX_VARIABLES} variables.`);
  const declared = declaredVariables(nodes);
  if (declared.size === 0) return problems;
  // who is before whom: along the data wires and by "run after"
  const before = new Map<string, Set<string>>();
  for (const n of nodes) before.set(n.id, new Set());
  for (const e of edges) if (e.kind === "data") before.get(e.targetNodeId)?.add(e.sourceNodeId);
  for (const n of nodes) for (const id of n.runAfter ?? []) before.get(n.id)?.add(id);
  const ancestorsOf = (id: string): Set<string> => {
    const out = new Set<string>();
    const stack = [...(before.get(id) ?? [])];
    while (stack.length > 0) {
      const next = stack.pop()!;
      if (out.has(next)) continue;
      out.add(next);
      stack.push(...(before.get(next) ?? []));
    }
    return out;
  };
  for (const node of nodes) {
    const ancestors = ancestorsOf(node.id);
    for (const [path, name] of lateBindingsOf(node, declared)) {
      const setter = declared.get(name)!;
      if (setter === node.id) problems.push(`Step "${node.id}": "${path}" uses the variable "${name}", which this same step sets.`);
      else if (!ancestors.has(setter)) problems.push(`Step "${node.id}": "${path}" uses the variable "${name}", set by "${setter}", but "${node.id}" does not come after it. Connect them, or set "Run after" on "${node.id}".`);
    }
  }
  return problems;
}

/** The step with every setting bound to a variable given that variable's value now. Fails when a variable has no value (the step that sets it did not run) or its kind does not fit the setting. */
export function applyVariableBindings(node: PipelineNode, declared: ReadonlyMap<string, string>, variables: Readonly<Record<string, ParameterValue>>): { ok: true; node: PipelineNode } | { ok: false; message: string } {
  const bindings = lateBindingsOf(node, declared);
  if (bindings.length === 0) return { ok: true, node };
  const config = structuredClone(node.config) as unknown;
  for (const [path, name] of bindings) {
    if (!(name in variables)) return { ok: false, message: `It uses the variable "${name}", which "${declared.get(name)}" has not set (it did not run, or did not set it).` };
    const segments = path.split(".");
    let container: unknown = config;
    for (let i = 0; i < segments.length - 1; i++) {
      container = (container as Record<string, unknown> | undefined)?.[segments[i]];
      if (container === undefined || container === null || typeof container !== "object") return { ok: false, message: `"${path}" isn't a setting of this step.` };
    }
    const last = segments[segments.length - 1];
    const existing = (container as Record<string, unknown>)[last];
    const value = variables[name];
    if (existing === undefined) return { ok: false, message: `"${path}" isn't a setting of this step.` };
    if (typeof existing !== typeof value) return { ok: false, message: `"${path}" holds ${typeof existing === "number" ? "a number" : typeof existing === "boolean" ? "true/false" : "text"}, but the variable "${name}" is ${typeof value === "number" ? "a number" : typeof value === "boolean" ? "true/false" : "text"} (${String(value)}).` };
    (container as Record<string, unknown>)[last] = value;
  }
  return { ok: true, node: { ...node, config } };
}

/** The value of a formula over the run's values so far. */
export function evaluateVariable(expression: string, scope: Readonly<Record<string, unknown>>): { ok: true; value: ParameterValue } | { ok: false; message: string } {
  let raw: unknown;
  try {
    raw = evaluateCalculatedField(expression, scope as Record<string, never>);
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
  if (typeof raw === "string" || typeof raw === "boolean") return { ok: true, value: raw };
  if (typeof raw === "number" && Number.isFinite(raw)) return { ok: true, value: raw };
  if (raw instanceof Date) return { ok: true, value: raw.toISOString().slice(0, 10) };
  return { ok: false, message: raw === null || raw === undefined ? "The formula has no value." : `The formula gave something that is not a number, text or true/false.` };
}

/** The assignments worked out one after another: each sees the parameters, the variables set before, and the row's columns. */
export function evaluateAssignments(assignments: readonly VariableAssignment[], scope: Readonly<Record<string, unknown>>): { ok: true; values: Record<string, ParameterValue> } | { ok: false; message: string } {
  const values: Record<string, ParameterValue> = {};
  for (const assignment of assignments) {
    if (!PARAMETER_NAME_PATTERN.test(assignment.name)) return { ok: false, message: `"${assignment.name}" isn't a valid variable name.` };
    const result = evaluateVariable(assignment.expression, { ...scope, ...values });
    if (!result.ok) return { ok: false, message: `${assignment.name}: ${result.message}` };
    values[assignment.name] = result.value;
  }
  return { ok: true, values };
}

/** "region = West, file = sales_WEST.csv" */
export function describeVariables(values: Readonly<Record<string, ParameterValue>>): string {
  return Object.entries(values).map(([k, v]) => `${k} = ${typeof v === "string" ? v : String(v)}`).join(", ");
}
