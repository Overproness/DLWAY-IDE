// The words of hyperparameter search: a search space (which settings to try and over what range), the trials a search has run (each a set of settings
// and the score it got), and the settings of the search itself. Nothing here knows what is being tuned: a classical model, a neural network and a test
// function all go through the same search.

export type ParamValue = number | string | boolean;
export type Params = Record<string, ParamValue>;

/** A setting that only exists when another one has certain values (a kernel's gamma exists for "rbf" and "poly", not "linear"). Settings are
 *  listed in the order they are chosen, so the one a condition names comes before the settings that depend on it. */
export interface Condition {
  param: string;
  in: ParamValue[];
}

interface SpecBase {
  /** The key the setting has in the model's configuration. */
  name: string;
  /** What the person sees; the name when absent. */
  label?: string;
  when?: Condition;
}

export interface IntSpec extends SpecBase {
  kind: "int";
  min: number;
  max: number;
  /** Search the logarithm of the value: for settings whose scale matters more than their size (a number of trees from 10 to 1000). */
  log?: boolean;
  /** Only multiples of `step` above `min`. */
  step?: number;
}

export interface FloatSpec extends SpecBase {
  kind: "float";
  min: number;
  max: number;
  log?: boolean;
}

export interface CategoricalSpec extends SpecBase {
  kind: "categorical";
  choices: ParamValue[];
}

export type ParamSpec = IntSpec | FloatSpec | CategoricalSpec;

export interface SearchSpace {
  params: ParamSpec[];
}

export type Direction = "maximize" | "minimize";
/** "optuna" runs the real Optuna library in Python (its TPE sampler); the others are built in. */
export type TuneMethod = "grid" | "random" | "tpe" | "optuna" | "hill-climb" | "annealing" | "genetic";

export type TrialState = "complete" | "pruned" | "failed";

export interface Trial {
  /** 0, 1, 2, … in the order the settings were chosen (not the order the trials finished in). */
  number: number;
  params: Params;
  /** The score the search is improving; null for a failed trial. A pruned trial keeps the last score it reported. */
  value: number | null;
  state: TrialState;
  /** What the trial reported along the way (a neural network's score after each epoch), for pruning and for the plots. */
  intermediate: number[];
  durationMs: number;
  /** Why a failed trial failed. */
  error?: string;
}

export const isFinished = (trial: Trial): boolean => trial.value !== null && (trial.state === "complete" || trial.state === "pruned");
