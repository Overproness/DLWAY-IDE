// Classical ML training-code generator — the counterpart to tfCodeGenerator.ts for node types
// that aren't a "layer" stitched into a tf.sequential() stack (see the "Classical ML" category
// doc comment in layerRegistry.ts). Each function here emits a complete, self-contained training
// script string that runs inside the same tfjs-worker.js eval'd AsyncFunction as generated NN
// code — same `hubData`/`dataHeaders` auto-injected globals, same `console`/`dlway` — no worker
// changes needed. Deliberately plain-JS array math throughout, not tf.* tensor ops: these
// algorithms operate on small/medium tabular data (never a batched tensor pipeline), and TF.js
// 4.x's `tf.linalg` surface is too limited for something like a general matrix inverse (see the
// PCA PrepFlow transform's own comment on why it uses hand-rolled power iteration instead) — so
// every algorithm here is implemented the same "trust plain JS, not a partial linalg API" way.
import type { BuilderNodeData } from "./BuilderCanvas";
import type { DatasetMLSchema } from "@/lib/dataHub/schema/mlSchema";
import { nonFeatureColumnNames } from "@/lib/dataHub/schema/mlSchema";

export const CLASSICAL_ALGORITHM_TYPES = new Set([
  "linear_regression",
  "logistic_regression",
  "decision_tree",
  "random_forest",
  "adaboost",
  "gradient_boosting",
  "knn",
  "kmeans",
  "naive_bayes",
  "svm",
  "density_estimation",
]);

export function isClassicalGraph(nodes: BuilderNodeData[]): boolean {
  return nodes.some((n) => CLASSICAL_ALGORITHM_TYPES.has(n.type));
}

interface DatasetLike {
  name: string;
  headers: string[];
  rows: (string | number)[][];
  records: Record<string, string | number>[];
  queryBacked?: boolean;
  /** Set by generateClassicalCode() from an "output" node's configured target column, or (when
   *  no Output node is configured) from the Schema Editor's saved "target" role if one exists.
   *  Undefined falls back to the historical "last column is the target" convention, so existing
   *  graphs/templates keep generating identical code. */
  targetColumn?: string;
  /** How targetColumn above was actually resolved — purely for honest comment text in the
   *  generated code (see datasetPrelude/mixedFeaturePrelude below); doesn't affect which column
   *  is used. Absent when targetColumn itself is absent (the "last column" convention). */
  targetColumnSource?: "output-node" | "mlSchema";
  /** The Schema Editor's saved ML column roles — see DataSource.mlSchema's own doc comment.
   *  Baked into the generated code's featureHeaders filter (see datasetPrelude/mixedFeaturePrelude
   *  below) since mlSchema itself isn't available inside the tfjs-worker at runtime, only
   *  dataHeaders/hubData are. */
  mlSchema?: DatasetMLSchema;
}

// The comment explaining how the target column was resolved — three honest states (an explicit
// Output-node config, the Schema Editor's saved "target" role, or the historical "last column"
// convention), shared by both preludes below so they can't drift on the wording.
function targetColumnCommentLines(dataset: DatasetLike, resolvedTarget: string): string[] {
  if (dataset.targetColumn) {
    const sourceText =
      dataset.targetColumnSource === "mlSchema" ? "the Schema Editor's saved target role" : "Model Builder's Output node";
    return [`// Target column: "${resolvedTarget}" (selected via ${sourceText});`, "// every other column is a feature."];
  }
  return [
    `// Convention: the last column ("${resolvedTarget}") is the`,
    "// target; every other column is a feature. Add an Output node and pick a target",
    "// column in Model Builder to select a different one.",
  ];
}

// The generated featureHeaders line(s) — plain when no mlSchema exclusions apply (byte-identical
// to the original single line, so a dataset that never went through the Schema Editor generates
// unchanged code), or with an extra baked-in exclusion array otherwise. Shared by both preludes
// below so they can't drift out of sync on how this filter is expressed.
function featureHeadersLines(dataset: DatasetLike): string[] {
  const excluded = nonFeatureColumnNames(dataset.mlSchema);
  if (excluded.length === 0) {
    return ["const featureHeaders = dataHeaders.filter((h) => h !== targetHeader && h !== \"split\");"];
  }
  return [
    `// The Schema Editor marked ${excluded.length} column(s) as not real training features`,
    "// (id/timestamp/group/ignore/unresolved), excluded from featureHeaders below.",
    `const __mlSchemaExcluded = ${JSON.stringify(excluded)};`,
    "const featureHeaders = dataHeaders.filter((h) => h !== targetHeader && h !== \"split\" && !__mlSchemaExcluded.includes(h));",
  ];
}

// Shared prelude: reads hubData/dataHeaders, splits into feature columns + the last-column
// target, and honors an existing "split" column from PrepFlow's Dataset Split transform
// (lib/ml/preprocessing/transforms/mlprep/splitDataset.ts) if one is present — falls back to an
// inline 80/20 shuffle-split otherwise. featuresAreNumeric controls whether target values are
// parsed as numbers (regression) or kept as strings (classification, for label-value comparison).
function datasetPrelude(dataset: DatasetLike, targetIsNumeric: boolean): string[] {
  const hasSplitColumn = dataset.headers.includes("split");
  const resolvedTarget = dataset.targetColumn ?? dataset.headers[dataset.headers.length - 1];
  const lines: string[] = [];
  lines.push(...targetColumnCommentLines(dataset, resolvedTarget));
  lines.push(`const targetHeader = ${JSON.stringify(resolvedTarget)};`);
  lines.push(...featureHeadersLines(dataset));
  lines.push("const X_all = hubData.map((r) => featureHeaders.map((h) => Number(r[h]) || 0));");
  lines.push(
    targetIsNumeric
      ? "const y_all = hubData.map((r) => Number(r[targetHeader]) || 0);"
      : "const y_all = hubData.map((r) => String(r[targetHeader]));",
  );
  lines.push("");
  if (hasSplitColumn) {
    lines.push('// This dataset already has a "split" column (PrepFlow\'s Dataset Split step):');
    lines.push("// train on train rows, evaluate on the rest (val+test), instead of re-splitting.");
    lines.push('const trainIdx = hubData.map((r, i) => i).filter((i) => String(hubData[i].split) === "train");');
    lines.push("// With train, val and test all present they stay apart: the model is scored on the test rows and the val rows are");
    lines.push("// kept for tuning and pruning. With only train and one other partition, that one is what it is scored on.");
    lines.push('const valIdx = hubData.map((r, i) => i).filter((i) => String(hubData[i].split) === "val");');
    lines.push('const __hasTest = hubData.some((r) => String(r.split) === "test");');
    lines.push('const testIdx = hubData.map((r, i) => i).filter((i) => (__hasTest ? String(hubData[i].split) === "test" : String(hubData[i].split) !== "train"));');
  } else {
    lines.push("// No pre-made split column, shuffle-split 80/20 here.");
    lines.push("const __idx = X_all.map((_, i) => i);");
    lines.push("for (let i = __idx.length - 1; i > 0; i--) {");
    lines.push("  const j = Math.floor(__rand() * (i + 1));");
    lines.push("  [__idx[i], __idx[j]] = [__idx[j], __idx[i]];");
    lines.push("}");
    lines.push("const __split = Math.round(__idx.length * 0.8);");
    lines.push("const trainIdx = __idx.slice(0, __split);");
    lines.push("const valIdx = [];");
    lines.push("const testIdx = __idx.slice(__split);");
  }
  lines.push("const X_train = trainIdx.map((i) => X_all[i]);");
  lines.push("const y_train = trainIdx.map((i) => y_all[i]);");
  lines.push("const X_val = valIdx.map((i) => X_all[i]);");
  lines.push("const y_val = valIdx.map((i) => y_all[i]);");
  lines.push("const X_test = testIdx.map((i) => X_all[i]);");
  lines.push("const y_test = testIdx.map((i) => y_all[i]);");
  lines.push(
    'console.log(`Train: ${X_train.length} rows, Test: ${X_test.length} rows, Features: ${featureHeaders.length}`);',
  );
  lines.push("");
  return lines;
}

// Prelude for algorithms that need mixed categorical/numeric features kept in their native
// type (Decision Tree, and later KNN/Naive Bayes) — unlike datasetPrelude() above, this does NOT
// force every feature through Number(...): a column is auto-detected as numeric only if every
// non-blank value in it parses as a finite number, otherwise it's kept as a trimmed string.
// Blank/missing values become `null` on both numeric and categorical columns so downstream tree
// code can implement C4.5-style missing-value handling instead of silently coercing to 0.
function mixedFeaturePrelude(dataset: DatasetLike, targetIsNumeric: boolean = false): string[] {
  const hasSplitColumn = dataset.headers.includes("split");
  const resolvedTarget = dataset.targetColumn ?? dataset.headers[dataset.headers.length - 1];
  const lines: string[] = [];
  lines.push(...targetColumnCommentLines(dataset, resolvedTarget));
  lines.push(`const targetHeader = ${JSON.stringify(resolvedTarget)};`);
  lines.push(...featureHeadersLines(dataset));
  lines.push("const __isBlank = (v) => v === null || v === undefined || String(v).trim() === '';");
  lines.push("const __rawX = hubData.map((r) => featureHeaders.map((h) => (__isBlank(r[h]) ? null : r[h])));");
  lines.push(
    "const featureIsNumeric = featureHeaders.map((_, j) => __rawX.every((row) => row[j] === null || Number.isFinite(Number(row[j]))));",
  );
  lines.push(
    "const X_all = __rawX.map((row) => row.map((v, j) => (v === null ? null : featureIsNumeric[j] ? Number(v) : String(v))));",
  );
  lines.push(
    targetIsNumeric
      ? "const y_all = hubData.map((r) => Number(r[targetHeader]) || 0);"
      : "const y_all = hubData.map((r) => String(r[targetHeader]));",
  );
  lines.push("");
  if (hasSplitColumn) {
    lines.push('// This dataset already has a "split" column (PrepFlow\'s Dataset Split step):');
    lines.push("// train on train rows, evaluate on the rest (val+test), instead of re-splitting.");
    lines.push('const trainIdx = hubData.map((r, i) => i).filter((i) => String(hubData[i].split) === "train");');
    lines.push("// With train, val and test all present they stay apart: the model is scored on the test rows and the val rows are");
    lines.push("// kept for tuning and pruning. With only train and one other partition, that one is what it is scored on.");
    lines.push('const valIdx = hubData.map((r, i) => i).filter((i) => String(hubData[i].split) === "val");');
    lines.push('const __hasTest = hubData.some((r) => String(r.split) === "test");');
    lines.push('const testIdx = hubData.map((r, i) => i).filter((i) => (__hasTest ? String(hubData[i].split) === "test" : String(hubData[i].split) !== "train"));');
  } else {
    lines.push("// No pre-made split column, shuffle-split 80/20 here.");
    lines.push("const __idx = X_all.map((_, i) => i);");
    lines.push("for (let i = __idx.length - 1; i > 0; i--) {");
    lines.push("  const j = Math.floor(__rand() * (i + 1));");
    lines.push("  [__idx[i], __idx[j]] = [__idx[j], __idx[i]];");
    lines.push("}");
    lines.push("const __split = Math.round(__idx.length * 0.8);");
    lines.push("const trainIdx = __idx.slice(0, __split);");
    lines.push("const valIdx = [];");
    lines.push("const testIdx = __idx.slice(__split);");
  }
  lines.push("const X_train = trainIdx.map((i) => X_all[i]);");
  lines.push("const y_train = trainIdx.map((i) => y_all[i]);");
  lines.push("const X_val = valIdx.map((i) => X_all[i]);");
  lines.push("const y_val = valIdx.map((i) => y_all[i]);");
  lines.push("const X_test = testIdx.map((i) => X_all[i]);");
  lines.push("const y_test = testIdx.map((i) => y_all[i]);");
  lines.push(
    'console.log(`Train: ${X_train.length} rows, Test: ${X_test.length} rows, Features: ${featureHeaders.length} (${featureIsNumeric.filter(Boolean).length} numeric, ${featureIsNumeric.filter((v) => !v).length} categorical)`);',
  );
  lines.push("");
  return lines;
}

// Prelude for unsupervised algorithms (K-Means) — no train/test split and no "last column is the
// target" convention, since clustering has no label to predict. Every auto-detected NUMERIC
// column becomes a clustering feature; if the LAST column is non-numeric (a "true label" that's
// common in benchmark datasets like Iris, but not required), it's excluded from the feature set
// and kept aside purely for an optional post-hoc cluster-purity report — it is never used to
// influence the clustering itself, since that would defeat the point of being unsupervised.
// Also excludes any column the Schema Editor's saved ML roles marked as not a real feature — an
// id/timestamp/group column silently corrupting a distance-based clustering result is exactly the
// kind of bug this exclusion is for, not just a cosmetic training-code nicety.
function unsupervisedPrelude(dataset: DatasetLike): string[] {
  const nonFeature = nonFeatureColumnNames(dataset.mlSchema);
  const lines: string[] = [];
  lines.push("const allHeaders = dataHeaders;");
  lines.push("const __isBlank = (v) => v === null || v === undefined || String(v).trim() === '';");
  lines.push("const __rawAll = hubData.map((r) => allHeaders.map((h) => (__isBlank(r[h]) ? null : r[h])));");
  lines.push(
    "const columnIsNumeric = allHeaders.map((_, j) => __rawAll.every((row) => row[j] === null || Number.isFinite(Number(row[j]))));",
  );
  lines.push("const labelIdx = allHeaders.length - 1;");
  lines.push("const hasLabelColumn = allHeaders.length > 1 && !columnIsNumeric[labelIdx];");
  if (nonFeature.length > 0) {
    lines.push(`// The Schema Editor marked ${nonFeature.length} column(s) as not real training features`);
    lines.push("// (id/timestamp/group/ignore/unresolved), excluded from clustering below.");
    lines.push(`const __mlSchemaExcluded = ${JSON.stringify(nonFeature)};`);
    lines.push(
      "const featureIdxs = allHeaders.map((_, j) => j).filter((j) => columnIsNumeric[j] && !(hasLabelColumn && j === labelIdx) && !__mlSchemaExcluded.includes(allHeaders[j]));",
    );
  } else {
    lines.push(
      "const featureIdxs = allHeaders.map((_, j) => j).filter((j) => columnIsNumeric[j] && !(hasLabelColumn && j === labelIdx));",
    );
  }
  lines.push("const featureHeaders = featureIdxs.map((j) => allHeaders[j]);");
  lines.push("const trueLabels = hasLabelColumn ? hubData.map((r) => String(r[allHeaders[labelIdx]])) : null;");
  lines.push(
    "const X = __rawAll.map((row) => featureIdxs.map((j) => (row[j] === null ? 0 : Number(row[j])))); // missing numeric values imputed as 0",
  );
  lines.push(
    'console.log(`Rows: ${X.length}, clustering on ${featureHeaders.length} numeric column(s): ${featureHeaders.join(", ")}`);',
  );
  lines.push("if (hasLabelColumn) {");
  lines.push(
    '  console.log(`Detected a non-numeric last column ("${allHeaders[labelIdx]}"), reserved for an optional post-hoc comparison, NOT used as a feature.`);',
  );
  lines.push("}");
  lines.push("");
  return lines;
}

// Naive Bayes prelude — reuses mixedFeaturePrelude's train/test split + last-column-is-target
// convention, then narrows further to NUMERIC-only feature columns: none of the three NB variants
// (Bernoulli/Multinomial/Gaussian) have a meaningful likelihood model for a raw categorical string
// column, so those get dropped with a console note rather than silently corrupting the math —
// encode them first via PrepFlow's One-Hot/Ordinal/Target Encoding step if you want them included.
function naiveBayesPrelude(dataset: DatasetLike): string[] {
  const lines = mixedFeaturePrelude(dataset);
  lines.push("const numericIdxs = featureHeaders.map((_, j) => j).filter((j) => featureIsNumeric[j]);");
  lines.push("if (numericIdxs.length < featureHeaders.length) {");
  lines.push(
    '  console.log(`Dropping ${featureHeaders.length - numericIdxs.length} non-numeric feature column(s), encode them via PrepFlow first if you want them included: ${featureHeaders.filter((_, j) => !featureIsNumeric[j]).join(", ")}`);',
  );
  lines.push("}");
  lines.push("const nbFeatureHeaders = numericIdxs.map((j) => featureHeaders[j]);");
  lines.push("const X_train_nb = X_train.map((row) => numericIdxs.map((j) => (row[j] === null ? 0 : row[j])));");
  lines.push("const X_test_nb = X_test.map((row) => numericIdxs.map((j) => (row[j] === null ? 0 : row[j])));");
  lines.push("");
  return lines;
}

// Multi-class confusion matrix + macro-averaged precision/recall/F1 — shared by every
// classification algorithm below that isn't binary-only (logistic regression above keeps its
// own binary confusion-matrix code since it predates this and 2x2 is simpler inline).
const MULTICLASS_METRICS_HELPERS = `
// ── Multi-class classification metrics ──
function multiclassMetrics(yTrue, yPred, classes) {
  const k = classes.length;
  const classIndex = Object.fromEntries(classes.map((c, i) => [c, i]));
  const matrix = classes.map(() => classes.map(() => 0));
  for (let i = 0; i < yTrue.length; i++) {
    const ti = classIndex[yTrue[i]];
    const pi = classIndex[yPred[i]];
    if (ti === undefined || pi === undefined) continue;
    matrix[ti][pi]++;
  }
  let correct = 0;
  for (let i = 0; i < k; i++) correct += matrix[i][i];
  const accuracy = yTrue.length > 0 ? correct / yTrue.length : 0;
  const perClass = classes.map((c, i) => {
    const tp = matrix[i][i];
    const fp = matrix.reduce((s, row, r) => s + (r !== i ? row[i] : 0), 0);
    const fn = matrix[i].reduce((s, v, cIdx) => s + (cIdx !== i ? v : 0), 0);
    const support = matrix[i].reduce((s, v) => s + v, 0);
    const precision = tp + fp > 0 ? tp / (tp + fp) : 0;
    const recall = tp + fn > 0 ? tp / (tp + fn) : 0;
    const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;
    return { class: c, precision, recall, f1, support };
  });
  const macroPrecision = perClass.reduce((s, p) => s + p.precision, 0) / Math.max(1, k);
  const macroRecall = perClass.reduce((s, p) => s + p.recall, 0) / Math.max(1, k);
  const macroF1 = perClass.reduce((s, p) => s + p.f1, 0) / Math.max(1, k);
  return { matrix, classes, accuracy, perClass, macroPrecision, macroRecall, macroF1 };
}
function printConfusionMatrix(result) {
  const { matrix, classes } = result;
  const w = Math.max(6, ...classes.map((c) => String(c).length + 2));
  console.log("Actual \\\\ Predicted".padEnd(w) + classes.map((c) => String(c).padStart(w)).join(""));
  matrix.forEach((row, i) => {
    console.log(String(classes[i]).padEnd(w) + row.map((v) => String(v).padStart(w)).join(""));
  });
}
`.trim();

