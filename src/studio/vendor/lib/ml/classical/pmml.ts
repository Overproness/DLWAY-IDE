// PMML (the Predictive Model Markup Language, version 4.4) for the classical models: the file other tools (KNIME, R's pmml package, JPMML, SAS, Spark) read and write. Writing covers linear and
// logistic regression, decision trees, random forests, AdaBoost, gradient boosting and Gaussian naive Bayes; reading covers what the writer makes plus the plain RegressionModel / TreeModel / MiningModel
// of other tools. A model PMML cannot say (k-nearest neighbours' stored rows, SVM kernels) is refused with the reason, not written wrongly.
import type { AdaBoostModel, ClassicalModelFile, ForestModel, GradientBoostingModel, LinearRegressionModel, LogisticBinaryModel, NaiveBayesModel, TreeNode } from "./types";
import { CLASSICAL_FORMAT, CLASSICAL_FORMAT_VERSION } from "./types";

const esc = (s: unknown): string => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const num = (v: number): string => (Number.isFinite(v) ? String(v) : "0");

/** The algorithms PMML can carry here. */
export const PMML_ALGORITHMS = ["linear_regression", "logistic_regression", "decision_tree_id3", "decision_tree_c45", "random_forest_classifier", "random_forest_regressor", "adaboost", "gradient_boosting", "naive_bayes_gaussian"] as const;

export function pmmlRefusal(file: ClassicalModelFile): string | null {
  if (!(PMML_ALGORITHMS as readonly string[]).includes(file.algorithm)) {
    return `A ${file.algorithm.replace(/_/g, " ")} model cannot be written as PMML here (it is written for ${PMML_ALGORITHMS.map((a) => a.replace(/_/g, " ")).join(", ")}).`;
  }
  if (file.algorithm === "logistic_regression" && (file.classes?.length ?? 0) !== 2) return "Only a logistic regression with two classes is written as PMML.";
  return null;
}

// ---- writing ----------------------------------------------------------------------------------------------------------------------------

function dataDictionary(file: ClassicalModelFile, categories: Record<number, string[]>): string {
  const fields = file.encoding.headers.map((h, j) => {
    const numeric = file.encoding.mode === "numeric" || file.encoding.isNumeric?.[j] === true;
    return numeric
      ? `<DataField name="${esc(h)}" optype="continuous" dataType="double"/>`
      : `<DataField name="${esc(h)}" optype="categorical" dataType="string">${(categories[j] ?? []).map((c) => `<Value value="${esc(c)}"/>`).join("")}</DataField>`;
  });
  const target =
    file.task === "classification"
      ? `<DataField name="${esc(file.targetColumn)}" optype="categorical" dataType="string">${(file.classes ?? []).map((c) => `<Value value="${esc(c)}"/>`).join("")}</DataField>`
      : `<DataField name="${esc(file.targetColumn)}" optype="continuous" dataType="double"/>`;
  return `<DataDictionary numberOfFields="${fields.length + 1}">${fields.join("")}${target}</DataDictionary>`;
}

const miningSchema = (file: ClassicalModelFile): string =>
  `<MiningSchema>${file.encoding.headers.map((h) => `<MiningField name="${esc(h)}" usageType="active"/>`).join("")}<MiningField name="${esc(file.targetColumn)}" usageType="target"/></MiningSchema>`;

/** The categories a model's trees split on, by feature. */
function treeCategories(trees: readonly TreeNode[]): Record<number, string[]> {
  const out: Record<number, Set<string>> = {};
  const visit = (n: TreeNode): void => {
    if (n.leaf) return;
    if (n.type === "categorical") for (const k of Object.keys(n.children ?? {})) (out[n.featureIdx as number] ??= new Set()).add(k);
    Object.values(n.children ?? {}).forEach(visit);
  };
  trees.forEach(visit);
  return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, [...v].sort()]));
}

function largestChildKey(n: TreeNode): string {
  let best = "";
  let size = -1;
  for (const [k, c] of Object.entries(n.children ?? {})) if (c.samples > size) {
    size = c.samples;
    best = k;
  }
  return best;
}

