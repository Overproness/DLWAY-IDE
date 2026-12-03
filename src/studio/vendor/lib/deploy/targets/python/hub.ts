// A Hugging Face model as a Python app: the same Streamlit, Gradio and API files as for a model trained in DLWAY, around `transformers.pipeline` instead of the DLWAY runtime. Every task the page
// serves can be made into any of the three: the ones that take a text, a picture or a recording, and the ones that ask for more (the labels to sort into, a question and the passage it is about,
// the languages of a translation, how sure a box must be to be drawn). What the person set on the deployment (the labels it starts with, the sentence a label is tested with, how many answers are
// listed, how long an answer may be) is written into the app, so that it starts as the page does.

import { textFile, type BundleFile } from "../../bundle/files";
import { defaultOptions, hubTask, type HubOptionValue } from "../../hub/tasks";
import { pyFile, pyString } from "./common";
import { PYTHON_PINS } from "./pins";

export type HubPythonTarget = "streamlit" | "gradio" | "api";
export type HubInput = "text" | "image" | "audio";
/** How an answer is shown: bars of classes, one answer out of a passage, boxes on the picture, or a text. */
export type HubAnswer = "classes" | "answer" | "boxes" | "text";

/** An input beyond the first, with the value an app starts from. */
interface Extra {
  /** The Python name, which is also the keyword `hub_model.run` takes and the field of an API's request. */
  key: string;
  label: string;
  kind: "text" | "area" | "toggle" | "number";
  default: string | number | boolean;
  help?: string;
  /** The app does not run until it has something. */
  required?: boolean;
  min?: number;
  max?: number;
  step?: number;
}

interface TaskSpec {
  input: HubInput;
  /** What the first input is called, and for a text how many lines it has. */
  label: string;
  lines: number;
  /** The name of the first input in an API's request: "text", or "question". */
  field: string;
  extra: Extra[];
  /** Keyword arguments for every call of the pipeline. */
  kwargs: Record<string, unknown>;
  answer: HubAnswer;
  /** The body of `_call(pipe, value, extra)`, when the task is not a plain `pipe(value, **OPTIONS)`. */
  call?: string;
  /** Lines for the top of hub_model.py: what the call reads besides OPTIONS. */
  constants?: string[];
  /** What to tell the person about entering an input. */
  hint?: string;
  /** Libraries the task's models commonly need besides transformers and PyTorch. */
  requires?: string[];
  /** The task's pipeline is not in the transformers the other apps are pinned to (see PYTHON_PINS.transformersLegacy). */
  legacy?: boolean;
}

export interface HubPythonInput {
  modelId: string;
  task: string;
  /** The deployment's settings for the task (`manifest.hub.options`). Whatever is missing is the task's default. */
  options?: Record<string, HubOptionValue>;
  /** For a model that translates between many languages: the family, so the app asks for the codes it reads. */
  translation?: "m2m100" | "nllb" | "mbart50" | null;
}

const CODES: Record<string, string> = { m2m100: "Language codes of this family look like en, fr, de.", nllb: "Language codes of this family look like eng_Latn, fra_Latn, deu_Latn.", mbart50: "Language codes of this family look like en_XX, fr_XX, de_DE." };

const text = (options: Record<string, HubOptionValue>, key: string): string => String(options[key] ?? "");
const number = (options: Record<string, HubOptionValue>, key: string, fallback: number): number => (typeof options[key] === "number" ? (options[key] as number) : fallback);
const flag = (options: Record<string, HubOptionValue>, key: string): boolean => options[key] === true;

const AUDIO_HINT = "Reading audio needs ffmpeg on the machine that runs the app.";
const LABEL_HELP = "Separate them with commas.";

