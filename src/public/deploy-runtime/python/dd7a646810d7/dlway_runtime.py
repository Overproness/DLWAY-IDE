"""DLWAY runtime for Python.

Loads a DLWAY bundle (the folder holding dlway.json, model/ and tests.json) and answers with it, the way the JavaScript runtime in the same bundle does:
it reads what the model takes and gives from dlway.json, turns what you give it into the numbers the model reads, runs the model, and reads
the answer back as labels and probabilities. Its tests are the bundle's own test cases: sample inputs with the answers DLWAY got for them.

The model runs on ONNX Runtime when the bundle holds an ONNX file (model/model.onnx), on Keras when it holds TensorFlow.js layers (model/model.json), and a classical
model (model/classical.json) is scored by dlway_classical.py, which needs numpy only.

    from dlway_runtime import load
    model = load(".")                       # the folder this file is in, by default
    model.predict({"age": 41, "income": 52000})
    model.run_tests()

It needs numpy, and onnxruntime for an ONNX model or Keras 2 (tf-keras, with tensorflow-cpu) for a TensorFlow.js one. Pillow is needed only for models that read pictures.
A TensorFlow.js model is rebuilt from the layers saved in model/model.json, and its weights are copied in layer by layer.
"""

from __future__ import annotations

import base64
import hashlib
import json
import math
import re
from pathlib import Path
from typing import Any, Dict, List, Optional

import numpy as np

import dlway_classical
import dlway_prep

RUNTIME_VERSION = "2"
FORMAT_VERSION = 1


class UnsupportedModel(Exception):
    """The model uses something this runtime cannot do (a layer Keras does not have, an input it cannot read)."""


# -- Reading the bundle -------------------------------------------------------


def _read_json(path: Path) -> Any:
    with open(path, "r", encoding="utf-8") as handle:
        return json.load(handle)


def read_manifest(root: Path) -> dict:
    """The bundle's dlway.json, checked to be one this runtime understands."""
    path = root / "dlway.json"
    if not path.exists():
        raise FileNotFoundError(f"{path} is missing: this is not a DLWAY bundle folder.")
    manifest = _read_json(path)
    if manifest.get("kind") != "dlway-bundle":
        raise ValueError("dlway.json is not a DLWAY bundle.")
    if manifest.get("formatVersion") != FORMAT_VERSION:
        raise ValueError(
            f"This bundle is format {manifest.get('formatVersion')}; this runtime reads format {FORMAT_VERSION}. "
            "Use the dlway_runtime.py that came with the bundle."
        )
    return manifest


def verify_model_files(root: Path, manifest: dict) -> None:
    """Checks the model's own files against the hashes in dlway.json, so a damaged download or an edited weight file is said, not answered with.

    Only the files of the model are checked: the page's description (app.json) and the rest are meant to be edited.
    """
    for entry in manifest.get("files", []):
        if not entry["path"].startswith("model/"):
            continue
        path = root / entry["path"]
        if not path.exists():
            raise FileNotFoundError(f"{entry['path']} is missing from the model's folder.")
        if "sha256-" + hashlib.sha256(path.read_bytes()).hexdigest() != entry["hash"]:
            raise ValueError(f"{entry['path']} is not the file DLWAY made (its hash differs). Download the bundle again.")


# -- Weights ------------------------------------------------------------------

_BYTES = {"float32": 4, "int32": 4, "bool": 1}
_NUMPY = {"float32": np.float32, "int32": np.int32, "bool": np.bool_}


