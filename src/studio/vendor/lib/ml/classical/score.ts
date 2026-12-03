// Predictions from a saved classical model, with no training script. Every function here is a literal port of the predict code in the matching
// script (components/studio/builder/classicalCodeGenerator.ts) — the same operations in the same order, the same tie-breaking, the same handling of
// a missing value — so a row scored here gets exactly the class the script gave it. A test per algorithm trains the real script and requires the
// two to agree on every row (__tests__/lib/classical/scoreParity.test.ts). Where the script has no probability (AdaBoost, SVM) the score is a
// squashed ranking score, and the result says so.

import type {
  AdaBoostModel,
  AdaBoostStump,
  ClassicalAlgorithm,
  ClassicalEncoding,
  ClassicalModelFile,
  ClassicalScores,
  DecisionTreeModel,
  EncodedCell,
  ForestModel,
  GradientBoostingModel,
  KnnModel,
  LinearRegressionModel,
  LogisticBinaryModel,
  LogisticOvrModel,
  NaiveBayesModel,
  SvmModel,
  TreeNode,
} from "./types";

const isBlank = (v: unknown): boolean => v === null || v === undefined || String(v).trim() === "";

/** A dataset row as the script read it. */
export function encodeRecord(encoding: ClassicalEncoding, record: Record<string, unknown>): EncodedCell[] {
  if (encoding.mode === "numeric") return encoding.headers.map((h) => Number(record[h]) || 0);
  return encoding.headers.map((h, j) => {
    const v = record[h];
    if (isBlank(v)) return null;
    return encoding.isNumeric?.[j] ? Number(v) : String(v);
  });
}

const sigmoid = (z: number): number => 1 / (1 + Math.exp(-z));
const dot = (row: readonly EncodedCell[], weights: readonly number[]): number => (row as number[]).reduce((s, x, j) => s + x * weights[j], 0);

/** Scores that rank the classes, turned into shares that add up to 1 (a softmax, shifted by the largest so nothing overflows). */
function softmax(scores: readonly number[]): number[] {
  const top = Math.max(...scores);
  const exps = scores.map((s) => Math.exp(s - top));
  const total = exps.reduce((a, b) => a + b, 0);
  return exps.map((e) => e / total);
}

function argmaxFirst(scores: readonly number[]): number {
  let best = 0;
  for (let i = 1; i < scores.length; i++) if (scores[i] > scores[best]) best = i;
  return best;
}

// ---- trees ---------------------------------------------------------------------------------------------------------------------------------

function largestChild(children: Record<string, TreeNode>): TreeNode {
  let best: TreeNode | null = null;
  let bestSize = -1;
  for (const c of Object.values(children)) {
    if (c.samples > bestSize) {
      bestSize = c.samples;
      best = c;
    }
  }
  return best as TreeNode;
}

/** The leaf a row lands in. A missing value goes down the largest branch, and so does a category never seen in training. */
export function leafOf(node: TreeNode, row: readonly EncodedCell[]): TreeNode {
  let at = node;
  while (!at.leaf) {
    const children = at.children as Record<string, TreeNode>;
    const v = row[at.featureIdx as number];
    if (v === null || v === undefined) at = largestChild(children);
    else if (at.type === "numeric") at = (v as number) <= (at.threshold as number) ? children.le : children.gt;
    else at = children[v as string] || largestChild(children);
  }
  return at;
}

function sharesAt(leaf: TreeNode, classes: readonly string[]): number[] {
  const counts = leaf.classCounts;
  const total = counts ? Object.values(counts).reduce((a, b) => a + b, 0) : 0;
  if (!counts || total === 0) return classes.map((c) => (c === String(leaf.prediction) ? 1 : 0));
  return classes.map((c) => (counts[c] ?? 0) / total);
}

function scoreTree(model: DecisionTreeModel, rows: readonly (readonly EncodedCell[])[]): ClassicalScores {
  const classes = model.classes;
  const leaves = rows.map((row) => leafOf(model.tree, row));
  return {
    task: "classification",
    classes,
    predicted: leaves.map((leaf) => classes.indexOf(String(leaf.prediction))),
    probabilities: leaves.map((leaf) => sharesAt(leaf, classes)),
    probabilityKind: "probability",
  };
}

