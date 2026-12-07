// The date functions of the formula language, in Python: the same calendar rules as lib/formula/textDate.ts, helper for helper. Dates are written and read as text
// ("2021-03-05", "2021-03-05 10:11:12", or month first as "3/5/2021"), worked out as plain calendar dates with no time zone, so what the cell says is what is used.
// Needs FORMULA_PYTHON_RUNTIME (for the empty-cell and number rules). __tests__/live/formulaPandasParity.live.test.ts runs both over the same dates.

export const FORMULA_PYTHON_DATES = String.raw`import calendar
from datetime import datetime, timedelta

_F_EPOCH = datetime(1970, 1, 1)
_F_MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"]
_F_DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]
_F_DATE_ISO = re.compile(r"(\d{4})-(\d{1,2})-(\d{1,2})(?:[T\s](\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?\s*(?:Z|[+-]\d{2}:?\d{2})?", re.ASCII)
_F_DATE_US = re.compile(r"(\d{1,2})/(\d{1,2})/(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?", re.ASCII)
_F_DATE_TIME = re.compile(r"[T\s]\d{1,2}:\d{2}", re.ASCII)
_F_UNITS = {"d": "day", "days": "day", "w": "week", "weeks": "week", "m": "month", "months": "month", "q": "quarter", "quarters": "quarter", "y": "year", "years": "year",
            "yy": "year", "yyyy": "year", "h": "hour", "hours": "hour", "n": "minute", "minutes": "minute", "minute": "minute", "s": "second", "seconds": "second"}


def _f_ms(moment):
    return (moment - _F_EPOCH) // timedelta(milliseconds=1)


def _f_moment(ms):
    return _F_EPOCH + timedelta(milliseconds=int(ms))


def _f_date_build(y, mo, d, h, mi, s):
    """A calendar date that really exists (no 31 February), or None. Years 0 to 99 mean 1900 to 1999, as in JavaScript's Date.UTC."""
    if mo < 1 or mo > 12 or d < 1 or d > 31 or h > 23 or mi > 59 or s > 59:
        return None
    try:
        return datetime(1900 + y if 0 <= y <= 99 else y, mo, d, h, mi, s)
    except ValueError:
        return None


def _f_to_moment(v):
    """The date a cell holds, as the calendar clock reads it, or None when it is not one."""
    if _f_blank(v):
        return None
    if isinstance(v, datetime):
        return datetime(v.year, v.month, v.day, v.hour, v.minute, v.second)
    if _f_is_number(v) or _f_is_bool(v):
        return None
    s = str(v).strip(_F_SPACE)
    m = _F_DATE_ISO.fullmatch(s)
    if m:
        return _f_date_build(int(m.group(1)), int(m.group(2)), int(m.group(3)), int(m.group(4) or 0), int(m.group(5) or 0), int(m.group(6) or 0))
    m = _F_DATE_US.fullmatch(s)
    if m:
        return _f_date_build(int(m.group(3)), int(m.group(1)), int(m.group(2)), int(m.group(4) or 0), int(m.group(5) or 0), int(m.group(6) or 0))
    return None


def _f_date_text(moment, with_time=False):
    """The text a date is written as: the date alone when it has no time of day."""
    date = "%04d-%02d-%02d" % (moment.year, moment.month, moment.day)
    return date + " %02d:%02d:%02d" % (moment.hour, moment.minute, moment.second) if with_time or moment.hour or moment.minute or moment.second else date


def _f_js_weekday(moment):
    return (moment.weekday() + 1) % 7


def _f_days_in(y, mo):
    return calendar.monthrange(y, mo)[1]


def _f_add_months(moment, months):
    """Whole months later, stopping at the end of a shorter month: 31 January plus one month is 28 (or 29) February."""
    total = moment.year * 12 + (moment.month - 1) + int(months)
    y, mo = total // 12, total % 12 + 1
    return datetime(y, mo, min(moment.day, _f_days_in(y, mo)), moment.hour, moment.minute, moment.second)


def _f_unit(v, fallback="day"):
    u = "-".join(_f_to_text(v).strip(_F_SPACE).lower().replace("_", " ").split())
    if u.startswith("calendar-") and u.rstrip("s") in ("calendar-month", "calendar-quarter", "calendar-year"):
        return u.rstrip("s")
    return fallback if u == "" else _F_UNITS.get(u, u)


def _f_date_add(moment, n, unit):
    if unit == "day":
        return _f_moment(_f_ms(moment) + n * 86400000)
    if unit == "week":
        return _f_moment(_f_ms(moment) + n * 7 * 86400000)
    if unit in ("month", "quarter", "year"):
        return _f_add_months(moment, n * {"month": 1, "quarter": 3, "year": 12}[unit])
    if unit == "hour":
        return _f_moment(_f_ms(moment) + n * 3600000)
    if unit == "minute":
        return _f_moment(_f_ms(moment) + n * 60000)
    if unit == "second":
        return _f_moment(_f_ms(moment) + n * 1000)
    return None


def _f_date_diff(a, b, unit):
    """Whole units from a to b, counting only completed ones; negative when b is before a."""
    sign = -1 if b < a else 1
    start, end = (a, b) if sign == 1 else (b, a)
    span = _f_ms(end) - _f_ms(start)
    for name, size in (("second", 1000), ("minute", 60000), ("hour", 3600000), ("day", 86400000), ("week", 7 * 86400000)):
        if unit == name:
            return float(sign * (span // size))
    if unit in ("calendar-month", "calendar-quarter", "calendar-year"):
        if unit == "calendar-month":
            crossed = (end.year - start.year) * 12 + (end.month - start.month)
        elif unit == "calendar-quarter":
            crossed = end.year * 4 + (end.month - 1) // 3 - (start.year * 4 + (start.month - 1) // 3)
        else:
            crossed = end.year - start.year
        return float(sign * crossed)
    if unit in ("month", "quarter", "year"):
        months = (end.year - start.year) * 12 + (end.month - start.month)
        if _f_add_months(start, months) > end:
            months -= 1
        value = months if unit == "month" else months / 3 if unit == "quarter" else months / 12
        return float(sign * math.trunc(value))
    return None


def _f_date_trunc(moment, unit):
    if unit == "year":
        return datetime(moment.year, 1, 1)
    if unit == "quarter":
        return datetime(moment.year, (moment.month - 1) // 3 * 3 + 1, 1)
    if unit == "month":
        return datetime(moment.year, moment.month, 1)
    if unit == "week":
        return datetime(moment.year, moment.month, moment.day) - timedelta(days=moment.weekday())
    if unit == "day":
        return datetime(moment.year, moment.month, moment.day)
    if unit == "hour":
        return datetime(moment.year, moment.month, moment.day, moment.hour)
    if unit == "minute":
        return datetime(moment.year, moment.month, moment.day, moment.hour, moment.minute)
    if unit == "second":
        return moment
    return None


def _f_part(pick, kind="float"):
    def run(x):
        def one(v):
            moment = _f_to_moment(v)
            return None if moment is None else pick(moment)
        return _f_each(one, x, kind=kind)
    return run


_f_fn_YEAR = _f_part(lambda m: float(m.year))
_f_fn_QUARTER = _f_part(lambda m: float((m.month + 2) // 3))
_f_fn_MONTH = _f_part(lambda m: float(m.month))
_f_fn_MONTHNAME = _f_part(lambda m: _F_MONTHS[m.month - 1], "object")
_f_fn_DAY = _f_part(lambda m: float(m.day))
_f_fn_HOUR = _f_part(lambda m: float(m.hour))
_f_fn_MINUTE = _f_part(lambda m: float(m.minute))
_f_fn_SECOND = _f_part(lambda m: float(m.second))
_f_fn_WEEKNUM = _f_part(lambda m: float(m.isocalendar()[1]))
_f_fn_DAYNAME = _f_part(lambda m: _F_DAYS[_f_js_weekday(m)], "object")


def _f_fn_WEEKDAY(x, mode=None):
    # As the engine: 1 (the default) Sunday is 1, 2 Monday is 1, 3 Monday is 0, 11 to 17 the week starts on Monday ... Sunday; any other type gives an empty cell.
    def one(v, k):
        moment = _f_to_moment(v)
        if moment is None:
            return None
        wd = _f_js_weekday(moment)
        kind = 1 if k is None or _f_blank(k) else _f_to_number(k)
        if kind is None or kind != kind:
            return None
        kind = int(kind)
        if kind == 1:
            return float(wd + 1)
        if kind == 2:
            return float((wd + 6) % 7 + 1)
        if kind == 3:
            return float((wd + 6) % 7)
        if 11 <= kind <= 17:
            return float((wd - (kind - 10) + 7) % 7 + 1)
        return None
    return _f_each(one, x, mode, kind="float")


def _f_fn_TODAY():
    now = datetime.now()
    return _f_date_text(datetime(now.year, now.month, now.day))


def _f_fn_NOW():
    now = datetime.now()
    return _f_date_text(datetime(now.year, now.month, now.day, now.hour, now.minute, now.second), True)


def _f_fn_DATE(y, mo, d):
    def one(a, b, c):
        ys, ms_, ds = _f_to_number(a), _f_to_number(b), _f_to_number(c)
        if ys is None or ms_ is None or ds is None:
            return None
        try:
            total = int(ys) * 12 + (int(ms_) - 1)
            yy, mm = total // 12, total % 12 + 1
            return _f_date_text(datetime(1900 + yy if 0 <= yy <= 99 else yy, mm, 1) + timedelta(days=int(ds) - 1))
        except (ValueError, OverflowError):
            return None
    return _f_each(one, y, mo, d)


def _f_fn_DATEVALUE(x):
    def one(v):
        moment = _f_to_moment(v)
        return None if moment is None else _f_date_text(_f_date_trunc(moment, "day"))
    return _f_each(one, x)


def _f_fn_DATEADD(x, n, unit=None):
    def one(v, k, u):
        moment = _f_to_moment(v)
        count = _f_to_number(k)
        if moment is None or count is None:
            return None
        try:
            moved = _f_date_add(moment, count, _f_unit(u))
        except (ValueError, OverflowError):
            return None
        return None if moved is None else _f_date_text(moved, bool(isinstance(v, str) and _F_DATE_TIME.search(v.strip(_F_SPACE))))
    return _f_each(one, x, n, unit)


def _f_fn_DATEDIFF(a, b, unit=None):
    def one(p, q, u):
        start, end = _f_to_moment(p), _f_to_moment(q)
        return None if start is None or end is None else _f_date_diff(start, end, _f_unit(u))
    return _f_each(one, a, b, unit, kind="float")


def _f_fn_EOMONTH(x, months=None):
    def one(v, k):
        moment = _f_to_moment(v)
        if moment is None:
            return None
        n = _f_to_number(k)
        try:
            moved = _f_add_months(moment, 0 if n is None else n)
            return _f_date_text(datetime(moved.year, moved.month, _f_days_in(moved.year, moved.month)))
        except (ValueError, OverflowError):
            return None
    return _f_each(one, x, months)


def _f_fn_DATETRUNC(x, unit=None):
    def one(v, u):
        moment = _f_to_moment(v)
        if moment is None:
            return None
        name = _f_unit(u)
        cut = _f_date_trunc(moment, name)
        return None if cut is None else _f_date_text(cut, name in ("hour", "minute", "second"))
    return _f_each(one, x, unit)
`;
