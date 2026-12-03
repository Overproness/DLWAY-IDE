// The Hugging Face tasks a Hub deployment can serve, and what a page needs for each: the inputs it asks for, the form the answer is shown in, and the
// settings the person who publishes (and, for a few, the visitor) can change. One list, read by the Studio's screen, by the page that ships in a bundle and
// by the tests, so they cannot disagree about what a task needs.
//
// Part of the code that ships in a bundle: no imports.

export type HubTaskId =
  | "text-classification"
  | "zero-shot-classification"
  | "token-classification"
  | "question-answering"
  | "summarization"
  | "translation"
  | "text-generation"
  | "fill-mask"
  | "image-classification"
  | "zero-shot-image-classification"
  | "image-to-text"
  | "object-detection"
  | "automatic-speech-recognition"
  | "audio-classification";

/** What the page asks a visitor for. */
export type HubNeed = "text" | "labels" | "question" | "context" | "image" | "audio" | "languages" | "chat";

/** The form an answer is shown in. */
export type HubOutputKind = "classes" | "entities" | "answer" | "text" | "stream" | "boxes" | "transcript";

export type HubOptionValue = string | number | boolean;

export interface HubOptionDef {
  key: string;
  label: string;
  type: "number" | "boolean" | "text" | "select";
  default: HubOptionValue;
  min?: number;
  max?: number;
  step?: number;
  choices?: { value: string; label: string }[];
  help?: string;
  /** The visitor can change it on the page, under Settings. Otherwise it is the publisher's choice alone. */
  visitor?: boolean;
}

export interface HubTask {
  id: HubTaskId;
  label: string;
  group: "Text" | "Pictures" | "Speech";
  /** One line, for the list a person chooses from. */
  blurb: string;
  needs: HubNeed[];
  output: HubOutputKind;
  options: HubOptionDef[];
}

const topK = (value: number): HubOptionDef => ({ key: "top_k", label: "Answers listed", type: "number", default: value, min: 1, max: 20, step: 1, visitor: true });
const maxTokens = (value: number, max = 2048): HubOptionDef => ({ key: "max_new_tokens", label: "Longest answer (tokens)", type: "number", default: value, min: 8, max, step: 8, visitor: true, help: "A token is about three quarters of a word." });

export const HUB_TASKS: HubTask[] = [
  { id: "text-classification", label: "Text classification", group: "Text", blurb: "Sorts a text into classes: sentiment, topic, intent.", needs: ["text"], output: "classes", options: [topK(3)] },
  {
    id: "zero-shot-classification",
    label: "Zero-shot text classification",
    group: "Text",
    blurb: "Sorts a text into classes the visitor names.",
    needs: ["text", "labels"],
    output: "classes",
    options: [
      { key: "labels", label: "Labels offered at the start", type: "text", default: "", help: "Separated by commas. The visitor can change them." },
      { key: "multi_label", label: "More than one label can be true", type: "boolean", default: false, visitor: true },
      { key: "hypothesis_template", label: "Sentence the model tests each label with", type: "text", default: "This example is {}.", help: "{} is replaced by the label." },
    ],
  },
  { id: "token-classification", label: "Entity recognition", group: "Text", blurb: "Marks the people, places and organisations in a text.", needs: ["text"], output: "entities", options: [] },
  { id: "question-answering", label: "Question answering", group: "Text", blurb: "Finds the answer to a question in a passage.", needs: ["question", "context"], output: "answer", options: [] },
  { id: "summarization", label: "Summarisation", group: "Text", blurb: "Shortens a text.", needs: ["text"], output: "text", options: [maxTokens(128, 512)] },
  {
    id: "translation",
    label: "Translation",
    group: "Text",
    blurb: "Translates a text into another language.",
    needs: ["text", "languages"],
    output: "text",
    options: [
      { key: "src_lang", label: "From", type: "text", default: "", help: "Only for models that translate between many languages." },
      { key: "tgt_lang", label: "To", type: "text", default: "" },
      maxTokens(256, 1024),
    ],
  },
  {
    id: "text-generation",
    label: "Chat and text generation",
    group: "Text",
    blurb: "Writes text from a prompt, or holds a conversation.",
    needs: ["chat"],
    output: "stream",
    options: [
      { key: "mode", label: "Form", type: "select", default: "chat", choices: [{ value: "chat", label: "A conversation" }, { value: "complete", label: "Continue the text" }], help: "Choose a conversation for a model trained to follow instructions." },
      { key: "system", label: "Instructions to the model", type: "text", default: "You are a helpful assistant.", help: "Said once, before the conversation. Only for a conversation." },
      maxTokens(256),
      { key: "temperature", label: "Creativity", type: "number", default: 0.7, min: 0.1, max: 1.5, step: 0.1, visitor: true },
    ],
  },
  { id: "fill-mask", label: "Fill in the blank", group: "Text", blurb: "Guesses the word that is missing from a sentence.", needs: ["text"], output: "classes", options: [topK(5)] },
  { id: "image-classification", label: "Image classification", group: "Pictures", blurb: "Says what a picture shows.", needs: ["image"], output: "classes", options: [topK(5)] },
  {
    id: "zero-shot-image-classification",
    label: "Zero-shot image classification",
    group: "Pictures",
    blurb: "Sorts a picture into classes the visitor names.",
    needs: ["image", "labels"],
    output: "classes",
    options: [
      { key: "labels", label: "Labels offered at the start", type: "text", default: "", help: "Separated by commas. The visitor can change them." },
      { key: "hypothesis_template", label: "Sentence the model tests each label with", type: "text", default: "This is a photo of {}.", help: "{} is replaced by the label." },
    ],
  },
  { id: "image-to-text", label: "Picture captioning", group: "Pictures", blurb: "Describes a picture in words.", needs: ["image"], output: "text", options: [maxTokens(64, 256)] },
  {
    id: "object-detection",
    label: "Object detection",
    group: "Pictures",
    blurb: "Finds the objects in a picture and draws a box round each.",
    needs: ["image"],
    output: "boxes",
    options: [{ key: "threshold", label: "Least sure to show", type: "number", default: 0.5, min: 0.05, max: 0.99, step: 0.05, visitor: true }],
  },
  {
    id: "automatic-speech-recognition",
    label: "Speech to text",
    group: "Speech",
    blurb: "Writes down what is said in a recording, or into the microphone.",
    needs: ["audio"],
    output: "transcript",
    options: [
      { key: "language", label: "Language spoken", type: "text", default: "", help: "Only for models that hear many languages. Empty lets the model decide." },
      { key: "translate", label: "Translate into English", type: "boolean", default: false, help: "Only for models that hear many languages." },
      { key: "timestamps", label: "Show when each part was said", type: "boolean", default: false, visitor: true },
    ],
  },
  { id: "audio-classification", label: "Audio classification", group: "Speech", blurb: "Says what a sound is: a word, a kind of music, a noise.", needs: ["audio"], output: "classes", options: [topK(5)] },
];

