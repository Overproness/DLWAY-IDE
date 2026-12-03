// The Python/pandas twins of the Transform window's other tools, for the code view. Each tool is one helper function (`_dh_<tool>`) that does what the tool does, written
// next to the steps that call it, and a one-line call with the step's settings as literals:
//
//     df = _dh_keep_rows(df, "keep", "top", 10, 0, 1)
//
// A helper is the tool's own code read once more in Python — the same order of work, the same rule for an empty cell — so the view and the app cannot drift apart without
// __tests__/live/pandasToolsParity.live.test.ts noticing: it runs every one of these in a real Python with pandas over awkward tables and compares the rows and columns with the
// JavaScript step. Only the helpers a script uses are put in it, after the common ones.

import type { FilterCondition, PipelineStep } from "../../../ml/preprocessing/types";
import { dayOfIso, parseDatePrefix } from "../../../ml/preprocessing/transforms/row/filterDates";

export interface ToolStepResult {
  lines: string[];
  /** The formula helpers (lib/formula/pythonRuntime.ts) and the date ones (pythonDates.ts) this step calls. */
  runtime?: { formula?: boolean; dates?: boolean };
  /** Python helper groups this step calls, by key of TOOL_HELPERS. */
  groups: string[];
  /** Also needs the helpers of the older emitters (`_dh_eq` and friends) in pandas.ts. */
  needsHelpers?: boolean;
}
export type ToolEmitter = (step: PipelineStep) => ToolStepResult | null;

// ---- settings, read as the tools read them ------------------------------------------------------------------------------------------------

const py = (text: string): string => JSON.stringify(text);
const pyList = (items: string[]): string => `[${items.map(py).join(", ")}]`;
const pyNum = (n: number): string => (Number.isFinite(n) ? JSON.stringify(n) : "float('nan')");
const pyBool = (b: boolean): string => (b ? "True" : "False");

const names = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === "string" && v !== "") : []);
const text = (value: unknown, fallback = ""): string => (typeof value === "string" ? value : value === undefined || value === null ? fallback : String(value));
const numberOf = (value: unknown, fallback: number): number => {
  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : Number.NaN;
  return Number.isFinite(n) ? n : fallback;
};
const first = (value: unknown): string => (Array.isArray(value) ? text(value[0]) : text(value));

// ---- the Python ----------------------------------------------------------------------------------------------------------------------------

/** What every tool below shares: empty cells, numbers written as text, JavaScript's way of writing a number, and a name not used yet. */
export const COMMON_HELPERS = String.raw`import math
import re

import numpy as np
import pandas as pd

# The characters JavaScript's trim() removes (Python's strip() would also remove a few others).
_DH_SPACE = "\t\n\x0b\x0c\r \xa0                　﻿"
_DH_NUMBER = re.compile(r"[-+]?(\d{1,3}(,\d{3})+(\.\d+)?|(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?)", re.ASCII)
_DH_PLAIN_NUMBER = re.compile(r"[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?", re.ASCII)


def _dh_null(v):
    return v is None or v is pd.NA or v is pd.NaT or (isinstance(v, float) and v != v)


def _dh_empty(v):
    """No value, or an empty text."""
    return _dh_null(v) or (isinstance(v, str) and v == "")


def _dh_is_bool(v):
    return isinstance(v, (bool, np.bool_))


def _dh_is_number(v):
    return isinstance(v, (int, float, np.integer, np.floating)) and not _dh_is_bool(v)


def _dh_number(v):
    """The number a cell holds (numbers, numeric text with thousands commas, true/false as 1 and 0); None for an empty cell and for text that is not one."""
    if _dh_is_bool(v):
        return 1.0 if v else 0.0
    if _dh_is_number(v):
        x = float(v)
        return x if math.isfinite(x) else None
    if not isinstance(v, str):
        return None
    t = v.strip(_DH_SPACE)
    if not _DH_NUMBER.fullmatch(t):
        return None
    x = float(t.replace(",", ""))
    return x if math.isfinite(x) else None


def _dh_plain_number(v):
    return None if _dh_is_bool(v) else _dh_number(v)


def _dh_numbers(series):
    return pd.Series([np.nan if n is None else n for n in (_dh_number(v) for v in series.tolist())], index=series.index, dtype="float64")


def _dh_js_number(x):
    """A number written the way JavaScript's String() writes it: 5, 0.1, 1e+21, 1.5e-7."""
    x = float(x)
    if x != x:
        return "NaN"
    if x == 0:
        return "0"
    if math.isinf(x):
        return "Infinity" if x > 0 else "-Infinity"
    sign = "-" if x < 0 else ""
    r = repr(abs(x))
    mant, _, exp = r.partition("e")
    whole, _, frac = mant.partition(".")
    digits_all = whole + frac
    point = len(whole) + (int(exp) if exp else 0)
    stripped = digits_all.lstrip("0")
    n = point - (len(digits_all) - len(stripped))
    digits = stripped.rstrip("0")
    k = len(digits)
    if k <= n <= 21:
        body = digits + "0" * (n - k)
    elif 0 < n <= 21:
        body = digits[:n] + "." + digits[n:]
    elif -6 < n <= 0:
        body = "0." + "0" * (-n) + digits
    else:
        e = n - 1
        body = digits[0] + ("." + digits[1:] if k > 1 else "") + "e" + ("+" if e >= 0 else "-") + str(abs(e))
    return sign + body


def _dh_text(v):
    """The text of a cell as JavaScript writes it: a flag is true or false, a number has no trailing .0."""
    if _dh_null(v):
        return ""
    if _dh_is_bool(v):
        return "true" if v else "false"
    if _dh_is_number(v):
        return _dh_js_number(v)
    return str(v)


def _dh_free_name(df, base):
    """base, or base 2, base 3... when a column of that name is already there."""
    used = set(df.columns)
    if base not in used:
        return base
    n = 2
    while base + " " + str(n) in used:
        n += 1
    return base + " " + str(n)


def _dh_js_parse(r):
    """Number(r) as JavaScript reads it, None for text that is not a finite number."""
    t = r.strip(_DH_SPACE)
    if t == "":
        return None
    if _DH_PLAIN_NUMBER.fullmatch(t):
        x = float(t)
        return x if math.isfinite(x) else None
    m = re.fullmatch(r"0([xXoObB])([0-9a-fA-F]+)", t)
    if m:
        try:
            return float(int(m.group(2), {"x": 16, "o": 8, "b": 2}[m.group(1).lower()]))
        except ValueError:
            return None
    return None


def _dh_app_type(series):
    if pd.api.types.is_bool_dtype(series.dtype):
        return "boolean"
    if pd.api.types.is_integer_dtype(series.dtype):
        return "int64"
    if pd.api.types.is_float_dtype(series.dtype):
        return "float64"
    return "string"


def _dh_keys(df, columns):
    """One key per row from some columns: rows with the same values share one (all rows share one when no column of those is in the table)."""
    present = [c for c in columns if c in df.columns]
    if not present:
        return [()] * len(df)
    lists = [[None if _dh_null(v) else v for v in df[c].tolist()] for c in present]
    return list(zip(*lists))
`;

