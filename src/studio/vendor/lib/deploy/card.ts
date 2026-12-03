// The model card: what a person reading a published model needs to know before trusting it. Written from the signature, the app
// description (where the person says what the model is for and where it fails) and what the project recorded about the run; whatever was
// not recorded is said to be unknown, never filled in.

import type { AppSpec } from "./app/spec";
import type { BundleManifest } from "./bundle/manifest";
import { describeInput, describeOutput } from "./runtime/describe";
import { canExplain, readable, typicalValue, WHY_GRID } from "./runtime/explain";
import { libraryOfManifest } from "./targets/library";

/** What the project recorded about how the model was made. Every field is optional: older models record less. */
export interface CardFacts {
  /** The dataset the model was trained on. */
  trainedOn?: string;
  datasetVersion?: number;
  targetColumn?: string;
  epochs?: number;
  /** When the training run finished, in milliseconds since 1970. */
  trainedAt?: number;
  /** The last epoch's numbers. Validation figures are from the data held back during training. */
  metrics?: { loss?: number; accuracy?: number; valLoss?: number; valAccuracy?: number };
  /** What the explanations kept with the model say it relies on (M22 §3.8); absent when it was never explained. */
  reliesOn?: string[];
  /** What the project recorded about the run's own reliability (M11 §4.7). Each part is shown only when it was recorded, and is otherwise absent, never filled in. */
  provenance?: Provenance;
}

export interface Provenance {
  /** For a model made from a Research run: which paper it reproduces, and how it compared (M9). */
  research?: string;
  /** For a model trained outside the browser: where, in one sentence. */
  native?: string;
  /** The run's capsule (lib/repro): its hash, and the seed the run drew from (null for a run that was not seeded). */
  capsule?: { hash: string; seed: number | null; seeded: boolean };
  /** The newest time the run was done again and judged (lib/repro/verify), in words, with when. */
  verification?: { verdict: string; summary: string; at: number };
  /** What the check of the data (lib/dataHub/integrity) knew when the run began. */
  integrity?: { score: number; band: string; blocking: number; trainedAnyway: boolean };
}

const fixed = (n: number | undefined, digits = 4) => (typeof n === "number" && Number.isFinite(n) ? n.toFixed(digits) : null);

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** What the card says about how reliable the run was, one line for each thing the project recorded and nothing for what it did not. */
export function provenanceLines(provenance: Provenance | undefined): string[] {
  const lines: string[] = [];
  if (!provenance) return lines;
  const { capsule, verification, integrity, native, research } = provenance;
  if (research) lines.push(`- **What it is:** ${research}`);
  if (native) lines.push(`- **Where it was trained:** ${native}`);
  if (capsule) lines.push(`- **Reproducibility capsule:** \`${capsule.hash.slice(0, 19)}\`${capsule.seeded && capsule.seed !== null ? `, seed ${capsule.seed}` : capsule.seeded ? "" : ", not seeded, so it cannot be repeated exactly"}`);
  if (verification) lines.push(`- **Done again:** ${verification.verdict} (${new Date(verification.at).toISOString().slice(0, 10)}). ${verification.summary}`);
  if (integrity) {
    const blocking = integrity.blocking > 0 ? `, ${integrity.blocking} blocking finding${integrity.blocking === 1 ? "" : "s"}${integrity.trainedAnyway ? " (trained anyway)" : ""}` : "";
    lines.push(`- **Check of the data before training:** ${integrity.score} of 100, ${integrity.band}${blocking}`);
  }
  return lines;
}

/** How the page's "Why?" works, and what it compares with: the typical row is said field by field, so a reader knows what "typical" meant. */
export function explanationLines(signature: BundleManifest["signature"]): string[] {
  const input = signature.input;
  if (input.kind === "tabular") {
    const typical = input.fields.flatMap((field) => {
      const value = typicalValue(field);
      if (value === undefined) return [];
      const from = field.typical !== undefined ? "most common" : field.default !== undefined && field.type !== "category" && field.type !== "boolean" ? "median" : "a starting value";
      return [`${field.label} = ${readable(value)} (${from})`];
    });
    const listed = typical.slice(0, 30).join("; ") + (typical.length > 30 ? `; and ${typical.length - 30} more` : "");
    return ["The page offers “Why?”: SHAP over the fields, each compared with a typical row made of one summary per column (never a row of the training data).", "", `Typical row: ${listed || "no field has a typical value, so nothing is explained"}.`];
  }
  if (input.kind === "text" || (input.kind === "encoded" && input.source === "text")) return ["The page offers “Why?”: each word is left out in turn, and the change in the answer is that word's effect."];
  return [`The page offers “Why?”: the picture is covered one square at a time (a ${WHY_GRID} × ${WHY_GRID} grid, with its average colour), and the squares whose covering lowers the answer are marked.`];
}