/** The task's spec for these settings, or null for a task the apps do not cover. */
function specFor(task: string, o: Record<string, HubOptionValue>, translation: HubPythonInput["translation"]): TaskSpec | null {
  const plain = { input: "text" as HubInput, label: "Text", lines: 5, field: "text", extra: [] as Extra[], kwargs: {} as Record<string, unknown>, answer: "text" as HubAnswer };
  const classes = (input: HubInput, kwargs: Record<string, unknown>): TaskSpec => ({ ...plain, input, label: input === "image" ? "Picture" : input === "audio" ? "Audio" : "Text", kwargs, answer: "classes", ...(input === "audio" ? { hint: AUDIO_HINT } : null) });
  switch (task) {
    case "text-classification":
      return classes("text", { top_k: number(o, "top_k", 3) });
    case "fill-mask":
      return { ...classes("text", { top_k: number(o, "top_k", 5) }), hint: "Put the model's mask word where a word is missing (for most models: [MASK] or <mask>)." };
    case "image-classification":
      return classes("image", { top_k: number(o, "top_k", 5) });
    case "audio-classification":
      return classes("audio", { top_k: number(o, "top_k", 5) });
    case "token-classification":
      return { ...plain, kwargs: { aggregation_strategy: "simple" } };
    case "summarization":
      return { ...plain, kwargs: { max_new_tokens: number(o, "max_new_tokens", 128) }, requires: ["sentencepiece"], legacy: true };
    case "translation": {
      const many: Extra[] = translation
        ? [
            { key: "src_lang", label: "From", kind: "text", default: text(o, "src_lang"), help: CODES[translation] },
            { key: "tgt_lang", label: "To", kind: "text", default: text(o, "tgt_lang"), help: "The language to translate into.", required: true },
          ]
        : [];
      return {
        ...plain,
        extra: many,
        kwargs: { max_new_tokens: number(o, "max_new_tokens", 256) },
        requires: ["sentencepiece"],
        legacy: true,
        call: ["kwargs = dict(OPTIONS)", 'for key in ("src_lang", "tgt_lang"):', "    if str(extra.get(key) or '').strip():", "        kwargs[key] = extra[key].strip()", "return pipe(value, **kwargs)"].join("\n"),
      };
    }
    case "text-generation": {
      const chat = text(o, "mode") !== "complete";
      return {
        ...plain,
        label: chat ? "Message" : "Text to continue",
        lines: chat ? 4 : 6,
        // Without a temperature the model is asked not to sample: some models' own settings sample, and a temperature of nothing is the most likely word each time.
        kwargs: { max_new_tokens: number(o, "max_new_tokens", 256), ...(number(o, "temperature", 0.7) > 0 ? { do_sample: true, temperature: number(o, "temperature", 0.7) } : { do_sample: false }) },
        constants: [`MODE = ${pyString(chat ? "chat" : "complete")}  # chat: the text is a message to a model that follows instructions; complete: the text is continued`, `SYSTEM = ${pyString(text(o, "system"))}`],
        call: [
          'if MODE == "chat" and getattr(pipe.tokenizer, "chat_template", None):',
          '    messages = ([{"role": "system", "content": SYSTEM}] if SYSTEM.strip() else []) + [{"role": "user", "content": value}]',
          "    return pipe(messages, **OPTIONS)",
          "return pipe(value, **OPTIONS)",
        ].join("\n"),
      };
    }
    case "image-to-text":
      return { ...plain, input: "image", label: "Picture", kwargs: { max_new_tokens: number(o, "max_new_tokens", 64) }, legacy: true };
    case "automatic-speech-recognition": {
      const generate: Record<string, unknown> = {};
      if (text(o, "language").trim()) generate.language = text(o, "language").trim();
      if (flag(o, "translate")) generate.task = "translate";
      return { ...plain, input: "audio", label: "Audio", kwargs: { ...(flag(o, "timestamps") ? { return_timestamps: true } : null), ...(Object.keys(generate).length > 0 ? { generate_kwargs: generate } : null) }, hint: AUDIO_HINT };
    }
    case "zero-shot-classification":
      return {
        ...plain,
        answer: "classes",
        extra: [
          { key: "labels", label: "Labels", kind: "text", default: text(o, "labels"), help: LABEL_HELP, required: true },
          { key: "multi_label", label: "More than one label can be true", kind: "toggle", default: flag(o, "multi_label") },
        ],
        kwargs: {},
        constants: [`HYPOTHESIS = ${pyString(text(o, "hypothesis_template") || "This example is {}.")}  # the sentence each label is tested with; {} is the label`],
        call: [
          'result = pipe(value, candidate_labels=split_labels(extra.get("labels")), multi_label=bool(extra.get("multi_label")), hypothesis_template=HYPOTHESIS, **OPTIONS)',
          "# The pipeline answers with two lists; the apps read a list of labels with their scores, as for every other classifier.",
          'return [{"label": label, "score": score} for label, score in zip(result["labels"], result["scores"])]',
        ].join("\n"),
      };
    case "zero-shot-image-classification":
      return {
        ...plain,
        input: "image",
        label: "Picture",
        answer: "classes",
        extra: [{ key: "labels", label: "Labels", kind: "text", default: text(o, "labels"), help: LABEL_HELP, required: true }],
        constants: [`HYPOTHESIS = ${pyString(text(o, "hypothesis_template") || "This is a photo of {}.")}  # the sentence each label is tested with; {} is the label`],
        call: 'return pipe(value, candidate_labels=split_labels(extra.get("labels")), hypothesis_template=HYPOTHESIS, **OPTIONS)',
      };
    case "question-answering":
      return {
        ...plain,
        label: "Question",
        lines: 1,
        field: "question",
        answer: "answer",
        legacy: true,
        extra: [{ key: "context", label: "Passage", kind: "area", default: "", help: "The text the answer is to be found in.", required: true }],
        call: ['if not str(extra.get("context") or "").strip():', '    raise ValueError("Give the passage the answer is in.")', 'return pipe(question=value, context=extra["context"], **OPTIONS)'].join("\n"),
      };
    case "object-detection": {
      // The slider the page and the apps offer runs from 0.05 to 0.99; a starting value outside it would be refused by the slider.
      const threshold = Math.min(0.99, Math.max(0.05, number(o, "threshold", 0.5)));
      return {
        ...plain,
        input: "image",
        label: "Picture",
        answer: "boxes",
        extra: [{ key: "threshold", label: "Least sure to show", kind: "number", default: threshold, min: 0.05, max: 0.99, step: 0.05 }],
        requires: ["timm"],
        call: 'return pipe(value, threshold=float(extra.get("threshold") or THRESHOLD), **OPTIONS)',
        constants: [`THRESHOLD = ${threshold}`],
      };
    }
    default:
      return null;
  }
}