/** Python helpers by tool. A step names the groups it calls; `TOOL_GROUP_ORDER` keeps them in a fixed order. */
export const TOOL_HELPERS: Record<string, string> = {
  rows: String.raw`def _dh_keep_rows(df, action, part, count, start, skip):
    """Keep or remove the first rows, the last rows, a range, or every other group of rows. Rows count from 0."""
    n = len(df)
    chosen = np.zeros(n, dtype=bool)
    count = max(0, count)
    start = max(0, start)
    if part == "top":
        chosen[: min(count, n)] = True
    elif part == "bottom":
        chosen[max(0, n - count):] = True
    elif part == "range":
        chosen[start: min(n, start + count)] = True
    else:
        period = count + max(0, skip)
        if count > 0 and period > 0:
            position = np.arange(n)
            chosen = (position >= start) & ((position - start) % period < count)
    return df[chosen if action == "keep" else ~chosen].reset_index(drop=True)


def _dh_keep_duplicates(df, columns, keep):
    """Keep the rows that appear more than once (every copy, or only the extra copies), judged by some columns or by the whole row."""
    keys = _dh_keys(df, columns if columns else list(df.columns))
    counts = {}
    for key in keys:
        counts[key] = counts.get(key, 0) + 1
    seen = set()
    mask = []
    for key in keys:
        if counts[key] < 2:
            mask.append(False)
        elif keep != "extra":
            mask.append(True)
        elif key in seen:
            mask.append(True)
        else:
            seen.add(key)
            mask.append(False)
    return df[np.array(mask, dtype=bool)].reset_index(drop=True)


def _dh_count_rows(df, name):
    return pd.DataFrame({name: [len(df)]})


def _dh_drop_empty_records(df, direction, threshold):
    """Drop rows and/or columns that are entirely (or nearly) empty; with both, the columns go first and rows are judged on the columns left."""
    out = df
    if direction in ("columns", "both"):
        total = max(len(out), 1)
        out = out[[c for c in out.columns if sum(1 for v in out[c].tolist() if _dh_empty(v)) / total < threshold]]
    if direction in ("rows", "both"):
        width = max(len(out.columns), 1)
        empty = [sum(1 for v in row if _dh_empty(v)) / width for row in out.itertuples(index=False, name=None)]
        out = out[np.array([fraction < threshold for fraction in empty], dtype=bool)] if len(out.columns) else out
    return out.reset_index(drop=True)


def _dh_drop_constant_columns(df, ignore):
    """Drop columns that hold only one value, empty cells aside. It takes two rows to tell."""
    if len(df) < 2:
        return df
    return df[[c for c in df.columns if c in ignore or df[c].dropna().nunique() > 1]]`,

  columns: String.raw`def _dh_duplicate_column(df, column, output):
    if column not in df.columns:
        return df
    out = df.copy()
    out.insert(list(df.columns).index(column) + 1, _dh_free_name(df, output or (column + " - Copy")), df[column].copy())
    return out


def _dh_index_column(df, name, start, step, position):
    """Number the rows from start, counting up by step; put the column first or last."""
    out = df.drop(columns=[name], errors="ignore")
    out.insert(0 if position == "start" else len(out.columns), name, start + step * np.arange(len(df)))
    return out`,

  fill: String.raw`def _dh_fill_direction(values, forward, limit):
    out = list(values)
    last = None
    consecutive = 0
    order = range(len(out)) if forward else range(len(out) - 1, -1, -1)
    for i in order:
        if not _dh_null(out[i]):
            last = out[i]
            consecutive = 0
        elif last is not None and (limit is None or consecutive < limit):
            out[i] = last
            consecutive += 1
        else:
            consecutive += 1
    return out


def _dh_fill(df, direction, columns, limit):
    """Fill empty cells with the last known value (down), the next one (up), or both, at most limit in a row."""
    out = df.copy()
    for column in df.columns:
        if columns and column not in columns:
            continue
        values = out[column].tolist()
        if direction in ("forward", "both"):
            values = _dh_fill_direction(values, True, limit)
        if direction in ("backward", "both"):
            values = _dh_fill_direction(values, False, limit)
        out[column] = pd.Series(values, index=out.index)
    return out`,

  shape: String.raw`def _dh_transpose(df, first_as_headers):
    """Turn rows into columns and columns into rows. The first column of the result lists the old column names."""
    as_headers = first_as_headers and len(df.columns) > 0
    source = list(df.columns[1:]) if as_headers else list(df.columns)
    n = len(df)
    headers = []
    for i in range(n):
        label = "Column" + str(i + 1)
        if as_headers:
            v = df.iloc[i, 0]
            label = ("" if _dh_null(v) else _dh_text(v)) or label
        headers.append(label)
    seen = {}
    unique = []
    for h in headers:
        seen[h] = seen.get(h, 0) + 1
        unique.append(h if seen[h] == 1 else h + " " + str(seen[h]))
    data = {"Field": source}
    for i, h in enumerate(unique):
        data[h] = [None if _dh_null(df[c].iloc[i]) else df[c].iloc[i] for c in source]
    return pd.DataFrame(data)


def _dh_demote_header(df):
    """Put the column names in as the first row of data, and name the columns Column1, Column2, ..."""
    return pd.DataFrame({"Column" + str(i + 1): [str(c)] + [None if _dh_null(v) else _dh_text(v) for v in df[c].tolist()] for i, c in enumerate(df.columns)})


def _dh_looks_numeric(v):
    if isinstance(v, str):
        return bool(_DH_PLAIN_NUMBER.fullmatch(v.strip(_DH_SPACE)))
    return _dh_is_bool(v) or _dh_is_number(v)


def _dh_promote_header(df, row_index):
    """Use a row's values as the column names; the row and the rows above it go. A column of numbers written as text becomes numbers."""
    if row_index >= len(df):
        return df
    used = {}
    names = []
    for c in df.columns:
        v = df[c].iloc[row_index]
        base = ("" if _dh_null(v) else _dh_text(v)).strip(_DH_SPACE) or "col"
        names.append(base if used.get(base, 0) == 0 else base + "_" + str(used[base] + 1))
        used[base] = used.get(base, 0) + 1
    data = {}
    for name, c in zip(names, df.columns):
        rest = df[c].iloc[row_index + 1:].tolist()
        present = [v for v in rest if not _dh_empty(v)]
        unsafe = any(isinstance(v, str) and re.fullmatch(r"[+-]?\d{16,}", v.strip(_DH_SPACE)) and abs(int(v.strip(_DH_SPACE))) > 9007199254740991 for v in present)
        if present and not unsafe and all(_dh_looks_numeric(v) for v in present):
            rest = [None if _dh_empty(v) else float(v) for v in rest]
        else:
            rest = [None if _dh_null(v) else v for v in rest]
        data[name] = rest
    return pd.DataFrame(data)`,

  values: String.raw`_DH_ROUNDING = {"nearest": "ROUND_HALF_UP", "up": "ROUND_CEILING", "down": "ROUND_FLOOR", "toward-zero": "ROUND_DOWN"}


def _dh_round_digits(x, digits, mode):
    """Round on the digits of the number as it prints (1.005 gives 1.01), exact whatever the size."""
    from decimal import Decimal
    if x != x or math.isinf(x) or x == 0:
        return x
    exact = Decimal(repr(x))
    if -exact.as_tuple().exponent <= digits:
        return x
    return float(Decimal(int(exact.scaleb(digits).to_integral_value(rounding=_DH_ROUNDING.get(mode, "ROUND_HALF_UP")))).scaleb(-digits))


def _dh_round_numbers(df, columns, decimals, mode):
    """Round the numbers of some columns (every number column when none are named) to a number of decimal places."""
    out = df.copy()
    for c in df.columns:
        targeted = (c in columns) if columns else (pd.api.types.is_numeric_dtype(df[c]) and not pd.api.types.is_bool_dtype(df[c]))
        if not targeted:
            continue
        out[c] = pd.Series([None if n is None else _dh_round_digits(n, decimals, mode) for n in (_dh_number(v) for v in df[c].tolist())], index=df.index, dtype="float64")
    return out


_DH_MATH = {
    "add": ("+", True), "subtract": ("−", True), "multiply": ("×", True), "divide": ("÷", True), "power": ("^", True), "modulo": ("mod", True),
    "percent-of": ("% of", True), "abs": ("absolute", False), "negate": ("negated", False), "sqrt": ("square root", False),
}


def _dh_math_value(operation, x, v):
    with np.errstate(all="ignore"):
        if operation == "add":
            return x + v
        if operation == "subtract":
            return x - v
        if operation == "divide":
            return x / v if v != 0 else x * np.nan
        if operation == "power":
            r = np.power(x, v)
            return r.where(np.isfinite(r))
        if operation == "modulo":
            return np.fmod(np.fmod(x, v) + v, v) if v != 0 else x * np.nan
        if operation == "percent-of":
            return x / v * 100 if v != 0 else x * np.nan
        if operation == "abs":
            return x.abs()
        if operation == "negate":
            return -x
        if operation == "sqrt":
            return np.sqrt(x.where(x >= 0))
        return x * v


def _dh_column_math(df, columns, operation, value, output):
    """Add, subtract, multiply, divide... every number of some columns by a value. An empty cell, or text that is not a number, stays empty."""
    label, needs_value = _DH_MATH.get(operation, _DH_MATH["multiply"])
    out = df
    for name in columns:
        if name not in out.columns:
            continue
        result = _dh_math_value(operation, _dh_numbers(out[name]), value)
        out = out.copy()
        if output == "new":
            out[_dh_free_name(out, name + " (" + (label + " " + _dh_js_number(value) if needs_value else label) + ")")] = result
        else:
            out[name] = result
    return out


def _dh_find_replace(df, columns, find, replacement, match_case, whole):
    """Replace text inside the values of some columns (every text column when none are named)."""
    escaped = re.escape(find)
    pattern = re.compile(("\\A" + escaped + "\\Z") if whole else escaped, 0 if match_case else re.IGNORECASE)
    out = df.copy()
    for c in df.columns:
        is_text = df[c].dtype == object or pd.api.types.is_string_dtype(df[c])
        if (c not in columns) if columns else (not is_text):
            continue
        replaced = [None if _dh_null(v) else pattern.sub(lambda m: replacement, _dh_text(v)) for v in df[c].tolist()]
        if not is_text and all(r is None or _dh_js_parse(r) is not None for r in replaced):
            replaced = [None if r is None else _dh_js_parse(r) for r in replaced]
        out[c] = pd.Series(replaced, index=df.index)
    return out`,

  derive: String.raw`def _dh_rank(df, column, direction, ties, group_by, output):
    """Each row's rank by a number column: 1 for the largest (or smallest). Equal values share a rank, with or without a gap, or are ranked in table order."""
    if column not in df.columns:
        return df
    numbers = [_dh_number(v) for v in df[column].tolist()]
    ranks = [None] * len(df)
    groups = {}
    for i, key in enumerate(_dh_keys(df, group_by)):
        groups.setdefault(key, []).append(i)
    for members in groups.values():
        ranked = sorted(((i, numbers[i]) for i in members if numbers[i] is not None), key=lambda t: (-t[1] if direction == "desc" else t[1], t[0]))
        rank = dense = 0
        previous = None
        for position, (i, n) in enumerate(ranked):
            if previous is None or n != previous:
                rank = position + 1
                dense += 1
                previous = n
            ranks[i] = position + 1 if ties == "sequence" else dense if ties == "dense" else rank
    out = df.copy()
    out[_dh_free_name(df, output or (column + " rank"))] = pd.Series(ranks, index=df.index)
    return out


def _dh_running_total(df, column, group_by, output):
    """A column that adds up a number column row by row. An empty cell stays empty and adds nothing."""
    if column not in df.columns:
        return df
    totals = {}
    values = []
    for key, v in zip(_dh_keys(df, group_by), df[column].tolist()):
        n = _dh_number(v)
        if n is None:
            values.append(None)
            continue
        totals[key] = totals.get(key, 0) + n
        values.append(totals[key])
    out = df.copy()
    out[_dh_free_name(df, output or (column + " running total"))] = pd.Series(values, index=df.index, dtype="float64")
    return out


def _dh_percent_of_total(df, column, group_by, as_percent, output):
    """Each number as a share of the total of its column (or of its group)."""
    if column not in df.columns:
        return df
    keys = _dh_keys(df, group_by)
    numbers = [_dh_number(v) for v in df[column].tolist()]
    totals = {}
    for key, n in zip(keys, numbers):
        if n is not None:
            totals[key] = totals.get(key, 0) + n
    scale = 100 if as_percent else 1
    values = [None if n is None or totals.get(key, 0) == 0 else n / totals[key] * scale for key, n in zip(keys, numbers)]
    out = df.copy()
    out[_dh_free_name(df, output or (column + " % of total"))] = pd.Series(values, index=df.index, dtype="float64")
    return out`,

  text: String.raw`import hashlib
import unicodedata


def _dh_split_value(value, mode, delimiter, pattern, cuts, occurrence="each", size=0):
    if mode == "delimiter":
        if delimiter == "":
            return list(value)
        if occurrence == "first":
            at = value.find(delimiter)
            return [value] if at < 0 else [value[:at], value[at + len(delimiter):]]
        if occurrence == "last":
            at = value.rfind(delimiter)
            return [value] if at < 0 else [value[:at], value[at + len(delimiter):]]
        return value.split(delimiter)
    if mode == "everyN":
        if size < 1:
            return [value]
        return [value[i:i + size] for i in range(0, len(value), size)] or [""]
    if mode == "regex":
        m = pattern.search(value) if pattern is not None else None
        return [g for g in m.groups()] if m else []
    bounds = [0] + cuts + [len(value)]
    return [value[bounds[i]:bounds[i + 1]] for i in range(len(bounds) - 1)]


def _dh_split_column(df, column, mode, delimiter, pattern, cuts, names, occurrence="each", size=0, into_rows=False):
    """Split a column into several by a delimiter (at each, the first or the last one), every so many characters, the groups of a pattern, or at character positions. The new columns go last; or each piece is a row of its own."""
    if column not in df.columns:
        return df
    compiled = re.compile(pattern) if mode == "regex" and pattern else None
    parts = [[] if _dh_null(v) else _dh_split_value(_dh_text(v), mode, delimiter, compiled, cuts, occurrence, size) for v in df[column].tolist()]
    if into_rows:
        positions, pieces = [], []
        for at, row in enumerate(parts):
            for piece in (row or [None]):
                positions.append(at)
                pieces.append(piece)
        out = df.iloc[positions].reset_index(drop=True)
        out = out.drop(columns=[c for c in [names[0]] if c in out.columns])
        out[names[0]] = pd.Series(pieces, index=out.index, dtype=object)
        return out
    made = pd.DataFrame({i: [p[i] if i < len(p) else None for p in parts] for i in range(len(names))}, index=df.index)
    made.columns = names
    return pd.concat([df, made], axis=1)


def _dh_merge_columns(df, columns, separator, result, skip_empty, remove_original):
    """Join several columns into one, with a separator. Empty cells can be left out; the merged columns can be removed."""
    present = [c for c in columns if c in df.columns]
    rows = zip(*[df[c].tolist() for c in present]) if present else [()] * len(df)
    merged = []
    for row in rows:
        pieces = ["" if _dh_empty(v) else _dh_text(v) for v in row]
        merged.append(separator.join([p for p in pieces if p != ""] if skip_empty else pieces))
    dropped = set(present) if remove_original else set()
    out = df[[c for c in df.columns if c not in dropped or c == result]].copy()
    out[result] = pd.Series(merged, index=df.index, dtype=object)
    return out


def _dh_regex_extract(df, column, pattern, flags, group, name, remove_original):
    """The group of the first match of a pattern in each cell; a new column, or one that replaces another of the same name."""
    if column not in df.columns:
        return df
    compiled = re.compile(pattern, flags)
    values = []
    for v in df[column].tolist():
        if _dh_empty(v):
            values.append(None)
            continue
        m = compiled.search(_dh_text(v))
        values.append(m.group(group) if m and group <= len(m.groups()) else None)
    out = df.drop(columns=[column]) if remove_original else df.copy()
    out[name] = pd.Series(values, index=df.index, dtype=object)
    return out


def _dh_words(name, split_case):
    """The words of a name: letters and digits of any language are kept, everything else separates words; with split_case a change of case does too."""
    chars = list(str(name))
    cat = unicodedata.category
    if split_case:
        spaced = []
        i = 0
        while i < len(chars):
            if i + 1 < len(chars) and (cat(chars[i]) == "Ll" or cat(chars[i])[0] == "N") and cat(chars[i + 1]) == "Lu":
                spaced.extend([chars[i], " "])
            else:
                spaced.append(chars[i])
            i += 1
        chars = spaced
        done = []
        i = 0
        while i < len(chars):
            if cat(chars[i]) == "Lu":
                j = i
                while j < len(chars) and cat(chars[j]) == "Lu":
                    j += 1
                if j - i >= 2 and j < len(chars) and cat(chars[j]) == "Ll":
                    done.extend(chars[i:j - 1] + [" "] + [chars[j - 1]])
                else:
                    done.extend(chars[i:j])
                i = j
            else:
                done.append(chars[i])
                i += 1
        chars = done
    words, current = [], []
    for c in chars:
        if cat(c)[0] in ("L", "N"):
            current.append(c)
        elif current:
            words.append("".join(current))
            current = []
    if current:
        words.append("".join(current))
    return words


def _dh_sanitize_name(name, style):
    if style == "camelCase":
        words = [w.lower() for w in _dh_words(name, True)]
        return "".join(w if i == 0 else w[:1].upper() + w[1:] for i, w in enumerate(words))
    if style == "lowercase":
        return "_".join(w.lower() for w in _dh_words(name, False))
    return "_".join(w.lower() for w in _dh_words(name, True))


def _dh_sanitize_names(df, style):
    """Convert column names to snake_case, camelCase or lowercase; names that become the same are numbered."""
    taken, mapping = set(), {}
    for name in df.columns:
        base = _dh_sanitize_name(name, style) or "col"
        final, n = base, 2
        while final in taken:
            final = base + "_" + str(n)
            n += 1
        taken.add(final)
        mapping[name] = final
    return df.rename(columns=mapping)


def _dh_hash_columns(df, columns):
    """Replace each value with its SHA-256 hash. Empty cells stay empty."""
    out = df.copy()
    for c in columns:
        if c in out.columns:
            out[c] = pd.Series([None if _dh_null(v) else hashlib.sha256(_dh_text(v).encode("utf-8")).hexdigest() for v in df[c].tolist()], index=df.index, dtype=object)
    return out`,

  structure: String.raw`def _dh_free_in(base, taken):
    if base not in taken:
        return base
    n = 2
    while base + " " + str(n) in taken:
        n += 1
    return base + " " + str(n)


def _dh_melt(df, id_columns, value_columns, var_name, value_name):
    """Unpivot: one row per original row and chosen column, the rows of one original row together."""
    if not value_columns and id_columns:
        value_columns = [c for c in df.columns if c not in id_columns]  # nothing chosen to turn into rows: every other column
    melted = set(value_columns)
    ids = [c for c in id_columns if c not in melted and c in df.columns]
    values = [c for c in value_columns if c in df.columns]
    if not values:
        return df
    var = _dh_free_in(var_name or "variable", set(ids))
    val = _dh_free_in(value_name or "value", set(ids) | {var})
    rows = []
    for position in range(len(df)):
        for c in values:
            rows.append([df[i].iloc[position] for i in ids] + [c, df[c].iloc[position]])
    return pd.DataFrame(rows, columns=ids + [var, val])


def _dh_blank_cell(v):
    return _dh_null(v) or (isinstance(v, str) and v.strip(_DH_SPACE) == "")


def _dh_pivot(df, index_column, pivot_column, value_column, agg):
    """One row per value of the index column, one column per value of the pivot column, each holding an aggregate of the value column."""
    if any(c not in df.columns for c in (index_column, pivot_column, value_column)):
        return df
    categories = sorted({_dh_text(v) for v in df[pivot_column].tolist() if not _dh_null(v)})
    groups, order, labels = {}, [], {}
    for raw, piv, val in zip(df[index_column].tolist(), df[pivot_column].tolist(), df[value_column].tolist()):
        key = "" if _dh_null(raw) else _dh_text(raw)
        category = "" if _dh_null(piv) else _dh_text(piv)
        if key not in groups:
            groups[key] = {}
            order.append(key)
            labels[key] = None if _dh_null(raw) else raw
        groups[key].setdefault(category, []).append(None if _dh_null(val) else val)

    def numbers_of(cells):
        out = []
        for c in cells:
            if _dh_blank_cell(c):
                continue
            n = float(c) if _dh_is_bool(c) else (float(c) if _dh_is_number(c) else _dh_js_parse(_dh_text(c).replace(",", "")))
            if n is not None and math.isfinite(n):
                out.append(n)
        return out

    def aggregate(cells):
        if agg == "first":
            return next((c for c in cells if not _dh_blank_cell(c)), None)
        if agg == "count":
            return None if not cells else sum(1 for c in cells if not _dh_blank_cell(c))
        nums = numbers_of(cells)
        if not nums:
            return None
        total = 0.0
        for n in nums:
            total += n
        return total if agg == "sum" else total / len(nums) if agg == "mean" else min(nums) if agg == "min" else max(nums)

    data = {index_column: [labels[k] for k in order]}
    for category in categories:
        data[pivot_column + "_" + category] = [aggregate(groups[k].get(category, [])) for k in order]
    return pd.DataFrame(data)`,

  checks: String.raw`def _dh_check_report(lines, failed, failure_mode):
    for line in lines:
        try:
            print(line)
        except UnicodeEncodeError:  # a console that cannot show the infinity sign
            print(line.encode("ascii", "replace").decode("ascii"))
    if failed and failure_mode == "error":
        raise AssertionError("; ".join(line for line in lines if line.startswith("FAIL")))


def _dh_breaking_line(rows):
    """How many rows break the rule, once each however many of their cells do."""
    n = len(rows)
    return format(n, ",") + (" row breaks" if n == 1 else " rows break") + " this rule now."


def _dh_assert_not_null(df, columns, failure_mode):
    """Check that no cell of some columns is empty; the table passes through unchanged."""
    columns = columns or list(df.columns)
    lines, passed, breaking = [], True, set()
    for name in columns:
        if name not in df.columns:
            lines.append('FAIL: column "' + name + '" is not in the table, so it cannot be checked')
            passed = False
            continue
        cells = df[name].tolist()
        breaking.update(i for i, v in enumerate(cells) if _dh_empty(v))
        empty = sum(1 for v in cells if _dh_empty(v))
        if empty > 0:
            lines.append('FAIL: "' + name + '" has ' + str(empty) + " empty cell" + ("" if empty == 1 else "s"))
            passed = False
    if passed:
        lines.append("PASS: " + str(len(columns)) + (" column has" if len(columns) == 1 else " columns have") + " no empty cells")
    lines.append(_dh_breaking_line(breaking))
    _dh_check_report(lines, not passed, failure_mode)
    return df


def _dh_assert_range(df, columns, low, high, inclusive, failure_mode):
    """Check that the numbers of some columns lie within a range; the table passes through unchanged."""
    columns = columns or [c for c in df.columns if _dh_app_type(df[c]) in ("float64", "int64")]

    def inside(v):
        if low is not None and (v < low if inclusive else v <= low):
            return False
        if high is not None and (v > high if inclusive else v >= high):
            return False
        return True

    lines, passed, breaking = [], True, set()
    for name in columns:
        if name not in df.columns:
            lines.append('FAIL: column "' + name + '" is not in the table, so it cannot be checked')
            passed = False
            continue
        kind = _dh_app_type(df[name])
        if kind not in ("float64", "int64"):
            lines.append('FAIL: "' + name + '" holds ' + ("text" if kind == "string" else kind) + ", not numbers, so it cannot be checked against a range")
            passed = False
            continue
        cells = df[name].tolist()
        breaking.update(i for i, v in enumerate(cells) if not _dh_null(v) and not inside(float(v)))
        bad = [float(v) for v in cells if not _dh_null(v) and not inside(float(v))]
        if bad:
            lines.append('FAIL: "' + name + '" has ' + str(len(bad)) + " out-of-range value(s) (e.g. " + _dh_js_number(bad[0]) + ")")
            passed = False
        else:
            lines.append('PASS: "' + name + '" within [' + ("-∞" if low is None else _dh_js_number(low)) + ", " + ("+∞" if high is None else _dh_js_number(high)) + "]")
    lines.append(_dh_breaking_line(breaking))
    _dh_check_report(lines, not passed, failure_mode)
    return df


def _dh_assert_unique(df, columns, compound, failure_mode):
    """Check that no value (or no combination of values) of some columns repeats; the table passes through unchanged."""
    columns = columns or list(df.columns)
    lines, passed, breaking = [], True, set()
    missing = [c for c in columns if c not in df.columns]
    for name in missing:
        lines.append('FAIL: column "' + name + '" is not in the table, so it cannot be checked')
        passed = False
    present = [c for c in columns if c not in missing]
    if compound:
        if present:
            seen, repeats = set(), 0
            for position, row in enumerate(zip(*[df[c].tolist() for c in present])):
                if any(_dh_empty(v) for v in row):
                    continue
                if row in seen:
                    repeats += 1
                    breaking.add(position)
                else:
                    seen.add(row)
            if repeats > 0:
                lines.append("FAIL: " + str(repeats) + " repeated key" + ("" if repeats == 1 else "s") + " across [" + ", ".join(present) + "]")
                passed = False
            else:
                lines.append("PASS: the combination of [" + ", ".join(present) + "] never repeats")
    else:
        for name in present:
            seen, repeats = set(), 0
            for position, v in enumerate(df[name].tolist()):
                if _dh_empty(v):
                    continue
                if v in seen:
                    repeats += 1
                    breaking.add(position)
                else:
                    seen.add(v)
            if repeats > 0:
                lines.append('FAIL: "' + name + '" has ' + str(repeats) + " repeated value" + ("" if repeats == 1 else "s"))
                passed = False
            else:
                lines.append('PASS: "' + name + '" has no value twice')
    lines.append(_dh_breaking_line(breaking))
    _dh_check_report(lines, not passed, failure_mode)
    return df`,

  combine: String.raw`def _dh_join_key(row, positions):
    """The key of a row as text, or None when a key cell is empty: an empty key never matches another."""
    if any(_dh_empty(row[i]) for i in positions):
        return None
    return "\x01".join(_dh_text(row[i]) for i in positions)


def _dh_comparable(v):
    """A cell as a point on a line: a number as it is, a date or a date-time in days, numeric text as a number; None when it is neither."""
    import datetime as _dt
    import re as _re
    if v is None or (isinstance(v, float) and v != v) or isinstance(v, bool) or v == "":
        return None
    if isinstance(v, (int, float)):
        return float(v)
    if hasattr(v, "timestamp"):
        return v.timestamp() / 86400.0
    text = str(v).strip()
    if _re.fullmatch(r"-?\d+(\.\d+)?", text) and len(text) != 8:
        return float(text)
    iso = _re.match(r"(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?", text)
    if iso:
        parts = [int(x) if x else 0 for x in iso.groups()]
        moment = _dt.datetime(parts[0], parts[1], parts[2], parts[3], parts[4], parts[5], tzinfo=_dt.timezone.utc)
        return moment.timestamp() / 86400.0
    try:
        return float(text.replace(",", ""))
    except ValueError:
        return None


def _dh_positional(match, left_names, right_names, right_rows, left_keys, right_keys):
    """The right rows a left row pairs with when rows are matched by a range or by the nearest value (after the keys that must be equal)."""
    import bisect
    if match["mode"] == "position":
        return lambda row, index: [index] if index < len(right_rows) else []
    buckets = {}
    for i, row in enumerate(right_rows):
        key = _dh_join_key(row, right_keys) if right_keys else ""
        if key is not None:
            buckets.setdefault(key, []).append(i)

    def left_key(row):
        return _dh_join_key(row, left_keys) if left_keys else ""

    if match["mode"] == "range":
        low_i = right_names.index(match["rangeLow"]) if match["rangeLow"] else None
        high_i = right_names.index(match["rangeHigh"]) if match["rangeHigh"] else None
        value_i = left_names.index(match["rangeValue"])
        entries = {}
        for key, ids in buckets.items():
            listing = []
            for i in ids:
                low = _dh_comparable(right_rows[i][low_i]) if low_i is not None else None
                high = _dh_comparable(right_rows[i][high_i]) if high_i is not None else None
                listing.append((float("-inf") if low is None else low, float("inf") if high is None else high, i))
            listing.sort(key=lambda e: (e[0], e[2]))
            entries[key] = listing

        def find_range(row, index):
            key = left_key(row)
            v = _dh_comparable(row[value_i])
            if key is None or v is None:
                return []
            out = []
            for low, high, i in entries.get(key, []):
                if low > v:
                    break
                if (low <= v if match["rangeLowInclusive"] else low < v) and (v <= high if match["rangeHighInclusive"] else v < high):
                    out.append(i)
            if len(out) > 1 and match["rangeMultiple"] == "first":
                return out[:1]
            if len(out) > 1 and match["rangeMultiple"] == "error":
                raise ValueError("A value matches more than one range (%d rows of the other table): the ranges overlap." % len(out))
            return out

        return find_range
    left_i = left_names.index(match["asofLeft"])
    right_i = right_names.index(match["asofRight"])
    ordered = {}
    for key, ids in buckets.items():
        listing = [(_dh_comparable(right_rows[i][right_i]), i) for i in ids]
        listing = sorted((e for e in listing if e[0] is not None), key=lambda e: (e[0], e[1]))
        ordered[key] = ([e[0] for e in listing], [e[1] for e in listing])

    def find_asof(row, index):
        key = left_key(row)
        v = _dh_comparable(row[left_i])
        if key is None or v is None or key not in ordered:
            return []
        points, ids = ordered[key]
        if not points:
            return []
        after = bisect.bisect_right(points, v)
        back = after - 1
        if not match["asofAllowExact"]:
            while back >= 0 and points[back] == v:
                back -= 1
        forward = bisect.bisect_left(points, v) if match["asofAllowExact"] else after
        b = back if back >= 0 else None
        f = forward if forward < len(points) else None
        direction = match["asofDirection"]
        if direction == "backward":
            pick = b
        elif direction == "forward":
            pick = f
        elif b is not None and f is not None:
            pick = b if v - points[b] <= points[f] - v else f
        else:
            pick = b if b is not None else f
        if pick is None:
            return []
        if match["asofTolerance"] > 0 and abs(v - points[pick]) > match["asofTolerance"]:
            return []
        return [ids[pick]]

    return find_asof


def _dh_join(df, other, key_pairs, join_type, conflict, manual, match=None):
    """Join two tables on key columns, or by a range or the nearest value after them. Keys are compared as the text they show and an empty key matches nothing; a left row's matches come in the right table's order, unmatched right rows last."""
    left_names, right_names = list(df.columns), list(other.columns)
    left_set, right_set = set(left_names), set(right_names)

    def resolve(name, side):
        if not (name in left_set and name in right_set):
            return name
        if conflict == "prefer_left":
            return name if side == "left" else None
        if conflict == "prefer_right":
            return name if side == "right" else None
        suffixed = name + "_" + side
        return (manual.get(suffixed) or suffixed) if conflict == "manual" else suffixed

    left_out = [resolve(n, "left") for n in left_names]
    right_out = [resolve(n, "right") for n in right_names]
    left_rows = list(df.itertuples(index=False, name=None))
    right_rows = list(other.itertuples(index=False, name=None))
    left_keys = [left_names.index(k["left"]) for k in key_pairs]
    right_keys = [right_names.index(k["right"]) for k in key_pairs]
    positional = _dh_positional(match, left_names, right_names, right_rows, left_keys, right_keys) if match and match["mode"] != "equal" else None
    index = {}
    for i, row in enumerate(right_rows):
        key = _dh_join_key(row, right_keys)
        if key is not None:
            index.setdefault(key, []).append(i)
    pairs_wanted = join_type not in ("anti_left", "anti_right")
    unmatched_left = join_type in ("left", "outer", "anti_left")
    unmatched_right = join_type in ("right", "outer", "anti_right")
    out, matched_right = [], set()
    for position, row in enumerate(left_rows):
        if positional is not None:
            matches = positional(row, position)
        else:
            key = _dh_join_key(row, left_keys)
            matches = index.get(key, []) if key is not None else []
        matched_right.update(matches)
        if matches:
            if pairs_wanted:
                out.extend((row, right_rows[i]) for i in matches)
        elif unmatched_left:
            out.append((row, None))
    if unmatched_right:
        out.extend((None, right_rows[i]) for i in range(len(right_rows)) if i not in matched_right)
    names = [n for n in left_out if n is not None] + [n for n in right_out if n is not None]
    keep_left = [i for i, n in enumerate(left_out) if n is not None]
    keep_right = [i for i, n in enumerate(right_out) if n is not None]
    rows = [[None if left is None else left[i] for i in keep_left] + [None if right is None else right[i] for i in keep_right] for left, right in out]
    result = pd.DataFrame(rows, columns=names)
    return result.astype(object).where(result.notna(), None)


def _dh_widen(a, b):
    if a == b:
        return a
    return "float64" if {a, b} == {"int64", "float64"} else "string"


def _dh_coerce(v, kind):
    if _dh_null(v):
        return None
    if kind in ("float64", "int64"):
        if _dh_is_bool(v):
            return 1.0 if v else 0.0
        if _dh_is_number(v):
            return float(v)
        t = str(v).strip(_DH_SPACE)
        return 0.0 if t == "" else _dh_js_parse(t)
    return _dh_text(v)


def _dh_union(df, other, alignment, mismatch, mappings, mixed="text"):
    """Append another table below this one: columns lined up by name (the rest filled empty) or by position."""
    frames = [df, other]
    for i, mapping in mappings.items():
        frame = frames[int(i)]
        renamed = {c: mapping[c] for c in frame.columns if c in mapping and mapping[c] is not None}
        frames[int(i)] = frame.drop(columns=[c for c in frame.columns if c in mapping and mapping[c] is None]).rename(columns=renamed)
    primary, secondary = frames
    if mixed == "stop":
        pairs = list(zip(primary.columns, secondary.columns)) if alignment == "by_position" else [(c, c) for c in primary.columns if c in secondary.columns]
        for left, right in pairs:
            a, b = _dh_app_type(primary[left]), _dh_app_type(secondary[right])
            if a != b and _dh_widen(a, b) == "string":
                return primary
    if alignment == "by_position":
        width = len(primary.columns)
        if len(secondary.columns) != width and mismatch == "error":
            return primary
        kinds = [_dh_app_type(primary[c]) for c in primary.columns]
        data = {}
        for i, c in enumerate(primary.columns):
            extra = [_dh_coerce(v, kinds[i]) for v in secondary.iloc[:, i].tolist()] if i < len(secondary.columns) else [None] * len(secondary)
            data[i] = primary[c].tolist() + extra
        out = pd.DataFrame(data)
        out.columns = list(primary.columns)
        return out
    names, kinds = [], {}
    for frame in frames:
        for c in frame.columns:
            kind = _dh_app_type(frame[c])
            if c not in kinds:
                names.append(c)
                kinds[c] = kind
            else:
                kinds[c] = _dh_widen(kinds[c], kind)
    if mismatch == "error" and any(any(n not in frame.columns for n in names) for frame in frames):
        return primary
    data = {}
    for n in names:
        values = []
        for frame in frames:
            values.extend([_dh_coerce(v, kinds[n]) for v in frame[n].tolist()] if n in frame.columns else [None] * len(frame))
        data[n] = values
    return pd.DataFrame(data)`,

  bin: String.raw`from decimal import Decimal, ROUND_HALF_UP, localcontext


def _dh_fixed10(x):
    """Number(x.toFixed(10)): rounded to ten places on the exact value of the double, half up."""
    with localcontext() as context:
        context.prec = 80
        return float(Decimal(x).quantize(Decimal("1e-10"), rounding=ROUND_HALF_UP))


def _dh_clean(n):
    return _dh_js_number(_dh_fixed10(n))


def _dh_whole(n):
    return _dh_fixed10(n).is_integer()


def _dh_bin_lower(value, size, start):
    return _dh_fixed10(start + math.floor(_dh_fixed10(value - start) / size) * size)


def _dh_bin_label(lower, size, style, start):
    upper = lower + size
    whole = _dh_whole(size) and _dh_whole(start) and _dh_whole(lower)
    chosen = ("range" if whole else "to") if style == "auto" else style
    if chosen == "start":
        return _dh_clean(lower)
    if chosen == "range" and whole:
        return _dh_clean(lower) + "–" + _dh_clean(upper - 1)
    return _dh_clean(lower) + " to <" + _dh_clean(upper)


def _dh_edge_label(lower, upper, style, last):
    if style == "start":
        return _dh_clean(lower)
    if style in ("range", "auto") and _dh_whole(lower) and _dh_whole(upper):
        return _dh_clean(lower) + "–" + _dh_clean(upper if last else upper - 1)
    return _dh_clean(lower) + " to " + ("" if last else "<") + _dh_clean(upper)


def _dh_percentile(ordered, p):
    index = p * (len(ordered) - 1)
    low, high = math.floor(index), math.ceil(index)
    return ordered[low] if low == high else ordered[low] + (ordered[high] - ordered[low]) * (index - low)


def _dh_bin_ranks(numbers, bins):
    """Equal-count bins that split ties: the bin of each value's place in the sorted order (equal values in the order the rows came)."""
    order = sorted((i for i, n in enumerate(numbers) if n is not None), key=lambda i: (numbers[i], i))
    out = [None] * len(numbers)
    for rank, row in enumerate(order):
        out[row] = min(bins - 1, math.floor(rank * bins / len(order)))
    return out


def _dh_bin(df, method, bins, size, start, columns, labels, as_label, label_style, output, ties="together"):
    """Group numbers into bins: of a size, or a number of equal-width or equal-count bins. Written to a new column or over the original."""
    done = {}
    for c in df.columns:
        if columns:
            if c not in columns:
                continue
        elif not (pd.api.types.is_numeric_dtype(df[c]) and not pd.api.types.is_bool_dtype(df[c])):
            continue
        numbers = [n for n in (_dh_plain_number(v) for v in df[c].tolist()) if n is not None]
        if not numbers:
            continue
        ordered = sorted(numbers)
        if method == "size":
            if not size > 0:
                continue
            first = start if start is not None and math.isfinite(start) else (0 if ordered[0] >= 0 else math.floor(ordered[0] / size) * size)
            done[c] = ("size", first)
            continue
        if method == "equiwidth":
            step = (ordered[-1] - ordered[0]) / bins
            edges = [ordered[0] + i * step for i in range(int(math.floor(bins)) + 1)]
        else:
            edges = [_dh_percentile(ordered, i / bins) for i in range(int(math.floor(bins)) + 1)]
            for i in range(1, len(edges)):
                if edges[i] <= edges[i - 1]:
                    edges[i] = edges[i - 1] + 2.220446049250313e-16
        done[c] = ("edges", edges)
    custom = bool(labels) and len(labels) == bins
    made = {}
    for c, (kind, plan) in done.items():
        values = []
        dealt = _dh_bin_ranks([_dh_plain_number(cell) for cell in df[c].tolist()], bins) if kind == "edges" and method == "equidepth" and ties == "split" else None
        for row, cell in enumerate(df[c].tolist()):
            v = _dh_plain_number(cell)
            if v is None:
                values.append(None)
            elif kind == "size":
                if as_label:
                    values.append(_dh_bin_label(_dh_bin_lower(v, size, plan), size, "auto" if label_style == "numbered" else label_style, plan))
                else:
                    values.append(math.floor(_dh_fixed10((v - plan) / size)))
            else:
                inner = [-math.inf] + plan[1:-1] + [math.inf]
                low, high = 0, len(inner) - 2
                while low < high:
                    mid = (low + high + 1) >> 1
                    if inner[mid] <= v:
                        low = mid
                    else:
                        high = mid - 1
                if dealt is not None:
                    low = dealt[row]
                if not as_label:
                    values.append(low)
                elif custom or label_style == "numbered":
                    values.append(labels[low] if custom else "bin_" + str(low))
                else:
                    values.append(_dh_edge_label(plan[low], plan[low + 1], label_style, low == len(plan) - 2))
        made[c] = pd.Series(values, index=df.index, dtype=object if as_label else "float64")
    if output == "new":
        names = {c: c + " (bins)" for c in made}
        out = df[[c for c in df.columns if c not in set(names.values())]].copy()
        for c in df.columns:
            if c in names:
                out[names[c]] = made[c]
        return out
    out = df.copy()
    for c, series in made.items():
        out[c] = series
    return out`,

  errors: String.raw`def _dh_readable(v, kind):
    """Whether a cell reads as a number, a date or a true/false. An empty cell holds nothing that could be wrong."""
    if _dh_null(v) or (isinstance(v, str) and v.strip(_DH_SPACE) == ""):
        return True
    if kind == "number":
        return _dh_plain_number(v) is not None
    if kind == "boolean":
        return _f_word(v) is not None
    return _dh_read_date(v, False) is not None


def _dh_remove_errors(df, columns, kind):
    """Remove the rows that have an error cell in the columns chosen."""
    bad = np.zeros(len(df), dtype=bool)
    for c in columns:
        if c in df.columns:
            bad |= np.array([not _dh_readable(v, kind) for v in df[c].tolist()], dtype=bool)
    return df[~bad].reset_index(drop=True)


def _dh_replace_errors(df, columns, kind, value):
    """Put a value (or nothing) in place of every error cell in the columns chosen."""
    out = df.copy()
    for c in columns:
        if c in df.columns:
            out[c] = pd.Series([v if _dh_readable(v, kind) else value for v in df[c].tolist()], index=df.index)
    return out`,

  dates: String.raw`_DH_MONTH_WORD = re.compile(r"\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b", re.I | re.ASCII)


def _dh_read_date(value, numbers_are_ms):
    """The date a cell holds: the usual written forms by the formula language's reader, then whatever pandas can read (a name month, an RFC date)."""
    if _f_is_number(value) and not _f_is_bool(value):
        return _f_moment(value) if numbers_are_ms and math.isfinite(float(value)) else None
    moment = _f_to_moment(value)
    if moment is not None:
        return moment
    if _dh_empty(value):
        return None
    text = str(value).strip(_DH_SPACE)
    if _F_DATE_ISO.match(text) or _F_DATE_US.match(text):
        return None  # written like a date but not one (30 February): not read as the next month, which would also depend on the time zone
    # Only text that names a month (with a day or a year), or is written year/month/day, goes to the general reader: a browser would read "12" or "Room 5" as a date.
    if not (_DH_MONTH_WORD.search(text) and re.search(r"\d", text)) and not re.match(r"\d{4}/\d{1,2}/\d{1,2}(?:\s|$)", text):
        return None
    try:
        parsed = pd.to_datetime(text)
    except (ValueError, TypeError, OverflowError):
        return None
    if pd.isna(parsed):
        return None
    if parsed.tzinfo is not None:
        parsed = parsed.tz_convert("UTC")
    return datetime(parsed.year, parsed.month, parsed.day, parsed.hour, parsed.minute, parsed.second)


def _dh_date_part(moment, part):
    if part == "year":
        return moment.year
    if part == "month":
        return moment.month
    if part == "day":
        return moment.day
    if part == "hour":
        return moment.hour
    if part == "minute":
        return moment.minute
    if part == "second":
        return moment.second
    if part == "weekday":
        return _f_js_weekday(moment)
    if part == "quarter":
        return (moment.month + 2) // 3
    if part == "month_name":
        return _F_MONTHS[moment.month - 1]
    if part == "week":
        return moment.isocalendar()[1]
    if part == "weekday_name":
        return _F_DAYS[_f_js_weekday(moment)]
    if part == "unix_ms":
        return _f_ms(moment)
    return 1 if _f_js_weekday(moment) in (0, 6) else 0


def _dh_extract_date_parts(df, columns, components, remove_original):
    """Year, month, day... of some date columns (every date-typed column when none are named), each as a new column."""
    targets = list(columns) if columns else [c for c in df.columns if pd.api.types.is_datetime64_any_dtype(df[c])]
    out = df.copy()
    for c in targets:
        if c not in df.columns:
            continue
        numbers_are_ms = pd.api.types.is_datetime64_any_dtype(df[c])
        moments = [_dh_read_date(v, numbers_are_ms) for v in df[c].tolist()]
        for part in components:
            out[c + "_" + part] = pd.Series([None if m is None else _dh_date_part(m, part) for m in moments], index=df.index, dtype=object if part in ("month_name", "weekday_name") else "float64")
    if remove_original:
        out = out.drop(columns=[c for c in targets if c in out.columns])
    return out


def _dh_date_difference(df, start, end, unit, output):
    """A new column with the whole days, months or years from one date to another; to today when there is no end column."""
    if start not in df.columns:
        return df
    stop = df[end] if end and end in df.columns else _f_fn_TODAY()
    out = df.copy()
    out[_dh_free_name(df, output)] = _f_fn_DATEDIFF(df[start], stop, unit)
    return out`,

  edits: String.raw`def _dh_edit_same(a, b):
    blank_a, blank_b = _dh_empty(a), _dh_empty(b)
    if blank_a or blank_b:
        return blank_a and blank_b
    return _dh_text(a) == _dh_text(b)


def _dh_edit_cells(df, edits):
    """Cells changed by hand: each edit applies to its own cell, found by the id it had (else by position), and only while the cell still holds what was edited."""
    out = df.copy()
    for e in edits:
        column = e["column"]
        if column not in out.columns:
            continue
        row = e["row"]
        key = e.get("key")
        if key is not None and key["column"] in out.columns:
            row = next((i for i, v in enumerate(out[key["column"]].tolist()) if _dh_edit_same(v, key["value"])), -1)
        if row < 0 or row >= len(out):
            continue
        at = out.columns.get_loc(column)
        if not _dh_edit_same(out.iat[row, at], e["from"]):
            continue
        out[column] = out[column].astype(object)
        out.iat[row, at] = e["to"]
    return out`,

  filters: String.raw`def _dh_filter_numbers(series):
    """The finite number each cell reads as, NaN for the others."""
    out = []
    for v in series.tolist():
        x = _dh_num(v)
        out.append(x if math.isfinite(x) else float("nan"))
    return out


def _dh_filter_top(series, n, largest):
    """The cells in the top (or bottom) n numbers of the column. The n-th number is the edge, so ties are kept."""
    xs = _dh_filter_numbers(series)
    numbers = sorted(x for x in xs if x == x)
    if not (n >= 1) or not numbers:
        return pd.Series([False] * len(xs), index=series.index, dtype=bool)
    k = int(min(n, len(numbers)))
    edge = numbers[-k] if largest else numbers[k - 1]
    return pd.Series([x == x and (x >= edge if largest else x <= edge) for x in xs], index=series.index, dtype=bool)


def _dh_filter_average(series, above):
    """The cells above (or below) the average of the column, by more than a hair so that a column of equal numbers has none."""
    xs = _dh_filter_numbers(series)
    numbers = [x for x in xs if x == x]
    if not numbers:
        return pd.Series([False] * len(xs), index=series.index, dtype=bool)
    mean = sum(numbers) / len(numbers)
    margin = 1e-9 * max(1.0, abs(mean))
    return pd.Series([x == x and (x > mean + margin if above else x < mean - margin) for x in xs], index=series.index, dtype=bool)


def _dh_filter_dates(series, mode, low, high, branches, keep_blank=False):
    """The cells whose calendar day is before / after / between days (as days since 1970-01-01), or inside a ticked year, month or day (written 2024, 2024-03, 2024-03-05)."""
    numbers_are_ms = pd.api.types.is_datetime64_any_dtype(series)
    hits = []
    for v in series.tolist():
        moment = _dh_read_date(v, numbers_are_ms)
        if moment is None:
            hits.append(mode == "in" and keep_blank and _dh_empty(v))
            continue
        day = (moment.replace(hour=0, minute=0, second=0, microsecond=0) - datetime(1970, 1, 1)).days
        if mode == "before":
            hits.append(low is not None and day < low)
        elif mode == "after":
            hits.append(low is not None and day > low)
        elif mode == "between":
            hits.append(low is not None and high is not None and low <= day <= high)
        else:
            written = "%04d-%02d-%02d" % (moment.year, moment.month, moment.day)
            hits.append(any(written.startswith(b) for b in branches))
    return pd.Series(hits, index=series.index, dtype=bool)`,
  analysis: String.raw`def _dh_numeric_columns(df, columns):
    """The columns asked for, or every column that holds numbers."""
    if columns:
        return list(columns)
    return [c for c in df.columns if pd.api.types.is_numeric_dtype(df[c]) and not pd.api.types.is_bool_dtype(df[c])]


def _dh_describe_statistics(df, columns, confidence, layout):
    """The descriptive statistics of number columns, as Excel's Descriptive Statistics tool gives them (sample forms: standard deviation, variance, skewness, kurtosis)."""
    from scipy import stats as _st
    names = [
        "Count", "Missing", "Mean", "Standard error", "Median", "Mode", "Standard deviation", "Sample variance", "Kurtosis", "Skewness", "Range", "Minimum",
        "First quartile", "Third quartile", "Maximum", "Sum", "Confidence level (%.1f%%)" % (confidence * 100),
    ]
    results = {}
    for name in _dh_numeric_columns(df, columns):
        x = pd.to_numeric(df[name], errors="coerce")
        v = x.dropna()
        n = len(v)
        counts = v.value_counts(sort=False)
        mode = next((value for value in v if counts[value] > 1 and counts[value] == counts.max()), None)
        results[name] = [
            n, len(x) - n, v.mean() if n else None, v.sem() if n > 1 else None, v.median() if n else None, mode,
            v.std() if n > 1 else None, v.var() if n > 1 else None, v.kurt() if n > 3 else None, v.skew() if n > 2 else None,
            v.max() - v.min() if n else None, v.min() if n else None, v.quantile(0.25) if n else None, v.quantile(0.75) if n else None,
            v.max() if n else None, v.sum() if n else None,
            _st.t.ppf(1 - (1 - confidence) / 2, n - 1) * v.std() / math.sqrt(n) if n > 1 else None,
        ]
    if layout == "columns-down":
        out = pd.DataFrame(results, index=names).T
        out.insert(0, "column", out.index)
        return out.reset_index(drop=True)
    out = pd.DataFrame(results, index=names)
    out.insert(0, "statistic", out.index)
    return out.reset_index(drop=True)


def _dh_correlation_matrix(df, columns, method, layout):
    """The correlation of every pair of number columns (rows where both have a number), as a matrix or as pairs with p-values."""
    from scipy import stats as _st
    names = _dh_numeric_columns(df, columns)
    data = df[names].apply(pd.to_numeric, errors="coerce")
    if layout == "pairs":
        rows = []
        for i, a in enumerate(names):
            for b in names[i + 1:]:
                both = data[[a, b]].dropna()
                n = len(both)
                if n < 3:
                    rows.append([a, b, None, None, n])
                    continue
                test = {"pearson": _st.pearsonr, "spearman": _st.spearmanr, "kendall": _st.kendalltau}[method]
                result = test(both[a], both[b])
                rows.append([a, b, float(result[0]), float(result[1]), n])
        return pd.DataFrame(rows, columns=["column_a", "column_b", "correlation", "p_value", "rows_used"])
    matrix = data.corr(method=method, min_periods=3)
    matrix.insert(0, "column", matrix.index)
    return matrix.reset_index(drop=True)


def _dh_generate_sequence(kind, name, start, stop, step, start_date, end_date, unit):
    """A column of numbers or dates, replacing the table."""
    if kind == "numbers":
        values = []
        i = 0
        while (start + i * step <= stop + 1e-12) if step > 0 else (start + i * step >= stop - 1e-12):
            values.append(round(start + i * step, 12))
            i += 1
        return pd.DataFrame({name: values})
    first = pd.Timestamp(start_date)
    last = pd.Timestamp(end_date)
    offsets = {"day": pd.DateOffset(days=1), "week": pd.DateOffset(weeks=1), "month": pd.DateOffset(months=1), "quarter": pd.DateOffset(months=3), "year": pd.DateOffset(years=1)}
    values = []
    k = 0
    while True:
        moment = first + (offsets[unit] * k if unit in ("day", "week") else pd.DateOffset(months={"month": 1, "quarter": 3, "year": 12}[unit] * k))
        if moment > last:
            break
        values.append(moment.strftime("%Y-%m-%d"))
        k += 1
    return pd.DataFrame({name: values})


def _dh_lorenz_curve(df, column, output):
    """The Lorenz curve of an amount (the share held by the smallest rows) or its summary with the Gini coefficient."""
    x = pd.to_numeric(df[column], errors="coerce").dropna().sort_values().reset_index(drop=True)
    n = len(x)
    if n == 0:
        raise ValueError("There are no numbers in the column.")
    if (x < 0).any():
        raise ValueError("The Lorenz curve needs amounts that are not negative.")
    total = float(x.sum())
    gini = (2 * float(((x.index + 1) * x).sum())) / (n * total) - (n + 1) / n if total else 0.0
    if output == "summary":
        def share(a, b):
            return float(x.iloc[int(math.floor(a * n + 0.5)):int(math.floor(b * n + 0.5))].sum()) / total if total else 0.0
        return pd.DataFrame({"rows": [n], "total": [total], "gini": [gini], "top_10_share": [share(0.9, 1)], "bottom_50_share": [share(0, 0.5)]})
    population = (x.index + 1) / n
    cumulative = x.cumsum() / total if total else population
    return pd.DataFrame({"rank": x.index + 1, "amount": x, "cumulative_population": population, "cumulative_share": cumulative, "equality_line": population})


def _dh_kaplan_meier(df, duration, event, group):
    """The Kaplan-Meier survival curve (Greenwood standard error, 95% interval on the log-log scale), one curve for each group."""
    def truthy(v):
        if v is None or v == "" or (isinstance(v, float) and math.isnan(v)):
            return None
        if isinstance(v, (bool, int, float)):
            return bool(v)
        t = str(v).strip().lower()
        if t in ("true", "yes", "y", "1", "event", "died", "churned"):
            return True
        if t in ("false", "no", "n", "0", "censored", "alive", "active"):
            return False
        return None
    rows = []
    parts = list(df.groupby(group, dropna=False, sort=False)) if group else [(None, df)]
    for key, part in parts:
        t = pd.to_numeric(part[duration], errors="coerce")
        e = part[event].map(truthy)
        keep = t.notna() & e.notna()
        times = [float(v) for v in t[keep]]
        events = [bool(v) for v in e[keep]]
        at_risk = len(times)
        s = 1.0
        green = 0.0
        label = "(blank)" if group and pd.isna(key) else str(key)
        for time in sorted(set(times)):
            idx = [i for i, v in enumerate(times) if v == time]
            d = sum(1 for i in idx if events[i])
            c = len(idx) - d
            if d:
                s *= 1 - d / at_risk
                green += d / (at_risk * (at_risk - d)) if at_risk - d > 0 else 0.0
            if d or c:
                lower = upper = s
                if 0 < s < 1 and green > 0:
                    ll = math.log(-math.log(s))
                    se_ll = math.sqrt(green) / abs(math.log(s))
                    lower = math.exp(-math.exp(ll + 1.959964 * se_ll))
                    upper = math.exp(-math.exp(ll - 1.959964 * se_ll))
                rows.append(([label] if group else []) + [time, at_risk, d, c, s, s * math.sqrt(green), lower, upper])
            at_risk -= len(idx)
    columns = ([group] if group else []) + ["time", "at_risk", "events", "censored", "survival", "std_error", "ci_lower", "ci_upper"]
    return pd.DataFrame(rows, columns=columns)


def _dh_sessionize(df, users, time_column, gap, unit, session_column):
    """A new session starts when the gap since the same user's previous event is longer than the limit."""
    per = {"seconds": 1, "minutes": 60, "hours": 3600}[unit]
    col = df[time_column]
    if pd.api.types.is_numeric_dtype(col):
        secs = pd.to_numeric(col, errors="coerce") * per
    else:
        when = pd.to_datetime(col, errors="coerce")
        secs = when.map(lambda moment: moment.timestamp() if pd.notna(moment) else float("nan")).astype(float)
    keys = list(zip(*[df[u] for u in users])) if users else [()] * len(df)
    groups = {}
    for i, key in enumerate(keys):
        if pd.notna(secs.iloc[i]):
            groups.setdefault(key, []).append(i)
    session = [None] * len(df)
    position = [None] * len(df)
    since = [None] * len(df)
    limit = gap * per
    for idx in groups.values():
        idx.sort(key=lambda i: (secs.iloc[i], i))
        current = 0
        inside = 0
        for n, i in enumerate(idx):
            span = None if n == 0 else secs.iloc[i] - secs.iloc[idx[n - 1]]
            if n == 0 or span > limit:
                current += 1
                inside = 0
            inside += 1
            session[i] = current
            position[i] = inside
            since[i] = None if span is None else span / per
    out = df.copy()
    out[session_column] = session
    out["event_in_session"] = position
    out[unit + "_since_previous"] = since
    return out


def _dh_flatten_hierarchy(df, id_column, parent_column, label_column, separator, prefix):
    """A parent-child table as its levels: the path from the top, the depth, and Level1 … LevelN."""
    def key(v):
        return "" if pd.isna(v) else str(v).strip()
    ids = [key(v) for v in df[id_column]]
    parents = [key(v) for v in df[parent_column]]
    row_of = {}
    for i, v in enumerate(ids):
        if v != "" and v not in row_of:
            row_of[v] = i
    labels = df[label_column] if label_column else df[id_column]
    chains = []
    for i in range(len(df)):
        chain = [i]
        seen = {i}
        at = i
        while parents[at] != "":
            nxt = row_of.get(parents[at])
            if nxt is None:
                break
            if nxt in seen:
                raise ValueError(f"The hierarchy loops: {ids[i]} is its own ancestor.")
            seen.add(nxt)
            chain.insert(0, nxt)
            at = nxt
        chains.append(chain)
    out = df.copy()
    out["path"] = [separator.join(ids[r] for r in c) for c in chains]
    out["depth"] = [len(c) for c in chains]
    for level in range(1, max([len(c) for c in chains] + [0]) + 1):
        out[f"{prefix}{level}"] = [labels.iloc[c[level - 1]] if len(c) >= level else None for c in chains]
    children = set(p for p in parents if p != "")
    out["is_leaf"] = [v not in children for v in ids]
    return out


def _dh_expand_rows(df, mode, count_column, start_column, end_column, unit, new_column):
    """One row turned into several: repeated by a count, or one row for each day, week or month between two dates."""
    if mode == "count":
        counts = pd.to_numeric(df[count_column], errors="coerce").fillna(0).clip(lower=0).astype(int)
        out = df.loc[df.index.repeat(counts)].copy()
        out[new_column or "copy"] = out.groupby(level=0).cumcount() + 1
        return out.reset_index(drop=True)
    rows = []
    for index, row in df.iterrows():
        first = pd.to_datetime(row[start_column], errors="coerce")
        last = pd.to_datetime(row[end_column], errors="coerce")
        if pd.isna(first) or pd.isna(last):
            continue
        k = 0
        while True:
            moment = first + (pd.DateOffset(days=k) if unit == "day" else pd.DateOffset(weeks=k) if unit == "week" else pd.DateOffset(months=k))
            if moment > last:
                break
            copy = row.copy()
            copy[new_column or "date"] = moment.strftime("%Y-%m-%d")
            rows.append(copy)
            k += 1
    return pd.DataFrame(rows).reset_index(drop=True) if rows else df.iloc[0:0].assign(**{new_column or "date": []})`,
};

