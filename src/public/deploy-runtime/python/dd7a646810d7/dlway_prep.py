"""The prep program, in Python: what turns the values a visitor types into the numbers a model reads.

DLWAY's preprocessing has seventy transforms and a deployed app cannot carry them. What it carries is the program in dlway.json (signature.input.prep): about a dozen primitive steps,
each a plain statement of what one fitted step does to one row, written out with the numbers it learned. This is the interpreter. It is the Python side of lib/deploy/runtime/program.ts
and gives the same numbers for the same rows (scripts/deploy-python-check.py holds the two together on rows the JavaScript one answered).
"""

from __future__ import annotations

import math
import re
from datetime import datetime
from decimal import Decimal
from typing import Any, Dict, List, Optional

Row = Dict[str, Any]

_MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"]
_DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]
_YEAR_FIRST = re.compile(r"^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T\s](\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?\s*(?:Z|[+-]\d{2}:?\d{2})?$")
_MONTH_FIRST = re.compile(r"^(\d{1,2})/(\d{1,2})/(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$")
# What JavaScript's trim() takes off: its white space and line terminators.
_JS_SPACE = "\t\n\u000b\u000c\r                  　﻿"


def js_string(value: Any) -> str:
    """What JavaScript's String() makes of a cell: 5 for 5 (and for 5.0), "true" for True. Categories are matched by it."""
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, int):
        return str(value)
    if isinstance(value, float):
        if value != value:
            return "NaN"
        if value in (math.inf, -math.inf):
            return "Infinity" if value > 0 else "-Infinity"
        if value == int(value) and abs(value) < 1e21:
            return str(int(value))
        text = repr(value)
        magnitude = abs(value)
        if 1e-6 <= magnitude < 1e21:
            # Python writes 1e-05 where JavaScript writes 0.00001.
            return format(Decimal(text), "f")
        mantissa, _, exponent = text.partition("e")
        if exponent:
            number = int(exponent)
            return f"{mantissa}e{'+' if number >= 0 else '-'}{abs(number)}"
        return text
    return str(value)


def _build(year: int, month: int, day: int, hour: int, minute: int, second: int) -> Optional[datetime]:
    if month < 1 or month > 12 or day < 1 or day > 31 or hour > 23 or minute > 59 or second > 59:
        return None
    try:
        return datetime(year, month, day, hour, minute, second)
    except ValueError:  # 31 February is not a date
        return None


def read_date(value: Any) -> Optional[datetime]:
    """A date as the calendar clock reads it: 2021-03-05, 2021-03-05 10:11:12, 2021-03-05T10:11:12Z (the zone, if written, is not applied) and 3/5/2021 (month first)."""
    if not isinstance(value, str):
        return None
    text = value.strip(_JS_SPACE)
    if text == "":
        return None
    match = _YEAR_FIRST.match(text)
    if match:
        g = match.groups()
        return _build(int(g[0]), int(g[1]), int(g[2]), int(g[3] or 0), int(g[4] or 0), int(g[5] or 0))
    match = _MONTH_FIRST.match(text)
    if match:
        g = match.groups()
        return _build(int(g[2]), int(g[0]), int(g[1]), int(g[3] or 0), int(g[4] or 0), int(g[5] or 0))
    return None


def _unix_ms(moment: datetime) -> int:
    import calendar

    return calendar.timegm(moment.timetuple()) * 1000


def _date_part(moment: datetime, part: str) -> Any:
    weekday = (moment.weekday() + 1) % 7  # 0 is Sunday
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
        return weekday
    if part == "quarter":
        return (moment.month + 2) // 3
    if part == "unix_ms":
        return _unix_ms(moment)
    if part == "is_weekend":
        return 1 if weekday in (0, 6) else 0
    if part == "month_name":
        return _MONTHS[moment.month - 1]
    if part == "week":
        return moment.isocalendar()[1]
    if part == "weekday_name":
        return _DAYS[weekday]
    raise ValueError(f"Unknown date part {part}")


def words(value: str) -> List[str]:
    """The words of a text, as the TF-IDF step reads them: lower case, split at anything that is not a letter, digit or underscore."""
    return [word for word in re.split(r"\W+", value.lower(), flags=re.ASCII) if word]


