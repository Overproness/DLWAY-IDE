// The Gradio app: `app.py`, an interface with the inputs and the examples of the web page, over the shared runtime. It runs the bundle's self-test when it starts and shows
// a failure in place of the interface, and a model that takes a row of values gets a second tab that scores a CSV.

import type { BuiltBundle } from "../../bundle/build";
import type { BundleFile } from "../../bundle/files";
import type { PythonRuntimeFiles } from "../../bundle/runtimeFiles";
import type { ModelSignature } from "../../signature/types";
import { PYTHON_PINS } from "./pins";
import { assemble, modelFiles, pyFile, requirements, runtimeFiles } from "./common";
import { readmeFor } from "./readme";

const HEAD = String.raw`"""A Gradio app for the model in this folder, made by DLWAY.

Run it:   pip install -r requirements.txt
          python app.py

What the model takes and gives is read from dlway.json, and the page's words, controls and examples from app.json, so editing app.json changes the app.
The model runs on ONNX Runtime or on Keras, whichever the bundle holds. When the app starts it runs the bundle's test cases, and shows a failure in place of the interface.
"""

import gradio as gr

import selftest
from dlway_app import App

app = App.load()
model, report = selftest.ready()


def about():
    text = app.tagline
    if app.description and app.block_shown("description"):
        text = (text + "\n\n" if text else "") + app.description
    return text


def read_answer(answered):
    """The model's answers as the components below show them: bars for classes, text for a number, JSON for anything else."""
    shown = []
    for index, result in enumerate(answered.values()):
        view = app.shown(result, index)
        if view["kind"] == "classes":
            shown.append({item["label"]: item["score"] for item in view["top"]})
        elif view["kind"] == "number":
            shown.append(view["text"])
        else:
            shown.append(view["values"])
    return shown if len(shown) > 1 else shown[0]


def output_components():
    parts = []
    for index, output in enumerate(app.signature["outputs"]):
        if output["kind"] in ("classes", "binary"):
            parts.append(gr.Label(num_top_classes=app.spec.get("results", {}).get(output["name"], {}).get("topK", output.get("topK", 5)), label=output["name"]))
        elif output["kind"] == "number":
            parts.append(gr.Textbox(label=output["name"]))
        else:
            parts.append(gr.JSON(label=output["name"]))
    return parts
`;

const TABULAR = String.raw`

def component(field):
    control = app.control(field)
    label = App.label(field)
    default = field.get("default")
    info = field.get("help") or None
    if control == "switch":
        return gr.Checkbox(label=label, value=bool(default), info=info)
    if control == "select":
        return gr.Dropdown(choices=list(field.get("options") or []), value=None if default is None else str(default), label=label, info=info)
    if control == "slider":
        low, high = field["min"], field["max"]
        return gr.Slider(low, high, value=default if default is not None else (low + high) / 2, step=App.slider_step(field), label=label, info=info)
    if control == "text":
        return gr.Textbox(value="" if default is None else str(default), label=label, info=info)
    return gr.Number(value=default, label=label, info=info, precision=0 if field.get("type") == "integer" else None)


inputs = [component(field) for field in app.fields]
examples = [[example["values"].get(field["name"], field.get("default")) for field in app.fields] for example in app.examples if "values" in example] if app.block_shown("examples") else None


def predict(*given):
    try:
        values = {field["name"]: given[index] for index, field in enumerate(app.fields)}
        return read_answer(model.predict(values))
    except Exception as error:
        raise gr.Error(str(error))
`;

const TEXT = String.raw`

inputs = [gr.Textbox(lines=4, label=app.strings["enterText"])]
examples = [[example["text"]] for example in app.examples if "text" in example] if app.block_shown("examples") else None


def predict(text):
    try:
        return read_answer(model.predict(text))
    except Exception as error:
        raise gr.Error(str(error))
`;

const IMAGE = String.raw`

inputs = [gr.Image(type="pil", label=app.strings["choosePicture"])]
examples = None


def predict(picture):
    try:
        if picture is None:
            raise ValueError(app.strings["choosePicture"] + ".")
        return read_answer(model.predict(picture))
    except Exception as error:
        raise gr.Error(str(error))
`;

const TENSOR = String.raw`

import json

shape = app.input["shape"]
inputs = [gr.Textbox(lines=4, label="The input, as a JSON list of numbers, shaped " + " x ".join(str(d) for d in shape))]
examples = None


def predict(raw):
    try:
        return read_answer(model.predict({"tensor": json.loads(raw), "shape": shape}))
    except Exception as error:
        raise gr.Error(str(error))
`;