export const TOOL_GROUP_ORDER = ["rows", "columns", "fill", "shape", "values", "derive", "text", "structure", "checks", "combine", "bin", "dates", "filters", "edits", "errors", "analysis"];

/** A value as a Python literal. */
const pyValue = (v: unknown): string => (v === null || v === undefined ? "None" : typeof v === "boolean" ? pyBool(v) : typeof v === "number" ? pyNum(v) : py(String(v)));

// ---- the emitters --------------------------------------------------------------------------------------------------------------------------

const call = (lines: string[], groups: string[], needsHelpers = false, runtime?: ToolStepResult["runtime"]): ToolStepResult => ({ lines, groups, needsHelpers, runtime });

function keepRows(step: PipelineStep): ToolStepResult | null {
  const p = step.params as Record<string, unknown>;
  if (numberOf(p.count, -1) < 0) return null;
  const part = text(p.part, "top");
  const args = [py(text(p.action, "keep")), py(part), Math.trunc(numberOf(p.count, 10)), Math.trunc(numberOf(p.start, 0)), Math.trunc(numberOf(p.skip, 1))];
  return call([`df = _dh_keep_rows(df, ${args.join(", ")})`], ["rows"]);
}

function groupBy(p: Record<string, unknown>): string {
  return pyList(names(p.groupBy));
}