def _weights_by_layer(specs: List[dict], data: bytes) -> Dict[str, List[np.ndarray]]:
    """Cuts the weight bytes into arrays, in the order TensorFlow.js wrote them, grouped by the layer each belongs to."""
    groups: Dict[str, List[np.ndarray]] = {}
    offset = 0
    for spec in specs:
        shape = tuple(int(d) for d in spec["shape"])
        count = int(np.prod(shape)) if shape else 1
        dtype = spec.get("dtype", "float32")
        quantization = spec.get("quantization")
        if quantization:
            stored = quantization["dtype"]
            if stored == "float16":
                width, raw_type = 2, np.float16
            elif stored == "uint8":
                width, raw_type = 1, np.uint8
            elif stored == "uint16":
                width, raw_type = 2, np.uint16
            else:
                raise UnsupportedModel(f"The weight {spec['name']} is stored as {stored}, which this runtime cannot read.")
            raw = np.frombuffer(data, dtype=raw_type, count=count, offset=offset)
            offset += count * width
            if stored == "float16":
                array = raw.astype(np.float32)
            else:
                array = raw.astype(np.float32) * np.float32(quantization["scale"]) + np.float32(quantization["min"])
        else:
            if dtype not in _BYTES:
                raise UnsupportedModel(f"The weight {spec['name']} has type {dtype}, which this runtime cannot read.")
            array = np.frombuffer(data, dtype=_NUMPY[dtype], count=count, offset=offset)
            offset += count * _BYTES[dtype]
        array = np.array(array).reshape(shape)
        groups.setdefault(spec["name"].rsplit("/", 1)[0], []).append(array)
    if offset != len(data):
        raise ValueError(f"The weight files hold {len(data)} bytes but the model's layers need {offset}.")
    return groups


def _keras():
    """Keras 2, which reads the layers TensorFlow.js writes: tf-keras beside TensorFlow, or the Keras inside an older TensorFlow."""
    try:
        import tf_keras as keras  # type: ignore

        return keras
    except ImportError:
        pass
    try:
        from tensorflow import keras  # type: ignore

        if int(str(keras.__version__).split(".")[0]) >= 3:
            raise ImportError("tensorflow.keras is Keras 3")
        return keras
    except ImportError as error:
        raise ImportError(
            "This model needs Keras 2. Install it with: pip install tensorflow-cpu tf-keras"
        ) from error


def _fix_layer(layer: dict) -> None:
    """Fills in what TensorFlow.js leaves out of a layer's settings and Keras 2 has a different default for."""
    config = layer.get("config", {})
    name = layer.get("class_name")
    if name == "GRU" and "reset_after" not in config:
        # TensorFlow.js's GRU has one bias per gate; Keras 2's default (reset_after=True) has two.
        config["reset_after"] = False
    for inner in config.get("layers", []) or []:
        if isinstance(inner, dict):
            _fix_layer(inner)


def _build_model(topology: dict, groups: Dict[str, List[np.ndarray]]):
    keras = _keras()
    topology = json.loads(json.dumps(topology))
    _fix_layer(topology)
    try:
        model = keras.models.model_from_json(json.dumps(topology))
    except Exception as error:  # Keras names the layer it could not read
        raise UnsupportedModel(f"Keras could not rebuild this model from its layers: {error}") from error
    for layer in model.layers:
        have = groups.get(layer.name, [])
        want = layer.weights
        if len(have) != len(want):
            raise UnsupportedModel(
                f"The layer {layer.name} ({type(layer).__name__}) has {len(want)} weights in Keras and {len(have)} in the model files."
            )
        if want:
            for variable, array in zip(want, have):
                if tuple(variable.shape) != tuple(array.shape):
                    raise UnsupportedModel(
                        f"The layer {layer.name} expects a weight of shape {tuple(variable.shape)} and the model files hold {tuple(array.shape)}."
                    )
            layer.set_weights(have)
    unused = set(groups) - {layer.name for layer in model.layers}
    if unused:
        raise UnsupportedModel(f"The model files hold weights for layers Keras did not build: {', '.join(sorted(unused))}.")
    return model


# -- What goes in -------------------------------------------------------------


def field_number(field: dict, raw: Any) -> float:
    """One field's value as a number. A missing value takes the field's starting value, or is an error: never a hidden 0."""
    value = field.get("default") if raw is None or raw == "" else raw
    if value is None or value == "":
        raise ValueError(f"Enter a value for {field['label']}.")
    if isinstance(value, bool):
        return 1.0 if value else 0.0
    if isinstance(value, (int, float)):
        number = float(value)
    else:
        try:
            number = float(str(value).strip())
        except ValueError:
            raise ValueError(f'{field["label"]} must be a number, not "{value}".') from None
    if not math.isfinite(number):
        raise ValueError(f'{field["label"]} must be a number, not "{value}".')
    return number


def tabular_row(fields: List[dict], values: Dict[str, Any]) -> List[float]:
    return [field_number(field, values.get(field["name"])) for field in fields]


_TRUE_WORDS = {"true", "yes", "1"}
_FALSE_WORDS = {"false", "no", "0"}