function scoreForest(model: ForestModel, rows: readonly (readonly EncodedCell[])[], regression: boolean): ClassicalScores {
  if (regression) {
    return {
      task: "regression",
      values: rows.map((row) => {
        const preds = model.forest.map((tree) => leafOf(tree, row).prediction as number);
        return preds.reduce((s, v) => s + v, 0) / preds.length;
      }),
    };
  }
  const classes = model.classes as string[];
  const predicted: number[] = [];
  const probabilities: number[][] = [];
  for (const row of rows) {
    // The vote, exactly as the script counts it: the class with most trees, the first counted winning a tie.
    const votes: Record<string, number> = {};
    const shares = new Array<number>(classes.length).fill(0);
    for (const tree of model.forest) {
      const leaf = leafOf(tree, row);
      const p = String(leaf.prediction);
      votes[p] = (votes[p] || 0) + 1;
      sharesAt(leaf, classes).forEach((s, i) => (shares[i] += s));
    }
    let bestClass: string | null = null;
    let bestVotes = -1;
    for (const [cls, v] of Object.entries(votes)) {
      if (v > bestVotes) {
        bestVotes = v;
        bestClass = cls;
      }
    }
    predicted.push(classes.indexOf(bestClass as string));
    probabilities.push(shares.map((s) => s / model.forest.length));
  }
  return { task: "classification", classes, predicted, probabilities, probabilityKind: "probability" };
}

// ---- gradient boosting ---------------------------------------------------------------------------------------------------------------------------

/** The margin of each row: the starting value plus the learning rate times the leaf values of all the trees (the first `rounds` of them). */
export function boostingMargins(model: GradientBoostingModel, rows: readonly (readonly EncodedCell[])[], rounds = model.trees.length): number[][] {
  return rows.map((row) => {
    const f = [...model.initial];
    for (let t = 0; t < Math.min(rounds, model.trees.length); t++) {
      for (let k = 0; k < f.length; k++) {
        const leaf = leafOf(model.trees[t][k], row);
        f[k] += model.learningRate * (leaf.value ?? (leaf.prediction as number));
      }
    }
    return f;
  });
}

function scoreBoosting(model: GradientBoostingModel, rows: readonly (readonly EncodedCell[])[], rounds?: number): ClassicalScores {
  const margins = boostingMargins(model, rows, rounds);
  if (model.loss === "squared") return { task: "regression", values: margins.map((f) => f[0]) };
  const classes = model.classes as string[];
  if (model.loss === "logistic") {
    const probabilities = margins.map((f) => {
      const p = sigmoid(f[0]);
      return [1 - p, p];
    });
    return { task: "classification", classes, predicted: probabilities.map((p) => (p[1] >= 0.5 ? 1 : 0)), probabilities, probabilityKind: "probability" };
  }
  const probabilities = margins.map((f) => softmax(f));
  return { task: "classification", classes, predicted: margins.map(argmaxFirst), probabilities, probabilityKind: "probability" };
}

// ---- linear and logistic -------------------------------------------------------------------------------------------------------------------

function scoreLinear(model: LinearRegressionModel, rows: readonly (readonly EncodedCell[])[]): ClassicalScores {
  return { task: "regression", values: rows.map((row) => model.intercept + (row as number[]).reduce((s, x, j) => s + x * model.coefficients[j], 0)) };
}

function scoreLogisticBinary(model: LogisticBinaryModel, rows: readonly (readonly EncodedCell[])[]): ClassicalScores {
  const probabilities = rows.map((row) => {
    const p = sigmoid(model.intercept + dot(row, model.weights));
    return [1 - p, p];
  });
  return { task: "classification", classes: model.classes, predicted: probabilities.map((p) => (p[1] >= model.threshold ? 1 : 0)), probabilities, probabilityKind: "probability" };
}

/** One classifier per class against the rest: the class with the highest probability wins. The probabilities are scaled to add up to 1. */
function scoreLogisticOvr(model: LogisticOvrModel, rows: readonly (readonly EncodedCell[])[]): ClassicalScores {
  const raw = rows.map((row) => model.byClass.map((m) => sigmoid(m.intercept + dot(row, m.weights))));
  return {
    task: "classification",
    classes: model.classes,
    predicted: raw.map(argmaxFirst),
    probabilities: raw.map((r) => {
      const total = r.reduce((a, b) => a + b, 0);
      return total > 0 ? r.map((p) => p / total) : r.map(() => 1 / r.length);
    }),
    probabilityKind: "probability",
  };
}

// ---- AdaBoost ------------------------------------------------------------------------------------------------------------------------------

function stumpPredict(stump: AdaBoostStump, row: readonly EncodedCell[]): number {
  const v = row[stump.featureIdx];
  if (v === null || v === undefined) return 0; // a missing value abstains
  if (stump.type === "numeric") return ((v as number) <= (stump.threshold as number) ? 1 : -1) * stump.polarity;
  return (v === stump.category ? 1 : -1) * stump.polarity;
}