export const TOOL_EMITTERS: Record<string, ToolEmitter> = {
  "reverse-rows": () => call(["df = df.iloc[::-1].reset_index(drop=True)"], []),
  "keep-rows": keepRows,
  "keep-duplicates": (step) => {
    const p = step.params as Record<string, unknown>;
    return call([`df = _dh_keep_duplicates(df, ${pyList(names(p.columns))}, ${py(text(p.keep, "all"))})`], ["rows"]);
  },
  "count-rows": (step) => call([`df = _dh_count_rows(df, ${py(text((step.params as Record<string, unknown>).outputName, "Rows") || "Rows")})`], ["rows"]),
  "drop-empty-records": (step) => {
    const p = step.params as Record<string, unknown>;
    const threshold = typeof p.threshold === "number" ? p.threshold : 1;
    return call([`df = _dh_drop_empty_records(df, ${py(text(p.direction, "both"))}, ${pyNum(threshold)})`], ["rows"]);
  },
  "drop-constant-columns": (step) => call([`df = _dh_drop_constant_columns(df, ${pyList(names((step.params as Record<string, unknown>).ignoreColumns))})`], ["rows"]),
  "duplicate-column": (step) => {
    const p = step.params as Record<string, unknown>;
    return call([`df = _dh_duplicate_column(df, ${py(first(p.column))}, ${py(text(p.outputName))})`], ["columns"]);
  },
  "index-column": (step) => {
    const p = step.params as Record<string, unknown>;
    return call([`df = _dh_index_column(df, ${py(text(p.outputName, "Index") || "Index")}, ${pyNum(numberOf(p.start, 1))}, ${pyNum(numberOf(p.step, 1))}, ${py(text(p.position, "start") === "end" ? "end" : "start")})`], ["columns"]);
  },
  "fill-forward-backward": (step) => {
    const p = step.params as Record<string, unknown>;
    const limit = typeof p.limit === "number" && p.limit > 0 ? String(p.limit) : "None";
    return call([`df = _dh_fill(df, ${py(text(p.direction, "forward"))}, ${pyList(names(p.columns))}, ${limit})`], ["fill"]);
  },
  transpose: (step) => call([`df = _dh_transpose(df, ${pyBool(!!(step.params as Record<string, unknown>).firstColumnAsHeaders)})`], ["shape"]),
  "demote-header": () => call(["df = _dh_demote_header(df)"], ["shape"]),
  "promote-header": (step) => {
    const row = (step.params as Record<string, unknown>).rowIndex;
    return call([`df = _dh_promote_header(df, ${typeof row === "number" ? Math.trunc(row) : 0})`], ["shape"]);
  },
  "round-numbers": (step) => {
    const p = step.params as Record<string, unknown>;
    const decimals = Math.max(0, Math.min(10, Math.trunc(numberOf(p.decimals, 0))));
    return call([`df = _dh_round_numbers(df, ${pyList(names(p.columns))}, ${decimals}, ${py(text(p.mode, "nearest"))})`], ["values"]);
  },
  "column-math": (step) => {
    const p = step.params as Record<string, unknown>;
    if (names(p.columns).length === 0) return null;
    return call([`df = _dh_column_math(df, ${pyList(names(p.columns))}, ${py(text(p.operation, "multiply"))}, ${pyNum(numberOf(p.value, 1))}, ${py(text(p.outputMode, "replace"))})`], ["values"]);
  },
  "find-replace": (step) => {
    const p = step.params as Record<string, unknown>;
    if (text(p.find) === "" || p.wildcards || p.everyColumn) return null;
    return call([`df = _dh_find_replace(df, ${pyList(names(p.columns))}, ${py(text(p.find))}, ${py(text(p.replaceWith))}, ${pyBool(!!p.matchCase)}, ${pyBool(!!p.wholeCell)})`], ["values"]);
  },
  "rank-column": (step) => {
    const p = step.params as Record<string, unknown>;
    if (first(p.column) === "") return null;
    return call([`df = _dh_rank(df, ${py(first(p.column))}, ${py(text(p.direction, "desc"))}, ${py(text(p.ties, "competition"))}, ${groupBy(p)}, ${py(text(p.outputName))})`], ["derive"]);
  },
  "running-total": (step) => {
    const p = step.params as Record<string, unknown>;
    if (first(p.column) === "") return null;
    return call([`df = _dh_running_total(df, ${py(first(p.column))}, ${groupBy(p)}, ${py(text(p.outputName))})`], ["derive"]);
  },
  "percent-of-total": (step) => {
    const p = step.params as Record<string, unknown>;
    if (first(p.column) === "") return null;
    return call([`df = _dh_percent_of_total(df, ${py(first(p.column))}, ${groupBy(p)}, ${pyBool(p.asPercent !== false)}, ${py(text(p.outputName))})`], ["derive"]);
  },
};

