// The checks that read a bundle and what the person wrote for it, not the model: things that are not wrong enough to stop a build and
// are worth knowing before it goes public. Pure, so they run whenever anything changes, with no model to load.

import type { AppSpec } from "../app/spec";
import type { BuiltBundle } from "../bundle/build";
import { decodeText } from "../bundle/files";
import { SINGLE_FILE_ADVISED_BYTES } from "../targets/singleFile";
import type { TargetId } from "../targets";

export interface ReviewItem {
  id: "personal-data" | "no-licence" | "no-limits" | "graph-edited" | "large-download" | "single-file-large" | "public-weights" | "hub-moves" | "hub-weights" | "hub-single-file";
  severity: "warning" | "info";
  message: string;
  /** Where to go to put it right, in the screen's terms. */
  fix?: { label: string; tab: "inputs" | "app" | "targets" | "checks" | "publish"; section?: string };
}

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
const PHONE_RUN = /\+?\d[\d ()-]{8,}\d/g;
const CARD_RUN = /\d(?:[ -]?\d){12,18}/g;

function luhnPasses(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return sum % 10 === 0;
}

/** What in a piece of text looks like personal data, by name. A guess to warn on, never a promise that nothing is there. */
export function personalDataIn(text: string): string[] {
  const found: string[] = [];
  if (EMAIL.test(text)) found.push("an email address");
  const card = (text.match(CARD_RUN) ?? []).some((run) => luhnPasses(run.replace(/\D/g, "")));
  if (card) found.push("a card number");
  else if ((text.match(PHONE_RUN) ?? []).some((run) => {
    const digits = run.replace(/\D/g, "").length;
    // Ten to fifteen digits written with a plus, spaces, brackets or hyphens. A bare run of digits is as likely to be a value as a number.
    return digits >= 10 && digits <= 15 && /[+ ()-]/.test(run);
  })) found.push("a phone number");
  return found;
}

/** Bytes a visitor downloads to open the page: the page, the runtime that draws it, its description, the manifest and the model. TensorFlow.js comes from a CDN and is counted apart. */
export function visitorBytes(bundle: BuiltBundle): number {
  const needed = (path: string) => path === "index.html" || path === "app.json" || path === "dlway.json" || path === "runtime/dlway-runtime.js" || path.startsWith("model/");
  return bundle.files.filter((f) => needed(f.path)).reduce((sum, f) => sum + f.bytes.length, 0);
}

/** About what the pinned TensorFlow.js is, minified, so the screen can say how much of a first visit it is. */
export const TFJS_APPROX_BYTES = 1_470_000;
/** About what ONNX Runtime Web is: its 50 KB script and the 13 MB engine it fetches beside it. */
export const ORT_APPROX_BYTES = 13_000_000;
const LARGE_DOWNLOAD_BYTES = 25 * 1024 * 1024;

export interface ReviewInput {
  bundle: BuiltBundle;
  app: AppSpec;
  /** Which targets the person has ticked. */
  targets: TargetId[];
  /** The model's graph was changed after this model was trained. */
  graphEditedSince: boolean;
}

export function reviewBundle({ bundle, app, targets, graphEditedSince }: ReviewInput): ReviewItem[] {
  const items: ReviewItem[] = [];

  // Anything a person typed that will be published: the examples, the page's words, the card.
  const typed: [string, string][] = [
    ...app.examples.flatMap((e) => [...Object.values(e.values ?? {}).map((v) => String(v)), e.text ?? ""].map((t): [string, string] => [`the example "${e.label}"`, t])),
    ["the description", app.page.description],
    ["the disclaimer", app.disclaimer],
    ["the footer", app.footer],
    ["the model card", Object.values(app.card).join("\n")],
  ];
  const tests = bundle.files.find((f) => f.path === "tests.json");
  if (tests) typed.push(["the sample inputs", decodeText(tests).replace(/"expected":\[\[[^\]]*\]\]/g, "")]);
  const hit = typed.map(([where, text]) => ({ where, kinds: personalDataIn(text) })).find((h) => h.kinds.length > 0);
  if (hit) {
    items.push({ id: "personal-data", severity: "warning", message: `${hit.where[0].toUpperCase()}${hit.where.slice(1)} holds what looks like ${hit.kinds.join(" and ")}. A published bundle is public.`, fix: { label: "Review the examples", tab: "app", section: "examples" } });
  }

  if (!app.card.license.trim()) items.push({ id: "no-licence", severity: "info", message: "The model card has no licence yet. Without one, others do not know what they may do with the model.", fix: { label: "Add one", tab: "app", section: "card" } });
  if (!app.card.limits.trim()) items.push({ id: "no-limits", severity: "info", message: "The model card does not say where the model falls short.", fix: { label: "Say where it does", tab: "app", section: "card" } });
  if (graphEditedSince) items.push({ id: "graph-edited", severity: "warning", message: "The model's design was changed after this model was trained, so the design on screen is not the one that made it.", fix: { label: "Open the design", tab: "inputs" } });

  const download = visitorBytes(bundle);
  if (download > LARGE_DOWNLOAD_BYTES) items.push({ id: "large-download", severity: "warning", message: `A visitor downloads ${(download / (1024 * 1024)).toFixed(0)} MB before the page works. That is a long wait on a phone.` });
  if (targets.includes("singleFile")) {
    const single = bundle.files.filter((f) => f.path.startsWith("model/")).reduce((sum, f) => sum + f.bytes.length, 0) * (4 / 3);
    if (single > SINGLE_FILE_ADVISED_BYTES) items.push({ id: "single-file-large", severity: "warning", message: `As one file the page would be about ${(single / (1024 * 1024)).toFixed(0)} MB, because the model is written into it. The folder is the better form for a model this size.`, fix: { label: "See the targets", tab: "targets" } });
  }
  items.push({ id: "public-weights", severity: "info", message: bundle.manifest.model.format === "classical" && bundle.manifest.model.algorithm === "knn" ? "Anyone who can open the page can download the model, and a k-nearest-neighbours model holds its training rows. Do not publish it if the data must stay private." : "Anyone who can open the page can also download the model. Do not publish a model that must stay private." });
  return items;
}