def raw_cell(field: dict, raw: Any) -> Any:
    """One raw field's value as the cell the prep program reads. A blank takes the field's starting value, or is a missing value that the program may fill (a field the
    preprocessing filled is not "required") and otherwise is an error that names the field: never a hidden 0."""
    blank = raw is None or (isinstance(raw, str) and raw.strip() == "")
    value = field.get("default") if blank else raw
    if value is None or (isinstance(value, str) and value.strip() == ""):
        if field.get("required"):
            raise ValueError(f"Enter a value for {field['label']}.")
        return None
    kind = field.get("type")
    if kind in ("number", "integer"):
        if isinstance(value, bool):
            return 1.0 if value else 0.0
        if isinstance(value, (int, float)):
            number = float(value)
        else:
            try:
                number = float(str(value).strip())
            except ValueError:
                raise ValueError(f'{field["label"]} must be a number, not "{value}".') from None
        if not math.isfinite(number):
            raise ValueError(f'{field["label"]} must be a number, not "{value}".')
        return number
    if kind == "boolean":
        if isinstance(value, bool):
            return value
        word = str(value).strip().lower()
        if word in _TRUE_WORDS:
            return True
        if word in _FALSE_WORDS:
            return False
        raise ValueError(f'{field["label"]} must be yes or no, not "{value}".')
    return value if isinstance(value, str) else str(value)


def tabular_features(spec: dict, values: Dict[str, Any]) -> List[float]:
    """The numbers a tabular model reads for what a person entered: the values themselves, or what the prep program makes of the raw columns."""
    if not spec.get("prep"):
        return tabular_row(spec["fields"], values)
    raw = {field["name"]: raw_cell(field, values.get(field["name"])) for field in spec["fields"]}
    return dlway_prep.run_program(spec["prep"], raw)


def _hash_token(token: str, vocab_size: int) -> int:
    value = 0
    for char in token:
        value = (value * 31 + ord(char)) & 0xFFFFFFFF
    return (value % (vocab_size - 1)) + 1  # id 0 is padding


def tokenize(text: str, max_length: int, vocab_size: int) -> List[int]:
    """The hashing tokenizer's ids for a text, padded with 0 (or cut) to max_length."""
    tokens = re.findall(r"[a-z0-9]+", text.lower())
    ids = [_hash_token(token, vocab_size) for token in tokens[:max_length]]
    return ids + [0] * (max_length - len(ids))


_SPACES = re.compile("[" + re.escape(dlway_prep._JS_SPACE) + "]+")  # what JavaScript's \s+ splits at


def _int32(value: int) -> int:
    value &= 0xFFFFFFFF
    return value - 0x100000000 if value >= 0x80000000 else value


def _djb2(word: str) -> int:
    """PrepFlow's hashing of a word: djb2 over its UTF-16 units, as an unsigned 32-bit number, with JavaScript's 32-bit arithmetic."""
    h = 5381
    units = word.encode("utf-16-le")
    for i in range(0, len(units), 2):
        unit = units[i] | (units[i + 1] << 8)
        h = _int32((_int32(h << 5) + h) ^ unit)
    return h & 0xFFFFFFFF


def _fit_length(ids: List[int], length: int) -> List[int]:
    return ids[:length] if len(ids) >= length else ids + [0] * (length - len(ids))


def tokenize_with(tokenizer: dict, text: str, max_length: int) -> List[int]:
    """A text as the ids a text model reads, by the scheme it was trained with (the schemes of PrepFlow's Text Tokenization step, and DLWAY's own hashing-v1)."""
    scheme = tokenizer.get("scheme")
    vocab_size = int(tokenizer["vocabSize"])
    if scheme == "whitespace":
        vocab = tokenizer.get("vocab") or {}
        words = [w for w in _SPACES.split(text.lower()) if w]
        return _fit_length([vocab.get(w, 0) for w in words], max_length)
    if scheme == "wordpiece-hashing":
        words = [w for w in _SPACES.split(text.lower()) if w]
        return _fit_length([(_djb2(w) % (vocab_size - 1)) + 1 for w in words], max_length)
    if scheme == "character":
        return _fit_length([ord(ch) % vocab_size for ch in text], max_length)
    return tokenize(text, max_length, vocab_size)