// ---- a regular expression, written for JavaScript, as Python ---------------------------------------------------------------------------------

/** The Python spelling of a JavaScript pattern, or null when it uses something with no safe equal (Unicode property escapes, the u flag, a class of \W). JavaScript's \d, \w and \b
 *  are ASCII only and its dot stops at four kinds of line break, so those are written out rather than left to Python's wider meanings. */
export function jsRegexToPython(pattern: string, flags: string): { pattern: string; flags: string } | null {
  if (/[uvd]/.test(flags)) return null;
  const multiline = flags.includes("m");
  const dotAll = flags.includes("s");
  const word = "A-Za-z0-9_";
  let out = "";
  let inClass = false;
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === "\\") {
      const next = pattern[++i];
      if (next === undefined) return null;
      if (next === "d") out += inClass ? "0-9" : "[0-9]";
      else if (next === "w") out += inClass ? word : `[${word}]`;
      else if (next === "D") {
        if (inClass) return null;
        out += "[^0-9]";
      } else if (next === "W") {
        if (inClass) return null;
        out += `[^${word}]`;
      } else if (next === "b" && !inClass) out += `(?:(?<=[${word}])(?![${word}])|(?<![${word}])(?=[${word}]))`;
      else if (next === "B" && !inClass) out += `(?:(?<=[${word}])(?=[${word}])|(?<![${word}])(?![${word}]))`;
      else if (next === "p" || next === "P") return null;
      else if (next === "k") {
        const m = /^<(\w+)>/.exec(pattern.slice(i + 1));
        if (!m) return null;
        out += `(?P=${m[1]})`;
        i += m[0].length;
      } else out += `\\${next}`;
      continue;
    }
    if (inClass) {
      if (c === "]") inClass = false;
      out += c;
      continue;
    }
    if (c === "[") {
      inClass = true;
      out += c;
      if (pattern[i + 1] === "^") out += pattern[++i];
      if (pattern[i + 1] === "]") return null; // [] and [^] mean something else in JavaScript than a leading ] does in Python
      continue;
    }
    if (c === "(" && pattern[i + 1] === "?" && pattern[i + 2] === "<" && pattern[i + 3] !== "=" && pattern[i + 3] !== "!") {
      out += "(?P<";
      i += 2;
      continue;
    }
    if (c === "." && !dotAll) out += "[^\\n\\r\\u2028\\u2029]";
    else if (c === "$" && !multiline) out += "(?!\\n)\\Z";
    else out += c;
  }
  const names = [flags.includes("i") ? "re.IGNORECASE" : "", multiline ? "re.MULTILINE" : "", dotAll ? "re.DOTALL" : ""].filter(Boolean);
  return { pattern: out, flags: names.length > 0 ? names.join(" | ") : "0" };
}

