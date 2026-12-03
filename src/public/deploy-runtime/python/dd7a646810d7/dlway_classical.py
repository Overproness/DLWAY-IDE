"""Scores a classical model DLWAY saved (model/classical.json): linear and logistic regression, decision trees, random forests, AdaBoost, gradient boosting, k-nearest
neighbours, naive Bayes and support vector machines.

A line-for-line port of the code the Studio and the web page score these with (lib/ml/classical/score.ts): the same operations in the same order, the same tie-breaking, the
same reading of a missing value, with JavaScript's number rules where they differ from Python's. The bundle's test cases check that the answers are the same. It needs numpy
only (for IEEE arithmetic that does not raise on a division by zero or an overflow, as JavaScript's does not).
"""

from __future__ import annotations

import math
import re
from typing import Any, Dict, List, Optional, Tuple

import numpy as np

_NUMBER = re.compile(r"^[+-]?(Infinity|(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?)$")
_INTEGER_KEY = re.compile(r"^(0|[1-9]\d*)$")


def js_number(value: Any) -> float:
    """Number(value), as JavaScript reads it. NaN when it cannot."""
    if value is None:
        return 0.0
    if isinstance(value, bool):
        return 1.0 if value else 0.0
    if isinstance(value, (int, float)):
        return float(value)
    text = str(value).strip()
    if text == "":
        return 0.0
    if re.match(r"^0[xX][0-9a-fA-F]+$", text):
        return float(int(text, 16))
    if not _NUMBER.match(text):
        return float("nan")
    return float(text.replace("Infinity", "inf"))


def js_string(value: Any) -> str:
    """String(value), as JavaScript writes it."""
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, float):
        if math.isfinite(value) and value == int(value) and abs(value) < 1e21:
            return str(int(value))
        if math.isnan(value):
            return "NaN"
        if math.isinf(value):
            return "Infinity" if value > 0 else "-Infinity"
        return repr(value)
    return str(value)


def js_keys(mapping: Dict[str, Any]) -> List[str]:
    """The order JavaScript lists an object's keys: whole numbers first, ascending, then the others as written. Ties are broken by it."""
    numbers = sorted((k for k in mapping if _INTEGER_KEY.match(k) and int(k) < 4294967295), key=int)
    return numbers + [k for k in mapping if not (_INTEGER_KEY.match(k) and int(k) < 4294967295)]


def _blank(value: Any) -> bool:
    return value is None or js_string(value).strip() == ""


def encode_record(encoding: dict, record: Dict[str, Any]) -> List[Any]:
    headers = encoding["headers"]
    if encoding["mode"] == "numeric":
        out = []
        for header in headers:
            number = js_number(record.get(header)) if header in record else float("nan")
            out.append(0.0 if math.isnan(number) else number)
        return out
    numeric = encoding.get("isNumeric") or []
    row: List[Any] = []
    for index, header in enumerate(headers):
        value = record.get(header)
        if _blank(value):
            row.append(None)
        elif index < len(numeric) and numeric[index]:
            row.append(js_number(value))
        else:
            row.append(js_string(value))
    return row


def _f(value: Any) -> np.float64:
    return np.float64(float("nan") if value is None else value)


def _sigmoid(z: np.float64) -> float:
    return float(np.float64(1) / (np.float64(1) + np.exp(-z)))


def _softmax(scores: List[float]) -> List[float]:
    top = max(scores)
    exps = [float(np.exp(np.float64(s) - np.float64(top))) for s in scores]
    total = sum(exps)
    return [float(np.float64(e) / np.float64(total)) for e in exps]


def _argmax_first(scores: List[float]) -> int:
    best = 0
    for i in range(1, len(scores)):
        if scores[i] > scores[best]:
            best = i
    return best


def _dot(row: List[Any], weights: List[float]) -> np.float64:
    total = np.float64(0)
    for j, x in enumerate(row):
        total += _f(x) * _f(weights[j] if j < len(weights) else None)
    return total


# -- Trees --------------------------------------------------------------------