def _rgba(source: Any) -> np.ndarray:
    """A picture as an array of height x width x 4 values from 0 to 255."""
    if isinstance(source, dict) and "data" in source and "width" in source:
        data = source["data"]
        raw = base64.b64decode(data) if isinstance(data, str) else bytes(data)
        return np.frombuffer(raw, dtype=np.uint8).reshape(int(source["height"]), int(source["width"]), 4).astype(np.float32)
    if isinstance(source, np.ndarray):
        array = source.astype(np.float32)
        if array.ndim == 2:
            array = array[:, :, None]
        if array.shape[2] == 1:
            array = np.repeat(array, 3, axis=2)
        if array.shape[2] == 3:
            array = np.concatenate([array, np.full(array.shape[:2] + (1,), 255.0, dtype=np.float32)], axis=2)
        return array
    try:
        from PIL import Image  # type: ignore
    except ImportError as error:
        raise ImportError("Reading pictures needs Pillow: pip install pillow") from error
    if isinstance(source, (str, Path)):
        image = Image.open(source)
    elif isinstance(source, (bytes, bytearray)):
        import io

        image = Image.open(io.BytesIO(bytes(source)))
    elif hasattr(source, "read"):
        image = Image.open(source)
    else:
        image = source
    return np.asarray(image.convert("RGBA"), dtype=np.float32)


def resize_bilinear(pixels: np.ndarray, height: int, width: int) -> np.ndarray:
    """TensorFlow's older bilinear resize (no aligned corners, no half pixels), which TensorFlow.js's tf.image.resizeBilinear does and the page uses.

    Written out here so that a model on ONNX Runtime needs no TensorFlow. `pixels` is height x width x channels; the answer is the same with the new size.
    """
    in_height, in_width = pixels.shape[0], pixels.shape[1]
    rows = np.arange(height, dtype=np.float64) * (in_height / height)
    columns = np.arange(width, dtype=np.float64) * (in_width / width)
    top = np.floor(rows).astype(np.int64)
    bottom = np.minimum(in_height - 1, np.ceil(rows).astype(np.int64))
    left = np.floor(columns).astype(np.int64)
    right = np.minimum(in_width - 1, np.ceil(columns).astype(np.int64))
    row_fraction = (rows - top).astype(np.float32)[:, None, None]
    column_fraction = (columns - left).astype(np.float32)[None, :, None]
    source = pixels.astype(np.float32)
    top_left, top_right = source[top][:, left], source[top][:, right]
    bottom_left, bottom_right = source[bottom][:, left], source[bottom][:, right]
    upper = top_left + (top_right - top_left) * column_fraction
    lower = bottom_left + (bottom_right - bottom_left) * column_fraction
    return upper + (lower - upper) * row_fraction


def image_array(source: Any, spec: dict) -> np.ndarray:
    """A picture as the batched [1, height, width, channels] array the model reads.

    It does what the page does: the first `channels` of red, green, blue and alpha are kept (TensorFlow.js's fromPixels does the same, so a
    one-channel model reads the red values), the picture is scaled with TensorFlow's bilinear resize, and the values are scaled to 0..1 or -1..1.
    """
    pixels = _rgba(source)[:, :, : int(spec["channels"])]
    resized = resize_bilinear(pixels, int(spec["height"]), int(spec["width"]))[None, ...]
    if spec.get("scale") == "-1..1":
        resized = resized / 127.5 - 1.0
    else:
        resized = resized / 255.0
    if spec.get("layout") == "chw":
        # Some models made elsewhere take the channels first.
        resized = np.transpose(resized, (0, 3, 1, 2))
    return np.ascontiguousarray(resized.astype(np.float32))


