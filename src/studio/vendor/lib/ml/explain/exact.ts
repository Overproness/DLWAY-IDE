// Exact SHAP values for the classical models whose shape allows it, without sampling. In each the model is a sum of terms that each read ONE feature, so
// a feature's value is its own term at this row minus its own term averaged over the background rows, and the base value is the sum of the averages:
//
//   linear regression, logistic regression, linear SVM  weight x (value - average value), on the number the model adds up (the value, the log-odds, the
//                                                       decision score)
//   naive Bayes, two classes                            each feature's log-likelihood ratio between the two classes, on the log-odds
//   AdaBoost                                            each stump reads one feature, so its vote minus its average vote, on the weighted vote
//
// (Trees and forests have their own exact method in ./treeShap.ts.) Each value is exactly the Shapley value of that model with the background rows
// standing for the data, and a test checks the sums against the model's own scores.

import type {
  AdaBoostModel,
  AdaBoostStump,
  ClassicalModelFile,
  EncodedCell,
  LinearRegressionModel,
  LogisticBinaryModel,
  LogisticOvrModel,
  NaiveBayesModel,
  SvmModel,
} from "../classical/types";
import type { ExplainMethod, ExplainTarget } from "./types";

type Rows = readonly (readonly EncodedCell[])[];

export interface ExactExplanation {
  method: ExplainMethod;
  target: ExplainTarget;
  base: number;
  values: number[][];
  predictions: number[];
}

const num = (v: EncodedCell): number => Number(v);
const mean = (xs: readonly number[]): number => (xs.length === 0 ? 0 : xs.reduce((a, b) => a + b, 0) / xs.length);
const column = (rows: Rows, j: number): number[] => rows.map((r) => num(r[j]));

/** A model that is one weighted sum: weight x (value - average value) per feature. */
function linearTerms(weights: readonly number[], bias: number, rows: Rows, background: Rows, sign: number): { base: number; values: number[][]; predictions: number[] } {
  const means = weights.map((_, j) => mean(column(background, j)));
  const base = sign * (bias + weights.reduce((s, w, j) => s + w * means[j], 0));
  const values = rows.map((row) => weights.map((w, j) => sign * w * (num(row[j]) - means[j])));
  return { base, values, predictions: values.map((v) => base + v.reduce((a, b) => a + b, 0)) };
}

function chosen(classes: readonly string[], positiveIndex: number): string {
  return classes[positiveIndex];
}

function logistic(model: LogisticBinaryModel, rows: Rows, background: Rows, positiveIndex: number): ExactExplanation {
  const sign = positiveIndex === 1 ? 1 : -1;
  const out = linearTerms(model.weights, model.intercept, rows, background, sign);
  return { method: "linear", target: { label: `the log-odds of ${chosen(model.classes, positiveIndex)}`, scale: "log-odds", positiveClass: chosen(model.classes, positiveIndex) }, ...out };
}

function logisticOvr(model: LogisticOvrModel, rows: Rows, background: Rows, positiveIndex: number): ExactExplanation {
  const part = model.byClass[positiveIndex];
  const out = linearTerms(part.weights, part.intercept, rows, background, 1);
  return { method: "linear", target: { label: `the log-odds of ${part.class} against the rest`, scale: "log-odds", positiveClass: part.class }, ...out };
}

function svm(model: SvmModel, rows: Rows, background: Rows, positiveIndex: number): ExactExplanation | null {
  if (model.kernel !== "linear") return null;
  if (model.byClass) {
    const part = model.byClass[positiveIndex];
    const out = linearTerms(part.weights as number[], part.bias as number, rows, background, 1);
    return { method: "linear", target: { label: `the SVM's score for ${part.class}`, scale: "score", positiveClass: part.class }, ...out };
  }
  const sign = positiveIndex === 1 ? 1 : -1;
  const out = linearTerms(model.weights as number[], model.bias as number, rows, background, sign);
  return { method: "linear", target: { label: `the SVM's score for ${chosen(model.classes, positiveIndex)}`, scale: "score", positiveClass: chosen(model.classes, positiveIndex) }, ...out };
}

/** Naive Bayes with two classes: the log-odds of one class is its log prior ratio plus one log-likelihood ratio per feature, so each feature's term is
 *  exact. With more classes the log-odds of one class is not a sum of per-feature terms, and Kernel SHAP is used instead. */
