#!/usr/bin/env python3
"""Parity of pandas for PrepFlow / Transform steps (docs/mvs/decisions.md D-28): the Data Hub's generated pandas code and PrepFlow's Python runtime
run on the fixture table, and their rows are held to the JavaScript step's (the `expected` of scripts/parity/prep-sql.mjs, which writes the file this reads).

    python scripts/parity/prep-pandas.py      (any Python with pandas and numpy; the project's environment, say)
"""
import json
import math
import os
import sys
import tempfile

import numpy as np
import pandas as pd

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
FIXTURE = "fixture.csv"
data = json.load(open(os.path.join(ROOT, "src-tauri", "tests", "fixtures", "prep_pandas_cases.json"), encoding="utf-8"))


def cell(v):
    if v is None or v is pd.NaT or (isinstance(v, float) and math.isnan(v)):
        return None
    try:
        if pd.isna(v):
            return None
    except (TypeError, ValueError):
        pass
    if isinstance(v, (bool, np.bool_)):
        return "true" if v else "false"
    if isinstance(v, (np.integer,)):
        return str(int(v))
    if isinstance(v, (np.floating, float)):
        return str(float(v))
    return str(v)


def rows_of(frame):
    return {"columns": [str(c) for c in frame.columns], "rows": [[cell(v) for v in row] for row in frame.itertuples(index=False, name=None)]}


def same(a, b):
    if a is None or b is None:
        return a is b
    try:
        x, y = float(a), float(b)
        if a.strip() != "" and b.strip() != "" and math.isfinite(x) and math.isfinite(y):
            return abs(x - y) <= 1e-9 * max(1.0, abs(x), abs(y))
    except ValueError:
        pass
    return a == b


def compare(expected, actual, ordered):
    if expected["columns"] != actual["columns"]:
        return f"columns {actual['columns']} != {expected['columns']}"
    if len(expected["rows"]) != len(actual["rows"]):
        return f"{len(actual['rows'])} rows != {len(expected['rows'])}"
    key = lambda row: json.dumps(row)
    a = expected["rows"] if ordered else sorted(expected["rows"], key=key)
    b = actual["rows"] if ordered else sorted(actual["rows"], key=key)
    for r, (x, y) in enumerate(zip(a, b)):
        for c, (p, q) in enumerate(zip(x, y)):
            if not same(p, q):
                return f"row {r} {expected['columns'][c]}: {q!r} != {p!r}"
    return None


work = tempfile.mkdtemp(prefix="dlway-pandas-parity-")
open(os.path.join(work, FIXTURE), "w", encoding="utf-8", newline="").write(data["fixtureCsv"])
for file, csv in data.get("fixtures", {}).items():  # the other tables a case can name (scripts/parity/prep-sql-cases.mjs, `fixture`)
    open(os.path.join(work, file), "w", encoding="utf-8", newline="").write(csv)
os.chdir(work)
runtime = {}
exec(compile(data["runtime"], "prepflow-runtime", "exec"), runtime)

# The steps whose Python was brought to the step's own table (D-56: Stemming, Regex extraction, Text Tokenization, Phonetic fingerprinting; D-57: IP address conversion, Data type casting): one that stops on a case is a difference, not a skipped step.
STRICT = {"stem", "regex-extract", "tokenize", "phonetic-fingerprint", "ip-convert", "cast-type"}
problems, ran, stopped = [], {"Data Hub code": 0, "PrepFlow runtime": 0}, []
for case in data["cases"]:
    if case["code"]:
        scope = {}
        try:
            exec(compile(case["code"], case["name"], "exec"), scope)
            diff = compare(case["expected"], rows_of(scope["df"]), case["ordered"])
        except Exception as error:  # noqa: BLE001
            diff = f"it failed: {type(error).__name__}: {error}"
        ran["Data Hub code"] += 1
        if diff:
            problems.append(f"{case['name']}: the Data Hub's pandas code differs from JavaScript: {diff}")
    if case.get("runtime") is False:
        continue  # a case that PrepFlow's Python runtime is known to write another way (marked `prepflowPython: false` in prep-sql-cases.mjs, with the reason)
    try:
        frame, _ = runtime["_apply_step"](case["step"], [pd.read_csv(case.get("fixture", FIXTURE))], case["params"], [])
        diff = compare(case["expected"], rows_of(frame), case["ordered"])
        ran["PrepFlow runtime"] += 1
        if diff:
            problems.append(f"{case['name']}: PrepFlow's Python differs from JavaScript: {diff}")
    except NotImplementedError:
        pass  # a setting the runtime says the Browser runtime must run
    except Exception as error:  # noqa: BLE001
        if isinstance(error, NameError) and "CUSTOM_STEPS" in str(error):
            continue  # a step the runtime does not run in pandas (it is not in the remote target)
        # the runtime does run the step and it stopped: for the steps held to the step's table on purpose it is a difference; for the others (assertions the fixture breaks, a step that says to use the Browser runtime, and the cases below) it is listed
        if case["step"] in STRICT:
            problems.append(f"{case['name']}: PrepFlow's Python failed: {type(error).__name__}: {error}")
        else:
            stopped.append(f"{case['name']} ({type(error).__name__})")

print(f"prep-pandas (pandas {pd.__version__}): {ran['Data Hub code']} cases through the Data Hub's code, {ran['PrepFlow runtime']} through PrepFlow's runtime, of {len(data['cases'])}; {len(problems)} differ")
for p in problems:
    print("  " + p)
if stopped:
    print(f"  ({len(stopped)} cases the runtime started and stopped on, not held here: {', '.join(stopped)})")
sys.exit(1 if problems else 0)