def input_array(spec: dict, value: Any) -> np.ndarray:
    """The batch of one that a model reads for one input, by the kind of input its signature says it takes."""
    kind = spec["kind"]
    if kind == "tabular":
        return np.array([tabular_features(spec, value)], dtype=np.float32)
    if kind == "text":
        if not isinstance(value, str):
            raise ValueError("This model reads text. Give it a string.")
        return np.array([tokenize_with(spec["tokenizer"], value, int(spec["maxLength"]))], dtype=np.int32)
    if kind == "image":
        return image_array(value, spec)
    if kind == "tensor":
        if isinstance(value, dict) and "tensor" in value:
            array = np.array(value["tensor"], dtype=np.float32)
            shape = value.get("shape") or spec["shape"]
            return array.reshape([1] + [int(d) for d in shape])
        array = np.array(value, dtype=np.float32)
        return array.reshape([1] + [int(d) for d in spec["shape"]]) if array.ndim != len(spec["shape"]) + 1 else array
    if kind == "encoded":
        raise UnsupportedModel(
            "This model reads text or pictures through a Hugging Face encoder, which the Python apps do not do yet. "
            "Use the web app or the JavaScript module for it."
        )
    raise UnsupportedModel(f"Models that take {kind} are not supported by the Python apps yet.")


# -- What comes out -----------------------------------------------------------


def _softmax(row: List[float]) -> List[float]:
    top = max(row)
    exps = [math.exp(v - top) for v in row]
    total = sum(exps)
    return [v / total for v in exps]


def _ranked(labels: List[str], scores: List[float]) -> List[dict]:
    return sorted(({"label": label, "score": scores[i]} for i, label in enumerate(labels)), key=lambda item: -item["score"])


def _named(labels: List[str], scores: List[float]) -> Dict[str, float]:
    return {label: scores[i] for i, label in enumerate(labels)}


def _binary(name: str, labels: List[str], threshold: float, p: float) -> dict:
    positive = p >= threshold
    scores = [1 - p, p]
    return {
        "kind": "binary",
        "name": name,
        "label": labels[1] if positive else labels[0],
        "confidence": p if positive else 1 - p,
        "probability": p,
        "top": _ranked(labels, scores),
        "scores": _named(labels, scores),
    }


def decode_output(output: dict, row: List[float]) -> dict:
    """Reads one output's row of numbers as the signature says to."""
    kind = output["kind"]
    if kind == "binary":
        return _binary(output["name"], output["labels"], output["threshold"], row[0])
    if kind == "classes":
        if len(row) == 1:
            labels = output["labels"][:2] if len(output["labels"]) >= 2 else ["class_0", "class_1"]
            return _binary(output["name"], labels, 0.5, row[0])
        probabilities = _softmax(row) if output.get("form") == "logits" else list(row)
        labels = output["labels"] if len(output["labels"]) == len(probabilities) else [f"class_{i}" for i in range(len(probabilities))]
        ranked = _ranked(labels, probabilities)
        return {
            "kind": "classes",
            "name": output["name"],
            "label": ranked[0]["label"],
            "confidence": ranked[0]["score"],
            "top": ranked[: int(output.get("topK", 5))],
            "scores": _named(labels, probabilities),
        }
    if kind == "number":
        # A target that was scaled for training is given back in the units of the data it came from.
        inverse = output.get("inverse")
        return {"kind": "number", "name": output["name"], "value": row[0] * inverse["mul"] + inverse["add"] if inverse else row[0]}
    return {"kind": kind, "name": output["name"], "values": row}


# -- The model ----------------------------------------------------------------


def _choose(results: Dict[str, dict], output: dict, row: List[float], chosen: Optional[int]) -> Dict[str, dict]:
    """A classical model's own rule (a threshold, a forest's vote) names the class, which the largest score might not."""
    name = next(iter(results))
    result = results[name]
    if chosen is None or chosen < 0 or result.get("kind") != "classes" or output.get("kind") != "classes":
        return results
    label = output["labels"][chosen] if chosen < len(output["labels"]) else result["label"]
    top = [e for e in result["top"] if e["label"] == label] + [e for e in result["top"] if e["label"] != label]
    results[name] = {**result, "label": label, "confidence": row[chosen] if chosen < len(row) else result["confidence"], "top": top}
    return results


class KerasEngine:
    """Runs a model that was rebuilt on Keras from the layers TensorFlow.js saved."""

    name = "keras"

    def __init__(self, model: Any):
        self.model = model
        self.parameter_count = int(model.count_params())

    def run(self, batch: np.ndarray) -> List[List[float]]:
        answered = self.model(batch, training=False)
        tensors = answered if isinstance(answered, (list, tuple)) else [answered]
        return [np.asarray(t.numpy() if hasattr(t, "numpy") else t)[0].reshape(-1).astype(float).tolist() for t in tensors]