/** A TreeNode as PMML Nodes. `score` reads a leaf's value; `distribution` lists the class counts of a leaf. */
function nodeXml(file: ClassicalModelFile, n: TreeNode, predicate: string, id: { next: number }, leafScore: (leaf: TreeNode) => string, distribution?: (leaf: TreeNode) => string): string {
  const mine = id.next++;
  if (n.leaf) return `<Node id="${mine}" score="${esc(leafScore(n))}" recordCount="${n.samples}">${predicate}${distribution ? distribution(n) : ""}</Node>`;
  const feature = file.encoding.headers[n.featureIdx as number];
  const keys = Object.keys(n.children ?? {});
  const fallback = largestChildKey(n);
  // The children are written first (so their ids are known) with the default child recorded on this node.
  const defaultId = mine + 1 + keys.slice(0, keys.indexOf(fallback)).reduce((s, k) => s + countNodes((n.children as Record<string, TreeNode>)[k]), 0);
  const parts = keys.map((k) => {
    const child = (n.children as Record<string, TreeNode>)[k];
    const p = n.type === "numeric" ? `<SimplePredicate field="${esc(feature)}" operator="${k === "le" ? "lessOrEqual" : "greaterThan"}" value="${num(n.threshold as number)}"/>` : `<SimplePredicate field="${esc(feature)}" operator="equal" value="${esc(k)}"/>`;
    return nodeXml(file, child, p, id, leafScore, distribution);
  });
  return `<Node id="${mine}" recordCount="${n.samples}" defaultChild="${defaultId}">${predicate}${parts.join("")}</Node>`;
}

const countNodes = (n: TreeNode): number => 1 + Object.values(n.children ?? {}).reduce((s, c) => s + countNodes(c), 0);

const treeModelXml = (file: ClassicalModelFile, tree: TreeNode, functionName: "classification" | "regression", leafScore: (leaf: TreeNode) => string, distribution?: (leaf: TreeNode) => string): string =>
  `<TreeModel functionName="${functionName}" missingValueStrategy="defaultChild" noTrueChildStrategy="returnLastPrediction" splitCharacteristic="${hasMultiway(tree) ? "multiSplit" : "binarySplit"}">${miningSchema(file)}${nodeXml(file, tree, "<True/>", { next: 0 }, leafScore, distribution)}</TreeModel>`;

const hasMultiway = (n: TreeNode): boolean => !n.leaf && (n.type === "categorical" || Object.values(n.children ?? {}).some(hasMultiway));

const classScoreOf = (leaf: TreeNode): string => String(leaf.prediction);
const classDistribution = (classes: readonly string[]) => (leaf: TreeNode): string => {
  const counts = leaf.classCounts ?? {};
  return classes.map((c) => `<ScoreDistribution value="${esc(c)}" recordCount="${counts[c] ?? 0}"/>`).join("");
};

