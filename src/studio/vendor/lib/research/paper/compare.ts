// The paper against the runs of this project (M9, §4.3): which runs repeat the experiment, what the paper measured and what was measured here, and the comparison of each confirmed number.
// A fact neither the paper, the run nor the person said stays unsaid (Unknown in the checklist), never filled in with a likely value.

import { compareToPaper, type PaperComparison } from "../compare/compare";
import { canonicalName, toComparable } from "../compare/metrics";
import type { Protocol } from "../compare/checklist";
import { confirmedOf, toReportedResult } from "./facts";
import { REGISTRY } from "../datasets/registry";
import { fingerprint } from "../hash";
import { BASELINE_LABEL } from "../baselines/models";
import type { Experiment, GenerationManifest, PaperFacts, PaperProtocolAnswer, ReportedEntry, ResearchRun, ResearchSpec } from "../types";

export const emptyAnswer = (experimentId: string): PaperProtocolAnswer => ({ experimentId, split: null, augmentation: null, evaluation: null, parameters: null, variant: null, boundDataset: null, boundSplitOfficial: false });
export const answerOf = (facts: PaperFacts, experimentId: string) => facts.protocols.find((p) => p.experimentId === experimentId) ?? emptyAnswer(experimentId);

/** The split protocol the paper's own words name, or null when they do not. */
export function guessSplit(text: string): Protocol["split"]["kind"] {
  if (/cross[- ]?validation|\b\d+[- ]fold\b/i.test(text)) return "kfold";
  if (/official|standard (train(ing)?[\s/]*(and\s*)?test|split)|predefined (train|split)|provided test set/i.test(text)) return "official";
  if (/random(ly)? (split|partition|hold)|\b\d{2}\s*[/:]\s*\d{2}\b|\b\d{1,2}% (of the data )?(for )?test/i.test(text)) return "random";
  return null;
}

/** The augmentation the paper's words name: `[]` for "no augmentation", null when they say nothing about it. */
export function guessAugmentation(text: string): string[] | null {
  if (/\bno (data )?augmentation|without (data )?augmentation/i.test(text)) return [];
  const found: string[] = [];
  // What an extraction recorded as having no setting here (merge.ts).
  const named = [...text.matchAll(/other augmentation:\s*([^;]+)/gi)].map((m) => `other:${m[1].trim().replace(/\.+$/, "")}`);
  text = text.replace(/other augmentation:[^;]*/gi, "");
  if (/flip/i.test(text)) found.push("flip");
  if (/pad(ded|ding)?[^.]{0,40}crop|random(ly)? crop/i.test(text)) found.push("pad_crop");
  if (/mixup/i.test(text)) found.push("other:mixup");
  if (/cut(out|mix)/i.test(text)) found.push("other:cutout or cutmix");
  if (/colou?r jitter|autoaugment|randaugment/i.test(text)) found.push("other:colour or automatic augmentation");
  found.push(...named);
  return found.length ? [...new Set(found)] : /augment/i.test(text) ? ["other:augmentation as described"] : null;
}

/** What the paper did to its training pictures: what it was extracted as saying, and what its words name. A setting changed here is not the paper's. */
export function paperAugmentation(experiment: Experiment, words: string): string[] | null {
  const stated = (path: string) => experiment.parameters[path]?.reportedCandidates[0]?.value;
  const settings = [...(stated("augmentFlip") === true ? ["flip"] : []), ...(Number(stated("augmentCrop")) > 0 ? ["pad_crop"] : [])];
  const guessed = guessAugmentation(words);
  return settings.length ? [...new Set([...settings, ...(guessed ?? [])])] : guessed;
}

/** Which normalisation the paper's words name beyond "standardised". */
function normalizationIn(words: string): string | null {
  if (/per[- ]pixel mean/i.test(words)) return "pixel_mean";
  if (/per[- ]channel|channel[- ]wise|channel means?\b/i.test(words)) return "per_channel";
  return null;
}