def _is_number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def _title(value: str) -> str:
    return re.sub(r"(?:^|\s|-)\S", lambda m: m.group(0).upper(), value.lower())


def run_step(row: Row, step: dict) -> None:
    """Runs one step on a row, in place."""
    op = step["op"]
    column = step.get("column")
    if op == "fill":
        if row.get(column) is None:
            row[column] = step["value"]
    elif op == "affine":
        value = row.get(column)
        if _is_number(value):
            row[column] = step["add"] if step["div"] == 0 else ((value - step["sub"]) / step["div"]) * step["mul"] + step["add"]
    elif op == "clip":
        value = row.get(column)
        if _is_number(value):
            row[column] = step["lower"] if value < step["lower"] else step["upper"] if value > step["upper"] else value
    elif op == "flag":
        value = row.get(column)
        row[step["out"]] = _is_number(value) and (value < step["lower"] or value > step["upper"])
    elif op == "onehot":
        value = row.pop(column, None)
        categories, skip, names = step["categories"], step["skip"], step["names"]
        if value is None:
            for i in range(skip, len(categories)):
                row[names[i - skip]] = None
            return
        text = js_string(value)
        known = text in categories
        if not known and step["unknown"] == "error":
            raise ValueError(f'Unknown category "{text}" in column "{column}"')
        for i in range(skip, len(categories)):
            row[names[i - skip]] = 1 if known and text == categories[i] else 0
    elif op == "ordinal":
        value = row.get(column)
        if value is None:
            row[column] = None
            return
        text = js_string(value)
        row[column] = step["mapping"][text] if text in step["mapping"] else step["unknown"]
    elif op == "lookup":
        value = row.get(column)
        if value is None:
            return
        text = js_string(value)
        if text in step["table"]:
            row[column] = step["table"][text]
        elif step["fallback"] != "keep":
            row[column] = step["fallback"]
    elif op == "case":
        value = row.get(column)
        if not isinstance(value, str):
            return
        row[column] = value.lower() if step["to"] == "lowercase" else value.upper() if step["to"] == "uppercase" else _title(value)
    elif op == "trim":
        value = row.get(column)
        if not isinstance(value, str):
            return
        value = value.replace(" ", " ")
        row[column] = value.strip(_JS_SPACE) if step["mode"] == "both" else value.lstrip(_JS_SPACE) if step["mode"] == "left" else value.rstrip(_JS_SPACE)
    elif op == "dateParts":
        moment = read_date(row.get(column))
        if not step["keep"]:
            row.pop(column, None)
        for part, name in zip(step["parts"], step["names"]):
            row[name] = None if moment is None else _date_part(moment, part)
    elif op == "tfidf":
        value = row.pop(column, None)
        idf = step["idf"]
        weights = [0.0] * len(idf)
        if isinstance(value, str):
            counts: Dict[int, int] = {}
            for word in words(value):
                if word in step["vocab"]:
                    at = step["vocab"][word]
                    counts[at] = counts.get(at, 0) + 1
            for at, raw in counts.items():
                weights[at] = (math.log(1 + raw) if step["sublinear"] else raw) * idf[at]
            if step["l2"]:
                length = math.sqrt(sum(w * w for w in weights))
                if length > 0:
                    weights = [w / length for w in weights]
        for name, weight in zip(step["names"], weights):
            row[name] = weight
    elif op == "rename":
        if step["from"] in row:
            row[step["to"]] = row.pop(step["from"])
    else:
        raise ValueError(f"This runtime does not know the prep step {op}.")


def run_program(program: dict, raw: Row) -> List[float]:
    """Runs the program's steps on a row of raw values and returns the numbers the model reads, in its order. A column the model needs that the steps did not leave a number in is an error that names it."""
    row: Row = dict(raw)
    for step in program["steps"]:
        run_step(row, step)
    out: List[float] = []
    for name in program["output"]:
        value = row.get(name)
        if isinstance(value, bool):
            out.append(1.0 if value else 0.0)
        elif _is_number(value) and math.isfinite(value):
            out.append(float(value))
        else:
            raise ValueError(f'"{name}" is missing or is not a number after preparing the values, and the model needs a number for it.')
    return out
