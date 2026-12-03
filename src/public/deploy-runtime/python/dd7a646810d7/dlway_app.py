"""What the generated Streamlit, Gradio and API apps share: what the page says (app.json), how each field is asked for, how an answer is shown, and how a CSV is scored.

This is the Python side of the web page's shell. Every choice here follows the page, so an app made from a bundle reads like the page made from it:
the same title and words, the same controls for the same fields, the same bars for the same classes, the same columns in a scored CSV.
"""

from __future__ import annotations

import csv
import io
import itertools
import json
import math
import random
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import dlway_runtime as runtime

DEFAULT_STRINGS = {
    "run": "Run",
    "clear": "Clear",
    "examples": "Try an example",
    "sure": "{percent} sure",
    "outsideRange": "Outside what the model was trained on: {fields}. The answer may be less reliable.",
    "enterText": "Enter some text",
    "choosePicture": "Choose a picture",
    "batchTitle": "Score a CSV",
    "batchHelp": "Choose a CSV file with a column for each of: {columns}. Every row gets an answer, and nothing leaves this app.",
    "batchChoose": "Choose a CSV",
    "batchDone": "Scored {total} rows ({failed} could not be scored).",
    "batchDownload": "Download the results",
    "details": "About this model",
    "noAnswer": "Run the model to see its answer here.",
}


def fill(text: str, values: Dict[str, Any]) -> str:
    """Puts values into the {name} places of a string, as the page does."""
    for key, value in values.items():
        text = text.replace("{" + key + "}", str(value))
    return text


def percent(p: float) -> str:
    return f"{max(0.0, min(1.0, p)) * 100:.1f}%"


