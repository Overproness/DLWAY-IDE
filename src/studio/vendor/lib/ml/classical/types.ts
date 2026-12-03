// A fitted classical model (linear / logistic regression, decision tree, random forest, AdaBoost, k-nearest neighbours, naive Bayes, SVM) as data.
// The training scripts in components/studio/builder/classicalCodeGenerator.ts hand it back through dlway.reportMetrics({ model }); the scorer in
// ./score.ts turns it into predictions for any rows without the training script. Plain JSON, no functions, no dependencies, so it can be stored,
// shipped in a bundle and explained (SHAP, permutation importance) later.

export type ClassicalAlgorithm =
  | "linear_regression"
  | "logistic_regression"
  | "logistic_regression_ovr"
  | "decision_tree_id3"
  | "decision_tree_c45"
  | "random_forest_classifier"
  | "random_forest_regressor"
  | "adaboost"
  | "gradient_boosting"
  | "knn"
  | "naive_bayes_gaussian"
  | "naive_bayes_bernoulli"
  | "naive_bayes_multinomial"
  | "svm"
  | "svm_rbf"
  | "svm_poly"
  | "svm_ovr"
  | "svm_rbf_ovr"
  | "svm_poly_ovr";

/** How a script read the columns it was trained on, so a row can be read the same way later.
 *  "numeric": every cell is Number(value) || 0 (linear and logistic regression).
 *  "mixed": a blank cell is null, a column that was all numbers in training is read as a number and any other column as text. */
export interface ClassicalEncoding {
  mode: "numeric" | "mixed";
  /** The feature columns, in the order the model reads them. */
  headers: string[];
  /** Mixed mode only: whether each column was read as a number. */
  isNumeric?: boolean[];
}

/** A cell as the script saw it. */
export type EncodedCell = number | string | null;

// ---- the algorithm-specific part of a saved model ----------------------------------------------------------------------------------------

/** A node of a decision tree or forest, as the scripts build them. */
export interface TreeNode {
  leaf: boolean;
  /** Leaf: the class (or, in a regression forest, the number) it predicts. */
  prediction?: string | number | null;
  samples: number;
  /** Classification: how many training rows of each class reached this node. */
  classCounts?: Record<string, number>;
  /** Regression forest: the mean of the rows that reached this node. */
  value?: number;
  type?: "numeric" | "categorical";
  featureIdx?: number;
  threshold?: number;
  gain?: number;
  /** Numeric: { le, gt }. Categorical: one child per category seen in training. */
  children?: Record<string, TreeNode>;
}

export interface LinearRegressionModel {
  intercept: number;
  coefficients: number[];
}
export interface LogisticBinaryModel {
  classes: string[];
  intercept: number;
  weights: number[];
  threshold: number;
}
export interface LogisticOvrModel {
  classes: string[];
  byClass: { class: string; intercept: number; weights: number[] }[];
}
export interface DecisionTreeModel {
  classes: string[];
  tree: TreeNode;
}
/** The score of each training row on only the trees whose bootstrap sample left it out: an honest estimate of how the forest does on rows it has not seen, with no rows held back. */
export interface OutOfBagScore {
  metric: "accuracy" | "r2";
  /** The share of the rows right (a classifier). */
  accuracy?: number;
  errorRate?: number;
  /** A regression forest. */
  r2?: number;
  rmse?: number;
  mae?: number;
  /** Rows that had at least one tree that did not see them, and all the training rows. */
  rows: number;
  trainRows: number;
}
export interface ForestModel {
  /** Present for the classifier. */
  classes?: string[];
  forest: TreeNode[];
  /** Out-of-bag score; absent in a forest saved before it was kept. */
  oob?: OutOfBagScore | null;
}
export interface AdaBoostStump {
  type: "numeric" | "categorical";
  featureIdx: number;
  threshold?: number;
  category?: string | number;
  polarity: 1 | -1;
  err?: number;
}
export interface AdaBoostModel {
  classes: string[];
  stumps: AdaBoostStump[];
  alphas: number[];
}
/** Gradient-boosted trees: each round adds one regression tree per output (one for a number or two classes, one per class for more), and a row's margin is the starting value plus
 *  the learning rate times the sum of the leaf values it lands in. A number's margin is the prediction; two classes use a sigmoid of it, more a softmax. */