function scoreAdaBoost(model: AdaBoostModel, rows: readonly (readonly EncodedCell[])[]): ClassicalScores {
  const votes = rows.map((row) => model.stumps.reduce((s, stump, i) => s + model.alphas[i] * stumpPredict(stump, row), 0));
  return {
    task: "classification",
    classes: model.classes,
    predicted: votes.map((v) => (v >= 0 ? 1 : 0)),
    // The weighted vote F(x), squashed the way AdaBoost's own probability estimate is: 1 / (1 + e^-2F). It ranks rows well but is not calibrated.
    probabilities: votes.map((v) => {
      const p = sigmoid(2 * v);
      return [1 - p, p];
    }),
    probabilityKind: "ranking",
  };
}

// ---- k-nearest neighbours ------------------------------------------------------------------------------------------------------------------

function knnDistance(a: readonly EncodedCell[], b: readonly EncodedCell[], isNumeric: readonly boolean[], metric: KnnModel["metric"], p: number): number {
  if (metric === "cosine") {
    let dotProduct = 0;
    let normA = 0;
    let normB = 0;
    for (let j = 0; j < a.length; j++) {
      const av = a[j];
      const bv = b[j];
      if (av === null || bv === null) continue;
      if (isNumeric[j]) {
        dotProduct += (av as number) * (bv as number);
        normA += (av as number) * (av as number);
        normB += (bv as number) * (bv as number);
      } else {
        normA += 1;
        normB += 1;
        if (av === bv) dotProduct += 1;
      }
    }
    if (normA === 0 || normB === 0) return 1;
    return 1 - dotProduct / (Math.sqrt(normA) * Math.sqrt(normB));
  }
  const power = metric === "manhattan" ? 1 : metric === "minkowski" ? Math.max(1, p || 2) : 2;
  let sum = 0;
  for (let j = 0; j < a.length; j++) {
    const av = a[j];
    const bv = b[j];
    if (av === null || bv === null) {
      sum += 1;
      continue;
    }
    if (isNumeric[j]) sum += Math.abs((av as number) - (bv as number)) ** power;
    else sum += av === bv ? 0 : 1;
  }
  return sum ** (1 / power);
}

function scoreKnn(model: KnnModel, rows: readonly (readonly EncodedCell[])[], encoding: ClassicalEncoding): ClassicalScores {
  const isNumeric = encoding.isNumeric ?? encoding.headers.map(() => true);
  const predicted: number[] = [];
  const probabilities: number[][] = [];
  for (const query of rows) {
    const dists = model.rows.map((row, i) => ({ d: knnDistance(query, row, isNumeric, model.metric, model.p), label: model.labels[i] }));
    dists.sort((x, y) => x.d - y.d);
    const neighbors = dists.slice(0, Math.min(model.k, dists.length));
    const votes: Record<string, number> = {};
    for (const n of neighbors) {
      const w = model.weighting === "distance" ? 1 / (n.d + 1e-9) : 1;
      votes[n.label] = (votes[n.label] || 0) + w;
    }
    let bestClass: string | null = null;
    let bestVote = -1;
    for (const cls of Object.keys(votes)) {
      if (votes[cls] > bestVote) {
        bestVote = votes[cls];
        bestClass = cls;
      }
    }
    predicted.push(model.classes.indexOf(bestClass as string));
    const total = Object.values(votes).reduce((a, b) => a + b, 0);
    probabilities.push(model.classes.map((c) => (total > 0 ? (votes[c] ?? 0) / total : 1 / model.classes.length)));
  }
  return { task: "classification", classes: model.classes, predicted, probabilities, probabilityKind: "probability" };
}

// ---- naive Bayes ---------------------------------------------------------------------------------------------------------------------------

function nbLogScores(model: NaiveBayesModel, row: readonly number[]): number[] {
  return model.params.map((p) => {
    let score = Math.log(p.prior);
    for (let j = 0; j < row.length; j++) {
      if (model.variant === "gaussian") {
        const variance = (p.vars as number[])[j];
        score += -0.5 * Math.log(2 * Math.PI * variance) - (row[j] - (p.means as number[])[j]) ** 2 / (2 * variance);
      } else if (model.variant === "bernoulli") {
        const theta = (p.theta as number[])[j];
        score += row[j] > 0 ? Math.log(theta) : Math.log(1 - theta);
      } else {
        score += Math.max(0, row[j]) * Math.log((p.theta as number[])[j]);
      }
    }
    return score;
  });
}

function scoreNaiveBayes(model: NaiveBayesModel, rows: readonly (readonly EncodedCell[])[]): ClassicalScores {
  const scores = rows.map((row) => nbLogScores(model, model.numericIdxs.map((j) => (row[j] === null ? 0 : (row[j] as number)))));
  return { task: "classification", classes: model.classes, predicted: scores.map(argmaxFirst), probabilities: scores.map(softmax), probabilityKind: "probability" };
}

// ---- support vector machines ---------------------------------------------------------------------------------------------------------------

