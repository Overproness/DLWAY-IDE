// The "Why?" under a page's answer: a button that, when pressed, explains it (explain.ts) and draws what it found. Nothing is computed until it is pressed, and nothing leaves the page.

import { fillString, type AppSpec } from "../app/spec";
import { el } from "./dom";
import { explainAnswer, WHY_GRID, type Why } from "./explain";
import type { LoadedModel, PredictInput } from "./loaded";
import { percent } from "./results";

/** The strongest entries listed. */
const SHOWN = 8;

const signed = (v: number, probability: boolean): string => {
  const sign = v > 0 ? "+" : v < 0 ? "−" : "";
  const size = Math.abs(v);
  return probability ? `${sign}${(size * 100).toFixed(1)} pts` : `${sign}${Number(size.toPrecision(3))}`;
};

const plain = (v: number, probability: boolean): string => (probability ? percent(v) : String(Number(v.toPrecision(4))));

/** A bar from the middle: to the right for what pushed the answer up, to the left for what pushed it down. */
function effectRow(name: string, title: string, effect: number, largest: number, probability: boolean): HTMLElement {
  const fill = el("div", { class: effect >= 0 ? "up" : "down" });
  fill.style.width = `${largest > 0 ? (Math.abs(effect) / largest) * 50 : 0}%`;
  return el("li", { class: "row" }, el("span", { class: "name", title }, name), el("div", { class: "split", "aria-hidden": "true" }, fill), el("span", { class: "pct" }, signed(effect, probability)));
}

function fieldsView(why: Extract<Why, { kind: "fields" }>, spec: AppSpec, probability: boolean): HTMLElement {
  const top = [...why.items].sort((a, b) => Math.abs(b.effect) - Math.abs(a.effect)).slice(0, SHOWN);
  const largest = Math.max(0, ...top.map((item) => Math.abs(item.effect)));
  const list = el("ul", { class: "effects" });
  for (const item of top) list.append(effectRow(`${item.label}: ${item.entered}`, `${item.label}: ${item.entered}`, item.effect, largest, probability));
  return el(
    "div",
    {},
    el("p", { class: "note" }, spec.strings.whyFields),
    list,
    el("p", { class: "note" }, fillString(spec.strings.whyTypical, { typical: plain(why.typical, probability), value: plain(why.value, probability) })),
    why.leftOut.length ? el("p", { class: "note" }, fillString(spec.strings.whyLeftOut, { fields: why.leftOut.join(", ") })) : null,
  );
}

function wordsView(why: Extract<Why, { kind: "words" }>, spec: AppSpec, probability: boolean): HTMLElement {
  const largest = Math.max(0, ...why.words.map((w) => Math.abs(w.effect)));
  const text = el("p", { class: "marked" });
  for (const { word, effect } of why.words) {
    const strength = largest > 0 ? Math.abs(effect) / largest : 0;
    const mark = el("span", { title: signed(effect, probability) }, word);
    if (strength > 0.02) mark.style.background = `color-mix(in srgb, var(${effect > 0 ? "--accent" : "--bad"}) ${Math.round(strength * 45)}%, transparent)`;
    text.append(mark, " ");
  }
  const list = el("ul", { class: "effects" });
  for (const w of [...why.words].sort((a, b) => Math.abs(b.effect) - Math.abs(a.effect)).slice(0, 5)) list.append(effectRow(w.word, w.word, w.effect, largest, probability));
  return el("div", {}, el("p", { class: "note" }, spec.strings.whyWords), text, list);
}

