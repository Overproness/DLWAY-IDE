// A step a person wrote, as a Transform the rest of PrepFlow already knows how to run. It is main-thread only (the code runs in a sandbox worker, so every stage is awaited), keeps what a learning
// step remembers as ordinary fitted state, and follows the rules a built-in step follows: a step that learns learns from the training rows of a split table and is then applied to every row, a
// training-only step works on the training rows and is left out when the model is used, and a failed check or an error in the code fails the node with the reason.

import type { DataFrame, Transform, TransformResult } from "../types";
import { dfFromRecords, dfToRecords } from "../types";
import { trainRowsOf } from "../trainRows";
import { runCustomStep, type CustomRow } from "./runtime";
import { paramsProblem, paramsSchemaOf, type CustomStepDefinition } from "./types";

type Values = Record<string, unknown>;
type State = { learned?: unknown };

const fail = (df: DataFrame, message: string): TransformResult => ({ df, diagnostics: [message], assertionPassed: false });

/** Rows too big to send to a sandbox in one go are refused with a way out, rather than freezing the page. */
export const MAX_CUSTOM_ROWS = 500_000;

function checkSize(df: DataFrame): string | null {
  return df.rowCount > MAX_CUSTOM_ROWS ? `This table has ${df.rowCount.toLocaleString()} rows; a step written in code runs on up to ${MAX_CUSTOM_ROWS.toLocaleString()}. Sample the rows first, or run it on the large table with a SQL step.` : null;
}

export function buildCustomTransform(def: CustomStepDefinition): Transform<Values, State> {
  const label = `“${def.name}”`;

  /** One transform stage on `df` (and `other`), as a result. */
  async function apply(df: DataFrame, values: Values, state: State | undefined, other?: DataFrame): Promise<TransformResult> {
    const tooBig = checkSize(df) ?? (other ? checkSize(other) : null);
    if (tooBig) return fail(df, tooBig);
    try {
      const run = await runCustomStep(def, { mode: "transform", rows: dfToRecords(df) as CustomRow[], other: other ? (dfToRecords(other) as CustomRow[]) : undefined, values, state: state?.learned });
      const out = dfFromRecords(run.rows ?? []);
      const diagnostics = [...run.notes, `${label} gave ${out.rowCount.toLocaleString()} row${out.rowCount === 1 ? "" : "s"} and ${out.columns.length} column${out.columns.length === 1 ? "" : "s"}`];
      if (run.passed === false) return { df, diagnostics: run.notes.length > 0 ? run.notes : [`${label} says the data did not pass its check`], assertionPassed: false };
      return { df: out, diagnostics, ...(run.passed === true ? { assertionPassed: true } : {}) };
    } catch (error) {
      return fail(df, `${label} stopped with an error: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** Learns from `df` (its training rows when it was split), or nothing for a step that does not learn. */
  async function learn(df: DataFrame, values: Values): Promise<{ state: State; note: string | null } | { error: string }> {
    if (!def.learns) return { state: {}, note: null };
    const train = trainRowsOf(df);
    const from = train ? train.train : df;
    const tooBig = checkSize(from);
    if (tooBig) return { error: tooBig };
    try {
      const run = await runCustomStep(def, { mode: "fit", rows: dfToRecords(from) as CustomRow[], values });
      return { state: { learned: run.state === undefined ? null : run.state }, note: train ? `${label} learned from the ${train.trainCount.toLocaleString()} train rows (of ${train.totalCount.toLocaleString()}) and was applied to all of them` : null };
    } catch (error) {
      return { error: `${label} stopped with an error while learning: ${error instanceof Error ? error.message : String(error)}` };
    }
  }

  const transform: Transform<Values, State> = {
    id: def.id,
    name: def.name,
    category: "custom",
    priority: 5,
    description: def.description || "A step written for this project.",
    paramsSchema: paramsSchemaOf(def),
    workerRequired: false,
    mainThreadOnly: true,
    trainingOnly: def.trainingOnly,
    resamplesRows: def.trainingOnly,
    surfaces: ["prepflow"],
    customStep: { language: def.language, code: def.code, learns: def.learns, twoInputs: def.twoInputs, trainingOnly: def.trainingOnly, params: def.params.map((p) => ({ key: p.key, type: p.type, default: p.default })) },
    ...(def.twoInputs ? { multiInput: true } : {}),

    validateParams: (values) => paramsProblem(def, values),

    // Not used at run time: PipelineRunner and the graph runner prefer the async methods below when a transform is mainThreadOnly. Present to satisfy the interface.
    fit: () => ({}),
    transform: (df) => ({ df, diagnostics: ["skipped: a step written in code runs through its async methods"] }),
    fitTransform(df, values) {
      const state = this.fit(df, values);
      return { result: this.transform(df, values, state), state };
    },

    async fitAsync(df, values) {
      const learned = await learn(df, values);
      if ("error" in learned) return { result: fail(df, learned.error), state: {} };
      const result = await apply(df, values, learned.state);
      return { result: learned.note && result.assertionPassed !== false ? { ...result, diagnostics: [learned.note, ...result.diagnostics] } : result, state: learned.state };
    },
    async transformAsync(df, values, state) {
      // A training-only step does nothing once the model is being used.
      if (def.trainingOnly) return { df, diagnostics: [`${label} is a training-only step: left out when the model is used`] };
      return apply(df, values, state);
    },

    describeFit(state) {
      if (!def.learns) return "Runs your code each time (nothing is remembered)";
      const text = JSON.stringify(state?.learned ?? null);
      return `Remembers ${text.length > 120 ? `${text.slice(0, 117)}…` : text}`;
    },
  };

  if (def.twoInputs) {
    transform.fitMulti = () => ({});
    transform.transformMulti = (inputs) => ({ df: inputs[0], diagnostics: ["skipped: a step written in code runs through its async methods"] });
    transform.fitMultiAsync = async (inputs, values) => {
      const learned = await learn(inputs[0], values);
      if ("error" in learned) return { result: fail(inputs[0], learned.error), state: {} };
      const result = await apply(inputs[0], values, learned.state, inputs[1]);
      return { result: learned.note && result.assertionPassed !== false ? { ...result, diagnostics: [learned.note, ...result.diagnostics] } : result, state: learned.state };
    };
    transform.transformMultiAsync = (inputs, values, state) => apply(inputs[0], values, state, inputs[1]);
  }
  return transform;
}