// ---- the second batch of emitters ------------------------------------------------------------------------------------------------------------

/** A JSON-shaped value written as a Python literal (null is None, true is True). */
function pyDict(value: unknown): string {
  if (value === null || value === undefined) return "None";
  if (typeof value === "boolean") return value ? "True" : "False";
  if (typeof value === "number") return pyNum(value);
  if (typeof value === "string") return py(value);
  if (Array.isArray(value)) return `[${value.map(pyDict).join(", ")}]`;
  return `{${Object.entries(value as Record<string, unknown>).map(([k, v]) => `${py(k)}: ${pyDict(v)}`).join(", ")}}`;
}

/** The positions of a fixed-width split: whole numbers above 0, in order, each once. */
function cutPoints(positions: unknown): number[] {
  const raw = Array.isArray(positions) ? positions : String(positions ?? "").split(/[\s,;]+/);
  return [...new Set(raw.map((p) => Number(p)).filter((n) => Number.isInteger(n) && n > 0))].sort((a, b) => a - b);
}

function secondTable(p: Record<string, unknown>): { id: string; load: string } | null {
  const id = text(p.secondaryDatasetId);
  return id === "" ? null : { id, load: `other = pd.read_csv(${py(`${id}.csv`)})  # the table picked in this step` };
}

const SECOND_BATCH: Record<string, ToolEmitter> = {
  "split-column": (step) => {
    const p = step.params as Record<string, unknown>;
    const column = first(p.column);
    const resultNames = names(p.resultColumnNames);
    if (column === "" || resultNames.length === 0) return null;
    const mode = text(p.mode, "delimiter");
    if (mode === "boundary") return null; // a split at a change of case or of digits and letters has no pandas view yet
    let pattern = "None";
    if (mode === "regex") {
      if (text(p.regex) === "") return null;
      const translated = jsRegexToPython(text(p.regex), "");
      if (!translated) return null;
      pattern = py(translated.pattern);
    }
    const cuts = mode === "fixedPositions" ? cutPoints(p.positions) : [];
    if (mode === "fixedPositions" && cuts.length === 0) return null;
    const size = mode === "everyN" ? Math.floor(Number(p.size)) : 0;
    if (mode === "everyN" && !(size >= 1)) return null;
    const occurrence = p.occurrence === "first" || p.occurrence === "last" ? p.occurrence : "each";
    const rows = p.into === "rows";
    return call([`df = _dh_split_column(df, ${py(column)}, ${py(mode)}, ${py(text(p.delimiter, ","))}, ${pattern}, ${JSON.stringify(cuts)}, ${pyList(resultNames)}, ${py(occurrence)}, ${size}, ${rows ? "True" : "False"})`], ["text"]);
  },
  "merge-columns": (step) => {
    const p = step.params as Record<string, unknown>;
    const columns = names(p.columns);
    if (columns.length < 2 || text(p.resultColumnName).trim() === "") return null;
    return call([`df = _dh_merge_columns(df, ${pyList(columns)}, ${py(text(p.separator, " "))}, ${py(text(p.resultColumnName).trim())}, ${pyBool(!!p.skipEmpty)}, ${pyBool(!!p.removeOriginal)})`], ["text"]);
  },
  "regex-extract": (step) => {
    const p = step.params as Record<string, unknown>;
    const column = first(p.column);
    if (column === "" || text(p.pattern) === "") return null;
    const translated = jsRegexToPython(text(p.pattern), text(p.flags).replace(/[gy]/g, ""));
    if (!translated) return null;
    const group = typeof p.groupIndex === "number" ? Math.trunc(p.groupIndex) : 1;
    const name = text(p.newColumnName, "extracted").trim() || "extracted";
    return call([`df = _dh_regex_extract(df, ${py(column)}, ${py(translated.pattern)}, ${translated.flags}, ${group}, ${py(name)}, ${pyBool(!!p.removeOriginal)})`], ["text"]);
  },
  "sanitize-column-names": (step) => call([`df = _dh_sanitize_names(df, ${py(text((step.params as Record<string, unknown>).style, "snake_case"))})`], ["text"]),
  "hash-column": (step) => {
    const columns = names((step.params as Record<string, unknown>).columns);
    return call([columns.length === 0 ? "# no columns picked: nothing is hashed" : `df = _dh_hash_columns(df, ${pyList(columns)})`], columns.length === 0 ? [] : ["text"]);
  },
  "format-column": (step) => {
    const p = step.params as Record<string, unknown>;
    return call([`# Format of ${py(first(p.column))} (${text(p.formatKind, "number")}): how it is shown, not what it holds. The values stay as they are.`], []);
  },
  melt: (step) => {
    const p = step.params as Record<string, unknown>;
    if (names(p.valueColumns).length === 0 && names(p.idColumns).length === 0) return null;
    if (text(p.valueSets).trim() !== "") return null; // unpivoting in pairs has no pandas view yet
    const varName = text(p.varName, "variable").trim() || "variable";
    const valueName = text(p.valueName, "value").trim() || "value";
    return call([`df = _dh_melt(df, ${pyList(names(p.idColumns))}, ${pyList(names(p.valueColumns))}, ${py(varName)}, ${py(valueName)})`], ["structure"]);
  },
  pivot: (step) => {
    const p = step.params as Record<string, unknown>;
    if (text(p.indexColumn) === "" || text(p.pivotColumn) === "" || text(p.valueColumn) === "") return null;
    // More value columns, totals, a fill value and a column for empty headers have no pandas view yet.
    if (names(p.extraValueColumns).length > 0 || (p.grandTotals && p.grandTotals !== "none") || text(p.fillValue).trim() !== "" || p.includeBlank === true) return null;
    return call([`df = _dh_pivot(df, ${py(text(p.indexColumn))}, ${py(text(p.pivotColumn))}, ${py(text(p.valueColumn))}, ${py(text(p.aggFn, "first"))})`], ["structure"]);
  },
  "assert-not-null": (step) => {
    const p = step.params as Record<string, unknown>;
    return call([`df = _dh_assert_not_null(df, ${pyList(names(p.columns))}, ${py(text(p.failureMode, "warn"))})`], ["checks"]);
  },
  "assert-range": (step) => {
    const p = step.params as Record<string, unknown>;
    const has = (v: unknown): v is number => typeof v === "number" && !Number.isNaN(v);
    if (!has(p.min) && !has(p.max)) return null;
    return call([`df = _dh_assert_range(df, ${pyList(names(p.columns))}, ${has(p.min) ? pyNum(p.min) : "None"}, ${has(p.max) ? pyNum(p.max) : "None"}, ${pyBool(p.inclusive !== false)}, ${py(text(p.failureMode, "warn"))})`], ["checks"]);
  },
  "assert-unique": (step) => {
    const p = step.params as Record<string, unknown>;
    return call([`df = _dh_assert_unique(df, ${pyList(names(p.columns))}, ${pyBool(!!p.compoundKey)}, ${py(text(p.failureMode, "warn"))})`], ["checks"]);
  },
  join: (step) => {
    const p = step.params as Record<string, unknown>;
    const second = secondTable(p);
    const pairs = Array.isArray(p.keyPairs) ? (p.keyPairs as { left?: string; right?: string }[]).filter((k) => k.left && k.right) : [];
    const mode = text(p.matchMode, "equal");
    if (!second || p.fuzzyMatch || mode === "spatial") return null;
    if (mode === "equal" ? pairs.length === 0 : mode === "position" ? false : mode === "range" ? !text(p.rangeValue) || !(text(p.rangeLow) || text(p.rangeHigh)) : !text(p.asofLeft) || !text(p.asofRight)) return null;
    const manual = (p.manualRenames && typeof p.manualRenames === "object" ? p.manualRenames : {}) as Record<string, string>;
    const match = mode === "equal" ? "None" : pyDict({ mode, rangeValue: text(p.rangeValue), rangeLow: text(p.rangeLow), rangeHigh: text(p.rangeHigh), rangeLowInclusive: p.rangeLowInclusive !== false, rangeHighInclusive: p.rangeHighInclusive !== false, rangeMultiple: text(p.rangeMultiple, "all"), asofLeft: text(p.asofLeft), asofRight: text(p.asofRight), asofDirection: text(p.asofDirection, "backward"), asofTolerance: numberOf(p.asofTolerance, 0), asofAllowExact: p.asofAllowExact !== false });
    return call([second.load, `df = _dh_join(df, other, ${pyDict(pairs.map((k) => ({ left: k.left, right: k.right })))}, ${py(text(p.joinType, "inner"))}, ${py(text(p.columnConflictResolution, "suffix_both"))}, ${pyDict(manual)}, ${match})`], ["combine"]);
  },
  union: (step) => {
    const p = step.params as Record<string, unknown>;
    const second = secondTable(p);
    if (!second || text(p.sourceColumnName).trim() !== "") return null;
    return call([second.load, `df = _dh_union(df, other, ${py(text(p.columnAlignment, "by_name"))}, ${py(text(p.schemaMismatchStrategy, "fill_null"))}, ${pyDict(p.columnMappings && typeof p.columnMappings === "object" ? p.columnMappings : {})}, ${py(text(p.mixedTypes) === "stop" ? "stop" : "text")})`], ["combine"]);
  },
};

