// A model card for a run, from its capsule (M4, §5.6): what it was trained on, how, where, what it reached, and whether it has been verified. The author's own sections (intended use,
// limitations) are left as "Not stated" until they write them: a card never invents them. The deployment card (lib/deploy/card.ts) is for a deployed page; this one is for a run.

import type { Capsule } from "./capsule/schema";
import { methodsOf, type MethodsDesign } from "./methods";
import { VERDICT_LABEL, type VerificationRecord } from "./verify/verdict";

export interface CardAuthorText {
  intendedUse?: string;
  limitations?: string;
}

const fixed = (value: number | undefined) => (value === undefined ? "not recorded" : value.toFixed(4));

export function capsuleCard(capsule: Capsule, design: MethodsDesign | null, options: { name?: string; verifications?: VerificationRecord[]; author?: CardAuthorText } = {}): string {
  const methods = methodsOf(capsule, design);
  const { data, environment: env, results, training } = capsule;
  const last = options.verifications?.[options.verifications.length - 1];
  const lines: string[] = [];
  lines.push(`# ${options.name ?? "Model"}: model card`, "");
  lines.push(`Capsule \`${capsule.hash}\`${capsule.capsuleVersion === 0 ? " (built afterwards from what the run kept; it lacks what is listed under Not recorded)" : ""}.`, "");

  lines.push("## Model", methods.sentences[0]?.text ?? "Not recorded.", capsule.design?.parameters ? `Parameters: ${capsule.design.parameters.toLocaleString("en-US")}.` : "", "");

  lines.push("## Training data");
  if (data) {
    lines.push(`- Dataset: ${data.name}${data.versionNumber ? `, version ${data.versionNumber}` : ""}`, `- Rows: ${data.rows.toLocaleString("en-US")}`, `- Content hash: ${data.contentHash ?? "not recorded"}`);
    if (data.target) lines.push(`- Target: ${data.target}${data.classes ? ` (classes: ${data.classes.join(", ")})` : ""}`);
    lines.push(`- Features: ${data.features.length ? data.features.join(", ") : "not recorded"}`, `- Split: ${data.split.method === "held-out" ? `${Math.round((data.split.fraction ?? 0) * 100)}% held out at random, seed ${data.split.seed}` : data.split.method === "column" ? "the data's own split column" : "none"}`);
  } else lines.push("Not recorded.");
  lines.push("");

  lines.push("## Training procedure");
  const settings = Object.entries(training.settings).filter(([key]) => !["modelName", "resume", "checkpointFrequency", "startFrom", "integrity"].includes(key) && !/^(seed|runSeed)$/.test(key));
  lines.push(settings.length ? settings.map(([key, value]) => `- ${key}: ${String(value)}`).join("\n") : "- Settings: not recorded");
  lines.push(`- Seed: ${training.seed === null ? "none (not repeatable exactly)" : `${training.seed}${training.seeded ? "" : " (not confirmed as applied)"}`}`);
  lines.push(`- Environment: ${env.tfjs ? `TensorFlow.js ${env.tfjs.version ?? "?"}, ${env.tfjs.backend ?? "backend not recorded"}` : "not recorded"}; DLWAY ${env.dlway.version}${env.gpu?.description ? `; ${env.gpu.description}` : ""}`, "");

  lines.push("## Results (on the data the run saw)");
  const entries = Object.entries(results.metrics);
  lines.push(entries.length ? entries.map(([key, value]) => `- ${key}: ${fixed(value)}`).join("\n") : "Not recorded.");
  lines.push("", "These are the run's own figures on its training and validation rows. They are not a test on data it has not seen.", "");

  lines.push("## Verification");
  lines.push(last ? `Last verified ${new Date(last.at).toISOString().slice(0, 10)}: **${VERDICT_LABEL[last.verdict]}**. ${last.summary}` : "Not verified. Running Verify repeats the run and compares the result with this one.", "");

  lines.push("## Intended use", options.author?.intendedUse?.trim() || "Not stated.", "", "## Limitations", options.author?.limitations?.trim() || "Not stated.", "");
  if (methods.notRecorded.length > 0 || capsule.notRecorded.length > 0) {
    lines.push("## Not recorded", ...methods.notRecorded.map((item) => `- ${item}`), ...capsule.notRecorded.map((item) => `- ${item.field}: ${item.reason}`), "");
  }
  return `${lines.join("\n").replace(/\n{3,}/g, "\n\n").trim()}\n`;
}