function guessEvaluation(text: string): string | null {
  if (/ten[- ]crop|10[- ]crop/i.test(text)) return "ten-crop";
  if (/ensemble/i.test(text)) return "ensemble";
  if (/test[- ]time augmentation|\bTTA\b/i.test(text)) return "tta";
  if (/single[- ]crop/i.test(text)) return "single-crop";
  return null;
}

const reportedValueOf = (experiment: Experiment, path: string): unknown => {
  const value = experiment.parameters[path];
  return value && (value.origin === "reported" || value.origin === "user-override") ? value.effectiveValue : undefined;
};

export function paperProtocol(experiment: Experiment, entry: ReportedEntry, answer: PaperProtocolAnswer): Protocol {
  const words = [experiment.dataset.protocol, experiment.dataset.preprocessing, entry.conditions ?? ""].join(". ");
  const comparable = toComparable({ name: entry.metric, value: entry.value, unit: entry.unit });
  const epochs = reportedValueOf(experiment, "epochs");
  const normalization = normalizationIn(words) ?? reportedValueOf(experiment, "normalization");
  return {
    dataset: { name: experiment.dataset.name || null },
    split: { kind: answer.split ?? guessSplit(experiment.dataset.protocol), description: experiment.dataset.protocol || null },
    metric: { name: comparable.name, split: entry.split, averaging: entry.averaging },
    model: { variant: answer.variant ?? entry.variant, parameters: answer.parameters },
    preprocessing: { normalization: typeof normalization === "string" ? normalization : null },
    augmentation: answer.augmentation ?? paperAugmentation(experiment, words),
    budget: { epochs: typeof epochs === "number" ? epochs : null },
    evaluation: answer.evaluation ?? guessEvaluation(words),
  };
}

/** A run's metric that is the one the paper reports: the same name (after the paper's number is put on our scale), split and averaging. */
export function runMetric(run: ResearchRun, entry: ReportedEntry): { name: string; value: number; split: "train" | "validation" | "test"; averaging: string } | null {
  const wanted = toComparable({ name: entry.metric, value: entry.value, unit: entry.unit }).name;
  const matches = run.metrics.filter((m) => canonicalName(m.metric.name.replace(/^(macro|micro|weighted)_/i, "")) === wanted && m.metric.split === entry.split);
  const best = matches.find((m) => m.metric.averaging === entry.averaging) ?? (entry.averaging === "none" ? matches[0] : undefined) ?? matches[0];
  return best ? { name: wanted, value: best.value, split: best.metric.split, averaging: best.metric.averaging } : null;
}

export function ourProtocol(run: ResearchRun, entry: ReportedEntry, answer: PaperProtocolAnswer, parameters: number | null): Protocol {
  const metric = runMetric(run, entry);
  const epochs = new Set(run.history.map((row) => row.epoch)).size;
  const smoke = run.mode === "smoke";
  const splitColumn = typeof run.config.splitColumn === "string" && run.config.splitColumn !== "";
  // A downloaded benchmark is known without the person saying: its name, and its official test set.
  const source = REGISTRY.find((entry) => entry.id === run.config.datasetSource);
  return {
    dataset: { name: smoke ? "synthetic data (a smoke check)" : source?.name ?? answer.boundDataset },
    split: { kind: smoke ? "other" : source ? "official" : splitColumn ? (answer.boundSplitOfficial ? "official" : "other") : "random", testRows: run.predictions.length || null },
    metric: { name: metric?.name ?? null, split: metric?.split ?? null, averaging: metric?.averaging ?? null },
    model: { variant: null, parameters },
    preprocessing: { normalization: typeof run.config.normalization === "string" ? run.config.normalization : null },
    augmentation: [...(run.config.augmentFlip === true ? ["flip"] : []), ...(Number(run.config.augmentCrop) > 0 ? ["pad_crop"] : [])],
    budget: { epochs: epochs || null },
    evaluation: "single-crop",
    hardware: run.environment.gpu ?? run.environment.device ?? run.environment.backend ?? null,
  };
}