/** The card as Markdown. */
export function modelCardMarkdown(manifest: BundleManifest, app: AppSpec, facts: CardFacts = {}): string {
  const weights = manifest.files.filter((f) => f.path.startsWith("model/") && (f.path.endsWith(".bin") || f.path.endsWith(".onnx"))).reduce((sum, f) => sum + f.size, 0);
  const library = libraryOfManifest(manifest);
  const lines: string[] = [`# ${app.page.title}`, ""];
  if (app.card.summary.trim()) lines.push(app.card.summary.trim(), "");

  lines.push("## Model", "", `- **Takes:** ${describeInput(manifest.signature.input)}`);
  for (const output of manifest.signature.outputs) lines.push(`- **Gives:** ${describeOutput(output)}`);
  const classical = manifest.model.format === "classical" ? manifest.files.filter((f) => f.path.startsWith("model/")).reduce((sum, f) => sum + f.size, 0) : 0;
  lines.push(`- **Format:** ${manifest.model.format === "classical" ? `a ${manifest.model.algorithm.replace(/_/g, " ")} as JSON, ${formatBytes(classical)}` : manifest.model.format === "onnx" ? `ONNX model, ${formatBytes(weights)}` : `TensorFlow.js layers model, ${formatBytes(weights)} of weights`}`, `- **Licence:** ${app.card.license.trim() || "not stated"}`, "");

  lines.push("## Intended use", "", app.card.intendedUse.trim() || "Not stated.", "");
  lines.push("## Limits", "", app.card.limits.trim() || "Not stated. A model is only as good as the data it was trained on; check its answers on cases that matter before relying on them.", "");

  lines.push("## Training", "");
  const training: string[] = [];
  if (facts.trainedOn) training.push(`- **Data:** ${facts.trainedOn}${facts.datasetVersion ? `, version ${facts.datasetVersion}` : ""}`);
  if (facts.targetColumn) training.push(`- **Predicts the column:** ${facts.targetColumn}`);
  if (facts.epochs) training.push(`- **Trained for:** ${facts.epochs} epoch${facts.epochs === 1 ? "" : "s"}`);
  if (facts.trainedAt) training.push(`- **Trained on:** ${new Date(facts.trainedAt).toISOString().slice(0, 10)}`);
  lines.push(...(training.length > 0 ? training : ["Not recorded."]), "");

  const m = facts.metrics;
  const figures = [
    fixed(m?.accuracy) && `- Accuracy on the training data: ${fixed(m?.accuracy)}`,
    fixed(m?.valAccuracy) && `- Accuracy on the data held back during training: ${fixed(m?.valAccuracy)}`,
    fixed(m?.loss) && `- Loss on the training data: ${fixed(m?.loss)}`,
    fixed(m?.valLoss) && `- Loss on the data held back during training: ${fixed(m?.valLoss)}`,
  ].filter((line): line is string => !!line);
  lines.push("## Evaluation", "", ...(figures.length > 0 ? [...figures, "", "These are the numbers of the last training epoch as the Studio recorded them, not a separate test."] : ["Not recorded."]), "");

  if (facts.reliesOn?.length) lines.push("## What it relies on", "", ...facts.reliesOn.map((line) => `- ${line}`), "", "Measured on the project's data; these say what the model leans on, not why the world is that way.", "");

  const provenance = provenanceLines(facts.provenance);
  if (provenance.length > 0) lines.push("## Provenance", "", ...provenance, "");

  if (app.explain && canExplain(manifest.signature)) lines.push("## Explanations", "", ...explanationLines(manifest.signature), "", "These say what in an input the answer rests on, not why the world is that way.", "");

  lines.push("## How it runs", "", `In the visitor's browser, with ${library.name}${library.webgpu ? " (on WebGPU where their browser has it, once the model has given its sample answers there)" : ""}. Nothing they enter is sent anywhere. Anyone who can open the page can also download the model.`, "", "Made with [DLWAY](https://dlway.org).", "");
  return lines.join("\n");
}
