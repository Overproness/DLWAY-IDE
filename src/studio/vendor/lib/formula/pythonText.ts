// The text functions of the formula language, in Python: PROPER, CLEAN, TEXT, VALUE, FIND, SEARCH, TEXTBEFORE, TEXTAFTER, TEXTBETWEEN, SPLIT, TEXTJOIN, REPT, PADLEFT,
// PADRIGHT, EXACT and the three regular-expression functions. The same rules, helper for helper, as TEXT_FUNCTIONS in lib/formula/textDate.ts; a length or a position counts
// characters, an emoji being one. Needs FORMULA_PYTHON_RUNTIME (and FORMULA_PYTHON_DATES for TEXT, which also formats dates).
// A regular expression is written in JavaScript's dialect in a formula; lib/formula/regexPython.ts turns it into Python's when the code is made, so what runs here is a
// Python pattern. __tests__/live/formulaPandasParity.live.test.ts runs both over the same awkward values.

export const FORMULA_PYTHON_TEXT = String.raw`import unicodedata
from decimal import ROUND_HALF_UP, localcontext


def _f_word_char(ch):
    """A letter, a digit or an apostrophe: what keeps a word going in PROPER."""
    return unicodedata.category(ch)[0] in ("L", "N") or ch == "'"


def _f_fn_PROPER(x):
    def one(v):
        out = []
        previous = None
        for ch in _f_to_text(v).lower():
            capital = unicodedata.category(ch)[0] == "L" and (previous is None or not _f_word_char(previous))
            out.append(ch.upper() if capital else ch)
            previous = ch
        return "".join(out)
    return _f_each(one, x)


_F_CLEAN = re.compile("[\x00-\x1f\x7f-\x9f\u200b-\u200d\ufeff]")


def _f_fn_CLEAN(x):
    return _f_each(lambda v: _F_CLEAN.sub("", _f_to_text(v)), x)


_F_VALUE_JUNK = re.compile("[" + re.escape(_F_SPACE) + r",$€£¥₹]")
_F_VALUE_SHAPE = re.compile(r"[-+]?([0-9]+\.?[0-9]*|\.[0-9]+)([eE][-+]?[0-9]+)?")


def _f_fn_VALUE(x):
    """Text as a number: thousands commas, a currency sign and a trailing % are allowed (12% is 0.12)."""
    def one(v):
        raw = _f_to_text(v).strip(_F_SPACE)
        if raw == "":
            return None
        cleaned = _F_VALUE_JUNK.sub("", raw)
        if cleaned.endswith("%"):
            cleaned = cleaned[:-1]
        if not _F_VALUE_SHAPE.fullmatch(cleaned):
            return None
        n = float(cleaned) / 100 if raw.endswith("%") else float(cleaned)
        return n if math.isfinite(n) else None
    return _f_each(one, x, kind="float")


def _f_trunc_arg(v):
    n = _f_to_number(v)
    return None if n is None else math.trunc(n)


def _f_position(hay, needle, start):
    """Where needle first occurs in hay at or after the 1-based character start, counted from 1; None when it does not. Looking for nothing finds the place it starts."""
    skip = min(max(0, start - 1), len(hay))
    at = hay.find(needle, skip)
    return None if at < 0 else float(at + 1)


def _f_fn_FIND(needle, hay, start=None):
    def one(p, h, s):
        k = _f_trunc_arg(s)
        return _f_position(_f_to_text(h), _f_to_text(p), 1 if k is None else k)
    return _f_each(one, needle, hay, start, kind="float")


def _f_fn_SEARCH(needle, hay, start=None):
    def one(p, h, s):
        k = _f_trunc_arg(s)
        return _f_position(_f_to_text(h).lower(), _f_to_text(p).lower(), 1 if k is None else k)
    return _f_each(one, needle, hay, start, kind="float")


def _f_around(source, delimiter, instance, side):
    """The part of the text before or after the instance-th occurrence of the delimiter (counted from the end when negative)."""
    if delimiter == "" or instance == 0:
        return None
    positions = []
    at = source.find(delimiter)
    while at >= 0:
        positions.append(at)
        at = source.find(delimiter, at + len(delimiter))
    index = instance - 1 if instance > 0 else len(positions) + instance
    if index < 0 or index >= len(positions):
        return None
    chosen = positions[index]
    return source[:chosen] if side == "before" else source[chosen + len(delimiter):]


def _f_fn_TEXTBEFORE(x, delimiter, instance=None):
    def one(v, d, i):
        k = _f_trunc_arg(i)
        return _f_around(_f_to_text(v), _f_to_text(d), 1 if k is None else k, "before")
    return _f_each(one, x, delimiter, instance)


def _f_fn_TEXTAFTER(x, delimiter, instance=None):
    def one(v, d, i):
        k = _f_trunc_arg(i)
        return _f_around(_f_to_text(v), _f_to_text(d), 1 if k is None else k, "after")
    return _f_each(one, x, delimiter, instance)


def _f_fn_TEXTBETWEEN(x, start, end):
    def one(v, a, b):
        after = _f_around(_f_to_text(v), _f_to_text(a), 1, "after")
        return None if after is None else _f_around(after, _f_to_text(b), 1, "before")
    return _f_each(one, x, start, end)


def _f_fn_SPLIT(x, delimiter, n=None):
    def one(v, d, k):
        text = _f_to_text(v)
        delim = _f_to_text(d)
        position = _f_trunc_arg(k)
        position = 1 if position is None else position
        if delim == "":
            return text if position == 1 else None
        pieces = text.split(delim)
        return pieces[position - 1] if 1 <= position <= len(pieces) else None
    return _f_each(one, x, delimiter, n)


def _f_fn_TEXTJOIN(delimiter, ignore_empty, *values):
    def one(d, flag, *row):
        ignore = flag is True or bool(re.fullmatch("true|yes|1", _f_to_text(flag), re.ASCII | re.IGNORECASE))
        return _f_to_text(d).join(_f_to_text(v) for v in row if not (ignore and _f_blank(v)))
    return _f_each(one, delimiter, ignore_empty, *values)


def _f_fn_REPT(x, n):
    def one(v, k):
        count = _f_trunc_arg(k)
        return None if count is None or count < 0 else _f_to_text(v) * min(count, 10000)
    return _f_each(one, x, n)


def _f_padded(value, length, fill, left):
    missing = min(length, 1000000) - len(value)
    if not missing > 0:
        return value
    padding = (fill * (missing // len(fill) + 1))[:missing]
    return padding + value if left else value + padding


def _f_fn_PADLEFT(x, length, fill=None):
    def one(v, k, f):
        size = _f_trunc_arg(k)
        return None if size is None else _f_padded(_f_to_text(v), size, _f_to_text(f) or " ", True)
    return _f_each(one, x, length, fill)


def _f_fn_PADRIGHT(x, length, fill=None):
    def one(v, k, f):
        size = _f_trunc_arg(k)
        return None if size is None else _f_padded(_f_to_text(v), size, _f_to_text(f) or " ", False)
    return _f_each(one, x, length, fill)


def _f_fn_EXACT(a, b):
    return _f_each(lambda p, q: _f_to_text(p) == _f_to_text(q), a, b, kind="bool")


# ---- TEXT -----------------------------------------------------------------------------------------------------------------------------------

_F_NUMBER_FORMAT = re.compile(r"([^0#,.]*)([#0,]*)(?:\.([0#]*))?(%?)([^\n\r\u2028\u2029]*)")
_F_DATE_TOKENS = re.compile(r"yyyy|yy|mmmm|mmm|mm|m|dddd|ddd|dd|d|hh|h|ss|s|[^ymdhs]+", re.ASCII | re.IGNORECASE)


def _f_to_fixed(x, digits):
    """(x).toFixed(digits) for x >= 0: the exact value of the double rounded to that many decimals, halves up; from 1e21 up, the number's own text."""
    if x >= 1e21:
        return _f_js_number(x)
    with localcontext() as context:
        context.prec = 200
        return format(Decimal(x).quantize(Decimal(1).scaleb(-digits), rounding=ROUND_HALF_UP), "f")


def _f_format_number(n, pattern):
    match = _F_NUMBER_FORMAT.fullmatch(pattern)
    if not match:
        return _f_js_number(n)
    prefix, int_part, dec_part, percent, suffix = match.group(1), match.group(2), match.group(3) or "", match.group(4), match.group(5)
    value = n * 100 if percent else n
    fixed = _f_to_fixed(abs(value), len(dec_part))
    integer, _, fraction = fixed.partition(".")
    # # leaves out trailing zeros of the fraction.
    optional = len(dec_part) - len(dec_part.rstrip("#"))
    for _i in range(optional):
        if fraction.endswith("0"):
            fraction = fraction[:-1]
    integer = integer.rjust(int_part.count("0"), "0")
    if "," in int_part:
        integer = re.sub(r"\B(?=([0-9]{3})+(?![0-9]))", ",", integer, flags=re.ASCII)
    sign = "-" if value < 0 and float(fixed) != 0 else ""
    return sign + prefix + integer + ("." + fraction if fraction else "") + percent + suffix


def _f_format_date(moment, pattern):
    parts = _F_DATE_TOKENS.findall(pattern)
    out = []
    for i, token in enumerate(parts):
        t = token.lower()

        def around(offset):
            j = i + offset
            return parts[j].lower() if 0 <= j < len(parts) else ""

        is_minute = t in ("mm", "m") and (around(-2) in ("hh", "h") or around(2) in ("ss", "s")) and (around(-1) == ":" or around(1) == ":")
        if is_minute:
            out.append("%02d" % moment.minute if t == "mm" else str(moment.minute))
        elif t == "yyyy":
            out.append("%04d" % moment.year)
        elif t == "yy":
            out.append("%02d" % (moment.year % 100))
        elif t == "mmmm":
            out.append(_F_MONTHS[moment.month - 1])
        elif t == "mmm":
            out.append(_F_MONTHS[moment.month - 1][:3])
        elif t == "mm":
            out.append("%02d" % moment.month)
        elif t == "m":
            out.append(str(moment.month))
        elif t == "dddd":
            out.append(_F_DAYS[_f_js_weekday(moment)])
        elif t == "ddd":
            out.append(_F_DAYS[_f_js_weekday(moment)][:3])
        elif t == "dd":
            out.append("%02d" % moment.day)
        elif t == "d":
            out.append(str(moment.day))
        elif t == "hh":
            out.append("%02d" % moment.hour)
        elif t == "h":
            out.append(str(moment.hour))
        elif t == "ss":
            out.append("%02d" % moment.second)
        elif t == "s":
            out.append(str(moment.second))
        else:
            out.append(token)
    return "".join(out)


def _f_fn_TEXT(x, pattern=None):
    """A number or date as text in the format of the pattern: 0 and # digits, a thousands comma, a decimal point, a trailing %, or yyyy mm dd hh mm ss."""
    def one(v, p):
        fmt = _f_to_text(p)
        if fmt == "":
            return _f_to_text(v)
        if re.search("[ymdhs]", re.sub('"[^"]*"', "", fmt), re.ASCII | re.IGNORECASE) and not re.match("[^ymdhs]*[0#]", fmt, re.ASCII | re.IGNORECASE):
            moment = _f_to_moment(v)
            return "" if moment is None else _f_format_date(moment, fmt)
        n = _f_to_number(v)
        return _f_to_text(v) if n is None else _f_format_number(n, fmt)
    return _f_each(one, x, pattern)


# ---- regular expressions (the pattern arrives already in Python's dialect) -----------------------------------------------------------------------

_F_ASTRAL = re.compile("[\U00010000-\U0010ffff]")
_F_HALF = re.compile("[\ud800-\udfff]")


def _f_u16(s):
    """The text as a JavaScript pattern sees it: a character beyond the first 65,536 is the two halves it is written with, so . and [^x] take one half each."""
    return _F_ASTRAL.sub(lambda m: chr(0xD800 + ((ord(m.group()) - 0x10000) >> 10)) + chr(0xDC00 + ((ord(m.group()) - 0x10000) & 0x3FF)), s)


def _f_from_u16(s):
    return s.encode("utf-16-le", "surrogatepass").decode("utf-16-le", "surrogatepass") if _F_HALF.search(s) else s


def _f_regex(pattern):
    try:
        return re.compile(_f_u16(pattern), re.ASCII)
    except re.error:
        return None


def _f_regexmatch(x, pattern):
    compiled = _f_regex(pattern)
    return _f_each(lambda v: None if compiled is None else compiled.search(_f_u16(_f_to_text(v))) is not None, x)


def _f_regexextract(x, pattern):
    compiled = _f_regex(pattern)

    def one(v):
        if compiled is None:
            return None
        m = compiled.search(_f_u16(_f_to_text(v)))
        if m is None:
            return None
        return _f_from_u16(m.group(1) if compiled.groups >= 1 and m.group(1) is not None else m.group(0))
    return _f_each(one, x)


def _f_js_expand(m, template, text):
    """The replacement text of one match, with JavaScript's dollar codes: two dollars, dollar-ampersand (the match), dollar-backtick (before it), dollar-quote (after it), $1 to $99 and $<name>."""
    out = []
    i = 0
    groups = m.re.groups
    while i < len(template):
        ch = template[i]
        nxt = template[i + 1] if i + 1 < len(template) else ""
        if ch != "$" or nxt == "":
            out.append(ch)
            i += 1
        elif nxt == "$":
            out.append("$")
            i += 2
        elif nxt == "&":
            out.append(m.group(0))
            i += 2
        elif nxt == "\x60":
            out.append(text[: m.start()])
            i += 2
        elif nxt == "'":
            out.append(text[m.end():])
            i += 2
        elif nxt.isdigit() and nxt.isascii():
            two = template[i + 1 : i + 3]
            if len(two) == 2 and two.isdigit() and two.isascii() and 1 <= int(two) <= groups:
                out.append(m.group(int(two)) or "")
                i += 3
            elif 1 <= int(nxt) <= groups:
                out.append(m.group(int(nxt)) or "")
                i += 2
            else:
                out.append("$")
                i += 1
        elif nxt == "<" and m.re.groupindex:
            end = template.find(">", i + 2)
            if end < 0:
                out.append("$")
                i += 1
            else:
                name = template[i + 2 : end]
                out.append((m.group(name) or "") if name in m.re.groupindex else "")
                i = end + 1
        else:
            out.append("$")
            i += 1
    return "".join(out)


def _f_regexreplace(x, pattern, replacement):
    compiled = _f_regex(pattern)

    def one(v, r):
        if compiled is None:
            return None
        text = _f_u16(_f_to_text(v))
        template = _f_u16(_f_to_text(r))
        return _f_from_u16(compiled.sub(lambda m: _f_js_expand(m, template, text), text))
    return _f_each(one, x, replacement)
`;