export const HUB_PYTHON_TARGETS: { id: HubPythonTarget; label: string }[] = [
  { id: "streamlit", label: "Streamlit app" },
  { id: "gradio", label: "Gradio app" },
  { id: "api", label: "REST API" },
];

export interface HubPythonSupport {
  ok: boolean;
  reason?: string;
}

export function hubPythonSupport(task: string): HubPythonSupport {
  if (!specFor(task, {}, null)) return { ok: false, reason: `The task ${task} is not one the Python apps cover yet.` };
  return { ok: true };
}

/** Python source for a value that is JSON-shaped. */
function py(value: unknown): string {
  if (value === null || value === undefined) return "None";
  if (typeof value === "boolean") return value ? "True" : "False";
  if (typeof value === "number") return String(value);
  if (typeof value === "string") return pyString(value);
  if (Array.isArray(value)) return `[${value.map(py).join(", ")}]`;
  return `{${Object.entries(value as Record<string, unknown>).map(([k, v]) => `${pyString(k)}: ${py(v)}`).join(", ")}}`;
}

const indent = (code: string, by = "    "): string => code.split("\n").map((line) => (line ? by + line : line)).join("\n");

const MODEL_MODULE = (modelId: string, task: string, spec: TaskSpec, hint: string) => String.raw`"""The model this app runs: a Hugging Face model, through transformers' pipeline. Made by DLWAY.

The model is downloaded from the Hugging Face Hub the first time it is used, and kept by the transformers library after that.
"""

from __future__ import annotations

MODEL_ID = ${pyString(modelId)}
TASK = ${pyString(task)}
INPUT = ${pyString(spec.input)}  # the first input: text, image or audio
ANSWER = ${pyString(spec.answer)}  # how the answer is shown: classes, answer, boxes or text
OPTIONS = ${py(spec.kwargs)}  # keyword arguments for every call of the pipeline
HINT = ${pyString(hint)}
${(spec.constants ?? []).join("\n")}
# What the task asks for besides the first input, with the values the apps start from.
EXTRA = ${py(Object.fromEntries(spec.extra.map((f) => [f.key, f.default])))}

_pipeline = None


def load():
    """The pipeline, made once."""
    global _pipeline
    if _pipeline is None:
        from transformers import pipeline

        _pipeline = pipeline(TASK, model=MODEL_ID)
    return _pipeline


def json_safe(value):
    """The answer with numpy numbers made into plain ones, so that it can be shown and sent as JSON."""
    if isinstance(value, dict):
        return {key: json_safe(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [json_safe(item) for item in value]
    if hasattr(value, "item") and callable(value.item) and getattr(value, "ndim", 1) == 0:
        return value.item()
    if hasattr(value, "tolist"):
        return value.tolist()
    return value


def split_labels(text) -> list[str]:
    """The labels a person typed, separated by commas. At least two are needed to choose between."""
    labels = [label.strip() for label in str(text or "").split(",") if label.strip()]
    if len(labels) < 2:
        raise ValueError("Enter at least two labels, separated by commas.")
    return labels


def _call(pipe, value, extra):
    """Asks the pipeline, the way the task wants to be asked."""
${indent(spec.call ?? "return pipe(value, **OPTIONS)")}


def run(value, **extra):
    """Runs the model on a text, a PIL picture or the path of an audio file, and returns what the pipeline answers.

    The other inputs the task takes (see EXTRA) are given by name: run(text, labels="good, bad").
    """
    return json_safe(_call(load(), value, extra))


def headline(result) -> str:
    """The answer in a few words, where the task has one: the top label, the text it wrote, the objects it found."""
    items = result if isinstance(result, list) else [result]
    if ANSWER == "boxes":
        found = [item for item in items if isinstance(item, dict) and "box" in item]
        if not found:
            return "Nothing found above the threshold."
        return f"{len(found)} found: " + ", ".join(f"{item['label']} ({item['score']:.0%})" for item in found)
    first = items[0] if items else None
    if isinstance(first, list) and first:
        first = first[0]
    if not isinstance(first, dict):
        return ""
    if "answer" in first:
        return f"{first['answer']} ({first['score']:.1%})" if "score" in first else str(first["answer"])
    for key in ("generated_text", "summary_text", "translation_text", "text"):
        if key in first:
            said = first[key]
            # A conversation comes back as the messages, the model's last.
            return str(said[-1]["content"]) if isinstance(said, list) and said and isinstance(said[-1], dict) else str(said)
    if "label" in first and "score" in first:
        return f"{first['label']} ({first['score']:.1%})"
    if "token_str" in first and "score" in first:
        return f"{first['token_str'].strip()} ({first['score']:.1%})"
    if "entity_group" in first:
        return ", ".join(f"{item['word']} ({item['entity_group']})" for item in items if isinstance(item, dict) and "word" in item)
    return ""


def annotate(image, result):
    """The picture with a box and a name round each object the model found."""
    from PIL import ImageDraw

    picture = image.copy()
    draw = ImageDraw.Draw(picture)
    for item in result or []:
        box = item["box"]
        draw.rectangle([box["xmin"], box["ymin"], box["xmax"], box["ymax"]], outline="red", width=3)
        draw.text((box["xmin"] + 4, box["ymin"] + 4), f"{item['label']} {item['score']:.0%}", fill="red")
    return picture
`;