def _largest_child(children: Dict[str, dict]) -> dict:
    best, size = None, -1
    for key in js_keys(children):
        if children[key]["samples"] > size:
            best, size = children[key], children[key]["samples"]
    return best  # type: ignore[return-value]


def leaf_of(node: dict, row: List[Any]) -> dict:
    """The leaf a row lands in. A missing value goes down the largest branch, and so does a category never seen in training."""
    at = node
    while not at["leaf"]:
        children = at["children"]
        feature = at.get("featureIdx")
        value = row[feature] if feature is not None and feature < len(row) else None
        if value is None:
            at = _largest_child(children)
        elif at.get("type") == "numeric":
            at = children["le"] if _f(value) <= _f(at.get("threshold")) else children["gt"]
        else:
            at = children.get(js_string(value)) or _largest_child(children)
    return at


def _shares_at(leaf: dict, classes: List[str]) -> List[float]:
    counts = leaf.get("classCounts")
    total = sum(counts.values()) if counts else 0
    if not counts or total == 0:
        return [1.0 if c == js_string(leaf.get("prediction")) else 0.0 for c in classes]
    return [counts.get(c, 0) / total for c in classes]


Scores = Tuple[Optional[List[float]], Optional[int]]  # (probabilities or [number], the chosen class)


def _tree(model: dict, row: List[Any]) -> Scores:
    leaf = leaf_of(model["tree"], row)
    classes = model["classes"]
    prediction = js_string(leaf.get("prediction"))
    return _shares_at(leaf, classes), classes.index(prediction) if prediction in classes else -1


def _forest(model: dict, row: List[Any], regression: bool) -> Scores:
    if regression:
        values = [leaf_of(tree, row)["prediction"] for tree in model["forest"]]
        total = np.float64(0)
        for v in values:
            total += _f(v)
        return [float(total / np.float64(len(values)))], None
    classes = model["classes"]
    votes: Dict[str, int] = {}
    shares = [0.0] * len(classes)
    for tree in model["forest"]:
        leaf = leaf_of(tree, row)
        p = js_string(leaf.get("prediction"))
        votes[p] = votes.get(p, 0) + 1
        for i, s in enumerate(_shares_at(leaf, classes)):
            shares[i] += s
    best, count = None, -1
    for cls in js_keys(votes):
        if votes[cls] > count:
            best, count = cls, votes[cls]
    return [s / len(model["forest"]) for s in shares], classes.index(best) if best in classes else -1


def _boosting(model: dict, row: List[Any]) -> Scores:
    margins = [np.float64(v) for v in model["initial"]]
    rate = np.float64(model["learningRate"])
    for trees in model["trees"]:
        for k in range(len(margins)):
            leaf = leaf_of(trees[k], row)
            value = leaf.get("value")
            margins[k] += rate * _f(value if value is not None else leaf.get("prediction"))
    if model["loss"] == "squared":
        return [float(margins[0])], None
    if model["loss"] == "logistic":
        p = _sigmoid(margins[0])
        return [1 - p, p], 1 if p >= 0.5 else 0
    f = [float(m) for m in margins]
    return _softmax(f), _argmax_first(f)


# -- Linear and logistic ------------------------------------------------------


def _linear(model: dict, row: List[Any]) -> Scores:
    return [float(np.float64(model["intercept"]) + _dot(row, model["coefficients"]))], None


def _logistic(model: dict, row: List[Any]) -> Scores:
    p = _sigmoid(np.float64(model["intercept"]) + _dot(row, model["weights"]))
    return [1 - p, p], 1 if p >= model["threshold"] else 0


def _logistic_ovr(model: dict, row: List[Any]) -> Scores:
    raw = [_sigmoid(np.float64(m["intercept"]) + _dot(row, m["weights"])) for m in model["byClass"]]
    total = sum(raw)
    return ([p / total for p in raw] if total > 0 else [1 / len(raw)] * len(raw)), _argmax_first(raw)


# -- AdaBoost -----------------------------------------------------------------


