// The dialog a pipeline's parameters make when it is asked for them (the Run panel, and the step that calls it as a component): fields in the order the author gave, under headings (a parameter's group), with a field shown only while
// another parameter has the value the author named. The dialog is made from the parameters' own settings — label, help text, group, when to show — so a component carries its own interface.
import type { ParameterValue, PipelineParameter } from "./types";

export interface DialogSection {
  /** The heading, or null for the fields that have none. */
  title: string | null;
  parameters: PipelineParameter[];
}

export interface ParameterDialog {
  sections: DialogSection[];
  /** The parameters not shown, because the condition on them is not met. They keep their value (the default unless one was given). */
  hidden: string[];
}

export const GROUP_MAX = 60;

/** The value a parameter has for the run being set up: what was given for it, else its default. A box left blank is the default. */
export function effectiveValue(parameter: PipelineParameter, given: Readonly<Record<string, unknown>>): ParameterValue {
  const raw = given[parameter.name];
  if (raw === undefined || raw === null || raw === "") return parameter.default;
  return raw as ParameterValue;
}

const same = (a: ParameterValue, b: ParameterValue): boolean => String(a).trim().toLowerCase() === String(b).trim().toLowerCase();

/** Whether a parameter is shown for the values given so far: it has no condition, or the parameter it names has the value it asks for. A condition on a parameter that is itself hidden is not met. */
export function isShown(parameter: PipelineParameter, parameters: readonly PipelineParameter[], given: Readonly<Record<string, unknown>>, seen: ReadonlySet<string> = new Set()): boolean {
  const condition = parameter.showWhen;
  if (!condition) return true;
  const other = parameters.find((p) => p.name === condition.parameter);
  if (!other || seen.has(parameter.name)) return false;
  return isShown(other, parameters, given, new Set([...seen, parameter.name])) && same(effectiveValue(other, given), condition.equals);
}

/** The fields to ask for, by heading, for the values given so far. */
export function parameterDialog(parameters: readonly PipelineParameter[], given: Readonly<Record<string, unknown>> = {}): ParameterDialog {
  const hidden: string[] = [];
  const sections: DialogSection[] = [];
  for (const parameter of parameters) {
    if (!isShown(parameter, parameters, given)) {
      hidden.push(parameter.name);
      continue;
    }
    const title = parameter.group?.trim() ? parameter.group.trim() : null;
    let section = sections.find((s) => s.title === title);
    if (!section) {
      section = { title, parameters: [] };
      sections.push(section);
    }
    section.parameters.push(parameter);
  }
  return { sections, hidden };
}

/** Problems with the dialog settings of a list of parameters, as sentences. */
export function dialogProblems(parameters: readonly PipelineParameter[]): string[] {
  const problems: string[] = [];
  const names = new Set(parameters.map((p) => p.name));
  const index = new Map(parameters.map((p, i) => [p.name, i]));
  for (const p of parameters) {
    if (p.group !== undefined && p.group.length > GROUP_MAX) problems.push(`Parameter "${p.name}": the heading is longer than ${GROUP_MAX} characters.`);
    if (!p.showWhen) continue;
    if (p.showWhen.parameter === p.name) problems.push(`Parameter "${p.name}": it can't be shown only when it has a value itself.`);
    else if (!names.has(p.showWhen.parameter)) problems.push(`Parameter "${p.name}": it is shown only when "${p.showWhen.parameter}" has a value, but there is no such parameter.`);
    else if ((index.get(p.showWhen.parameter) ?? 0) > (index.get(p.name) ?? 0)) problems.push(`Parameter "${p.name}": put "${p.showWhen.parameter}" above it, a field is shown according to one that comes before it.`);
  }
  return problems;
}