/** The model as a PMML document (a string). */
export function toPmml(file: ClassicalModelFile, options: { description?: string } = {}): string {
  const refusal = pmmlRefusal(file);
  if (refusal) throw new Error(refusal);
  const header = `<Header description="${esc(options.description ?? file.name)}"><Application name="DLWAY" version="1"/></Header>`;
  const classes = file.classes ?? [];
  const wrap = (categories: Record<number, string[]>, model: string): string =>
    `<?xml version="1.0" encoding="UTF-8"?>\n<PMML xmlns="http://www.dmg.org/PMML-4_4" version="4.4">${header}${dataDictionary(file, categories)}${model}</PMML>\n`;
  const m = file.model;
  switch (file.algorithm) {
    case "linear_regression": {
      const lin = m as unknown as LinearRegressionModel;
      const preds = lin.coefficients.map((c, j) => `<NumericPredictor name="${esc(file.encoding.headers[j])}" coefficient="${num(c)}"/>`).join("");
      return wrap({}, `<RegressionModel functionName="regression" algorithmName="linearRegression">${miningSchema(file)}<RegressionTable intercept="${num(lin.intercept)}">${preds}</RegressionTable></RegressionModel>`);
    }
    case "logistic_regression": {
      const lr = m as unknown as LogisticBinaryModel;
      const preds = lr.weights.map((c, j) => `<NumericPredictor name="${esc(file.encoding.headers[j])}" coefficient="${num(c)}"/>`).join("");
      return wrap({}, `<RegressionModel functionName="classification" algorithmName="logisticRegression" normalizationMethod="logit">${miningSchema(file)}<RegressionTable intercept="${num(lr.intercept)}" targetCategory="${esc(lr.classes[1])}">${preds}</RegressionTable><RegressionTable intercept="0.0" targetCategory="${esc(lr.classes[0])}"/></RegressionModel>`);
    }
    case "decision_tree_id3":
    case "decision_tree_c45": {
      const tree = (m as unknown as { tree: TreeNode }).tree;
      return wrap(treeCategories([tree]), treeModelXml(file, tree, "classification", classScoreOf, classDistribution(classes)));
    }
    case "random_forest_classifier":
    case "random_forest_regressor": {
      const forest = (m as unknown as ForestModel).forest;
      const regression = file.algorithm === "random_forest_regressor";
      const segments = forest.map((t, i) => `<Segment id="${i + 1}"><True/>${treeModelXml(file, t, regression ? "regression" : "classification", regression ? (l) => num(Number(l.prediction)) : classScoreOf, regression ? undefined : classDistribution(classes))}</Segment>`).join("");
      return wrap(treeCategories(forest), `<MiningModel functionName="${regression ? "regression" : "classification"}" algorithmName="randomForest">${miningSchema(file)}<Segmentation multipleModelMethod="${regression ? "average" : "majorityVote"}">${segments}</Segmentation></MiningModel>`);
    }
    case "adaboost": {
      // Each stump is a one-split tree whose two leaves vote for a class; the votes are weighted by the stump's alpha.
      const ada = m as unknown as AdaBoostModel;
      const stumps = ada.stumps.map((s, i) => {
        const feature = file.encoding.headers[s.featureIdx];
        const [yes, no] = s.polarity === 1 ? [ada.classes[1], ada.classes[0]] : [ada.classes[0], ada.classes[1]];
        const test = s.type === "numeric" ? [`<SimplePredicate field="${esc(feature)}" operator="lessOrEqual" value="${num(s.threshold as number)}"/>`, `<SimplePredicate field="${esc(feature)}" operator="greaterThan" value="${num(s.threshold as number)}"/>`] : [`<SimplePredicate field="${esc(feature)}" operator="equal" value="${esc(s.category)}"/>`, `<SimplePredicate field="${esc(feature)}" operator="notEqual" value="${esc(s.category)}"/>`];
        // A stump with no value to read abstains (nullPrediction), and the segmentation skips it.
        const tree = `<TreeModel functionName="classification" missingValueStrategy="nullPrediction" noTrueChildStrategy="returnNullPrediction">${miningSchema(file)}<Node id="0"><True/><Node id="1" score="${esc(yes)}">${test[0]}</Node><Node id="2" score="${esc(no)}">${test[1]}</Node></Node></TreeModel>`;
        return `<Segment id="${i + 1}" weight="${num(ada.alphas[i])}"><True/>${tree}</Segment>`;
      }).join("");
      const cats: Record<number, Set<string>> = {};
      ada.stumps.forEach((s) => s.type === "categorical" && (cats[s.featureIdx] ??= new Set()).add(String(s.category)));
      return wrap(Object.fromEntries(Object.entries(cats).map(([k, v]) => [k, [...v].sort()])), `<MiningModel functionName="classification" algorithmName="adaboost">${miningSchema(file)}<Segmentation multipleModelMethod="weightedMajorityVote" missingPredictionTreatment="skipSegment">${stumps}</Segmentation></MiningModel>`);
    }
    case "gradient_boosting": {
      const gb = m as unknown as GradientBoostingModel;
      const all = gb.trees.flat();
      const sums = gb.initial.map((_, k) => {
        const segments = gb.trees.map((round, t) => `<Segment id="${t + 1}" weight="${num(gb.learningRate)}"><True/>${treeModelXml(file, round[k], "regression", (l) => num(Number(l.prediction)))}</Segment>`).join("");
        return `<MiningModel functionName="regression"><MiningSchema>${file.encoding.headers.map((h) => `<MiningField name="${esc(h)}"/>`).join("")}</MiningSchema><Output><OutputField name="boost${k}" optype="continuous" dataType="double" feature="predictedValue"/></Output><Segmentation multipleModelMethod="weightedSum">${segments}</Segmentation></MiningModel>`;
      });
      const regressionFinal = (k: number): string => `<RegressionTable intercept="${num(gb.initial[k])}"${gb.loss === "squared" ? "" : ` targetCategory="${esc(gb.loss === "logistic" ? classes[1] : classes[k])}"`}><NumericPredictor name="boost${k}" coefficient="1.0"/></RegressionTable>`;
      const finalTables = gb.loss === "logistic" ? `${regressionFinal(0)}<RegressionTable intercept="0.0" targetCategory="${esc(classes[0])}"/>` : gb.initial.map((_, k) => regressionFinal(k)).join("");
      const finalSchema = `<MiningSchema>${gb.initial.map((_, k) => `<MiningField name="boost${k}"/>`).join("")}<MiningField name="${esc(file.targetColumn)}" usageType="target"/></MiningSchema>`;
      const final = `<RegressionModel functionName="${gb.loss === "squared" ? "regression" : "classification"}" normalizationMethod="${gb.loss === "squared" ? "none" : gb.loss === "logistic" ? "logit" : "softmax"}">${finalSchema}${finalTables}</RegressionModel>`;
      const chain = [...sums, final].map((model, i) => `<Segment id="${i + 1}"><True/>${model}</Segment>`).join("");
      return wrap(treeCategories(all), `<MiningModel functionName="${gb.loss === "squared" ? "regression" : "classification"}" algorithmName="gradientBoosting">${miningSchema(file)}<Segmentation multipleModelMethod="modelChain">${chain}</Segmentation></MiningModel>`);
    }
    case "naive_bayes_gaussian": {
      const nb = m as unknown as NaiveBayesModel;
      const inputs = nb.numericIdxs.map((j, k) => `<BayesInput fieldName="${esc(file.encoding.headers[j])}">${nb.params.map((p) => `<TargetValueStat value="${esc(p.class)}"><GaussianDistribution mean="${num((p.means as number[])[k])}" variance="${num((p.vars as number[])[k])}"/></TargetValueStat>`).join("")}</BayesInput>`).join("");
      const counts = nb.params.map((p) => `<TargetValueCount value="${esc(p.class)}" count="${num(p.prior * 1e6)}"/>`).join("");
      return wrap({}, `<NaiveBayesModel functionName="classification" threshold="1e-9">${miningSchema(file)}<BayesInputs>${inputs}</BayesInputs><BayesOutput fieldName="${esc(file.targetColumn)}"><TargetValueCounts>${counts}</TargetValueCounts></BayesOutput></NaiveBayesModel>`);
    }
  }
  throw new Error("That model cannot be written as PMML.");
}