function naiveBayes(model: NaiveBayesModel, rows: Rows, background: Rows, positiveIndex: number, featureCount: number): ExactExplanation | null {
  if (model.params.length !== 2) return null;
  const pos = model.params[positiveIndex];
  const neg = model.params[1 - positiveIndex];
  const term = (p: typeof pos, x: number, k: number): number => {
    if (model.variant === "gaussian") {
      const variance = (p.vars as number[])[k];
      return -0.5 * Math.log(2 * Math.PI * variance) - (x - (p.means as number[])[k]) ** 2 / (2 * variance);
    }
    if (model.variant === "bernoulli") return x > 0 ? Math.log((p.theta as number[])[k]) : Math.log(1 - (p.theta as number[])[k]);
    return Math.max(0, x) * Math.log((p.theta as number[])[k]);
  };
  const ratio = (x: number, k: number): number => term(pos, x, k) - term(neg, x, k);
  const read = (row: readonly EncodedCell[], k: number): number => (row[model.numericIdxs[k]] === null ? 0 : (row[model.numericIdxs[k]] as number));
  const averages = model.numericIdxs.map((_, k) => mean(background.map((r) => ratio(read(r, k), k))));
  const base = Math.log(pos.prior / neg.prior) + averages.reduce((a, b) => a + b, 0);
  const values = rows.map((row) => {
    const phi = new Array<number>(featureCount).fill(0);
    model.numericIdxs.forEach((j, k) => (phi[j] = ratio(read(row, k), k) - averages[k]));
    return phi;
  });
  return {
    method: "naive-bayes",
    target: { label: `the log-odds of ${pos.class}`, scale: "log-odds", positiveClass: pos.class },
    base,
    values,
    predictions: values.map((v) => base + v.reduce((a, b) => a + b, 0)),
  };
}

function stumpVote(stump: AdaBoostStump, row: readonly EncodedCell[]): number {
  const v = row[stump.featureIdx];
  if (v === null || v === undefined) return 0;
  if (stump.type === "numeric") return ((v as number) <= (stump.threshold as number) ? 1 : -1) * stump.polarity;
  return (v === stump.category ? 1 : -1) * stump.polarity;
}

/** AdaBoost: the vote is a sum of stumps, each of which reads one feature, so a feature's value is its stumps' votes at this row minus their average
 *  votes. */
function adaboost(model: AdaBoostModel, rows: Rows, background: Rows, positiveIndex: number, featureCount: number): ExactExplanation {
  const sign = positiveIndex === 1 ? 1 : -1;
  const averages = model.stumps.map((s) => mean(background.map((r) => stumpVote(s, r))));
  const base = sign * model.stumps.reduce((sum, _, m) => sum + model.alphas[m] * averages[m], 0);
  const values = rows.map((row) => {
    const phi = new Array<number>(featureCount).fill(0);
    model.stumps.forEach((stump, m) => (phi[stump.featureIdx] += sign * model.alphas[m] * (stumpVote(stump, row) - averages[m])));
    return phi;
  });
  return {
    method: "adaboost",
    target: { label: `the weighted vote for ${chosen(model.classes, positiveIndex)}`, scale: "vote", positiveClass: chosen(model.classes, positiveIndex) },
    base,
    values,
    predictions: values.map((v) => base + v.reduce((a, b) => a + b, 0)),
  };
}

/** Whether a model has an exact method here (trees and forests are exact in ./treeShap.ts). */
export function hasExactMethod(file: ClassicalModelFile): boolean {
  switch (file.algorithm) {
    case "linear_regression":
    case "logistic_regression":
    case "logistic_regression_ovr":
    case "adaboost":
      return true;
    case "svm":
    case "svm_ovr":
      return true;
    case "naive_bayes_gaussian":
    case "naive_bayes_bernoulli":
    case "naive_bayes_multinomial":
      return (file.classes?.length ?? 0) === 2;
    default:
      return false;
  }
}

/** Exact SHAP values for `rows` against `background`, on the scale the model adds up in; null when the model has no exact method here.
 *  `positiveIndex` is the class explained (an index into the model's classes). */
export function explainExact(file: ClassicalModelFile, rows: Rows, background: Rows, positiveIndex: number): ExactExplanation | null {
  const model = file.model;
  const featureCount = file.encoding.headers.length;
  switch (file.algorithm) {
    case "linear_regression": {
      const m = model as unknown as LinearRegressionModel;
      const out = linearTerms(m.coefficients, m.intercept, rows, background, 1);
      return { method: "linear", target: { label: `the predicted ${file.targetColumn}`, scale: "value" }, ...out };
    }
    case "logistic_regression":
      return logistic(model as unknown as LogisticBinaryModel, rows, background, positiveIndex);
    case "logistic_regression_ovr":
      return logisticOvr(model as unknown as LogisticOvrModel, rows, background, positiveIndex);
    case "svm":
    case "svm_ovr":
      return svm(model as unknown as SvmModel, rows, background, positiveIndex);
    case "naive_bayes_gaussian":
    case "naive_bayes_bernoulli":
    case "naive_bayes_multinomial":
      return naiveBayes(model as unknown as NaiveBayesModel, rows, background, positiveIndex, featureCount);
    case "adaboost":
      return adaboost(model as unknown as AdaBoostModel, rows, background, positiveIndex, featureCount);
    default:
      return null;
  }
}