// Decision-tree building blocks — shared by Decision Tree directly, and reused unmodified by
// Random Forest (bagged trees) and AdaBoost (depth-1 stumps via maxDepth:1) once those land, so
// this stays algorithm-agnostic (any maxDepth/minSamplesSplit/algorithm combination) rather than
// hard-coded to the single-tree case.
const TREE_HELPERS = `
// ── Decision tree building blocks (ID3 entropy / C4.5 gain ratio) ──
function classCounts(labels) {
  const counts = {};
  for (const l of labels) counts[l] = (counts[l] || 0) + 1;
  return counts;
}
function entropyOf(labels) {
  const counts = classCounts(labels);
  const n = labels.length;
  let h = 0;
  for (const c of Object.values(counts)) {
    const p = c / n;
    if (p > 0) h -= p * Math.log2(p);
  }
  return h;
}
function giniOf(labels) {
  const counts = classCounts(labels);
  const n = labels.length;
  let sumSq = 0;
  for (const c of Object.values(counts)) {
    const p = c / n;
    sumSq += p * p;
  }
  return 1 - sumSq;
}
function impurityOf(labels, criterion) {
  return criterion === "gini" ? giniOf(labels) : entropyOf(labels);
}
function majorityClass(labels) {
  const counts = classCounts(labels);
  let best = null, bestCount = -1;
  for (const cls of Object.keys(counts)) if (counts[cls] > bestCount) { best = cls; bestCount = counts[cls]; }
  return best;
}
function evalCategoricalSplit(rows, labels, fIdx, algorithm, criterion) {
  const idxs = [];
  for (let i = 0; i < rows.length; i++) if (rows[i][fIdx] !== null) idxs.push(i);
  if (idxs.length === 0) return null;
  const groups = {};
  for (const i of idxs) {
    const v = rows[i][fIdx];
    (groups[v] = groups[v] || []).push(i);
  }
  if (Object.keys(groups).length < 2) return null;
  const nonMissingLabels = idxs.map((i) => labels[i]);
  const parentImpurity = impurityOf(nonMissingLabels, criterion);
  const n = idxs.length;
  let weighted = 0;
  let splitInfo = 0;
  for (const groupIdxs of Object.values(groups)) {
    const p = groupIdxs.length / n;
    weighted += p * impurityOf(groupIdxs.map((i) => labels[i]), criterion);
    if (p > 0) splitInfo -= p * Math.log2(p);
  }
  const infoGain = parentImpurity - weighted;
  let score = algorithm === "c45" && splitInfo > 1e-12 ? infoGain / splitInfo : infoGain;
  score *= n / rows.length; // C4.5-style penalty for splits evaluated on fewer (non-missing) rows
  return { score, infoGain, groups, type: "categorical", featureIdx: fIdx };
}
function evalNumericSplit(rows, labels, fIdx, algorithm, criterion) {
  const idxs = [];
  for (let i = 0; i < rows.length; i++) if (rows[i][fIdx] !== null) idxs.push(i);
  if (idxs.length < 2) return null;
  const sorted = [...idxs].sort((a, b) => rows[a][fIdx] - rows[b][fIdx]);
  const parentImpurity = impurityOf(sorted.map((i) => labels[i]), criterion);
  const n = sorted.length;
  // The cut-off is the one with the largest impurity decrease (as C4.5 does for a number column); the gain ratio is worked out for that cut-off only, to compare this column with the others. Choosing the
  // cut-off by gain ratio would favour a cut-off that splits off a handful of rows, where the split information is tiny.
  let best = null;
  for (let i = 0; i < sorted.length - 1; i++) {
    const a = rows[sorted[i]][fIdx], b = rows[sorted[i + 1]][fIdx];
    if (a === b) continue;
    const threshold = (a + b) / 2;
    const leIdxs = sorted.filter((idx) => rows[idx][fIdx] <= threshold);
    const gtIdxs = sorted.filter((idx) => rows[idx][fIdx] > threshold);
    if (leIdxs.length === 0 || gtIdxs.length === 0) continue;
    const pLe = leIdxs.length / n, pGt = gtIdxs.length / n;
    const weighted = pLe * impurityOf(leIdxs.map((idx) => labels[idx]), criterion) + pGt * impurityOf(gtIdxs.map((idx) => labels[idx]), criterion);
    const infoGain = parentImpurity - weighted;
    if (!best || infoGain > best.infoGain) best = { infoGain, threshold, leIdxs, gtIdxs, pLe, pGt };
  }
  if (!best) return null;
  let splitInfo = 0;
  if (best.pLe > 0) splitInfo -= best.pLe * Math.log2(best.pLe);
  if (best.pGt > 0) splitInfo -= best.pGt * Math.log2(best.pGt);
  let score = algorithm === "c45" && splitInfo > 1e-12 ? best.infoGain / splitInfo : best.infoGain;
  score *= n / rows.length;
  return { score, infoGain: best.infoGain, threshold: best.threshold, leIdxs: best.leIdxs, gtIdxs: best.gtIdxs, type: "numeric", featureIdx: fIdx };
}
function buildTree(rows, labels, featureIdxPool, depth, opts) {
  const majority = majorityClass(labels);
  const counts = classCounts(labels);
  if (
    labels.length === 0 ||
    impurityOf(labels, opts.criterion) === 0 ||
    depth >= opts.maxDepth ||
    labels.length < opts.minSamplesSplit ||
    featureIdxPool.length === 0
  ) {
    return { leaf: true, prediction: majority, samples: labels.length, classCounts: counts };
  }
  const candidates = [];
  for (const fIdx of featureIdxPool) {
    const isNumeric = opts.featureIsNumeric[fIdx];
    const candidate =
      opts.algorithm === "c45" && isNumeric
        ? evalNumericSplit(rows, labels, fIdx, opts.algorithm, opts.criterion)
        : evalCategoricalSplit(rows, labels, fIdx, opts.algorithm, opts.criterion);
    if (candidate) candidates.push(candidate);
  }
  // C4.5 compares columns by gain ratio, but only among those whose gain is at least the average: a column that splits off a few rows has a big ratio and almost no gain.
  const meanGain = candidates.length ? candidates.reduce((s, c) => s + c.infoGain, 0) / candidates.length : 0;
  const eligible = opts.algorithm === "c45" ? candidates.filter((c) => c.infoGain >= meanGain - 1e-12) : candidates;
  let best = null;
  for (const candidate of eligible) if (!best || candidate.score > best.score) best = candidate;
  if (!best || best.score <= 1e-12) {
    return { leaf: true, prediction: majority, samples: labels.length, classCounts: counts };
  }
  if (best.type === "numeric") {
    const nextPool = featureIdxPool; // numeric features can be reused deeper with a new threshold
    const leRows = best.leIdxs.map((i) => rows[i]), leLabels = best.leIdxs.map((i) => labels[i]);
    const gtRows = best.gtIdxs.map((i) => rows[i]), gtLabels = best.gtIdxs.map((i) => labels[i]);
    return {
      leaf: false, type: "numeric", featureIdx: best.featureIdx, threshold: best.threshold,
      gain: best.infoGain, samples: labels.length, majority, classCounts: counts,
      children: {
        le: buildTree(leRows, leLabels, nextPool, depth + 1, opts),
        gt: buildTree(gtRows, gtLabels, nextPool, depth + 1, opts),
      },
    };
  }
  const nextPool = featureIdxPool.filter((i) => i !== best.featureIdx); // categorical feature exhausted after a multi-way split
  const children = {};
  for (const [value, groupIdxs] of Object.entries(best.groups)) {
    children[value] = buildTree(groupIdxs.map((i) => rows[i]), groupIdxs.map((i) => labels[i]), nextPool, depth + 1, opts);
  }
  return {
    leaf: false, type: "categorical", featureIdx: best.featureIdx,
    gain: best.infoGain, samples: labels.length, majority, classCounts: counts, children,
  };
}
function largestChild(children) {
  let bestChild = null, bestSize = -1;
  for (const c of Object.values(children)) if (c.samples > bestSize) { bestSize = c.samples; bestChild = c; }
  return bestChild;
}
function predictTree(node, row) {
  if (node.leaf) return node.prediction;
  const v = row[node.featureIdx];
  if (v === null) return predictTree(largestChild(node.children), row); // missing value -> largest branch
  if (node.type === "numeric") {
    return predictTree(v <= node.threshold ? node.children.le : node.children.gt, row);
  }
  const child = node.children[v] || largestChild(node.children); // unseen category -> largest branch
  return predictTree(child, row);
}
function pruneTree(node, valRows, valLabels) {
  if (node.leaf || valRows.length === 0) return node;
  if (node.type === "numeric") {
    const leI = [], gtI = [];
    valRows.forEach((r, i) => ((r[node.featureIdx] !== null && r[node.featureIdx] <= node.threshold) ? leI : gtI).push(i));
    node.children.le = pruneTree(node.children.le, leI.map((i) => valRows[i]), leI.map((i) => valLabels[i]));
    node.children.gt = pruneTree(node.children.gt, gtI.map((i) => valRows[i]), gtI.map((i) => valLabels[i]));
  } else {
    const byGroup = {};
    valRows.forEach((r, i) => { const v = r[node.featureIdx]; (byGroup[v] = byGroup[v] || []).push(i); });
    for (const key of Object.keys(node.children)) {
      const idxs = byGroup[key] || [];
      node.children[key] = pruneTree(node.children[key], idxs.map((i) => valRows[i]), idxs.map((i) => valLabels[i]));
    }
  }
  const subtreeErr = valRows.reduce((s, r, i) => s + (predictTree(node, r) !== valLabels[i] ? 1 : 0), 0);
  const leafErr = valLabels.reduce((s, l) => s + (l !== node.majority ? 1 : 0), 0);
  if (leafErr <= subtreeErr) {
    return { leaf: true, prediction: node.majority, samples: node.samples, classCounts: node.classCounts };
  }
  return node;
}
function computeFeatureImportance(node, importance) {
  if (node.leaf) return;
  importance[node.featureIdx] = (importance[node.featureIdx] || 0) + node.gain * node.samples;
  Object.values(node.children).forEach((c) => computeFeatureImportance(c, importance));
}
function printTree(node, featureHeaders, indent) {
  indent = indent || "";
  if (node.leaf) {
    console.log(\`\${indent}-> Predict: \${node.prediction}  (n=\${node.samples})\`);
    return;
  }
  const fname = featureHeaders[node.featureIdx];
  if (node.type === "numeric") {
    console.log(\`\${indent}[\${fname} <= \${node.threshold.toFixed(3)}?]  (gain=\${node.gain.toFixed(4)}, n=\${node.samples})\`);
    console.log(\`\${indent}|-- Yes:\`); printTree(node.children.le, featureHeaders, indent + "|   ");
    console.log(\`\${indent}\`+"\`-- No:"); printTree(node.children.gt, featureHeaders, indent + "    ");
  } else {
    console.log(\`\${indent}[\${fname}]  (gain=\${node.gain.toFixed(4)}, n=\${node.samples})\`);
    const keys = Object.keys(node.children);
    keys.forEach((k, i) => {
      const last = i === keys.length - 1;
      console.log(\`\${indent}\${last ? "\`" : "|"}-- = \${k}:\`);
      printTree(node.children[k], featureHeaders, indent + (last ? "    " : "|   "));
    });
  }
}
`.trim();

// Random-Forest-specific tree builder — deliberately separate from TREE_HELPERS above rather
// than unified with it: this one needs two things Decision Tree never does (random feature
// subsetting per split for bagging's decorrelation effect, and a regression mode via variance
// reduction instead of entropy), and keeping it standalone means Decision Tree's already-verified
// ID3/C4.5 path (gain ratio, missing-value handling, pruning) can't regress from RF-only changes.
const FOREST_HELPERS = `
// ── Random Forest building blocks (bagging + random feature subsets per split) ──
function classCounts(labels) {
  const counts = {};
  for (const l of labels) counts[l] = (counts[l] || 0) + 1;
  return counts;
}
function entropyOf(labels) {
  const counts = classCounts(labels);
  const n = labels.length;
  let h = 0;
  for (const c of Object.values(counts)) {
    const p = c / n;
    if (p > 0) h -= p * Math.log2(p);
  }
  return h;
}
function giniOf(labels) {
  const counts = classCounts(labels);
  const n = labels.length;
  let sumSq = 0;
  for (const c of Object.values(counts)) {
    const p = c / n;
    sumSq += p * p;
  }
  return 1 - sumSq;
}
function majorityClass(labels) {
  const counts = classCounts(labels);
  let best = null, bestCount = -1;
  for (const cls of Object.keys(counts)) if (counts[cls] > bestCount) { best = cls; bestCount = counts[cls]; }
  return best;
}
function rfVariance(values) {
  if (values.length === 0) return 0;
  const mean = values.reduce((s, v) => s + v, 0) / values.length;
  return values.reduce((s, v) => s + (v - mean) ** 2, 0) / values.length;
}
function rfMean(values) { return values.length ? values.reduce((s, v) => s + v, 0) / values.length : 0; }
// Regression trees always split on variance reduction regardless of the criterion setting,
// Gini/entropy are class-impurity measures and don't apply to a continuous target.
function rfImpurity(labels, mode, criterion) {
  if (mode === "regression") return rfVariance(labels);
  return criterion === "gini" ? giniOf(labels) : entropyOf(labels);
}
function rfLeafValue(labels, mode) { return mode === "regression" ? rfMean(labels) : majorityClass(labels); }
function rfBootstrapSample(n) {
  const idxs = [];
  const inBag = new Set();
  for (let i = 0; i < n; i++) { const s = Math.floor(__rand() * n); idxs.push(s); inBag.add(s); }
  const oobIdxs = [];
  for (let i = 0; i < n; i++) if (!inBag.has(i)) oobIdxs.push(i);
  return { idxs, oobIdxs };
}
function rfSampleFeatures(pool, k) {
  const arr = [...pool];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(__rand() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr.slice(0, Math.min(k, arr.length));
}
function rfEvalCategoricalSplit(rows, labels, fIdx, mode, criterion) {
  const idxs = [];
  for (let i = 0; i < rows.length; i++) if (rows[i][fIdx] !== null) idxs.push(i);
  if (idxs.length === 0) return null;
  const groups = {};
  for (const i of idxs) { const v = rows[i][fIdx]; (groups[v] = groups[v] || []).push(i); }
  if (Object.keys(groups).length < 2) return null;
  const n = idxs.length;
  const parentImp = rfImpurity(idxs.map((i) => labels[i]), mode, criterion);
  let weighted = 0;
  for (const g of Object.values(groups)) weighted += (g.length / n) * rfImpurity(g.map((i) => labels[i]), mode, criterion);
  return { score: (parentImp - weighted) * (n / rows.length), groups, type: "categorical", featureIdx: fIdx };
}
function rfEvalNumericSplit(rows, labels, fIdx, mode, criterion) {
  const idxs = [];
  for (let i = 0; i < rows.length; i++) if (rows[i][fIdx] !== null) idxs.push(i);
  if (idxs.length < 2) return null;
  const sorted = [...idxs].sort((a, b) => rows[a][fIdx] - rows[b][fIdx]);
  const parentImp = rfImpurity(sorted.map((i) => labels[i]), mode, criterion);
  const n = sorted.length;
  let best = null;
  for (let i = 0; i < sorted.length - 1; i++) {
    const a = rows[sorted[i]][fIdx], b = rows[sorted[i + 1]][fIdx];
    if (a === b) continue;
    const threshold = (a + b) / 2;
    const leIdxs = sorted.filter((idx) => rows[idx][fIdx] <= threshold);
    const gtIdxs = sorted.filter((idx) => rows[idx][fIdx] > threshold);
    if (leIdxs.length === 0 || gtIdxs.length === 0) continue;
    const pLe = leIdxs.length / n, pGt = gtIdxs.length / n;
    const weighted = pLe * rfImpurity(leIdxs.map((idx) => labels[idx]), mode, criterion) + pGt * rfImpurity(gtIdxs.map((idx) => labels[idx]), mode, criterion);
    const gain = parentImp - weighted;
    if (!best || gain > best.score) best = { score: gain, threshold, leIdxs, gtIdxs };
  }
  if (!best) return null;
  best.score *= n / rows.length;
  return { ...best, type: "numeric", featureIdx: fIdx };
}
function rfBuildTree(rows, labels, featureIdxPool, depth, opts) {
  const leafVal = rfLeafValue(labels, opts.mode);
  // Every node remembers what its rows looked like (class counts, or their mean for a number), so a saved forest can give a share per class at a
  // leaf and explain its predictions without the training rows.
  const stats = opts.mode === "regression" ? { value: rfMean(labels) } : { classCounts: classCounts(labels) };
  if (
    labels.length === 0 ||
    rfImpurity(labels, opts.mode, opts.criterion) <= 1e-12 ||
    depth >= opts.maxDepth ||
    labels.length < opts.minSamplesSplit ||
    featureIdxPool.length === 0
  ) {
    return { leaf: true, prediction: leafVal, samples: labels.length, ...stats };
  }
  const candidatePool = rfSampleFeatures(featureIdxPool, opts.maxFeatures);
  let best = null;
  for (const fIdx of candidatePool) {
    const candidate = opts.featureIsNumeric[fIdx]
      ? rfEvalNumericSplit(rows, labels, fIdx, opts.mode, opts.criterion)
      : rfEvalCategoricalSplit(rows, labels, fIdx, opts.mode, opts.criterion);
    if (candidate && (!best || candidate.score > best.score)) best = candidate;
  }
  if (!best || best.score <= 1e-12) return { leaf: true, prediction: leafVal, samples: labels.length, ...stats };
  if (best.type === "numeric") {
    const leRows = best.leIdxs.map((i) => rows[i]), leLabels = best.leIdxs.map((i) => labels[i]);
    const gtRows = best.gtIdxs.map((i) => rows[i]), gtLabels = best.gtIdxs.map((i) => labels[i]);
    return {
      leaf: false, type: "numeric", featureIdx: best.featureIdx, threshold: best.threshold, gain: best.score, samples: labels.length, ...stats,
      children: {
        le: rfBuildTree(leRows, leLabels, featureIdxPool, depth + 1, opts),
        gt: rfBuildTree(gtRows, gtLabels, featureIdxPool, depth + 1, opts),
      },
    };
  }
  const nextPool = featureIdxPool.filter((i) => i !== best.featureIdx);
  const children = {};
  for (const [value, groupIdxs] of Object.entries(best.groups)) {
    children[value] = rfBuildTree(groupIdxs.map((i) => rows[i]), groupIdxs.map((i) => labels[i]), nextPool, depth + 1, opts);
  }
  return { leaf: false, type: "categorical", featureIdx: best.featureIdx, gain: best.score, samples: labels.length, ...stats, children };
}
function rfLargestChild(children) {
  let bestChild = null, bestSize = -1;
  for (const c of Object.values(children)) if (c.samples > bestSize) { bestSize = c.samples; bestChild = c; }
  return bestChild;
}
function rfPredictTree(node, row) {
  if (node.leaf) return node.prediction;
  const v = row[node.featureIdx];
  if (v === null) return rfPredictTree(rfLargestChild(node.children), row);
  if (node.type === "numeric") return rfPredictTree(v <= node.threshold ? node.children.le : node.children.gt, row);
  const child = node.children[v] || rfLargestChild(node.children);
  return rfPredictTree(child, row);
}
function rfComputeFeatureImportance(node, importance) {
  if (node.leaf) return;
  importance[node.featureIdx] = (importance[node.featureIdx] || 0) + node.gain * node.samples;
  Object.values(node.children).forEach((c) => rfComputeFeatureImportance(c, importance));
}
`.trim();

// AdaBoost.M1 building blocks — binary classification only (matches this codebase's existing
// binary-only Logistic Regression, and is the standard textbook formulation). A "stump" is a
// depth-1 decision tree evaluated by WEIGHTED misclassification error directly (not entropy —
// that's the actual AdaBoost algorithm: each weak learner only needs to beat chance on the
// current example weights, so exhaustively trying every threshold/category + both polarities and
// keeping the lowest-weighted-error one is both correct and simpler than an entropy split here).
const ADABOOST_HELPERS = `
// ── AdaBoost.M1 building blocks (weighted decision stumps) ──
function fitStump(rows, y, weights, featureIdxPool, featureIsNumeric) {
  let best = null;
  for (const fIdx of featureIdxPool) {
    if (featureIsNumeric[fIdx]) {
      const values = Array.from(new Set(rows.map((r) => r[fIdx]).filter((v) => v !== null))).sort((a, b) => a - b);
      for (let i = 0; i < values.length - 1; i++) {
        const threshold = (values[i] + values[i + 1]) / 2;
        for (const polarity of [1, -1]) {
          let err = 0;
          for (let r = 0; r < rows.length; r++) {
            const v = rows[r][fIdx];
            if (v === null) continue;
            const pred = (v <= threshold ? 1 : -1) * polarity;
            if (pred !== y[r]) err += weights[r];
          }
          if (!best || err < best.err) best = { err, type: "numeric", featureIdx: fIdx, threshold, polarity };
        }
      }
    } else {
      const cats = Array.from(new Set(rows.map((r) => r[fIdx]).filter((v) => v !== null)));
      for (const cat of cats) {
        for (const polarity of [1, -1]) {
          let err = 0;
          for (let r = 0; r < rows.length; r++) {
            const v = rows[r][fIdx];
            if (v === null) continue;
            const pred = (v === cat ? 1 : -1) * polarity;
            if (pred !== y[r]) err += weights[r];
          }
          if (!best || err < best.err) best = { err, type: "categorical", featureIdx: fIdx, category: cat, polarity };
        }
      }
    }
  }
  return best;
}
function stumpPredict(stump, row) {
  const v = row[stump.featureIdx];
  if (v === null) return 0; // missing value, abstain, contributes nothing to the weighted vote
  if (stump.type === "numeric") return (v <= stump.threshold ? 1 : -1) * stump.polarity;
  return (v === stump.category ? 1 : -1) * stump.polarity;
}
`.trim();

