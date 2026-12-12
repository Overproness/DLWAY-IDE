// Native-Python lowering for PrepFlow graphs executed by an attached Jupyter kernel.
// The graph remains the source of truth; this module emits pandas/scikit-learn code directly.

import type { Edge } from "@xyflow/react";
import type { PrepFlowNode, NodeResult } from "./graph/types";
import { inputNodeIdsInOrder, topologicalSort } from "./graph/graphUtils";
import { dfToRecords } from "./types";
import { formulaToPandas } from "../../formula/pandas";
import { FORMULA_PYTHON_RUNTIME } from "../../formula/pythonRuntime";
import { FORMULA_PYTHON_DATES } from "../../formula/pythonDates";
import { FORMULA_PYTHON_ROWS } from "../../formula/pythonRows";
import { FORMULA_PYTHON_TEXT } from "../../formula/pythonText";
import { SIGNAL_PYTHON_RUNTIME } from "./transforms/signal/pythonSteps";
import { CUSTOM_STEP_PYTHON_RUNTIME } from "./customSteps/pythonRuntime";
import { TEXT_STEP_PYTHON_RUNTIME } from "./transforms/text/pythonText";
import { getTransform } from "./registry";
import { COMMON_HELPERS, TOOL_HELPERS } from "../../dataHub/transform/codegen/pandasTools";

export const PREPFLOW_REMOTE_RESULT_MARKER = "__DLWAY_PREPFLOW_GRAPH_RESULT__";

const CORE_REQUIREMENTS = [
  "numpy>=1.26",
  "pandas>=2.1",
  "scikit-learn>=1.4",
  "imbalanced-learn>=0.12",
  "scipy>=1.11",
  "nltk>=3.8",
  "rapidfuzz>=3.6",
];

// Media references backed by browser OPFS/archive:// cannot be dereferenced by a hosted kernel.
// Those operations remain available in the browser runtime until a remote-file bridge exists.
const REMOTE_UNSUPPORTED = new Set([
  "image-augment",
  "image-normalize",
  "image-quality-check",
  "image-resize",
  "image-blur",
  "image-edges",
  "image-threshold",
  "image-morphology",
  "image-contrast",
  "image-color-mask",
  "image-measure",
]);

function packageBootstrap(packages: string[]): string {
  const names: Record<string, string> = {
    "scikit-learn": "sklearn",
    "imbalanced-learn": "imblearn",
  };
  const importNames = packages.map((entry) => {
    const packageName = entry.split(/[<>=]/)[0];
    return names[packageName] ?? packageName.replaceAll("-", "_");
  });
  return [
    "import importlib.util as _dlway_importlib",
    "import subprocess as _dlway_subprocess",
    "import sys as _dlway_sys",
    `REQUIREMENTS = ${JSON.stringify(packages)}`,
    `IMPORT_NAMES = ${JSON.stringify(importNames)}`,
    "_missing = [pkg for pkg, module in zip(REQUIREMENTS, IMPORT_NAMES) if _dlway_importlib.find_spec(module) is None]",
    "if _missing:",
    "    print('Installing missing PrepFlow dependencies: ' + ', '.join(_missing))",
    "    _dlway_subprocess.check_call([_dlway_sys.executable, '-m', 'pip', 'install', *_missing])",
  ].join("\n");
}