class OnnxEngine:
    """Runs a model that was exported to ONNX, on ONNX Runtime's CPU: no TensorFlow."""

    name = "onnx"

    def __init__(self, session: Any, info: dict):
        self.session = session
        self.input_name = session.get_inputs()[0].name
        self.output_names = [output.name for output in session.get_outputs()]
        ports = info.get("inputs") or [{"type": "float"}]
        self.dtype = {"int32": np.int32, "int64": np.int64}.get(ports[0].get("type"), np.float32)
        self.parameter_count = int(info.get("parameters", 0))

    def run(self, batch: np.ndarray) -> List[List[float]]:
        answered = self.session.run(self.output_names, {self.input_name: np.ascontiguousarray(batch.astype(self.dtype))})
        return [np.asarray(t)[0].reshape(-1).astype(float).tolist() for t in answered]


class ClassicalEngine:
    """Scores a classical model's saved file (dlway_classical.py): its own rule chooses the class, and its scores are what the Studio shows."""

    name = "classical"

    def __init__(self, file: dict, signature: dict):
        self.file = file
        self.fields = signature["input"].get("fields", [])
        # Behind its fitted preparation: the fields are the raw columns, and the program makes the model's own columns of them (as the page does).
        self.prep = signature["input"].get("prep")
        self.parameter_count = dlway_classical.count_numbers(file["model"])

    def score(self, record: Dict[str, Any]):
        return dlway_classical.score_encoded(self.file, dlway_classical.encode_record(self.file["encoding"], record))

    def values(self, values: Dict[str, Any]):
        """The row and the chosen class for what a person entered."""
        if self.prep:
            raw = {field["name"]: raw_cell(field, values.get(field["name"])) for field in self.fields}
            numbers = dlway_prep.run_program(self.prep, raw)
            return self.score({name: numbers[i] for i, name in enumerate(self.prep["output"])})
        return self.score(dlway_classical.record_of(self.file, self.fields, values))

    def run(self, batch: np.ndarray) -> List[List[float]]:
        headers = self.file["encoding"]["headers"]
        numbers = [float(v) for v in np.asarray(batch).reshape(-1)]
        row, _ = self.score({h: numbers[i] if i < len(numbers) else 0.0 for i, h in enumerate(headers)})
        return [row]