const WHEN: Record<string, ToolEmitter> = {
  bin: (step) => {
    const p = step.params as Record<string, unknown>;
    const method = text(p.method, "size");
    if (method === "supervised") return null;
    if (method === "size" ? !(numberOf(p.binSize, 0) > 0) : !(numberOf(p.bins, 0) >= 2)) return null;
    const start = p.start === null || p.start === undefined || p.start === "" ? "None" : pyNum(Number(p.start));
    const labels = Array.isArray(p.labels) ? p.labels.map((l) => text(l)) : [];
    const asLabel = text(p.returnType, "label") === "label";
    const args = [py(method), pyNum(numberOf(p.bins, 5)), pyNum(numberOf(p.binSize, 0)), start, pyList(names(p.columns)), pyList(labels), pyBool(asLabel), py(text(p.labelStyle, "numbered")), py(text(p.outputMode, "replace")), py(method === "equidepth" && text(p.ties) === "split" ? "split" : "together")];
    return call([`df = _dh_bin(df, ${args.join(", ")})`], ["bin"]);
  },
  "edit-cells": (step) => {
    const edits = (Array.isArray((step.params as { edits?: unknown }).edits) ? ((step.params as { edits: unknown[] }).edits) : []).filter((e): e is Record<string, unknown> => !!e && typeof e === "object" && typeof (e as { column?: unknown }).column === "string" && typeof (e as { row?: unknown }).row === "number");
    if (edits.length === 0) return call([], []);
    const one = (e: Record<string, unknown>): string => {
      const key = e.key && typeof e.key === "object" ? (e.key as { column?: unknown; value?: unknown }) : null;
      const parts = [`"column": ${py(String(e.column))}`, `"row": ${Math.trunc(Number(e.row))}`];
      if (key && typeof key.column === "string") parts.push(`"key": {"column": ${py(key.column)}, "value": ${pyValue(key.value)}}`);
      parts.push(`"from": ${pyValue(e.from)}`, `"to": ${pyValue(e.to)}`);
      return `{${parts.join(", ")}}`;
    };
    return call([`df = _dh_edit_cells(df, [${edits.map(one).join(", ")}])`], ["edits"]);
  },
  "extract-date-parts": (step) => {
    const p = step.params as Record<string, unknown>;
    const components = Array.isArray(p.components) ? names(p.components) : ["year", "month", "day"];
    if (components.length === 0) return null;
    return call([`df = _dh_extract_date_parts(df, ${pyList(names(p.columns))}, ${pyList(components)}, ${pyBool(!!p.removeOriginal)})`], ["dates"], false, { formula: true, dates: true });
  },
  "date-difference": (step) => {
    const p = step.params as Record<string, unknown>;
    const start = first(p.startColumn);
    if (start === "") return null;
    const end = first(p.endColumn);
    const unit = text(p.unit, "day");
    const output = text(p.outputName) || (end ? `${unit}s from ${start} to ${end}` : `${unit}s since ${start}`);
    const countUnit = text(p.monthCount) === "calendar" && ["month", "quarter", "year"].includes(unit) ? `calendar-${unit}` : unit;
    return call([`df = _dh_date_difference(df, ${py(start)}, ${py(end)}, ${py(countUnit)}, ${py(output)})`], ["dates"], false, { formula: true, dates: true });
  },
};