/** The Python every generated PrepFlow script starts with: the helpers and `_apply_step`, and the formula helpers a Custom column calls. Exported so a test can run a step in a real Python. */
export const PYTHON_RUNTIME =
  String.raw`
import base64
import hashlib
import json
import math
import re
from urllib.parse import parse_qsl

import numpy as np
import pandas as pd

def _columns(frame, params, key="columns", kind=None):
    chosen = params.get(key) or []
    if isinstance(chosen, str):
        chosen = [chosen]
    if chosen:
        return [name for name in chosen if name in frame.columns]
    if kind == "numeric":
        return frame.select_dtypes(include=["number"]).columns.tolist()
    if kind == "string":
        return frame.select_dtypes(include=["object", "string"]).columns.tolist()
    return frame.columns.tolist()

def _name_words(name, split_case):
    # Letters and digits of any language are kept; everything else separates words. With split_case a change of case does too: customerID is customer + ID,
    # HTTPServer is HTTP + Server. The same rule as the Clean names step in the browser.
    parts = [part for part in re.split(r"[\W_]+", str(name)) if part]
    if not split_case:
        return parts
    words = []
    for part in parts:
        start = 0
        for i in range(1, len(part)):
            before, here = part[i - 1], part[i]
            after = part[i + 1] if i + 1 < len(part) else ""
            if ((before.islower() or before.isdigit()) and here.isupper()) or (before.isupper() and here.isupper() and after.islower()):
                words.append(part[start:i])
                start = i
        words.append(part[start:])
    return words

def _is_empty(value):
    return value is None or (isinstance(value, float) and math.isnan(value)) or value is pd.NA or (isinstance(value, str) and value == "")

def _cell_text(value):
    if _is_empty(value):
        return ""
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    return str(value)

def _free_name(base, taken):
    if base not in taken:
        return base
    n = 2
    while base + " " + str(n) in taken:
        n += 1
    return base + " " + str(n)

def _numeric_if_all(series):
    # What the browser does after a header is promoted: a column whose values are all numbers becomes numbers.
    try:
        return pd.to_numeric(series)
    except (ValueError, TypeError):
        return series

def _target(params, targets):
    return params.get("_targetColumn") or (targets[0] if targets else None)

_TRAIN_WORDS = ("train", "training")

def _train_mask(frame):
    # The rows a step learns from. A table that has been split (a "split" column with train, val and test, written by Data Hub's Splits or the Split dataset step) is learned
    # from on its train rows only, so what is in the validation and test rows never reaches a mean, a category or a model; with no split, or nothing but train rows, every row.
    if "split" not in frame.columns or len(frame) == 0:
        return None
    mask = frame["split"].map(lambda value: isinstance(value, str) and value.strip().lower() in _TRAIN_WORDS).astype(bool)
    return mask if 0 < int(mask.sum()) < len(frame) else None

def _train(frame):
    mask = _train_mask(frame)
    return frame if mask is None else frame[mask]

def _js_text(value):
    # A cell as JavaScript's String() writes it (true and false in lower case), which is what the steps that name categories compare.
    return ("true" if value else "false") if isinstance(value, (bool, np.bool_)) else str(value)

def _soundex(value):
    # The step's own Soundex (phoneticFingerprint.ts): the letters upper-cased, the first kept, a digit for each later letter unless it is the digit before it (H and W do not break a run), four characters.
    text = str(value)
    upper = re.sub(r"[^A-Z]", "", text.upper()) if text else ""
    if not upper:
        return "0000"
    digits = {"B": "1", "F": "1", "P": "1", "V": "1", "C": "2", "G": "2", "J": "2", "K": "2", "Q": "2", "S": "2", "X": "2", "Z": "2", "D": "3", "T": "3", "L": "4", "M": "5", "N": "5", "R": "6"}
    code = upper[0]
    previous = digits.get(code, "0")
    for letter in upper[1:]:
        if len(code) >= 4:
            break
        digit = digits.get(letter, "0")
        if digit != "0" and digit != previous:
            code += digit
        if letter not in "HW":
            previous = digit
    return (code + "000")[:4]

def _text_key(v):
    # What sorting text looks at first: each code point lower-cased on its own, İ as i, then the accents taken off (the browser's and SQL's order).
    if not isinstance(v, str):
        return v
    if v.isascii():
        return v.lower()
    import unicodedata
    s = "".join("i" if c == "İ" else c.lower() for c in v)
    return unicodedata.normalize("NFC", "".join(c for c in unicodedata.normalize("NFD", s) if not unicodedata.category(c).startswith("M")))

def _sort_one(df, name, ascending):
    # Text ignoring case and accents first, then exactly by code point; an empty cell first when ascending and last when descending, as the browser sorts.
    na = "first" if ascending else "last"
    df = df.sort_values(name, ascending=ascending, na_position=na, kind="stable")
    return df.sort_values(name, ascending=ascending, na_position=na, kind="stable", key=lambda s: s.map(_text_key) if pd.api.types.is_string_dtype(s) else s)

def _text_of(series):
    # The cells as text, an empty cell as "" (the browser's String(value ?? "")).
    return series.where(series.notna(), "").astype(str)

def _in_values(value, values):
    # One of the exact values: the same text, or, for a number, the same number (1 matches "1.0"), as the browser's filter reads a list.
    if isinstance(value, (bool, np.bool_)):
        return ("true" if value else "false") in values
    if str(value) in values:
        return True
    if isinstance(value, (int, float, np.integer, np.floating)):
        for item in values:
            try:
                if item.strip() != "" and float(item) == float(value):
                    return True
            except ValueError:
                pass
    return False

def _filter_condition(series, condition):
    op = condition.get("operator", "equals")
    value = condition.get("value")
    if op in ("equals", "eq", "=="):
        return series.astype(str) == str(value)
    if op in ("not_equals", "neq", "!="):
        return series.astype(str) != str(value)
    if op in ("greater_than", "gt", ">"):
        return pd.to_numeric(series, errors="coerce") > float(value)
    if op in ("greater_or_equal", "gte", ">="):
        return pd.to_numeric(series, errors="coerce") >= float(value)
    if op in ("less_than", "lt", "<"):
        return pd.to_numeric(series, errors="coerce") < float(value)
    if op in ("less_or_equal", "lte", "<="):
        return pd.to_numeric(series, errors="coerce") <= float(value)
    # Text conditions ignore case, as the browser's do.
    if op == "contains":
        return _text_of(series).str.lower().str.contains(str(value or "").lower(), regex=False, na=False)
    if op == "not_contains":
        return ~_text_of(series).str.lower().str.contains(str(value or "").lower(), regex=False, na=False)
    if op == "starts_with":
        return _text_of(series).str.lower().str.startswith(str(value or "").lower(), na=False)
    if op == "ends_with":
        return _text_of(series).str.lower().str.endswith(str(value or "").lower(), na=False)
    if op in ("is_null", "is_missing"):
        return series.isna() | (_text_of(series) == "")
    if op in ("is_not_null", "not_missing"):
        return ~(series.isna() | (_text_of(series) == ""))
    if op == "regex":
        return series.astype(str).str.contains(str(value), regex=True, na=False)
    if op == "in_list":
        listed = condition.get("values")
        if listed is not None:
            blank = series.isna() | (_text_of(series) == "")
            return pd.Series([bool(condition.get("includeBlank")) if b else _in_values(v, listed) for v, b in zip(series, blank)], index=series.index)
        allowed = [item.strip().lower() for item in str(value or "").split(",") if item.strip()]
        return _text_of(series).str.lower().isin(allowed)
    if op == "between":
        numeric = pd.to_numeric(series, errors="coerce")
        return numeric.between(float(value), float(condition.get("valueTo")))
    raise ValueError("Unsupported filter operator: " + str(op))

def _join_key_value(value):
    if value is None or (not isinstance(value, (list, dict)) and pd.isna(value)):
        return ""
    if isinstance(value, (bool, np.bool_)):
        return "true" if bool(value) else "false"
    if isinstance(value, (float, np.floating)) and float(value).is_integer():
        return str(int(value))
    return str(value)

def _join_frames(left, right, params):
    pairs = params.get("keyPairs", [])
    if not pairs:
        raise ValueError("Join needs at least one left/right key pair")
    left_keys = [pair.get("left") for pair in pairs]
    right_keys = [pair.get("right") for pair in pairs]
    missing_left = [name for name in left_keys if name not in left.columns]
    missing_right = [name for name in right_keys if name not in right.columns]
    if missing_left or missing_right:
        raise ValueError("Join key columns are missing: " + ", ".join(missing_left + missing_right))

    separator = chr(1)
    def composite(row, keys):
        return separator.join(_join_key_value(row.get(name)) for name in keys)

    left_rows = left.to_dict(orient="records")
    right_rows = right.to_dict(orient="records")
    right_index = {}
    for index, row in enumerate(right_rows):
        right_index.setdefault(composite(row, right_keys), []).append(index)

    left_names, right_names = set(left.columns), set(right.columns)
    strategy = params.get("columnConflictResolution", "suffix_both")
    manual = params.get("manualRenames", {})
    if isinstance(manual, str):
        try: manual = json.loads(manual or "{}")
        except json.JSONDecodeError: manual = {}

    def output_name(name, side):
        if name not in left_names or name not in right_names:
            return name
        if strategy == "prefer_left":
            return name if side == "left" else None
        if strategy == "prefer_right":
            return name if side == "right" else None
        suffixed = str(name) + "_" + side
        return manual.get(suffixed, suffixed) if strategy == "manual" else suffixed

    left_output = [(name, output_name(name, "left")) for name in left.columns]
    right_output = [(name, output_name(name, "right")) for name in right.columns]
    output_columns = [out for _, out in left_output + right_output if out is not None]
    output_rows = []
    def emit(left_row, right_row):
        output_rows.append(
            [left_row.get(source) if left_row is not None else None for source, out in left_output if out is not None]
            + [right_row.get(source) if right_row is not None else None for source, out in right_output if out is not None]
        )

    fuzzy = bool(params.get("fuzzyMatch", False))
    fuzzy_method = params.get("fuzzyMethod", "levenshtein")
    threshold = float(params.get("fuzzyThreshold", 2))
    candidates = list(right_index)[:3000] if fuzzy else []
    if fuzzy:
        from rapidfuzz.distance import JaroWinkler, Levenshtein

    def matches(left_row):
        key = composite(left_row, left_keys)
        exact = right_index.get(key)
        if exact is not None or not fuzzy:
            return exact or []
        best_key, best_score = None, -math.inf
        for candidate in candidates:
            if fuzzy_method == "jaro_winkler":
                score = float(JaroWinkler.similarity(key, candidate))
                accepted = score >= threshold
            else:
                distance = float(Levenshtein.distance(key, candidate))
                score, accepted = -distance, distance <= threshold
            if accepted and score > best_score:
                best_key, best_score = candidate, score
        return right_index.get(best_key, []) if best_key is not None else []

    join_type = params.get("joinType", "inner")
    matched_right, matched_left = set(), 0
    emit_matches = join_type not in ("anti_left", "anti_right")
    emit_left = join_type in ("left", "outer", "anti_left")
    emit_right = join_type in ("right", "outer", "anti_right")
    for left_row in left_rows:
        found = matches(left_row)
        matched_right.update(found)
        if found:
            matched_left += 1
            if emit_matches:
                for right_index_value in found:
                    emit(left_row, right_rows[right_index_value])
        elif emit_left:
            emit(left_row, None)
    if emit_right:
        for index, right_row in enumerate(right_rows):
            if index not in matched_right:
                emit(None, right_row)

    result = pd.DataFrame(output_rows, columns=output_columns)
    return result, ["Joined " + str(len(left)) + " × " + str(len(right)) + " rows → " + str(len(result)) + " rows (" + str(matched_left) + " left rows matched)"]

def _dh_aggregate(fn, arg=None):
    """The calculation of an Aggregate step as something groupby().agg() takes: a pandas name, or a function of one group's values."""
    named = {"avg": "mean", "count_distinct": "nunique", "count_all": "size", "var": "var", "skewness": "skew", "kurtosis": "kurt"}
    if fn in named:
        return named[fn]
    separator = ", " if arg in (None, "") else str(arg)
    def numbers(v):
        return pd.to_numeric(v, errors="coerce").dropna()
    custom = {
        "std_dev": lambda v: numbers(v).std(ddof=1) if len(numbers(v)) >= 2 else 0.0,
        "std_dev_pop": lambda v: numbers(v).std(ddof=0) if len(numbers(v)) else None,
        "var_pop": lambda v: numbers(v).var(ddof=0) if len(numbers(v)) else None,
        "product": lambda v: numbers(v).prod() if len(numbers(v)) else None,
        "range": lambda v: numbers(v).max() - numbers(v).min() if len(numbers(v)) else None,
        "count_null": lambda v: int(v.isna().sum()),
        "mode": lambda v: v.dropna().value_counts(sort=False).idxmax() if v.notna().any() else None,
        "percentile": lambda v: numbers(v).quantile(float(arg)) if len(numbers(v)) else None,
        "geo_mean": lambda v: float(np.exp(np.log(numbers(v)).mean())) if len(numbers(v)) and (numbers(v) > 0).all() else None,
        "harmonic_mean": lambda v: float(len(numbers(v)) / (1 / numbers(v)).sum()) if len(numbers(v)) and (numbers(v) > 0).all() else None,
        "concat": lambda v: separator.join(v.dropna().astype(str)) if v.notna().any() else None,
        "concat_distinct": lambda v: separator.join(dict.fromkeys(v.dropna().astype(str))) if v.notna().any() else None,
        "list": lambda v: json.dumps([x.item() if hasattr(x, "item") else x for x in v.dropna().tolist()]) if v.notna().any() else None,
        "list_distinct": lambda v: json.dumps(list(dict.fromkeys(x.item() if hasattr(x, "item") else x for x in v.dropna().tolist()))) if v.notna().any() else None,
    }
    return custom.get(fn, fn)


def _is_missing(value):
    # What the browser calls null: an empty cell (an empty text "" is a value there, and is kept).
    return value is None or value is pd.NA or value is pd.NaT or (isinstance(value, (float, np.floating)) and math.isnan(value))

def _js_string(value):
    # String(value): true and false in lower case, a whole number without ".0".
    if isinstance(value, (bool, np.bool_)):
        return "true" if value else "false"
    if isinstance(value, (float, np.floating)) and math.isfinite(value) and float(value).is_integer() and abs(value) < 1e21:
        return str(int(value))
    return str(value)

def _js_number(value):
    # Number(value): an empty cell is 0, true is 1, text is read as a number (NaN when it is not one).
    if _is_missing(value):
        return 0.0
    if isinstance(value, (bool, np.bool_)):
        return 1.0 if value else 0.0
    if isinstance(value, (int, float, np.integer, np.floating)):
        return float(value)
    try:
        return 0.0 if str(value).strip() == "" else float(str(value))
    except ValueError:
        return float("nan")

def _js_trunc(value, otherwise=0):
    # Math.trunc(Number(value) || otherwise)
    number = _js_number(value) if value is not None else 0.0
    return int(number) if math.isfinite(number) and number != 0 else int(otherwise)

def _js_round(value):
    return int(math.floor(value + 0.5))

_JS_SPACE = " \t\n\r\f\v"
_BROWSER_RUNTIME = " Run this step in the Browser runtime instead."

def _ascii_only(text, what):
    if not text.isascii():
        raise NotImplementedError(what + " with characters outside ASCII is not written in the Python runtime." + _BROWSER_RUNTIME)

def _number_of_text(text):
    # Number(text) for plain text (castType.ts reads a cell that way): a decimal number, Infinity, or 0x, 0o and 0b digits; NaN for anything else. An empty text is 0, as in JavaScript.
    _ascii_only(text, "A cast of text")
    bare = text.strip(_JS_SPACE)
    if bare == "":
        return 0.0
    if re.fullmatch(r"[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?", bare):
        return float(bare)
    if re.fullmatch(r"[+-]?Infinity", bare):
        return float("-inf") if bare[0] == "-" else float("inf")
    for prefix, base, digits in (("0x", 16, "0-9a-fA-F"), ("0o", 8, "0-7"), ("0b", 2, "01")):
        if bare[:2].lower() == prefix and re.fullmatch("[" + digits + "]+", bare[2:]):
            return float(int(bare[2:], base))
    return float("nan")

def _boolean_like(value):
    # parseBooleanLike (booleanWords.ts): true, yes, y, t, 1, on and false, no, n, f, 0, off in any case with spaces round them, a 1 or 0 written as a decimal, a number 1 or 0; None for anything else.
    if isinstance(value, (bool, np.bool_)):
        return bool(value)
    if isinstance(value, (int, float, np.integer, np.floating)):
        return True if value == 1 else False if value == 0 else None
    if not isinstance(value, str):
        raise NotImplementedError("A cast of a cell that is not text, a number or true/false to true/false is not written in the Python runtime." + _BROWSER_RUNTIME)
    _ascii_only(value, "A cast of text")
    word = value.strip(_JS_SPACE).lower()
    if word == "":
        return None
    if word in ("true", "yes", "y", "t", "1", "on"):
        return True
    if word in ("false", "no", "n", "f", "0", "off"):
        return False
    if not re.fullmatch(r"[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?", word):
        return None
    number = float(word)
    return True if number == 1 else False if number == 0 else None

def _ip_to_int(text):
    # ipToInt (ipConvert.ts) for an address written plainly: four groups of digits (spaces may surround the address or a group). The whole number, or None where the step finds none.
    # What JavaScript's Number() would read another way in a group (an empty group, a sign, a fraction, an exponent, 0x digits) is not written here.
    _ascii_only(text, "An address")
    parts = text.strip(_JS_SPACE).split(".")
    if len(parts) != 4:
        return None
    numbers = []
    for part in parts:
        bare = part.strip(_JS_SPACE)
        if re.fullmatch(r"[0-9]+", bare):
            numbers.append(int(bare))
        elif bare == "" or re.fullmatch(r"[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?|0[xXoObB][0-9a-fA-F]+|[+-]?Infinity", bare):
            raise NotImplementedError("An address with an empty group, a sign, a fraction, an exponent or hexadecimal digits is not written in the Python runtime." + _BROWSER_RUNTIME)
        else:
            return None
    if any(n > 255 for n in numbers):
        return None
    return (numbers[0] << 24) | (numbers[1] << 16) | (numbers[2] << 8) | numbers[3]

def _int_to_ip(value):
    # intToIp(n >>> 0) (ipConvert.ts): a number, or text read as parseInt reads it (its leading whole number), as four groups; None where the step finds no number.
    if isinstance(value, (int, float, np.integer, np.floating)) and not isinstance(value, (bool, np.bool_)):
        number = float(value)
        if math.isnan(number):
            return None
        whole = 0 if math.isinf(number) else int(number) % 4294967296
    else:
        text = _js_string(value)
        _ascii_only(text, "A number")
        found = re.match(r"[ \t\n\r\f\v]*([+-]?[0-9]+)", text)
        if not found:
            return None
        if len(found.group(1).lstrip("+-")) > 15:
            raise NotImplementedError("A whole number of more than 15 digits is not written in the Python runtime." + _BROWSER_RUNTIME)
        whole = int(found.group(1)) % 4294967296
    return str((whole >> 24) & 255) + "." + str((whole >> 16) & 255) + "." + str((whole >> 8) & 255) + "." + str(whole & 255)

def _numbers_only(series):
    # The cells that are numbers (not text, not true/false) as floats, every other cell NaN: typeof v === "number" in the browser.
    if pd.api.types.is_bool_dtype(series):
        return pd.Series(np.nan, index=series.index, dtype="float64")
    if pd.api.types.is_numeric_dtype(series):
        return series.astype("float64")
    return series.map(lambda v: float(v) if isinstance(v, (int, float, np.integer, np.floating)) and not isinstance(v, (bool, np.bool_)) else float("nan")).astype("float64")

def _numeric_columns(frame, params, key="columns"):
    # The columns a step works on: the ones named, or every number column, in the table's order.
    chosen = params.get(key) or []
    if isinstance(chosen, str):
        chosen = [chosen]
    if chosen:
        return [name for name in frame.columns if name in chosen]
    return [name for name in frame.columns if pd.api.types.is_numeric_dtype(frame[name]) and not pd.api.types.is_bool_dtype(frame[name])]

def _text_columns(frame, params, leave=None, key="columns"):
    # The columns a step works on: the ones named, or every text and true/false column (but not the one named leave), in the table's order.
    chosen = params.get(key) or []
    if isinstance(chosen, str):
        chosen = [chosen]
    if chosen:
        return [name for name in frame.columns if name in chosen]
    return [name for name in frame.columns if name != leave and (frame[name].dtype == object or pd.api.types.is_string_dtype(frame[name]) or pd.api.types.is_bool_dtype(frame[name]))]

def _lcg(seed):
    # The browser's random stream for the splits and the random samplers (imbalance/smote.ts makeLcg): the same numbers for the same seed.
    state = [int(seed) & 0xFFFFFFFF]
    def draw():
        state[0] = (1664525 * state[0] + 1013904223) & 0xFFFFFFFF
        return state[0] / 4294967296.0
    return draw

def _mulberry(seed):
    # The browser's seeded random (stats/optimize.ts seededRandom, mulberry32): the folds of the target encoder.
    state = [int(seed) & 0xFFFFFFFF]
    def draw():
        state[0] = (state[0] + 0x6D2B79F5) & 0xFFFFFFFF
        t = state[0]
        t = ((t ^ (t >> 15)) * (t | 1)) & 0xFFFFFFFF
        t ^= (t + (((t ^ (t >> 7)) * (t | 61)) & 0xFFFFFFFF)) & 0xFFFFFFFF
        return ((t ^ (t >> 14)) & 0xFFFFFFFF) / 4294967296.0
    return draw

def _shuffle_in_place(items, draw):
    # The Fisher-Yates shuffle the steps in the browser write, drawing from the stream above.
    for i in range(len(items) - 1, 0, -1):
        j = int(math.floor(draw() * (i + 1)))
        items[i], items[j] = items[j], items[i]
    return items

def _js_percentile(ordered, p):
    # Linear between the two nearest ranks, as the outlier steps in the browser write it.
    position = p * (len(ordered) - 1)
    low, high = int(math.floor(position)), int(math.ceil(position))
    return ordered[low] if low == high else ordered[low] + (ordered[high] - ordered[low]) * (position - low)

def _welford(numbers):
    # Mean and sample standard deviation in one pass, in the order the browser adds them (the spread is 0 for fewer than two numbers).
    mean = m2 = 0.0
    n = 0
    for v in numbers:
        n += 1
        d = v - mean
        mean += d / n
        m2 += d * (v - mean)
    return mean, (math.sqrt(m2 / (n - 1)) if n > 1 else 0.0)

def _outlier_bounds(fit, columns, method, threshold, lower_pct, upper_pct, small_sample_robust):
    # Each column's lowest and highest acceptable number, learned from the rows given. Z-score on fewer than ten numbers (Outlier Detection only) uses the median
    # and the median absolute deviation instead, as the step in the browser does, unless the deviation is 0.
    bounds = {}
    for name in columns:
        numbers = [v for v in _numbers_only(fit[name]).tolist() if v == v]
        if not numbers:
            continue
        if method == "zscore":
            robust = None
            if small_sample_robust and len(numbers) < 10:
                ordered = sorted(numbers)
                median = _js_percentile(ordered, 0.5)
                mad = _js_percentile(sorted(abs(v - median) for v in numbers), 0.5)
                if mad != 0:
                    robust = (median - threshold * 1.4826 * mad, median + threshold * 1.4826 * mad)
            if robust is not None:
                bounds[name] = robust
            else:
                mean, std = _welford(numbers)
                spread = 1.0 if std == 0 else std
                bounds[name] = (mean - threshold * spread, mean + threshold * spread)
        elif method == "iqr":
            ordered = sorted(numbers)
            q1, q3 = _js_percentile(ordered, 0.25), _js_percentile(ordered, 0.75)
            bounds[name] = (q1 - threshold * (q3 - q1), q3 + threshold * (q3 - q1))
        else:
            ordered = sorted(numbers)
            bounds[name] = (_js_percentile(ordered, lower_pct / 100.0), _js_percentile(ordered, upper_pct / 100.0))
    return bounds

def _apply_outliers(df, bounds, action):
    # action "flag": a true/false column <name>_is_outlier beside each column; "remove": the rows with an outlier in any column are dropped; "cap": the numbers are held at the bounds.
    parts, log = [], []
    drop = np.zeros(len(df), dtype=bool)
    for name in df.columns:
        if name not in bounds:
            parts.append(df[[name]])
            continue
        low, high = bounds[name]
        numbers = _numbers_only(df[name])
        outside = ((numbers < low) | (numbers > high)).fillna(False).to_numpy(dtype=bool)
        if action == "cap":
            capped = df[name].where(~outside, numbers.clip(low, high))
            parts.append(pd.DataFrame({name: capped}))
            log.append('"' + str(name) + '": capped ' + str(int(outside.sum())) + " value(s)")
            continue
        parts.append(df[[name]])
        log.append('"' + str(name) + '": ' + str(int(outside.sum())) + " outlier(s)")
        if action == "flag":
            parts.append(pd.DataFrame({str(name) + "_is_outlier": outside}, index=df.index))
        else:
            drop |= outside
    result = pd.concat(parts, axis=1) if parts else df
    if action == "remove" and drop.any():
        result = result[~drop].reset_index(drop=True)
        log.append("Removed " + str(int(drop.sum())) + " outlier row(s)")
    return result, log

def _djb2_index(text, width):
    # The browser's hashing trick: h = h * 33 xor the next UTF-16 code unit, from 5381, kept to 32 bits, then h mod width.
    h = 5381
    data = text.encode("utf-16-le", "surrogatepass")
    for i in range(0, len(data), 2):
        h = (((h << 5) + h) ^ (data[i] | (data[i + 1] << 8))) & 0xFFFFFFFF
    return h % width

def _category_key(value):
    # What the encoders file a category under: an empty cell is "__null__", anything else is String(value).
    return "__null__" if _is_missing(value) else _js_string(value)

def _target_encode(df, params, target_columns):
    # As the step in the browser: from the train rows, each category's smoothed mean of the target ((n * mean + k * overall mean) / (n + k)); an empty target cell counts as 0
    # in a category and not at all in the overall mean; a category not seen gets the overall mean. With folds of 2 or more every train row is encoded from the other folds.
    target = _target(params, target_columns)
    if not target or target not in df.columns:
        raise ValueError("target-encode needs a target column selected in PrepFlow")
    fit = _train(df)
    k = float(10 if params.get("smoothingK") is None else params.get("smoothingK"))
    chosen = _text_columns(df, params, leave=target)
    present = [v for v in _numbers_only(fit[target]).tolist() if v == v]
    overall = sum(present) / len(present) if present else 0.0
    tries = [_js_number(v) for v in fit[target].tolist()]
    folds = _js_trunc(params.get("folds"))
    fold_of = None
    if folds >= 2:
        draw = _mulberry(_js_trunc(params.get("seed"), 1))
        order = _shuffle_in_place(list(range(len(fit))), draw)
        fold_of = [0] * len(fit)
        for rank, row in enumerate(order):
            fold_of[row] = rank % folds
    totals = [[0.0, 0] for _ in range(folds)] if fold_of is not None else None
    all_sum = all_count = 0
    if fold_of is not None:
        for row, t in enumerate(tries):
            if t == t:
                all_sum += t
                all_count += 1
                totals[fold_of[row]][0] += t
                totals[fold_of[row]][1] += 1
    encodings, tallies, by_fold = {}, {}, {}
    for name in chosen:
        groups = {}
        folded = [dict() for _ in range(folds)] if fold_of is not None else None
        for row, (cell, t) in enumerate(zip(fit[name].tolist(), tries)):
            if t != t:
                continue
            tally = groups.setdefault(_category_key(cell), [0.0, 0])
            tally[0] += t
            tally[1] += 1
            if folded is not None:
                mine = folded[fold_of[row]].setdefault(_category_key(cell), [0.0, 0])
                mine[0] += t
                mine[1] += 1
        encodings[name] = {cat: (count * (total / count) + k * overall) / (count + k) for cat, (total, count) in groups.items()}
        tallies[name], by_fold[name] = groups, folded
    learned = None
    if fold_of is not None:
        mask = _train_mask(df)
        learned = {int(row): fold_of[position] for position, row in enumerate(np.flatnonzero(mask.to_numpy()) if mask is not None else range(len(df)))}
    def out_of_fold(name, category, fold):
        all_tally = tallies[name].get(category, [0.0, 0])
        mine = by_fold[name][fold].get(category, [0.0, 0])
        count = all_tally[1] - mine[1]
        rest = all_count - totals[fold][1]
        mean = (all_sum - totals[fold][0]) / rest if rest > 0 else overall
        return (all_tally[0] - mine[0] + k * mean) / (count + k) if count > 0 else mean
    for name in chosen:
        cells = df[name].tolist()
        df[name] = pd.Series([out_of_fold(name, _category_key(cell), learned[row]) if learned is not None and row in learned else encodings[name].get(_category_key(cell), overall) for row, cell in enumerate(cells)], index=df.index, dtype="float64")
    return df, ["Target encoded " + str(len(chosen)) + " columns (global mean: " + format(overall, ".4f") + ")"]

def _woe_encode(df, params, target_columns):
    # As the step in the browser: from the train rows, the log of how a category's share of the events (target 1) compares with its share of the non-events (target 0, and an
    # empty cell), each share smoothed by epsilon; a category not seen gets the overall weight of evidence.
    target = _target(params, target_columns)
    if not target or target not in df.columns:
        raise ValueError("woe-encode needs a target column selected in PrepFlow")
    fit = _train(df)
    eps = float(0.5 if params.get("epsilon") is None else params.get("epsilon"))
    chosen = _text_columns(df, params, leave=target)
    tries = [_js_number(v) for v in fit[target].tolist()]
    events, non_events = sum(1 for t in tries if t == 1), sum(1 for t in tries if t == 0)
    with np.errstate(all="ignore"):
        e, n = np.float64(events), np.float64(non_events)
        overall = float(np.log((e / (e + n) + eps) / (n / (e + n) + eps)))
        for name in chosen:
            groups = {}
            for cell, t in zip(fit[name].tolist(), tries):
                tally = groups.setdefault(_category_key(cell), [0, 0])
                if t == 1:
                    tally[0] += 1
                elif t == 0:
                    tally[1] += 1
            weights = {cat: float(np.log(((np.float64(ev) / e + eps) / (1 + eps)) / ((np.float64(ne) / n + eps) / (1 + eps)))) for cat, (ev, ne) in groups.items()}
            df[name] = pd.Series([weights.get(_category_key(cell), overall) for cell in df[name].tolist()], index=df.index, dtype="float64")
    return df, ["WoE encoded " + str(len(chosen)) + " columns"]

def _random_resample(frame, target, params, shrink):
    # Random under-sampling (shrink) and over-sampling as the steps in the browser do them, drawing from the browser's own stream so the same seed keeps the same rows: shrink
    # drops majority rows until the majority is the smallest class divided by the ratio; the other duplicates minority rows until the minority is the largest class times the ratio.
    ratio = float(1.0 if params.get("targetRatio") is None else params.get("targetRatio"))
    counts = {}
    values = frame[target].tolist()
    for value in values:
        if not _is_missing(value):
            counts[value] = counts.get(value, 0) + 1
    if not counts:
        return frame, ["No class values in " + str(target)]
    draw = _lcg(42 if params.get("randomSeed") is None else params.get("randomSeed"))
    if shrink:
        majority, majority_count = None, 0
        for value, count in counts.items():
            if count > majority_count:
                majority, majority_count = value, count
        size = _js_round(min(counts.values()) / ratio)
        if not size:
            return frame, ["random-undersample: no-op at inference"]
        major = [i for i, value in enumerate(values) if value == majority]
        others = [i for i, value in enumerate(values) if not value == majority]
        kept = sorted(_shuffle_in_place(major, draw)[:size] + others)
        return frame.iloc[kept].reset_index(drop=True), ["Removed " + str(len(frame) - len(kept)) + " majority-class (" + _js_string(majority) + ") rows"]
    minority, minority_count = None, float("inf")
    for value, count in counts.items():
        if count < minority_count:
            minority, minority_count = value, count
    size = _js_round(max(counts.values()) * ratio)
    if not size:
        return frame, ["random-oversample: no-op at inference"]
    minor = [i for i, value in enumerate(values) if value == minority]
    needed = size - len(minor)
    if needed <= 0:
        return frame, ["random-oversample: minority already at target ratio"]
    extra = [minor[int(math.floor(draw() * len(minor)))] for _ in range(needed)]
    return pd.concat([frame, frame.iloc[extra]], ignore_index=True), ["Duplicated " + str(needed) + " minority-class (" + _js_string(minority) + ") rows"]

def _apply_step(step_id, frames, params, target_columns):
    if not frames:
        raise ValueError("Step has no resolved input")
    df = frames[0].copy(deep=True)
    log = []

    if step_id == "rename-column":
        mapping = {item.get("oldName"): item.get("newName") for item in params.get("renames", [])}
        return df.rename(columns=mapping), ["Renamed " + str(len(mapping)) + " column(s)"]
    if step_id == "column-select":
        chosen = _columns(df, params)
        result = df[chosen] if params.get("action", "keep") == "keep" else df.drop(columns=chosen)
        return result, ["Selected columns"]
    if step_id == "reorder-columns":
        ordered = [name for name in params.get("orderedColumns", []) if name in df.columns]
        return df[ordered + [name for name in df.columns if name not in ordered]], ["Reordered columns"]
    if step_id == "cast-type":
        # Data type casting as the step does it (castType.ts) for numbers, whole numbers, true/false and text: text is trimmed and its commas taken out, an empty text is empty, a number that cannot be read
        # fails (empty, or the run stops with error), a whole number is the number cut at the point. Dates keep their old reading (not held to the step); the other types, keep_original and rules are not written here.
        specs = params.get("columns", {})
        if isinstance(specs, str):
            try:
                specs = json.loads(specs)
            except ValueError:
                specs = {}
        if not isinstance(specs, dict):
            specs = {}
        specs = {name: spec for name, spec in specs.items() if isinstance(spec, dict) and isinstance(spec.get("targetType"), str)}
        if params.get("rules"):
            raise NotImplementedError("Casting by a rule is not available in the Python runtime." + _BROWSER_RUNTIME)
        notes = []
        for name, spec in specs.items():
            if name not in df.columns:
                notes.append('Column "' + str(name) + '" not found')
                continue
            target = spec["targetType"]
            on_failure = spec.get("onFailure", "null")
            if target in ("datetime", "date"):
                df[name] = pd.to_datetime(df[name], errors="coerce")
                continue
            if target not in ("float64", "int64", "boolean", "string"):
                raise NotImplementedError("Casting to " + target + " is not available in the Python runtime." + _BROWSER_RUNTIME)
            failed = 0
            made = []
            for cell in df[name]:
                if _is_missing(cell):
                    made.append(None)
                    continue
                if target == "string":
                    if isinstance(cell, (float, np.floating)) and math.isfinite(cell) and not float(cell).is_integer() and abs(cell) < 1e-4:
                        raise NotImplementedError("A very small decimal as text is not written in the Python runtime." + _BROWSER_RUNTIME)
                    made.append(_js_string(cell))
                    continue
                if target == "boolean":
                    answer = _boolean_like(cell)
                else:
                    if isinstance(cell, str):
                        _ascii_only(cell, "A cast of text")
                        cleaned = cell.strip(_JS_SPACE).replace(",", "")
                        if cleaned == "":
                            made.append(None)
                            continue
                        number = _number_of_text(cleaned)
                    elif isinstance(cell, (bool, np.bool_, int, float, np.integer, np.floating)):
                        number = float(cell)
                    else:
                        raise NotImplementedError("A cast of a cell that is not text, a number or true/false is not written in the Python runtime." + _BROWSER_RUNTIME)
                    answer = None if math.isnan(number) else number
                    if answer is not None and target == "int64":
                        if not math.isfinite(answer) or abs(answer) >= 2 ** 63:
                            raise NotImplementedError("A whole number outside what 64 bits hold is not written in the Python runtime." + _BROWSER_RUNTIME)
                        answer = int(answer)
                if answer is None:
                    failed += 1
                    if on_failure == "keep_original":
                        raise NotImplementedError("Keeping the original value of a cell that fails a cast is not available in the Python runtime." + _BROWSER_RUNTIME)
                made.append(answer)
            if failed and on_failure == "error":
                raise ValueError('Cast of "' + str(name) + '" failed for ' + str(failed) + " value(s).")
            df[name] = pd.Series(made, index=df.index, dtype={"float64": "float64", "int64": "Int64", "boolean": "boolean", "string": "object"}[target])
            if failed:
                notes.append('"' + str(name) + '": ' + str(failed) + " values failed cast to " + target + " (-> null)")
        return df, notes or ["Casted " + str(len(specs)) + " column(s)"]
    if step_id == "split-column":
        name = params.get("column")
        mode = params.get("mode", "delimiter")
        names = params.get("resultColumnNames") or []
        occurrence = params.get("occurrence", "each")
        if mode == "regex":
            pieces = df[name].astype("string").str.extract(params.get("regex", ""), expand=True)
        elif mode == "everyN":
            size = max(int(params.get("size") or 0), 1)
            pieces = df[name].astype("string").str.findall("(?s).{1," + str(size) + "}").apply(lambda parts: pd.Series(parts if isinstance(parts, list) and parts else [None]))
        elif mode == "fixedPositions":
            raw_cuts = params.get("positions", [])
            if isinstance(raw_cuts, str):
                raw_cuts = re.findall(r"\d+", raw_cuts)
            cuts = [0] + sorted({int(value) for value in raw_cuts if int(value) > 0})
            pieces = pd.DataFrame({index: df[name].astype("string").str.slice(cuts[index], cuts[index + 1] if index + 1 < len(cuts) else None) for index in range(len(cuts))})
        elif occurrence in ("first", "last") and params.get("delimiter", ","):
            delimiter = params.get("delimiter", ",")
            pieces = df[name].astype("string").str.split(delimiter, n=1, expand=True) if occurrence == "first" else df[name].astype("string").str.rsplit(delimiter, n=1, expand=True)
        else:
            pieces = df[name].astype("string").str.split(params.get("delimiter", ","), expand=True)
        if params.get("into") == "rows":
            target = (names or [str(name) + "_piece"])[0]
            exploded = df.assign(**{target: pieces.apply(lambda row: [v for v in row.tolist() if v is not None and v is not pd.NA], axis=1)}).explode(target)
            return exploded.reset_index(drop=True), ["Split column " + str(name) + " into rows"]
        if names:
            pieces.columns = names[:pieces.shape[1]]
        else:
            pieces.columns = [str(name) + "_" + str(i + 1) for i in range(pieces.shape[1])]
        return pd.concat([df, pieces], axis=1), ["Split column " + str(name)]
    if step_id == "merge-columns":
        chosen = _columns(df, params)
        result_name = str(params.get("resultColumnName", "merged")).strip()
        separator = params.get("separator", " ")
        skip_empty = params.get("skipEmpty") is True
        def _merge_row(row):
            parts = [_cell_text(value) for value in row]
            return separator.join([part for part in parts if part != ""] if skip_empty else parts)
        merged = df[chosen].apply(_merge_row, axis=1) if len(df) else pd.Series([], dtype="object")
        if params.get("removeOriginal", False):
            df = df.drop(columns=[name for name in chosen if name != result_name])
        df[result_name] = merged
        return df, ["Merged " + str(len(chosen)) + " column(s)"]
    if step_id == "sanitize-column-names":
        style = params.get("style", "snake_case")
        def clean(name):
            if style == "camelCase":
                words = [word.lower() for word in _name_words(name, True)]
                return "".join(word if i == 0 else word[:1].upper() + word[1:] for i, word in enumerate(words))
            if style == "lowercase":
                return "_".join(word.lower() for word in _name_words(name, False))
            return "_".join(word.lower() for word in _name_words(name, True))
        taken, mapping = set(), {}
        for name in df.columns:
            base = clean(name) or "col"
            final, n = base, 2
            while final in taken:
                final = base + "_" + str(n)
                n += 1
            taken.add(final)
            mapping[name] = final
        return df.rename(columns=mapping), ["Sanitized column names"]
    if step_id == "hash-column":
        for name in _columns(df, params):
            df[name] = df[name].map(lambda value: None if pd.isna(value) else hashlib.sha256(str(value).encode()).hexdigest())
        return df, ["SHA-256 hashed selected columns"]
    if step_id == "format-column":
        name = params.get("column")
        return df, ["Applied display format metadata for " + str(name) + " (values unchanged)"]
    if step_id == "explode-to-rows":
        name = params.get("column")
        delimiter = params.get("delimiter") or ","
        trim = bool(params.get("trimWhitespace"))
        drop_empty = bool(params.get("dropEmpty"))
        def _pieces(value):
            # As the step in the browser: an empty cell is one empty piece, and so is a cell with nothing left once the empty pieces are dropped.
            if isinstance(value, list):
                return value
            if value is None or (not isinstance(value, str) and pd.isna(value)):
                return [""]
            parts = str(value).split(delimiter)
            if trim:
                parts = [part.strip() for part in parts]
            if drop_empty:
                parts = [part for part in parts if part != ""]
            return parts or [""]
        df[name] = df[name].map(_pieces)
        return df.explode(name, ignore_index=True), ["Exploded " + str(name)]
    if step_id == "melt":
        chosen = params.get("valueColumns") or []
        if not chosen and params.get("idColumns"):
            chosen = [name for name in df.columns if name not in params.get("idColumns")]  # nothing chosen to turn into rows: every other column
        values = [name for name in chosen if name in df.columns]
        ids = [name for name in (params.get("idColumns") or []) if name in df.columns and name not in values]
        if not values:
            return df, ["None of the chosen columns is in the table: nothing was melted."]
        var_name = (str(params.get("varName") or "variable").strip()) or "variable"
        value_name = (str(params.get("valueName") or "value").strip()) or "value"
        var_name = _free_name(var_name, set(ids))
        value_name = _free_name(value_name, set(ids) | {var_name})
        # One row per original row and chosen column, the rows of one original row together (pd.melt alone stacks column by column).
        tall = pd.melt(df.assign(__dlway_row=range(len(df))), id_vars=ids + ["__dlway_row"], value_vars=values, var_name=var_name, value_name=value_name)
        tall = tall.sort_values("__dlway_row", kind="stable").drop(columns="__dlway_row").reset_index(drop=True)
        return tall, ["Unpivoted columns"]
    if step_id == "pivot":
        # The step's own pivot for one row label, one header column and one value column: a column for each header (sorted as text, named "<header column>_<header>"), the rows in the order their label first appears,
        # a cell empty (or the fill) where no row has that label and header. More row labels or value columns, totals, a layout and a column for empty headers are the browser's.
        if params.get("extraIndexColumns") or params.get("extraValueColumns") or params.get("includeBlank") or params.get("grandTotals", "none") != "none" or params.get("layout", "flat") != "flat":
            raise NotImplementedError("Pivoting with more row labels or value columns, totals, a layout or a column for empty headers is not available in the Python runtime. Run this step in the Browser runtime instead.")
        index_name, header_name, value_name = params.get("indexColumn"), params.get("pivotColumn"), params.get("valueColumn")
        agg = params.get("aggFn", params.get("aggregation", "first"))
        for needed in (index_name, header_name, value_name):
            if needed not in df.columns:
                raise ValueError("Column " + str(needed) + " is no longer in the input")
        def missing(cell):
            return cell is None or cell is pd.NA or (isinstance(cell, float) and math.isnan(cell))
        def blank(cell):
            return missing(cell) or (isinstance(cell, str) and cell.strip() == "")
        def text_of(cell):
            if missing(cell):
                return ""
            if isinstance(cell, (bool, np.bool_)):
                return "true" if cell else "false"
            return _cell_text(cell) if not isinstance(cell, str) else cell
        def number_of(cell):
            if isinstance(cell, (bool, np.bool_)):
                return 1.0 if cell else 0.0
            if isinstance(cell, (int, float, np.integer, np.floating)):
                return float(cell) if math.isfinite(float(cell)) else None
            text = str(cell).replace(",", "").strip()
            if text == "":
                return 0.0
            if re.fullmatch(r"[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?", text):
                return float(text)
            for pattern, base in ((r"0[xX][0-9a-fA-F]+", 16), (r"0[bB][01]+", 2), (r"0[oO][0-7]+", 8)):
                if re.fullmatch(pattern, text):
                    return float(int(text[2:], base))
            return None
        header_cells = df[header_name].tolist()
        categories = sorted({text_of(cell) for cell in header_cells if not missing(cell)}, key=lambda text: text.encode("utf-16-be", "surrogatepass"))
        header_of = [text_of(cell) for cell in header_cells]
        order, labels, rows_of = [], {}, {}
        for position, cell in enumerate(df[index_name].tolist()):
            key = text_of(cell)
            if key not in rows_of:
                order.append(key)
                labels[key] = None if missing(cell) else cell
                rows_of[key] = []
            rows_of[key].append(position)
        value_cells = df[value_name].tolist()
        def summarise(rows):
            if not rows:
                return None
            cells = [value_cells[position] for position in rows]
            if agg == "first":
                return next((cell for cell in cells if not blank(cell)), None)
            if agg == "count":
                return sum(1 for cell in cells if not blank(cell))
            numbers = [number for number in (number_of(cell) for cell in cells if not blank(cell)) if number is not None]
            if not numbers:
                return None
            if agg == "min":
                return min(numbers)
            if agg == "max":
                return max(numbers)
            total = 0.0
            for number in numbers:
                total += number
            return total if agg == "sum" else total / len(numbers)
        fill_text = str(params.get("fillValue") or "").strip()
        fill_number = number_of(fill_text) if fill_text != "" else None
        fill = None if fill_text == "" else (int(fill_number) if fill_number is not None and fill_number.is_integer() else fill_number) if fill_number is not None else fill_text
        columns = {}
        label_series = pd.Series([labels[key] for key in order], dtype=df[index_name].dtype)
        for category in categories:
            cells = []
            for key in order:
                cell = summarise([position for position in rows_of[key] if header_of[position] == category])
                cells.append(fill if cell is None else cell)
            present = [cell for cell in cells if cell is not None]
            if present and all(isinstance(cell, (int, float)) and not isinstance(cell, bool) for cell in present):
                whole = agg == "count" or all(float(cell).is_integer() for cell in present)
                series = pd.Series(cells, dtype="Int64" if whole else "float64")
            elif present and all(isinstance(cell, bool) for cell in present):
                series = pd.Series(cells, dtype="boolean")
            elif not present:
                series = pd.Series(cells, dtype="float64")
            else:
                series = pd.Series(cells, dtype="object")
            columns[str(header_name) + "_" + category] = series
        result = pd.concat([label_series.rename(index_name)] + [series.rename(name) for name, series in columns.items()], axis=1)
        return result, ["Pivoted " + str(len(df)) + " rows → " + str(len(order)) + " rows, " + str(len(categories)) + " categories"]
    if step_id == "promote-header":
        index = int(params.get("rowIndex", 0))
        if index >= len(df):
            return df, ["There is no row " + str(index) + ": nothing was changed."]
        used, names = {}, []
        for value in df.iloc[index].tolist():
            base = _cell_text(value).strip() or "col"
            count = used.get(base, 0)
            names.append(base if count == 0 else base + "_" + str(count + 1))
            used[base] = count + 1
        # The row and the rows above it (a title, a note) are removed.
        result = df.iloc[index + 1:].reset_index(drop=True)
        result.columns = names
        result = result.apply(_numeric_if_all)
        return result, ["Promoted row to header"]
    if step_id == "schema-discovery":
        return df, ["Schema: " + json.dumps({name: str(dtype) for name, dtype in df.dtypes.items()})]

    if step_id == "trim-whitespace":
        mode = params.get("mode", "both")
        for name in _columns(df, params, kind="string"):
            values = df[name].astype("string").str.replace("\u00a0", " ", regex=False)
            df[name] = values.str.strip() if mode == "both" else values.str.lstrip() if mode == "left" else values.str.rstrip()
        return df, ["Trimmed whitespace"]
    if step_id == "normalize-case":
        mode = params.get("to", "lowercase")
        for name in _columns(df, params, kind="string"):
            values = df[name].astype("string")
            df[name] = values.str.lower() if mode == "lowercase" else values.str.upper() if mode == "uppercase" else values.str.title()
        return df, ["Normalized text case"]
    if step_id == "deduplicate-rows":
        subset = _columns(df, params) if params.get("columns") else None
        before = len(df)
        df = df.drop_duplicates(subset=subset, keep="first" if params.get("keepFirst", True) else "last").reset_index(drop=True)
        return df, ["Removed " + str(before - len(df)) + " duplicate row(s)"]
    if step_id == "drop-missing-rows":
        chosen = _columns(df, params)
        before = len(df)
        df = df.dropna(subset=chosen, how=params.get("how", "any")).reset_index(drop=True)
        return df, ["Removed " + str(before - len(df)) + " row(s) with missing values"]
    if step_id == "drop-empty-records":
        direction = params.get("direction", "both")
        threshold = float(params.get("threshold", 1))
        if direction in ("columns", "both") and len(df):
            keep = [name for name in df.columns if (df[name].map(_is_empty).sum() / len(df)) < threshold]
            df = df[keep]
        if direction in ("rows", "both") and len(df):
            width = max(len(df.columns), 1)
            empties = df.apply(lambda row: sum(1 for value in row if _is_empty(value)) / width, axis=1)
            df = df.loc[empties < threshold]
        return df.reset_index(drop=True), ["Dropped empty records"]
    if step_id == "drop-constant-columns":
        if len(df) < 2:
            return df, ["Fewer than 2 rows: nothing can vary, so nothing was dropped"]
        ignored = set(params.get("ignoreColumns", []))
        drop = [name for name in df.columns if name not in ignored and df[name].nunique(dropna=True) <= 1]
        return df.drop(columns=drop), ["Dropped " + str(len(drop)) + " constant column(s)"]
    if step_id == "impute-constant":
        chosen = _columns(df, params)
        df[chosen] = df[chosen].fillna(params.get("fillValue", "Unknown"))
        return df, ["Filled missing values with a constant"]
    if step_id == "impute-statistic":
        strategy = params.get("strategy", "mean")
        methods = params.get("columnStrategies")
        chosen = list(methods) if methods is not None else _columns(df, params)
        fit = _train(df)
        for name in chosen:
            method = methods[name] if methods is not None else strategy
            if name not in fit.columns:
                raise ValueError("Column " + name + " is no longer in the input")
            available = fit[name].dropna()
            if available.empty:
                continue
            # Completed graph steps use object dtype to preserve missing cells. Inspect
            # actual values so numeric imputation works after any upstream operation.
            numeric = all(isinstance(v, (int, float, np.integer, np.floating)) and not isinstance(v, (bool, np.bool_)) for v in available)
            if method != "mode" and not numeric:
                if methods is not None:
                    raise ValueError("Mean and median require a number column: " + name)
                continue
            if method == "mode":
                counts = available.value_counts(sort=False)
                most = counts.max()
                value = next(v for v in available if counts[v] == most)
            else:
                value = available.median() if method == "median" else available.mean()
            df[name] = df[name].fillna(value)
        return df, ["Statistic imputation complete"]
    if step_id == "keep-rows":
        part = params.get("part", "top")
        count = max(0, int(params.get("count", 10)))
        start = max(0, int(params.get("start", 0)))
        skip = max(0, int(params.get("skip", 1)))
        position = np.arange(len(df))
        if part == "top":
            chosen = position < count
        elif part == "bottom":
            chosen = position >= len(df) - count
        elif part == "range":
            chosen = (position >= start) & (position < start + count)
        else:
            period = count + skip
            chosen = (position >= start) & (((position - start) % period) < count) if count > 0 and period > 0 else position < 0
        keep = params.get("action", "keep") == "keep"
        return df.loc[chosen if keep else ~chosen].reset_index(drop=True), ["Kept or removed rows by position"]
    if step_id == "fill-forward-backward":
        chosen = _columns(df, params)
        limit = int(params.get("limit", 0)) or None
        direction = params.get("direction", "forward")
        if direction in ("forward", "both"):
            df[chosen] = df[chosen].ffill(limit=limit)
        if direction in ("backward", "both"):
            df[chosen] = df[chosen].bfill(limit=limit)
        return df, ["Filled values " + direction]
    if step_id == "interpolate-numeric":
        # The same as the step in the browser, not pandas' interpolate (which carries the first known value back, and fits a spline): each empty cell is filled from the 2 (linear) or
        # 3 (quadratic) known cells of its column nearest to it by row position (a tie goes to the earlier row); before the first known cell and after the last the line or curve is carried
        # on, or the cell stays empty when "edges" is "empty". Two points give (y0 * (x1 - i) + y1 * (i - x0)) / (x1 - x0), three the Lagrange sum, term by term.
        from bisect import bisect_left
        wanted = 3 if params.get("method") == "quadratic" else 2
        carry = params.get("edges") != "empty"
        for name in _columns(df, params, kind="numeric"):
            values = pd.to_numeric(df[name], errors="coerce").tolist()
            known = [j for j, v in enumerate(values) if not pd.isna(v)]
            if not known or len(known) == len(values):
                continue
            out = list(values)
            for i, v in enumerate(values):
                if not pd.isna(v) or (not carry and (i < known[0] or i > known[-1])):
                    continue
                at = bisect_left(known, i)
                near = sorted(sorted(known[max(0, at - wanted):at + wanted], key=lambda j: abs(j - i))[:wanted])
                if len(near) == 1:
                    out[i] = values[near[0]]
                elif len(near) == 2:
                    x0, x1 = near
                    out[i] = (values[x0] * (x1 - i) + values[x1] * (i - x0)) / (x1 - x0)
                else:
                    total = 0.0
                    for a in near:
                        term = values[a]
                        for b in near:
                            if b != a:
                                term *= (i - b) / (a - b)
                        total += term
                    out[i] = total
            df[name] = out
        return df, ["Interpolated numeric gaps"]
    if step_id == "winsorize":
        # The same as the step in the browser: the percentiles are fractions (0.05 is the 5th percentile), taken from the train rows' numbers; a number below the lower bound
        # becomes it, and of the others one above the upper bound becomes that.
        lower = float(0.05 if params.get("lowerPercentile") is None else params.get("lowerPercentile"))
        upper = float(0.95 if params.get("upperPercentile") is None else params.get("upperPercentile"))
        fit = _train(df)
        for name in _columns(df, params, kind="numeric"):
            learned = pd.to_numeric(fit[name], errors="coerce").dropna()
            if learned.empty:
                continue
            low, high = learned.quantile(lower), learned.quantile(upper)
            series = pd.to_numeric(df[name], errors="coerce")
            df[name] = series.mask(series < low, low).mask((series >= low) & (series > high), high)
        return df, ["Clipped numeric outliers"]
    if step_id == "percentile-flag":
        # Each row is named for how many of the column's percentile cut points (taken from the train rows) its number reaches, as the step in the browser does.
        name = params.get("column")
        if name not in df.columns:
            return df, ["Column " + str(name) + " not found"]
        asked = params.get("cutoffs")
        cutoffs = sorted(float(c) for c in (asked or [])) or [0.25, 0.75]
        given = [str(label) for label in (params.get("labels") or [])]
        if given and len(given) != len(asked if asked is not None else [0.25, 0.75]) + 1:
            raise ValueError("Need " + str(len(cutoffs) + 1) + " labels for " + str(len(cutoffs)) + " cutoff(s).")
        labels = given if len(given) == len(cutoffs) + 1 else ["bucket_" + str(i) for i in range(len(cutoffs) + 1)]
        output = str(params.get("outputColumn") or "").strip() or (str(name) + "_percentile_flag")
        learned = pd.to_numeric(_train(df)[name], errors="coerce").dropna()
        if learned.empty:
            return df, ["No numeric values found in " + str(name)]
        bounds = [learned.quantile(cut) for cut in cutoffs]
        def _bucket(value):
            if pd.isna(value):
                return None
            at = 0
            for bound in bounds:
                if value >= bound:
                    at += 1
                else:
                    break
            return labels[min(at, len(labels) - 1)]
        df[output] = pd.to_numeric(df[name], errors="coerce").map(_bucket)
        return df, ["Classified " + str(name) + " into " + str(len(labels)) + " bucket(s)"]
    if step_id == "outlier-treatment":
        # As the step in the browser: bounds learned from the train rows by z-score (the mean and the sample standard deviation), the interquartile range, or two percentiles;
        # the action takes the rows out, holds the numbers at the bounds, or adds a true/false column <name>_is_outlier (the default).
        method = params.get("method") or "z_score"
        kind = {"z_score": "zscore", "iqr": "iqr"}.get(method, "percentile")
        z, multiplier = params.get("zThreshold"), params.get("iqrMultiplier")
        threshold = float(3 if z is None else z) if kind == "zscore" else float(1.5 if multiplier is None else multiplier)
        low_pct = float(1 if params.get("winsorizeLowerPct") is None else params.get("winsorizeLowerPct"))
        high_pct = float(99 if params.get("winsorizeUpperPct") is None else params.get("winsorizeUpperPct"))
        bounds = _outlier_bounds(_train(df), _numeric_columns(df, params), kind, threshold, low_pct, high_pct, False)
        action = {"remove_rows": "remove", "cap_values": "cap"}.get(params.get("action") or "flag_only", "flag")
        df, log = _apply_outliers(df, bounds, action)
        return df, log
    if step_id == "outlier-flag":
        # As the step in the browser: z-score (on fewer than ten numbers from the median and the median absolute deviation) or interquartile range, learned from the train rows;
        # "flag" adds a true/false column <name>_is_outlier beside each column, "remove" drops the rows with an outlier in any column.
        method = "iqr" if params.get("method") == "iqr" else "zscore"
        bounds = _outlier_bounds(_train(df), _numeric_columns(df, params), method, float(3 if params.get("threshold") is None else params.get("threshold")), 0.0, 0.0, True)
        df, log = _apply_outliers(df, bounds, "remove" if params.get("mode") == "remove" else "flag")
        return df, log
    if step_id == "bin":
        # The same helper the Data Hub's pandas code uses (_dh_bin, from lib/dataHub/transform/codegen/pandasTools.ts): the bins, their labels and the new column's name are the browser's.
        method = params.get("method") or "size"
        if method == "supervised":
            raise NotImplementedError("Supervised binning (cut points chosen against a target) is not available in the Python runtime. Run this step in the Browser runtime instead.")
        if (method == "size" and not float(params.get("binSize") or 0) > 0) or (method != "size" and not float(params.get("bins") or 0) >= 2):
            return df, ["No bins set"]
        start = params.get("start")
        df = _dh_bin(df, method, float(params.get("bins") or 5), float(params.get("binSize") or 0), None if start in (None, "") else float(start), list(params.get("columns") or []), [str(label) for label in (params.get("labels") or [])], (params.get("returnType") or "label") == "label", params.get("labelStyle") or "numbered", params.get("outputMode") or "replace", "split" if method == "equidepth" and params.get("ties") == "split" else "together")
        return df, ["Binned numeric columns"]
    if step_id == "standardize-values":
        mappings = params.get("mappings", [])
        for mapping in mappings:
            sources = mapping.get("fromValues", [])
            for name in _columns(df, params):
                df[name] = df[name].replace(sources, mapping.get("toValue"))
        return df, ["Standardized values"]
    if step_id == "normalize-delimited-tokens":
        return _normalize_tokens(df, params)

    if step_id == "filter-rows":
        conditions = params.get("conditions", [])
        masks = [_filter_condition(df[item.get("column")], item) for item in conditions]
        if not masks:
            return df, ["No filters configured"]
        mask = masks[0]
        for item in masks[1:]:
            logic = str(params.get("match", params.get("logic", "all"))).lower()
            mask = (mask | item) if logic in ("any", "or") else (mask & item)
        if params.get("action") == "remove":
            mask = ~mask
        return df.loc[mask].reset_index(drop=True), ["Filtered rows"]
    if step_id == "sort-rows":
        specs = params.get("columns", [])
        for item in reversed(specs):
            df = _sort_one(df, item.get("column"), item.get("direction", "asc") != "desc")
        return df.reset_index(drop=True), ["Sorted rows"]
    if step_id == "derive-column":
        # The formula was translated into helper calls (lib/formula/pandas.ts) when this script was generated; a formula it could not translate says why.
        name = params.get("outputName", "derived")
        if not params.get("pandasExpression"):
            raise ValueError("Custom column " + str(name) + ": " + str(params.get("pandasError", "there is no formula")) + ". Run this step in the Browser runtime instead.")
        value = _f_finish(eval(params["pandasExpression"], dict(globals(), df=df)), df)
        df = df.drop(columns=[name], errors="ignore")
        df[name] = value
        return df, ["Derived column " + str(name)]
    if step_id == "aggregate-group-by" and params.get("keepAllRows"):
        group = params.get("groupByColumns", [])
        added = {}
        for item in params.get("aggregations", []):
            requested_fn = item.get("function", "avg")
            agg = _dh_aggregate(requested_fn, item.get("arg"))
            grouped = df.groupby(group, dropna=False)[item.get("column")] if group else df.groupby(lambda _i: 0)[item.get("column")]
            series = grouped.transform(agg)
            added[item.get("outputName")] = series
        df = df.drop(columns=[name for name in added if name in df.columns])
        for name, series in added.items():
            df[name] = series
        return df, ["Added each row's group result"]
    if step_id == "aggregate-group-by":
        group = params.get("groupByColumns", [])
        if not group:
            row = {}
            for item in params.get("aggregations", []):
                agg = _dh_aggregate(item.get("function", "avg"), item.get("arg"))
                column = df[item.get("column")]
                row[item.get("outputName")] = [column.agg(agg) if not callable(agg) else agg(column)]
            return pd.DataFrame(row), ["Aggregated the whole table"]
        result = df[group].drop_duplicates().set_index(group)
        for item in params.get("aggregations", []):
            agg = _dh_aggregate(item.get("function", "avg"), item.get("arg"))
            result[item.get("outputName")] = df.groupby(group, dropna=False)[item.get("column")].agg(agg)
        return result.reset_index(), ["Aggregated groups"]

    if step_id == "one-hot-encode":
        # As the step in the browser: each chosen column is replaced where it stands by a 0 / 1 column for each category (the train rows' categories as text, in the order JavaScript sorts
        # text; the first left out when asked); a category the train rows do not have is 0 in all of them, an empty cell is empty in all of them.
        fit = _train(df)
        first = 1 if params.get("dropFirst") else 0
        made = {}
        for name in _columns(df, params, kind="string"):
            categories = sorted({_js_text(v) for v in fit[name].dropna()}, key=lambda text: text.encode("utf-16-be"))
            texts = df[name].map(_js_text, na_action="ignore")
            if params.get("handleUnknown") == "error":
                present = texts.dropna()
                outside = present[~present.isin(categories)]
                if len(outside):
                    raise ValueError('Unknown category "' + str(outside.iloc[0]) + '" in column "' + str(name) + '"')
            made[name] = [(str(name) + "_" + category, texts.map(lambda value, category=category: None if pd.isna(value) else (1.0 if value == category else 0.0))) for category in categories[first:]]
        pieces = []
        for name in df.columns:
            if name in made:
                pieces.extend(pd.to_numeric(series).rename(label) for label, series in made[name])
            else:
                pieces.append(df[name])
        return pd.concat(pieces, axis=1), ["One-hot encoded columns"]
    if step_id == "ordinal-encode":
        # As the step in the browser: the train rows' categories (as text, in the order JavaScript sorts text: by UTF-16 code unit) or the order given, each its place; a category
        # the train rows do not have is the unknown value; an empty cell stays empty.
        fit = _train(df)
        unknown = -1 if params.get("unknownValue") is None else params.get("unknownValue")
        orders = params.get("ordered") if isinstance(params.get("ordered"), dict) else {}
        for name in _columns(df, params, kind="string"):
            given = orders.get(name)
            categories = [str(c) for c in given] if given else sorted({_js_text(v) for v in fit[name].dropna()}, key=lambda text: text.encode("utf-16-be"))
            places = {category: place for place, category in enumerate(categories)}
            df[name] = pd.to_numeric(df[name].map(lambda value: None if pd.isna(value) else places.get(_js_text(value), unknown)))
        return df, ["Ordinal encoded columns"]
    if step_id == "frequency-encode":
        # As the step in the browser: each category's count (or its share of the train rows, empty cells included), from the train rows; a category they do not have is 0.
        fit = _train(df)
        normalize = bool(params.get("normalize"))
        for name in _columns(df, params, kind="string"):
            counts = fit[name].map(_js_text, na_action="ignore").value_counts()
            frequencies = counts / float(max(len(fit), 1)) if normalize else counts.astype(float)
            mapped = df[name].map(_js_text, na_action="ignore").map(frequencies)
            df[name] = mapped.where(df[name].isna() | mapped.notna(), 0)
        return df, ["Frequency encoded columns"]
    if step_id == "rare-label-grouping":
        # As the step in the browser: a category is rare when its share of the train rows (empty cells counted in the total) or its count is below the threshold.
        threshold = float(params.get("threshold", .01))
        fit = _train(df)
        label = "Other" if params.get("replacementLabel") is None else params.get("replacementLabel")
        for name in _columns(df, params, kind="string"):
            counts = fit[name].map(_js_text, na_action="ignore").value_counts()
            shares = counts / float(max(len(fit), 1)) if params.get("thresholdType") == "fraction" else counts
            rare = set(shares[shares < threshold].index)
            df[name] = df[name].where(df[name].isna() | ~df[name].map(_js_text, na_action="ignore").isin(rare), label)
        return df, ["Grouped rare labels"]
    if step_id == "hashing-encode":
        # As the step in the browser: each text or true/false column becomes 2^numBits columns <name>_hash_0 ... (in its place), 1.0 in the bucket the text hashes to and 0.0 in the others,
        # all empty for an empty cell.
        width = int(2 ** int(8 if params.get("numBits") is None else params.get("numBits")))
        chosen = set(_text_columns(df, params))
        parts = []
        for name in df.columns:
            if name not in chosen:
                parts.append(df[[name]])
                continue
            bucket = df[name].map(lambda value: -1 if _is_missing(value) else _djb2_index(_js_string(value), width)).to_numpy()
            parts.append(pd.DataFrame({str(name) + "_hash_" + str(index): np.where(bucket < 0, np.nan, (bucket == index).astype(float)) for index in range(width)}, index=df.index))
        return (pd.concat(parts, axis=1) if parts else df), ["Hashing encoded " + str(len(chosen)) + " columns → " + str(width) + " bins each"]
    if step_id == "target-encode":
        return _target_encode(df, params, target_columns)
    if step_id == "woe-encode":
        return _woe_encode(df, params, target_columns)

    if step_id == "min-max-scaling":
        # As the step in the browser: the train rows' smallest and largest number map to the target range (0 to 1 unless given); a column with one value becomes the range's start.
        fit = _train(df)
        target_min = float(0 if params.get("targetMin") is None else params.get("targetMin"))
        target_max = float(1 if params.get("targetMax") is None else params.get("targetMax"))
        for name in _columns(df, params, kind="numeric"):
            learned = pd.to_numeric(fit[name], errors="coerce").dropna()
            if learned.empty:
                continue
            low, high = learned.min(), learned.max()
            series = pd.to_numeric(df[name], errors="coerce")
            df[name] = series.where(series.isna(), target_min) if high - low == 0 else ((series - low) / (high - low)) * (target_max - target_min) + target_min
        return df, ["Min-max scaled numeric columns"]
    if step_id == "z-score-standardization":
        # As the step in the browser: the train rows' mean and sample standard deviation (n - 1); a column that never changes has a spread of 1; with no centering or no scaling, 0 and 1.
        fit = _train(df)
        centre_on = True if params.get("withMean") is None else bool(params.get("withMean"))
        scale_on = True if params.get("withStd") is None else bool(params.get("withStd"))
        for name in _columns(df, params, kind="numeric"):
            learned = pd.to_numeric(fit[name], errors="coerce").dropna()
            if learned.empty:
                continue
            std = 0.0 if learned.nunique() <= 1 else float(learned.std())
            centre = float(learned.mean()) if centre_on else 0.0
            spread = (std if std else 1.0) if scale_on else 1.0
            df[name] = (pd.to_numeric(df[name], errors="coerce") - centre) / spread
        return df, ["Z-score standardized numeric columns"]
    if step_id == "pca":
        from sklearn.decomposition import PCA
        chosen = _columns(df, params, kind="numeric")
        count = min(int(params.get("nComponents", params.get("components", 2))), len(chosen))
        fit = _train(df)
        fill = fit[chosen].median()
        # The components are learned from the train rows and applied to every row.
        transformed = PCA(n_components=count, random_state=42).fit(fit[chosen].fillna(fill)).transform(df[chosen].fillna(fill))
        df = df.drop(columns=chosen)
        for index in range(count):
            df[params.get("outputPrefix", "pca") + "_" + str(index + 1)] = transformed[:, index]
        return df, ["PCA produced " + str(count) + " component(s)"]
    if step_id == "polynomial-features":
        # As the step in the browser: products of the chosen columns named a_x_b (pairs, then squares unless interactions only; degree 3 adds triples, then a_x_a_x_b and cubes),
        # the first maxFeatures of them, added after the columns the table has; an empty cell makes an empty product.
        from itertools import combinations
        asked = params.get("columns") or []
        names = [asked] if isinstance(asked, str) else list(asked)
        if not names:
            names = _numeric_columns(df, params)
        only = params.get("interactionOnly") is True
        pairs = [list(pair) for pair in combinations(names, 2)]
        if not only:
            pairs += [[name, name] for name in names]
        if int(params.get("degree") or 2) >= 3:
            pairs += [list(triple) for triple in combinations(names, 3)]
            if not only:
                for name in names:
                    pairs += [[name, name, other] for other in names if other != name] + [[name, name, name]]
        limit = int(200 if params.get("maxFeatures") is None else params.get("maxFeatures"))
        made = {}
        for pair in pairs[:limit]:
            if any(name not in df.columns for name in pair):
                continue
            product = None
            for name in pair:
                numbers = pd.to_numeric(df[name], errors="coerce").astype("float64")
                product = numbers if product is None else product * numbers
            made["_x_".join(pair)] = product
        result = pd.concat([df, pd.DataFrame(made, index=df.index)], axis=1) if made else df
        return result, ["Generated " + str(len(pairs[:limit])) + " polynomial/interaction features"]
    if step_id == "cluster-features":
        from sklearn.cluster import KMeans
        chosen = _columns(df, params, kind="numeric")
        model = KMeans(n_clusters=int(params.get("k", params.get("numClusters", 3))), n_init=10, random_state=int(params.get("randomSeed", 42)))
        df[params.get("outputColumn", "cluster")] = model.fit(_train(df)[chosen].fillna(0)).predict(df[chosen].fillna(0))
        return df, ["Added K-means cluster feature"]
    if step_id == "relational-features":
        left, right = params.get("leftColumn"), params.get("rightColumn")
        op = params.get("operation", "ratio")
        name = params.get("outputName", "relational_feature")
        if op == "difference": df[name] = df[left] - df[right]
        elif op == "sum": df[name] = df[left] + df[right]
        elif op == "product": df[name] = df[left] * df[right]
        else: df[name] = df[left] / df[right].replace(0, np.nan)
        return df, ["Created relational feature"]

    if step_id == "extract-date-parts":
        names = params.get("columns") or []
        if isinstance(names, str):
            names = [names]
        names = [name for name in names if name in df.columns]
        if not names:
            names = [name for name in df.columns if pd.api.types.is_datetime64_any_dtype(df[name])]
        components = params.get("components") or ["year", "month", "day"]
        for name in names:
            # Read as written: a time with no zone is that time everywhere, and a zone is only used to read the clock it names.
            values = pd.to_datetime(df[name], errors="coerce", format="mixed")
            if getattr(values.dt, "tz", None) is not None:
                values = values.dt.tz_localize(None)
            for part in components:
                if part == "weekday":
                    out = (values.dt.dayofweek + 1) % 7
                elif part == "quarter":
                    out = values.dt.quarter
                elif part == "is_weekend":
                    out = (values.dt.dayofweek >= 5).astype("Int64").where(values.notna())
                elif part == "unix_ms":
                    out = (values - pd.Timestamp("1970-01-01")) // pd.Timedelta(milliseconds=1)
                else:
                    out = getattr(values.dt, part)
                df[str(name) + "_" + part] = out.astype("Int64")
        if params.get("removeOriginal", False):
            df = df.drop(columns=names)
        return df, ["Extracted date parts"]
    if step_id == "fill-datetime":
        for name in _columns(df, params):
            values = pd.to_datetime(df[name], errors="coerce")
            df[name] = values.ffill().bfill() if params.get("method", "forward") == "both" else values.bfill() if params.get("method") == "backward" else values.ffill()
        return df, ["Filled datetime gaps"]
    if step_id == "lag-lead":
        periods = int(params.get("periods", 1))
        for name in _columns(df, params, kind="numeric"):
            df[str(name) + ("_lag_" if periods >= 0 else "_lead_") + str(abs(periods))] = df[name].shift(periods, fill_value=params.get("fillValue"))
        return df, ["Added lag/lead columns"]
    if step_id == "rolling-window":
        window = int(params.get("window", 3))
        fn = params.get("fn", "mean")
        least = float(params.get("minPeriods", 1))
        for name in _columns(df, params, kind="numeric"):
            # The window holds the last N numbers (an empty cell takes no place in it), and a row whose own cell is empty gets what the window held at that point: the step in the browser.
            valid = pd.to_numeric(df[name], errors="coerce").reset_index(drop=True).dropna()
            roll = valid.rolling(window, min_periods=1)
            counts = roll.count()
            if fn == "count":
                rolled = counts
            elif fn == "std":
                rolled = roll.std().where(counts > 1, 0.0)
            else:
                rolled = getattr(roll, fn)()
            rolled = rolled.where(counts >= least).reindex(range(len(df))).ffill()
            df[str(name) + "_rolling_" + str(window) + "_" + str(fn)] = rolled.to_numpy()
        return df, ["Added rolling window features"]

    if step_id == "regex-extract":
        name = params.get("column")
        result_name = (str(params.get("newColumnName") or "extracted").strip()) or "extracted"
        group = int(params.get("groupIndex", 1))
        flags = 0
        for letter, flag in (("i", re.IGNORECASE), ("m", re.MULTILINE), ("s", re.DOTALL)):
            if letter in str(params.get("flags") or ""):
                flags |= flag
        compiled = re.compile(params.get("pattern", r"(\w+)"), flags)
        def extract(value):
            if _is_empty(value):
                return None
            found = compiled.search(_cell_text(value))
            return found.group(group) if found else None
        extracted = df[name].map(extract)
        if params.get("removeOriginal", False) and name != result_name:
            df = df.drop(columns=[name])
        df[result_name] = extracted
        return df, ["Extracted regex matches"]
    if step_id == "tokenize":
        # Text Tokenization as the step does it (tokenize.ts): the words of a cell by JavaScript's white space, each as its place in the vocabulary of the table's words (whitespace), a djb2 hash (wordpiece-hashing) or its code point (character); padded with 0 or cut to the length; a cell with no text stays empty.
        name = params.get("column")
        scheme = str(params.get("scheme") or "whitespace")
        vocab = int(8192 if params.get("vocabSize") is None else params.get("vocabSize"))
        length = int(128 if params.get("sequenceLength") is None else params.get("sequenceLength"))
        result_name = "tokens" if params.get("newColumnName") is None else str(params.get("newColumnName"))
        def _token_words(value):
            return [word for word in _JS_SPLIT.split(value.lower()) if word]
        def _int32(number):
            number &= 0xFFFFFFFF
            return number - 0x100000000 if number >= 0x80000000 else number
        def _djb2(word):
            h = 5381
            units = word.encode("utf-16-le", "surrogatepass")
            for at in range(0, len(units), 2):
                h = _int32(_int32(h << 5) + h) ^ (units[at] | (units[at + 1] << 8))
            return h & 0xFFFFFFFF
        vocabulary = {}
        if scheme == "whitespace":
            seen = {}
            for value in _train(df)[name]:
                if isinstance(value, str):
                    for word in _token_words(value):
                        seen[word] = seen.get(word, 0) + 1
            for rank, (word, _) in enumerate(sorted(seen.items(), key=lambda item: -item[1])[: vocab - 1]):
                vocabulary[word] = rank + 1
        def _token_cell(value):
            if not isinstance(value, str):
                return None
            if scheme == "whitespace":
                ids = [vocabulary.get(word, 0) for word in _token_words(value)]
            elif scheme == "wordpiece-hashing":
                ids = [_djb2(word) % (vocab - 1) + 1 for word in _token_words(value)]
            else:
                ids = [ord(letter) % vocab for letter in value]
            return json.dumps((ids + [0] * length)[:length], separators=(",", ":"))
        tokens = df[name].map(_token_cell)
        if params.get("removeOriginal", False): df = df.drop(columns=[name])
        df[result_name] = tokens
        return df, ["Tokenized text"]
    if step_id == "remove-stopwords":
        return _remove_stopwords(df, params)
    if step_id == "stem":
        from nltk.stem import PorterStemmer
        stemmer = PorterStemmer()
        name = params.get("column")
        # Stemming as the step does it (stem.ts): the words of a cell (or the strings of a JSON list in it) by JavaScript's white space, the Porter or the simple suffix stripper, joined by spaces or written as a JSON list; an empty cell stays empty.
        simple = str(params.get("algorithm") or "porter") == "simple"
        listed = str(params.get("outputFormat") or "joined") == "array-json"
        def _simple_stem(word):
            w = word.lower()
            for ending, cut in (("ing", 3), ("tion", 4), ("sion", 4), ("ness", 4), ("ment", 4), ("ed", 2), ("er", 2), ("ly", 2)):
                if w.endswith(ending):
                    return w[:-cut] or w
            return w[:-1] if w.endswith("s") and len(w) > 3 and not w.endswith("ss") else w
        def _stem_cell(value):
            if not isinstance(value, str):
                return None if _is_null(value) else value
            try:
                words = json.loads(value) if value.startswith("[") else [word for word in _JS_SPLIT.split(value) if word]
                if not isinstance(words, list) or not all(isinstance(word, str) for word in words):
                    raise ValueError("not a list of words")
            except ValueError:
                words = [word for word in _JS_SPLIT.split(value) if word]
            stemmed = [_simple_stem(word) if simple else stemmer.stem(word) for word in words]
            return json.dumps(stemmed, separators=(",", ":"), ensure_ascii=False) if listed else " ".join(stemmed)
        df[name] = df[name].map(_stem_cell)
        return df, ["Stemmed text"]
    if step_id == "tfidf-vectorize":
        from sklearn.feature_extraction.text import TfidfVectorizer
        name = params.get("column")
        vectorizer = TfidfVectorizer(max_features=int(params.get("maxFeatures", 1000)), sublinear_tf=bool(params.get("sublinearTf", True)), min_df=float(params.get("minDocFreq", 0.0)), max_df=float(params.get("maxDocFreq", 1.0)))
        matrix = vectorizer.fit(_train(df)[name].fillna("").astype(str)).transform(df[name].fillna("").astype(str)).toarray()
        prefix = params.get("outputPrefix", "tfidf")
        generated = pd.DataFrame(matrix, columns=[str(prefix) + "_" + feature for feature in vectorizer.get_feature_names_out()], index=df.index)
        return pd.concat([df.drop(columns=[name]), generated], axis=1), ["Generated TF-IDF features"]
    if step_id == "sentence-embed":
        try:
            from sentence_transformers import SentenceTransformer
        except ImportError as error:
            raise RuntimeError("sentence-embed needs sentence-transformers; add it to requirements-remote.txt") from error
        name = params.get("column")
        model_id = str(params.get("modelId", "sentence-transformers/all-MiniLM-L6-v2")).replace("Xenova/", "sentence-transformers/")
        vectors = SentenceTransformer(model_id).encode(df[name].fillna("").astype(str).tolist(), batch_size=int(params.get("batchSize", 32)), normalize_embeddings=bool(params.get("normalize", True)))
        generated = pd.DataFrame(vectors, columns=["embedding_" + str(i) for i in range(vectors.shape[1])], index=df.index)
        return pd.concat([df, generated], axis=1), ["Generated sentence embeddings"]

    if step_id == "join":
        right = frames[1].copy(deep=True)
        return _join_frames(df, right, params)
    if step_id == "union":
        return pd.concat(frames, ignore_index=True, sort=False), ["Appended " + str(len(frames)) + " inputs"]
    if step_id == "as-of-join":
        right = frames[1].copy(deep=True)
        left_key, right_key = params.get("leftTimestampColumn"), params.get("rightTimestampColumn")
        df[left_key], right[right_key] = pd.to_datetime(df[left_key]), pd.to_datetime(right[right_key])
        return pd.merge_asof(df.sort_values(left_key), right.sort_values(right_key), left_on=left_key, right_on=right_key, direction=params.get("direction", "backward")), ["As-of joined inputs"]

    if step_id in ("random-oversample", "random-undersample"):
        # The browser's own samplers (not imbalanced-learn's): the class counts, the stream of random numbers and the rows kept or copied are the step's. A table that has been split
        # is resampled on its train rows only; the validation and test rows follow as they were.
        target = _target(params, target_columns)
        if not target or target not in df.columns:
            raise ValueError(step_id + " needs a target column selected in PrepFlow")
        keep = _train_mask(df)
        train_rows = (df[keep] if keep is not None else df).reset_index(drop=True)
        result, log = _random_resample(train_rows, target, params, step_id == "random-undersample")
        if keep is not None:
            result = pd.concat([result, df[~keep][list(result.columns)]], ignore_index=True)
            log = ["Resampled the " + str(len(train_rows)) + " train rows (of " + str(len(df)) + "); the validation and test rows are left as they are"] + log
        return result, log
    if step_id in ("smote", "smote-enn", "smote-tomek", "near-miss"):
        from imblearn.combine import SMOTEENN, SMOTETomek
        from imblearn.over_sampling import SMOTE
        from imblearn.under_sampling import NearMiss
        target = _target(params, target_columns)
        if not target or target not in df.columns:
            raise ValueError(step_id + " needs a target column selected in PrepFlow")
        feature_names = [name for name in df.select_dtypes(include=["number"]).columns if name != target]
        # A table that has been split is resampled on its train rows only; the validation and test rows are left as they were and follow the new train rows.
        keep = _train_mask(df)
        rest = df[~keep] if keep is not None else None
        original = df
        df = df[keep] if keep is not None else df
        X, y = df[feature_names].fillna(0), df[target]
        seed = int(params.get("randomSeed", 42))
        samplers = {
            "smote": SMOTE(k_neighbors=int(params.get("k", 5)), random_state=seed),
            "smote-enn": SMOTEENN(random_state=seed),
            "smote-tomek": SMOTETomek(random_state=seed),
            "near-miss": NearMiss(version=int(params.get("version", 1)), n_neighbors=int(params.get("n", 3))),
        }
        Xr, yr = samplers[step_id].fit_resample(X, y)
        result = pd.DataFrame(Xr, columns=feature_names)
        result[target] = np.asarray(yr)
        if rest is not None:
            result["split"] = "train"
            result = pd.concat([result, rest[[name for name in result.columns if name in rest.columns]]], ignore_index=True)
            return result, [step_id + " resampled the " + str(len(df)) + " train rows (of " + str(len(original)) + ") → " + str(int((result["split"] == "train").sum())) + "; the validation and test rows are unchanged"]
        return result, [step_id + " resampled " + str(len(df)) + " → " + str(len(result)) + " rows"]
    if step_id == "split-dataset":
        # As the step in the browser: rows are dealt to train, val and test from the browser's own stream (the same seed gives the same rows); stratified deals each class on its own.
        train = float(.7 if params.get("trainFraction") is None else params.get("trainFraction"))
        val = float(.15 if params.get("valFraction") is None else params.get("valFraction"))
        draw = _lcg(42 if params.get("randomSeed") is None else params.get("randomSeed"))
        labels = np.full(len(df), "test", dtype=object)
        mode = params.get("splitMode") or "random"
        if mode == "stratified":
            target = _target(params, target_columns)
            if not target or target not in df.columns:
                raise ValueError("Stratified split needs a target column selected in PrepFlow")
            classes = {}
            for position, value in enumerate(df[target].tolist()):
                classes.setdefault(None if _is_missing(value) else value, []).append(position)
            for indices in classes.values():
                _shuffle_in_place(indices, draw)
                train_end = _js_round(len(indices) * train)
                val_end = train_end + _js_round(len(indices) * val)
                labels[indices[:train_end]] = "train"
                labels[indices[train_end:val_end]] = "val"
        else:
            indices = list(range(len(df)))
            if mode != "sequential":
                _shuffle_in_place(indices, draw)
            train_end = _js_round(len(df) * train)
            val_end = train_end + _js_round(len(df) * val)
            labels[indices[:train_end]] = "train"
            labels[indices[train_end:val_end]] = "val"
        if not (labels == "train").any():
            return df, ["split-dataset: no-op at inference"]
        df["split"] = labels
        return df, ["Split: train=" + str(int((labels == "train").sum())) + ", val=" + str(int((labels == "val").sum())) + ", test=" + str(int((labels == "test").sum()))]

    if step_id == "assert-not-null":
        wanted = params.get("columns") or []
        if isinstance(wanted, str):
            wanted = [wanted]
        missing = [name for name in wanted if name not in df.columns]
        chosen = _columns(df, params)
        failures = sum(int(df[name].map(_is_empty).sum()) for name in chosen)
        if (failures or missing) and params.get("failureMode", "warn") == "error": raise ValueError("Not-null assertion failed")
        return df, ["Not-null assertion: " + ("passed" if not (failures or missing) else str(failures) + " empty cell(s)" + (", missing column(s) " + ", ".join(missing) if missing else ""))]
    if step_id == "assert-unique":
        wanted = params.get("columns") or []
        if isinstance(wanted, str):
            wanted = [wanted]
        missing = [name for name in wanted if name not in df.columns]
        if missing: raise ValueError("Unique assertion failed: no column " + ", ".join(missing))
        chosen = _columns(df, params)
        failures = 0
        if params.get("compoundKey", False):
            # A row with an empty part is not a repeat of anything.
            rows = df[chosen][~df[chosen].apply(lambda row: any(_is_empty(value) for value in row), axis=1)] if len(df) else df[chosen]
            failures = int(rows.duplicated().sum())
        else:
            for name in chosen:
                failures += int(df[name][~df[name].map(_is_empty)].duplicated().sum())
        if failures: raise ValueError("Unique assertion failed: " + str(failures) + " repeated value(s)")
        return df, ["Unique assertion passed"]
    if step_id == "assert-range":
        wanted = params.get("columns") or []
        if isinstance(wanted, str):
            wanted = [wanted]
        missing = [name for name in wanted if name not in df.columns]
        if missing: raise ValueError("Range assertion failed: no column " + ", ".join(missing))
        chosen = _columns(df, params, kind="numeric")
        inclusive = params.get("inclusive", True) is not False
        low = params.get("min")
        high = params.get("max")
        for name in chosen:
            if not pd.api.types.is_numeric_dtype(df[name]): raise ValueError("Range assertion failed: " + name + " is not numbers")
            values = df[name].dropna()
            if low is not None and ((values < float(low)).any() if inclusive else (values <= float(low)).any()): raise ValueError("Range assertion failed for " + name)
            if high is not None and ((values > float(high)).any() if inclusive else (values >= float(high)).any()): raise ValueError("Range assertion failed for " + name)
        return df, ["Range assertion passed"]
    if step_id == "drift-detection":
        return df, ["Drift baseline profiled on remote kernel"]
    if step_id == "data-valuation":
        target = _target(params, target_columns)
        numeric = [name for name in df.select_dtypes(include=["number"]).columns if name != target]
        df[params.get("outputColumn", "data_value")] = df[numeric].notna().mean(axis=1) if numeric else 1.0
        return df, ["Added data-value score"]
    if step_id == "label-noise-diagnostics":
        label = params.get("labelColumn")
        probabilities = params.get("probabilityColumns", [])
        if label and probabilities:
            predicted = np.asarray(probabilities)[df[probabilities].to_numpy().argmax(axis=1)]
            df["label_noise_flag"] = predicted.astype(str) != df[label].astype(str)
        return df, ["Added label-noise diagnostics"]

    if step_id == "url-parse":
        # The step's own columns: "<column>_<part>" for each part asked for (hostname, pathname, protocol, port, search, hash, origin, or "param:<key>" for a query value). Web addresses are read the way a browser reads the
        # plain forms (the scheme and host in lower case, "/" for an empty path, no port when it is the scheme's own); addresses that need rewriting (dot segments, percent codes, IP shorthand, other alphabets) are the browser's.
        name = params.get("column")
        extract = params.get("extract") or ["hostname"]
        defaults = {"http": "80", "https": "443", "ftp": "21", "ws": "80", "wss": "443"}
        def read_url(text):
            # a browser drops the control characters and spaces around an address, and the tabs and line breaks inside it
            text = text.strip("\x00\x01\x02\x03\x04\x05\x06\x07\x08\t\n\x0b\x0c\r\x0e\x0f\x10\x11\x12\x13\x14\x15\x16\x17\x18\x19\x1a\x1b\x1c\x1d\x1e\x1f ")
            text = text.replace("\t", "").replace("\n", "").replace("\r", "")
            found = re.match(r"([A-Za-z][A-Za-z0-9+.-]*):(.*)$", text, re.S)
            if not found:
                raise ValueError("no scheme")
            scheme, rest = found.group(1).lower(), found.group(2)
            special = scheme in defaults
            query, fragment = "", ""
            if "#" in rest:
                rest, fragment = rest.split("#", 1)
            if "?" in rest:
                rest, query = rest.split("?", 1)
            host, port, path = "", "", rest
            if special:
                authority, slash, tail = re.sub(r"^[/\\]*", "", rest).partition("/")
                path = slash + tail
                host, _, port = authority.rsplit("@", 1)[-1].partition(":")
                host = host.lower()
                if host == "":
                    raise ValueError("no host")
                if port == defaults[scheme]:
                    port = ""
                if path == "":
                    path = "/"
            elif rest.startswith("//"):
                authority, slash, tail = rest[2:].partition("/")
                host, _, port = authority.rsplit("@", 1)[-1].partition(":")
                path = slash + tail
            origin = scheme + "://" + host + (":" + port if port else "") if special else "null"
            return {"scheme": scheme, "host": host, "port": port, "path": path, "query": query, "fragment": fragment, "origin": origin}
        def part_of(url, key):
            if key.startswith("param:"):
                wanted = key[6:]
                return next((value for field, value in parse_qsl(url["query"], keep_blank_values=True) if field == wanted), None)
            if key == "hostname":
                return url["host"] or None
            if key == "pathname":
                return url["path"] or None
            if key == "protocol":
                return url["scheme"] or None
            if key == "port":
                return url["port"] or None
            if key == "search":
                return "?" + url["query"] if url["query"] else None
            if key == "hash":
                return "#" + url["fragment"] if url["fragment"] else None
            if key == "origin":
                return url["origin"] or None
            return None
        found = {key: [] for key in extract}
        errors = 0
        for cell in df[name].tolist():
            url = None
            if not (cell is None or cell is pd.NA or (isinstance(cell, float) and math.isnan(cell))):
                try:
                    url = read_url(str(cell))
                except ValueError:
                    errors += 1
            for key in extract:
                found[key].append(part_of(url, key) if url else None)
        stem = re.sub(r"[^a-z0-9_]", "_", str(name), flags=re.I)
        for key in extract:
            df[stem + "_" + key.replace(":", "_", 1)] = pd.Series(found[key], index=df.index, dtype="object")
        return df, ["url-parse: extracted [" + ", ".join(extract) + "]; " + str(errors) + " parse errors"]
    if step_id == "ip-convert":
        # IP address conversion as the step does it (ipConvert.ts): a dotted address to a whole number (to-int) or a whole number to a dotted address (any other direction), in the same column
        # or in a new one; a cell the step cannot read becomes empty and is counted. An empty cell stays empty.
        name = params.get("column")
        if name not in df.columns:
            return df, ['Column "' + str(name) + '" not found']
        direction = params.get("direction")
        direction = "to-int" if direction is None else str(direction)
        fresh = params.get("newColumnName")
        fresh = fresh if isinstance(fresh, str) and fresh != "" else None
        if fresh is not None and fresh in df.columns:
            raise NotImplementedError("A new column named like a column the table has is not written in the Python runtime." + _BROWSER_RUNTIME)
        failures = 0
        converted = []
        for cell in df[name]:
            if _is_missing(cell):
                converted.append(None)
                continue
            found = _ip_to_int(_js_string(cell)) if direction == "to-int" else _int_to_ip(cell)
            failures += found is None
            converted.append(found)
        df[fresh if fresh is not None else name] = pd.Series(converted, index=df.index, dtype="float64" if direction == "to-int" else "object")
        return df, ["ip-convert (" + direction + "): " + str(failures) + " parse failures -> null"]
    if step_id == "phonetic-fingerprint":
        # Phonetic fingerprinting as the step does it (phoneticFingerprint.ts): a Soundex column beside each text column (add-column), or the spellings that share a code turned into the commonest of them (cluster).
        mode = str(params.get("mode") or "add-column")
        chosen = params.get("columns") or []
        chosen = [chosen] if isinstance(chosen, str) else list(chosen)
        targets = [name for name in df.columns if (name in chosen if chosen else True) and (df[name].dtype == object or pd.api.types.is_string_dtype(df[name]))]
        added = {}
        for name in targets:
            if mode == "add-column":
                added[str(name) + "_soundex"] = df[name].map(lambda value: None if _is_null(value) else _soundex(value))
                continue
            counts, groups = {}, {}
            for value in _train(df)[name]:
                if _is_null(value):
                    continue
                text = str(value)
                counts[text] = counts.get(text, 0) + 1
                groups.setdefault(_soundex(text), []).append(text)
            canonical = {}
            for group in groups.values():
                if len(group) <= 1:
                    continue
                best = group[0]
                for member in group[1:]:
                    best = best if counts[best] >= counts[member] else member
                canonical.update({member: best for member in group if member != best})
            if canonical:
                df[name] = df[name].map(lambda value, canonical=canonical: value if _is_null(value) else canonical.get(str(value), value))
        for name, codes in added.items():
            df[name] = codes
        return df, ["Generated phonetic fingerprints"]
    if step_id == "fuzzy-cluster":
        from rapidfuzz import process
        threshold = int(params.get("threshold", 2))
        for name in _columns(df, params, kind="string"):
            canonical = []
            def cluster(value):
                text = str(value)
                match = process.extractOne(text, canonical, score_cutoff=max(0, 100 - threshold * 10)) if canonical else None
                if match: return match[0]
                canonical.append(text); return text
            df[name] = df[name].map(cluster)
        return df, ["Fuzzy-clustered strings"]
    if step_id == "resample-waveform":
        from scipy.signal import resample_poly
        name = params.get("column")
        source, target = int(params.get("sourceSampleRate", 44100)), int(params.get("targetSampleRate", 16000))
        df[name] = df[name].map(lambda value: json.dumps(resample_poly(np.asarray(json.loads(value) if isinstance(value, str) else value, dtype=float), target, source).tolist()))
        return df, ["Resampled waveforms"]
    if step_id == "mel-spectrogram":
        from scipy.signal import spectrogram
        name = params.get("column")
        rate = int(params.get("sampleRate", 16000))
        frame = int(params.get("frameLength", 512))
        hop = int(params.get("hopLength", 160))
        def spec(value):
            samples = np.asarray(json.loads(value) if isinstance(value, str) else value, dtype=float)
            _, _, power = spectrogram(samples, fs=rate, nperseg=frame, noverlap=max(0, frame - hop), mode="magnitude")
            return json.dumps(np.log(power + 1e-6).tolist() if params.get("logScale", True) else power.tolist())
        df[name] = df[name].map(spec)
        return df, ["Generated spectrograms"]

    if step_id == "custom-code":
        if params.get("language", "python") != "python":
            raise ValueError("Remote PrepFlow only executes Python custom-code steps; choose Browser runtime for JavaScript custom code")
        scope = {"df": df, "pd": pd, "np": np}
        exec(params.get("code", ""), scope, scope)
        result = scope.get("df", df)
        if not isinstance(result, pd.DataFrame): result = pd.DataFrame(result)
        return result, ["Executed custom Python"]

    if step_id.startswith("signal-"):
        return _signal_step(step_id, df, params)

    if step_id in CUSTOM_STEPS:
        return _custom_step(step_id, frames, params)

    raise NotImplementedError("Remote Python support is not implemented for PrepFlow transform: " + step_id)
` +
  FORMULA_PYTHON_RUNTIME +
  FORMULA_PYTHON_DATES +
  FORMULA_PYTHON_TEXT +
  FORMULA_PYTHON_ROWS +
  SIGNAL_PYTHON_RUNTIME +
  CUSTOM_STEP_PYTHON_RUNTIME +
  TEXT_STEP_PYTHON_RUNTIME +
  "\n" +
  COMMON_HELPERS +
  "\n\n" +
  TOOL_HELPERS.bin;