function pictureView(why: Extract<Why, { kind: "picture" }>, input: PredictInput, spec: AppSpec): HTMLElement {
  const largest = Math.max(0, ...why.effects);
  const grid = el("div", { class: "heat", "aria-hidden": "true" });
  grid.style.gridTemplateColumns = `repeat(${why.grid}, 1fr)`;
  grid.style.gridTemplateRows = `repeat(${why.grid}, 1fr)`;
  for (const effect of why.effects) {
    const cell = el("div");
    cell.style.opacity = String(largest > 0 ? Math.max(0, effect) / largest : 0);
    grid.append(cell);
  }
  const holder = el("div", { class: "heatmap" });
  if (typeof Blob !== "undefined" && input instanceof Blob) {
    const image = el("img", { alt: "The picture, with the parts the answer depends on marked" });
    const url = URL.createObjectURL(input);
    image.src = url;
    image.addEventListener(
      "load",
      () => {
        // A tiny picture scaled up keeps its pixels sharp, so the squares line up with what the model saw.
        if (image.naturalWidth < 120) image.style.imageRendering = "pixelated";
        URL.revokeObjectURL(url);
      },
      { once: true },
    );
    holder.append(image, grid);
  } else holder.append(grid);
  const rows = Math.floor(why.effects.indexOf(largest) / why.grid) + 1;
  const columns = (why.effects.indexOf(largest) % why.grid) + 1;
  return el("div", {}, el("p", { class: "note" }, spec.strings.whyPicture), holder, largest > 0 ? el("p", { class: "visually-hidden" }, `The most important square is in row ${rows}, column ${columns} of ${why.grid}.`) : null);
}

/** The finished explanation. */
export function whyView(why: Why, input: PredictInput, spec: AppSpec, number: boolean): HTMLElement {
  const probability = !number;
  const effects = why.kind === "picture" ? why.effects : why.kind === "words" ? why.words.map((w) => w.effect) : why.items.map((i) => i.effect);
  const certain = why.kind === "picture" && why.scale === "odds";
  const flat = !certain && effects.every((v) => Math.abs(v) < (probability ? 0.005 : Math.abs(why.value) * 0.005 + 1e-9));
  const body = why.kind === "fields" ? fieldsView(why, spec, probability) : why.kind === "words" ? wordsView(why, spec, probability) : pictureView(why, input, spec);
  return el(
    "div",
    { class: "why-view" },
    el("p", {}, number ? fillString(spec.strings.whyAboutNumber, { name: why.about }) : fillString(spec.strings.whyAbout, { label: why.about })),
    flat ? el("p", { class: "note" }, spec.strings.whyNothing) : null,
    certain ? el("p", { class: "note" }, spec.strings.whyCertain) : null,
    why.kind === "picture" && why.grid !== WHY_GRID ? el("p", { class: "note" }, spec.strings.whyCoarse) : null,
    body,
    el("p", { class: "note" }, fillString(spec.strings.whyReadings, { readings: why.readings.toLocaleString() })),
  );
}

export function whyPanel({ model, input, label, spec }: { model: LoadedModel; input: PredictInput; label?: string; spec: AppSpec }): HTMLElement {
  const button = el("button", { type: "button", class: "secondary", "data-action": "why" }, spec.strings.why);
  const status = el("p", { class: "meta", role: "status" });
  status.hidden = true;
  const box = el("div", { class: "why", "data-why": "" }, button, status);
  button.addEventListener("click", async () => {
    const stop = new AbortController();
    button.disabled = true;
    status.hidden = false;
    status.textContent = fillString(spec.strings.whyRunning, { done: 0, total: "…" });
    try {
      const why = await explainAnswer(model, input, {
        label,
        signal: stop.signal,
        onProgress: (done, total) => {
          // A new answer replaces this one: stop working on it.
          if (!box.isConnected) stop.abort();
          status.textContent = fillString(spec.strings.whyRunning, { done, total });
        },
      });
      box.textContent = "";
      box.append(whyView(why, input, spec, model.signature.outputs[0].kind === "number"));
    } catch (error) {
      if (stop.signal.aborted) return;
      button.disabled = false;
      status.className = "error";
      status.textContent = fillString(spec.strings.whyFailed, { reason: error instanceof Error ? error.message : String(error) });
    }
  });
  return box;
}