/** A Filter rows condition that compares a cell with the rest of its column (top 10, above average) or reads dates, as a pandas expression for a boolean Series over `df`; null for
 *  the conditions the older per-row emitter in pandas.ts writes. */
export function filterMask(cond: FilterCondition): { expr: string; groups: string[]; runtime?: ToolStepResult["runtime"] } | null {
  const column = `df[${py(cond.column)}]`;
  switch (cond.operator) {
    case "top_n":
    case "bottom_n": {
      const raw = (cond.value ?? "").trim();
      const n = raw === "" ? Number.NaN : Math.floor(Number(raw));
      return { expr: `_dh_filter_top(${column}, ${pyNum(n)}, ${pyBool(cond.operator === "top_n")})`, groups: ["filters"] };
    }
    case "above_average":
    case "below_average":
      return { expr: `_dh_filter_average(${column}, ${pyBool(cond.operator === "above_average")})`, groups: ["filters"] };
    case "date_before":
    case "date_after": {
      const day = dayOfIso(cond.value);
      return { expr: `_dh_filter_dates(${column}, ${py(cond.operator === "date_before" ? "before" : "after")}, ${day === null ? "None" : day}, None, [])`, groups: ["dates", "filters"], runtime: { formula: true, dates: true } };
    }
    case "date_between": {
      const from = dayOfIso(cond.value);
      const to = dayOfIso(cond.valueTo);
      return { expr: `_dh_filter_dates(${column}, "between", ${from === null ? "None" : from}, ${to === null ? "None" : to}, [])`, groups: ["dates", "filters"], runtime: { formula: true, dates: true } };
    }
    case "date_in":
      return { expr: `_dh_filter_dates(${column}, "in", None, None, ${pyList((cond.values ?? []).filter((v) => parseDatePrefix(v) !== null))}${cond.includeBlank ? ", True" : ""})`, groups: ["dates", "filters"], runtime: { formula: true, dates: true } };
    default:
      return null;
  }
}

/** The helpers an error step needs: dates need the date reader, true/false the Yes/No words of the formula runtime. */
const errorRuntime = (kind: string): { groups: string[]; runtime?: ToolStepResult["runtime"] } =>
  kind === "date" ? { groups: ["errors", "dates"], runtime: { formula: true, dates: true } } : kind === "boolean" ? { groups: ["errors"], runtime: { formula: true } } : { groups: ["errors"] };

const ERRORS: Record<string, ToolEmitter> = {
  "remove-errors": (step) => {
    const p = step.params as Record<string, unknown>;
    if (names(p.columns).length === 0) return null;
    const kind = text(p.as, "number");
    const needs = errorRuntime(kind);
    return call([`df = _dh_remove_errors(df, ${pyList(names(p.columns))}, ${py(kind)})`], needs.groups, false, needs.runtime);
  },
  "replace-errors": (step) => {
    const p = step.params as Record<string, unknown>;
    if (names(p.columns).length === 0) return null;
    const kind = text(p.as, "number");
    const replacement = text(p.replaceWith);
    const value = replacement === "" ? "None" : kind === "number" && Number.isFinite(Number(replacement)) ? pyNum(Number(replacement)) : kind === "boolean" && /^(true|false)$/i.test(replacement.trim()) ? pyBool(replacement.trim().toLowerCase() === "true") : py(replacement);
    const needs = errorRuntime(kind);
    return call([`df = _dh_replace_errors(df, ${pyList(names(p.columns))}, ${py(kind)}, ${value})`], needs.groups, false, needs.runtime);
  },
};

// ---- statistics and generated rows -------------------------------------------------------------------------------------------------------------------
const ANALYSIS: Record<string, ToolEmitter> = {
  "describe-statistics": (step) => {
    const p = step.params as Record<string, unknown>;
    return call([`df = _dh_describe_statistics(df, ${pyList(names(p.columns))}, ${pyNum(numberOf(p.confidence, 0.95))}, ${py(text(p.layout, "statistics-down"))})`], ["analysis"]);
  },
  "correlation-matrix": (step) => {
    const p = step.params as Record<string, unknown>;
    return call([`df = _dh_correlation_matrix(df, ${pyList(names(p.columns))}, ${py(text(p.method, "pearson"))}, ${py(text(p.layout, "matrix"))})`], ["analysis"]);
  },
  "generate-sequence": (step) => {
    const p = step.params as Record<string, unknown>;
    const args = [py(text(p.kind, "numbers")), py(text(p.columnName, "value") || "value"), pyNum(numberOf(p.start, 1)), pyNum(numberOf(p.stop, 10)), pyNum(numberOf(p.step, 1)), py(text(p.startDate)), py(text(p.endDate)), py(text(p.unit, "day"))];
    return call([`df = _dh_generate_sequence(${args.join(", ")})`], ["analysis"]);
  },
  "lorenz-curve": (step) => {
    const p = step.params as Record<string, unknown>;
    return call([`df = _dh_lorenz_curve(df, ${py(first(p.valueColumn))}, ${py(text(p.output, "curve"))})`], ["analysis"]);
  },
  "kaplan-meier": (step) => {
    const p = step.params as Record<string, unknown>;
    return call([`df = _dh_kaplan_meier(df, ${py(first(p.durationColumn))}, ${py(first(p.eventColumn))}, ${first(p.groupColumn) ? py(first(p.groupColumn)) : "None"})`], ["analysis"]);
  },
  sessionize: (step) => {
    const p = step.params as Record<string, unknown>;
    return call([`df = _dh_sessionize(df, ${pyList(names(p.userColumns))}, ${py(first(p.timeColumn))}, ${pyNum(numberOf(p.gap, 30))}, ${py(text(p.unit, "minutes"))}, ${py(text(p.sessionColumn, "session_id") || "session_id")})`], ["analysis"]);
  },
  "flatten-hierarchy": (step) => {
    const p = step.params as Record<string, unknown>;
    return call([`df = _dh_flatten_hierarchy(df, ${py(first(p.idColumn))}, ${py(first(p.parentColumn))}, ${py(first(p.labelColumn))}, ${py(text(p.separator, "|") || "|")}, ${py(text(p.levelPrefix, "Level") || "Level")})`], ["analysis"]);
  },
  "expand-rows": (step) => {
    const p = step.params as Record<string, unknown>;
    return call([`df = _dh_expand_rows(df, ${py(text(p.mode, "count"))}, ${py(first(p.countColumn))}, ${py(first(p.startColumn))}, ${py(first(p.endColumn))}, ${py(text(p.unit, "day"))}, ${py(text(p.newColumn))})`], ["analysis"]);
  },
};

Object.assign(TOOL_EMITTERS, SECOND_BATCH, WHEN, ERRORS, ANALYSIS);