export interface GeneratedPrepFlowPython {
  code: string;
  /** In-memory rows injected only for an immediate run; never written into the project file. */
  executionPreamble: string;
  filename: "generated/prepflow.py";
  requirements: string;
  requirementsFilename: "requirements-remote.txt";
  unsupportedTransformIds: string[];
}

/** The params a step carries in the generated script's plan: a Custom column's formula is translated here, once, into the helper calls the runtime defines (lib/formula/pandas.ts). */
export function planParams(
  transformId: string,
  params: Record<string, unknown>,
): Record<string, unknown> {
  if (transformId !== "derive-column") return params;
  const translated = formulaToPandas(
    String(
      params.formulaExpression ?? params.expression ?? params.formula ?? "",
    ),
  );
  return translated.ok
    ? { ...params, pandasExpression: translated.expression }
    : { ...params, pandasError: translated.reason };
}

export function generatePrepFlowPython(
  nodes: PrepFlowNode[],
  edges: Edge[],
  nodeResults: Record<string, NodeResult>,
  targetColumns: string[] = [],
): GeneratedPrepFlowPython {
  const order = topologicalSort(nodes, edges);
  const steps = order.filter((node) => node.data.kind === "step");
  const unsupportedTransformIds = [
    ...new Set(
      steps
        .filter((node) => node.data.kind === "step" && node.data.enabled)
        .map((node) => (node.data.kind === "step" ? node.data.transformId : ""))
        .filter((id) => REMOTE_UNSUPPORTED.has(id)),
    ),
  ];
  // The steps a person wrote are written into the script as they are: Python ones run there; a JavaScript one cannot, and is named as unsupported.
  const customSteps: Record<string, NonNullable<ReturnType<typeof getTransform>>["customStep"]> = {};
  for (const node of steps) {
    if (node.data.kind !== "step" || !node.data.enabled) continue;
    const custom = getTransform(node.data.transformId)?.customStep;
    if (!custom) continue;
    if (custom.language === "python") customSteps[node.data.transformId] = custom;
    else if (!unsupportedTransformIds.includes(node.data.transformId)) unsupportedTransformIds.push(node.data.transformId);
  }
  const usesSentenceEmbeddings = steps.some(
    (node) =>
      node.data.kind === "step" && node.data.transformId === "sentence-embed",
  );
  const packages = usesSentenceEmbeddings
    ? [...CORE_REQUIREMENTS, "sentence-transformers>=3.0"]
    : CORE_REQUIREMENTS;
  const sourceRows: Record<string, Record<string, unknown>[]> = {};
  for (const node of order) {
    if (node.data.kind !== "source") continue;
    const result = nodeResults[node.id];
    if (result?.status === "ok") sourceRows[node.id] = dfToRecords(result.df);
  }
  const stepPlan = steps.map((node) => {
    const transformId = node.data.kind === "step" ? node.data.transformId : "";
    const params: Record<string, unknown> =
      node.data.kind === "step" ? node.data.params : {};
    return {
      id: node.id,
      transformId,
      enabled: node.data.kind === "step" && node.data.enabled,
      params: planParams(transformId, params),
      inputs: inputNodeIdsInOrder(edges, node.id),
    };
  });
  const code = [
    "# Generated by DLWAY PrepFlow. Remote Python / pandas target",
    "# The graph is lowered directly to Python; no JavaScript source is translated.",
    "# Browser-only media transforms are intentionally rejected because OPFS/archive:// files",
    "# do not exist in a hosted kernel's filesystem.",
    packageBootstrap(packages),
    PYTHON_RUNTIME.trim(),
    "",
    "if 'DLWAY_SOURCE_ROWS' not in globals():",
    "    import os as _dlway_os",
    "    _dlway_source_path = _dlway_os.environ.get('DLWAY_PREPFLOW_INPUT', '').strip()",
    "    if not _dlway_source_path:",
    "        raise ValueError('No PrepFlow inputs were supplied. Run inside DLWAY or set DLWAY_PREPFLOW_INPUT to a JSON source-node map.')",
    "    with open(_dlway_source_path, 'r', encoding='utf-8') as _dlway_source_file:",
    "        DLWAY_SOURCE_ROWS = json.load(_dlway_source_file)",
    "SOURCE_ROWS = DLWAY_SOURCE_ROWS",
    `STEP_PLAN = json.loads(${JSON.stringify(JSON.stringify(stepPlan))})`,
    `TARGET_COLUMNS = ${JSON.stringify(targetColumns)}`,
    `CUSTOM_STEPS = json.loads(${JSON.stringify(JSON.stringify(customSteps))})`,
    "results = {node_id: pd.DataFrame(rows) for node_id, rows in SOURCE_ROWS.items()}",
    "payload = {}",
    "for step in STEP_PLAN:",
    "    missing = [node_id for node_id in step['inputs'] if node_id not in results]",
    "    if missing:",
    "        raise ValueError('Unresolved input(s) for ' + step['id'] + ': ' + ', '.join(missing))",
    "    if not step.get('enabled', True):",
    "        frame, diagnostics = results[step['inputs'][0]], ['Step disabled; the first input passes through unchanged.']",
    "    else:",
    "        frame, diagnostics = _apply_step(step['transformId'], [results[node_id] for node_id in step['inputs']], step['params'], TARGET_COLUMNS)",
    "    frame = frame.astype(object).where(pd.notna(frame), None)",
    "    results[step['id']] = frame",
    "    payload[step['id']] = {'records': frame.to_dict(orient='records'), 'log': diagnostics}",
    "    print('✓ ' + step['transformId'] + ': ' + str(len(frame)) + ' row(s)')",
    `print(${JSON.stringify(PREPFLOW_REMOTE_RESULT_MARKER)} + base64.b64encode(json.dumps(payload, default=str).encode('utf-8')).decode('ascii'))`,
  ].join("\n");
  return {
    code,
    executionPreamble: [
      "import json as __dlway_input_json",
      `DLWAY_SOURCE_ROWS = __dlway_input_json.loads(${JSON.stringify(JSON.stringify(sourceRows))})`,
    ].join("\n"),
    filename: "generated/prepflow.py",
    requirements: packages.join("\n") + "\n",
    requirementsFilename: "requirements-remote.txt",
    unsupportedTransformIds,
  };
}