// K-Nearest Neighbors — a lazy learner, so there's no "fit" step: prediction just scans the
// full training set at query time. Distance uses HEOM (Heterogeneous Euclidean-Overlap Metric):
// numeric features contribute a scaled/absolute difference, categorical features contribute a
// 0/1 mismatch term, so KNN still works on mixed feature types instead of requiring everything
// pre-encoded to numbers.
const KNN_HELPERS = `
// ── K-Nearest Neighbors building blocks (HEOM distance + majority/weighted vote) ──
// euclidean/manhattan are just Minkowski distance with p fixed to 2/1; "minkowski" passes the
// user's own p. Categorical features still contribute a 0/1 HEOM mismatch term regardless of p
// (0^p = 0, 1^p = 1, so the term is p-invariant). Cosine is handled separately since it isn't a
// Minkowski distance, categorical match/mismatch is folded into the dot product as a (1,1) vs
// (1,0) indicator pair, consistent with HEOM's existing "mismatch term" convention above.
function knnDistance(a, b, featureIsNumeric, metric, p) {
  if (metric === "cosine") {
    let dot = 0, normA = 0, normB = 0;
    for (let j = 0; j < a.length; j++) {
      const av = a[j], bv = b[j];
      if (av === null || bv === null) continue;
      if (featureIsNumeric[j]) {
        dot += av * bv; normA += av * av; normB += bv * bv;
      } else {
        // Symmetric match indicator: a matching category contributes a unit vector aligned in
        // both a and b (dot += 1); a mismatch contributes orthogonal unit vectors (norms grow,
        // dot doesn't), keeps knnDistance(a, b) === knnDistance(b, a).
        normA += 1; normB += 1;
        if (av === bv) dot += 1;
      }
    }
    if (normA === 0 || normB === 0) return 1;
    return 1 - dot / (Math.sqrt(normA) * Math.sqrt(normB));
  }
  const power = metric === "manhattan" ? 1 : metric === "minkowski" ? Math.max(1, p || 2) : 2;
  let sum = 0;
  for (let j = 0; j < a.length; j++) {
    const av = a[j], bv = b[j];
    if (av === null || bv === null) { sum += 1; continue; } // missing value -> max mismatch contribution
    if (featureIsNumeric[j]) {
      sum += Math.abs(av - bv) ** power;
    } else {
      sum += av === bv ? 0 : 1;
    }
  }
  return sum ** (1 / power);
}
function knnPredict(query, X_train, y_train, featureIsNumeric, k, metric, weighting, p) {
  const dists = X_train.map((row, i) => ({ d: knnDistance(query, row, featureIsNumeric, metric, p), label: y_train[i] }));
  dists.sort((a, b) => a.d - b.d);
  const neighbors = dists.slice(0, Math.min(k, dists.length));
  const votes = {};
  for (const n of neighbors) {
    const w = weighting === "distance" ? 1 / (n.d + 1e-9) : 1;
    votes[n.label] = (votes[n.label] || 0) + w;
  }
  let bestClass = null, bestVote = -1;
  for (const cls of Object.keys(votes)) if (votes[cls] > bestVote) { bestVote = votes[cls]; bestClass = cls; }
  return bestClass;
}
`.trim();

// K-Means (Lloyd's algorithm) building blocks — K-Means++ or random initialization, empty-cluster
// reseeding (a cluster that loses all its points gets reseeded to a random data point rather than
// producing a NaN centroid), multiple restarts keeping the lowest-inertia result.
const KMEANS_HELPERS = `
// ── K-Means building blocks (Lloyd's algorithm) ──
function kmeansDist2(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) { const d = a[i] - b[i]; s += d * d; }
  return s;
}
function kmeansInitRandom(X, k) {
  const idxs = X.map((_, i) => i);
  for (let i = idxs.length - 1; i > 0; i--) {
    const j = Math.floor(__rand() * (i + 1));
    [idxs[i], idxs[j]] = [idxs[j], idxs[i]];
  }
  return idxs.slice(0, k).map((i) => [...X[i]]);
}
function kmeansInitPlusPlus(X, k) {
  const centroids = [[...X[Math.floor(__rand() * X.length)]]];
  while (centroids.length < k) {
    const dists = X.map((x) => Math.min(...centroids.map((c) => kmeansDist2(x, c))));
    const total = dists.reduce((s, d) => s + d, 0);
    if (total <= 0) {
      centroids.push([...X[Math.floor(__rand() * X.length)]]);
      continue;
    }
    let r = __rand() * total;
    let chosen = dists.length - 1;
    for (let i = 0; i < dists.length; i++) {
      r -= dists[i];
      if (r <= 0) { chosen = i; break; }
    }
    centroids.push([...X[chosen]]);
  }
  return centroids;
}
function runKMeans(X, k, initMethod, maxIterations) {
  let centroids = initMethod === "random" ? kmeansInitRandom(X, k) : kmeansInitPlusPlus(X, k);
  let assignments = new Array(X.length).fill(-1);
  let iterations = 0;
  for (let iter = 0; iter < maxIterations; iter++) {
    iterations = iter + 1;
    const newAssignments = X.map((x) => {
      let best = 0, bestDist = Infinity;
      for (let c = 0; c < centroids.length; c++) {
        const d = kmeansDist2(x, centroids[c]);
        if (d < bestDist) { bestDist = d; best = c; }
      }
      return best;
    });
    let changed = false;
    for (let i = 0; i < newAssignments.length; i++) if (newAssignments[i] !== assignments[i]) { changed = true; break; }
    assignments = newAssignments;
    if (!changed) break;
    const dims = X[0].length;
    const sums = Array.from({ length: k }, () => new Array(dims).fill(0));
    const counts = new Array(k).fill(0);
    for (let i = 0; i < X.length; i++) {
      counts[assignments[i]]++;
      for (let d = 0; d < dims; d++) sums[assignments[i]][d] += X[i][d];
    }
    centroids = centroids.map((_, c) =>
      counts[c] > 0 ? sums[c].map((s) => s / counts[c]) : [...X[Math.floor(__rand() * X.length)]],
    );
  }
  const counts = new Array(k).fill(0);
  let inertia = 0;
  for (let i = 0; i < X.length; i++) {
    counts[assignments[i]]++;
    inertia += kmeansDist2(X[i], centroids[assignments[i]]);
  }
  return { centroids, assignments, counts, inertia, iterations };
}
`.trim();

// Naive Bayes building blocks — all three variants compute in LOG-SPACE (summing log-likelihoods
// rather than multiplying raw probabilities) since multiplying many small probabilities together
// underflows to 0 in floating point well before you run out of features; this is the standard
// practical fix and is what the labs' "log-space" requirement is asking for. Laplace smoothing
// (the ALPHA parameter) keeps a never-seen feature/class combination from producing log(0) = -Infinity.
const NAIVE_BAYES_HELPERS = `
// ── Naive Bayes building blocks (log-space likelihoods, Laplace smoothing) ──
function nbRowsForClass(X, y, cls) {
  const idxs = [];
  for (let i = 0; i < y.length; i++) if (y[i] === cls) idxs.push(i);
  return idxs.map((i) => X[i]);
}
function nbFitGaussian(X, y, classes) {
  const dims = X[0].length;
  return classes.map((c) => {
    const rows = nbRowsForClass(X, y, c);
    const means = new Array(dims).fill(0);
    const vars = new Array(dims).fill(0);
    for (let j = 0; j < dims; j++) {
      const vals = rows.map((r) => r[j]);
      const mean = vals.reduce((s, v) => s + v, 0) / vals.length;
      const variance = vals.reduce((s, v) => s + (v - mean) ** 2, 0) / vals.length;
      means[j] = mean;
      vars[j] = Math.max(variance, 1e-9); // floor to avoid divide-by-zero on a constant column
    }
    return { class: c, prior: rows.length / X.length, means, vars };
  });
}
function nbLogGaussianPdf(x, mean, variance) {
  return -0.5 * Math.log(2 * Math.PI * variance) - (x - mean) ** 2 / (2 * variance);
}
function nbPredictGaussian(row, params) {
  let best = null, bestScore = -Infinity;
  for (const p of params) {
    let score = Math.log(p.prior);
    for (let j = 0; j < row.length; j++) score += nbLogGaussianPdf(row[j], p.means[j], p.vars[j]);
    if (score > bestScore) { bestScore = score; best = p.class; }
  }
  return best;
}
function nbFitBernoulli(X, y, classes, alpha) {
  const dims = X[0].length;
  return classes.map((c) => {
    const rows = nbRowsForClass(X, y, c);
    const theta = new Array(dims).fill(0);
    for (let j = 0; j < dims; j++) {
      const ones = rows.reduce((s, r) => s + (r[j] > 0 ? 1 : 0), 0);
      theta[j] = (ones + alpha) / (rows.length + 2 * alpha);
    }
    return { class: c, prior: rows.length / X.length, theta };
  });
}
function nbPredictBernoulli(row, params) {
  let best = null, bestScore = -Infinity;
  for (const p of params) {
    let score = Math.log(p.prior);
    for (let j = 0; j < row.length; j++) {
      const xj = row[j] > 0 ? 1 : 0;
      score += xj === 1 ? Math.log(p.theta[j]) : Math.log(1 - p.theta[j]);
    }
    if (score > bestScore) { bestScore = score; best = p.class; }
  }
  return best;
}
function nbFitMultinomial(X, y, classes, alpha) {
  const dims = X[0].length;
  return classes.map((c) => {
    const rows = nbRowsForClass(X, y, c);
    const featureSums = new Array(dims).fill(0);
    let total = 0;
    for (const r of rows) {
      for (let j = 0; j < dims; j++) {
        const v = Math.max(0, r[j]);
        featureSums[j] += v;
        total += v;
      }
    }
    const theta = featureSums.map((s) => (s + alpha) / (total + alpha * dims));
    return { class: c, prior: rows.length / X.length, theta };
  });
}
function nbPredictMultinomial(row, params) {
  let best = null, bestScore = -Infinity;
  for (const p of params) {
    let score = Math.log(p.prior);
    for (let j = 0; j < row.length; j++) score += Math.max(0, row[j]) * Math.log(p.theta[j]);
    if (score > bestScore) { bestScore = score; best = p.class; }
  }
  return best;
}
`.trim();

// Density estimation building blocks — Gaussian fit (parametric, assumes feature independence:
// one 1-D Gaussian per feature, multiplied together) or Parzen window (non-parametric Gaussian
// KDE). Both work in LOG-space for the same underflow reason as Naive Bayes above; the Parzen
// case additionally needs the log-sum-exp trick since it's summing N kernel terms (not just
// multiplying independent factors), and a plain sum of exp(logTerm) would underflow for any
// query point far from the training data — log-sum-exp keeps that numerically stable.
const DENSITY_HELPERS = `
// ── Density estimation building blocks (Gaussian fit / Parzen window, log-space) ──
function densityMean(values) { return values.reduce((s, v) => s + v, 0) / values.length; }
function densityVariance(values, mean) { return values.reduce((s, v) => s + (v - mean) ** 2, 0) / values.length; }
function fitGaussianDensity(X) {
  const dims = X[0].length;
  const means = new Array(dims).fill(0);
  const vars = new Array(dims).fill(0);
  for (let j = 0; j < dims; j++) {
    const vals = X.map((r) => r[j]);
    const mean = densityMean(vals);
    means[j] = mean;
    vars[j] = Math.max(densityVariance(vals, mean), 1e-9);
  }
  return { means, vars };
}
function gaussianLogPdf(x, mean, variance) {
  return -0.5 * Math.log(2 * Math.PI * variance) - (x - mean) ** 2 / (2 * variance);
}
function gaussianLogDensity(row, params) {
  let logP = 0;
  for (let j = 0; j < row.length; j++) logP += gaussianLogPdf(row[j], params.means[j], params.vars[j]);
  return logP;
}
function gaussianKernelLog(u) { return -0.5 * Math.log(2 * Math.PI) - 0.5 * u * u; }
function parzenLogDensity(row, X, bandwidth) {
  const dims = row.length;
  const logTerms = X.map((xi) => {
    let s = 0;
    for (let j = 0; j < dims; j++) s += gaussianKernelLog((row[j] - xi[j]) / bandwidth);
    return s;
  });
  const maxLog = Math.max(...logTerms);
  const sumExp = logTerms.reduce((s, l) => s + Math.exp(l - maxLog), 0);
  return maxLog + Math.log(sumExp) - Math.log(X.length) - dims * Math.log(bandwidth);
}
`.trim();

// Shared linear-algebra helpers emitted into every regression-family script — plain-JS,
// dependency-free, small enough to read top to bottom in the generated code (the labs' whole
// point is that students can follow the math, not just call a black-box .fit()).
const LINALG_HELPERS = `
// ── Linear algebra helpers (plain JS. No tensor ops needed at this scale) ──
function addBiasColumn(X) { return X.map((row) => [1, ...row]); }
function matTranspose(A) { return A[0].map((_, j) => A.map((row) => row[j])); }
function matMul(A, B) {
  const Bt = matTranspose(B);
  return A.map((row) => Bt.map((col) => row.reduce((s, v, k) => s + v * col[k], 0)));
}
function matVec(A, v) { return A.map((row) => row.reduce((s, x, i) => s + x * v[i], 0)); }
// Gauss-Jordan elimination with partial pivoting, solves A·x = b for x.
function solveLinearSystem(A, b) {
  const n = A.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(M[r][col]) > Math.abs(M[pivot][col])) pivot = r;
    [M[col], M[pivot]] = [M[pivot], M[col]];
    const pv = M[col][col];
    if (Math.abs(pv) < 1e-12) continue; // singular / collinear feature, leave this coefficient at 0
    for (let k = col; k <= n; k++) M[col][k] /= pv;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = M[r][col];
      for (let k = col; k <= n; k++) M[r][k] -= factor * M[col][k];
    }
  }
  return M.map((row) => row[n]);
}
`.trim();

const METRICS_HELPERS = `
// ── Regression metrics ──
function regressionMetrics(yTrue, yPred) {
  const n = yTrue.length;
  const mean = yTrue.reduce((s, v) => s + v, 0) / n;
  const mae = yTrue.reduce((s, v, i) => s + Math.abs(v - yPred[i]), 0) / n;
  const mse = yTrue.reduce((s, v, i) => s + (v - yPred[i]) ** 2, 0) / n;
  const rmse = Math.sqrt(mse);
  const ssRes = yTrue.reduce((s, v, i) => s + (v - yPred[i]) ** 2, 0);
  const ssTot = yTrue.reduce((s, v) => s + (v - mean) ** 2, 0);
  const r2 = ssTot > 0 ? 1 - ssRes / ssTot : 0;
  return { mae, mse, rmse, r2 };
}
`.trim();

function buildLinearRegressionCode(node: BuilderNodeData, dataset: DatasetLike): string {
  const method = node.config.method === "gradient_descent" ? "gradient_descent" : "normal_equation";
  const lr = Number(node.config.learningRate) || 0.05;
  const iterations = Math.max(1, Math.floor(Number(node.config.iterations) || 500));

  const lines: string[] = [];
  lines.push("// ─── Linear Regression (from scratch) ────────────────────────────────────────");
  lines.push("// Auto-generated by Model Builder. Edit the graph in Model Builder to regenerate.");
  lines.push(`// Dataset: ${dataset.name}`);
  lines.push("");
  lines.push(...datasetPrelude(dataset, true));
  lines.push(LINALG_HELPERS);
  lines.push("");
  lines.push(METRICS_HELPERS);
  lines.push("");

  if (method === "normal_equation") {
    lines.push("// ── Closed-form fit: β = (XᵀX)⁻¹Xᵀy ──");
    lines.push("const Xb = addBiasColumn(X_train);");
    lines.push("const XtX = matMul(matTranspose(Xb), Xb);");
    lines.push("const Xty = matVec(matTranspose(Xb), y_train);");
    lines.push("const beta = solveLinearSystem(XtX, Xty);");
    lines.push("const intercept = beta[0];");
    lines.push("const coefficients = beta.slice(1);");
  } else {
    lines.push("// ── Gradient descent fit ──");
    lines.push(`const LEARNING_RATE = ${lr};`);
    lines.push(`const ITERATIONS = ${iterations};`);
    lines.push("let intercept = 0;");
    lines.push("let coefficients = new Array(featureHeaders.length).fill(0);");
    lines.push("const lossHistory = [];");
    lines.push("const m = X_train.length;");
    lines.push("for (let iter = 0; iter < ITERATIONS; iter++) {");
    lines.push("  const preds = X_train.map((row) => intercept + row.reduce((s, x, j) => s + x * coefficients[j], 0));");
    lines.push("  const errors = preds.map((p, i) => p - y_train[i]);");
    lines.push("  const loss = errors.reduce((s, e) => s + e * e, 0) / (2 * m);");
    lines.push("  lossHistory.push(loss);");
    lines.push("  const gradIntercept = errors.reduce((s, e) => s + e, 0) / m;");
    lines.push("  const gradCoefficients = coefficients.map((_, j) =>");
    lines.push("    errors.reduce((s, e, i) => s + e * X_train[i][j], 0) / m,");
    lines.push("  );");
    lines.push("  intercept -= LEARNING_RATE * gradIntercept;");
    lines.push("  coefficients = coefficients.map((c, j) => c - LEARNING_RATE * gradCoefficients[j]);");
    lines.push("  if (iter % Math.max(1, Math.floor(ITERATIONS / 10)) === 0 || iter === ITERATIONS - 1) {");
    lines.push('    console.log(`Iteration ${iter + 1}/${ITERATIONS}: MSE loss=${(loss * 2).toFixed(4)}`);');
    lines.push("  }");
    lines.push("}");
  }

  lines.push("");
  lines.push("console.log('');");
  lines.push('console.log("── Model ──");');
  lines.push('console.log(`Intercept: ${intercept.toFixed(4)}`);');
  lines.push("featureHeaders.forEach((h, j) => {");
  lines.push('  console.log(`Slope (${h}): ${coefficients[j].toFixed(4)}`);');
  lines.push("});");
  lines.push("");
  lines.push("const predict = (row) => intercept + row.reduce((s, x, j) => s + x * coefficients[j], 0);");
  lines.push("const y_pred = X_test.map(predict);");
  lines.push("");
  lines.push('console.log("");');
  lines.push('console.log("── Actual vs Predicted (first 10 test rows) ──");');
  lines.push("y_test.slice(0, 10).forEach((actual, i) => {");
  lines.push('  console.log(`Actual: ${actual.toFixed(2)}  Predicted: ${y_pred[i].toFixed(2)}  Residual: ${(actual - y_pred[i]).toFixed(2)}`);');
  lines.push("});");
  lines.push("");
  lines.push("const metrics = regressionMetrics(y_test, y_pred);");
  lines.push('console.log("");');
  lines.push('console.log("── Test-set Metrics ──");');
  lines.push('console.log(`MAE:  ${metrics.mae.toFixed(4)}`);');
  lines.push('console.log(`MSE:  ${metrics.mse.toFixed(4)}`);');
  lines.push('console.log(`RMSE: ${metrics.rmse.toFixed(4)}`);');
  lines.push('console.log(`R²:   ${metrics.r2.toFixed(4)}`);');
  lines.push("");
  lines.push("dlway.reportMetrics({");
  lines.push('  kind: "regression",');
  lines.push('  algorithm: "linear_regression",');
  lines.push("  model: { encoding: { mode: 'numeric', headers: featureHeaders }, intercept, coefficients },");
  lines.push("  intercept,");
  lines.push("  coefficients,");
  lines.push("  featureHeaders,");
  lines.push("  metrics,");
  lines.push("  actual: y_test,");
  lines.push("  predicted: y_pred,");
  lines.push(method === "gradient_descent" ? "  lossHistory," : "  lossHistory: null,");
  lines.push("});");

  return lines.join("\n");
}

