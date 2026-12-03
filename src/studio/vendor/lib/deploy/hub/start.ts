// The settings a new deployment of a Hugging Face model starts with: the task, the precisions the repository has, the back end left to the page, the task's own settings at their
// defaults, and the languages a model that needs two is given. Everything here is editable on the Model section; none of it is a limit.

import type { HubFacts } from "./facts";
import { recommendedDtypes } from "./facts";
import { translationFamily, translationLanguages } from "./languages";
import type { HubSource } from "./source";
import { defaultOptions, hubTask, type HubTaskId } from "./tasks";

/** The language a model translates from and to when nothing else is said: English into French, the pair most models have. */
function startingLanguages(modelId: string, modelType: string | null | undefined): { src_lang: string; tgt_lang: string } | null {
  const family = translationFamily(modelId, modelType);
  if (!family) return null;
  const list = translationLanguages(family);
  const code = (name: string) => list.find((language) => language.name === name)?.code ?? list[0]?.code ?? "";
  return { src_lang: code("English"), tgt_lang: code("French") };
}

/** A new deployment's source. `facts` may be null (the Hub could not be asked): the precisions are then the ones most models have. */
export function startingSource(modelId: string, taskId: HubTaskId, facts: HubFacts | null): HubSource {
  const task = hubTask(taskId)!;
  const dtype = facts?.onnx ? recommendedDtypes(facts, task) : { cpu: "q8" as const, gpu: "fp32" as const };
  const options = defaultOptions(task);
  if (task.id === "translation") Object.assign(options, startingLanguages(modelId, facts?.modelType) ?? {});
  // A model made to follow instructions is spoken to; one that only continues text is given the start of a text.
  if (task.id === "text-generation") options.mode = /instruct|chat|[-_]it\b|assistant|zephyr|tinyllama|smollm2-\d+m-instruct/i.test(modelId) || facts?.pipelineTag === "conversational" ? "chat" : "complete";
  return { modelId, task: taskId, revision: facts?.revision ?? null, dtype, device: "auto", options, weights: "hub" };
}
