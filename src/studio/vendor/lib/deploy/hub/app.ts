// The starting page for a Hub model: what a deployment gets with no setting touched. The page's description is the same `app.json` a model trained in DLWAY has, so the
// builder, the look, the words and the model card work the same way; what differs is what is asked (a task's inputs, not a signature's) and the examples a task can offer.
//
// Part of the code that ships in a bundle.

import { DEFAULT_STRINGS, APP_FORMAT_VERSION, BLOCK_ORDER, type AppExample, type AppSpec, type BlockId } from "../app/spec";
import { DEFAULT_ACCENT } from "../app/defaults";
import type { HubSource } from "./source";
import { hubTask, type HubTask } from "./tasks";

/** Blocks a table model's page has that a Hub page has no use for. */
export const HUB_HIDDEN_BLOCKS: BlockId[] = ["batch"];

/** The line under the title. */
export function hubTagline(task: HubTask): string {
  switch (task.id) {
    case "text-classification":
      return "Enter a text to see how the model sorts it.";
    case "zero-shot-classification":
      return "Enter a text and the labels you want it sorted into.";
    case "token-classification":
      return "Enter a text to see the people, places and organisations in it.";
    case "question-answering":
      return "Enter a passage and a question about it.";
    case "summarization":
      return "Enter a long text to get a short one.";
    case "translation":
      return "Enter a text to translate it.";
    case "text-generation":
      return "Talk to the model.";
    case "fill-mask":
      return "Write a sentence with a word missing to see what the model would put there.";
    case "image-classification":
      return "Add a picture to see what the model thinks it shows.";
    case "zero-shot-image-classification":
      return "Add a picture and the labels you want it sorted into.";
    case "image-to-text":
      return "Add a picture to get a description of it.";
    case "object-detection":
      return "Add a picture to find the objects in it.";
    case "automatic-speech-recognition":
      return "Add a recording, or speak, to get what was said as text.";
    case "audio-classification":
      return "Add a recording to see what the model thinks it is.";
  }
}

/** Examples a task can offer with no help from a person: made-up inputs, never anything of anyone's. */
export function hubExamples(task: HubTask): AppExample[] {
  switch (task.id) {
    case "text-classification":
      return [
        { label: "Praise", values: { text: "I really enjoyed this. The staff were kind and everything worked." } },
        { label: "Complaint", values: { text: "This was a waste of money and the service was slow." } },
      ];
    case "zero-shot-classification":
      return [
        { label: "A phone review", values: { text: "The new phone has a great camera and the battery lasts two days.", labels: "technology, sports, politics, cooking" } },
        { label: "A recipe", values: { text: "Simmer the onions in butter, then add the stock and a pinch of salt.", labels: "technology, sports, politics, cooking" } },
      ];
    case "token-classification":
      return [{ label: "A sentence", values: { text: "Sarah moved from Paris to London to work for Hugging Face." } }];
    case "question-answering":
      return [{ label: "A short passage", values: { context: "The Eiffel Tower is in Paris. It was finished in 1889 for the World's Fair, and it is about 330 metres tall.", question: "When was the Eiffel Tower finished?" } }];
    case "summarization":
      return [
        {
          label: "A news item",
          values: {
            text: "The city council voted on Tuesday to extend the opening hours of the central library, after a survey found that most residents who work during the day could not use it. The change starts next month and will cost about forty thousand pounds a year, which the council says will come from the existing culture budget.",
          },
        },
      ];
    case "translation":
      return [{ label: "A greeting", values: { text: "Good morning. How are you today?" } }];
    case "fill-mask":
      return [{ label: "A capital city", values: { text: "Paris is the {mask} of France." } }];
    case "text-generation":
      return [{ label: "A greeting", values: { text: "Say hello in one friendly sentence." } }];
    default:
      return [];
  }
}

/** The starting description of a web app for a Hub model. */
export function defaultHubAppSpec(source: HubSource, name: string, license = ""): AppSpec {
  const task = hubTask(source.task);
  const examples = task ? hubExamples(task) : [];
  const where = source.weights === "bundle" ? "The model is part of this page." : "The model is downloaded from Hugging Face the first time.";
  return {
    formatVersion: APP_FORMAT_VERSION,
    page: { title: name, tagline: task ? hubTagline(task) : "", description: "", language: "en", logo: "", socialImage: "" },
    look: { theme: "auto", accent: DEFAULT_ACCENT, radius: "soft", customCss: "" },
    blocks: BLOCK_ORDER.filter((id) => !HUB_HIDDEN_BLOCKS.includes(id)).map((id) => ({
      id,
      enabled: id === "examples" ? examples.length > 0 : id === "disclaimer" || id === "description" ? false : true,
    })),
    fields: {},
    results: {},
    lowConfidence: { below: 0, message: "" },
    examples,
    disclaimer: "",
    footer: "",
    card: { summary: `${source.modelId}, a model from the Hugging Face Hub, run in the visitor's browser with transformers.js.`, intendedUse: "", limits: "", license },
    strings: { ...DEFAULT_STRINGS, privacy: `Runs on your device. What you enter is not sent anywhere. ${where}` },
    offline: false,
    // A Hugging Face page has its own shell, which has no timing panel.
    speedCheck: false,
    explain: false,
  };
}