function buildLogisticRegressionCode(node: BuilderNodeData, dataset: DatasetLike): string {
  const regularization = ["l1", "l2", "elasticnet"].includes(String(node.config.regularization))
    ? String(node.config.regularization)
    : "none";
  const regStrength = Number(node.config.regStrength) || 0;
  const l1Ratio = Math.min(1, Math.max(0, Number(node.config.l1Ratio) || 0.5));
  const lr = Number(node.config.learningRate) || 0.1;
  const iterations = Math.max(1, Math.floor(Number(node.config.iterations) || 1000));
  const threshold = Math.min(0.99, Math.max(0.01, Number(node.config.threshold) || 0.5));

  const lines: string[] = [];
  lines.push("// ─── Logistic Regression (from scratch) ────────────────────────────────────────");
  lines.push("// Auto-generated by Model Builder. Edit the graph in Model Builder to regenerate.");
  lines.push(`// Dataset: ${dataset.name}`);
  lines.push("");
  lines.push(...datasetPrelude(dataset, false));
  lines.push("// Binary target (2 distinct values) trains a single classifier, matching the labs'");
  lines.push('// "binary values" requirement. 3+ distinct values automatically switch to training one');
  lines.push("// binary classifier per class (one-vs-rest) and predicting via argmax, see below.");
  lines.push("const classes = Array.from(new Set(y_train));");
  lines.push("if (classes.length < 2) {");
  lines.push('  console.error("Logistic Regression needs a target column with at least 2 distinct values in the training split.");');
  lines.push("}");
  lines.push('console.log(`Classes: ${classes.join(", ")}`);');
  lines.push("");
  lines.push("const sigmoid = (z) => 1 / (1 + Math.exp(-z));");
  lines.push("");
  lines.push("function costFunction(X, y, intercept, weights, lambda, l1Ratio, regType) {");
  lines.push("  const m = X.length;");
  lines.push("  let cost = 0;");
  lines.push("  for (let i = 0; i < m; i++) {");
  lines.push("    const z = intercept + X[i].reduce((s, x, j) => s + x * weights[j], 0);");
  lines.push("    const h = sigmoid(z);");
  lines.push("    const hClamped = Math.min(1 - 1e-12, Math.max(1e-12, h));");
  lines.push("    cost += -(y[i] * Math.log(hClamped) + (1 - y[i]) * Math.log(1 - hClamped));");
  lines.push("  }");
  lines.push("  cost /= m;");
  lines.push('  if (regType === "l2") cost += (lambda / (2 * m)) * weights.reduce((s, w) => s + w * w, 0);');
  lines.push('  else if (regType === "l1") cost += (lambda / m) * weights.reduce((s, w) => s + Math.abs(w), 0);');
  lines.push('  else if (regType === "elasticnet") {');
  lines.push("    const l2Part = weights.reduce((s, w) => s + w * w, 0);");
  lines.push("    const l1Part = weights.reduce((s, w) => s + Math.abs(w), 0);");
  lines.push("    cost += (lambda / m) * (l1Ratio * l1Part + ((1 - l1Ratio) / 2) * l2Part);");
  lines.push("  }");
  lines.push("  return cost;");
  lines.push("}");
  lines.push("// One gradient-descent step of L1/L2/ElasticNet-regularized logistic regression against a");
  lines.push("// binary 0/1 label vector, shared by the 2-class path and each one-vs-rest classifier below.");
  lines.push("function trainBinaryLogReg(yBinary) {");
  lines.push("  let intercept = 0;");
  lines.push("  let weights = new Array(featureHeaders.length).fill(0);");
  lines.push("  const trainLossHistory = [];");
  lines.push("  const valLossHistory = [];");
  lines.push("  const m = X_train.length;");
  lines.push("  const yTestBinary = yBinary.test;");
  lines.push("  for (let iter = 0; iter < ITERATIONS; iter++) {");
  lines.push("    const preds = X_train.map((row) => sigmoid(intercept + row.reduce((s, x, j) => s + x * weights[j], 0)));");
  lines.push("    const errors = preds.map((p, i) => p - yBinary.train[i]);");
  lines.push("    const gradIntercept = errors.reduce((s, e) => s + e, 0) / m;");
  lines.push("    const gradWeights = weights.map((w, j) => {");
  lines.push("      let grad = errors.reduce((s, e, i) => s + e * X_train[i][j], 0) / m;");
  lines.push('      if (REGULARIZATION === "l2") grad += (LAMBDA / m) * w;');
  lines.push('      else if (REGULARIZATION === "l1") grad += (LAMBDA / m) * Math.sign(w);');
  lines.push('      else if (REGULARIZATION === "elasticnet") grad += (LAMBDA / m) * (L1_RATIO * Math.sign(w) + (1 - L1_RATIO) * w);');
  lines.push("      return grad;");
  lines.push("    });");
  lines.push("    intercept -= LEARNING_RATE * gradIntercept;");
  lines.push("    weights = weights.map((w, j) => w - LEARNING_RATE * gradWeights[j]);");
  lines.push("    const trainCost = costFunction(X_train, yBinary.train, intercept, weights, LAMBDA, L1_RATIO, REGULARIZATION);");
  lines.push("    const valCost = X_test.length ? costFunction(X_test, yTestBinary, intercept, weights, LAMBDA, L1_RATIO, REGULARIZATION) : trainCost;");
  lines.push("    trainLossHistory.push(trainCost);");
  lines.push("    valLossHistory.push(valCost);");
  lines.push("    if (iter % Math.max(1, Math.floor(ITERATIONS / 10)) === 0 || iter === ITERATIONS - 1) {");
  lines.push('      console.log(`  Epoch ${iter + 1}/${ITERATIONS}: train_loss=${trainCost.toFixed(4)} val_loss=${valCost.toFixed(4)}`);');
  lines.push("    }");
  lines.push("  }");
  lines.push("  return { intercept, weights, trainLossHistory, valLossHistory };");
  lines.push("}");
  lines.push("");
  lines.push(MULTICLASS_METRICS_HELPERS);
  lines.push("");
  lines.push(`const REGULARIZATION = ${JSON.stringify(regularization)};`);
  lines.push(`const LAMBDA = ${regStrength};`);
  lines.push(`const L1_RATIO = ${l1Ratio};`);
  lines.push(`const LEARNING_RATE = ${lr};`);
  lines.push(`const ITERATIONS = ${iterations};`);
  lines.push(`const THRESHOLD = ${threshold};`);
  lines.push("");
  lines.push("if (classes.length <= 2) {");
  lines.push("  // ─── Binary classification: class 0 (first seen) vs. class 1 ─────────────────────");
  lines.push("  const yTrainBinary = y_train.map((v) => (v === classes[1] ? 1 : 0));");
  lines.push("  const yTestBinary = y_test.map((v) => (v === classes[1] ? 1 : 0));");
  lines.push('  console.log(`Class 0 = "${classes[0]}", Class 1 = "${classes[1]}" (order = first-seen in the training split)`);');
  lines.push("");
  lines.push('  console.log("── Before training ──");');
  lines.push('  console.log(`Training cost: ${costFunction(X_train, yTrainBinary, 0, new Array(featureHeaders.length).fill(0), LAMBDA, L1_RATIO, REGULARIZATION).toFixed(4)}`);');
  lines.push("");
  lines.push("  const { intercept, weights, trainLossHistory, valLossHistory } = trainBinaryLogReg({ train: yTrainBinary, test: yTestBinary });");
  lines.push("");
  lines.push('  console.log("");');
  lines.push('  console.log("── After training ──");');
  lines.push('  console.log(`Weights: [${weights.map((w) => w.toFixed(3)).join(", ")}], Intercept: ${intercept.toFixed(3)}`);');
  lines.push("");
  lines.push("  function predictProba(row) { return sigmoid(intercept + row.reduce((s, x, j) => s + x * weights[j], 0)); }");
  lines.push("  function predictClass(row) { return predictProba(row) >= THRESHOLD ? 1 : 0; }");
  lines.push("");
  lines.push("  const testProba = X_test.map(predictProba);");
  lines.push("  const testPred = testProba.map((p) => (p >= THRESHOLD ? 1 : 0));");
  lines.push("");
  lines.push("  let tp = 0, tn = 0, fp = 0, fn = 0;");
  lines.push("  for (let i = 0; i < yTestBinary.length; i++) {");
  lines.push("    if (yTestBinary[i] === 1 && testPred[i] === 1) tp++;");
  lines.push("    else if (yTestBinary[i] === 0 && testPred[i] === 0) tn++;");
  lines.push("    else if (yTestBinary[i] === 0 && testPred[i] === 1) fp++;");
  lines.push("    else fn++;");
  lines.push("  }");
  lines.push("  const accuracy = (tp + tn) / Math.max(1, yTestBinary.length);");
  lines.push("  const precision = tp + fp > 0 ? tp / (tp + fp) : 0;");
  lines.push("  const recall = tp + fn > 0 ? tp / (tp + fn) : 0;");
  lines.push("  const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;");
  lines.push("");
  lines.push('  console.log("");');
  lines.push('  console.log("── Confusion Matrix (test set) ──");');
  lines.push('  console.log(`               Predicted 0   Predicted 1`);');
  lines.push('  console.log(`Actual 0       ${String(tn).padStart(11)}   ${String(fp).padStart(11)}`);');
  lines.push('  console.log(`Actual 1       ${String(fn).padStart(11)}   ${String(tp).padStart(11)}`);');
  lines.push('  console.log("");');
  lines.push('  console.log("── Test-set Metrics ──");');
  lines.push('  console.log(`Accuracy:  ${(accuracy * 100).toFixed(2)}%`);');
  lines.push('  console.log(`Precision: ${(precision * 100).toFixed(2)}%`);');
  lines.push('  console.log(`Recall:    ${(recall * 100).toFixed(2)}%`);');
  lines.push('  console.log(`F1-score:  ${(f1 * 100).toFixed(2)}%`);');
  lines.push("");
  lines.push('  console.log("");');
  lines.push('  console.log("── Sample Predictions ──");');
  lines.push("  X_test.slice(0, 3).forEach((row, i) => {");
  lines.push('    console.log(`Input: [${row.map((v) => v.toFixed(2)).join(", ")}] → P(class=${classes[1]})=${testProba[i].toFixed(3)} → Predicted: ${testPred[i] === 1 ? classes[1] : classes[0]}, Actual: ${y_test[i]}`);');
  lines.push("  });");
  lines.push("");
  lines.push("  dlway.reportMetrics({");
  lines.push('    kind: "classification",');
  lines.push('    algorithm: "logistic_regression",');
  lines.push("    model: { encoding: { mode: 'numeric', headers: featureHeaders }, classes, intercept, weights, threshold: THRESHOLD },");
  lines.push("    testPredictions: testPred.map((p) => classes[p]),");
  lines.push("    intercept,");
  lines.push("    weights,");
  lines.push("    featureHeaders,");
  lines.push("    classes,");
  lines.push("    confusionMatrix: { tp, tn, fp, fn },");
  lines.push("    metrics: { accuracy, precision, recall, f1 },");
  lines.push("    trainLossHistory,");
  lines.push("    valLossHistory,");
  lines.push("  });");
  lines.push("} else {");
  lines.push("  // ─── Multi-class (3+ values): one-vs-rest ─────────────────────────────────────────");
  lines.push("  // Train one binary classifier per class (class k vs. everything else), predict via");
  lines.push("  // argmax of P(y=k) across classes. The standard multi-class extension of binary");
  lines.push("  // logistic regression.");
  lines.push('  console.log(`Training ${classes.length} one-vs-rest binary classifiers`);');
  lines.push("  const modelsByClass = classes.map((cls) => {");
  lines.push('    console.log(`Class "${cls}" vs. rest:`);');
  lines.push("    const yTrainBinary = y_train.map((v) => (v === cls ? 1 : 0));");
  lines.push("    const yTestBinary = y_test.map((v) => (v === cls ? 1 : 0));");
  lines.push("    const model = trainBinaryLogReg({ train: yTrainBinary, test: yTestBinary });");
  lines.push("    return { cls, ...model };");
  lines.push("  });");
  lines.push("");
  lines.push("  function predictProbaByClass(row) {");
  lines.push("    return modelsByClass.map((m) => sigmoid(m.intercept + row.reduce((s, x, j) => s + x * m.weights[j], 0)));");
  lines.push("  }");
  lines.push("  function predictClassArgmax(row) {");
  lines.push("    const probs = predictProbaByClass(row);");
  lines.push("    let bestIdx = 0;");
  lines.push("    for (let i = 1; i < probs.length; i++) if (probs[i] > probs[bestIdx]) bestIdx = i;");
  lines.push("    return classes[bestIdx];");
  lines.push("  }");
  lines.push("");
  lines.push("  const y_pred_train = X_train.map(predictClassArgmax);");
  lines.push("  const y_pred = X_test.map(predictClassArgmax);");
  lines.push("  const trainResult = multiclassMetrics(y_train, y_pred_train, classes);");
  lines.push("  const result = multiclassMetrics(y_test, y_pred, classes);");
  lines.push("");
  lines.push('  console.log(""); console.log("── Confusion Matrix (test set) ──");');
  lines.push("  printConfusionMatrix(result);");
  lines.push('  console.log(""); console.log("── Test-set Metrics ──");');
  lines.push('  console.log(`Accuracy:        ${(result.accuracy * 100).toFixed(2)}%  (train: ${(trainResult.accuracy * 100).toFixed(2)}%)`);');
  lines.push('  console.log(`Macro Precision: ${(result.macroPrecision * 100).toFixed(2)}%`);');
  lines.push('  console.log(`Macro Recall:    ${(result.macroRecall * 100).toFixed(2)}%`);');
  lines.push('  console.log(`Macro F1:        ${(result.macroF1 * 100).toFixed(2)}%`);');
  lines.push('  console.log(""); console.log("── Per-class ──");');
  lines.push("  result.perClass.forEach((p) => {");
  lines.push('    console.log(`${p.class}: precision=${(p.precision * 100).toFixed(2)}% recall=${(p.recall * 100).toFixed(2)}% f1=${(p.f1 * 100).toFixed(2)}% support=${p.support}`);');
  lines.push("  });");
  lines.push("");
  lines.push('  console.log(""); console.log("── Sample Predictions ──");');
  lines.push("  X_test.slice(0, 3).forEach((row, i) => {");
  lines.push('    console.log(`Input: [${row.map((v) => v.toFixed(2)).join(", ")}] → Predicted: ${y_pred[i]}, Actual: ${y_test[i]}`);');
  lines.push("  });");
  lines.push("");
  lines.push("  dlway.reportMetrics({");
  lines.push('    kind: "classification",');
  lines.push('    algorithm: "logistic_regression_ovr",');
  lines.push("    model: { encoding: { mode: 'numeric', headers: featureHeaders }, classes, byClass: modelsByClass.map((m) => ({ class: m.cls, intercept: m.intercept, weights: m.weights })) },");
  lines.push("    testPredictions: y_pred,");
  lines.push("    classes,");
  lines.push("    weightsByClass: modelsByClass.map((m) => ({ class: m.cls, intercept: m.intercept, weights: m.weights })),");
  lines.push("    featureHeaders,");
  lines.push("    confusionMatrix: result.matrix,");
  lines.push("    metrics: { accuracy: result.accuracy, macroPrecision: result.macroPrecision, macroRecall: result.macroRecall, macroF1: result.macroF1, perClass: result.perClass },");
  lines.push("  });");
  lines.push("}");

  return lines.join("\n");
}

function buildDecisionTreeCode(node: BuilderNodeData, dataset: DatasetLike): string {
  const algorithm = node.config.algorithm === "c45" ? "c45" : "id3";
  const criterion = node.config.criterion === "gini" ? "gini" : "entropy";
  const maxDepth = Math.max(1, Math.floor(Number(node.config.maxDepth) || 6));
  const minSamplesSplit = Math.max(2, Math.floor(Number(node.config.minSamplesSplit) || 2));
  const pruningOn = algorithm === "c45" && node.config.pruning !== "off";

  const lines: string[] = [];
  lines.push("// ─── Decision Tree (from scratch) ────────────────────────────────────────────");
  lines.push("// Auto-generated by Model Builder. Edit the graph in Model Builder to regenerate.");
  lines.push(`// Dataset: ${dataset.name}`);
  lines.push(`// Algorithm: ${algorithm === "c45" ? "C4.5 (gain ratio, continuous thresholds, missing values, pruning)" : "ID3 (categorical multi-way splits)"}, split criterion: ${criterion === "gini" ? "Gini impurity" : "entropy / information gain"}`);
  lines.push("");
  lines.push(...mixedFeaturePrelude(dataset));
  lines.push("const classes = Array.from(new Set(y_train));");
  lines.push('console.log(`Classes: ${classes.join(", ")}`);');
  lines.push("");
  lines.push(TREE_HELPERS);
  lines.push("");
  lines.push(MULTICLASS_METRICS_HELPERS);
  lines.push("");
  lines.push(`const ALGORITHM = ${JSON.stringify(algorithm)};`);
  lines.push(`const CRITERION = ${JSON.stringify(criterion)};`);
  lines.push(`const MAX_DEPTH = ${maxDepth};`);
  lines.push(`const MIN_SAMPLES_SPLIT = ${minSamplesSplit};`);
  lines.push("const featureIdxPool = featureHeaders.map((_, i) => i);");
  lines.push("const treeOpts = { algorithm: ALGORITHM, criterion: CRITERION, maxDepth: MAX_DEPTH, minSamplesSplit: MIN_SAMPLES_SPLIT, featureIsNumeric };");
  lines.push("");

  if (pruningOn) {
    lines.push("// Carve a pruning-validation split out of the training rows (C4.5 reduced-error pruning):");
    lines.push("// the held-out test set stays untouched by this, it's purely for deciding which subtrees to collapse.");
    lines.push("const __prIdx = X_train.map((_, i) => i);");
    lines.push("for (let i = __prIdx.length - 1; i > 0; i--) {");
    lines.push("  const j = Math.floor(__rand() * (i + 1));");
    lines.push("  [__prIdx[i], __prIdx[j]] = [__prIdx[j], __prIdx[i]];");
    lines.push("}");
    lines.push("const __prSplit = Math.round(__prIdx.length * 0.8);");
    lines.push("const __fitIdx = __prIdx.slice(0, __prSplit);");
    lines.push("const __pruneIdx = __prIdx.slice(__prSplit);");
    lines.push("const X_fit = __fitIdx.map((i) => X_train[i]), y_fit = __fitIdx.map((i) => y_train[i]);");
    lines.push("const X_prune = __pruneIdx.map((i) => X_train[i]), y_prune = __pruneIdx.map((i) => y_train[i]);");
    lines.push("");
    lines.push("let tree = buildTree(X_fit, y_fit, featureIdxPool, 0, treeOpts);");
    lines.push('console.log(""); console.log("── Tree before pruning ──");');
    lines.push("printTree(tree, featureHeaders);");
    lines.push("tree = pruneTree(tree, X_prune, y_prune);");
    lines.push('console.log(""); console.log("── Tree after reduced-error pruning ──");');
    lines.push("printTree(tree, featureHeaders);");
  } else {
    lines.push("const tree = buildTree(X_train, y_train, featureIdxPool, 0, treeOpts);");
    lines.push('console.log(""); console.log("── Decision Tree ──");');
    lines.push("printTree(tree, featureHeaders);");
  }
  lines.push("");
  lines.push("const importance = {};");
  lines.push("computeFeatureImportance(tree, importance);");
  lines.push("const importanceTotal = Object.values(importance).reduce((s, v) => s + v, 0) || 1;");
  lines.push('console.log(""); console.log("── Feature Importance ──");');
  lines.push("featureHeaders.forEach((h, j) => {");
  lines.push('  console.log(`${h}: ${(((importance[j] || 0) / importanceTotal) * 100).toFixed(2)}%`);');
  lines.push("});");
  lines.push("");
  lines.push("const y_pred_train = X_train.map((row) => predictTree(tree, row));");
  lines.push("const y_pred = X_test.map((row) => predictTree(tree, row));");
  lines.push("const trainResult = multiclassMetrics(y_train, y_pred_train, classes);");
  lines.push("const result = multiclassMetrics(y_test, y_pred, classes);");
  lines.push("");
  lines.push('console.log(""); console.log("── Confusion Matrix (test set) ──");');
  lines.push("printConfusionMatrix(result);");
  lines.push('console.log(""); console.log("── Test-set Metrics ──");');
  lines.push('console.log(`Accuracy:        ${(result.accuracy * 100).toFixed(2)}%  (train: ${(trainResult.accuracy * 100).toFixed(2)}%)`);');
  lines.push('console.log(`Macro Precision: ${(result.macroPrecision * 100).toFixed(2)}%`);');
  lines.push('console.log(`Macro Recall:    ${(result.macroRecall * 100).toFixed(2)}%`);');
  lines.push('console.log(`Macro F1:        ${(result.macroF1 * 100).toFixed(2)}%`);');
  lines.push('console.log(""); console.log("── Per-class ──");');
  lines.push("result.perClass.forEach((p) => {");
  lines.push('  console.log(`${p.class}: precision=${(p.precision * 100).toFixed(2)}% recall=${(p.recall * 100).toFixed(2)}% f1=${(p.f1 * 100).toFixed(2)}% support=${p.support}`);');
  lines.push("});");
  lines.push("");
  lines.push("dlway.reportMetrics({");
  lines.push('  kind: "classification",');
  lines.push(`  algorithm: "decision_tree_${algorithm}",`);
  lines.push("  model: { encoding: { mode: 'mixed', headers: featureHeaders, isNumeric: featureIsNumeric }, classes, tree },");
  lines.push("  testPredictions: y_pred,");
  lines.push("  tree,");
  lines.push("  featureHeaders,");
  lines.push("  classes,");
  lines.push("  featureImportance: featureHeaders.map((h, j) => ({ feature: h, importance: (importance[j] || 0) / importanceTotal })),");
  lines.push("  confusionMatrix: result.matrix,");
  lines.push("  metrics: { accuracy: result.accuracy, macroPrecision: result.macroPrecision, macroRecall: result.macroRecall, macroF1: result.macroF1, perClass: result.perClass },");
  lines.push("});");

  return lines.join("\n");
}