/** Trainable parameters of the generated network, from the compiled shapes the project carries; null for what is not counted (an estimator). */
export function parameterCount(generation: GenerationManifest | null): number | null {
  const file = generation?.files["configs/effective.json"];
  if (!file || generation?.target === "sklearn") return null;
  const doc = JSON.parse(file) as { compiled?: { layout: string; operations: { operation: { kind: string; params: Record<string, unknown> }; inputShapes: number[][]; shape: number[] }[] } };
  if (!doc.compiled) return null;
  const channels = (shape: number[]) => (shape.length === 1 ? shape[0] : doc.compiled!.layout === "NCHW" ? shape[0] : shape[shape.length - 1]);
  let total = 0;
  for (const { operation, inputShapes } of doc.compiled.operations) {
    const input = inputShapes[0] ?? [];
    const p = operation.params;
    if (operation.kind === "dense") {
      const inputs = input.reduce((a, b) => a * b, 1);
      total += inputs * Number(p.units) + (p.bias === false ? 0 : Number(p.units));
    } else if (operation.kind === "conv2d") {
      total += Number(p.kernelSize) ** 2 * channels(input) * Number(p.filters) + (p.bias === false ? 0 : Number(p.filters));
    } else if (operation.kind === "batchnorm") {
      total += p.affine === false ? 0 : 2 * channels(input);
    }
  }
  return Number.isFinite(total) ? total : null;
}

/** The runs that repeat the experiment now: the newest completed full run of it, with the others of its seed group. Verification repeats are not runs of their own. */
/** `same`: earlier revisions of the specification in which this experiment was exactly as it is now, whose runs therefore still count. */
export function comparisonRuns(spec: ResearchSpec, runs: ResearchRun[], experimentId: string, same?: ReadonlySet<string>): ResearchRun[] {
  const own = runs
    .filter((run) => run.experimentId === experimentId && (run.specHash === spec.hash || !!same?.has(run.specHash)) && run.mode === "full" && run.status === "completed" && !run.environment.verifyOf)
    .sort((a, b) => b.startedAt - a.startedAt);
  const newest = own[0];
  if (!newest) return [];
  return newest.environment.group ? own.filter((run) => run.environment.group === newest.environment.group) : [newest];
}

/** For each experiment, the revisions of the specification in which it was exactly as it is now: a revision that only changed something else (a figure, a variant) keeps its runs. */
export async function sameExperimentRevisions(spec: ResearchSpec, revisions: ResearchSpec[]): Promise<Record<string, Set<string>>> {
  const out: Record<string, Set<string>> = {};
  for (const experiment of spec.experiments) {
    const now = await fingerprint(experiment);
    out[experiment.id] = new Set();
    for (const revision of revisions) {
      const then = revision.sessionId === spec.sessionId ? revision.experiments.find((e) => e.id === experiment.id) : undefined;
      if (then && (await fingerprint(then)) === now) out[experiment.id].add(revision.hash);
    }
  }
  return out;
}

export interface PaperRow {
  entry: ReportedEntry;
  comparison: PaperComparison;
  runIds: string[];
  /** For a variant: its mean less the mean of our runs of the experiment it varies. */
  versusReproduction: number | null;
}

export function paperRows(spec: ResearchSpec, facts: PaperFacts, runs: ResearchRun[], generation: GenerationManifest | null, experimentId: string, same?: Record<string, ReadonlySet<string>>): PaperRow[] {
  const experiment = spec.experiments.find((e) => e.id === experimentId);
  if (!experiment) return [];
  // A variant is compared with the numbers the paper reports for the experiment it varies, and with our runs of that experiment.
  const source = experiment.variantOf ?? experimentId;
  const group = comparisonRuns(spec, runs, experimentId, same?.[experimentId]);
  const reproduced = experiment.variantOf ? comparisonRuns(spec, runs, source, same?.[source]) : [];
  const answer = answerOf(facts, source);
  // The parameter count is the generated project's, which counts only for the experiment it was generated for.
  const generated = generation && JSON.parse(generation.files["configs/effective.json"] ?? "{}").experimentId;
  const parameters = !generated || generated === experimentId ? parameterCount(generation) : null;
  return confirmedOf(facts, source).map((entry) => {
    const measured = group.map((run) => ({ run, metric: runMetric(run, entry) })).filter((item) => item.metric);
    const theirs = paperProtocol(experiment, entry, answer);
    const lead = measured[0]?.run ?? group[0];
    const ours: Protocol = lead ? ourProtocol(lead, entry, answer, parameters) : { dataset: { name: null }, split: { kind: null }, metric: { name: null, split: null, averaging: null }, model: { variant: null, parameters }, preprocessing: { normalization: null }, augmentation: null, budget: { epochs: null }, evaluation: null };
    const name = measured[0]?.metric?.name ?? toComparable({ name: entry.metric, value: entry.value, unit: entry.unit }).name;
    const values = measured.map((item) => item.metric!.value);
    const baseline = reproduced.map((run) => runMetric(run, entry)?.value).filter((v): v is number => v !== undefined);
    const mean = (list: number[]) => list.reduce((a, b) => a + b, 0) / list.length;
    if (experiment.variantOf) ours.model = { ...ours.model, changed: true };
    return { entry, comparison: compareToPaper(toReportedResult(entry), values, name, theirs, ours), runIds: measured.map((item) => item.run.id), versusReproduction: experiment.variantOf && values.length && baseline.length ? mean(values) - mean(baseline) : null };
  });
}

