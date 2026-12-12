// The Python the PrepFlow export writes for the two text steps that work on the words inside a cell: Normalize values within a delimited cell and Stopword removal.
// It follows the TypeScript steps (cleaning/normalizeDelimitedTokens.ts, text/removeStopwords.ts) rule for rule, so the exported script gives the same table: the
// same trimming and splitting (JavaScript's whitespace, not Python's), the output delimiter, the dedupe and unmapped-token settings, and the step's own 179-word list.
// A test runs this in a real Python and compares it with the steps (__tests__/live/prepflowPandasParity.live.test.ts).

import { ENGLISH_STOPWORDS } from "./englishStopwords";

export const TEXT_STEP_PYTHON_RUNTIME =
  String.raw`

# ---- Words inside a cell (Normalize values within a delimited cell, Stopword removal) -----------------------------------------------------------------

# What JavaScript's trim() and /\s/ take for white space: not what Python's strip() and split() take (they also take \x1c-\x1f and \x85, and leave ﻿).
_JS_SPACE = "\t\n\v\f\r                  　﻿"
_JS_SPLIT = re.compile("[" + _JS_SPACE + "]+")
_STOPWORDS = ` +
  JSON.stringify(ENGLISH_STOPWORDS) +
  String.raw`

def _is_null(value):
    return value is None or value is pd.NA or (isinstance(value, float) and value != value)

def _words_list(value):
    # The additional words as the step reads them: a comma-separated string (what the settings field writes) or a list; trimmed, empty ones left out.
    words = value.split(",") if isinstance(value, str) else (list(value) if isinstance(value, (list, tuple)) else [])
    return [word for word in (str(word).strip(_JS_SPACE) for word in words) if word]

def _normalize_tokens(df, params):
    name = params.get("column")
    delimiter = params.get("delimiter") or ","
    joiner = params.get("outputDelimiter")
    joiner = ", " if joiner is None else str(joiner)
    lookup = {}
    for item in params.get("mappings") or []:
        for source in item.get("fromValues") or []:
            lookup[str(source).strip(_JS_SPACE).lower()] = item.get("toValue")
    drop = params.get("unmappedBehavior", "leave_as_is") == "drop_token"
    dedupe = params.get("dedupe")
    dedupe = True if dedupe is None else bool(dedupe)
    if name not in df.columns:
        return df, ['Normalized 0 token(s) across 0 cell(s) in "' + str(name) + '"']
    seen = {"tokens": 0, "cells": 0}
    def one(value):
        if _is_null(value):
            return value
        text = value if isinstance(value, str) else (_js_text(value) if isinstance(value, (bool, np.bool_)) else _cell_text(value))
        mapped = []
        for token in text.split(delimiter):
            token = token.strip(_JS_SPACE)
            if token == "":
                continue
            key = token.lower()
            if key in lookup:
                mapped.append("" if lookup[key] is None else str(lookup[key]))
                seen["tokens"] += 1
            elif not drop:
                mapped.append(token)
        if dedupe:
            mapped = list(dict.fromkeys(mapped))
        seen["cells"] += 1
        return joiner.join(mapped)
    df[name] = df[name].map(one)
    return df, ['Normalized ' + str(seen["tokens"]) + ' token(s) across ' + str(seen["cells"]) + ' cell(s) in "' + str(name) + '"']

def _remove_stopwords(df, params):
    name = params.get("column")
    if name not in df.columns:
        return df, ['Column "' + str(name) + '" not found']
    stops = {word.lower() for word in _STOPWORDS + _words_list(params.get("customStopwords"))}
    as_json = params.get("outputFormat") == "array-json"
    removed = [0]
    def one(value):
        if not isinstance(value, str):
            return value
        tokens = None
        if value.startswith("["):
            try:
                parsed = json.loads(value)
                tokens = parsed if isinstance(parsed, list) else None
            except ValueError:
                tokens = None
        if tokens is None:
            tokens = [word for word in _JS_SPLIT.split(value) if word]
        kept = [token for token in tokens if not (isinstance(token, str) and token.lower() in stops)]
        removed[0] += len(tokens) - len(kept)
        return json.dumps(kept, separators=(",", ":"), ensure_ascii=False) if as_json else " ".join(str(token) for token in kept)
    df[name] = df[name].map(one)
    return df, ['Removed ' + str(removed[0]) + ' stopword tokens across ' + str(len(df)) + ' rows']
`;
