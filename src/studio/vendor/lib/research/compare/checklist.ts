// The comparability checklist (M9, §4.3): is what the paper measured what was measured here? Each item reads Matches, Differs (with both values) or Unknown (the paper does not say). A difference is
// computed between a paper's number and ours only when no item that has to match Differs. This is the module's standing rule: a number is never put beside another on one scale until the protocol
// is known to be the same.

import { aliasKey, matchDataset } from "../datasets/registry";

export interface Protocol {
  dataset: { name: string | null };
  split: { kind: "official" | "random" | "kfold" | "other" | null; testRows?: number | null; description?: string | null };
  metric: { name: string | null; split: "train" | "validation" | "test" | null; averaging: string | null };
  model: { variant: string | null; parameters: number | null; /** A variant made in DLWAY: never the paper's model. */ changed?: boolean };
  preprocessing: { normalization: string | null; mean?: number[] | null; std?: number[] | null };
  /** The augmentation operations, as DLWAY names them (`flip`, `pad_crop`), and anything else a paper used under `other:<what>`. Null when not said. */
  augmentation: string[] | null;
  budget: { epochs: number | null };
  /** "single-crop", "ten-crop", "tta", "ensemble": how the number was evaluated. Null when not said. */
  evaluation: string | null;
  /** Shown, never compared. */
  runs?: number | null;
  hardware?: string | null;
}

export type ItemId = "dataset" | "split" | "metric" | "model" | "preprocessing" | "augmentation" | "budget" | "evaluation" | "runs" | "hardware";
export type ItemStatus = "matches" | "differs" | "unknown";

export interface ChecklistItem {
  id: ItemId;
  label: string;
  /** A difference here makes the two not comparable. */
  mustMatch: boolean;
  status: ItemStatus;
  paper: string | null;
  ours: string | null;
  /** Why it differs, or what was assumed when it is unknown. */
  note: string | null;
}

const say = (value: unknown) => (value === null || value === undefined || value === "" ? null : String(value));
const same = (a: string | null, b: string | null) => (a === null || b === null ? null : aliasKey(a) === aliasKey(b));
const close = (a: number[] | null | undefined, b: number[] | null | undefined, tol = 2e-3) => !a || !b ? null : a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) <= tol);

function item(id: ItemId, label: string, mustMatch: boolean, paper: string | null, ours: string | null, result: boolean | null, differs: string, unknown: string): ChecklistItem {
  const status: ItemStatus = result === null ? "unknown" : result ? "matches" : "differs";
  return { id, label, mustMatch, status, paper, ours, note: status === "differs" ? differs : status === "unknown" ? unknown : null };
}