def _stump(stump: dict, row: List[Any]) -> int:
    value = row[stump["featureIdx"]] if stump["featureIdx"] < len(row) else None
    if value is None:
        return 0  # a missing value abstains
    if stump["type"] == "numeric":
        return (1 if _f(value) <= _f(stump.get("threshold")) else -1) * stump["polarity"]
    return (1 if value == stump.get("category") else -1) * stump["polarity"]


def _adaboost(model: dict, row: List[Any]) -> Scores:
    vote = np.float64(0)
    for i, stump in enumerate(model["stumps"]):
        vote += np.float64(model["alphas"][i]) * _stump(stump, row)
    p = _sigmoid(np.float64(2) * vote)
    return [1 - p, p], 1 if vote >= 0 else 0


# -- k-nearest neighbours -----------------------------------------------------


def _distance(a: List[Any], b: List[Any], numeric: List[bool], metric: str, p: Any) -> float:
    if metric == "cosine":
        dot, norm_a, norm_b = np.float64(0), np.float64(0), np.float64(0)
        for j in range(len(a)):
            av, bv = a[j], b[j] if j < len(b) else None
            if av is None or bv is None:
                continue
            if numeric[j]:
                dot += _f(av) * _f(bv)
                norm_a += _f(av) * _f(av)
                norm_b += _f(bv) * _f(bv)
            else:
                norm_a += 1
                norm_b += 1
                if av == bv:
                    dot += 1
        if norm_a == 0 or norm_b == 0:
            return 1.0
        return float(1 - dot / (np.sqrt(norm_a) * np.sqrt(norm_b)))
    power = 1 if metric == "manhattan" else max(1, p or 2) if metric == "minkowski" else 2
    total = np.float64(0)
    for j in range(len(a)):
        av, bv = a[j], b[j] if j < len(b) else None
        if av is None or bv is None:
            total += 1
            continue
        if numeric[j]:
            total += np.abs(_f(av) - _f(bv)) ** power
        else:
            total += 0 if av == bv else 1
    return float(total ** (1 / power))


def _knn(model: dict, row: List[Any], encoding: dict) -> Scores:
    numeric = encoding.get("isNumeric") or [True] * len(encoding["headers"])
    distances = [(_distance(row, stored, numeric, model["metric"], model.get("p")), model["labels"][i]) for i, stored in enumerate(model["rows"])]
    distances.sort(key=lambda item: item[0])
    votes: Dict[str, float] = {}
    for distance, label in distances[: min(model["k"], len(distances))]:
        weight = 1 / (distance + 1e-9) if model["weighting"] == "distance" else 1
        votes[label] = votes.get(label, 0) + weight
    best, count = None, -1.0
    for cls in js_keys(votes):
        if votes[cls] > count:
            best, count = cls, votes[cls]
    total = sum(votes.values())
    classes = model["classes"]
    return [votes.get(c, 0) / total if total > 0 else 1 / len(classes) for c in classes], classes.index(best) if best in classes else -1


# -- Naive Bayes --------------------------------------------------------------


def _naive_bayes(model: dict, row: List[Any]) -> Scores:
    chosen = [row[j] if j < len(row) else None for j in model["numericIdxs"]]
    values = [0.0 if v is None else v for v in chosen]
    scores = []
    for params in model["params"]:
        score = np.log(np.float64(params["prior"]))
        for j, x in enumerate(values):
            if model["variant"] == "gaussian":
                variance = np.float64(params["vars"][j])
                score += -0.5 * np.log(2 * np.pi * variance) - (_f(x) - np.float64(params["means"][j])) ** 2 / (2 * variance)
            elif model["variant"] == "bernoulli":
                theta = np.float64(params["theta"][j])
                score += np.log(theta) if _f(x) > 0 else np.log(1 - theta)
            else:
                number = _f(x)
                amount = number if np.isnan(number) else np.maximum(np.float64(0), number)
                score += amount * np.log(np.float64(params["theta"][j]))
        scores.append(float(score))
    return _softmax(scores), _argmax_first(scores)