function buildRandomForestCode(node: BuilderNodeData, dataset: DatasetLike): string {
  const taskType = node.config.taskType === "regression" ? "regression" : "classification";
  const numTrees = Math.max(1, Math.floor(Number(node.config.numTrees) || 50));
  const maxDepth = Math.max(1, Math.floor(Number(node.config.maxDepth) || 8));
  const minSamplesSplit = Math.max(2, Math.floor(Number(node.config.minSamplesSplit) || 2));
  const maxFeaturesMode = ["sqrt", "log2", "all"].includes(String(node.config.maxFeatures))
    ? String(node.config.maxFeatures)
    : "sqrt";
  const criterion = node.config.criterion === "gini" ? "gini" : "entropy";

  const lines: string[] = [];
  lines.push("// ─── Random Forest (from scratch) ────────────────────────────────────────────");
  lines.push("// Auto-generated by Model Builder. Edit the graph in Model Builder to regenerate.");
  lines.push(`// Dataset: ${dataset.name}`);
  lines.push(`// Task: ${taskType}, bagged decision trees, random feature subset per split, ${taskType === "regression" ? "averaging" : "majority vote"}`);
  lines.push("");
  lines.push(...mixedFeaturePrelude(dataset, taskType === "regression"));
  if (taskType === "classification") {
    lines.push("const classes = Array.from(new Set(y_train));");
    lines.push('console.log(`Classes: ${classes.join(", ")}`);');
    lines.push("");
  }
  lines.push(FOREST_HELPERS);
  lines.push("");
  lines.push(taskType === "regression" ? METRICS_HELPERS : MULTICLASS_METRICS_HELPERS);
  lines.push("");
  lines.push(`const TASK_TYPE = ${JSON.stringify(taskType)};`);
  lines.push(`const NUM_TREES = ${numTrees};`);
  lines.push(`const MAX_DEPTH = ${maxDepth};`);
  lines.push(`const MIN_SAMPLES_SPLIT = ${minSamplesSplit};`);
  lines.push(`const MAX_FEATURES_MODE = ${JSON.stringify(maxFeaturesMode)};`);
  lines.push(`const CRITERION = ${JSON.stringify(criterion)}; // classification only, regression always splits on variance reduction`);
  lines.push("const featureIdxPool = featureHeaders.map((_, i) => i);");
  lines.push(
    "const maxFeatures = MAX_FEATURES_MODE === \"sqrt\" ? Math.max(1, Math.round(Math.sqrt(featureHeaders.length))) : MAX_FEATURES_MODE === \"log2\" ? Math.max(1, Math.round(Math.log2(featureHeaders.length + 1))) : featureHeaders.length;",
  );
  lines.push('console.log(`Building ${NUM_TREES} trees, max_features=${maxFeatures}/${featureHeaders.length}, max_depth=${MAX_DEPTH}`);');
  lines.push("");
  lines.push("const forest = [];");
  lines.push("const oobPredictions = X_train.map(() => (TASK_TYPE === \"regression\" ? { sum: 0, count: 0 } : {}));");
  lines.push("for (let t = 0; t < NUM_TREES; t++) {");
  lines.push("  const { idxs: bagIdxs, oobIdxs } = rfBootstrapSample(X_train.length);");
  lines.push("  const bagRows = bagIdxs.map((i) => X_train[i]);");
  lines.push("  const bagLabels = bagIdxs.map((i) => y_train[i]);");
  lines.push(
    "  const tree = rfBuildTree(bagRows, bagLabels, featureIdxPool, 0, { mode: TASK_TYPE, criterion: CRITERION, maxDepth: MAX_DEPTH, minSamplesSplit: MIN_SAMPLES_SPLIT, maxFeatures, featureIsNumeric });",
  );
  lines.push("  forest.push(tree);");
  lines.push("  for (const i of oobIdxs) {");
  lines.push("    const pred = rfPredictTree(tree, X_train[i]);");
  lines.push("    if (TASK_TYPE === \"regression\") { oobPredictions[i].sum += pred; oobPredictions[i].count += 1; }");
  lines.push("    else { oobPredictions[i][pred] = (oobPredictions[i][pred] || 0) + 1; }");
  lines.push("  }");
  lines.push("  if ((t + 1) % Math.max(1, Math.floor(NUM_TREES / 5)) === 0 || t === NUM_TREES - 1) {");
  lines.push('    console.log(`Tree ${t + 1}/${NUM_TREES} built (bag size=${bagIdxs.length}, OOB size=${oobIdxs.length})`);');
  lines.push("  }");
  lines.push("}");
  lines.push("");
  lines.push("function forestPredict(row) {");
  lines.push("  if (TASK_TYPE === \"regression\") {");
  lines.push("    const preds = forest.map((tree) => rfPredictTree(tree, row));");
  lines.push("    return preds.reduce((s, v) => s + v, 0) / preds.length;");
  lines.push("  }");
  lines.push("  const votes = {};");
  lines.push("  for (const tree of forest) { const p = rfPredictTree(tree, row); votes[p] = (votes[p] || 0) + 1; }");
  lines.push("  let bestClass = null, bestVotes = -1;");
  lines.push("  for (const [cls, v] of Object.entries(votes)) if (v > bestVotes) { bestVotes = v; bestClass = cls; }");
  lines.push("  return bestClass;");
  lines.push("}");
  lines.push("");
  lines.push('console.log(""); console.log("── Out-of-Bag Estimate ──");');
  lines.push(
    "const oobEligible = oobPredictions.map((v, i) => ({ v, i })).filter(({ v }) => (TASK_TYPE === \"regression\" ? v.count > 0 : Object.keys(v).length > 0));",
  );
  lines.push("// The out-of-bag score, kept in the model: every training row scored by only the trees whose bootstrap sample did not include it.");
  lines.push("let oobReport = null;");
  lines.push("if (oobEligible.length > 0) {");
  lines.push("  if (TASK_TYPE === \"regression\") {");
  lines.push("    const oobTrue = oobEligible.map(({ i }) => y_train[i]);");
  lines.push("    const oobPred = oobEligible.map(({ v }) => v.sum / v.count);");
  lines.push("    const oobMetrics = regressionMetrics(oobTrue, oobPred);");
  lines.push('    console.log(`OOB R²: ${oobMetrics.r2.toFixed(4)}  RMSE: ${oobMetrics.rmse.toFixed(4)}  (from ${oobEligible.length} out-of-bag rows)`);');
  lines.push("    oobReport = { metric: 'r2', r2: oobMetrics.r2, rmse: oobMetrics.rmse, mae: oobMetrics.mae, rows: oobEligible.length, trainRows: X_train.length };");
  lines.push("  } else {");
  lines.push("    let correct = 0;");
  lines.push("    for (const { v, i } of oobEligible) {");
  lines.push("      let bestClass = null, bestVotes = -1;");
  lines.push("      for (const [cls, votes] of Object.entries(v)) if (votes > bestVotes) { bestVotes = votes; bestClass = cls; }");
  lines.push("      if (bestClass === y_train[i]) correct++;");
  lines.push("    }");
  lines.push('    console.log(`OOB Accuracy: ${((correct / oobEligible.length) * 100).toFixed(2)}%  (from ${oobEligible.length} out-of-bag rows)`);');
  lines.push("    oobReport = { metric: 'accuracy', accuracy: correct / oobEligible.length, errorRate: 1 - correct / oobEligible.length, rows: oobEligible.length, trainRows: X_train.length };");
  lines.push("  }");
  lines.push("} else {");
  lines.push('  console.log("Not enough trees/rows to estimate OOB error.");');
  lines.push("}");
  lines.push("");
  lines.push("const importance = {};");
  lines.push("forest.forEach((tree) => rfComputeFeatureImportance(tree, importance));");
  lines.push("const importanceTotal = Object.values(importance).reduce((s, v) => s + v, 0) || 1;");
  lines.push('console.log(""); console.log("── Feature Importance (aggregated across all trees) ──");');
  lines.push("featureHeaders.forEach((h, j) => {");
  lines.push('  console.log(`${h}: ${(((importance[j] || 0) / importanceTotal) * 100).toFixed(2)}%`);');
  lines.push("});");
  lines.push("");
  lines.push("const y_pred = X_test.map(forestPredict);");

  if (taskType === "regression") {
    lines.push("const metrics = regressionMetrics(y_test, y_pred);");
    lines.push('console.log(""); console.log("── Actual vs Predicted (first 10 test rows) ──");');
    lines.push("y_test.slice(0, 10).forEach((actual, i) => {");
    lines.push('  console.log(`Actual: ${actual.toFixed(2)}  Predicted: ${y_pred[i].toFixed(2)}  Residual: ${(actual - y_pred[i]).toFixed(2)}`);');
    lines.push("});");
    lines.push('console.log(""); console.log("── Test-set Metrics ──");');
    lines.push('console.log(`MAE:  ${metrics.mae.toFixed(4)}`);');
    lines.push('console.log(`MSE:  ${metrics.mse.toFixed(4)}`);');
    lines.push('console.log(`RMSE: ${metrics.rmse.toFixed(4)}`);');
    lines.push('console.log(`R²:   ${metrics.r2.toFixed(4)}`);');
    lines.push("");
    lines.push("dlway.reportMetrics({");
    lines.push('  kind: "regression",');
    lines.push('  algorithm: "random_forest_regressor",');
    lines.push("  model: { encoding: { mode: 'mixed', headers: featureHeaders, isNumeric: featureIsNumeric }, forest, oob: oobReport },");
    lines.push("  numTrees: NUM_TREES,");
    lines.push("  featureHeaders,");
    lines.push("  featureImportance: featureHeaders.map((h, j) => ({ feature: h, importance: (importance[j] || 0) / importanceTotal })),");
    lines.push("  metrics,");
    lines.push("  actual: y_test,");
    lines.push("  predicted: y_pred,");
    lines.push("});");
  } else {
    lines.push("const result = multiclassMetrics(y_test, y_pred, classes);");
    lines.push('console.log(""); console.log("── Confusion Matrix (test set) ──");');
    lines.push("printConfusionMatrix(result);");
    lines.push('console.log(""); console.log("── Test-set Metrics ──");');
    lines.push('console.log(`Accuracy:        ${(result.accuracy * 100).toFixed(2)}%`);');
    lines.push('console.log(`Macro Precision: ${(result.macroPrecision * 100).toFixed(2)}%`);');
    lines.push('console.log(`Macro Recall:    ${(result.macroRecall * 100).toFixed(2)}%`);');
    lines.push('console.log(`Macro F1:        ${(result.macroF1 * 100).toFixed(2)}%`);');
    lines.push('console.log(""); console.log("── Per-class ──");');
    lines.push("result.perClass.forEach((p) => {");
    lines.push('  console.log(`${p.class}: precision=${(p.precision * 100).toFixed(2)}% recall=${(p.recall * 100).toFixed(2)}% f1=${(p.f1 * 100).toFixed(2)}% support=${p.support}`);');
    lines.push("});");
    lines.push("");
    lines.push("dlway.reportMetrics({");
    lines.push('  kind: "classification",');
    lines.push('  algorithm: "random_forest_classifier",');
    lines.push("  model: { encoding: { mode: 'mixed', headers: featureHeaders, isNumeric: featureIsNumeric }, classes, forest, oob: oobReport },");
    lines.push("    testPredictions: y_pred,");
    lines.push("  numTrees: NUM_TREES,");
    lines.push("  featureHeaders,");
    lines.push("  classes,");
    lines.push("  featureImportance: featureHeaders.map((h, j) => ({ feature: h, importance: (importance[j] || 0) / importanceTotal })),");
    lines.push("  confusionMatrix: result.matrix,");
    lines.push("  metrics: { accuracy: result.accuracy, macroPrecision: result.macroPrecision, macroRecall: result.macroRecall, macroF1: result.macroF1, perClass: result.perClass },");
    lines.push("});");
  }

  return lines.join("\n");
}

function buildAdaBoostCode(node: BuilderNodeData, dataset: DatasetLike): string {
  const numEstimators = Math.max(1, Math.floor(Number(node.config.numEstimators) || 50));

  const lines: string[] = [];
  lines.push("// ─── AdaBoost.M1 (from scratch) ─────────────────────────────────────────────");
  lines.push("// Auto-generated by Model Builder. Edit the graph in Model Builder to regenerate.");
  lines.push(`// Dataset: ${dataset.name}`);
  lines.push("// Binary classification only, a weighted ensemble of decision stumps, each trained to");
  lines.push("// beat chance on the CURRENT example weights, with misclassified examples reweighted upward.");
  lines.push("");
  lines.push(...mixedFeaturePrelude(dataset));
  lines.push("// The two distinct target values in the TRAIN split become class -1 (first seen) and");
  lines.push('// class +1, matches AdaBoost\'s textbook {-1, +1} label convention.');
  lines.push("const classes = Array.from(new Set(y_train)).slice(0, 2);");
  lines.push("if (classes.length < 2) {");
  lines.push('  console.error("AdaBoost needs a target column with 2 distinct values in the training split.");');
  lines.push("}");
  lines.push("const y_train_signed = y_train.map((v) => (v === classes[1] ? 1 : -1));");
  lines.push("const y_test_signed = y_test.map((v) => (v === classes[1] ? 1 : -1));");
  lines.push('console.log(`Class -1 = "${classes[0]}", Class +1 = "${classes[1]}" (order = first-seen in the training split)`);');
  lines.push("");
  lines.push(ADABOOST_HELPERS);
  lines.push("");
  lines.push(MULTICLASS_METRICS_HELPERS);
  lines.push("");
  lines.push(`const NUM_ESTIMATORS = ${numEstimators};`);
  lines.push("const featureIdxPool = featureHeaders.map((_, i) => i);");
  lines.push("let weights = new Array(X_train.length).fill(1 / X_train.length);");
  lines.push("const stumps = [];");
  lines.push("const alphas = [];");
  lines.push("");
  lines.push("for (let m = 0; m < NUM_ESTIMATORS; m++) {");
  lines.push("  const stump = fitStump(X_train, y_train_signed, weights, featureIdxPool, featureIsNumeric);");
  lines.push("  const err = Math.min(1 - 1e-10, Math.max(1e-10, stump.err));");
  lines.push("  const alpha = 0.5 * Math.log((1 - err) / err);");
  lines.push("  stumps.push(stump);");
  lines.push("  alphas.push(alpha);");
  lines.push("  let weightSum = 0;");
  lines.push("  weights = weights.map((w, i) => {");
  lines.push("    const pred = stumpPredict(stump, X_train[i]);");
  lines.push("    const nw = w * Math.exp(-alpha * y_train_signed[i] * pred);");
  lines.push("    weightSum += nw;");
  lines.push("    return nw;");
  lines.push("  });");
  lines.push("  weights = weights.map((w) => w / weightSum);");
  lines.push("  if ((m + 1) % Math.max(1, Math.floor(NUM_ESTIMATORS / 10)) === 0 || m === NUM_ESTIMATORS - 1) {");
  lines.push(
    '    console.log(`Stump ${m + 1}/${NUM_ESTIMATORS}: weighted_error=${err.toFixed(4)} alpha=${alpha.toFixed(4)} feature=${featureHeaders[stump.featureIdx]}`);',
  );
  lines.push("  }");
  lines.push("}");
  lines.push("");
  lines.push("function ensembleScore(row) {");
  lines.push("  return stumps.reduce((s, stump, i) => s + alphas[i] * stumpPredict(stump, row), 0);");
  lines.push("}");
  lines.push("function ensemblePredict(row) { return ensembleScore(row) >= 0 ? classes[1] : classes[0]; }");
  lines.push("");
  lines.push("const importance = {};");
  lines.push("stumps.forEach((stump, i) => {");
  lines.push("  importance[stump.featureIdx] = (importance[stump.featureIdx] || 0) + Math.abs(alphas[i]);");
  lines.push("});");
  lines.push("const importanceTotal = Object.values(importance).reduce((s, v) => s + v, 0) || 1;");
  lines.push('console.log(""); console.log("── Feature Importance (summed |alpha| across stumps) ──");');
  lines.push("featureHeaders.forEach((h, j) => {");
  lines.push('  console.log(`${h}: ${(((importance[j] || 0) / importanceTotal) * 100).toFixed(2)}%`);');
  lines.push("});");
  lines.push("");
  lines.push("const y_pred_train = X_train.map(ensemblePredict);");
  lines.push("const y_pred = X_test.map(ensemblePredict);");
  lines.push("const trainResult = multiclassMetrics(y_train, y_pred_train, classes);");
  lines.push("const result = multiclassMetrics(y_test, y_pred, classes);");
  lines.push("");
  lines.push('console.log(""); console.log("── Confusion Matrix (test set) ──");');
  lines.push("printConfusionMatrix(result);");
  lines.push('console.log(""); console.log("── Test-set Metrics ──");');
  lines.push('console.log(`Accuracy:        ${(result.accuracy * 100).toFixed(2)}%  (train: ${(trainResult.accuracy * 100).toFixed(2)}%)`);');
  lines.push('console.log(`Macro Precision: ${(result.macroPrecision * 100).toFixed(2)}%`);');
  lines.push('console.log(`Macro Recall:    ${(result.macroRecall * 100).toFixed(2)}%`);');
  lines.push('console.log(`Macro F1:        ${(result.macroF1 * 100).toFixed(2)}%`);');
  lines.push('console.log(""); console.log("── Per-class ──");');
  lines.push("result.perClass.forEach((p) => {");
  lines.push('  console.log(`${p.class}: precision=${(p.precision * 100).toFixed(2)}% recall=${(p.recall * 100).toFixed(2)}% f1=${(p.f1 * 100).toFixed(2)}% support=${p.support}`);');
  lines.push("});");
  lines.push("");
  lines.push("dlway.reportMetrics({");
  lines.push('  kind: "classification",');
  lines.push('  algorithm: "adaboost",');
  lines.push("  model: { encoding: { mode: 'mixed', headers: featureHeaders, isNumeric: featureIsNumeric }, classes, stumps, alphas },");
  lines.push("  testPredictions: y_pred,");
  lines.push("  numEstimators: NUM_ESTIMATORS,");
  lines.push("  featureHeaders,");
  lines.push("  classes,");
  lines.push("  featureImportance: featureHeaders.map((h, j) => ({ feature: h, importance: (importance[j] || 0) / importanceTotal })),");
  lines.push("  confusionMatrix: result.matrix,");
  lines.push("  metrics: { accuracy: result.accuracy, macroPrecision: result.macroPrecision, macroRecall: result.macroRecall, macroF1: result.macroF1, perClass: result.perClass },");
  lines.push("});");

  return lines.join("\n");
}

function buildKNNCode(node: BuilderNodeData, dataset: DatasetLike): string {
  const k = Math.max(1, Math.floor(Number(node.config.k) || 5));
  const metric = ["manhattan", "minkowski", "cosine"].includes(String(node.config.metric))
    ? String(node.config.metric)
    : "euclidean";
  const p = Math.max(1, Math.floor(Number(node.config.p) || 3));
  const weighting = node.config.weighting === "distance" ? "distance" : "uniform";

  const lines: string[] = [];
  lines.push("// ─── K-Nearest Neighbors (from scratch) ──────────────────────────────────────");
  lines.push("// Auto-generated by Model Builder. Edit the graph in Model Builder to regenerate.");
  lines.push(`// Dataset: ${dataset.name}`);
  lines.push("// Lazy learner, no training step, just distance lookups against the training set at");
  lines.push("// query time. Scale numeric features first (PrepFlow's Z-score/Min-Max step) for best results.");
  lines.push("");
  lines.push(...mixedFeaturePrelude(dataset));
  lines.push("const classes = Array.from(new Set(y_train));");
  lines.push('console.log(`Classes: ${classes.join(", ")}`);');
  lines.push("");
  lines.push(KNN_HELPERS);
  lines.push("");
  lines.push(MULTICLASS_METRICS_HELPERS);
  lines.push("");
  lines.push(`const K = ${k};`);
  lines.push(`const METRIC = ${JSON.stringify(metric)};`);
  lines.push(`const MINKOWSKI_P = ${p}; // only used when METRIC === "minkowski"`);
  lines.push(`const WEIGHTING = ${JSON.stringify(weighting)};`);
  lines.push('console.log(`K=${K}, metric=${METRIC}${METRIC === "minkowski" ? ` (p=${MINKOWSKI_P})` : ""}, weighting=${WEIGHTING}`);');
  lines.push("");
  lines.push("const y_pred_train = X_train.map((row) => knnPredict(row, X_train, y_train, featureIsNumeric, K, METRIC, WEIGHTING, MINKOWSKI_P));");
  lines.push("const y_pred = X_test.map((row) => knnPredict(row, X_train, y_train, featureIsNumeric, K, METRIC, WEIGHTING, MINKOWSKI_P));");
  lines.push("const trainResult = multiclassMetrics(y_train, y_pred_train, classes);");
  lines.push("const result = multiclassMetrics(y_test, y_pred, classes);");
  lines.push("");
  lines.push('console.log(""); console.log("── Sample Predictions ──");');
  lines.push("X_test.slice(0, 5).forEach((row, i) => {");
  lines.push('  console.log(`Input: [${row.map((v) => (v === null ? "?" : v)).join(", ")}] → Predicted: ${y_pred[i]}, Actual: ${y_test[i]}`);');
  lines.push("});");
  lines.push("");
  lines.push('console.log(""); console.log("── Confusion Matrix (test set) ──");');
  lines.push("printConfusionMatrix(result);");
  lines.push('console.log(""); console.log("── Test-set Metrics ──");');
  lines.push('console.log(`Accuracy:        ${(result.accuracy * 100).toFixed(2)}%  (train: ${(trainResult.accuracy * 100).toFixed(2)}%)`);');
  lines.push('console.log(`Macro Precision: ${(result.macroPrecision * 100).toFixed(2)}%`);');
  lines.push('console.log(`Macro Recall:    ${(result.macroRecall * 100).toFixed(2)}%`);');
  lines.push('console.log(`Macro F1:        ${(result.macroF1 * 100).toFixed(2)}%`);');
  lines.push('console.log(""); console.log("── Per-class ──");');
  lines.push("result.perClass.forEach((p) => {");
  lines.push('  console.log(`${p.class}: precision=${(p.precision * 100).toFixed(2)}% recall=${(p.recall * 100).toFixed(2)}% f1=${(p.f1 * 100).toFixed(2)}% support=${p.support}`);');
  lines.push("});");
  lines.push("");
  lines.push("dlway.reportMetrics({");
  lines.push('  kind: "classification",');
  lines.push('  algorithm: "knn",');
  lines.push("  model: { encoding: { mode: 'mixed', headers: featureHeaders, isNumeric: featureIsNumeric }, classes, k: K, metric: METRIC, p: MINKOWSKI_P, weighting: WEIGHTING, rows: X_train, labels: y_train },");
  lines.push("  testPredictions: y_pred,");
  lines.push("  k: K,");
  lines.push("  metric: METRIC,");
  lines.push("  featureHeaders,");
  lines.push("  classes,");
  lines.push("  confusionMatrix: result.matrix,");
  lines.push("  metrics: { accuracy: result.accuracy, macroPrecision: result.macroPrecision, macroRecall: result.macroRecall, macroF1: result.macroF1, perClass: result.perClass },");
  lines.push("});");

  return lines.join("\n");
}