export function buildChecklist(paper: Protocol, ours: Protocol): ChecklistItem[] {
  const items: ChecklistItem[] = [];

  // The dataset: the same benchmark, not the same name.
  const paperDataset = paper.dataset.name ? matchDataset(paper.dataset.name) : null;
  const ourDataset = ours.dataset.name ? matchDataset(ours.dataset.name) : null;
  const datasetResult = paperDataset && ourDataset ? paperDataset.id === ourDataset.id : same(paper.dataset.name, ours.dataset.name);
  items.push(item("dataset", "Dataset", true, say(paperDataset?.name ?? paper.dataset.name), say(ourDataset?.name ?? ours.dataset.name), datasetResult, "The paper and this run used different datasets.", "The paper's dataset or this run's is not named, so they cannot be told apart."));

  const splitResult = paper.split.kind === null || ours.split.kind === null ? null : paper.split.kind === ours.split.kind && (paper.split.testRows == null || ours.split.testRows == null || paper.split.testRows === ours.split.testRows);
  const splitText = (p: Protocol["split"]) => say(p.kind ? `${{ official: "the official test set", random: "a random split", kfold: "cross-validation", other: "another protocol" }[p.kind]}${p.testRows ? ` (${p.testRows.toLocaleString("en-US")} rows)` : ""}` : null);
  items.push(item("split", "Split protocol", true, splitText(paper.split), splitText(ours.split), splitResult, "The two were measured on different rows.", "The paper does not say how it split the data."));

  const metricResult = paper.metric.name === null || ours.metric.name === null ? null : aliasKey(paper.metric.name) === aliasKey(ours.metric.name) && (paper.metric.split === null || ours.metric.split === null || paper.metric.split === ours.metric.split) && (paper.metric.averaging === null || ours.metric.averaging === null || paper.metric.averaging === ours.metric.averaging);
  const metricText = (m: Protocol["metric"]) => say(m.name ? `${m.name}${m.split ? ` on ${m.split}` : ""}${m.averaging && m.averaging !== "none" ? `, ${m.averaging}-averaged` : ""}` : null);
  items.push(item("metric", "Metric", true, metricText(paper.metric), metricText(ours.metric), metricResult, "The metric, the split it is measured on or how it is averaged differs.", "The paper does not say which split its number is measured on."));

  const bothParams = paper.model.parameters !== null && ours.model.parameters !== null;
  const paramsOk = bothParams ? Math.abs(paper.model.parameters! - ours.model.parameters!) / paper.model.parameters! <= 0.01 : null;
  const variantOk = same(paper.model.variant, ours.model.variant);
  const modelResult = ours.model.changed || variantOk === false || paramsOk === false ? false : variantOk === null && paramsOk === null ? null : true;
  items.push(item("model", "Model", true, say([paper.model.variant, paper.model.parameters ? `${paper.model.parameters.toLocaleString("en-US")} parameters` : null].filter(Boolean).join(", ")), say([ours.model.variant, ours.model.parameters ? `${ours.model.parameters.toLocaleString("en-US")} parameters` : null].filter(Boolean).join(", ")), modelResult, ours.model.changed ? "This is a variant made in DLWAY: a different model from the paper's." : paramsOk === false ? "The parameter counts differ by more than 1%." : "The model is another variant.", "The paper does not say which model variant or how many parameters."));

  const normText = (p: Protocol["preprocessing"]) => say(p.normalization ? `${p.normalization}${p.mean ? ` (mean ${p.mean.join(", ")})` : ""}` : null);
  const prepResult = paper.preprocessing.normalization === null || ours.preprocessing.normalization === null ? null : paper.preprocessing.normalization === ours.preprocessing.normalization && (close(paper.preprocessing.mean, ours.preprocessing.mean) ?? true) && (close(paper.preprocessing.std, ours.preprocessing.std) ?? true);
  items.push(item("preprocessing", "Preprocessing", true, normText(paper.preprocessing), normText(ours.preprocessing), prepResult, "The inputs are normalised differently.", "The paper does not say how it prepared its inputs."));

  const paperOther = paper.augmentation?.filter((op) => op.startsWith("other:")) ?? [];
  const augText = (ops: string[] | null) => (ops === null ? null : ops.length === 0 ? "none" : ops.map((op) => op.replace(/^other:/, "")).join(", "));
  const augResult = paper.augmentation === null || ours.augmentation === null ? null : paperOther.length > 0 ? false : [...paper.augmentation].sort().join("|") === [...ours.augmentation].sort().join("|");
  items.push(item("augmentation", "Augmentation", true, augText(paper.augmentation), augText(ours.augmentation), augResult, paperOther.length > 0 ? `The paper also used ${paperOther.map((op) => op.replace(/^other:/, "")).join(", ")}, which DLWAY does not implement, so the training was not the same.` : "The augmentation differs.", "The paper does not say whether it used augmentation."));

  const epochsOk = paper.budget.epochs === null || ours.budget.epochs === null ? null : Math.abs(paper.budget.epochs - ours.budget.epochs) <= 1;
  items.push(item("budget", "Training budget", true, say(paper.budget.epochs !== null ? `${paper.budget.epochs} epochs` : null), say(ours.budget.epochs !== null ? `${ours.budget.epochs} epochs` : null), epochsOk, "The two trained for a different number of epochs.", "The paper does not say how long it trained."));

  items.push(item("evaluation", "Evaluation", true, paper.evaluation, ours.evaluation, same(paper.evaluation, ours.evaluation), "The paper's number was measured another way (more than one crop, an ensemble, test-time augmentation).", "The paper does not say how its number was evaluated."));

  // Shown, never compared.
  items.push({ id: "runs", label: "Runs", mustMatch: false, status: "unknown", paper: paper.runs ? `${paper.runs}` : null, ours: ours.runs ? `${ours.runs}` : null, note: null });
  items.push({ id: "hardware", label: "Hardware", mustMatch: false, status: "unknown", paper: say(paper.hardware), ours: say(ours.hardware), note: null });
  return items;
}

/** The items that make the two not comparable. */
export const blockers = (items: ChecklistItem[]) => items.filter((entry) => entry.mustMatch && entry.status === "differs");
