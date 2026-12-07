// The Streamlit app: `streamlit_app.py`, written for what the model takes (a form of fields, a text box, a picture, or a tensor), over the shared runtime. It reads the
// page's words and controls from `app.json`, runs the bundle's self-test when it starts and shows a failure in place of the form, answers with the same bars as
// the web page, and scores a CSV on a second tab for a model that takes a row of values.

import type { BuiltBundle } from "../../bundle/build";
import type { BundleFile } from "../../bundle/files";
import type { PythonRuntimeFiles } from "../../bundle/runtimeFiles";
import type { ModelSignature } from "../../signature/types";
import { PYTHON_PINS } from "./pins";
import { assemble, dockerfile, modelFiles, pyFile, requirements, runtimeFiles } from "./common";
import { readmeFor } from "./readme";

const HEAD = String.raw`"""A Streamlit app for the model in this folder, made by DLWAY.

Run it:   pip install -r requirements.txt
          streamlit run streamlit_app.py

What the model takes and gives is read from dlway.json, and the page's words, controls and examples from app.json, so editing app.json changes the app.
The model runs on ONNX Runtime or on Keras, whichever the bundle holds. When the app starts it runs selftest.py, which checks the model against the answers DLWAY got for its test cases.
"""

import streamlit as st

import selftest
from dlway_app import App, fill, percent

app = App.load()
st.set_page_config(page_title=app.title, page_icon="🧠")


@st.cache_resource(show_spinner="Loading the model…")
def load_all():
    return selftest.ready()


st.title(app.title)
if app.tagline:
    st.caption(app.tagline)
if app.description and app.block_shown("description"):
    st.markdown(app.description)

model, report = load_all()
if report["failures"]:
    st.error("This app's model does not give the answers DLWAY got for its test cases, so it is not offering predictions.")
    st.code(selftest.explain(report))
    st.stop()
`;

const TABULAR = String.raw`

# -- The form: one control for each field, as the web page has --
for field in app.fields:
    st.session_state.setdefault("field-" + field["name"], field.get("default"))


def use_example(example):
    for name, value in example.get("values", {}).items():
        st.session_state["field-" + name] = value


def read_form():
    values = {}
    for field in app.fields:
        key = "field-" + field["name"]
        label = App.label(field)
        help_text = field.get("help") or None
        control = app.control(field)
        whole = field.get("type") == "integer"
        if control == "switch":
            values[field["name"]] = st.checkbox(label, key=key, help=help_text)
        elif control == "select":
            options = list(field.get("options") or [])
            values[field["name"]] = st.selectbox(label, options, index=None, key=key, help=help_text, placeholder="Choose…")
        elif control == "slider":
            low, high = field["min"], field["max"]
            if st.session_state.get(key) is None:
                st.session_state[key] = (low + high) / 2
            step = App.slider_step(field)
            if whole:
                st.session_state[key] = int(st.session_state[key])
                values[field["name"]] = st.slider(label, int(low), int(high), key=key, step=int(step), help=help_text)
            else:
                st.session_state[key] = float(st.session_state[key])
                values[field["name"]] = st.slider(label, float(low), float(high), key=key, step=float(step), help=help_text)
        elif control == "text":
            values[field["name"]] = st.text_input(label, key=key, help=help_text)
        else:
            current = st.session_state.get(key)
            if current is not None:
                st.session_state[key] = int(current) if whole else float(current)
            values[field["name"]] = st.number_input(label, value=None, key=key, step=1 if whole else None, help=help_text)
    return values


if app.examples and app.block_shown("examples"):
    st.caption(app.strings["examples"])
    columns = st.columns(min(len(app.examples), 4))
    for index, example in enumerate(app.examples):
        columns[index % len(columns)].button(example["label"], key=f"example-{index}", on_click=use_example, args=(example,))

current = read_form()


def given():
    return current
`;

const TEXT = String.raw`

# -- The input: a text --
st.session_state.setdefault("text", "")


def use_example(example):
    st.session_state["text"] = example.get("text", "")


if app.examples and app.block_shown("examples"):
    st.caption(app.strings["examples"])
    columns = st.columns(min(len(app.examples), 4))
    for index, example in enumerate(app.examples):
        columns[index % len(columns)].button(example["label"], key=f"example-{index}", on_click=use_example, args=(example,))

text = st.text_area(app.strings["enterText"], key="text", height=140)


def given():
    return text
`;

const IMAGE = String.raw`

# -- The input: a picture, chosen or taken --
upload = st.file_uploader(app.strings["choosePicture"], type=["png", "jpg", "jpeg", "webp", "bmp", "gif"])
with st.expander("Use the camera"):
    photo = st.camera_input("Take a photo")
picture = photo or upload
if picture is not None:
    st.image(picture, width=240)


def given():
    if picture is None:
        raise ValueError(app.strings["choosePicture"] + ".")
    return picture
`;

