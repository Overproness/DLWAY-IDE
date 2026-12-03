// Whether, and how, a base model can be fine-tuned on a dataset — decided as soon as both are chosen,
// with the reason, rather than at the last step. Pure; replaces lib/ml/fineTuneEligibility.ts.
//
// A plan names the path that applies (continue training in the browser, export a script, or neither)
// and lists findings: what stops a run (blocking), what the person should know before it (warning),
// and what is simply so (info). Every row left out, value coerced or class unseen shows up here as a
// count, before the run and not only after it.

import type { HFModelSelection } from "@/lib/ml/huggingFacePipeline";
import type { ModelArtifactFile } from "@/lib/ml/modelArtifact";
import type { ModelRegistryEntry } from "@/lib/ml/modelRegistry";
import { FINE_TUNE_MAX_ROWS } from "./defaults";
import { describeProjectModel, withTarget, type ProjectModelFacts, type RecordedModel } from "./model";
import { featureProblems, prepareFineTuneRows, type PreparedRows, type Row } from "./rows";

export type BaseChoice =
  | { source: "project"; entry: ModelRegistryEntry; /** Null while the model is still being read. */ artifact: ModelArtifactFile | null; recorded?: RecordedModel }
  | { source: "huggingface"; selection: HFModelSelection };

export interface DatasetChoice {
  name: string;
  headers: readonly string[];
  records: readonly Row[];
}

export type Severity = "blocking" | "warning" | "info";

export interface Finding {
  id: string;
  severity: Severity;
  message: string;
}

export type Method = "continue" | "export-script" | "unsupported" | "undecided";

export interface PlanInput {
  base: BaseChoice | null;
  dataset: DatasetChoice | null;
  /** The column to fit against, for a model with one output that does not record it. */
  targetColumn?: string | null;
  /** Share held out for validation when the data has no split of its own. */
  valFraction?: number;
  seed?: number;
}

export interface FineTunePlan {
  method: Method;
  /** One sentence on why this path, and what it means. */
  reason: string;
  findings: Finding[];
  /** The model's facts, once its artifact is read; with the chosen target applied. */
  facts: ProjectModelFacts | null;
  prepared: PreparedRows | null;
  /** No blocking finding: a run can start (or a script be made). */
  ready: boolean;
}

const finding = (id: string, severity: Severity, message: string): Finding => ({ id, severity, message });
const plural = (n: number, noun: string) => `${n.toLocaleString()} ${noun}${n === 1 ? "" : "s"}`;

/** The column holding a train / val partition, when the data has one with those values. */
export function findSplitColumn(dataset: DatasetChoice & { mlSchema?: { roles?: { name: string; role: string }[] } }): string | null {
  // The column the Schema Editor marks as the split comes first, then one named "split".
  const name = dataset.mlSchema?.roles?.find((role) => role.role === "split" && dataset.headers.includes(role.name))?.name ?? dataset.headers.find((header) => header.trim().toLowerCase() === "split");
  if (!name) return null;
  const values = new Set(dataset.records.map((record) => String(record[name] ?? "").trim().toLowerCase()));
  return values.has("train") && values.has("val") ? name : null;
}

function noModelYet(reason: string): FineTunePlan {
  return { method: "undecided", reason, findings: [], facts: null, prepared: null, ready: false };
}