function kernelValue(model: SvmModel, a: readonly EncodedCell[], b: readonly EncodedCell[]): number {
  if (model.kernel === "rbf") {
    let sq = 0;
    for (let j = 0; j < a.length; j++) {
      const d = (a[j] as number) - (b[j] as number);
      sq += d * d;
    }
    return Math.exp(-(model.gamma as number) * sq);
  }
  let dotProduct = 0;
  for (let j = 0; j < a.length; j++) dotProduct += (a[j] as number) * (b[j] as number);
  return Math.pow((model.gamma as number) * dotProduct + 1, model.degree as number);
}

function svmScore(model: SvmModel, part: { weights?: number[]; bias?: number; vectors?: EncodedCell[][]; coefs?: number[] }, row: readonly EncodedCell[]): number {
  if (model.kernel === "linear") return (part.bias as number) + (row as number[]).reduce((s, x, j) => s + x * (part.weights as number[])[j], 0);
  let s = part.bias as number;
  const vectors = part.vectors as EncodedCell[][];
  const coefs = part.coefs as number[];
  for (let j = 0; j < vectors.length; j++) s += coefs[j] * kernelValue(model, vectors[j], row);
  return s;
}

function scoreSvm(model: SvmModel, rows: readonly (readonly EncodedCell[])[]): ClassicalScores {
  if (model.byClass) {
    const raw = rows.map((row) => (model.byClass as NonNullable<SvmModel["byClass"]>).map((m) => svmScore(model, m, row)));
    return { task: "classification", classes: model.classes, predicted: raw.map(argmaxFirst), probabilities: raw.map(softmax), probabilityKind: "ranking" };
  }
  const distances = rows.map((row) => svmScore(model, model, row));
  return {
    task: "classification",
    classes: model.classes,
    predicted: distances.map((d) => (d >= 0 ? 1 : 0)),
    probabilities: distances.map((d) => {
      const p = sigmoid(d);
      return [1 - p, p];
    }),
    probabilityKind: "ranking",
  };
}

// ---- the entry point -----------------------------------------------------------------------------------------------------------------------

/** Algorithms this module can score. */
export const SCORABLE_ALGORITHMS: ReadonlySet<ClassicalAlgorithm> = new Set<ClassicalAlgorithm>([
  "linear_regression",
  "logistic_regression",
  "logistic_regression_ovr",
  "decision_tree_id3",
  "decision_tree_c45",
  "random_forest_classifier",
  "random_forest_regressor",
  "adaboost",
  "gradient_boosting",
  "knn",
  "naive_bayes_gaussian",
  "naive_bayes_bernoulli",
  "naive_bayes_multinomial",
  "svm",
  "svm_rbf",
  "svm_poly",
  "svm_ovr",
  "svm_rbf_ovr",
  "svm_poly_ovr",
]);

/** Predictions for already-encoded rows (see encodeRecord). */
export function scoreEncodedRows(file: ClassicalModelFile, rows: readonly (readonly EncodedCell[])[]): ClassicalScores {
  const model = file.model;
  switch (file.algorithm) {
    case "linear_regression":
      return scoreLinear(model as unknown as LinearRegressionModel, rows);
    case "logistic_regression":
      return scoreLogisticBinary(model as unknown as LogisticBinaryModel, rows);
    case "logistic_regression_ovr":
      return scoreLogisticOvr(model as unknown as LogisticOvrModel, rows);
    case "decision_tree_id3":
    case "decision_tree_c45":
      return scoreTree(model as unknown as DecisionTreeModel, rows);
    case "random_forest_classifier":
      return scoreForest(model as unknown as ForestModel, rows, false);
    case "random_forest_regressor":
      return scoreForest(model as unknown as ForestModel, rows, true);
    case "adaboost":
      return scoreAdaBoost(model as unknown as AdaBoostModel, rows);
    case "gradient_boosting":
      return scoreBoosting(model as unknown as GradientBoostingModel, rows);
    case "knn":
      return scoreKnn(model as unknown as KnnModel, rows, file.encoding);
    case "naive_bayes_gaussian":
    case "naive_bayes_bernoulli":
    case "naive_bayes_multinomial":
      return scoreNaiveBayes(model as unknown as NaiveBayesModel, rows);
    case "svm":
    case "svm_rbf":
    case "svm_poly":
    case "svm_ovr":
    case "svm_rbf_ovr":
    case "svm_poly_ovr":
      return scoreSvm(model as unknown as SvmModel, rows);
    default:
      throw new Error(`Cannot score a "${String(file.algorithm)}" model.`);
  }
}

/** Predictions for dataset rows: each record is read the way the training script read it, then scored. */
export function scoreClassicalRecords(file: ClassicalModelFile, records: readonly Record<string, unknown>[]): ClassicalScores {
  return scoreEncodedRows(file, records.map((record) => encodeRecord(file.encoding, record)));
}