// ---- reading ----------------------------------------------------------------------------------------------------------------------------

type Node = Record<string, unknown>;
const arr = <T,>(v: T | T[] | undefined): T[] => (v === undefined ? [] : Array.isArray(v) ? v : [v]);

// The XML reader is only loaded when a PMML file is read (a heavy package, see scripts/check-bundle-discipline.mjs); writing a model needs none.
const makeParser = async () => new (await import("fast-xml-parser")).XMLParser({ ignoreAttributes: false, attributeNamePrefix: "@", parseAttributeValue: false, parseTagValue: false, isArray: (name) => ["DataField", "Value", "MiningField", "Node", "Segment", "RegressionTable", "NumericPredictor", "ScoreDistribution", "BayesInput", "TargetValueStat", "TargetValueCount", "OutputField"].includes(name) });

const attr = (n: Node, name: string): string | undefined => (n[`@${name}`] === undefined ? undefined : String(n[`@${name}`]));

function readTreeNode(node: Node, featureOf: (field: string) => number): TreeNode {
  const children = arr(node.Node as Node[]);
  const dist = arr(node.ScoreDistribution as Node[]);
  const samples = Number(attr(node, "recordCount") ?? 0) || 0;
  const classCounts = dist.length ? Object.fromEntries(dist.map((d) => [attr(d, "value") as string, Number(attr(d, "recordCount") ?? 0)])) : undefined;
  if (children.length === 0) {
    const score = attr(node, "score") ?? "";
    const asNumber = Number(score);
    return { leaf: true, prediction: classCounts || !Number.isFinite(asNumber) || score === "" ? score : asNumber, samples, ...(classCounts ? { classCounts } : { value: Number.isFinite(asNumber) ? asNumber : undefined }) };
  }
  const first = children[0].SimplePredicate as Node;
  const featureIdx = featureOf(attr(first, "field") as string);
  const operator = attr(first, "operator");
  const out: TreeNode = { leaf: false, samples, featureIdx, children: {}, type: operator === "equal" ? "categorical" : "numeric" };
  if (classCounts) out.classCounts = classCounts;
  for (const child of children) {
    const p = child.SimplePredicate as Node;
    const op = attr(p, "operator");
    const key = out.type === "numeric" ? (op === "lessOrEqual" ? "le" : "gt") : (attr(p, "value") as string);
    if (out.type === "numeric") out.threshold = Number(attr(p, "value"));
    (out.children as Record<string, TreeNode>)[key] = readTreeNode(child, featureOf);
  }
  return out;
}