const BY_ID = new Map<string, HubTask>(HUB_TASKS.map((task) => [task.id, task]));

export const isHubTask = (id: string): id is HubTaskId => BY_ID.has(id);

/** The task, or null for a task the Hub has and a page cannot serve (text to image, depth, segmentation). */
export function hubTask(id: string | null | undefined): HubTask | null {
  return id ? (BY_ID.get(id) ?? null) : null;
}

/** The settings a task starts with: every option at its default. */
export function defaultOptions(task: HubTask): Record<string, HubOptionValue> {
  return Object.fromEntries(task.options.map((option) => [option.key, option.default]));
}

/** Whether the task asks for a recording or a file of sound. The microphone is the only device a page asks the visitor for besides the camera. */
export const usesMicrophone = (task: HubTask): boolean => task.needs.includes("audio");
export const usesCamera = (task: HubTask): boolean => task.needs.includes("image");

/** Tasks a Hub model can be listed under that this module has no page for, with the reason. Shown beside the choice, never hidden. */
export const UNSUPPORTED_TASKS: Record<string, string> = {
  "text-to-image": "transformers.js has no pipeline that draws pictures.",
  "text-to-speech": "A page cannot yet play what a speech model writes.",
  "image-segmentation": "Showing a mask over a picture is not built yet.",
  "depth-estimation": "Showing a depth map is not built yet.",
  "feature-extraction": "A model that turns text into numbers has nothing a visitor can read; use it as an encoder in a model you train.",
  "sentence-similarity": "A model that turns text into numbers has nothing a visitor can read; use it as an encoder in a model you train.",
  "text2text-generation": "Choose Summarisation or Translation, whichever this model does.",
  "image-text-to-text": "A model that reads pictures and writes about them is not built yet.",
  "visual-question-answering": "A model that answers questions about a picture is not built yet.",
  "document-question-answering": "A model that answers questions about a document is not built yet.",
};

/** Why the Hub's own label for a model has no page, or null when it has one (or none was given). */
export function unsupportedReason(pipelineTag: string | null | undefined): string | null {
  if (!pipelineTag || BY_ID.has(pipelineTag)) return null;
  return UNSUPPORTED_TASKS[pipelineTag] ?? `A page for "${pipelineTag}" is not built yet.`;
}