function planProjectModel(base: Extract<BaseChoice, { source: "project" }>, input: PlanInput): FineTunePlan {
  const { entry, artifact } = base;
  const encoder = artifact?.encoder ?? entry.encoder;
  if (encoder) {
    return {
      method: "unsupported",
      reason: `This model is a head on the encoder ${encoder.modelId}: its input is that encoder's ${encoder.dimension} numbers for a ${encoder.kind === "text" ? "text" : "picture"}, not the columns of a table. It cannot be continued here. To tune a head again, choose the encoder under Hugging Face Hub and a dataset again.`,
      findings: [],
      facts: null,
      prepared: null,
      ready: false,
    };
  }
  if (entry.modality.input !== "tabular") {
    return {
      method: "unsupported",
      reason: `This model takes ${entry.modality.input} input. DLWAY can fine-tune tabular models it trained, in the browser; for other kinds there is nothing it can run or export yet.`,
      findings: [],
      facts: null,
      prepared: null,
      ready: false,
    };
  }
  if (!artifact) return { ...noModelYet("Reading the model…"), method: "continue" };

  const read = describeProjectModel(artifact, base.recorded);
  const facts = input.targetColumn && !read.multi ? withTarget(read, input.targetColumn) : read;
  const reason = "A tabular model you trained here: training continues from its weights, in this browser, with live metrics. The result is a new model; this one is not changed.";
  const findings: Finding[] = [];
  const block = (id: string, message: string) => findings.push(finding(id, "blocking", message));
  const warn = (id: string, message: string) => findings.push(finding(id, "warning", message));
  const note = (id: string, message: string) => findings.push(finding(id, "info", message));

  if (facts.featureNames.length === 0) block("no-features", "This model was saved without its input column names, so there is no way to tell which columns of a dataset feed it. Train it again in the Model Builder to record them.");
  if (!input.dataset) {
    return { method: "continue", reason, findings, facts, prepared: null, ready: false };
  }
  const { dataset } = input;
  const headers = new Set(dataset.headers);

  const missing = facts.featureNames.filter((name) => !headers.has(name));
  if (missing.length > 0) block("missing-features", `The dataset has no column ${missing.map((name) => `“${name}”`).join(", ")}, which this model takes as input.`);

  for (const head of facts.heads) {
    if (!head.targetColumn) block("no-target", `This model does not record what it predicts. Choose the column to fit it against.`);
    else if (!headers.has(head.targetColumn)) block(`missing-target:${head.targetColumn}`, `The dataset has no column “${head.targetColumn}” to fit ${facts.multi ? `the “${head.name}” output` : "the model"} against.`);
    else if (!head.regression && head.classNames.length < 2) block(`no-classes:${head.targetColumn}`, `${facts.multi ? `The “${head.name}” output` : "This model"} does not record its class labels, so a label in the data cannot be matched to an output.`);
  }
  if (input.dataset.records.length > FINE_TUNE_MAX_ROWS) block("too-many-rows", `The dataset has ${plural(dataset.records.length, "row")}; fine-tuning in the browser is limited to ${FINE_TUNE_MAX_ROWS.toLocaleString()}.`);
  if (findings.some((f) => f.severity === "blocking")) return { method: "continue", reason, findings, facts, prepared: null, ready: false };

  const splitColumn = findSplitColumn(dataset);
  const partitions = splitColumn ? dataset.records.map((record) => String(record[splitColumn] ?? "").trim().toLowerCase()) : null;
  const prepared = prepareFineTuneRows({ records: dataset.records, heads: facts.heads, partitions, valFraction: input.valFraction, seed: input.seed });

  if (prepared.train.length === 0) {
    block("no-train-rows", `No row can be trained on${prepared.droppedMissingTarget + prepared.droppedUnseenLabel > 0 ? ` (${plural(prepared.droppedMissingTarget + prepared.droppedUnseenLabel, "row")} left out for a missing or unknown target)` : ""}.`);
    return { method: "continue", reason, findings, facts, prepared, ready: false };
  }

  const trouble = featureProblems(prepared.train, facts.featureNames);
  if (trouble.text) block("text-feature", `The column “${trouble.text.column}” is not numeric (it holds “${trouble.text.example}”). Encode it in a PrepFlow step first, or the model would train on a column of zeros.`);
  for (const [column, count] of Object.entries(trouble.blanks)) warn(`blank:${column}`, `${plural(count, "row")} have no value in “${column}”; they are trained as 0.`);

  const targetName = facts.multi ? "one of the targets" : `“${facts.heads[0].targetColumn}”`;
  if (prepared.droppedMissingTarget > 0) warn("dropped-missing", `${plural(prepared.droppedMissingTarget, "row")} have no value in ${targetName} and are left out.`);
  if (prepared.droppedUnseenLabel > 0) warn("dropped-unseen", `${plural(prepared.droppedUnseenLabel, "row")} have ${facts.heads[0].regression ? "a target that is not a number" : "a label the model has no class for"} and are left out.`);
  if (prepared.leftOut > 0) note("left-out", `${plural(prepared.leftOut, "row")} in other partitions (such as test) are not used.`);

  if (prepared.val.length === 0) warn("no-validation", "There are no validation rows, so there will be no early stopping and no comparison with the base model. Add more rows, or a train / val split column.");
  else if (prepared.val.length < 5) warn("few-validation", `Only ${plural(prepared.val.length, "row")} to validate on: the comparison with the base model will say little.`);
  note("split", splitColumn ? `${plural(prepared.train.length, "row")} train, ${plural(prepared.val.length, "row")} validate, as the “${splitColumn}” column says.` : `${plural(prepared.train.length, "row")} train, ${plural(prepared.val.length, "row")} validate, held out at random from every class, the same way each time.`);

  if (prepared.classCounts) {
    const counts = Object.entries(prepared.classCounts);
    const empty = counts.filter(([, n]) => n === 0).map(([name]) => name);
    if (empty.length > 0) warn("classes-absent", `No training row is ${empty.length === 1 ? "class" : "classes"} ${empty.map((name) => `“${name}”`).join(", ")}; the model may forget ${empty.length === 1 ? "it" : "them"}.`);
    const present = counts.filter(([, n]) => n > 0);
    if (present.length > 1) {
      const [rarest, fewest] = present.reduce((a, b) => (b[1] < a[1] ? b : a));
      const most = Math.max(...present.map(([, n]) => n));
      if (fewest * 10 < most) warn("imbalance", `The classes are uneven: “${rarest}” has ${plural(fewest, "training row")} against ${most.toLocaleString()} for the commonest.`);
    }
  }
  return { method: "continue", reason, findings, facts, prepared, ready: !findings.some((f) => f.severity === "blocking") };
}

function planHubModel(input: PlanInput): FineTunePlan {
  const reason =
    "Tuning a transformer's own weights takes a GPU, which the Studio does not run for you. DLWAY writes a ready-to-run fine-tuning script (transformers + LoRA) for Colab, a GPU machine or a notebook. It does not run it, and no model comes back to the project.";
  const findings: Finding[] = [];
  if (!input.dataset) return { method: "export-script", reason, findings, facts: null, prepared: null, ready: false };
  if (input.dataset.records.length === 0) findings.push(finding("no-rows", "blocking", "The dataset has no rows."));
  return { method: "export-script", reason, findings, facts: null, prepared: null, ready: !findings.some((f) => f.severity === "blocking") };
}

export function planFineTune(input: PlanInput): FineTunePlan {
  if (!input.base) return noModelYet("Choose a base model to see how it can be fine-tuned.");
  return input.base.source === "project" ? planProjectModel(input.base, input) : planHubModel(input);
}
