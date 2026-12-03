// The functions of the formula language that look at the rows around a row, in Python: RANK, RUNNINGTOTAL, PREVIOUS and the others of their family, groups of rows (OVER),
// CALCULATE, FIRST / LAST / CORREL, RAND and BIN. The same rules and the same arithmetic, step for step, as lib/formula/engine.ts (the sums are added one after the other,
// the variance is worked out in two passes), so a number agrees to the last digit. Needs FORMULA_PYTHON_RUNTIME for the empty-cell and number rules.
// __tests__/live/formulaPandasParity.live.test.ts runs both over the same awkward values.

export const FORMULA_PYTHON_ROWS = String.raw`import bisect
from decimal import ROUND_HALF_UP, localcontext


def _f_per_row(value, n):
    """A value for each of n rows: a column as it is, a single value repeated."""
    return value.tolist() if isinstance(value, pd.Series) else [value] * n


def _f_whole_of(value):
    """The number a value holds, rounded down; NaN when it is not a number (the engine's whole() for these functions)."""
    n = _f_to_number(value)
    return float("nan") if n is None else math.floor(n)


def _f_numbers_column(df, column):
    return [_f_to_number(v) for v in _f_col(df, column).tolist()]


def _f_across(name, df, column=None, argument=None):
    """ROWNUMBER, RANK, PERCENTRANK, NTILE, RUNNINGTOTAL, PERCENTOFTOTAL, MOVINGAVERAGE, PREVIOUS, NEXT and ZSCORE over the rows of df, in the order they are in."""
    n = len(df)
    if name == "ROWNUMBER":
        return pd.Series([float(i + 1) for i in range(n)], index=df.index, dtype="float64")
    cells = _f_col(df, column).tolist()
    numbers = [_f_to_number(v) for v in cells]
    present = sorted(x for x in numbers if x is not None)
    args = _f_per_row(argument, n)
    out = [None] * n
    if name == "RANK":
        # Equal values share a rank and leave a gap: 1, 2, 2, 4.
        for i in range(n):
            own = numbers[i]
            if own is None:
                continue
            out[i] = float(len(present) - bisect.bisect_right(present, own) + 1) if _f_truthy1(args[i]) else float(bisect.bisect_left(present, own) + 1)
    elif name == "PERCENTRANK":
        for i in range(n):
            own = numbers[i]
            if own is None:
                continue
            out[i] = 0.0 if len(present) <= 1 else bisect.bisect_left(present, own) / (len(present) - 1)
    elif name == "NTILE":
        indexed = sorted((x, i) for i, x in enumerate(numbers) if x is not None)
        place = {i: k for k, (x, i) in enumerate(indexed)}
        total = len(indexed)
        for i in range(n):
            tiles = _f_whole_of(args[i])
            if numbers[i] is None or not tiles >= 1:
                continue
            k = place.get(i, 0)
            small, extra = divmod(total, tiles)
            big = small + 1
            # Like SQL's NTILE: the first (N mod t) groups are one row larger.
            out[i] = float(k // big + 1) if k < extra * big else float(extra + (k - extra * big) // max(1, small) + 1)
    elif name == "RUNNINGTOTAL":
        # An empty cell stays empty and does not change the total.
        total = 0.0
        for i in range(n):
            if numbers[i] is None:
                continue
            total += numbers[i]
            out[i] = total
    elif name == "PERCENTOFTOTAL":
        total = 0.0
        for x in numbers:
            if x is not None:
                total += x
        for i in range(n):
            if numbers[i] is not None and total != 0:
                out[i] = numbers[i] / total
    elif name == "MOVINGAVERAGE":
        sums = [0.0]
        counts = [0]
        for x in numbers:
            sums.append(sums[-1] + (0.0 if x is None else x))
            counts.append(counts[-1] + (0 if x is None else 1))
        for i in range(n):
            size = _f_whole_of(args[i])
            if not size >= 1:
                continue
            start = max(0, i - size + 1)
            count = counts[i + 1] - counts[start]
            if count != 0:
                out[i] = (sums[i + 1] - sums[start]) / count
    elif name in ("PREVIOUS", "NEXT"):
        series = []
        for i in range(n):
            by = _f_whole_of(args[i])
            if not by >= 0:
                series.append(None)
                continue
            target = i - by if name == "PREVIOUS" else i + by
            cell = cells[target] if 0 <= target < n else None
            series.append(None if _f_is_null(cell) else cell)
        return pd.Series(series, index=df.index, dtype=object)
    else:
        # ZSCORE: how many standard deviations (of the sample) above the mean; nothing for a column that never changes.
        values = [x for x in numbers if x is not None]
        mean = 0.0
        total = 0.0
        for x in values:
            total += x
        if values:
            mean = total / len(values)
        squares = 0.0
        for x in values:
            squares += (x - mean) * (x - mean)
        spread = math.sqrt(squares / (len(values) - 1)) if len(values) > 1 else 0.0
        for i in range(n):
            if numbers[i] is not None and spread != 0:
                out[i] = (numbers[i] - mean) / spread
    return pd.Series([np.nan if v is None else v for v in out], index=df.index, dtype="float64")


def _f_first_last(name, df, column):
    """The first (or last) cell of the column that has a value, as it is in the column."""
    cells = _f_col(df, column).tolist()
    for cell in (cells if name == "FIRST" else reversed(cells)):
        if not _f_blank(cell):
            return cell
    return None


def _f_correl_value(v):
    if _f_blank(v):
        return None
    n = _f_to_number(v)
    if n is not None:
        return n
    w = _f_word(v)
    return None if w is None else (1.0 if w else 0.0)


def _f_correl(df, x_column, y_column):
    """Pearson's r over the rows where both columns have a value: two passes, the means first. Nothing for fewer than three rows or a column that never changes."""
    xs = [_f_correl_value(v) for v in _f_col(df, x_column).tolist()]
    ys = [_f_correl_value(v) for v in _f_col(df, y_column).tolist()]
    pairs = [(a, b) for a, b in zip(xs, ys) if a is not None and b is not None]
    if len(pairs) < 3:
        return None
    sa = 0.0
    sb = 0.0
    for a, b in pairs:
        sa += a
        sb += b
    mean_a = sa / len(pairs)
    mean_b = sb / len(pairs)
    covariance = 0.0
    variance_a = 0.0
    variance_b = 0.0
    for a, b in pairs:
        covariance += (a - mean_a) * (b - mean_b)
        variance_a += (a - mean_a) * (a - mean_a)
        variance_b += (b - mean_b) * (b - mean_b)
    try:
        denominator = math.sqrt(variance_a * variance_b)
    except (ValueError, OverflowError):
        return None
    if not denominator > 0 or not math.isfinite(denominator):
        return None
    return max(-1.0, min(1.0, covariance / denominator))


def _f_over(df, by, fn):
    """fn worked out for each group of rows that share a value in every column of by (an empty cell is a value): one answer per group, or one per row in it."""
    n = len(df)
    columns = [_f_col(df, name).tolist() for name in by]
    groups = {}
    for i in range(n):
        key = tuple("\x00" if _f_blank(column[i]) else _f_to_text(column[i]) for column in columns)
        groups.setdefault(key, []).append(i)
    out = [None] * n
    for positions in groups.values():
        answer = fn(df.iloc[positions])
        values = answer.tolist() if isinstance(answer, pd.Series) else [answer] * len(positions)
        for position, value in zip(positions, values):
            out[position] = value
    return pd.Series(out, index=df.index, dtype=object)


def _f_recurrence(df, step, first):
    """A formula that reads its own result for the row before (PREVIOUS_VALUE): worked out down the rows in order. step(one, previous) is the formula on a one-row table with the result before it; the first row starts from first(one)."""
    out = []
    previous = None
    for i in range(len(df)):
        one = df.iloc[i:i + 1]
        result = step(one, first(one) if i == 0 else previous)
        value = result.iloc[0] if isinstance(result, pd.Series) else result
        out.append(value)
        previous = value
    return pd.Series(out, index=df.index, dtype=object)


def _f_sub(value, keep):
    """The part of a column that is in the rows being worked on; a single value stays as it is."""
    return value[keep] if isinstance(value, pd.Series) else value


def _f_calc(df, keep, conditions, fn):
    """CALCULATE: fn worked out on the rows that meet every condition. None among the conditions (ALL, ALLEXCEPT) goes back to the rows being worked on before it."""
    base = np.ones(len(df), dtype=bool) if keep is None else keep
    current = base
    for condition in conditions:
        if condition is None:
            current = base
            continue
        truth = _f_truthy(condition)
        mask = truth.to_numpy(dtype=bool) if isinstance(truth, pd.Series) else np.full(len(df), bool(truth))
        current = current & mask
    return fn(df[current], current)


def _f_random_unit(n, slot):
    """A number from 0 up to (not including) 1 for each row: a fixed hash of the row's place and the RAND() of the formula, not a random generator."""
    place = np.arange(1, n + 1, dtype=np.uint64)
    mask = np.uint64(0xFFFFFFFF)
    t = ((place * np.uint64(0x9E3779B1)) & mask) ^ np.uint64((((slot + 1) * 0x85EBCA6B) & 0xFFFFFFFF) ^ 0x1B873593)
    t = ((t ^ (t >> np.uint64(16))) * np.uint64(0x85EBCA6B)) & mask
    t = ((t ^ (t >> np.uint64(13))) * np.uint64(0xC2B2AE35)) & mask
    t = t ^ (t >> np.uint64(16))
    return t.astype(np.float64) / 4294967296.0


def _f_rand(df, slot):
    return pd.Series(_f_random_unit(len(df), slot), index=df.index, dtype="float64")


def _f_randbetween(df, slot, low, high):
    n = len(df)
    units = _f_random_unit(n, slot).tolist()
    out = []
    for unit, a, b in zip(units, _f_per_row(low, n), _f_per_row(high, n)):
        x = _f_to_number(a)
        y = _f_to_number(b)
        if x is None or y is None:
            out.append(None)
            continue
        # The ends are doubles, as in JavaScript, so a range wider than 2^53 rounds the same way.
        start = float(math.ceil(min(x, y)))
        end = float(math.floor(max(x, y)))
        out.append(None if end < start else start + math.floor(unit * (end - start + 1)))
    return pd.Series([np.nan if v is None else v for v in out], index=df.index, dtype="float64")


# ---- BIN ------------------------------------------------------------------------------------------------------------------------------------

def _f_to_fixed10(x):
    """Number(x.toFixed(10)): the exact value of the double rounded to 10 decimals, halves away from zero, read back as a double."""
    if x != x or math.isinf(x) or abs(x) >= 1e21:
        return x
    with localcontext() as context:
        context.prec = 120
        return float(Decimal(x).quantize(Decimal(1).scaleb(-10), rounding=ROUND_HALF_UP))


def _f_clean_number(x):
    return _f_js_number(_f_to_fixed10(x))


def _f_is_whole(x):
    return float(_f_to_fixed10(x)).is_integer()


def _f_bin_label(lower, size, style, start):
    upper = lower + size
    whole = _f_is_whole(size) and _f_is_whole(start) and _f_is_whole(lower)
    chosen = ("range" if whole else "to") if style == "auto" else style
    if chosen == "start":
        return _f_clean_number(lower)
    if chosen == "range" and whole:
        return _f_clean_number(lower) + "–" + _f_clean_number(upper - 1)
    return _f_clean_number(lower) + " to <" + _f_clean_number(upper)


def _f_fn_BIN(value, size, start=None, style=None, last=None):
    """The name of the bin a value falls in, such as 6–11 for a size of 6; see lib/formula/binning.ts."""
    def one(v, s, st, sty, la):
        x = _f_to_number(v)
        width = _f_to_number(s)
        origin = 0.0 if _f_blank(st) else _f_to_number(st)
        top = None if _f_blank(la) else _f_to_number(la)
        if x is None or width is None or origin is None:
            return None
        word = (_f_to_text(sty) if sty is not None else "auto").lower()
        label_style = word if word in ("auto", "range", "to", "start") else "auto"
        placed = x - width / 2 if top is not None and x == top and width > 0 else x
        if not math.isfinite(placed) or not width > 0 or not math.isfinite(origin):
            return None
        index = math.floor(_f_to_fixed10(placed - origin) / width)
        return _f_bin_label(_f_to_fixed10(origin + index * width), width, label_style, origin)
    return _f_each(one, value, size, start, style, last)
`;