export interface GradientBoostingModel {
  loss: "squared" | "logistic" | "softmax";
  /** The margin before any tree, one per output. */
  initial: number[];
  learningRate: number;
  /** trees[round][output]; the leaf value is in `value` (also `prediction`). */
  trees: TreeNode[][];
  rounds: number;
  classes?: string[];
  /** Present when the run stopped early on a validation loss. */
  earlyStopping?: { patience: number; bestRound: number; validationLoss: number; history: number[] } | null;
}
export interface KnnModel {
  classes: string[];
  k: number;
  metric: "euclidean" | "manhattan" | "minkowski" | "cosine";
  p: number;
  weighting: "uniform" | "distance";
  rows: EncodedCell[][];
  labels: string[];
}
export interface NaiveBayesParams {
  class: string;
  prior: number;
  means?: number[];
  vars?: number[];
  theta?: number[];
}
export interface NaiveBayesModel {
  classes: string[];
  variant: "gaussian" | "bernoulli" | "multinomial";
  /** Which of the feature columns it kept: the numeric ones. */
  numericIdxs: number[];
  params: NaiveBayesParams[];
}
export interface SvmLinear {
  weights: number[];
  bias: number;
}
export interface SvmKernel {
  bias: number;
  vectors: EncodedCell[][];
  /** alpha * label for each support vector. */
  coefs: number[];
}
export interface SvmModel {
  classes: string[];
  kernel: "linear" | "rbf" | "poly";
  gamma?: number;
  degree?: number;
  /** Two classes: the one classifier, in this object's own fields. */
  weights?: number[];
  bias?: number;
  vectors?: EncodedCell[][];
  coefs?: number[];
  /** Three or more classes: one classifier per class against the rest. */
  byClass?: ({ class: string } & Partial<SvmLinear> & Partial<SvmKernel>)[];
}

export const CLASSICAL_FORMAT = "dlway-classical-model" as const;
export const CLASSICAL_FORMAT_VERSION = 1 as const;

export interface ClassicalModelFile {
  format: typeof CLASSICAL_FORMAT;
  formatVersion: typeof CLASSICAL_FORMAT_VERSION;
  algorithm: ClassicalAlgorithm;
  task: "classification" | "regression";
  name: string;
  /** The seed the script ran with: the same seed on the same rows gives the same model. */
  seed: number;
  targetColumn: string;
  /** Classification: the classes in the order the script saw them (first seen in the train rows). Class 1 of a two-class model is `classes[1]`. */
  classes?: string[];
  encoding: ClassicalEncoding;
  trainRows: number;
  /** What the script reported as each feature's importance, when it reports one (trees, forests, AdaBoost). */
  featureImportance?: { feature: string; importance: number }[];
  /** The algorithm's own fitted data: one of the model interfaces above, by `algorithm`. */
  model: Record<string, unknown>;
}

/** Predictions for some rows. A classifier gives the class its own rule chooses AND a score per class: a true probability where the algorithm has
 *  one, a ranking score squashed to 0..1 where it does not (AdaBoost, SVM), so ROC-AUC can still rank the rows. */
export type ClassicalScores =
  | {
      task: "classification";
      classes: string[];
      /** Index into `classes`, by the algorithm's own decision rule (a forest's majority vote, a logistic model's threshold). */
      predicted: number[];
      /** One score per class per row, in `classes` order, each row adding up to 1. */
      probabilities: number[][];
      probabilityKind: "probability" | "ranking";
    }
  | { task: "regression"; values: number[] };