class Model:
    """A loaded bundle: ask it things with predict(), and check it with run_tests()."""

    def __init__(self, root: Path, manifest: dict, engine: Any):
        self.root = root
        self.manifest = manifest
        self.signature = manifest["signature"]
        self.engine = engine

    @property
    def backend(self) -> str:
        """What runs the model: "onnx" (ONNX Runtime), "keras" or "classical"."""
        return self.engine.name

    @property
    def parameter_count(self) -> int:
        return self.engine.parameter_count

    @property
    def name(self) -> str:
        return self.manifest.get("name", "model")

    @property
    def input(self) -> dict:
        return self.signature["input"]

    @property
    def outputs(self) -> List[dict]:
        return self.signature["outputs"]

    def predict_raw(self, value: Any) -> List[List[float]]:
        """The rows the model answers with, one per output, before they are read as labels."""
        if isinstance(self.engine, ClassicalEngine) and isinstance(value, dict) and "tensor" not in value:
            return [self.engine.values(value)[0]]
        return self._run(input_array(self.input, value))

    def predict_zeros(self, shape: List[int]) -> List[List[float]]:
        return self._run(np.zeros([1] + [int(d) for d in shape], dtype=np.float32))

    def _run(self, batch: np.ndarray) -> List[List[float]]:
        return self.engine.run(batch)

    def predict(self, value: Any) -> Dict[str, dict]:
        """The model's answer, read by its signature and keyed by each output's name."""
        if isinstance(self.engine, ClassicalEngine) and isinstance(value, dict) and "tensor" not in value:
            row, chosen = self.engine.values(value)
            results = self.decode([row])
            return _choose(results, self.outputs[0], row, chosen)
        return self.decode(self.predict_raw(value))

    def decode(self, rows: List[List[float]]) -> Dict[str, dict]:
        if len(rows) != len(self.outputs):
            raise ValueError(f"The model answered with {len(rows)} outputs, but its signature lists {len(self.outputs)}.")
        results: Dict[str, dict] = {}
        for index, row in enumerate(rows):
            result = decode_output(self.outputs[index], row)
            results[f"{result['name']}_{index}" if result["name"] in results else result["name"]] = result
        return results

    def predict_many(self, values: List[Any]) -> List[Dict[str, dict]]:
        """Answers each of several inputs. A row that cannot be read is reported with its error and does not stop the others."""
        results: List[Dict[str, dict]] = []
        for value in values:
            try:
                results.append(self.predict(value))
            except Exception as error:  # noqa: BLE001 - reported per row
                results.append({"error": str(error)})  # type: ignore[dict-item]
        return results

    def run_tests(self) -> dict:
        """Runs the bundle's own test cases and says whether this copy answers as DLWAY did."""
        info = self.manifest.get("tests")
        if not info:
            return {"total": 0, "passed": 0, "failures": [], "skipped": True}
        cases = _read_json(self.root / info["url"])
        absolute, relative = cases["tolerance"]["abs"], cases["tolerance"]["rel"]
        failures = []
        for case in cases["cases"]:
            try:
                kind = case["kind"]
                if kind == "values":
                    rows = self.predict_raw(case["values"])
                elif kind == "text":
                    rows = self.predict_raw(case["text"])
                elif kind == "pixels":
                    rows = self.predict_raw({"width": case["width"], "height": case["height"], "data": case["data"]})
                else:
                    rows = self.predict_zeros(case["shape"])
                worst = 0.0
                ok = len(rows) == len(case["expected"])
                for i in range(len(rows) if ok else 0):
                    ok = ok and len(rows[i]) == len(case["expected"][i])
                    for j in range(len(rows[i]) if ok else 0):
                        expected = case["expected"][i][j]
                        difference = abs(rows[i][j] - expected)
                        if not (difference <= absolute + relative * abs(expected)):
                            worst = max(worst, float("inf") if math.isnan(difference) else difference)
                if not ok:
                    failures.append({"label": case["label"], "worstDifference": float("inf"), "message": "The answer has a different shape from DLWAY's."})
                elif worst > 0:
                    failures.append({"label": case["label"], "worstDifference": worst})
            except Exception as error:  # noqa: BLE001 - a case that cannot run is a failure of that case
                failures.append({"label": case.get("label", "?"), "worstDifference": float("inf"), "message": str(error)})
        return {"total": len(cases["cases"]), "passed": len(cases["cases"]) - len(failures), "failures": failures, "skipped": False}


def _onnx_session(path: Path) -> Any:
    try:
        import onnxruntime  # type: ignore
    except ImportError as error:
        raise ImportError("This model is an ONNX file. Install ONNX Runtime with: pip install onnxruntime") from error
    options = onnxruntime.SessionOptions()
    options.log_severity_level = 3
    return onnxruntime.InferenceSession(str(path), options, providers=["CPUExecutionProvider"])


def _load_keras(root: Path, manifest: dict) -> KerasEngine:
    model_json = _read_json(root / manifest["model"]["url"])
    directory = (root / manifest["model"]["url"]).parent
    specs: List[dict] = []
    chunks: List[bytes] = []
    for group in model_json.get("weightsManifest", []):
        specs.extend(group["weights"])
        for relative in group["paths"]:
            chunks.append((directory / relative).read_bytes())
    groups = _weights_by_layer(specs, b"".join(chunks))
    return KerasEngine(_build_model(model_json["modelTopology"], groups))


def load(path: Optional[str] = None) -> Model:
    """Loads the bundle in `path` (the folder this file is in, by default)."""
    root = Path(path) if path else Path(__file__).resolve().parent
    manifest = read_manifest(root)
    verify_model_files(root, manifest)
    if manifest["model"].get("format") == "classical":
        file = _read_json(root / manifest["model"]["url"])
        if file.get("format") != "dlway-classical-model" or file.get("formatVersion") != 1:
            raise ValueError(f"{manifest['model']['url']} is not a classical model this runtime reads.")
        return Model(root, manifest, ClassicalEngine(file, manifest["signature"]))
    if manifest["model"].get("format") == "onnx":
        return Model(root, manifest, OnnxEngine(_onnx_session(root / manifest["model"]["url"]), manifest["model"].get("onnx", {})))
    return Model(root, manifest, _load_keras(root, manifest))
