// The REST API: `api.py`, FastAPI over the shared runtime. The request type is written from the signature (a field for each column, a text, a picture upload, or a tensor), the
// documentation FastAPI serves at /docs comes with it, and an API key can be asked for by setting an environment variable. A model whose self-test fails answers 503 with
// the reason instead of answering wrongly.

import type { BuiltBundle } from "../../bundle/build";
import type { BundleFile } from "../../bundle/files";
import type { PythonRuntimeFiles } from "../../bundle/runtimeFiles";
import type { ModelSignature, SignatureField } from "../../signature/types";
import { PYTHON_PINS } from "./pins";
import { assemble, dockerfile, modelFiles, pyFile, pyIdent, pyLiteral, pyString, pyType, requirements, runtimeFiles } from "./common";
import { readmeFor } from "./readme";

const HEAD = String.raw`"""A REST API for the model in this folder, made by DLWAY.

Run it:   pip install -r requirements.txt
          uvicorn api:app --port 8000
Then open http://localhost:8000/docs for the interactive documentation.

POST /predict         one input, answered with the model's outputs
@@BATCH@@GET  /signature       what the model takes and gives
GET  /healthz         whether the model loaded and answers the way DLWAY did

Set DLWAY_API_KEY to ask for an X-API-Key header on /predict. It is off when the variable is not set.
The model runs on ONNX Runtime or on Keras, whichever the bundle holds. When the API starts it runs the bundle's test cases; if they fail, /predict answers 503 and says why.
"""

import os
from typing import Any, List, Optional

from fastapi import Depends, FastAPI, Header, HTTPException
from fastapi.responses import JSONResponse, RedirectResponse
from pydantic import BaseModel, ConfigDict, Field

import selftest
from dlway_app import App

page = App.load()
model, report = selftest.ready()
broken = model is None or bool(report["failures"])

app = FastAPI(title=page.title, description=page.tagline or "A model made with DLWAY.", version="1")


def require_key(x_api_key: Optional[str] = Header(default=None)) -> None:
    expected = os.environ.get("DLWAY_API_KEY")
    if expected and x_api_key != expected:
        raise HTTPException(status_code=401, detail="Missing or wrong X-API-Key.")


def require_model() -> None:
    if broken:
        raise HTTPException(status_code=503, detail=selftest.explain(report))


@app.get("/", include_in_schema=False)
def home():
    return RedirectResponse("/docs")


@app.get("/healthz")
def healthz():
    body = {"status": "failing" if broken else "ok", "selftest": {"total": report["total"], "passed": report["passed"]}}
    return JSONResponse(body, status_code=503 if broken else 200)


@app.get("/signature")
def signature():
    return page.signature
`;

function rowModel(fields: SignatureField[]): string {
  const used = new Set<string>();
  const lines = ["", "", "class Row(BaseModel):", '    """One input: a value for each field, by the column name the model was trained on."""', "", "    model_config = ConfigDict(populate_by_name=True)", ""];
  for (const field of fields) {
    const ident = pyIdent(field.name, used);
    const type = pyType(field);
    // A value that may be left out has a starting value, or None (the preparation fills it).
    const optional = field.default !== undefined || !field.required;
    const hasDefault = optional;
    const parts = [field.default !== undefined ? pyLiteral(field.default as string | number | boolean) : optional ? "None" : "...", ...(ident !== field.name ? [`alias=${pyString(field.name)}`] : [])];
    const describe = [field.help, field.unit ? `in ${field.unit}` : "", field.min !== undefined && field.max !== undefined ? `seen in training: ${field.min} to ${field.max}` : ""].filter(Boolean).join("; ");
    if (describe) parts.push(`description=${pyString(describe)}`);
    lines.push(`    ${ident}: ${hasDefault ? `Optional[${type}]` : type} = Field(${parts.join(", ")})`);
  }
  if (fields.length === 0) lines.push("    pass");
  return lines.join("\n");
}