function buildKMeansCode(node: BuilderNodeData, dataset: DatasetLike): string {
  const k = Math.max(1, Math.floor(Number(node.config.k) || 3));
  const initMethod = node.config.initMethod === "random" ? "random" : "kmeans++";
  const maxIterations = Math.max(1, Math.floor(Number(node.config.maxIterations) || 100));
  const numInit = Math.max(1, Math.floor(Number(node.config.numInit) || 10));

  const lines: string[] = [];
  lines.push("// ─── K-Means Clustering (from scratch) ───────────────────────────────────────");
  lines.push("// Auto-generated by Model Builder. Edit the graph in Model Builder to regenerate.");
  lines.push(`// Dataset: ${dataset.name}`);
  lines.push("// Unsupervised, no target column. Clusters on every auto-detected numeric column.");
  lines.push("");
  lines.push(...unsupervisedPrelude(dataset));
  lines.push(KMEANS_HELPERS);
  lines.push("");
  lines.push(`const K = ${k};`);
  lines.push(`const INIT_METHOD = ${JSON.stringify(initMethod)};`);
  lines.push(`const MAX_ITERATIONS = ${maxIterations};`);
  lines.push(`const NUM_INIT = ${numInit};`);
  lines.push("");
  lines.push("let best = null;");
  lines.push("for (let run = 0; run < NUM_INIT; run++) {");
  lines.push("  const result = runKMeans(X, K, INIT_METHOD, MAX_ITERATIONS);");
  lines.push("  if (!best || result.inertia < best.inertia) best = result;");
  lines.push("}");
  lines.push('console.log(`Best of ${NUM_INIT} run(s): inertia=${best.inertia.toFixed(4)}, converged in ${best.iterations} iteration(s)`);');
  lines.push("");
  lines.push('console.log(""); console.log("── Cluster Centroids ──");');
  lines.push("best.centroids.forEach((c, i) => {");
  lines.push('  console.log(`Cluster ${i} (n=${best.counts[i]}): [${c.map((v) => v.toFixed(4)).join(", ")}]`);');
  lines.push("});");
  lines.push("");
  lines.push("if (hasLabelColumn) {");
  lines.push("  const clusterLabelCounts = Array.from({ length: K }, () => ({}));");
  lines.push("  best.assignments.forEach((c, i) => {");
  lines.push("    const l = trueLabels[i];");
  lines.push("    clusterLabelCounts[c][l] = (clusterLabelCounts[c][l] || 0) + 1;");
  lines.push("  });");
  lines.push("  let correct = 0;");
  lines.push('  console.log(""); console.log("── Cluster Purity (majority true label per cluster) ──");');
  lines.push("  clusterLabelCounts.forEach((counts, i) => {");
  lines.push("    let majLabel = null, majCount = 0, total = 0;");
  lines.push("    for (const l of Object.keys(counts)) { total += counts[l]; if (counts[l] > majCount) { majCount = counts[l]; majLabel = l; } }");
  lines.push("    correct += majCount;");
  lines.push(
    '    console.log(`Cluster ${i}: majority label="${majLabel}" (${majCount}/${total}${total > 0 ? " = " + ((majCount / total) * 100).toFixed(2) + "%" : ""})`);',
  );
  lines.push("  });");
  lines.push('  console.log(`Overall purity: ${((correct / X.length) * 100).toFixed(2)}%`);');
  lines.push("}");
  lines.push("");
  lines.push('console.log(""); console.log("── Elbow Curve (inertia vs K, single run each, use to help choose K) ──");');
  lines.push("const elbowMaxK = Math.min(10, X.length);");
  lines.push("const elbowCurve = [];");
  lines.push("for (let kk = 1; kk <= elbowMaxK; kk++) {");
  lines.push("  const r = runKMeans(X, kk, INIT_METHOD, MAX_ITERATIONS);");
  lines.push("  elbowCurve.push({ k: kk, inertia: r.inertia });");
  lines.push('  console.log(`K=${kk}: inertia=${r.inertia.toFixed(4)}`);');
  lines.push("}");
  lines.push("");
  lines.push("dlway.reportMetrics({");
  lines.push('  kind: "clustering",');
  lines.push('  algorithm: "kmeans",');
  lines.push("  k: K,");
  lines.push("  featureHeaders,");
  lines.push("  centroids: best.centroids,");
  lines.push("  clusterSizes: best.counts,");
  lines.push("  assignments: best.assignments,");
  lines.push("  inertia: best.inertia,");
  lines.push("  elbowCurve,");
  lines.push("});");

  return lines.join("\n");
}

function buildNaiveBayesCode(node: BuilderNodeData, dataset: DatasetLike): string {
  const variant = ["bernoulli", "multinomial", "gaussian"].includes(String(node.config.variant))
    ? String(node.config.variant)
    : "gaussian";
  // A missing smoothing setting is 1 (Laplace): Number(undefined) is NaN, which "?? 1" would not catch.
  const alphaSetting = Number(node.config.alpha);
  const alpha = Math.max(0, Number.isFinite(alphaSetting) ? alphaSetting : 1);

  const lines: string[] = [];
  lines.push("// ─── Naive Bayes (from scratch) ──────────────────────────────────────────────");
  lines.push("// Auto-generated by Model Builder. Edit the graph in Model Builder to regenerate.");
  lines.push(`// Dataset: ${dataset.name}`);
  lines.push(`// Variant: ${variant}, computed in log-space${variant !== "gaussian" ? ` with Laplace smoothing α=${alpha}` : ""}`);
  lines.push("");
  lines.push(...naiveBayesPrelude(dataset));
  lines.push("const classes = Array.from(new Set(y_train));");
  lines.push('console.log(`Classes: ${classes.join(", ")}`);');
  lines.push("");
  lines.push(NAIVE_BAYES_HELPERS);
  lines.push("");
  lines.push(MULTICLASS_METRICS_HELPERS);
  lines.push("");
  lines.push(`const VARIANT = ${JSON.stringify(variant)};`);
  lines.push(`const ALPHA = ${alpha};`);
  lines.push("");
  lines.push("const params =");
  lines.push('  VARIANT === "bernoulli" ? nbFitBernoulli(X_train_nb, y_train, classes, ALPHA) :');
  lines.push('  VARIANT === "multinomial" ? nbFitMultinomial(X_train_nb, y_train, classes, ALPHA) :');
  lines.push("  nbFitGaussian(X_train_nb, y_train, classes);");
  lines.push("");
  lines.push("function nbPredict(row) {");
  lines.push('  if (VARIANT === "bernoulli") return nbPredictBernoulli(row, params);');
  lines.push('  if (VARIANT === "multinomial") return nbPredictMultinomial(row, params);');
  lines.push("  return nbPredictGaussian(row, params);");
  lines.push("}");
  lines.push("");
  lines.push('console.log(""); console.log("── Class Priors ──");');
  lines.push("params.forEach((p) => console.log(`P(${p.class}) = ${p.prior.toFixed(4)}`));");
  lines.push("");
  lines.push("const y_pred_train = X_train_nb.map(nbPredict);");
  lines.push("const y_pred = X_test_nb.map(nbPredict);");
  lines.push("const trainResult = multiclassMetrics(y_train, y_pred_train, classes);");
  lines.push("const result = multiclassMetrics(y_test, y_pred, classes);");
  lines.push("");
  lines.push('console.log(""); console.log("── Confusion Matrix (test set) ──");');
  lines.push("printConfusionMatrix(result);");
  lines.push('console.log(""); console.log("── Test-set Metrics ──");');
  lines.push('console.log(`Accuracy:        ${(result.accuracy * 100).toFixed(2)}%  (train: ${(trainResult.accuracy * 100).toFixed(2)}%)`);');
  lines.push('console.log(`Macro Precision: ${(result.macroPrecision * 100).toFixed(2)}%`);');
  lines.push('console.log(`Macro Recall:    ${(result.macroRecall * 100).toFixed(2)}%`);');
  lines.push('console.log(`Macro F1:        ${(result.macroF1 * 100).toFixed(2)}%`);');
  lines.push('console.log(""); console.log("── Per-class ──");');
  lines.push("result.perClass.forEach((p) => {");
  lines.push('  console.log(`${p.class}: precision=${(p.precision * 100).toFixed(2)}% recall=${(p.recall * 100).toFixed(2)}% f1=${(p.f1 * 100).toFixed(2)}% support=${p.support}`);');
  lines.push("});");
  lines.push("");
  lines.push("dlway.reportMetrics({");
  lines.push('  kind: "classification",');
  lines.push(`  algorithm: "naive_bayes_${variant}",`);
  lines.push("  model: { encoding: { mode: 'mixed', headers: featureHeaders, isNumeric: featureIsNumeric }, classes, variant: VARIANT, numericIdxs, params },");
  lines.push("  testPredictions: y_pred,");
  lines.push("  featureHeaders: nbFeatureHeaders,");
  lines.push("  classes,");
  lines.push("  classPriors: params.map((p) => ({ class: p.class, prior: p.prior })),");
  lines.push("  confusionMatrix: result.matrix,");
  lines.push("  metrics: { accuracy: result.accuracy, macroPrecision: result.macroPrecision, macroRecall: result.macroRecall, macroF1: result.macroF1, perClass: result.perClass },");
  lines.push("});");

  return lines.join("\n");
}

function buildSVMCode(node: BuilderNodeData, dataset: DatasetLike): string {
  const lambda = Number(node.config.regStrength) || 0.01;
  const lr = Number(node.config.learningRate) || 0.01;
  const iterations = Math.max(1, Math.floor(Number(node.config.iterations) || 1000));
  const kernel = ["rbf", "poly"].includes(String(node.config.kernel)) ? String(node.config.kernel) : "linear";
  const gammaConfig = Number(node.config.gamma) || 0; // 0 = sklearn-style "scale": 1 / n_features
  const degree = Math.max(1, Math.floor(Number(node.config.degree) || 3));

  const lines: string[] = [];
  lines.push("// ─── Support Vector Machine (from scratch) ───────────────────────────────────");
  lines.push("// Auto-generated by Model Builder. Edit the graph in Model Builder to regenerate.");
  lines.push(`// Dataset: ${dataset.name}`);
  lines.push(
    kernel === "linear"
      ? "// Linear kernel, soft-margin hinge loss + full-batch gradient descent (primal form)."
      : `// ${kernel === "rbf" ? "RBF" : "Polynomial"} kernel, dual (kernel-matrix) soft-margin SVM trained via projected`,
  );
  if (kernel !== "linear") lines.push("// gradient ascent on the dual objective. O(n²), slow above a few thousand rows.");
  lines.push("// 2-class targets train a single classifier; 3+ classes automatically train one binary");
  lines.push("// classifier per class (one-vs-rest) and predict via argmax of the decision score.");
  lines.push("");
  lines.push(...datasetPrelude(dataset, false));
  lines.push("// A support vector machine works on numbers: every column is read as one (text is 0), so a text column adds nothing. Encode it first (one-hot) to use it.");
  lines.push("const __textColumns = featureHeaders.filter((h) => hubData.some((r) => r[h] !== undefined && r[h] !== null && String(r[h]).trim() !== '' && !Number.isFinite(Number(r[h]))));");
  lines.push("if (__textColumns.length > 0) console.warn(`Text columns are read as 0 by the SVM and add nothing: ${__textColumns.join(', ')}. Encode them first (one-hot) to use them.`);");
  lines.push("const classes = Array.from(new Set(y_train));");
  lines.push("if (classes.length < 2) {");
  lines.push('  console.error("SVM needs a target column with at least 2 distinct values in the training split.");');
  lines.push("}");
  lines.push('console.log(`Classes: ${classes.join(", ")}`);');
  lines.push("");
  lines.push(MULTICLASS_METRICS_HELPERS);
  lines.push("");
  lines.push(`const LAMBDA = ${lambda};`);
  lines.push(`const LEARNING_RATE = ${lr};`);
  lines.push(`const ITERATIONS = ${iterations};`);
  lines.push(`const KERNEL = ${JSON.stringify(kernel)};`);
  lines.push(`const GAMMA = ${gammaConfig} || 1 / Math.max(1, featureHeaders.length);`);
  lines.push(`const DEGREE = ${degree};`);
  lines.push("const dims = featureHeaders.length;");
  lines.push("const m = X_train.length;");
  lines.push("");

  if (kernel === "linear") {
    lines.push("// One full-batch gradient-descent run of soft-margin linear SVM against a signed");
    lines.push("// (+1/-1) label vector, shared by the 2-class path and each one-vs-rest classifier below.");
    lines.push("function trainLinearSVM(ySigned) {");
    lines.push("  let weights = new Array(dims).fill(0);");
    lines.push("  let bias = 0;");
    lines.push("  const lossHistory = [];");
    lines.push("  function hingeLoss(w, b) {");
    lines.push("    const reg = 0.5 * LAMBDA * w.reduce((s, wj) => s + wj * wj, 0);");
    lines.push("    const hinge = X_train.reduce((s, row, i) => {");
    lines.push("      const margin = ySigned[i] * (b + row.reduce((s2, x, j) => s2 + x * w[j], 0));");
    lines.push("      return s + Math.max(0, 1 - margin);");
    lines.push("    }, 0) / m;");
    lines.push("    return reg + hinge;");
    lines.push("  }");
    lines.push("  for (let iter = 0; iter < ITERATIONS; iter++) {");
    lines.push("    const margins = X_train.map((row, i) => ySigned[i] * (bias + row.reduce((s, x, j) => s + x * weights[j], 0)));");
    lines.push("    const violates = margins.map((mgn) => mgn < 1);");
    lines.push("    const gradWeights = weights.map((w, j) => {");
    lines.push("      const hingeGrad = X_train.reduce((s, row, i) => s + (violates[i] ? -ySigned[i] * row[j] : 0), 0) / m;");
    lines.push("      return LAMBDA * w + hingeGrad;");
    lines.push("    });");
    lines.push("    const gradBias = X_train.reduce((s, row, i) => s + (violates[i] ? -ySigned[i] : 0), 0) / m;");
    lines.push("    weights = weights.map((w, j) => w - LEARNING_RATE * gradWeights[j]);");
    lines.push("    bias -= LEARNING_RATE * gradBias;");
    lines.push("    if (iter % Math.max(1, Math.floor(ITERATIONS / 10)) === 0 || iter === ITERATIONS - 1) {");
    lines.push("      const loss = hingeLoss(weights, bias);");
    lines.push("      lossHistory.push(loss);");
    lines.push('      console.log(`  Iteration ${iter + 1}/${ITERATIONS}: hinge_loss=${loss.toFixed(4)}`);');
    lines.push("    }");
    lines.push("  }");
    lines.push("  const trainMargins = X_train.map((row, i) => ySigned[i] * (bias + row.reduce((s, x, j) => s + x * weights[j], 0)));");
    lines.push("  const supportVectorCount = trainMargins.filter((mgn) => mgn < 1 + 1e-6).length;");
    lines.push("  const predictScore = (row) => bias + row.reduce((s, x, j) => s + x * weights[j], 0);");
    lines.push("  return { weights, bias, lossHistory, supportVectorCount, predictScore };");
    lines.push("}");
  } else {
    lines.push("// Kernel function, 'linear' isn't reachable here (that's the primal path above); RBF");
    lines.push("// (Gaussian) and polynomial are the two kernels available for the dual formulation.");
    lines.push("function kernelFn(a, b) {");
    lines.push("  if (KERNEL === \"rbf\") {");
    lines.push("    let sq = 0;");
    lines.push("    for (let j = 0; j < a.length; j++) { const d = a[j] - b[j]; sq += d * d; }");
    lines.push("    return Math.exp(-GAMMA * sq);");
    lines.push("  }");
    lines.push("  let dot = 0;");
    lines.push("  for (let j = 0; j < a.length; j++) dot += a[j] * b[j];");
    lines.push("  return Math.pow(GAMMA * dot + 1, DEGREE);");
    lines.push("}");
    lines.push("console.log(`Computing ${m}×${m} kernel matrix (${KERNEL})…`);");
    lines.push("if (m > 2000) console.warn(`Kernel SVM is O(n²): ${m} rows may be slow in-browser. Consider sampling the dataset first.`);");
    lines.push("const K = new Array(m);");
    lines.push("for (let i = 0; i < m; i++) {");
    lines.push("  K[i] = new Array(m);");
    lines.push("  for (let j = 0; j <= i; j++) { const v = kernelFn(X_train[i], X_train[j]); K[i][j] = v; K[j][i] = v; }");
    lines.push("}");
    lines.push("");
    lines.push("// Dual soft-margin SVM: maximize sum(alpha) - 0.5 * sum_ij(alpha_i alpha_j y_i y_j K_ij)");
    lines.push("// subject to 0 <= alpha_i <= C, via projected gradient ascent (simpler to implement");
    lines.push("// correctly than full SMO; slower to converge, fine for this in-browser teaching tool).");
    lines.push("// C is derived from LAMBDA the same way the primal path's regularization strength scales");
    lines.push("// the margin, larger LAMBDA -> smaller C -> a wider, more regularized margin.");
    lines.push("const C = 1 / Math.max(LAMBDA, 1e-8);");
    lines.push("function trainKernelSVM(ySigned) {");
    lines.push("  let alpha = new Array(m).fill(0);");
    lines.push("  const lossHistory = [];");
    lines.push("  for (let iter = 0; iter < ITERATIONS; iter++) {");
    lines.push("    for (let k = 0; k < m; k++) {");
    lines.push("      let sum = 0;");
    lines.push("      for (let i = 0; i < m; i++) sum += alpha[i] * ySigned[i] * K[k][i];");
    lines.push("      const grad = 1 - ySigned[k] * sum;");
    lines.push("      alpha[k] = Math.min(C, Math.max(0, alpha[k] + LEARNING_RATE * grad));");
    lines.push("    }");
    lines.push("    if (iter % Math.max(1, Math.floor(ITERATIONS / 10)) === 0 || iter === ITERATIONS - 1) {");
    lines.push("      let dual = alpha.reduce((s, a) => s + a, 0);");
    lines.push("      for (let i = 0; i < m; i++) for (let j = 0; j < m; j++) dual -= 0.5 * alpha[i] * alpha[j] * ySigned[i] * ySigned[j] * K[i][j];");
    lines.push("      lossHistory.push(dual);");
    lines.push('      console.log(`  Iteration ${iter + 1}/${ITERATIONS}: dual_objective=${dual.toFixed(4)}`);');
    lines.push("    }");
    lines.push("  }");
    lines.push("  const supportVectorIdxs = alpha.map((a, i) => (a > 1e-6 ? i : -1)).filter((i) => i >= 0);");
    lines.push("  // Bias from the average margin over free support vectors (0 < alpha < C). The");
    lines.push("  // standard SMO-style bias estimate; falls back to all support vectors if none are free.");
    lines.push("  const freeIdxs = supportVectorIdxs.filter((i) => alpha[i] < C - 1e-6);");
    lines.push("  const biasIdxs = freeIdxs.length ? freeIdxs : supportVectorIdxs;");
    lines.push("  const rawScore = (i) => {");
    lines.push("    let s = 0;");
    lines.push("    for (const j of supportVectorIdxs) s += alpha[j] * ySigned[j] * K[i][j];");
    lines.push("    return s;");
    lines.push("  };");
    lines.push("  const bias = biasIdxs.length ? biasIdxs.reduce((s, i) => s + (ySigned[i] - rawScore(i)), 0) / biasIdxs.length : 0;");
    lines.push("  const predictScore = (row) => {");
    lines.push("    let s = bias;");
    lines.push("    for (const j of supportVectorIdxs) s += alpha[j] * ySigned[j] * kernelFn(X_train[j], row);");
    lines.push("    return s;");
    lines.push("  };");
    lines.push("  return { bias, lossHistory, supportVectorCount: supportVectorIdxs.length, predictScore, vectors: supportVectorIdxs.map((j) => X_train[j]), coefs: supportVectorIdxs.map((j) => alpha[j] * ySigned[j]) };");
    lines.push("}");
  }
  lines.push("");
  lines.push(`const trainSVM = ${kernel === "linear" ? "trainLinearSVM" : "trainKernelSVM"};`);
  lines.push("");

  lines.push("if (classes.length <= 2) {");
  lines.push("  // ─── Binary classification: class -1 (first seen) vs. class +1 ───────────────────");
  lines.push("  const yTrainSigned = y_train.map((v) => (v === classes[1] ? 1 : -1));");
  lines.push("  const yTestSigned = y_test.map((v) => (v === classes[1] ? 1 : -1));");
  lines.push('  console.log(`Class -1 = "${classes[0]}", Class +1 = "${classes[1]}" (order = first-seen in the training split)`);');
  lines.push("");
  lines.push("  const model = trainSVM(yTrainSigned);");
  lines.push("");
  lines.push('  console.log(""); console.log("── Model ──");');
  if (kernel === "linear") {
    lines.push('  console.log(`Bias: ${model.bias.toFixed(4)}`);');
    lines.push("  featureHeaders.forEach((h, j) => {");
    lines.push('    console.log(`Weight (${h}): ${model.weights[j].toFixed(4)}`);');
    lines.push("  });");
  } else {
    lines.push('  console.log(`Bias: ${model.bias.toFixed(4)}, support vectors: ${model.supportVectorCount}/${m}`);');
  }
  lines.push("");
  lines.push("  function svmPredict(row) { return model.predictScore(row) >= 0 ? classes[1] : classes[0]; }");
  lines.push("  const y_pred_train = X_train.map(svmPredict);");
  lines.push("  const y_pred = X_test.map(svmPredict);");
  lines.push("");
  lines.push('  console.log(""); console.log(`Support vectors: ${model.supportVectorCount} / ${m}`);');
  lines.push("");
  lines.push("  const trainResult = multiclassMetrics(y_train, y_pred_train, classes);");
  lines.push("  const result = multiclassMetrics(y_test, y_pred, classes);");
  lines.push('  console.log(""); console.log("── Confusion Matrix (test set) ──");');
  lines.push("  printConfusionMatrix(result);");
  lines.push('  console.log(""); console.log("── Test-set Metrics ──");');
  lines.push('  console.log(`Accuracy:        ${(result.accuracy * 100).toFixed(2)}%  (train: ${(trainResult.accuracy * 100).toFixed(2)}%)`);');
  lines.push('  console.log(`Macro Precision: ${(result.macroPrecision * 100).toFixed(2)}%`);');
  lines.push('  console.log(`Macro Recall:    ${(result.macroRecall * 100).toFixed(2)}%`);');
  lines.push('  console.log(`Macro F1:        ${(result.macroF1 * 100).toFixed(2)}%`);');
  lines.push('  console.log(""); console.log("── Per-class ──");');
  lines.push("  result.perClass.forEach((p) => {");
  lines.push('    console.log(`${p.class}: precision=${(p.precision * 100).toFixed(2)}% recall=${(p.recall * 100).toFixed(2)}% f1=${(p.f1 * 100).toFixed(2)}% support=${p.support}`);');
  lines.push("  });");
  lines.push("");
  lines.push("  dlway.reportMetrics({");
  lines.push('    kind: "classification",');
  lines.push(`    algorithm: ${JSON.stringify(kernel === "linear" ? "svm" : `svm_${kernel}`)},`);
  lines.push(
    kernel === "linear"
      ? "    model: { encoding: { mode: 'numeric', headers: featureHeaders }, classes, kernel: KERNEL, weights: model.weights, bias: model.bias },"
      : "    model: { encoding: { mode: 'numeric', headers: featureHeaders }, classes, kernel: KERNEL, gamma: GAMMA, degree: DEGREE, bias: model.bias, vectors: model.vectors, coefs: model.coefs },",
  );
  lines.push("    testPredictions: y_pred,");
  if (kernel === "linear") {
    lines.push("    weights: model.weights,");
  }
  lines.push("    bias: model.bias,");
  lines.push("    featureHeaders,");
  lines.push("    classes,");
  lines.push("    supportVectorCount: model.supportVectorCount,");
  lines.push("    confusionMatrix: result.matrix,");
  lines.push("    metrics: { accuracy: result.accuracy, macroPrecision: result.macroPrecision, macroRecall: result.macroRecall, macroF1: result.macroF1, perClass: result.perClass },");
  lines.push("    lossHistory: model.lossHistory,");
  lines.push("  });");
  lines.push("} else {");
  lines.push("  // ─── Multi-class (3+ values): one-vs-rest ─────────────────────────────────────────");
  lines.push("  // Train one binary SVM per class (class k vs. everything else), predict via argmax of");
  lines.push("  // the decision score across classes.");
  lines.push('  console.log(`Training ${classes.length} one-vs-rest SVMs`);');
  lines.push("  const modelsByClass = classes.map((cls) => {");
  lines.push('    console.log(`Class "${cls}" vs. rest:`);');
  lines.push("    const ySigned = y_train.map((v) => (v === cls ? 1 : -1));");
  lines.push("    const model = trainSVM(ySigned);");
  lines.push("    return { cls, ...model };");
  lines.push("  });");
  lines.push("");
  lines.push("  function predictClassArgmax(row) {");
  lines.push("    const scores = modelsByClass.map((m) => m.predictScore(row));");
  lines.push("    let bestIdx = 0;");
  lines.push("    for (let i = 1; i < scores.length; i++) if (scores[i] > scores[bestIdx]) bestIdx = i;");
  lines.push("    return classes[bestIdx];");
  lines.push("  }");
  lines.push("");
  lines.push("  const y_pred_train = X_train.map(predictClassArgmax);");
  lines.push("  const y_pred = X_test.map(predictClassArgmax);");
  lines.push("  const trainResult = multiclassMetrics(y_train, y_pred_train, classes);");
  lines.push("  const result = multiclassMetrics(y_test, y_pred, classes);");
  lines.push('  console.log(""); console.log("── Confusion Matrix (test set) ──");');
  lines.push("  printConfusionMatrix(result);");
  lines.push('  console.log(""); console.log("── Test-set Metrics ──");');
  lines.push('  console.log(`Accuracy:        ${(result.accuracy * 100).toFixed(2)}%  (train: ${(trainResult.accuracy * 100).toFixed(2)}%)`);');
  lines.push('  console.log(`Macro Precision: ${(result.macroPrecision * 100).toFixed(2)}%`);');
  lines.push('  console.log(`Macro Recall:    ${(result.macroRecall * 100).toFixed(2)}%`);');
  lines.push('  console.log(`Macro F1:        ${(result.macroF1 * 100).toFixed(2)}%`);');
  lines.push('  console.log(""); console.log("── Per-class ──");');
  lines.push("  result.perClass.forEach((p) => {");
  lines.push('    console.log(`${p.class}: precision=${(p.precision * 100).toFixed(2)}% recall=${(p.recall * 100).toFixed(2)}% f1=${(p.f1 * 100).toFixed(2)}% support=${p.support}`);');
  lines.push("  });");
  lines.push("");
  lines.push("  dlway.reportMetrics({");
  lines.push('    kind: "classification",');
  lines.push(`    algorithm: ${JSON.stringify(kernel === "linear" ? "svm_ovr" : `svm_${kernel}_ovr`)},`);
  lines.push(
    kernel === "linear"
      ? "    model: { encoding: { mode: 'numeric', headers: featureHeaders }, classes, kernel: KERNEL, byClass: modelsByClass.map((m) => ({ class: m.cls, weights: m.weights, bias: m.bias })) },"
      : "    model: { encoding: { mode: 'numeric', headers: featureHeaders }, classes, kernel: KERNEL, gamma: GAMMA, degree: DEGREE, byClass: modelsByClass.map((m) => ({ class: m.cls, bias: m.bias, vectors: m.vectors, coefs: m.coefs })) },",
  );
  lines.push("    testPredictions: y_pred,");
  lines.push("    classes,");
  lines.push(
    kernel === "linear"
      ? "    modelsByClass: modelsByClass.map((m) => ({ class: m.cls, weights: m.weights, bias: m.bias, supportVectorCount: m.supportVectorCount })),"
      : "    modelsByClass: modelsByClass.map((m) => ({ class: m.cls, bias: m.bias, supportVectorCount: m.supportVectorCount })),",
  );
  lines.push("    featureHeaders,");
  lines.push("    confusionMatrix: result.matrix,");
  lines.push("    metrics: { accuracy: result.accuracy, macroPrecision: result.macroPrecision, macroRecall: result.macroRecall, macroF1: result.macroF1, perClass: result.perClass },");
  lines.push("  });");
  lines.push("}");

  return lines.join("\n");
}