const BUILD = String.raw`

def build():
    if report["failures"] or model is None:
        with gr.Blocks(title=app.title) as broken:
            gr.Markdown("## " + app.title + "\n\nThis app's model does not give the answers DLWAY got for its test cases, so it is not offering predictions.")
            gr.Code(selftest.explain(report), label="Self-test")
        return broken
    single = gr.Interface(fn=predict, inputs=inputs, outputs=output_components(), title=app.title, description=about(), examples=examples, flagging_mode="never")
    if WHY_SHOWN:
        return gr.TabbedInterface([single, why_tab()], ["Try it", "Why?"], title=app.title)
    return single
`;

const BATCH_BUILD = String.raw`

def score(file):
    if file is None:
        raise gr.Error(app.strings["batchChoose"] + ".")
    import pandas as pd
    import tempfile

    path = file if isinstance(file, str) else file.name
    try:
        with open(path, encoding="utf-8-sig") as handle:
            header, rows, failed = app.score_csv(model, handle.read())
    except Exception as error:
        raise gr.Error(str(error))
    out = tempfile.NamedTemporaryFile("w", suffix=".csv", delete=False, encoding="utf-8", newline="")
    out.write(app.csv_text(header, rows))
    out.close()
    return pd.DataFrame(rows, columns=header), out.name


def build():
    if report["failures"] or model is None:
        with gr.Blocks(title=app.title) as broken:
            gr.Markdown("## " + app.title + "\n\nThis app's model does not give the answers DLWAY got for its test cases, so it is not offering predictions.")
            gr.Code(selftest.explain(report), label="Self-test")
        return broken
    single = gr.Interface(fn=predict, inputs=inputs, outputs=output_components(), title=app.title, description=about(), examples=examples, flagging_mode="never")
    if not app.block_shown("batch"):
        return gr.TabbedInterface([single, why_tab()], ["Try it", "Why?"], title=app.title) if WHY_SHOWN else single
    columns = ", ".join(field["name"] for field in app.fields)
    batch = gr.Interface(
        fn=score,
        inputs=gr.File(label=app.strings["batchChoose"], file_types=[".csv"]),
        outputs=[gr.Dataframe(label=app.strings["batchTitle"]), gr.File(label=app.strings["batchDownload"])],
        description=app.strings["batchHelp"].replace("{columns}", columns),
        flagging_mode="never",
    )
    tabs, names = [single, batch], ["Try it", app.strings["batchTitle"]]
    if WHY_SHOWN:
        tabs.append(why_tab())
        names.append("Why?")
    return gr.TabbedInterface(tabs, names, title=app.title)
`;

const WHY_TAB = String.raw`
WHY_SHOWN = app.offers_why


def why_answer(*given):
    try:
        value = {field["name"]: given[index] for index, field in enumerate(app.fields)} if app.input["kind"] == "tabular" else given[0]
        if value is None:
            raise ValueError(app.strings["choosePicture"] + ".")
        why = app.explain(model, value)
    except Exception as error:
        raise gr.Error(str(error))
    about = "How far each part moved the answer for " + str(why["about"]) + "."
    if why["kind"] == "picture":
        return about, why["picture"], None
    return about, None, [["Part", "Effect"]] + App.why_rows(why)


def why_tab():
    parts = [component(field) for field in app.fields] if app.input["kind"] == "tabular" else ([gr.Textbox(lines=4, label=app.strings["enterText"])] if app.input["kind"] == "text" else [gr.Image(type="pil", label=app.strings["choosePicture"])])
    return gr.Interface(fn=why_answer, inputs=parts, outputs=[gr.Markdown(), gr.Image(label="Where it looked"), gr.Dataframe(label="Effects")], flagging_mode="never")
`;

const TAIL = String.raw`

demo = build()

if __name__ == "__main__":
    demo.launch()
`;

/** The text of app.py for a model with this signature. */
export function gradioApp(signature: ModelSignature): string {
  const kind = signature.input.kind;
  const input = kind === "tabular" ? TABULAR : kind === "text" ? TEXT : kind === "image" ? IMAGE : TENSOR;
  const why = kind === "tabular" || kind === "text" || kind === "image" ? WHY_TAB : "\nWHY_SHOWN = False\n";
  return `${HEAD}${input}${why}${kind === "tabular" ? BATCH_BUILD : BUILD}${TAIL}`;
}

export function gradioFiles(bundle: BuiltBundle, runtime: PythonRuntimeFiles): BundleFile[] {
  const { signature } = bundle.manifest;
  return assemble(modelFiles(bundle), runtimeFiles(runtime), [
    pyFile("app.py", gradioApp(signature)),
    pyFile("requirements.txt", requirements(bundle.manifest, [`gradio==${PYTHON_PINS.gradio}`])),
    pyFile("README.md", readmeFor("gradio", bundle)),
  ]);
}
