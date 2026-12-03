// The checks on a Hugging Face model's bundle: what can be known before anyone opens the page. That the model exists and transformers.js can run it, that the precisions chosen are
// files the repository has, that a visitor is allowed to download it, what its licence says, how much a first visit costs, and that the bundle is whole. Whether it answers is
// found out by running it, in the preview, on the device in front of the person; the screen shows that beside these.

import { checkResult as result, summarize, type CheckReport, type CheckResult } from "../checks/run";
import type { HubFacts } from "./facts";
import { dtypesNeeded, mayUseGpu, planWeights } from "./weights";
import { HUB_MANIFEST_PATH, type HubSource } from "./source";
import { hubTask, unsupportedReason } from "./tasks";
import type { HubBundle } from "./bundle";

/** A phone on a mobile plan, with a page that downloads this much before it can answer, will not wait. */
export const LARGE_DOWNLOAD_BYTES = 250 * 1024 * 1024;
export const HUGE_DOWNLOAD_BYTES = 1024 * 1024 * 1024;

const mb = (bytes: number) => (bytes >= 1024 * 1024 * 1024 ? `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GB` : `${Math.round(bytes / 1024 / 1024)} MB`);

/** Licences that restrict what a published page may be used for, by how the Hub names them. */
const RESTRICTED = /(^|[-_])nc([-_]|$)|non-?commercial|research-?only|^other$|^unknown$/i;

export interface HubCheckInput {
  source: HubSource;
  /** What the Hub said; null when it could not be asked. */
  facts: HubFacts | null;
  /** Why it could not be asked. */
  factsError?: string | null;
  bundle: HubBundle;
  /** The licence the page says the model has (the person may have corrected it). */
  license?: string;
}

/** Runs every check. Never throws. */
export function runHubChecks({ source, facts, factsError, bundle, license }: HubCheckInput): CheckReport {
  const results: CheckResult[] = [];
  const task = hubTask(source.task);

  // 1. The task: a page exists for it, and the Hub agrees the model does it.
  if (!task) results.push(result("model", "Model and task", "failed", `The task "${source.task}" is not one a page can be made for.`));
  else if (facts && facts.pipelineTag && facts.pipelineTag !== source.task) {
    const unsupported = unsupportedReason(facts.pipelineTag);
    results.push(result("model", "Model and task", "warning", `The Hub lists ${source.modelId} for "${facts.pipelineTag}", and this page asks it to do "${source.task}".${unsupported ? ` ${unsupported}` : " It may not work; the preview will show."}`, false));
  } else results.push(result("model", "Model and task", "passed", `${source.modelId} is set up for ${task.label.toLowerCase()}.`));

  // 2. transformers.js can run it.
  if (!facts) results.push(result("runs", "Runs in a browser", "warning", factsError ?? "The Hub could not be asked about this model, so it was not checked that transformers.js can run it. The preview will show.", false));
  else if (!facts.runs.ok) results.push(result("runs", "Runs in a browser", "failed", facts.runs.reason ?? "transformers.js cannot run this model."));
  else results.push(result("runs", "Runs in a browser", "passed", `${facts.modelId} has ONNX files transformers.js can load${facts.onnx ? ` (${facts.onnx.components.join(", ")})` : ""}.`));

  // 3. The precisions chosen are files the repository has.
  if (!facts?.onnx) results.push(result("precision", "Precision", "skipped", "The repository's files are not known."));
  else {
    const missing = [...new Set(dtypesNeeded(source))].filter((dtype) => !facts.onnx!.options.some((o) => o.dtype === dtype));
    if (missing.length > 0) results.push(result("precision", "Precision", "failed", `The repository has no ${missing.join(" or ")} files for this model, so the page could not load it. Choose one of: ${facts.onnx.options.map((o) => o.dtype).join(", ")}.`));
    else results.push(result("precision", "Precision", "passed", mayUseGpu(source) ? `${source.dtype.cpu} on the processor and ${source.dtype.gpu} on the graphics chip are both in the repository.` : `${source.dtype.cpu} on the processor is in the repository.`));
  }

  // 4. A visitor can download it.
  if (facts && (facts.gated !== false || facts.private)) {
    results.push(result("access", "Visitors can download it", "failed", facts.private ? `${facts.modelId} is private, so no visitor could download it.` : `${facts.modelId} is gated: a visitor would have to sign in to Hugging Face and accept its terms, and this page cannot ask them to. Choose a model that is open.`));
  } else if (facts) results.push(result("access", "Visitors can download it", "passed", "The model is public."));
  else results.push(result("access", "Visitors can download it", "skipped", "The repository's access is not known."));

  // 5. The licence is stated, and allows what a public page does.
  const stated = (license ?? facts?.license ?? "").trim();
  if (!stated) results.push(result("licence", "Licence", "warning", "The model does not state a licence. Without one, you have no right to publish it in a page. Check its Hugging Face page.", false));
  else if (RESTRICTED.test(stated)) results.push(result("licence", "Licence", "warning", `The licence is "${stated}", which can limit commercial use or where a model may be shown. Read it on the model's Hugging Face page before you publish.`, false));
  else results.push(result("licence", "Licence", "passed", `The model is licensed ${stated}. Check that this licence allows what you mean to do.`));

  // 6. What a first visit costs.
  const first = bundle.manifest.download.bytes;
  if (first === null) results.push(result("size", "First visit", "skipped", "The size of the model's files is not known."));
  else if (first >= HUGE_DOWNLOAD_BYTES) results.push(result("size", "First visit", "warning", `A first visit downloads about ${mb(first)}. Most phones and many laptops will not manage that; a smaller model or a smaller precision is kinder.`, false));
  else if (first >= LARGE_DOWNLOAD_BYTES) results.push(result("size", "First visit", "warning", `A first visit downloads about ${mb(first)}. The page asks before it starts, and the browser keeps the files after.`, false));
  else results.push(result("size", "First visit", "passed", `A first visit downloads about ${mb(first)}. The browser keeps the files after.`));

  // 7. The bundle is whole.
  const paths = new Set(bundle.files.map((f) => f.path));
  const missing = ["index.html", "app.json", HUB_MANIFEST_PATH, "runtime/dlway-hub.js", "runtime/dlway-hub-worker.js"].filter((path) => !paths.has(path));
  results.push(missing.length > 0 ? result("files", "Bundle is complete", "failed", `The bundle has no ${missing.join(", ")}.`) : result("files", "Bundle is complete", "passed", `${bundle.files.length} files, each named by its hash in ${HUB_MANIFEST_PATH}.`));

  // 8. A copy of the weights holds what the page reads.
  if (source.weights === "bundle") {
    const plan = planWeights(facts, source);
    if (!plan.ok) results.push(result("weights", "Model files in the bundle", "failed", plan.reason));
    else {
      const have = bundle.files.filter((f) => f.path.startsWith("model/"));
      const lacking = plan.files.filter((file) => !have.some((f) => f.path.endsWith(`/${file.path}`)));
      results.push(lacking.length > 0 ? result("weights", "Model files in the bundle", "failed", `${lacking.length} of the model's files are not in the bundle yet (${lacking[0].path}${lacking.length > 1 ? ", …" : ""}).`) : result("weights", "Model files in the bundle", "passed", `${have.length} files of ${source.modelId}, ${mb(have.reduce((n, f) => n + f.bytes.length, 0))}, travel with the page.`));
    }
  }

  return { results, ok: !results.some((r) => r.blocking && r.status === "failed"), summary: summarize(results) };
}