/** The model a PMML document describes, as a saved classical model. Throws a message when it holds a model this reader does not know. */
export async function fromPmml(xml: string, options: { name?: string } = {}): Promise<ClassicalModelFile> {
  const doc = (await makeParser()).parse(xml) as { PMML?: Node };
  const pmml = doc.PMML;
  if (!pmml) throw new Error("This is not a PMML document (no PMML element).");
  const fields = arr(((pmml.DataDictionary ?? {}) as Node).DataField as Node[]);
  const kind = ["RegressionModel", "TreeModel", "MiningModel", "NaiveBayesModel"].find((k) => pmml[k] !== undefined);
  if (!kind) throw new Error("This PMML document holds a model this reader does not know: it reads RegressionModel, TreeModel, MiningModel and NaiveBayesModel.");
  const model = pmml[kind] as Node;
  const schema = arr(((model.MiningSchema ?? {}) as Node).MiningField as Node[]);
  const targetField = schema.find((f) => attr(f, "usageType") === "target");
  const target = attr(targetField ?? {}, "name") ?? attr(fields[fields.length - 1] ?? {}, "name") ?? "target";
  const active = schema.filter((f) => attr(f, "usageType") !== "target" && attr(f, "usageType") !== "predicted").map((f) => attr(f, "name") as string);
  const dictionary = new Map(fields.map((f) => [attr(f, "name") as string, f]));
  const isNumeric = active.map((n) => attr(dictionary.get(n) ?? {}, "optype") === "continuous");
  const featureOf = (field: string): number => {
    const i = active.indexOf(field);
    if (i < 0) throw new Error(`The model splits on "${field}", which its mining schema does not list.`);
    return i;
  };
  const targetInfo = dictionary.get(target) ?? {};
  const classes = arr(targetInfo.Value as Node[]).map((v) => attr(v, "value") as string);
  const functionName = attr(model, "functionName") as string;
  const task: "classification" | "regression" = functionName === "regression" ? "regression" : "classification";
  // A regression's predictors are read as numbers (a blank is 0), as the linear scorers expect.
  const encoding = kind === "RegressionModel" ? ({ mode: "numeric" as const, headers: active } as ClassicalModelFile["encoding"]) : { mode: "mixed" as const, headers: active, isNumeric };
  const base = { format: CLASSICAL_FORMAT, formatVersion: CLASSICAL_FORMAT_VERSION, task, name: options.name ?? "PMML model", seed: 0, targetColumn: target, trainRows: 0, encoding, ...(task === "classification" ? { classes } : {}) };
  const file = (algorithm: ClassicalModelFile["algorithm"], fitted: Record<string, unknown>): ClassicalModelFile => ({ ...base, algorithm, model: fitted } as ClassicalModelFile);

  if (kind === "RegressionModel") {
    const tables = arr(model.RegressionTable as Node[]);
    const weights = (t: Node): number[] => active.map((n) => Number(attr(arr(t.NumericPredictor as Node[]).find((p) => attr(p, "name") === n) ?? {}, "coefficient") ?? 0));
    if (task === "regression") return file("linear_regression", { intercept: Number(attr(tables[0], "intercept") ?? 0), coefficients: weights(tables[0]) });
    if (attr(model, "normalizationMethod") !== "logit" || tables.length !== 2) throw new Error("Only a logistic (logit) regression with two classes is read.");
    const main = tables.find((t) => arr(t.NumericPredictor as Node[]).length > 0) ?? tables[0];
    const positive = attr(main, "targetCategory") as string;
    const ordered = [classes.find((c) => c !== positive) ?? "", positive];
    return { ...file("logistic_regression", { classes: ordered, intercept: Number(attr(main, "intercept") ?? 0), weights: weights(main), threshold: 0.5 }), classes: ordered };
  }
  if (kind === "TreeModel") {
    const tree = readTreeNode((model.Node as Node[])[0], featureOf);
    return file("decision_tree_c45", { classes, tree });
  }
  if (kind === "MiningModel") {
    const segmentation = model.Segmentation as Node;
    const method = attr(segmentation, "multipleModelMethod");
    const segments = arr(segmentation.Segment as Node[]);
    if (method === "majorityVote" || method === "average") {
      const forest = segments.map((s) => readTreeNode(((s.TreeModel as Node).Node as Node[])[0], featureOf));
      return file(task === "regression" ? "random_forest_regressor" : "random_forest_classifier", { ...(task === "classification" ? { classes } : {}), forest });
    }
    if (method === "weightedMajorityVote") {
      const stumps = segments.map((s) => {
        const root = ((s.TreeModel as Node).Node as Node[])[0];
        const [first] = arr(root.Node as Node[]);
        const p = first.SimplePredicate as Node;
        const op = attr(p, "operator");
        const featureIdx = featureOf(attr(p, "field") as string);
        const yes = attr(first, "score");
        return op === "equal" ? { type: "categorical" as const, featureIdx, category: attr(p, "value") as string, polarity: (yes === classes[1] ? 1 : -1) as 1 | -1 } : { type: "numeric" as const, featureIdx, threshold: Number(attr(p, "value")), polarity: (yes === classes[1] ? 1 : -1) as 1 | -1 };
      });
      return file("adaboost", { classes, stumps, alphas: segments.map((s) => Number(attr(s, "weight") ?? 1)) });
    }
    if (method === "modelChain") {
      const parts = segments.map((s) => (s.MiningModel ?? s.RegressionModel) as Node);
      const finalModel = parts[parts.length - 1];
      const sums = parts.slice(0, -1);
      const trees = sums.map((m) => arr(((m.Segmentation as Node).Segment) as Node[]).map((s) => readTreeNode(((s.TreeModel as Node).Node as Node[])[0], featureOf)));
      const rounds = trees[0].length;
      const learningRate = Number(attr(arr(((sums[0].Segmentation as Node).Segment) as Node[])[0], "weight") ?? 1);
      const tables = arr(finalModel.RegressionTable as Node[]);
      const loss = attr(finalModel, "normalizationMethod") === "softmax" ? "softmax" : attr(finalModel, "normalizationMethod") === "logit" ? "logistic" : "squared";
      const initial = loss === "logistic" ? [Number(attr(tables.find((t) => arr(t.NumericPredictor as Node[]).length > 0) as Node, "intercept"))] : tables.map((t) => Number(attr(t, "intercept")));
      const byRound = Array.from({ length: rounds }, (_, t) => trees.map((perOutput) => perOutput[t]));
      return file("gradient_boosting", { loss, initial, learningRate, trees: byRound, rounds, ...(task === "classification" ? { classes } : {}) });
    }
    throw new Error(`A MiningModel that combines its parts by "${method}" is not read.`);
  }
  // Gaussian naive Bayes.
  const inputs = arr(((model.BayesInputs ?? {}) as Node).BayesInput as Node[]);
  const counts = arr((((model.BayesOutput ?? {}) as Node).TargetValueCounts as Node | undefined)?.TargetValueCount as Node[]);
  const total = counts.reduce((s, c) => s + Number(attr(c, "count")), 0) || 1;
  const params = classes.map((c) => ({
    class: c,
    prior: Number(attr(counts.find((x) => attr(x, "value") === c) ?? {}, "count") ?? 0) / total,
    means: inputs.map((i) => Number(attr(((arr(i.TargetValueStat as Node[]).find((s) => attr(s, "value") === c) ?? {}).GaussianDistribution ?? {}) as Node, "mean"))),
    vars: inputs.map((i) => Number(attr(((arr(i.TargetValueStat as Node[]).find((s) => attr(s, "value") === c) ?? {}).GaussianDistribution ?? {}) as Node, "variance"))),
  }));
  return file("naive_bayes_gaussian", { classes, variant: "gaussian", numericIdxs: inputs.map((i) => featureOf(attr(i, "fieldName") as string)), params });
}

