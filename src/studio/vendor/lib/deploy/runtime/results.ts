// Showing a model's answer: the class with a bar for each of the most likely, or the number with its unit. The page's settings (how many
// classes to list, a binary model's threshold, decimals, a unit, a message for an unsure answer) are applied over what the signature says.

import { fillString, type AppResultSetting, type AppSpec } from "../app/spec";
import type { SignatureOutput } from "../signature/types";
import type { ClassScore, OutputResult } from "./decode";
import { el } from "./dom";

export type ShownResult =
  | { kind: "classes"; name: string; label: string; confidence: number; top: ClassScore[] }
  | { kind: "number"; name: string; text: string }
  | { kind: "raw"; name: string; values: number[] };

/** One answer as the page's settings say to show it. Pure. */
export function shownResult(result: OutputResult, output: SignatureOutput, setting: AppResultSetting | undefined): ShownResult {
  switch (result.kind) {
    case "binary": {
      // The second label is the one the probability is for. The order comes from the signature, not from the keys of `scores`, which a
      // browser sorts when the labels look like whole numbers.
      const [first, second] =
        output.kind === "binary" ? output.labels : output.kind === "classes" && output.labels.length >= 2 ? [output.labels[0], output.labels[1]] : ["class_0", "class_1"];
      const threshold = setting?.threshold ?? (output.kind === "binary" ? output.threshold : 0.5);
      const positive = result.probability >= threshold;
      const top: ClassScore[] = [
        { label: first, score: 1 - result.probability },
        { label: second, score: result.probability },
      ].sort((a, b) => b.score - a.score);
      return { kind: "classes", name: result.name, label: positive ? second : first, confidence: positive ? result.probability : 1 - result.probability, top };
    }
    case "classes": {
      const all = Object.entries(result.scores)
        .map(([label, score]) => ({ label, score }))
        .sort((a, b) => b.score - a.score);
      const topK = setting?.topK ?? (output.kind === "classes" ? output.topK : all.length);
      return { kind: "classes", name: result.name, label: result.label, confidence: result.confidence, top: all.slice(0, topK) };
    }
    case "number": {
      const decimals = setting?.decimals ?? (output.kind === "number" ? output.decimals : 4);
      const unit = setting?.unit ?? (output.kind === "number" ? output.unit : undefined);
      return { kind: "number", name: result.name, text: `${result.value.toFixed(decimals)}${unit ? ` ${unit}` : ""}` };
    }
    default:
      return { kind: "raw", name: result.name, values: result.values };
  }
}

export const percent = (p: number) => `${(Math.max(0, Math.min(1, p)) * 100).toFixed(1)}%`;

function bars(top: ClassScore[]): HTMLElement {
  const box = el("div");
  for (const { label, score } of top) {
    const fill = el("div", { class: "fill" });
    fill.style.width = `${Math.max(0, Math.min(1, score)) * 100}%`;
    box.append(el("div", { class: "row" }, el("span", { class: "name", title: label }, label), el("div", { class: "track", "aria-hidden": "true" }, fill), el("span", { class: "pct" }, percent(score))));
  }
  return box;
}

/** The card for one answer. */
export function renderResult(shown: ShownResult, spec: AppSpec, showName: boolean): HTMLElement {
  const card = el("div", { class: "result", "data-output": shown.name }, showName ? el("h3", { class: "name" }, shown.name) : null);
  switch (shown.kind) {
    case "classes":
      card.append(el("div", { class: "big" }, shown.label), el("div", { class: "meta" }, fillString(spec.strings.sure, { percent: percent(shown.confidence) })), bars(shown.top));
      if (spec.lowConfidence.below > 0 && shown.confidence < spec.lowConfidence.below && spec.lowConfidence.message) card.append(el("div", { class: "warn", role: "note" }, spec.lowConfidence.message));
      break;
    case "number":
      card.append(el("div", { class: "big" }, shown.text));
      break;
    default:
      card.append(el("pre", {}, JSON.stringify(shown.values.slice(0, 64))));
  }
  return card;
}