// ── Streamlit ─────────────────────────────────────────────────────────────────────────────────

const help = (f: { help?: string }) => (f.help ? `, help=${pyString(f.help)}` : "");

function streamlitMain(spec: TaskSpec): string {
  switch (spec.input) {
    case "text":
      return spec.lines <= 1
        ? String.raw`value = st.text_input(${pyString(spec.label)}, help=hub_model.HINT or None)`
        : String.raw`value = st.text_area(${pyString(spec.label)}, height=${spec.lines * 28}, help=hub_model.HINT or None)`;
    case "image":
      return String.raw`upload = st.file_uploader(${pyString(spec.label)}, type=["png", "jpg", "jpeg", "webp", "bmp", "gif"])
value = None
if upload is not None:
    from PIL import Image

    value = Image.open(upload).convert("RGB")
    st.image(value, width=240)`;
    case "audio":
      return String.raw`upload = st.file_uploader(${pyString(spec.label)}, type=["wav", "mp3", "flac", "ogg", "m4a"], help=hub_model.HINT or None)
value = None
if upload is not None:
    import tempfile
    from pathlib import Path

    suffix = Path(upload.name).suffix or ".wav"
    with tempfile.NamedTemporaryFile(delete=False, suffix=suffix) as handle:
        handle.write(upload.getvalue())
    value = handle.name
    st.audio(upload)`;
  }
}

