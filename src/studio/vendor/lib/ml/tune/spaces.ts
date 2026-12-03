// The settings a search tries for each classical algorithm, and the range of each. These are starting points a person can edit: wide enough to hold the
// good values for typical data, narrow enough that a few dozen trials cover them. A setting that only matters for some others (gamma for a kernel SVM,
// the L1 ratio for ElasticNet) is searched only where it applies.
//
// Keys are the node's own configuration keys (components/studio/builder/layerRegistry.ts), so a trial's settings are applied by copying them onto the node.

import type { ParamSpec, SearchSpace } from "./types";

type Config = Record<string, string | number>;

const text = (config: Config, key: string, fallback: string): string => String(config[key] ?? fallback);

/** The search space for one algorithm node, given how the node is already set (a tree set to ID3 has no pruning to tune). Empty when the algorithm has
 *  nothing worth tuning. */
export function classicalSpace(type: string, config: Config = {}): SearchSpace {
  const params: ParamSpec[] = [];
  switch (type) {
    case "logistic_regression":
      params.push(
        { kind: "categorical", name: "regularization", label: "Regularization", choices: ["none", "l1", "l2", "elasticnet"] },
        { kind: "float", name: "regStrength", label: "Regularization strength (λ)", min: 1e-4, max: 10, log: true, when: { param: "regularization", in: ["l1", "l2", "elasticnet"] } },
        { kind: "float", name: "l1Ratio", label: "L1 ratio", min: 0.05, max: 0.95, when: { param: "regularization", in: ["elasticnet"] } },
        { kind: "float", name: "learningRate", label: "Learning rate", min: 0.01, max: 1, log: true },
        { kind: "int", name: "iterations", label: "Iterations", min: 200, max: 3000, step: 100 },
      );
      break;
    case "linear_regression":
      params.push(
        { kind: "categorical", name: "method", label: "Fit method", choices: ["normal_equation", "gradient_descent"] },
        { kind: "float", name: "learningRate", label: "Learning rate", min: 0.001, max: 0.5, log: true, when: { param: "method", in: ["gradient_descent"] } },
        { kind: "int", name: "iterations", label: "Iterations", min: 200, max: 3000, step: 100, when: { param: "method", in: ["gradient_descent"] } },
      );
      break;
    case "decision_tree":
      params.push(
        { kind: "categorical", name: "criterion", label: "Split criterion", choices: ["entropy", "gini"] },
        { kind: "int", name: "maxDepth", label: "Max depth", min: 2, max: 20 },
        { kind: "int", name: "minSamplesSplit", label: "Min samples to split", min: 2, max: 50, log: true },
      );
      if (text(config, "algorithm", "id3") === "c45") params.push({ kind: "categorical", name: "pruning", label: "Post-pruning", choices: ["on", "off"] });
      break;
    case "random_forest":
      params.push(
        { kind: "int", name: "numTrees", label: "Number of trees", min: 10, max: 200 },
        { kind: "int", name: "maxDepth", label: "Max depth", min: 3, max: 20 },
        { kind: "int", name: "minSamplesSplit", label: "Min samples to split", min: 2, max: 30, log: true },
        { kind: "categorical", name: "maxFeatures", label: "Features per split", choices: ["sqrt", "log2", "all"] },
      );
      if (text(config, "taskType", "classification") === "classification") params.push({ kind: "categorical", name: "criterion", label: "Split criterion", choices: ["entropy", "gini"] });
      break;
    case "adaboost":
      params.push({ kind: "int", name: "numEstimators", label: "Number of stumps", min: 10, max: 200 });
      break;
    case "gradient_boosting":
      params.push(
        { kind: "int", name: "numTrees", label: "Rounds", min: 20, max: 300 },
        { kind: "float", name: "learningRate", label: "Learning rate", min: 0.01, max: 0.5, log: true },
        { kind: "int", name: "maxDepth", label: "Depth of each tree", min: 2, max: 8 },
        { kind: "int", name: "minSamplesLeaf", label: "Min samples in a leaf", min: 1, max: 50, log: true },
        { kind: "float", name: "subsample", label: "Share of rows per round", min: 0.5, max: 1 },
      );
      break;
    case "knn":
      params.push(
        { kind: "int", name: "k", label: "Neighbours (k)", min: 1, max: 50 },
        { kind: "categorical", name: "metric", label: "Distance", choices: ["euclidean", "manhattan", "cosine"] },
        { kind: "categorical", name: "weighting", label: "Vote weighting", choices: ["uniform", "distance"] },
      );
      break;
    case "naive_bayes":
      // The Gaussian variant has no setting; the others have a smoothing term.
      if (text(config, "variant", "gaussian") !== "gaussian") params.push({ kind: "float", name: "alpha", label: "Smoothing (α)", min: 0.01, max: 10, log: true });
      break;
    case "svm":
      params.push(
        { kind: "categorical", name: "kernel", label: "Kernel", choices: ["linear", "rbf", "poly"] },
        { kind: "float", name: "regStrength", label: "Regularization (λ)", min: 1e-4, max: 10, log: true },
        { kind: "float", name: "learningRate", label: "Learning rate", min: 1e-3, max: 1, log: true },
        { kind: "int", name: "iterations", label: "Iterations", min: 200, max: 2000, step: 100 },
        { kind: "float", name: "gamma", label: "Gamma", min: 1e-3, max: 10, log: true, when: { param: "kernel", in: ["rbf", "poly"] } },
        { kind: "int", name: "degree", label: "Degree", min: 2, max: 5, when: { param: "kernel", in: ["poly"] } },
      );
      break;
  }
  return { params };
}

/** Why a search over this algorithm would have nothing to vary, or null when it has something. */
export function nothingToTune(type: string, config: Config = {}): string | null {
  if (classicalSpace(type, config).params.length > 0) return null;
  if (type === "naive_bayes") return "Gaussian Naive Bayes has no setting to tune. Multinomial and Bernoulli have a smoothing term; change the variant first.";
  return "This algorithm has no settings to tune.";
}

/** The node configuration with a trial's settings applied. */
export function applyToConfig(config: Config, params: Record<string, string | number | boolean>): Config {
  const next: Config = { ...config };
  for (const [key, value] of Object.entries(params)) next[key] = typeof value === "boolean" ? String(value) : value;
  return next;
}