const VERDICT_WORDS = { matches: "Matches the paper", close: "Close", below: "Below the paper", above: "Above the paper" } as const;
export const paperVerdictLabel = (comparison: PaperComparison) => (comparison.verdict ? VERDICT_WORDS[comparison.verdict] : "Not comparable");

/** The comparison written out, for a reproduction record. */
export function paperMarkdown(spec: ResearchSpec, facts: PaperFacts, runs: ResearchRun[], generation: GenerationManifest | null, same?: Record<string, ReadonlySet<string>>): string {
  const lines = ["## Paper against ours", ""];
  for (const experiment of spec.experiments) {
    const rows = paperRows(spec, facts, runs, generation, experiment.id, same);
    if (experiment.variantOf && !rows.some((row) => row.comparison.ours.n > 0)) continue;
    if (rows.length === 0) continue;
    lines.push(`### ${experiment.title}`, "", "| Metric | Paper | Ours | Difference | Verdict |", "|---|---|---|---|---|");
    for (const { entry, comparison } of rows) {
      const ours = comparison.ours.n === 0 ? "not run" : comparison.ours.n === 1 ? `${comparison.ours.mean.toFixed(4)} (1 run)` : `${comparison.ours.mean.toFixed(4)} (95% CI ${comparison.ours.low!.toFixed(4)} to ${comparison.ours.high!.toFixed(4)}, ${comparison.ours.n} runs)`;
      lines.push(`| ${comparison.paper.name} (${entry.split}) | ${comparison.paper.value.toFixed(4)}${comparison.paper.conversions.length ? ` (${comparison.paper.conversions.join("; ")})` : ""} | ${ours} | ${comparison.difference === null ? "not computed" : comparison.difference.toFixed(4)} | ${paperVerdictLabel(comparison)} |`);
      lines.push("", comparison.explanation, "", ...comparison.checklist.filter((item) => item.mustMatch).map((item) => `- ${item.label}: ${item.status}${item.paper ? `; paper: ${item.paper}` : ""}${item.ours ? `; ours: ${item.ours}` : ""}`), "");
    }
  }
  const compared = lines.length === 2 ? "" : `${lines.join("\n")}\n"Matches the paper" says the numbers agree under a matching protocol. It does not say whether the paper's claims are true.\n`;
  const baselines = (facts.baselines ?? []).filter((b) => b.specHash === spec.hash);
  if (!baselines.length) return compared;
  const table = ["## Simple baselines (not from the paper)", "", "| Experiment | Model | Metrics | Rows |", "|---|---|---|---|", ...baselines.map((b) => `| ${spec.experiments.find((e) => e.id === b.experimentId)?.title ?? b.experimentId} | ${BASELINE_LABEL[b.model]} | ${b.metrics.map((m) => `${m.name} ${m.value.toFixed(4)}`).join(", ")} | ${b.rows} ${b.split} |`), ""].join("\n");
  return compared ? `${compared}\n${table}` : table;
}