const TENSOR = String.raw`

# -- The input: numbers, as JSON --
import json

shape = app.input["shape"]
raw = st.text_area("The input, as a JSON list of numbers, shaped " + " x ".join(str(d) for d in shape), height=140)


def given():
    try:
        return {"tensor": json.loads(raw), "shape": shape}
    except ValueError:
        raise ValueError("The input is not valid JSON.")
`;

const RESULT = String.raw`

# -- The answer --
def show(result, index):
    shown = app.shown(result, index)
    if len(app.signature["outputs"]) > 1:
        st.subheader(shown["name"])
    if shown["kind"] == "classes":
        st.markdown("### " + shown["label"])
        st.caption(app.sure_text(shown["confidence"]))
        for item in shown["top"]:
            st.progress(max(0.0, min(1.0, item["score"])), text=item["label"] + " · " + percent(item["score"]))
        note = app.unsure(shown["confidence"])
        if note:
            st.warning(note)
    elif shown["kind"] == "number":
        st.markdown("### " + shown["text"])
    else:
        st.json(shown["values"])


if st.button(app.strings["run"], type="primary"):
    try:
        values = given()
        outside = app.out_of_range(values) if isinstance(values, dict) else []
        st.session_state["answer"] = {"results": list(model.predict(values).values()), "outside": outside, "given": values}
    except Exception as error:
        st.session_state["answer"] = {"error": str(error)}

answer = st.session_state.get("answer")
if answer is None:
    st.info(app.strings["noAnswer"])
elif "error" in answer:
    st.error(answer["error"])
else:
    for position, result in enumerate(answer["results"]):
        show(result, position)
    if answer["outside"]:
        st.warning(fill(app.strings["outsideRange"], {"fields": ", ".join(answer["outside"])}))
    if app.offers_why and st.button("Why?"):
        try:
            with st.spinner("Working out why…"):
                why = app.explain(model, answer["given"])
            st.caption("How far each part moved the answer for " + str(why["about"]) + ".")
            if why["kind"] == "picture":
                st.image(why["picture"], width=320)
            else:
                import pandas as pd

                st.dataframe(pd.DataFrame(App.why_rows(why), columns=["Part", "Effect"]), hide_index=True)
        except Exception as error:
            st.error(str(error))
`;

const BATCH = String.raw`

# -- A CSV, scored --
if app.block_shown("batch"):
    st.divider()
    st.subheader(app.strings["batchTitle"])
    st.caption(fill(app.strings["batchHelp"], {"columns": ", ".join(field["name"] for field in app.fields)}))
    upload_csv = st.file_uploader(app.strings["batchChoose"], type=["csv"], key="batch")
    if upload_csv is not None:
        try:
            header, rows, failed = app.score_csv(model, upload_csv.getvalue().decode("utf-8-sig"))
            st.success(fill(app.strings["batchDone"], {"total": len(rows), "failed": failed}))
            import pandas as pd

            st.dataframe(pd.DataFrame(rows, columns=header))
            st.download_button(app.strings["batchDownload"], app.csv_text(header, rows), file_name="results.csv", mime="text/csv")
        except Exception as error:
            st.error(str(error))
`;

const TAIL = String.raw`

# -- About --
if app.block_shown("details") and any(app.card.get(k) for k in ("summary", "intendedUse", "limits", "license")):
    with st.expander(app.strings["details"]):
        for title, key in (("What it is", "summary"), ("What it is for", "intendedUse"), ("Where it falls short", "limits"), ("Licence", "license")):
            if app.card.get(key):
                st.markdown("**" + title + ".** " + app.card[key])
if app.disclaimer and app.block_shown("disclaimer"):
    st.caption(app.disclaimer)
if app.footer:
    st.caption(app.footer)
`;

/** The text of streamlit_app.py for a model with this signature. */
export function streamlitApp(signature: ModelSignature): string {
  const kind = signature.input.kind;
  const input = kind === "tabular" ? TABULAR : kind === "text" ? TEXT : kind === "image" ? IMAGE : TENSOR;
  return `${HEAD}${input}${RESULT}${kind === "tabular" ? BATCH : ""}${TAIL}`;
}

export function streamlitFiles(bundle: BuiltBundle, runtime: PythonRuntimeFiles): BundleFile[] {
  const { signature } = bundle.manifest;
  return assemble(
    modelFiles(bundle),
    runtimeFiles(runtime),
    [
      pyFile("streamlit_app.py", streamlitApp(signature)),
      pyFile("requirements.txt", requirements(bundle.manifest, [`streamlit==${PYTHON_PINS.streamlit}`])),
      pyFile("Dockerfile", dockerfile(["streamlit", "run", "streamlit_app.py", "--server.port=7860", "--server.address=0.0.0.0"], 7860)),
      pyFile("README.md", readmeFor("streamlit", bundle)),
    ],
  );
}