function streamlitExtra(f: Extra): string {
  const start = `hub_model.EXTRA[${pyString(f.key)}]`;
  switch (f.kind) {
    case "toggle":
      return `${f.key} = st.checkbox(${pyString(f.label)}, value=${start}${help(f)})`;
    case "area":
      return `${f.key} = st.text_area(${pyString(f.label)}, value=${start}, height=200${help(f)})`;
    case "number":
      return `${f.key} = st.slider(${pyString(f.label)}, min_value=${f.min}, max_value=${f.max}, value=${start}, step=${f.step}${help(f)})`;
    default:
      return `${f.key} = st.text_input(${pyString(f.label)}, value=${start}${help(f)})`;
  }
}

/** The condition under which the first input and the required extras are filled in. */
function readiness(spec: TaskSpec): string {
  const first = spec.input === "text" ? "bool(value.strip())" : "value is not None";
  return [first, ...spec.extra.filter((f) => f.required && f.kind !== "toggle" && f.kind !== "number").map((f) => `bool(${f.key}.strip())`)].join(" and ");
}

const runArguments = (spec: TaskSpec) => ["value", ...spec.extra.map((f) => `${f.key}=${f.key}`)].join(", ");

function streamlitApp(spec: TaskSpec): string {
  return `"""A Streamlit app for a Hugging Face model, made by DLWAY.

Run it:   pip install -r requirements.txt
          streamlit run streamlit_app.py
"""

import streamlit as st

import hub_model

st.set_page_config(page_title=hub_model.MODEL_ID, page_icon="🤗")
st.title(hub_model.MODEL_ID)
st.caption(hub_model.TASK.replace("-", " ").capitalize() + " · runs on this machine with transformers")

${streamlitMain(spec)}
${spec.extra.map(streamlitExtra).join("\n")}
ready = ${readiness(spec)}

if st.button("Run", type="primary", disabled=not ready):
    try:
        with st.spinner("Running… the first time the model is downloaded."):
            result = hub_model.run(${runArguments(spec)})
    except Exception as error:
        st.error(str(error))
        st.stop()
    answer = hub_model.headline(result)
    if answer:
        st.markdown("### " + answer)
${spec.answer === "boxes" ? "    st.image(hub_model.annotate(value, result))\n" : ""}    st.json(result)
`;
}

// ── Gradio ────────────────────────────────────────────────────────────────────────────────────

function gradioMain(spec: TaskSpec): string {
  switch (spec.input) {
    case "text":
      return `gr.Textbox(lines=${spec.lines}, label=${pyString(spec.label)}, info=hub_model.HINT or None)`;
    case "image":
      return `gr.Image(type="pil", label=${pyString(spec.label)})`;
    case "audio":
      return `gr.Audio(type="filepath", label=${pyString(spec.label)})`;
  }
}

function gradioExtra(f: Extra): string {
  const start = `hub_model.EXTRA[${pyString(f.key)}]`;
  const info = f.help ? `, info=${pyString(f.help)}` : "";
  switch (f.kind) {
    case "toggle":
      return `gr.Checkbox(label=${pyString(f.label)}, value=${start}${info})`;
    case "area":
      return `gr.Textbox(lines=8, label=${pyString(f.label)}, value=${start}${info})`;
    case "number":
      return `gr.Slider(minimum=${f.min}, maximum=${f.max}, step=${f.step}, value=${start}, label=${pyString(f.label)}${info})`;
    default:
      return `gr.Textbox(label=${pyString(f.label)}, value=${start}${info})`;
  }
}

