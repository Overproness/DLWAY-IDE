// Showing an answer: the class with bars for the likeliest, the text with its names marked, the answer in its passage, what was written, boxes drawn on the picture, what
// was said with when. Plain DOM calls throughout, so nothing a model wrote (or a text a visitor entered) is ever read as markup.

import { fillString, type AppSpec } from "../../app/spec";
import { el } from "../../runtime/dom";
import { percent } from "../../runtime/results";
import type { HubStrings } from "../source";
import { clock, segments } from "./output";
import type { Box, HubOutput, Score } from "./protocol";

/** A fraction as a percentage, without the noise of floating point (60.00000000000001%). */
const share = (fraction: number) => `${Math.round(fraction * 10000) / 100}%`;

/** A hue for a label, the same each time, so a name is the same colour wherever it turns up. */
export function hueOf(label: string): number {
  let hash = 0;
  for (let i = 0; i < label.length; i++) hash = (hash * 31 + label.charCodeAt(i)) >>> 0;
  return hash % 360;
}

function bars(items: Score[]): HTMLElement {
  const box = el("div");
  for (const { label, score } of items) {
    const fill = el("div", { class: "fill" });
    fill.style.width = `${Math.max(0, Math.min(1, score)) * 100}%`;
    box.append(el("div", { class: "row" }, el("span", { class: "name", title: label }, label), el("div", { class: "track", "aria-hidden": "true" }, fill), el("span", { class: "pct" }, percent(score))));
  }
  return box;
}

function copyButton(text: string, strings: HubStrings): HTMLElement {
  const button = el("button", { type: "button", class: "secondary", "data-action": "copy" }, strings.copy);
  button.addEventListener("click", () => {
    void navigator.clipboard?.writeText(text).then(
      () => {
        button.textContent = strings.copied;
        setTimeout(() => (button.textContent = strings.copy), 1500);
      },
      () => undefined,
    );
  });
  return button;
}

function entities(output: Extract<HubOutput, { kind: "entities" }>, strings: HubStrings): HTMLElement {
  if (output.spans.length === 0) return el("div", { class: "empty" }, strings.noEntities);
  const body = el("p", { class: "entities", "data-output": "entities" });
  for (const part of segments(output.text, output.spans)) {
    if (!part.span) {
      body.append(part.text);
      continue;
    }
    const mark = el("mark", { class: "entity", "data-label": part.span.label, title: percent(part.span.score) }, part.text, el("small", {}, part.span.label));
    mark.style.setProperty("--hue", String(hueOf(part.span.label)));
    body.append(mark);
  }
  const counts = new Map<string, number>();
  for (const span of output.spans) counts.set(span.label, (counts.get(span.label) ?? 0) + 1);
  const legend = el("p", { class: "meta" }, [...counts].map(([label, n]) => `${label} ${n}`).join(" · "));
  return el("div", { class: "result" }, body, legend);
}

function answer(output: Extract<HubOutput, { kind: "answer" }>, spec: AppSpec, strings: HubStrings): HTMLElement {
  if (!output.answer) return el("div", { class: "empty" }, strings.noAnswer);
  const card = el("div", { class: "result", "data-output": "answer" }, el("div", { class: "big" }, output.answer), el("div", { class: "meta" }, fillString(spec.strings.sure, { percent: percent(output.score) })));
  if (output.start >= 0) {
    const passage = el("p", { class: "passage" }, output.context.slice(0, output.start), el("mark", { class: "entity" }, output.context.slice(output.start, output.end)), output.context.slice(output.end));
    card.append(passage);
  }
  return card;
}

function written(text: string, strings: HubStrings): HTMLElement {
  return el("div", { class: "result", "data-output": "text" }, el("pre", { class: "written" }, text), el("div", { class: "actions" }, copyButton(text, strings)));
}

/** Boxes over a picture: each is placed by percentages, so the picture can be any size on the page. */
function boxes(items: Box[], picture: Blob | null, strings: HubStrings): HTMLElement {
  if (items.length === 0) return el("div", { class: "empty" }, strings.noBoxes);
  const card = el("div", { class: "result", "data-output": "boxes" });
  if (picture) {
    const image = el("img", { alt: "The picture you chose", class: "detected" });
    image.src = URL.createObjectURL(picture);
    image.addEventListener("load", () => URL.revokeObjectURL(image.src), { once: true });
    const figure = el("div", { class: "figure" }, image);
    for (const item of items) {
      const frame = el("div", { class: "box", "data-label": item.label }, el("span", {}, `${item.label} ${percent(item.score)}`));
      frame.style.setProperty("--hue", String(hueOf(item.label)));
      frame.style.left = share(item.box.xmin);
      frame.style.top = share(item.box.ymin);
      frame.style.width = share(item.box.xmax - item.box.xmin);
      frame.style.height = share(item.box.ymax - item.box.ymin);
      figure.append(frame);
    }
    card.append(figure);
  }
  card.append(bars(items.map((item) => ({ label: item.label, score: item.score }))));
  return card;
}

function transcript(output: Extract<HubOutput, { kind: "transcript" }>, strings: HubStrings): HTMLElement {
  const card = el("div", { class: "result", "data-output": "transcript" }, el("h3", { class: "name" }, strings.transcript), el("pre", { class: "written" }, output.text));
  if (output.chunks.length > 0) {
    const list = el("ol", { class: "chunks" });
    for (const chunk of output.chunks) list.append(el("li", {}, el("span", { class: "stamp" }, chunk.start === null ? "" : `${clock(chunk.start)}${chunk.end === null ? "" : `–${clock(chunk.end)}`}`), ` ${chunk.text.trim()}`));
    card.append(list);
  }
  card.append(el("div", { class: "actions" }, copyButton(output.text, strings)));
  return card;
}

/** The card for one answer. `picture` is the picture the answer is about, for boxes. */
export function renderOutput(output: HubOutput, spec: AppSpec, strings: HubStrings, picture: Blob | null): HTMLElement {
  switch (output.kind) {
    case "classes": {
      const top = output.items[0];
      if (!top) return el("div", { class: "empty" }, spec.strings.noAnswer);
      const card = el("div", { class: "result", "data-output": "classes" }, el("div", { class: "big" }, top.label), el("div", { class: "meta" }, fillString(spec.strings.sure, { percent: percent(top.score) })), bars(output.items));
      if (spec.lowConfidence.below > 0 && top.score < spec.lowConfidence.below && spec.lowConfidence.message) card.append(el("div", { class: "warn", role: "note" }, spec.lowConfidence.message));
      return card;
    }
    case "entities":
      return entities(output, strings);
    case "answer":
      return answer(output, spec, strings);
    case "text":
      return written(output.text, strings);
    case "boxes":
      return boxes(output.items, picture, strings);
    case "transcript":
      return transcript(output, strings);
  }
}

/** One line about an answer, for the Studio's check and the page's own log. */
export function describeOutput(output: HubOutput): string {
  switch (output.kind) {
    case "classes":
      return output.items[0] ? `${output.items[0].label} (${percent(output.items[0].score)})` : "no classes";
    case "entities":
      return `${output.spans.length} name${output.spans.length === 1 ? "" : "s"} found`;
    case "answer":
      return output.answer ? `“${output.answer.slice(0, 60)}”` : "no answer in the passage";
    case "text":
      return `“${output.text.slice(0, 60)}${output.text.length > 60 ? "…" : ""}”`;
    case "boxes":
      return `${output.items.length} object${output.items.length === 1 ? "" : "s"} found`;
    case "transcript":
      return `“${output.text.slice(0, 60)}${output.text.length > 60 ? "…" : ""}”`;
  }
}