const TABULAR_ENDPOINTS = String.raw`


class Batch(BaseModel):
    rows: List[Row]


@app.post("/predict", dependencies=[Depends(require_key), Depends(require_model)])
def predict(row: Row):
    try:
        return {"outputs": model.predict(row.model_dump(by_alias=True))}
    except Exception as error:
        raise HTTPException(status_code=422, detail=str(error))


@app.post("/predict/batch", dependencies=[Depends(require_key), Depends(require_model)])
def predict_batch(batch: Batch):
    answered = model.predict_many([row.model_dump(by_alias=True) for row in batch.rows])
    return {"results": [{"error": a["error"]} if "error" in a else {"outputs": a} for a in answered]}
`;

const TEXT_ENDPOINTS = String.raw`

class Item(BaseModel):
    text: str


class Batch(BaseModel):
    rows: List[Item]


@app.post("/predict", dependencies=[Depends(require_key), Depends(require_model)])
def predict(item: Item):
    try:
        return {"outputs": model.predict(item.text)}
    except Exception as error:
        raise HTTPException(status_code=422, detail=str(error))


@app.post("/predict/batch", dependencies=[Depends(require_key), Depends(require_model)])
def predict_batch(batch: Batch):
    answered = model.predict_many([item.text for item in batch.rows])
    return {"results": [{"error": a["error"]} if "error" in a else {"outputs": a} for a in answered]}
`;

const IMAGE_ENDPOINTS = String.raw`

from fastapi import File, UploadFile


@app.post("/predict", dependencies=[Depends(require_key), Depends(require_model)])
async def predict(file: UploadFile = File(..., description="A picture: PNG, JPEG, WebP, BMP or GIF.")):
    try:
        return {"outputs": model.predict(await file.read())}
    except Exception as error:
        raise HTTPException(status_code=422, detail=str(error))
`;

const TENSOR_ENDPOINTS = String.raw`

class Item(BaseModel):
    tensor: List[float] = Field(..., description="The numbers of one input, in order.")
    shape: Optional[List[int]] = Field(None, description="Their shape, without the batch dimension. The model's own shape when left out.")


class Batch(BaseModel):
    rows: List[Item]


@app.post("/predict", dependencies=[Depends(require_key), Depends(require_model)])
def predict(item: Item):
    try:
        return {"outputs": model.predict(item.model_dump())}
    except Exception as error:
        raise HTTPException(status_code=422, detail=str(error))


@app.post("/predict/batch", dependencies=[Depends(require_key), Depends(require_model)])
def predict_batch(batch: Batch):
    answered = model.predict_many([item.model_dump() for item in batch.rows])
    return {"results": [{"error": a["error"]} if "error" in a else {"outputs": a} for a in answered]}
`;

/** The text of api.py for a model with this signature. */
export function apiApp(signature: ModelSignature): string {
  const input = signature.input;
  const batch = input.kind !== "image";
  // A picture is one upload per request, so there is no batch endpoint for it, and the text at the top does not promise one.
  const head = HEAD.replace("@@BATCH@@", batch ? "POST /predict/batch   several inputs at once\n" : "");
  switch (input.kind) {
    case "tabular":
      return `${head}${rowModel(input.fields)}${TABULAR_ENDPOINTS}`;
    case "text":
      return `${head}${TEXT_ENDPOINTS}`;
    case "image":
      return `${head}${IMAGE_ENDPOINTS}`;
    default:
      return `${head}${TENSOR_ENDPOINTS}`;
  }
}

export function apiFiles(bundle: BuiltBundle, runtime: PythonRuntimeFiles): BundleFile[] {
  const { signature } = bundle.manifest;
  const extra = [`fastapi==${PYTHON_PINS.fastapi}`, `uvicorn==${PYTHON_PINS.uvicorn}`, ...(signature.input.kind === "image" ? [`python-multipart==${PYTHON_PINS.multipart}`] : [])];
  return assemble(modelFiles(bundle), runtimeFiles(runtime), [
    pyFile("api.py", apiApp(signature)),
    pyFile("requirements.txt", requirements(bundle.manifest, extra)),
    pyFile("Dockerfile", dockerfile(["uvicorn", "api:app", "--host", "0.0.0.0", "--port", "8000"], 8000)),
    pyFile("README.md", readmeFor("api", bundle)),
  ]);
}