function buildDensityEstimationCode(node: BuilderNodeData, dataset: DatasetLike): string {
  const method = node.config.method === "parzen" ? "parzen" : "gaussian";
  const epsilonPercentile = Math.min(50, Math.max(0.1, Number(node.config.epsilonPercentile) || 5));
  const bandwidth = Math.max(0.001, Number(node.config.bandwidth) || 1);

  const lines: string[] = [];
  lines.push("// ─── Density Estimation / Anomaly Detection (from scratch) ────────────────────");
  lines.push("// Auto-generated by Model Builder. Edit the graph in Model Builder to regenerate.");
  lines.push(`// Dataset: ${dataset.name}`);
  lines.push(`// Method: ${method === "parzen" ? "Parzen window (Gaussian KDE)" : "Gaussian fit (per-feature, assumes independence)"}`);
  lines.push("// Unsupervised, fits a density model over ALL rows (anomalies are assumed rare, per the");
  lines.push("// standard anomaly-detection convention), then flags the lowest-density tail as anomalies.");
  lines.push("");
  lines.push(...unsupervisedPrelude(dataset));
  lines.push(DENSITY_HELPERS);
  lines.push("");
  lines.push(`const METHOD = ${JSON.stringify(method)};`);
  lines.push(`const EPSILON_PERCENTILE = ${epsilonPercentile};`);
  lines.push(`const BANDWIDTH = ${bandwidth};`);
  lines.push("");
  lines.push('const gaussianParams = METHOD === "gaussian" ? fitGaussianDensity(X) : null;');
  lines.push("if (gaussianParams) {");
  lines.push('  console.log(""); console.log("── Fitted Gaussian Parameters (per feature) ──");');
  lines.push("  featureHeaders.forEach((h, j) => {");
  lines.push(
    '    console.log(`${h}: mean=${gaussianParams.means[j].toFixed(4)}, variance=${gaussianParams.vars[j].toFixed(4)}, std=${Math.sqrt(gaussianParams.vars[j]).toFixed(4)}`);',
  );
  lines.push("  });");
  lines.push("}");
  lines.push("");
  lines.push("const logDensities = X.map((row) =>");
  lines.push('  METHOD === "gaussian" ? gaussianLogDensity(row, gaussianParams) : parzenLogDensity(row, X, BANDWIDTH),');
  lines.push(");");
  lines.push("");
  lines.push("const sortedLogDensities = [...logDensities].sort((a, b) => a - b);");
  lines.push(
    "const thresholdIdx = Math.max(0, Math.min(sortedLogDensities.length - 1, Math.floor((EPSILON_PERCENTILE / 100) * sortedLogDensities.length)));",
  );
  lines.push("const logEpsilon = sortedLogDensities[thresholdIdx];");
  lines.push('console.log(""); console.log(`Anomaly threshold: log-density < ${logEpsilon.toFixed(4)} (${EPSILON_PERCENTILE}th percentile)`);');
  lines.push("");
  lines.push("const isAnomaly = logDensities.map((ld) => ld < logEpsilon);");
  lines.push("const anomalyCount = isAnomaly.filter(Boolean).length;");
  lines.push('console.log(`Flagged ${anomalyCount} / ${X.length} rows as anomalies (${((anomalyCount / X.length) * 100).toFixed(2)}%)`);');
  lines.push("");
  lines.push('console.log(""); console.log("── Sample Flagged Anomalies (up to 10) ──");');
  lines.push("let shown = 0;");
  lines.push("for (let i = 0; i < X.length && shown < 10; i++) {");
  lines.push("  if (isAnomaly[i]) {");
  lines.push('    console.log(`Row ${i}: [${X[i].map((v) => v.toFixed(3)).join(", ")}]  log-density=${logDensities[i].toFixed(4)}`);');
  lines.push("    shown++;");
  lines.push("  }");
  lines.push("}");
  lines.push("");
  lines.push("if (hasLabelColumn) {");
  lines.push("  // Post-hoc check only. The minority label value is treated as \"the anomaly class\"");
  lines.push("  // purely for this comparison; it was never used to fit the density model itself.");
  lines.push("  const labelCounts = {};");
  lines.push("  trueLabels.forEach((l) => { labelCounts[l] = (labelCounts[l] || 0) + 1; });");
  lines.push("  const sortedLabels = Object.entries(labelCounts).sort((a, b) => a[1] - b[1]);");
  lines.push("  const minorityLabel = sortedLabels[0][0];");
  lines.push("  let tp = 0, fp = 0, fn = 0, tn = 0;");
  lines.push("  trueLabels.forEach((l, i) => {");
  lines.push("    const trueAnomaly = l === minorityLabel;");
  lines.push("    if (trueAnomaly && isAnomaly[i]) tp++;");
  lines.push("    else if (!trueAnomaly && isAnomaly[i]) fp++;");
  lines.push("    else if (trueAnomaly && !isAnomaly[i]) fn++;");
  lines.push("    else tn++;");
  lines.push("  });");
  lines.push("  const precision = tp + fp > 0 ? tp / (tp + fp) : 0;");
  lines.push("  const recall = tp + fn > 0 ? tp / (tp + fn) : 0;");
  lines.push(
    '  console.log(""); console.log(`── Post-hoc comparison against minority label "${minorityLabel}" (treated as anomaly for this check) ──`);',
  );
  lines.push('  console.log(`Precision: ${(precision * 100).toFixed(2)}%  Recall: ${(recall * 100).toFixed(2)}%  (tp=${tp}, fp=${fp}, fn=${fn}, tn=${tn})`);');
  lines.push("}");
  lines.push("");
  lines.push("dlway.reportMetrics({");
  lines.push('  kind: "density_estimation",');
  lines.push(`  algorithm: ${JSON.stringify(method === "parzen" ? "parzen_window" : "gaussian_fit")},`);
  lines.push("  featureHeaders,");
  lines.push("  logDensities,");
  lines.push("  isAnomaly,");
  lines.push("  anomalyCount,");
  lines.push("  logEpsilon,");
  lines.push(method === "gaussian" ? "  gaussianParams," : "  bandwidth: BANDWIDTH,");
  lines.push("});");

  return lines.join("\n");
}

/** Generates a full training script for whichever classical-ML node is on the canvas. Only one
 *  is expected at a time — see isClassicalGraph()'s call site in generateTFJSCode for the switch
 *  between this and the NN layer-stacking codegen path. */
/** Target column(s) configured on any "output" node — see Inspector.tsx's dataset-aware
 *  dropdown. Classical ML algorithms here are all single-output (sklearn-style), so only the
 *  first configured target is ever used; generateClassicalCode() warns in a header comment when
 *  more than one is configured (that's the signal to use 2+ Output nodes for a neural-net
 *  multi-output model instead — see tfCodeGenerator.ts's multi-output path). */
function collectConfiguredTargets(nodes: BuilderNodeData[]): string[] {
  return nodes
    .filter((n) => n.type === "output" && String(n.config.targetColumn ?? "").trim().length > 0)
    .map((n) => String(n.config.targetColumn).trim());
}

/** The seed a classical script uses when none is given: runs are repeatable by default, so two runs of the same model on the same rows give the same numbers. */
export const DEFAULT_CLASSICAL_SEED = 42;

/** A small seeded random generator (mulberry32) every script draws from instead of Math.random(), so the shuffle that makes a split, the bootstrap
 *  samples of a forest and the starting points of k-means are the same on every run with the same seed. */
export function seededRandomSnippet(seed: number): string {
  return [
    "// ── Seeded randomness: the same seed gives the same shuffles, bootstrap samples and starting points on every run ──",
    `const __SEED = ${Math.trunc(seed) >>> 0};`,
    "let __rngState = __SEED;",
    "function __rand() {",
    "  __rngState = (__rngState + 0x6D2B79F5) >>> 0;",
    "  let t = __rngState;",
    "  t = Math.imul(t ^ (t >>> 15), t | 1);",
    "  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);",
    "  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;",
    "}",
    "",
  ].join("\n");
}

export interface ClassicalCodeOptions {
  /** Seeds every random draw in the script. Defaults to DEFAULT_CLASSICAL_SEED. */
  seed?: number;
}

export function generateClassicalCode(
  nodes: BuilderNodeData[],
  dataset: DatasetLike | null | undefined,
  options: ClassicalCodeOptions = {},
): string {
  const node = nodes.find((n) => CLASSICAL_ALGORITHM_TYPES.has(n.type));
  if (!node) {
    return "// No classical ML node found on the canvas.";
  }
  if (!dataset) {
    return "// Bind a dataset in the toolbar above to generate training code for this classical ML node.";
  }

  const configuredTargets = collectConfiguredTargets(nodes);
  // No Output node needed for classical ML (unlike the NN path) — so when none is configured,
  // prefer the Schema Editor's saved "target" role over blindly falling back to "last column."
  // A real value-add, not cosmetic: without this, a dataset whose mlSchema clearly marks a target
  // still trained against whatever column happens to be last, silently ignoring the saved intent.
  const mlSchemaTarget = dataset.mlSchema?.roles.find((r) => r.role === "target")?.name;
  const resolvedTargetColumn = configuredTargets.length > 0 ? configuredTargets[0] : mlSchemaTarget;
  const targetColumnSource: DatasetLike["targetColumnSource"] | undefined =
    configuredTargets.length > 0 ? "output-node" : mlSchemaTarget ? "mlSchema" : undefined;
  const effectiveDataset: DatasetLike = resolvedTargetColumn
    ? { ...dataset, targetColumn: resolvedTargetColumn, targetColumnSource }
    : dataset;
  const multiTargetWarning =
    configuredTargets.length > 1
      ? [
          `// Note: ${configuredTargets.length} target columns are configured (${configuredTargets.join(", ")}),`,
          `// but classical ML algorithms only support one target, using "${configuredTargets[0]}". For a`,
          "// true multi-target model with a separate loss per target, remove this classical ML node and",
          "// add one Output node per target instead (Model Builder switches to a neural-net multi-output",
          "// model automatically with 2+ configured Output nodes).",
          "",
        ].join("\n")
      : "";
  const code = ((): string => {
    switch (node.type) {
      case "linear_regression":
        return buildLinearRegressionCode(node, effectiveDataset);
      case "logistic_regression":
        return buildLogisticRegressionCode(node, effectiveDataset);
      case "decision_tree":
        return buildDecisionTreeCode(node, effectiveDataset);
      case "random_forest":
        return buildRandomForestCode(node, effectiveDataset);
      case "adaboost":
        return buildAdaBoostCode(node, effectiveDataset);
      case "gradient_boosting":
        return buildGradientBoostingCode(node, effectiveDataset);
      case "knn":
        return buildKNNCode(node, effectiveDataset);
      case "kmeans":
        return buildKMeansCode(node, effectiveDataset);
      case "naive_bayes":
        return buildNaiveBayesCode(node, effectiveDataset);
      case "svm":
        return buildSVMCode(node, effectiveDataset);
      case "density_estimation":
        return buildDensityEstimationCode(node, effectiveDataset);
      default:
        return `// ${node.type}, classical ML codegen not implemented yet.`;
    }
  })();

  // Every script reports the seed it ran with, beside its results, so a run can be repeated exactly.
  const seed = options.seed ?? DEFAULT_CLASSICAL_SEED;
  // They also report which rows went into each part (indexes into the data the script was given) and which column they predict, so a run can be
  // scored afterwards on exactly the same train / validation / test rows.
  const report = "dlway.reportMetrics({ seed: __SEED, partitions: typeof trainIdx === 'undefined' ? undefined : { train: trainIdx, val: valIdx, test: testIdx }, targetColumn: typeof targetHeader === 'undefined' ? undefined : targetHeader,";
  const seeded = code.split("dlway.reportMetrics({").join(report);
  return multiTargetWarning + seededRandomSnippet(seed) + seeded;
}

