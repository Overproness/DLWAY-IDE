// The paper against ours (M9, §4.3): a reported number and the runs that repeat its experiment, a checklist, and a verdict that is given only where the protocol matches. Where it does not,
// both numbers are shown side by side with no difference between them and the reason they cannot be compared.

import { intervalOf, type RunInterval } from "./interval";
import { toComparable, type CanonicalMetric, type ReportedMetric } from "./metrics";
import { blockers, buildChecklist, type ChecklistItem, type Protocol } from "./checklist";

export interface ReportedResult {
  metric: ReportedMetric;
  /** Over how many runs the paper reports it, and how the number was chosen. */
  aggregate: "single" | "mean" | "median" | "best" | "unknown";
  runs: number | null;
  spread: { kind: "std" | "sem" | "ci95" | "range"; value: number } | null;
}

export type PaperVerdict = "matches" | "close" | "below" | "above";

export interface PaperComparison {
  /** The paper's number as it was converted to our scale. */
  paper: CanonicalMetric;
  /** Ours: one value per run, and their mean and interval. */
  ours: RunInterval & { name: string };
  checklist: ChecklistItem[];
  comparable: boolean;
  /** Why not, when it is not. */
  reasons: string[];
  /** The difference (ours minus the paper's) and the verdict: only when comparable. */
  difference: number | null;
  verdict: PaperVerdict | null;
  /** What the verdict rests on, in words. */
  explanation: string;
  /** Items the paper does not say, and what was assumed. */
  assumed: string[];
}

/** A paper's own spread as an interval around its value, when it gives one. */
function paperRange(paper: CanonicalMetric, spread: ReportedResult["spread"], unit: ReportedMetric["unit"]): [number, number] | null {
  if (!spread) return null;
  const scale = unit === "percent" ? 0.01 : 1;
  // A standard deviation is the spread one run is expected to have around the paper's value; a standard error of the mean, twice over, is its 95% interval; a ci95 or a range is what it says.
  const half = spread.kind === "ci95" ? spread.value * scale : spread.kind === "range" ? (spread.value * scale) / 2 : spread.kind === "sem" ? 2 * spread.value * scale : spread.value * scale;
  return [paper.value - half, paper.value + half];
}

export function compareToPaper(reported: ReportedResult, oursValues: readonly number[], oursName: string, paperProtocol: Protocol, ourProtocol: Protocol): PaperComparison {
  const paper = toComparable(reported.metric);
  const ours = { ...intervalOf(oursValues), name: oursName };
  const checklist = buildChecklist({ ...paperProtocol, runs: reported.runs ?? paperProtocol.runs ?? null }, { ...ourProtocol, runs: oursValues.length });
  const blocking = blockers(checklist);
  const assumed = checklist.filter((entry) => entry.mustMatch && entry.status === "unknown").map((entry) => `${entry.label}: ${entry.note}`);
  const base = { paper, ours, checklist, assumed };

  if (ours.n === 0) return { ...base, comparable: false, reasons: ["There is no run to compare."], difference: null, verdict: null, explanation: "Nothing has been run on this experiment yet." };
  if (blocking.length > 0) {
    const reasons = blocking.map((entry) => `${entry.label} differs (paper: ${entry.paper ?? "not said"}; ours: ${entry.ours ?? "not said"}): ${entry.note}`);
    return { ...base, comparable: false, reasons, difference: null, verdict: null, explanation: `Not comparable: ${blocking.map((entry) => `${entry.label.toLowerCase()} differs`).join("; ")}.` };
  }
  if (paper.name !== oursName) return { ...base, comparable: false, reasons: [`The paper's metric is ${paper.name} and the run's is ${oursName}.`], difference: null, verdict: null, explanation: `Not comparable: the metrics are not the same (${paper.name} and ${oursName}).` };

  const difference = ours.mean - paper.value;
  const range = paperRange(paper, reported.spread, reported.metric.unit);
  const inInterval = ours.low !== null && ours.high !== null && paper.value >= ours.low && paper.value <= ours.high;
  const inPaperSpread = !!range && ours.mean >= range[0] && ours.mean <= range[1];
  const accuracyType = paper.direction === "higher" && paper.value <= 1;
  const closeEnough = accuracyType ? Math.abs(difference) <= 0.01 : paper.value !== 0 && Math.abs(difference) / Math.abs(paper.value) <= 0.05;
  const variation = ours.n >= 2 ? `over ${ours.n} runs` : "1 run: its variation is unknown";

  let verdict: PaperVerdict;
  let explanation: string;
  if (inInterval || inPaperSpread) {
    verdict = "matches";
    explanation = inInterval ? `The paper's value is inside the 95% interval of ${ours.n} runs (${ours.low!.toFixed(4)} to ${ours.high!.toFixed(4)}).` : `Ours is inside the spread the paper reports.`;
  } else if (closeEnough) {
    verdict = "close";
    explanation = `The difference is ${difference >= 0 ? "+" : ""}${difference.toFixed(4)}, ${accuracyType ? "within one percentage point" : "within 5%"} but outside ${ours.n >= 2 ? "the 95% interval" : "any interval a single run could give"}.`;
  } else {
    // "below" or "above the paper", in the direction that is better for the metric
    const better = paper.direction === "higher" ? difference > 0 : difference < 0;
    verdict = better ? "above" : "below";
    explanation = `${better ? "Better" : "Worse"} than the paper by ${Math.abs(difference).toFixed(4)}, ${ours.n >= 2 && !inInterval ? `outside the run-to-run variation ${variation}` : `and ${variation}`}.`;
  }
  return { ...base, comparable: true, reasons: [], difference, verdict, explanation };
}