function gradioApp(spec: TaskSpec): string {
  const boxes = spec.answer === "boxes";
  const args = ["value", ...spec.extra.map((f) => f.key)].join(", ");
  return String.raw`"""A Gradio app for a Hugging Face model, made by DLWAY.

Run it:   pip install -r requirements.txt
          python app.py
"""

import gradio as gr

import hub_model


def predict(${args}):
    if value is None or (isinstance(value, str) and not value.strip()):
        raise gr.Error("Give the model something to read.")
    try:
        result = hub_model.run(${runArguments(spec)})
    except Exception as error:
        raise gr.Error(str(error))
    return hub_model.headline(result), result${boxes ? ", hub_model.annotate(value, result)" : ""}


demo = gr.Interface(
    fn=predict,
    inputs=[${[gradioMain(spec), ...spec.extra.map(gradioExtra)].join(", ")}],
    outputs=[gr.Textbox(label="Answer"), gr.JSON(label="Details")${boxes ? ', gr.Image(label="Objects found")' : ""}],
    title=hub_model.MODEL_ID,
    description=hub_model.TASK.replace("-", " ").capitalize() + ", running on this machine with transformers.",
    flagging_mode="never",
)

if __name__ == "__main__":
    demo.launch()
`;
}

// ── The API ───────────────────────────────────────────────────────────────────────────────────

const PYDANTIC_TYPE: Record<Extra["kind"], string> = { text: "str", area: "str", toggle: "bool", number: "float" };

function apiApp(spec: TaskSpec): string {
  const head = String.raw`"""A REST API for a Hugging Face model, made by DLWAY.

Run it:   pip install -r requirements.txt
          uvicorn api:app --port 8000
Then open http://localhost:8000/docs.

Set DLWAY_API_KEY to ask for an X-API-Key header on /predict.
"""

import os
from typing import Optional

from fastapi import Depends, FastAPI, Header, HTTPException
from fastapi.responses import RedirectResponse

import hub_model

app = FastAPI(title=hub_model.MODEL_ID, description=hub_model.TASK + " with transformers.", version="1")


def require_key(x_api_key: Optional[str] = Header(default=None)) -> None:
    expected = os.environ.get("DLWAY_API_KEY")
    if expected and x_api_key != expected:
        raise HTTPException(status_code=401, detail="Missing or wrong X-API-Key.")


@app.get("/", include_in_schema=False)
def home():
    return RedirectResponse("/docs")


@app.get("/healthz")
def healthz():
    return {"status": "ok", "model": hub_model.MODEL_ID, "task": hub_model.TASK}


@app.get("/signature")
def signature():
    return {"model": hub_model.MODEL_ID, "task": hub_model.TASK, "input": hub_model.INPUT, "extra": hub_model.EXTRA}
`;
  const forwarded = spec.extra.map((f) => `${f.key}=${f.key}`);
  if (spec.input === "text") {
    const first = spec.field;
    const body = [`    ${first}: str`, ...spec.extra.map((f) => `    ${f.key}: ${PYDANTIC_TYPE[f.kind]} = hub_model.EXTRA[${pyString(f.key)}]`)].join("\n");
    return (
      head +
      String.raw`

from pydantic import BaseModel


class Item(BaseModel):
${body}


@app.post("/predict", dependencies=[Depends(require_key)])
def predict(item: Item):
    try:
        result = hub_model.run(${[`item.${first}`, ...spec.extra.map((f) => `${f.key}=item.${f.key}`)].join(", ")})
    except Exception as error:
        raise HTTPException(status_code=422, detail=str(error))
    return {"answer": hub_model.headline(result), "result": result}
`
    );
  }
  const form = spec.extra.map((f) => `, ${f.key}: ${PYDANTIC_TYPE[f.kind]} = Form(default=hub_model.EXTRA[${pyString(f.key)}])`).join("");
  const convert =
    spec.input === "image"
      ? ["        import io", "        from PIL import Image", "", `        result = hub_model.run(${["Image.open(io.BytesIO(await file.read())).convert(\"RGB\")", ...forwarded].join(", ")})`].join("\n")
      : ["        suffix = Path(file.filename or \"audio.wav\").suffix or \".wav\"", "        with tempfile.NamedTemporaryFile(delete=False, suffix=suffix) as handle:", "            handle.write(await file.read())", `        result = hub_model.run(${["handle.name", ...forwarded].join(", ")})`].join("\n");
  return (
    head +
    String.raw`

import tempfile
from pathlib import Path

from fastapi import File, Form, UploadFile


@app.post("/predict", dependencies=[Depends(require_key)])
async def predict(file: UploadFile = File(..., description="${spec.input === "image" ? "A picture." : "An audio file."}")${form}):
    try:
${convert}
    except Exception as error:
        raise HTTPException(status_code=422, detail=str(error))
    return {"answer": hub_model.headline(result), "result": result}
`
  );
}