// Gradient boosting building blocks: regression trees grown on the gradient of a loss, each fitted to what the trees so far get wrong. The split search is histogram-based (a feature's values
// are cut into at most GB_BINS bins once, then each node only adds up gradients per bin), so a node costs one pass over its rows rather than a sort. Trees are the same node shape as the forest's
// (numeric le/gt and one child per category), and a missing value goes to the larger child, as in scoring.
const GRADIENT_BOOSTING_HELPERS = `
// ── Gradient boosting building blocks (histogram regression trees, Newton leaf values) ──
const GB_BINS = 64;
function gbBinFeatures(rows, featureIsNumeric) {
  const nFeatures = featureIsNumeric.length;
  const binned = [], edges = [], categories = [];
  for (let j = 0; j < nFeatures; j++) {
    const column = new Int16Array(rows.length);
    if (featureIsNumeric[j]) {
      const present = [];
      for (let i = 0; i < rows.length; i++) if (rows[i][j] !== null) present.push(rows[i][j]);
      present.sort((a, b) => a - b);
      const cuts = [];
      if (present.length > 0) {
        const distinct = [present[0]];
        for (let i = 1; i < present.length; i++) if (present[i] !== distinct[distinct.length - 1]) distinct.push(present[i]);
        if (distinct.length <= GB_BINS) distinct.slice(0, -1).forEach((v) => cuts.push(v));
        else for (let b = 1; b < GB_BINS; b++) {
          const v = present[Math.min(present.length - 1, Math.floor((b * present.length) / GB_BINS))];
          if (cuts.length === 0 || v > cuts[cuts.length - 1]) cuts.push(v);
        }
      }
      for (let i = 0; i < rows.length; i++) {
        const v = rows[i][j];
        if (v === null) { column[i] = -1; continue; }
        let lo = 0, hi = cuts.length;
        while (lo < hi) { const mid = (lo + hi) >> 1; if (v <= cuts[mid]) hi = mid; else lo = mid + 1; }
        column[i] = lo;
      }
      edges.push(cuts); categories.push(null);
    } else {
      const names = [], at = new Map();
      for (let i = 0; i < rows.length; i++) {
        const v = rows[i][j];
        if (v === null) { column[i] = -1; continue; }
        if (!at.has(v)) { at.set(v, names.length); names.push(v); }
        column[i] = at.get(v);
      }
      edges.push(null); categories.push(names);
    }
    binned.push(column);
  }
  return { binned, edges, categories };
}
function gbGrowTree(binning, grad, hess, indices, opts) {
  const { binned, edges, categories } = binning;
  const nFeatures = binned.length;
  const leaf = (idx, G, H) => ({ leaf: true, prediction: -G / (H + opts.l2), value: -G / (H + opts.l2), samples: idx.length });
  function grow(idx, depth) {
    let G = 0, H = 0;
    for (let t = 0; t < idx.length; t++) { G += grad[idx[t]]; H += hess[idx[t]]; }
    if (depth >= opts.maxDepth || idx.length < 2 * opts.minLeaf) return leaf(idx, G, H);
    let best = null;
    for (let j = 0; j < nFeatures; j++) {
      const bins = edges[j] ? edges[j].length + 1 : categories[j].length;
      if (bins < 2) continue;
      const gs = new Float64Array(bins), hs = new Float64Array(bins), cs = new Int32Array(bins);
      let gm = 0, hm = 0, cm = 0;
      const col = binned[j];
      for (let t = 0; t < idx.length; t++) {
        const i = idx[t], b = col[i];
        if (b < 0) { gm += grad[i]; hm += hess[i]; cm++; } else { gs[b] += grad[i]; hs[b] += hess[i]; cs[b]++; }
      }
      const Gn = G - gm, Hn = H - hm, Cn = idx.length - cm;
      if (Cn < 2 * opts.minLeaf) continue;
      const parent = (Gn * Gn) / (Hn + opts.l2);
      if (edges[j]) {
        let gl = 0, hl = 0, cl = 0;
        for (let b = 0; b < bins - 1; b++) {
          gl += gs[b]; hl += hs[b]; cl += cs[b];
          if (cs[b] === 0 || cl < opts.minLeaf || Cn - cl < opts.minLeaf) continue;
          const gain = (gl * gl) / (hl + opts.l2) + ((Gn - gl) * (Gn - gl)) / (Hn - hl + opts.l2) - parent;
          if (gain > opts.minGain && (!best || gain > best.gain)) best = { gain, j, type: "numeric", threshold: edges[j][b] };
        }
      } else {
        let total = 0, used = 0;
        for (let b = 0; b < bins; b++) if (cs[b] >= opts.minLeaf) { total += (gs[b] * gs[b]) / (hs[b] + opts.l2); used++; }
        if (used < 2) continue;
        const gain = total - parent - opts.minGain * (used - 1);
        if (gain > opts.minGain && (!best || gain > best.gain)) best = { gain, j, type: "categorical" };
      }
    }
    if (!best) return leaf(idx, G, H);
    const col = binned[best.j];
    const node = { leaf: false, type: best.type, featureIdx: best.j, gain: best.gain, samples: idx.length, value: -G / (H + opts.l2), children: {} };
    if (best.type === "numeric") {
      const cut = edges[best.j].indexOf(best.threshold);
      const le = [], gt = [], missing = [];
      for (let t = 0; t < idx.length; t++) { const b = col[idx[t]]; if (b < 0) missing.push(idx[t]); else if (b <= cut) le.push(idx[t]); else gt.push(idx[t]); }
      // A missing value follows the larger side (the first in a tie), as the scorer does.
      (le.length >= gt.length ? le : gt).push(...missing);
      node.threshold = best.threshold;
      node.children = { le: grow(le, depth + 1), gt: grow(gt, depth + 1) };
    } else {
      const groups = new Map(), missing = [];
      for (let t = 0; t < idx.length; t++) {
        const b = col[idx[t]];
        if (b < 0) { missing.push(idx[t]); continue; }
        if (!groups.has(b)) groups.set(b, []);
        groups.get(b).push(idx[t]);
      }
      // A category with too few rows has no child of its own: it, and anything unseen, goes where a missing value goes (the largest child).
      const kept = [...groups].filter(([, g]) => g.length >= opts.minLeaf);
      const small = [...groups].filter(([, g]) => g.length < opts.minLeaf).flatMap(([, g]) => g);
      let largest = kept[0];
      for (const k of kept) if (k[1].length > largest[1].length) largest = k;
      largest[1].push(...missing, ...small);
      for (const [b, g] of kept) node.children[categories[best.j][b]] = grow(g, depth + 1);
    }
    return node;
  }
  return grow(indices, 0);
}
function gbLargestChild(children) {
  let best = null, bestSize = -1;
  for (const c of Object.values(children)) if (c.samples > bestSize) { bestSize = c.samples; best = c; }
  return best;
}
function gbLeafValue(node, row) {
  let at = node;
  while (!at.leaf) {
    const v = row[at.featureIdx];
    if (v === null || v === undefined) at = gbLargestChild(at.children);
    else if (at.type === "numeric") at = v <= at.threshold ? at.children.le : at.children.gt;
    else at = at.children[v] || gbLargestChild(at.children);
  }
  return at.value;
}
function gbImportance(node, importance) {
  if (node.leaf) return;
  importance[node.featureIdx] = (importance[node.featureIdx] || 0) + node.gain;
  Object.values(node.children).forEach((c) => gbImportance(c, importance));
}
function gbSigmoid(z) { return 1 / (1 + Math.exp(-z)); }
function gbSoftmax(scores) {
  const m = Math.max(...scores);
  const e = scores.map((s) => Math.exp(s - m));
  const t = e.reduce((a, b) => a + b, 0);
  return e.map((v) => v / t);
}
`.trim();

function buildGradientBoostingCode(node: BuilderNodeData, dataset: DatasetLike): string {
  const taskType = node.config.taskType === "regression" ? "regression" : "classification";
  const numTrees = Math.max(1, Math.floor(Number(node.config.numTrees) || 100));
  const learningRate = Number(node.config.learningRate) > 0 ? Number(node.config.learningRate) : 0.1;
  const maxDepth = Math.max(1, Math.floor(Number(node.config.maxDepth) || 3));
  const minLeaf = Math.max(1, Math.floor(Number(node.config.minSamplesLeaf) || 5));
  const l2 = Number(node.config.l2) >= 0 && node.config.l2 !== "" && node.config.l2 !== undefined ? Number(node.config.l2) : 1;
  const subsample = Number(node.config.subsample) > 0 && Number(node.config.subsample) <= 1 ? Number(node.config.subsample) : 1;
  const earlyStopping = Math.max(0, Math.floor(Number(node.config.earlyStopping) || 0));

  const lines: string[] = [];
  lines.push("// ─── Gradient boosting (from scratch) ────────────────────────────────────────");
  lines.push("// Auto-generated by Model Builder. Edit the graph in Model Builder to regenerate.");
  lines.push(`// Dataset: ${dataset.name}`);
  lines.push(`// Task: ${taskType}, regression trees added one at a time, each fitted to the gradient of the ${taskType === "regression" ? "squared error" : "log loss (softmax for more than two classes)"}`);
  lines.push("");
  lines.push(...mixedFeaturePrelude(dataset, taskType === "regression"));
  if (taskType === "classification") {
    lines.push("const classes = Array.from(new Set(y_train));");
    lines.push('console.log(`Classes: ${classes.join(", ")}`);');
    lines.push('if (classes.length < 2) { console.error("Gradient boosting needs a target with at least 2 distinct values in the training split."); }');
    lines.push("");
  }
  lines.push(GRADIENT_BOOSTING_HELPERS);
  lines.push("");
  lines.push(taskType === "regression" ? METRICS_HELPERS : MULTICLASS_METRICS_HELPERS);
  lines.push("");
  lines.push(`const TASK_TYPE = ${JSON.stringify(taskType)};`);
  lines.push(`const NUM_TREES = ${numTrees};`);
  lines.push(`const LEARNING_RATE = ${learningRate};`);
  lines.push(`const SUBSAMPLE = ${subsample};`);
  lines.push(`const EARLY_STOPPING = ${earlyStopping}; // stop after this many rounds without a better validation loss (0: train all the trees)`);
  lines.push(`const TREE_OPTS = { maxDepth: ${maxDepth}, minLeaf: ${minLeaf}, l2: ${l2}, minGain: 1e-9 };`);
  lines.push("const K = TASK_TYPE === \"regression\" || classes.length === 2 ? 1 : classes.length;");
  lines.push("const LOSS = TASK_TYPE === \"regression\" ? \"squared\" : K === 1 ? \"logistic\" : \"softmax\";");
  lines.push("");
  lines.push("// The target as numbers: the value itself, 1 for the second class of two, or one column of 0/1 per class.");
  lines.push("const asTargets = (labels) => TASK_TYPE === \"regression\" ? labels.map((v) => [v]) : K === 1 ? labels.map((v) => [v === classes[1] ? 1 : 0]) : labels.map((v) => classes.map((c) => (v === c ? 1 : 0)));");
  lines.push("const T_train = asTargets(y_train);");
  lines.push("const n = X_train.length;");
  lines.push("");
  lines.push("// Where the model starts: the mean, or the log-odds of the class shares.");
  lines.push("const initial = [];");
  lines.push("if (LOSS === \"squared\") initial.push(T_train.reduce((s, t) => s + t[0], 0) / n);");
  lines.push("else if (LOSS === \"logistic\") { const p = Math.min(1 - 1e-6, Math.max(1e-6, T_train.reduce((s, t) => s + t[0], 0) / n)); initial.push(Math.log(p / (1 - p))); }");
  lines.push("else { const shares = classes.map((_, k) => Math.max(1e-6, T_train.reduce((s, t) => s + t[k], 0) / n)); const logs = shares.map(Math.log); const centre = logs.reduce((a, b) => a + b, 0) / K; logs.forEach((l) => initial.push(l - centre)); }");
  lines.push("");
  lines.push("const binning = gbBinFeatures(X_train, featureIsNumeric);");
  lines.push("const margin = (rows, trees, upTo) => rows.map((row) => { const f = initial.slice(); for (let t = 0; t < upTo; t++) for (let k = 0; k < K; k++) f[k] += LEARNING_RATE * gbLeafValue(trees[t][k], row); return f; });");
  lines.push("const loss = (F, T) => { let s = 0; for (let i = 0; i < F.length; i++) { if (LOSS === \"squared\") s += (F[i][0] - T[i][0]) ** 2; else if (LOSS === \"logistic\") { const p = Math.min(1 - 1e-12, Math.max(1e-12, gbSigmoid(F[i][0]))); s -= T[i][0] * Math.log(p) + (1 - T[i][0]) * Math.log(1 - p); } else { const p = gbSoftmax(F[i]); const at = T[i].indexOf(1); s -= Math.log(at < 0 ? 1e-12 : Math.max(1e-12, p[at])); } } return s / F.length; };");
  lines.push("");
  lines.push("// Early stopping looks at validation rows: the table's own, or a tenth of the training rows set aside.");
  lines.push("let fitIdx = X_train.map((_, i) => i), stopRows = X_val, stopTarget = asTargets(y_val);");
  lines.push("if (EARLY_STOPPING > 0 && stopRows.length === 0) {");
  lines.push("  const order = fitIdx.slice();");
  lines.push("  for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(__rand() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }");
  lines.push("  const held = order.slice(0, Math.max(1, Math.floor(n / 10)));");
  lines.push("  const heldSet = new Set(held);");
  lines.push("  stopRows = held.map((i) => X_train[i]); stopTarget = held.map((i) => T_train[i]); fitIdx = fitIdx.filter((i) => !heldSet.has(i));");
  lines.push("}");
  lines.push("");
  lines.push("const F = X_train.map(() => initial.slice());");
  lines.push("const grad = new Float64Array(n), hess = new Float64Array(n);");
  lines.push("const trees = [], history = [];");
  lines.push("let bestRound = 0, bestLoss = Infinity;");
  lines.push("const stopF = stopRows.map(() => initial.slice());");
  lines.push("console.log(`Boosting ${NUM_TREES} rounds, learning rate ${LEARNING_RATE}, depth ${TREE_OPTS.maxDepth}, ${LOSS} loss${K > 1 ? ' (' + K + ' trees a round)' : ''}`);");
  lines.push("for (let round = 0; round < NUM_TREES; round++) {");
  lines.push("  const roundTrees = [];");
  lines.push("  let rows = fitIdx;");
  lines.push("  if (SUBSAMPLE < 1) rows = fitIdx.filter(() => __rand() < SUBSAMPLE);");
  lines.push("  if (rows.length < 2 * TREE_OPTS.minLeaf) rows = fitIdx;");
  lines.push("  for (let k = 0; k < K; k++) {");
  lines.push("    for (const i of fitIdx) {");
  lines.push("      if (LOSS === \"squared\") { grad[i] = F[i][0] - T_train[i][0]; hess[i] = 1; }");
  lines.push("      else if (LOSS === \"logistic\") { const p = gbSigmoid(F[i][0]); grad[i] = p - T_train[i][0]; hess[i] = Math.max(p * (1 - p), 1e-6); }");
  lines.push("      else { const p = gbSoftmax(F[i])[k]; grad[i] = p - T_train[i][k]; hess[i] = Math.max((K / (K - 1)) * p * (1 - p), 1e-6); }");
  lines.push("    }");
  lines.push("    roundTrees.push(gbGrowTree(binning, grad, hess, rows, TREE_OPTS));");
  lines.push("  }");
  lines.push("  trees.push(roundTrees);");
  lines.push("  for (const i of fitIdx) for (let k = 0; k < K; k++) F[i][k] += LEARNING_RATE * gbLeafValue(roundTrees[k], X_train[i]);");
  lines.push("  if (EARLY_STOPPING > 0 && stopRows.length > 0) {");
  lines.push("    stopRows.forEach((row, i) => { for (let k = 0; k < K; k++) stopF[i][k] += LEARNING_RATE * gbLeafValue(roundTrees[k], row); });");
  lines.push("    const current = loss(stopF, stopTarget);");
  lines.push("    history.push(current);");
  lines.push("    if (current < bestLoss - 1e-12) { bestLoss = current; bestRound = round + 1; }");
  lines.push("    else if (round + 1 - bestRound >= EARLY_STOPPING) { console.log(`Stopped after round ${round + 1}: the validation loss has not improved for ${EARLY_STOPPING} rounds (best was round ${bestRound}, ${bestLoss.toFixed(4)})`); break; }");
  lines.push("  }");
  lines.push("  if ((round + 1) % Math.max(1, Math.floor(NUM_TREES / 5)) === 0 || round === NUM_TREES - 1) console.log(`Round ${round + 1}/${NUM_TREES}, training loss ${loss(fitIdx.map((i) => F[i]), fitIdx.map((i) => T_train[i])).toFixed(4)}`);");
  lines.push("}");
  lines.push("// With early stopping the trees after the best round are dropped.");
  lines.push("if (EARLY_STOPPING > 0 && bestRound > 0 && bestRound < trees.length) trees.length = bestRound;");
  lines.push("");
  lines.push("const importance = {};");
  lines.push("trees.forEach((round) => round.forEach((tree) => gbImportance(tree, importance)));");
  lines.push("const importanceTotal = Object.values(importance).reduce((s, v) => s + v, 0) || 1;");
  lines.push('console.log(""); console.log("── Feature Importance (total gain) ──");');
  lines.push("featureHeaders.forEach((h, j) => { console.log(`${h}: ${(((importance[j] || 0) / importanceTotal) * 100).toFixed(2)}%`); });");
  lines.push("");
  lines.push("const testMargins = margin(X_test, trees, trees.length);");
  lines.push("const modelFields = { encoding: { mode: 'mixed', headers: featureHeaders, isNumeric: featureIsNumeric }, loss: LOSS, initial, learningRate: LEARNING_RATE, trees, rounds: trees.length, earlyStopping: EARLY_STOPPING > 0 ? { patience: EARLY_STOPPING, bestRound, validationLoss: bestLoss, history } : null };");
  if (taskType === "regression") {
    lines.push("const y_pred = testMargins.map((f) => f[0]);");
    lines.push("const metrics = regressionMetrics(y_test, y_pred);");
    lines.push('console.log(""); console.log("── Test-set Metrics ──");');
    lines.push('console.log(`MAE:  ${metrics.mae.toFixed(4)}`);');
    lines.push('console.log(`RMSE: ${metrics.rmse.toFixed(4)}`);');
    lines.push('console.log(`R²:   ${metrics.r2.toFixed(4)}`);');
    lines.push("");
    lines.push("dlway.reportMetrics({");
    lines.push('  kind: "regression",');
    lines.push('  algorithm: "gradient_boosting",');
    lines.push("  model: modelFields,");
    lines.push("  numTrees: trees.length,");
    lines.push("  featureHeaders,");
    lines.push("  featureImportance: featureHeaders.map((h, j) => ({ feature: h, importance: (importance[j] || 0) / importanceTotal })),");
    lines.push("  metrics,");
    lines.push("  actual: y_test,");
    lines.push("  predicted: y_pred,");
    lines.push("});");
  } else {
    lines.push("const y_pred = testMargins.map((f) => { if (K === 1) return gbSigmoid(f[0]) >= 0.5 ? classes[1] : classes[0]; let b = 0; f.forEach((v, k) => { if (v > f[b]) b = k; }); return classes[b]; });");
    lines.push("const result = multiclassMetrics(y_test, y_pred, classes);");
    lines.push('console.log(""); console.log("── Confusion Matrix (test set) ──");');
    lines.push("printConfusionMatrix(result);");
    lines.push('console.log(""); console.log("── Test-set Metrics ──");');
    lines.push('console.log(`Accuracy:        ${(result.accuracy * 100).toFixed(2)}%`);');
    lines.push('console.log(`Macro F1:        ${(result.macroF1 * 100).toFixed(2)}%`);');
    lines.push("");
    lines.push("dlway.reportMetrics({");
    lines.push('  kind: "classification",');
    lines.push('  algorithm: "gradient_boosting",');
    lines.push("  model: { ...modelFields, classes },");
    lines.push("  testPredictions: y_pred,");
    lines.push("  numTrees: trees.length,");
    lines.push("  featureHeaders,");
    lines.push("  classes,");
    lines.push("  featureImportance: featureHeaders.map((h, j) => ({ feature: h, importance: (importance[j] || 0) / importanceTotal })),");
    lines.push("  confusionMatrix: result.matrix,");
    lines.push("  metrics: { accuracy: result.accuracy, macroPrecision: result.macroPrecision, macroRecall: result.macroRecall, macroF1: result.macroF1, perClass: result.perClass },");
    lines.push("});");
  }
  return lines.join("\n");
}
