// The Python a formula needs to run in pandas: the formula language's rules for empty cells, numbers written as text, Yes/No words, joining and adding, and its functions,
// as helpers (`_f_...`) that work on a whole column at a time. A formula is translated into calls of these by lib/formula/pandas.ts, which keeps the generated line
// short and readable (`_f_arith("*", _f_col(df, "price"), _f_col(df, "qty"))`) while the rules live here once.
//
// Every helper takes a pandas Series (a column) or a single value, and gives back a Series when it was given one. An empty cell is None or NaN. The rules are the
// ones in lib/formula/engine.ts and values.ts, helper for helper; __tests__/live/formulaPandasParity.live.test.ts runs both over the same awkward values in a real
// Python and compares them cell by cell. Plain text, no template substitutions: it is embedded in generated scripts as it is.

export const FORMULA_PYTHON_RUNTIME = String.raw`import math
import re
from decimal import Decimal

import numpy as np
import pandas as pd

# The characters JavaScript's trim() removes (Python's strip() would also remove a few others).
_F_SPACE = "\t\n\x0b\x0c\r \xa0                　﻿"
_F_NUMBER = re.compile(r"[-+]?(\d{1,3}(,\d{3})+(\.\d+)?|(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?)", re.ASCII)
_F_DECIMAL = re.compile(r"[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?", re.ASCII)
_F_TRUE_WORDS = ("true", "yes", "y", "t", "1", "on")
_F_FALSE_WORDS = ("false", "no", "n", "f", "0", "off")


# ---- reading one cell ----------------------------------------------------------------------------------------------------------------------

def _f_is_null(v):
    return v is None or v is pd.NA or v is pd.NaT or (isinstance(v, (float, np.floating)) and v != v)


def _f_is_bool(v):
    return isinstance(v, (bool, np.bool_))


def _f_is_number(v):
    return isinstance(v, (int, float, np.integer, np.floating)) and not _f_is_bool(v)


def _f_blank(v):
    """An empty cell: nothing, blank text, or NaN."""
    if _f_is_null(v):
        return True
    return isinstance(v, str) and v.strip(_F_SPACE) == ""


def _f_to_number(v):
    """The number a cell holds: numbers, numeric text (a thousands comma is allowed) and true/false as 1 and 0; None otherwise."""
    if _f_is_bool(v):
        return 1.0 if v else 0.0
    if _f_is_number(v):
        x = float(v)
        return x if math.isfinite(x) else None
    if not isinstance(v, str):
        return None
    t = v.strip(_F_SPACE)
    if not _F_NUMBER.fullmatch(t):
        return None
    x = float(t.replace(",", ""))
    return x if math.isfinite(x) else None


def _f_plain_number(v):
    """Like _f_to_number, but true/false are not numbers (comparisons use this)."""
    return None if _f_is_bool(v) else _f_to_number(v)


def _f_word(v):
    """true / false for True, False, Yes/No, Y/N, T/F, on/off, 1/0 (also 1.0); None for anything else."""
    if _f_is_bool(v):
        return bool(v)
    if _f_is_number(v):
        return True if v == 1 else False if v == 0 else None
    if not isinstance(v, str):
        return None
    w = v.strip(_F_SPACE).lower()
    if w == "":
        return None
    if w in _F_TRUE_WORDS:
        return True
    if w in _F_FALSE_WORDS:
        return False
    if _F_DECIMAL.fullmatch(w):
        x = float(w)
        if x == 1:
            return True
        if x == 0:
            return False
    return None


def _f_truthy1(v):
    if _f_is_bool(v):
        return bool(v)
    if _f_is_number(v):
        return v == v and v != 0
    if _f_blank(v):
        return False
    w = _f_word(v)
    return True if w is None else w


def _f_js_number(x):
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
        tail = "e" + ("+" if e >= 0 else "-") + str(abs(e))
        body = digits[0] + ("." + digits[1:] if k > 1 else "") + tail
    return sign + body


def _f_to_text(v):
    """The text of a cell: empty for an empty cell, true/false for a flag, a number as JavaScript writes it."""
    if _f_is_null(v):
        return ""
    if _f_is_bool(v):
        return "true" if v else "false"
    if _f_is_number(v):
        return _f_js_number(v)
    return str(v)


_F_NEAR = 8 * 2.220446049250313e-16  # eight units of the last place: 0.1 + 0.2 equals 0.3, as in Excel


def _f_near(x, y):
    """Two numbers that differ only in the last bits of a double."""
    return x == y or abs(x - y) <= _F_NEAR * max(abs(x), abs(y))


def _f_equals1(a, b):
    if _f_blank(a) or _f_blank(b):
        return _f_blank(a) and _f_blank(b)
    if _f_is_bool(a) or _f_is_bool(b):
        x = _f_word(a)
        y = _f_word(b)
        if x is not None and y is not None:
            return x == y
    x = _f_plain_number(a)
    y = _f_plain_number(b)
    if x is not None and y is not None:
        return _f_near(x, y)
    return _f_to_text(a) == _f_to_text(b)


def _f_compare1(a, b):
    """-1, 0 or 1; None when either side is empty. Numbers compare as numbers, anything else as text."""
    if _f_blank(a) or _f_blank(b):
        return None
    x = _f_plain_number(a)
    y = _f_plain_number(b)
    if x is not None and y is not None:
        return 0 if _f_near(x, y) else (-1 if x < y else 1)
    left = _f_to_text(a)
    right = _f_to_text(b)
    return -1 if left < right else 1 if left > right else 0


# ---- working on columns --------------------------------------------------------------------------------------------------------------------

def _f_col(df, name):
    """A column; a column that is not there reads as empty, as it does in the formula engine."""
    return df[name] if name in df.columns else pd.Series([None] * len(df), index=df.index, dtype=object)


def _f_each(fn, *args, kind="object"):
    """fn on each row of the arguments (a column, or a single value used for every row). A column comes back when any argument is one."""
    series = [a for a in args if isinstance(a, pd.Series)]
    if not series:
        return fn(*args)
    index = series[0].index
    n = len(index)
    columns = [a.tolist() if isinstance(a, pd.Series) else [a] * n for a in args]
    values = [fn(*row) for row in zip(*columns)]
    return pd.Series(values, index=index, dtype="float64" if kind == "float" else "bool" if kind == "bool" else object)


def _f_plain_numeric(x):
    """A number or a column of numbers (not true/false): the fast path for arithmetic and comparisons."""
    if isinstance(x, pd.Series):
        return pd.api.types.is_numeric_dtype(x.dtype) and not pd.api.types.is_bool_dtype(x.dtype)
    return _f_is_number(x)


def _f_numeric_like(x):
    if isinstance(x, pd.Series):
        return pd.api.types.is_numeric_dtype(x.dtype) or pd.api.types.is_bool_dtype(x.dtype)
    return _f_is_number(x) or _f_is_bool(x)


def _f_floats(x):
    """toNumber of a column or a single value: floats, NaN for an empty cell or text that is not a number."""
    if isinstance(x, pd.Series):
        if pd.api.types.is_numeric_dtype(x.dtype) or pd.api.types.is_bool_dtype(x.dtype):
            f = x.to_numpy(dtype="float64", na_value=np.nan)
            return pd.Series(np.where(np.isfinite(f), f, np.nan), index=x.index)
        return pd.Series([np.nan if n is None else n for n in (_f_to_number(v) for v in x.tolist())], index=x.index, dtype="float64")
    n = _f_to_number(x)
    return np.nan if n is None else n


def _f_nonzero(y):
    return y.where(y != 0) if isinstance(y, pd.Series) else (np.nan if y == 0 else y)


def _f_finite(r):
    if isinstance(r, pd.Series):
        return r.where(np.isfinite(r))
    return r if math.isfinite(r) else np.nan


def _f_arith(op, a, b):
    """a - b, a * b, a / b or a % b. An empty cell or text that is not a number gives an empty result; so does dividing by 0 or a result too large to hold."""
    x = _f_floats(a)
    y = _f_floats(b)
    with np.errstate(all="ignore"):
        if op == "+":
            r = x + y
        elif op == "-":
            r = x - y
        elif op == "*":
            r = x * y
        elif op == "/":
            r = x / _f_nonzero(y)
        else:
            r = np.fmod(x, _f_nonzero(y))
    return _f_finite(r)


def _f_neg(a):
    return -_f_floats(a)


def _f_plus(a, b):
    """a + b: text on either side joins; anything else adds. Which one is decided by the values."""
    if _f_numeric_like(a) and _f_numeric_like(b):
        return _f_arith("+", a, b)

    def one(x, y):
        text_x = isinstance(x, str) and not _f_blank(x) and _f_to_number(x) is None
        text_y = isinstance(y, str) and not _f_blank(y) and _f_to_number(y) is None
        if text_x or text_y:
            return _f_to_text(x) + _f_to_text(y)
        nx = _f_to_number(x)
        ny = _f_to_number(y)
        if nx is None or ny is None:
            return None
        r = nx + ny
        return r if math.isfinite(r) else None

    return _f_each(one, a, b)


def _f_truthy(x):
    if isinstance(x, pd.Series):
        if pd.api.types.is_bool_dtype(x.dtype):
            return x.fillna(False).astype(bool)
        if pd.api.types.is_numeric_dtype(x.dtype):
            return ((x != 0) & x.notna()).astype(bool)
        return _f_each(_f_truthy1, x, kind="bool")
    return _f_truthy1(x)


def _f_and(a, b):
    return _f_truthy(a) & _f_truthy(b) if isinstance(a, pd.Series) or isinstance(b, pd.Series) else (_f_truthy(a) and _f_truthy(b))


def _f_or(a, b):
    return _f_truthy(a) | _f_truthy(b) if isinstance(a, pd.Series) or isinstance(b, pd.Series) else (_f_truthy(a) or _f_truthy(b))


def _f_not(a):
    t = _f_truthy(a)
    return ~t if isinstance(t, pd.Series) else (not t)


def _f_nearly(x, y):
    """Element-wise _f_near for floats; false where either is empty."""
    return abs(x - y) <= _F_NEAR * np.maximum(abs(x), abs(y))


def _f_equal(a, b):
    if _f_plain_numeric(a) and _f_plain_numeric(b):
        x = _f_floats(a)
        y = _f_floats(b)
        both_empty = pd.isna(x) & pd.isna(y) if isinstance(x, pd.Series) or isinstance(y, pd.Series) else (x != x and y != y)
        return (x == y) | _f_nearly(x, y) | both_empty
    return _f_each(_f_equals1, a, b, kind="bool")


def _f_order(op, a, b):
    """a < b, a <= b, a > b or a >= b; false when either side is empty."""
    if _f_plain_numeric(a) and _f_plain_numeric(b):
        x = _f_floats(a)
        y = _f_floats(b)
        near = _f_nearly(x, y)
        return {"<": (x < y) & ~near, "<=": (x < y) | near, ">": (x > y) & ~near, ">=": (x > y) | near}[op]

    def one(p, q):
        c = _f_compare1(p, q)
        if c is None:
            return False
        return {"<": c < 0, "<=": c <= 0, ">": c > 0, ">=": c >= 0}[op]

    return _f_each(one, a, b, kind="bool")


def _f_choose(conds, values, other=None):
    """The value after the first true condition, else other: IF, IFS and SWITCH."""
    items = list(conds) + list(values) + [other]
    series = [i for i in items if isinstance(i, pd.Series)]
    if not series:
        for c, v in zip(conds, values):
            if c:
                return v
        return other
    index = series[0].index
    n = len(index)
    cond_lists = [c.tolist() if isinstance(c, pd.Series) else [c] * n for c in conds]
    value_lists = [v.tolist() if isinstance(v, pd.Series) else [v] * n for v in values]
    other_list = other.tolist() if isinstance(other, pd.Series) else [other] * n
    out = []
    for i in range(n):
        for k in range(len(cond_lists)):
            if cond_lists[k][i]:
                out.append(value_lists[k][i])
                break
        else:
            out.append(other_list[i])
    return pd.Series(out, index=index, dtype=object)


def _f_finish(x, df):
    """The column a Custom column makes: all numbers is a decimal column, all true/false a yes/no column, anything else text. Empty stays empty."""
    n = len(df)
    if isinstance(x, pd.Series) and pd.api.types.is_float_dtype(x.dtype):
        return x.where(np.isfinite(x)).astype("float64")
    values = x.tolist() if isinstance(x, pd.Series) else [x] * n
    cleaned = [None if _f_is_null(v) else bool(v) if _f_is_bool(v) else float(v) if _f_is_number(v) else str(v) for v in values]
    present = [v for v in cleaned if v is not None]
    index = x.index if isinstance(x, pd.Series) else df.index
    if present and all(isinstance(v, bool) for v in present):
        return pd.Series(pd.array(cleaned, dtype="boolean"), index=index)
    if all(isinstance(v, float) for v in present):
        return pd.Series(cleaned, index=index, dtype="float64")
    return pd.Series([_f_js_number(v) if isinstance(v, float) else (("true" if v else "false") if isinstance(v, bool) else v) for v in cleaned], index=index, dtype=object)


# ---- functions ------------------------------------------------------------------------------------------------------------------------------

def _f_fn_ABS(x):
    return np.abs(_f_floats(x))


def _f_fn_SIGN(x):
    return np.sign(_f_floats(x))


def _f_fn_FLOOR(x):
    return np.floor(_f_floats(x))


_f_fn_INT = _f_fn_FLOOR


def _f_fn_CEIL(x):
    return np.ceil(_f_floats(x))


def _f_fn_SQRT(x):
    v = _f_floats(x)
    with np.errstate(all="ignore"):
        return np.sqrt(v.where(v >= 0)) if isinstance(v, pd.Series) else (math.sqrt(v) if v >= 0 else np.nan)


def _f_fn_PI():
    return math.pi


def _f_digits(d):
    n = _f_to_number(d)
    return 0 if n is None else int(n)


_F_ROUNDING = {"nearest": "ROUND_HALF_UP", "up": "ROUND_CEILING", "down": "ROUND_FLOOR", "away": "ROUND_UP", "toward": "ROUND_DOWN"}


def _f_round_digits(x, digits, mode="nearest"):
    """Round on the digits of the number as it prints (1.005 gives 1.01), exact whatever the size. nearest: half away from zero; up and down: toward larger and
    smaller numbers; away and toward: from and toward zero. A number with no more decimals than asked for comes back as it is."""
    if x != x or math.isinf(x) or x == 0:
        return x
    exact = Decimal(repr(x))
    if -exact.as_tuple().exponent <= digits:
        return x
    kept = int(exact.scaleb(digits).to_integral_value(rounding=_F_ROUNDING[mode]))
    return float(Decimal(kept).scaleb(-digits))


def _f_rounder(mode):
    def run(x, digits=None):
        def one(v, d):
            n = _f_to_number(v)
            return None if n is None else _f_round_digits(n, 0 if digits is None else _f_digits(d), mode)
        return _f_each(one, x, digits, kind="float")
    return run


_f_fn_ROUND = _f_rounder("nearest")
_f_fn_ROUNDUP = _f_rounder("away")
_f_fn_ROUNDDOWN = _f_rounder("toward")
_f_fn_TRUNC = _f_fn_ROUNDDOWN


def _f_two(fn):
    def run(a, b):
        def one(p, q):
            x = _f_to_number(p)
            y = _f_to_number(q)
            if x is None or y is None:
                return None
            try:
                r = fn(x, y)
            except (ValueError, OverflowError, ZeroDivisionError):
                return None
            return r if r is not None and math.isfinite(r) else None
        return _f_each(one, a, b, kind="float")
    return run


def _f_js_round(v):
    r = math.floor(v)
    return float(r + 1) if v - r >= 0.5 else float(r)


_f_fn_MROUND = _f_two(lambda x, m: 0.0 if m == 0 else _f_js_round(x / m) * m)
_f_fn_POWER = _f_two(lambda x, y: math.pow(x, y))
_f_fn_MOD = _f_two(lambda x, y: None if y == 0 else math.fmod(math.fmod(x, y) + y, y))
_f_fn_QUOTIENT = _f_two(lambda x, y: None if y == 0 else float(math.trunc(x / y)))
_f_fn_ADD = _f_two(lambda x, y: x + y)
_f_fn_SUBTRACT = _f_two(lambda x, y: x - y)
_f_fn_MULTIPLY = _f_two(lambda x, y: x * y)


def _f_math1(fn):
    def run(x):
        def one(v):
            n = _f_to_number(v)
            if n is None:
                return None
            try:
                r = fn(n)
            except (ValueError, OverflowError):
                return None
            return r if math.isfinite(r) else None
        return _f_each(one, x, kind="float")
    return run


_f_fn_EXP = _f_math1(math.exp)
_f_fn_LN = _f_math1(lambda x: math.log(x) if x > 0 else float("nan"))
_f_fn_LOG10 = _f_math1(lambda x: math.log10(x) if x > 0 else float("nan"))
_f_fn_LOG2 = _f_math1(lambda x: math.log2(x) if x > 0 else float("nan"))
_f_fn_SIN = _f_math1(math.sin)
_f_fn_COS = _f_math1(math.cos)
_f_fn_TAN = _f_math1(math.tan)


def _f_fn_LOG(x, base=None):
    def one(v, b):
        n = _f_to_number(v)
        k = 10.0 if base is None else _f_to_number(b)
        if n is None or k is None or n <= 0 or k <= 0 or k == 1:
            return None
        return math.log(n) / math.log(k)
    return _f_each(one, x, base, kind="float")


def _f_fn_DIVIDE(a, b, fallback=None, has_fallback=False):
    def one(p, q, f):
        x = _f_to_number(p)
        y = _f_to_number(q)
        if x is None or y is None or y == 0:
            return f if has_fallback else None
        r = x / y
        return r if math.isfinite(r) else None
    return _f_each(one, a, b, fallback)


def _f_fn_CLAMP(x, low, high):
    def one(p, lo, hi):
        a = _f_to_number(p)
        b = _f_to_number(lo)
        c = _f_to_number(hi)
        return None if a is None or b is None or c is None else min(max(a, b), c)
    return _f_each(one, x, low, high, kind="float")


def _f_fn_MIN(*args):
    def one(*row):
        values = [n for n in (_f_to_number(v) for v in row) if n is not None]
        return min(values) if values else None
    return _f_each(one, *args, kind="float")


def _f_fn_MAX(*args):
    def one(*row):
        values = [n for n in (_f_to_number(v) for v in row) if n is not None]
        return max(values) if values else None
    return _f_each(one, *args, kind="float")


def _f_fn_LEN(x):
    return _f_each(lambda v: float(len(_f_to_text(v))), x, kind="float")


def _f_fn_UPPER(x):
    return _f_each(lambda v: _f_to_text(v).upper(), x)


def _f_fn_LOWER(x):
    return _f_each(lambda v: _f_to_text(v).lower(), x)


def _f_fn_TRIM(x, mode=None):
    def one(v, m):
        name = _f_to_text(m).strip(_F_SPACE).lower()
        trimmed = _f_to_text(v).strip(_F_SPACE)
        if name in ("", "all"):
            return re.sub(r" {2,}", " ", trimmed)
        return trimmed if name == "ends" else None
    return _f_each(one, x, mode)


def _f_fn_LEFT(x, n):
    def one(v, k):
        count = max(0, _f_to_number(k) or 0)
        return _f_to_text(v)[: int(count)]
    return _f_each(one, x, n)


def _f_fn_RIGHT(x, n):
    def one(v, k):
        count = max(0, _f_to_number(k) or 0)
        return "" if count == 0 else _f_to_text(v)[-int(count):]
    return _f_each(one, x, n)


def _f_fn_SUBSTRING(x, start, length=None, has_length=False):
    def one(v, s, ln):
        first = max(1, _f_to_number(s) or 1) - 1
        text = _f_to_text(v)
        if not has_length:
            return text[int(first):]
        return text[int(first): int(first + max(0, _f_to_number(ln) or 0))]
    return _f_each(one, x, start, length)


def _f_fn_REPLACE(x, search, replacement):
    def one(v, s, r):
        text = _f_to_text(v)
        find = _f_to_text(s)
        return _f_to_text(r).join(text) if find == "" else text.replace(find, _f_to_text(r))
    return _f_each(one, x, search, replacement)


def _f_fn_CONCAT(*args):
    return _f_each(lambda *row: "".join(_f_to_text(v) for v in row), *args) if args else ""


def _f_fn_CONTAINS(x, y):
    return _f_each(lambda a, b: _f_to_text(b).lower() in _f_to_text(a).lower(), x, y, kind="bool")


def _f_fn_STARTSWITH(x, y):
    return _f_each(lambda a, b: _f_to_text(a).lower().startswith(_f_to_text(b).lower()), x, y, kind="bool")


def _f_fn_ENDSWITH(x, y):
    return _f_each(lambda a, b: _f_to_text(a).lower().endswith(_f_to_text(b).lower()), x, y, kind="bool")


def _f_fn_ISNULL(x):
    return _f_each(_f_blank, x, kind="bool")


def _f_fn_IFNULL(a, b):
    return _f_choose([_f_fn_ISNULL(a)], [b], a)


def _f_fn_COALESCE(*args):
    return _f_choose([_f_not(_f_fn_ISNULL(a)) for a in args], list(args), None)


def _f_fn_AND(*args):
    out = True
    for a in args:
        out = _f_and(out, a)
    return out


def _f_fn_OR(*args):
    out = False
    for a in args:
        out = _f_or(out, a)
    return out


def _f_fn_XOR(*args):
    return _f_each(lambda *row: sum(1 for v in row if _f_truthy1(v)) % 2 == 1, *args, kind="bool") if args else False


def _f_fn_ISNUMBER(x):
    return _f_each(lambda v: (not _f_is_bool(v)) and _f_to_number(v) is not None, x, kind="bool")


def _f_fn_ISTEXT(x):
    return _f_each(lambda v: isinstance(v, str) and not _f_blank(v) and _f_to_number(v) is None, x, kind="bool")


def _f_fn_IN(x, *values):
    return _f_each(lambda v, *options: any(_f_equals1(v, o) for o in options), x, *values, kind="bool") if values else False


def _f_fn_BETWEEN(x, low, high):
    def one(v, lo, hi):
        a = _f_compare1(v, lo)
        b = _f_compare1(v, hi)
        return a is not None and b is not None and a >= 0 and b <= 0
    return _f_each(one, x, low, high, kind="bool")


# ---- whole-column functions -----------------------------------------------------------------------------------------------------------------

def _f_numbers_in(series):
    """The numbers among some cells: empty cells and text that is not a number are left out; true/false and Yes/No count as 1 and 0."""
    if pd.api.types.is_numeric_dtype(series.dtype) or pd.api.types.is_bool_dtype(series.dtype):
        f = series.to_numpy(dtype="float64", na_value=np.nan)
        return f[np.isfinite(f)]
    out = []
    for v in series.tolist():
        if _f_blank(v):
            continue
        n = _f_to_number(v)
        if n is not None:
            out.append(n)
            continue
        w = _f_word(v)
        if w is not None:
            out.append(1.0 if w else 0.0)
    return np.array(out, dtype="float64")


def _f_variance(values, population):
    mean = float(np.sum(values)) / len(values)
    squares = float(np.sum((values - mean) ** 2))
    if population:
        return squares / len(values)
    return squares / (len(values) - 1) if len(values) > 1 else 0.0


def _f_agg(name, df, column, argument=None, rows=None):
    """SUM, AVG, COUNT and the other whole-column functions. rows (a True/False column) limits them to the rows that meet a condition."""
    series = _f_col(df, column)
    if rows is not None:
        keep = rows if isinstance(rows, pd.Series) else pd.Series([bool(rows)] * len(df), index=df.index)
        series = series[keep.to_numpy(dtype=bool)]
    if name == "COUNT":
        return float(sum(1 for v in series.tolist() if not _f_blank(v)))
    if name == "COUNTBLANK":
        return float(sum(1 for v in series.tolist() if _f_blank(v)))
    if name == "DISTINCTCOUNT":
        return float(len({_f_to_text(v) for v in series.tolist() if not _f_blank(v)}))
    if name == "COUNTROWS":
        return float(len(series))
    values = _f_numbers_in(series)
    if len(values) == 0:
        return np.nan
    if name == "SUM":
        return float(np.sum(values))
    if name == "AVG":
        return float(np.sum(values)) / len(values)
    if name == "MIN":
        return float(np.min(values))
    if name == "MAX":
        return float(np.max(values))
    if name == "PRODUCT":
        out = 1.0
        for v in values:
            out *= float(v)
        return out
    if name in ("MEDIAN", "PERCENTILE"):
        ordered = np.sort(values)
        k = 0.5 if name == "MEDIAN" else min(1.0, max(0.0, 0.5 if argument is None or _f_to_number(argument) is None else _f_to_number(argument)))
        position = k * (len(ordered) - 1)
        low = int(math.floor(position))
        high = int(math.ceil(position))
        return float(ordered[low] + (ordered[high] - ordered[low]) * (position - low))
    if name == "MODE":
        counts = {}
        for v in values:
            counts[float(v)] = counts.get(float(v), 0) + 1
        best = float(values[0])
        for v, n in counts.items():
            if n > counts.get(best, 0) or (n == counts.get(best, 0) and v < best):
                best = v
        return best
    if name == "VAR":
        return _f_variance(values, False)
    if name == "VARP":
        return _f_variance(values, True)
    if name == "STDEV":
        return math.sqrt(_f_variance(values, False))
    return math.sqrt(_f_variance(values, True))
`;