function requirementsFor(target: HubPythonTarget, spec: TaskSpec): string {
  const lines = [`transformers==${spec.legacy ? PYTHON_PINS.transformersLegacy : PYTHON_PINS.transformers}`, `torch==${PYTHON_PINS.torch}`, `numpy${PYTHON_PINS.numpy}`];
  if (spec.input === "image") lines.push(`pillow${PYTHON_PINS.pillow}`);
  lines.push(...(spec.requires ?? []));
  if (target === "streamlit") lines.push(`streamlit==${PYTHON_PINS.streamlit}`);
  if (target === "gradio") lines.push(`gradio==${spec.legacy ? PYTHON_PINS.gradioLegacy : PYTHON_PINS.gradio}`);
  if (target === "api") lines.push(`fastapi==${PYTHON_PINS.fastapi}`, `uvicorn==${PYTHON_PINS.uvicorn}`, ...(spec.input !== "text" ? [`python-multipart==${PYTHON_PINS.multipart}`] : []));
  return `${lines.join("\n")}\n`;
}

const APP_FILE: Record<HubPythonTarget, string> = { streamlit: "streamlit_app.py", gradio: "app.py", api: "api.py" };
const RUN: Record<HubPythonTarget, string> = { streamlit: "streamlit run streamlit_app.py", gradio: "python app.py", api: "uvicorn api:app --port 8000" };

/** The files of a Hugging Face model as a Python app. Throws when the task is not one it covers. */
export function hubPythonFiles(target: HubPythonTarget, input: HubPythonInput): BundleFile[] {
  const task = hubTask(input.task);
  const spec = specFor(input.task, { ...(task ? defaultOptions(task) : null), ...input.options }, input.translation ?? null);
  if (!spec) throw new Error(`The task ${input.task} is not one the Python apps cover yet.`);
  const modelId = input.modelId.trim();
  if (!/^[\w.-]+(\/[\w.-]+)?$/.test(modelId)) throw new Error(`"${modelId}" does not look like a Hugging Face model id (owner/name).`);
  const app = target === "streamlit" ? streamlitApp(spec) : target === "gradio" ? gradioApp(spec) : apiApp(spec);
  const readme = [
    `# ${modelId} as ${target === "api" ? "a REST API" : `a ${target === "streamlit" ? "Streamlit" : "Gradio"} app`}`,
    "",
    `Made by DLWAY. It runs the Hugging Face model \`${modelId}\` (${input.task}) on the machine that runs the app, with the transformers library. The model is downloaded from the Hub the first time it is used.`,
    "",
    "## Run it",
    "",
    "```",
    "pip install -r requirements.txt",
    RUN[target],
    "```",
    "",
    `Python 3.10 to 3.13. Tested with transformers ${spec.legacy ? PYTHON_PINS.transformersLegacy : PYTHON_PINS.transformers} and PyTorch ${PYTHON_PINS.torch}. PyTorch is a large install.`,
    ...(spec.legacy ? ["", `This task is pinned to transformers ${PYTHON_PINS.transformersLegacy}, the last version that still has its pipeline (transformers 5 removed it).${target === "gradio" ? ` For the same reason it uses Gradio ${PYTHON_PINS.gradioLegacy}, the newest that works with it.` : ""}`] : []),
    ...(spec.hint ? ["", spec.hint] : []),
    ...(spec.extra.length > 0 ? ["", `Besides ${spec.input === "text" ? "the text" : spec.input === "image" ? "the picture" : "the recording"}, it asks for ${spec.extra.map((f) => f.label.toLowerCase()).join(" and ")}. They start as you set them in DLWAY, and are the keywords of \`hub_model.run\`.`] : []),
    "",
    "Nothing is hosted by DLWAY: this folder is yours.",
    "",
  ].join("\n");
  const files = [pyFile(APP_FILE[target], app), pyFile("hub_model.py", MODEL_MODULE(modelId, input.task, spec, spec.hint ?? "")), pyFile("requirements.txt", requirementsFor(target, spec)), textFile("README.md", readme, "text/markdown")];
  return files.sort((a, b) => (a.path < b.path ? -1 : 1));
}