# -- Support vector machines --------------------------------------------------


def _kernel(model: dict, a: List[Any], b: List[Any]) -> np.float64:
    if model["kernel"] == "rbf":
        square = np.float64(0)
        for j in range(len(a)):
            d = _f(a[j]) - _f(b[j] if j < len(b) else None)
            square += d * d
        return np.exp(-np.float64(model["gamma"]) * square)
    dot = np.float64(0)
    for j in range(len(a)):
        dot += _f(a[j]) * _f(b[j] if j < len(b) else None)
    return np.power(np.float64(model["gamma"]) * dot + 1, model["degree"])


def _svm_score(model: dict, part: dict, row: List[Any]) -> float:
    if model["kernel"] == "linear":
        return float(np.float64(part["bias"]) + _dot(row, part["weights"]))
    total = np.float64(part["bias"])
    for j, vector in enumerate(part["vectors"]):
        total += np.float64(part["coefs"][j]) * _kernel(model, vector, row)
    return float(total)


def _svm(model: dict, row: List[Any]) -> Scores:
    if model.get("byClass"):
        raw = [_svm_score(model, part, row) for part in model["byClass"]]
        return _softmax(raw), _argmax_first(raw)
    distance = _svm_score(model, model, row)
    p = _sigmoid(np.float64(distance))
    return [1 - p, p], 1 if distance >= 0 else 0


# -- The entry point ----------------------------------------------------------


def score_encoded(file: dict, row: List[Any]) -> Scores:
    """For one encoded row: the probabilities (or [number]) and the class the model's own rule chose (None for a number)."""
    algorithm, model = file["algorithm"], file["model"]
    with np.errstate(all="ignore"):
        if algorithm == "linear_regression":
            return _linear(model, row)
        if algorithm == "logistic_regression":
            return _logistic(model, row)
        if algorithm == "logistic_regression_ovr":
            return _logistic_ovr(model, row)
        if algorithm in ("decision_tree_id3", "decision_tree_c45"):
            return _tree(model, row)
        if algorithm == "random_forest_classifier":
            return _forest(model, row, False)
        if algorithm == "random_forest_regressor":
            return _forest(model, row, True)
        if algorithm == "adaboost":
            return _adaboost(model, row)
        if algorithm == "gradient_boosting":
            return _boosting(model, row)
        if algorithm == "knn":
            return _knn(model, row, file["encoding"])
        if algorithm.startswith("naive_bayes_"):
            return _naive_bayes(model, row)
        if algorithm.startswith("svm"):
            return _svm(model, row)
    raise ValueError(f'Cannot score a "{algorithm}" model.')


def record_of(file: dict, fields: List[dict], values: Dict[str, Any]) -> Dict[str, Any]:
    """One row of a person's values as a record the model's encoding reads: a blank takes the field's starting value, or is missing where the model can read a missing value."""
    record: Dict[str, Any] = {}
    for header in file["encoding"]["headers"]:
        field = next((f for f in fields if f["name"] == header), None)
        given = values.get(header)
        blank = given is None or (isinstance(given, str) and given.strip() == "")
        value = field.get("default") if blank and field else None if blank else given
        if value is None or value == "":
            if field is None or field.get("required", True):
                raise ValueError(f"Enter a value for {field['label'] if field else header}.")
            record[header] = None
            continue
        if field and field.get("type") in ("number", "integer"):
            number = (1.0 if value else 0.0) if isinstance(value, bool) else js_number(str(value).strip())
            if not math.isfinite(number):
                raise ValueError(f'{field["label"]} must be a number, not "{value}".')
            record[header] = number
        else:
            record[header] = js_string(value) if isinstance(value, bool) else value
    return record


def count_numbers(value: Any) -> int:
    """The numbers a saved model holds."""
    if isinstance(value, bool):
        return 0
    if isinstance(value, (int, float)):
        return 1
    if isinstance(value, list):
        return sum(count_numbers(v) for v in value)
    if isinstance(value, dict):
        return sum(count_numbers(v) for v in value.values())
    return 0