class App:
    """The page's description (app.json, or a plain one when a bundle has none) next to the model's signature."""

    def __init__(self, root: Path, manifest: dict, spec: dict):
        self.root = root
        self.manifest = manifest
        self.signature = manifest["signature"]
        self.spec = spec
        page = spec.get("page", {})
        self.title = page.get("title") or manifest.get("name", "Model")
        self.tagline = page.get("tagline", "")
        self.description = page.get("description", "")
        self.accent = spec.get("look", {}).get("accent", "#4f46e5")
        self.strings = {**DEFAULT_STRINGS, **spec.get("strings", {})}
        self.examples: List[dict] = spec.get("examples", [])
        self.disclaimer = spec.get("disclaimer", "")
        self.footer = spec.get("footer", "")
        self.card = spec.get("card", {})
        self.low_confidence = spec.get("lowConfidence", {"below": 0, "message": ""})

    @classmethod
    def load(cls, path: Optional[str] = None) -> "App":
        root = Path(path) if path else Path(__file__).resolve().parent
        manifest = runtime.read_manifest(root)
        spec_path = root / "app.json"
        spec = json.loads(spec_path.read_text(encoding="utf-8")) if spec_path.exists() else {}
        return cls(root, manifest, spec)

    # -- The form --

    @property
    def input(self) -> dict:
        return self.signature["input"]

    @property
    def fields(self) -> List[dict]:
        return self.input["fields"] if self.input["kind"] == "tabular" else []

    def block_shown(self, block: str) -> bool:
        blocks = self.spec.get("blocks")
        if not blocks:
            return block in ("header", "description", "inputs", "results", "examples", "details", "disclaimer")
        return any(b.get("id") == block and b.get("enabled") for b in blocks)

    def control(self, field: dict) -> str:
        """How one tabular field is asked for: number, slider, select, switch or text. `auto` picks by the field's type, as the page does."""
        wanted = self.spec.get("fields", {}).get(field["name"], {}).get("control", "auto")
        numeric = field.get("type") in ("number", "integer")
        ranged = field.get("min") is not None and field.get("max") is not None and field["max"] > field["min"]
        options = bool(field.get("options"))

        def auto() -> str:
            if field.get("type") == "boolean":
                return "switch"
            if options:
                return "select"
            if field.get("type") in ("date", "text"):
                return "text"
            return "number"

        if wanted == "slider":
            return "slider" if numeric and ranged else ("number" if numeric else auto())
        if wanted == "select":
            return "select" if options else auto()
        if wanted == "switch":
            return "switch" if field.get("type") == "boolean" else auto()
        if wanted == "number":
            return "number" if numeric else auto()
        if wanted == "text":
            return "text"
        return auto()

    @staticmethod
    def slider_step(field: dict) -> float:
        """A step for a slider over [min, max]: a whole number for a whole-number field, else a round number about a hundredth of the range."""
        if field.get("type") == "integer":
            return 1
        span = (field.get("max") or 1) - (field.get("min") or 0)
        raw = span / 100
        power = 10 ** math.floor(math.log10(raw))
        return power * 5 if raw / power >= 5 else power * 2 if raw / power >= 2 else power

    @staticmethod
    def label(field: dict) -> str:
        return field["label"] + (f" ({field['unit']})" if field.get("unit") else "")

    def start_values(self) -> Dict[str, Any]:
        """What the form starts with: each field's starting value (blank where there is none)."""
        return {f["name"]: f.get("default") for f in self.fields}

    def out_of_range(self, values: Dict[str, Any]) -> List[str]:
        """The fields whose value lies outside what the model was trained on. Allowed, and worth saying."""
        names = []
        for field in self.fields:
            raw = values.get(field["name"])
            if raw is None or raw == "":
                continue
            try:
                n = float(1 if raw is True else 0 if raw is False else raw)
            except (TypeError, ValueError):
                continue
            if (field.get("min") is not None and n < field["min"]) or (field.get("max") is not None and n > field["max"]):
                names.append(field["label"])
        return names

    # -- The answer --

    def shown(self, result: dict, index: int = 0) -> dict:
        """One answer as the page's settings say to show it: classes with bars, a number with its unit, or raw values."""
        output = self.signature["outputs"][index] if index < len(self.signature["outputs"]) else {}
        setting = self.spec.get("results", {}).get(result["name"], {})
        kind = result["kind"]
        if kind == "binary":
            labels = output.get("labels") or list(result["scores"].keys())
            first, second = labels[0], labels[1]
            threshold = setting.get("threshold", output.get("threshold", 0.5))
            p = result["probability"]
            positive = p >= threshold
            top = sorted([{"label": first, "score": 1 - p}, {"label": second, "score": p}], key=lambda item: -item["score"])
            return {"kind": "classes", "name": result["name"], "label": second if positive else first, "confidence": p if positive else 1 - p, "top": top}
        if kind == "classes":
            all_scores = sorted(({"label": k, "score": v} for k, v in result["scores"].items()), key=lambda item: -item["score"])
            top_k = setting.get("topK", output.get("topK", len(all_scores)))
            return {"kind": "classes", "name": result["name"], "label": result["label"], "confidence": result["confidence"], "top": all_scores[:top_k]}
        if kind == "number":
            decimals = setting.get("decimals", output.get("decimals", 4))
            unit = setting.get("unit", output.get("unit"))
            return {"kind": "number", "name": result["name"], "text": f"{result['value']:.{decimals}f}" + (f" {unit}" if unit else "")}
        return {"kind": "raw", "name": result["name"], "values": result["values"][:64]}

    def sure_text(self, confidence: float) -> str:
        return fill(self.strings["sure"], {"percent": percent(confidence)})

    def unsure(self, confidence: float) -> str:
        """The page's message for an answer the model is not sure of, or an empty string."""
        low = self.low_confidence
        return low.get("message", "") if low.get("below", 0) > 0 and confidence < low["below"] else ""

    # -- Why? --

    MAX_WHY_WORDS = 60
    WHY_GRID = 6
    EXACT_FIELDS = 8

    @property
    def offers_why(self) -> bool:
        """The page's "Why?" switch, for the inputs it can explain: a row of values, a text or a picture."""
        return bool(self.spec.get("explain")) and self.input["kind"] in ("tabular", "text", "image")

    @staticmethod
    def typical(field: dict) -> Any:
        """The value a field is compared with: its most common value, else its starting value, else the middle of its range or its first choice."""
        for key in ("typical", "default"):
            if field.get(key) is not None:
                return field[key]
        if field.get("type") == "category" and field.get("options"):
            return field["options"][0]
        if field.get("type") == "boolean":
            return False
        if field.get("min") is not None and field.get("max") is not None:
            return (field["min"] + field["max"]) / 2
        return None

    def explain(self, model: runtime.Model, value: Any) -> dict:
        """How far each field, word or square of a picture moved the first answer. A field's share is its Shapley value against a typical row (exact for up
        to 8 fields, sampled above); a word's or a square's is how far the answer falls without it."""
        first = next(iter(model.predict(value).values()))
        shown = self.shown(first)
        about = shown.get("label") if shown["kind"] == "classes" else first["name"]

        def read(given: Any) -> float:
            result = next(iter(model.predict(given).values()))
            return result["value"] if result["kind"] == "number" else result["scores"][about]

        if first["kind"] not in ("classes", "binary", "number"):
            raise ValueError("This model's answer is not a class or a number, so there is nothing to explain.")
        answer = read(value)
        kind = self.input["kind"]
        if kind == "tabular":
            used = [f for f in self.fields if self.typical(f) is not None]
            if not used:
                raise ValueError("The model's fields have no typical values to compare with.")
            cache: Dict[Tuple[int, ...], float] = {}

            def worth(present: Tuple[int, ...]) -> float:
                if present not in cache:
                    row = dict(value)
                    for i, field in enumerate(used):
                        if i not in present:
                            row[field["name"]] = self.typical(field)
                    cache[present] = read(row)
                return cache[present]

            n = len(used)
            shares = [0.0] * n
            if n <= self.EXACT_FIELDS:
                orders = list(itertools.permutations(range(n))) if n <= 6 else None
                if orders is None:
                    rng = random.Random(1)
                    orders = [rng.sample(range(n), n) for _ in range(400)]
            else:
                rng = random.Random(1)
                orders = [rng.sample(range(n), n) for _ in range(max(20, 600 // n))]
            for order in orders:
                have: Tuple[int, ...] = ()
                before = worth(have)
                for i in order:
                    have = tuple(sorted(have + (i,)))
                    after = worth(have)
                    shares[i] += (after - before) / len(orders)
                    before = after
            return {"kind": "fields", "about": about, "value": answer, "items": [{"name": App.label(f), "effect": shares[i]} for i, f in enumerate(used)]}
        if kind == "text":
            words = str(value).split()
            if len(words) < 2:
                raise ValueError("At least two words are needed: with one, leaving a word out leaves nothing to read.")
            if len(words) > self.MAX_WHY_WORDS:
                raise ValueError(f"Explaining works on texts of up to {self.MAX_WHY_WORDS} words, and this one has {len(words)}.")
            return {"kind": "words", "about": about, "value": answer, "items": [{"name": w, "effect": answer - read(" ".join(words[:i] + words[i + 1:]))} for i, w in enumerate(words)]}
        if kind == "image":
            from PIL import Image, ImageStat

            picture = value if hasattr(value, "convert") else Image.open(value)
            picture = picture.convert("RGB")
            mean = tuple(int(round(v)) for v in ImageStat.Stat(picture).mean)
            width, height = picture.size
            effects = []
            grid = self.WHY_GRID
            for gy in range(grid):
                for gx in range(grid):
                    covered = picture.copy()
                    box = (gx * width // grid, gy * height // grid, (gx + 1) * width // grid, (gy + 1) * height // grid)
                    covered.paste(mean, box)
                    effects.append(answer - read(covered))
            top = max(max(effects), 1e-12)
            marked = picture.convert("RGBA")
            for index, effect in enumerate(effects):
                if effect <= 0:
                    continue
                gx, gy = index % grid, index // grid
                box = (gx * width // grid, gy * height // grid, (gx + 1) * width // grid, (gy + 1) * height // grid)
                tint = Image.new("RGBA", (box[2] - box[0], box[3] - box[1]), (255, 122, 0, int(170 * effect / top)))
                marked.alpha_composite(tint, (box[0], box[1]))
            return {"kind": "picture", "about": about, "value": answer, "effects": effects, "grid": grid, "picture": marked}
        raise ValueError("This kind of input is not explained.")

    @staticmethod
    def why_rows(why: dict) -> List[List[Any]]:
        """The fields or words, largest effect first, as rows to show."""
        items = sorted(why.get("items", []), key=lambda item: -abs(item["effect"]))
        return [[item["name"], round(item["effect"], 4)] for item in items[:15]]

    # -- Scoring a CSV --

    def score_csv(self, model: runtime.Model, text: str) -> Tuple[List[str], List[List[Any]], int]:
        """Runs a CSV's rows through a tabular model: the header, the rows with their answers, and how many could not be scored."""
        if self.input["kind"] != "tabular":
            raise ValueError("Batch scoring is for models that take a row of values.")
        parsed = list(csv.reader(io.StringIO(text)))
        if len(parsed) < 2:
            raise ValueError("The file has no rows to score. The first line must name the columns.")
        headers, body = parsed[0], parsed[1:]
        columns: Dict[str, int] = {}
        missing = []
        norm = lambda s: s.strip().lower()  # noqa: E731
        for field in self.fields:
            at = next((i for i, h in enumerate(headers) if norm(h) in (norm(field["name"]), norm(field["label"]))), -1)
            if at >= 0:
                columns[field["name"]] = at
            elif field.get("default") is None:
                missing.append(field["name"])
        if missing:
            raise ValueError(f"The file has no column for: {', '.join(missing)}.")
        rows: List[List[Any]] = []
        failed = 0
        answer_names: Optional[List[str]] = None
        for line in body:
            row = [line[i] if i < len(line) else "" for i in range(len(headers))]
            values = {name: row[at] for name, at in columns.items()}
            try:
                results = list(model.predict(values).values())
                names: List[str] = []
                cells: List[Any] = []
                for result in results:
                    one_names, one_cells = _answer_cells(len(results), result)
                    names.extend(one_names)
                    cells.extend(one_cells)
                answer_names = answer_names or names
                rows.append(row + cells + [""])
            except Exception as error:  # noqa: BLE001 - a row that cannot be scored stays in the table with its reason
                failed += 1
                rows.append(row + [""] * len(answer_names or []) + [str(error)])
        header = headers + (answer_names or []) + ["error"]
        width = len(header)
        rows = [r + [""] * (width - len(r)) for r in rows]
        return header, rows, failed

    def csv_text(self, header: List[str], rows: List[List[Any]]) -> str:
        buffer = io.StringIO()
        writer = csv.writer(buffer)
        writer.writerow(header)
        writer.writerows(rows)
        return buffer.getvalue()


def _answer_cells(count: int, result: dict) -> Tuple[List[str], List[Any]]:
    prefix = f"{result['name']} " if count > 1 else ""
    kind = result["kind"]
    if kind in ("classes", "binary"):
        top = result["top"][:20]
        return (
            [f"{prefix}prediction", f"{prefix}confidence"] + [f"{prefix}probability of {t['label']}" for t in top],
            [result["label"], round(result["confidence"], 4)] + [round(t["score"], 4) for t in top],
        )
    if kind == "number":
        return [f"{prefix}{result['name']}"], [round(result["value"], 6)]
    return [f"{prefix}{result['name']}"], [json.dumps(result["values"][:8])]
