// Greedy pandas codegen: translates a prefix of PreprocessingPipeline.steps into a readable
// Python/pandas script, stopping at the first step it can't generate — mirroring compileSql.ts's
// own greedy-prefix design exactly, but for a *display-only* target (the Code Drawer's Python
// tab). Nothing here executes; a user copies this text into their own environment. That still
// means "looks plausible" isn't good enough — every emitter below was checked line-by-line against
// the same transform source each SQL folder was checked against, and the whole module was
// live-verified by actually running the generated code through a real Python + pandas interpreter
// and diffing against the JS PipelineRunner's output (see the temporary diagnostic route used for
// this, per this session's established verification pattern).
//
// Scoped to the same 13 transforms compileSql.ts covers, plus titlecase (normalize-case's third
// mode) — SQL couldn't fold titlecase because this DuckDB build has no initcap() and
// regexp_replace has no per-match callback, but Python's re.sub *does* take a callback, and the
// two were verified byte-identical across 18 edge cases (unicode, hyphens, mixed whitespace).
// join/union are deliberately not covered here either, for the same reason compileSql.ts excludes
// them: TransformSession has no second-input concept at any level, so there is no second
// PipelineStep prefix to generate code from in the first place.

import type { Aggregation, FilterCondition, PipelineStep, SortKey, ValueMapping } from "../../../ml/preprocessing/types";
import { FALSE_WORDS, TRUE_WORDS } from "../../../ml/preprocessing/booleanWords";
import { castSpecsOf } from "../../../ml/preprocessing/castSpecs";
import { wildcardToRegExp } from "../../../ml/preprocessing/columnChoice";
import { castRulesOf } from "../../../ml/preprocessing/castRules";
import { parseFormulaLines } from "../../../ml/preprocessing/transforms/derive/deriveColumns";
import { deriveColumnLines, formulaToPandas } from "../../../formula/pandas";
import { FORMULA_PYTHON_RUNTIME } from "../../../formula/pythonRuntime";
import { FORMULA_PYTHON_DATES } from "../../../formula/pythonDates";
import { FORMULA_PYTHON_ROWS } from "../../../formula/pythonRows";
import { FORMULA_PYTHON_TEXT } from "../../../formula/pythonText";
import { COMMON_HELPERS, TOOL_EMITTERS, TOOL_GROUP_ORDER, TOOL_HELPERS, filterMask, type ToolEmitter } from "./pandasTools";

export interface PandasStepResult {
  lines: string[];
  /** Which shared prelude helper groups this step's lines reference. */
  needs?: { helpers?: boolean; re?: boolean; formula?: boolean; dates?: boolean; text?: boolean; rows?: boolean; tools?: boolean };
  /** Helper groups of pandasTools.ts this step calls. */
  groups?: string[];
}

type StepEmitter = (step: PipelineStep) => PandasStepResult | null;

/** A Python string literal for the given text. JSON.stringify's escaping (\", \\, \n, \t, control
 *  chars) is valid Python string syntax too, and unlike SQL's quoteLiteral this never needs to
 *  double a quote character — Python and JS agree on backslash-escaping. Non-ASCII characters are
 *  left as literal UTF-8 text, which is valid in a Python 3 source file. */
function pyStr(s: string): string {
  return JSON.stringify(s);
}

function pyList(items: string[]): string {
  return `[${items.map(pyStr).join(", ")}]`;
}

const HELPERS = `def _dh_num(v):
    # An empty cell is neither greater nor smaller than anything, so it is NaN, not 0.
    if pd.isna(v):
        return float("nan")
    if isinstance(v, str):
        s = v.strip()
        if s == "":
            return float("nan")
        try:
            return float(s)
        except ValueError:
            return float("nan")
    try:
        return float(v)
    except (TypeError, ValueError):
        return float("nan")


def _dh_is_num(v):
    if pd.isna(v):
        return False
    if isinstance(v, bool):
        return False
    if isinstance(v, (int, float)):
        return True
    if isinstance(v, str):
        s = v.strip()
        if s == "":
            return False
        try:
            float(s)
            return True
        except ValueError:
            return False
    return False


def _dh_str(v):
    return "" if pd.isna(v) else str(v)


def _dh_text_key(v):
    # What sorting text looks at first: each code point lower-cased on its own, İ as i, then the accents taken off (the browser's and SQL's order, docs/native-port/19 D1).
    if not isinstance(v, str):
        return v
    if v.isascii():
        return v.lower()
    import unicodedata
    s = "".join("i" if c == "İ" else c.lower() for c in v)
    return unicodedata.normalize("NFC", "".join(c for c in unicodedata.normalize("NFD", s) if not unicodedata.category(c).startswith("M")))


def _dh_eq(v, raw):
    if _dh_is_num(v) and _dh_is_num(raw):
        return _dh_num(v) == _dh_num(raw)
    return _dh_str(v) == raw


def _dh_cast_float(v):
    if pd.isna(v):
        return None
    s = v.strip().replace(",", "") if isinstance(v, str) else v
    try:
        n = float(s)
    except (TypeError, ValueError):
        return None
    return None if n != n else n  # n != n is True only for NaN


def _dh_cast_int(v):
    n = _dh_cast_float(v)
    return None if n is None else int(n)  # int() truncates toward zero, matching Math.trunc


def _dh_cast_bool(v):
    if not isinstance(v, str) and pd.isna(v):
        return None
    if isinstance(v, bool) or type(v).__name__ == "bool_":
        return bool(v)
    s = str(v).strip().lower()
    if s in ${JSON.stringify(TRUE_WORDS)}:
        return True
    if s in ${JSON.stringify(FALSE_WORDS)}:
        return False
    try:
        n = float(s)  # "1.0" and "0.0", a number column written to text
    except ValueError:
        return None
    return True if n == 1 else False if n == 0 else None  # anything else can't be converted


def _dh_try_float(s):
    try:
        return float(s)
    except (TypeError, ValueError):
        return None


def _dh_in_values(v, values):
    # One of the exact picked values: the same text, or, for a number, the same number (so 1 matches "1.0").
    if pd.isna(v) or v == "":
        return False
    if str(v) in values:
        return True
    if isinstance(v, (int, float)) and not isinstance(v, bool):
        return any(_dh_try_float(x) == v for x in values)
    return False


def _dh_cast_str(v):
    if pd.isna(v):
        return None
    if isinstance(v, bool) or type(v).__name__ == "bool_":
        return "true" if v else "false"
    return str(v)`;

// --- column ---------------------------------------------------------------

function emitColumnSelect(step: PipelineStep): PandasStepResult | null {
  const params = step.params as { action?: "keep" | "remove"; columns?: string[]; by?: string; types?: string[]; pattern?: string; patternMode?: string };
  if (params.by === "type") {
    const dtypes: Record<string, string[]> = { number: ["number"], text: ["object", "string"], date: ["datetime", "datetimetz"], boolean: ["bool", "boolean"] };
    const chosen = [...new Set((params.types ?? []).flatMap((kind) => dtypes[kind] ?? []))];
    if (chosen.length === 0 || (params.action !== "keep" && params.action !== "remove")) return null;
    return { lines: [`df = df.select_dtypes(${params.action === "keep" ? "include" : "exclude"}=${pyList(chosen)})`] };
  }
  if (params.by === "pattern") {
    if (!(params.pattern ?? "").trim() || (params.action !== "keep" && params.action !== "remove")) return null;
    const regex = params.patternMode === "regex" ? params.pattern! : wildcardToRegExp(params.pattern!).source;
    const test = params.patternMode === "regex" ? "re.search" : "re.fullmatch";
    return { lines: [`_pick = [c for c in df.columns if ${test}(${pyStr(regex)}, str(c), re.IGNORECASE)]`, params.action === "keep" ? "df = df[_pick]" : "df = df.drop(columns=_pick)"], needs: { re: true } };
  }
  const columns = params.columns ?? [];
  if (columns.length === 0) return null;
  if (params.action === "keep") return { lines: [`df = df[${pyList(columns)}]`] };
  if (params.action === "remove") return { lines: [`df = df.drop(columns=${pyList(columns)})`] };
  return null;
}

function emitRenameColumn(step: PipelineStep): PandasStepResult | null {
  const params = step.params as { renames?: { oldName: string; newName: string }[] };
  const renames = (params.renames ?? []).filter((r) => r.oldName && r.newName);
  if (renames.length === 0) return null;
  const dict = `{${renames.map((r) => `${pyStr(r.oldName)}: ${pyStr(r.newName)}`).join(", ")}}`;
  return { lines: [`df = df.rename(columns=${dict})`] };
}

function emitReorderColumns(step: PipelineStep): PandasStepResult | null {
  const params = step.params as { orderedColumns?: string[] };
  const order = params.orderedColumns ?? [];
  if (order.length === 0) return null;
  return {
    lines: [
      `_order = ${pyList(order)}`,
      `df = df[_order + [c for c in df.columns if c not in _order]]`,
    ],
  };
}

function emitTrimWhitespace(step: PipelineStep): PandasStepResult | null {
  const params = step.params as { columns?: string[]; mode?: "both" | "left" | "right" };
  const columns = params.columns;
  if (!columns || columns.length === 0) return null;
  const stripFn = params.mode === "left" ? "lstrip" : params.mode === "right" ? "rstrip" : "strip";
  const lines = columns.map(
    (c) => `df[${pyStr(c)}] = df[${pyStr(c)}].apply(lambda v: v if pd.isna(v) else str(v).replace("\\xa0", " ").${stripFn}())`,
  );
  return { lines };
}

function emitNormalizeCase(step: PipelineStep): PandasStepResult | null {
  const params = step.params as { columns?: string[]; to?: "lowercase" | "uppercase" | "titlecase" };
  const columns = params.columns;
  if (!columns || columns.length === 0) return null;
  let expr: string;
  let needsRe = false;
  if (params.to === "lowercase") expr = "v.lower()";
  else if (params.to === "uppercase") expr = "v.upper()";
  else if (params.to === "titlecase") {
    expr = `re.sub(r"(?:^|\\s|-)\\S", lambda m: m.group(0).upper(), v.lower())`;
    needsRe = true;
  } else return null;
  const lines = columns.map(
    (c) => `df[${pyStr(c)}] = df[${pyStr(c)}].apply(lambda v: v if not isinstance(v, str) else ${expr})`,
  );
  return { lines, needs: { re: needsRe } };
}

function emitCastType(step: PipelineStep): PandasStepResult | null {
  const specs = Object.entries(castSpecsOf((step.params as { columns?: unknown }).columns));
  if (specs.length === 0) return null;
  if (specs.some(([, spec]) => spec.onFailure !== "null")) return null;
  if (castRulesOf((step.params as { rules?: unknown }).rules).length > 0) return null;

  const lines: string[] = [];
  for (const [colName, spec] of specs) {
    const col = pyStr(colName);
    switch (spec.targetType) {
      case "float64":
        lines.push(`df[${col}] = df[${col}].apply(_dh_cast_float)`);
        break;
      case "int64":
        lines.push(`df[${col}] = df[${col}].apply(_dh_cast_int)`);
        break;
      case "boolean":
        lines.push(`df[${col}] = df[${col}].apply(_dh_cast_bool)`);
        break;
      case "string":
        lines.push(`df[${col}] = df[${col}].apply(_dh_cast_str)`);
        break;
      default:
        return null; // datetime, or an unrecognized target — same scope cut as the SQL folder
    }
  }
  return { lines, needs: { helpers: true } };
}

// --- row --------------------------------------------------------------

// Mirrors filterRows.ts's matchesCondition() per-row, using row.apply(axis=1) rather than a
// vectorized Series expression — deliberately, since eq/neq's numeric-vs-text fallback is decided
// per row (does *this* row's value parse as a number), not per column, and a straight transliteration
// of the JS function is far less likely to hide a subtle vectorization bug than a hand-optimized
// version would be. This is display-only code; correctness beats cleverness here.
function translateConditionPy(cond: FilterCondition): string | null {
  const col = pyStr(cond.column);
  const rowRef = `row[${col}]`;
  const raw = cond.value ?? "";

  switch (cond.operator) {
    case "eq":
      return `_dh_eq(${rowRef}, ${pyStr(raw)})`;
    case "neq":
      return `(not _dh_eq(${rowRef}, ${pyStr(raw)}))`;
    case "gt":
    case "lt":
    case "gte":
    case "lte": {
      const op = { gt: ">", lt: "<", gte: ">=", lte: "<=" }[cond.operator];
      const n = Number(raw);
      const lit = Number.isNaN(n) ? "float('nan')" : String(n);
      return `(_dh_num(${rowRef}) ${op} ${lit})`;
    }
    case "contains":
      return `(${pyStr(raw.toLowerCase())} in _dh_str(${rowRef}).lower())`;
    case "not_contains":
      return `(${pyStr(raw.toLowerCase())} not in _dh_str(${rowRef}).lower())`;
    case "starts_with":
      return `_dh_str(${rowRef}).lower().startswith(${pyStr(raw.toLowerCase())})`;
    case "ends_with":
      return `_dh_str(${rowRef}).lower().endswith(${pyStr(raw.toLowerCase())})`;
    case "is_null":
      return `(pd.isna(${rowRef}) or ${rowRef} == "")`;
    case "is_not_null":
      return `(not (pd.isna(${rowRef}) or ${rowRef} == ""))`;
    case "in_list":
    case "not_in_list": {
      if (cond.values) {
        const blank = `(pd.isna(${rowRef}) or ${rowRef} == "")`;
        const listed = `_dh_in_values(${rowRef}, ${pyList(cond.values)})`;
        return cond.operator === "in_list" ? (cond.includeBlank ? `(${blank} or ${listed})` : `(${listed})`) : `(${blank} or not ${listed})`;
      }
      if (cond.operator === "not_in_list") return null;
      const items = raw.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
      if (items.length === 0) return "False";
      return `(_dh_str(${rowRef}).lower() in ${pyList(items)})`;
    }
    case "between": {
      if (cond.valueTo === undefined) return null;
      const lo = Number(raw);
      const hi = Number(cond.valueTo);
      const loLit = Number.isNaN(lo) ? "float('nan')" : String(lo);
      const hiLit = Number.isNaN(hi) ? "float('nan')" : String(hi);
      return `(_dh_num(${rowRef}) >= ${loLit} and _dh_num(${rowRef}) <= ${hiLit})`;
    }
    default:
      return null;
  }
}

/** Conditional column: one value where a condition is true, another where it is not (or what the column already held). The condition is the Filter rows one. */
function emitConditionalColumn(step: PipelineStep): PandasStepResult | null {
  const params = step.params as Record<string, unknown>;
  const column = Array.isArray(params.column) ? String(params.column[0] ?? "") : String(params.column ?? "");
  const outputName = String(params.outputName ?? "");
  if (column === "" || outputName === "") return null;
  const clause = translateConditionPy({ column, operator: String(params.operator ?? "eq") as FilterCondition["operator"], value: String(params.value ?? "") });
  if (clause === null) return null;
  // A value typed in the form is a number when it reads as one, as in the step.
  const literal = (v: string): string => (v.trim() !== "" && Number.isFinite(Number(v)) ? String(Number(v)) : pyStr(v));
  const then = literal(String(params.thenValue ?? ""));
  const elseText = String(params.elseValue ?? "");
  const otherwise = elseText !== "" ? literal(elseText) : "_old";
  const name = pyStr(outputName);
  return {
    lines: [
      `_hit = df.apply(lambda row: ${clause}, axis=1) if len(df) else pd.Series([], dtype=bool)`,
      `_old = df[${name}].tolist() if ${name} in df.columns else [None] * len(df)`,
      `df[${name}] = pd.Series([${then} if hit else (${elseText !== "" ? otherwise : "None if pd.isna(old) else old"}) for hit, old in zip(_hit, _old)], index=df.index)`,
    ],
    needs: { helpers: true },
  };
}

function emitFilterRows(step: PipelineStep): PandasStepResult | null {
  const params = step.params as { conditions?: FilterCondition[]; logic?: "AND" | "OR"; action?: "keep" | "remove"; logicExpression?: string };
  const conditions = params.conditions ?? [];
  if (conditions.length === 0) return null;
  if ((params.logicExpression ?? "").trim() !== "") return null; // nested groups have no pandas view yet
  const removing = params.action === "remove";
  // A condition that compares a cell with its whole column (top 10, above average) or reads dates is a boolean Series over the table, not a test on one row: a step with
  // one of them combines a Series for each condition. Other steps keep the single per-row test.
  const columnWide = conditions.map(filterMask);
  if (columnWide.some((m) => m !== null)) {
    const parts: string[] = [];
    const groups = new Set<string>();
    let runtime: { formula?: boolean; dates?: boolean } = {};
    for (const [i, cond] of conditions.entries()) {
      const mask = columnWide[i];
      if (mask) {
        parts.push(mask.expr);
        mask.groups.forEach((g) => groups.add(g));
        runtime = { ...runtime, ...mask.runtime };
      } else {
        const clause = translateConditionPy(cond);
        if (clause === null) return null;
        parts.push(`(df.apply(lambda row: ${clause}, axis=1).astype(bool) if len(df) else pd.Series([], dtype=bool, index=df.index))`);
      }
    }
    const combined = parts.join(params.logic === "OR" ? " | " : " & ");
    return {
      lines: [removing ? `df = df[~(${combined})]` : `df = df[${combined}]`],
      needs: { helpers: true, tools: true, ...runtime },
      groups: [...groups],
    };
  }
  const clauses = conditions.map(translateConditionPy);
  if (clauses.some((c) => c === null)) return null;
  const joiner = params.logic === "OR" ? " or " : " and ";
  return {
    lines: [removing ? `df = df[df.apply(lambda row: not (${clauses.join(joiner)}), axis=1)]` : `df = df[df.apply(lambda row: ${clauses.join(joiner)}, axis=1)]`],
    needs: { helpers: true },
  };
}

function emitSortRows(step: PipelineStep): PandasStepResult | null {
  const params = step.params as { columns?: SortKey[] };
  const keys = params.columns ?? [];
  if (keys.length === 0) return null;
  if (keys.some((k) => (k.order ?? []).length > 0)) return null; // a custom order of values has no pandas view yet
  // pandas' na_position is one setting for the whole sort_values call, not per key — but
  // sortRows.ts (see compileSql.ts's own foldSortRows comment) needs a null to sort first for an
  // asc key and last for a desc key, which can differ per key in a multi-key sort. Reproduced with
  // a sequence of single-key *stable* sorts applied last-key-first, so each subsequent (more
  // significant) sort's ties fall back to the previous sort's order — the standard technique for
  // simulating a multi-key sort with per-key options from a single-key primitive.
  // Text goes ignoring case and accents first and then exactly, by code point (lib/text/compareText.ts): the exact order first, then a stable sort on the lower-cased text without its accents.
  const lines = [...keys].reverse().flatMap((k) => {
    const asc = k.direction !== "desc";
    const naPos = asc ? "first" : "last";
    const sort = `df = df.sort_values(by=${pyList([k.column])}, ascending=[${asc ? "True" : "False"}], na_position=${pyStr(naPos)}, kind="mergesort"`;
    return [`${sort})`, `${sort}, key=lambda s: s.map(_dh_text_key) if pd.api.types.is_string_dtype(s) else s)`];
  });
  return { lines, needs: { helpers: true } };
}

function emitDropMissingRows(step: PipelineStep): PandasStepResult | null {
  const params = step.params as { how?: "any" | "all"; columns?: string[] };
  const columns = params.columns;
  if (!columns || columns.length === 0) return null;
  const missingExprs = columns.map((c) => `(df[${pyStr(c)}].isna() | (df[${pyStr(c)}] == ""))`);
  const lines = [
    `_missing = pd.concat([${missingExprs.join(", ")}], axis=1)`,
    params.how === "all" ? `df = df[~_missing.all(axis=1)]` : `df = df[~_missing.any(axis=1)]`,
  ];
  return { lines };
}

function emitDeduplicateRows(step: PipelineStep): PandasStepResult | null {
  const params = step.params as { columns?: string[]; keepFirst?: boolean; fuzzy?: boolean; keepBy?: string; orderColumn?: string | string[] };
  if (params.fuzzy) return null; // no pandas equivalent generated — same disclosed cut as SQL
  const columns = params.columns ?? [];
  const by = params.keepBy ?? "position";
  if (by === "largest" || by === "smallest") {
    const decider = Array.isArray(params.orderColumn) ? params.orderColumn[0] : params.orderColumn;
    if (!decider) return null;
    // Sort so the wanted row of each group comes first (an empty value last, a tie in table order), keep the first, then put the rows back in table order.
    return { lines: [`df = df.sort_values(by=[${pyStr(decider)}], ascending=${by === "smallest" ? "True" : "False"}, kind="stable", na_position="last").drop_duplicates(subset=${columns.length > 0 ? pyList(columns) : "None"}, keep="first").sort_index()`] };
  }
  if (by === "most-filled") {
    return { lines: [`df = df.assign(_filled=df.notna().sum(axis=1)).sort_values(by=["_filled"], ascending=False, kind="stable").drop_duplicates(subset=${columns.length > 0 ? pyList(columns.map((c) => c)) : "[c for c in df.columns if c != '_filled']"}, keep="first").sort_index().drop(columns=["_filled"])`] };
  }
  const keep = params.keepFirst === false ? "last" : "first";
  // Unlike the SQL folder, pandas needs no live-schema knowledge for "all columns" — subset=None
  // is drop_duplicates' own native "every column" behaviour, so the empty-columns case is folded
  // here even though compileSql.ts has to refuse it.
  const subset = columns.length > 0 ? pyList(columns) : "None";
  return { lines: [`df = df.drop_duplicates(subset=${subset}, keep=${pyStr(keep)})`] };
}

// --- reduce -----------------------------------------------------------

const AGG_FUNCTIONS: Record<string, string | null> = {
  count: "count",
  count_distinct: "nunique",
  sum: "sum",
  avg: "mean",
  min: "min",
  max: "max",
  median: "median",
  count_all: "size",
  var: "var", // ddof=1 (sample), as the step's own variance
  product: "prod",
  skewness: "skew", // pandas' skew and kurt are the bias-corrected ones, as Excel's SKEW and KURT and the step's own
  kurtosis: "kurt",
  std_dev: "std", // ddof=1 (sample) by default, matching aggregateGroupBy.ts's own convention
  first: "first", // pandas' GroupBy.first() already skips NaN, matching the SQL FILTER (WHERE ... IS NOT NULL)
  last: "last",
};

function emitAggregateGroupBy(step: PipelineStep): PandasStepResult | null {
  const params = step.params as { groupByColumns?: string[]; aggregations?: Aggregation[]; keepAllRows?: boolean; everyColumn?: string; totals?: string };
  if ((params.everyColumn ?? "").trim() !== "" || (params.totals && params.totals !== "none")) return null;
  const groupBy = params.groupByColumns ?? [];
  const aggregations = params.aggregations ?? [];
  if (aggregations.length === 0) return null;
  if (aggregations.some((a) => !(a.function in AGG_FUNCTIONS) || !a.column || !a.outputName)) return null;

  // no group-by column: one row for the whole table
  if (groupBy.length === 0) {
    if (params.keepAllRows) return null;
    const items = aggregations.map((a) => {
      const column = `df[${pyStr(a.column)}]`;
      // a group of fewer than 2 values has a standard deviation of 0 in the step, where pandas gives NaN
      const value = a.function === "std_dev" ? `(${column}.std() if ${column}.count() >= 2 else 0.0)` : `${column}.agg(${pyStr(AGG_FUNCTIONS[a.function]!)})`;
      return `${pyStr(a.outputName)}: [${value}]`;
    });
    return { lines: [`df = pd.DataFrame({${items.join(", ")}})`] };
  }

  if (params.keepAllRows) {
    // Every row stays: each gets its group's result. All results are worked out from the table as it is, then a column named like one of them is replaced (and goes last).
    const lines = ["_added = {}"];
    for (const a of aggregations) {
      const series = `df.groupby(${pyList(groupBy)}, dropna=False)[${pyStr(a.column)}].transform(${pyStr(AGG_FUNCTIONS[a.function]!)})`;
      lines.push(`_added[${pyStr(a.outputName)}] = ${a.function === "std_dev" ? `${series}.fillna(0)` : series}`);
    }
    lines.push("df = df.drop(columns=[_n for _n in _added if _n in df.columns])", "for _n, _s in _added.items():", "    df[_n] = _s");
    return { lines };
  }

  const aggArgs = aggregations.map((a) => `${a.outputName}=(${pyStr(a.column)}, ${pyStr(AGG_FUNCTIONS[a.function]!)})`);
  const lines = [
    `df = df.groupby(${pyList(groupBy)}, as_index=False, dropna=False).agg(${aggArgs.join(", ")})`,
  ];
  // aggregateGroupBy.ts returns 0 (not null) for a std_dev group of fewer than 2 values;
  // pandas' ddof=1 .std() returns NaN there instead — patched up the same way chunk 9's own
  // std_dev SQL folder does with COALESCE(stddev_samp(...), 0).
  for (const a of aggregations) {
    if (a.function === "std_dev") lines.push(`df[${pyStr(a.outputName)}] = df[${pyStr(a.outputName)}].fillna(0)`);
  }
  return { lines };
}

function emitStandardizeValues(step: PipelineStep): PandasStepResult | null {
  const params = step.params as { column?: string; mappings?: ValueMapping[]; unmappedBehavior?: string };
  const column = params.column;
  const mappings = params.mappings ?? [];
  if (!column || mappings.length === 0) return null;
  const entries = mappings.flatMap((m) => m.fromValues.map((from) => `${pyStr(from)}: ${pyStr(m.toValue)}`));
  const dict = `{${entries.join(", ")}}`;
  const elseExpr = params.unmappedBehavior === "set_null" ? "None" : "_dh_str(v)";
  return {
    lines: [
      `_map = ${dict}`,
      `df[${pyStr(column)}] = df[${pyStr(column)}].apply(lambda v: None if pd.isna(v) else _map.get(str(v), ${elseExpr}))`,
    ],
    needs: { helpers: true },
  };
}

// --- derive ---------------------------------------------------------------

/** Custom column: the formula as a chain of helper calls (lib/formula/pandas.ts). Null for a formula the Python runtime does not implement yet, which ends the code view there. */
function emitDeriveColumn(step: PipelineStep): PandasStepResult | null {
  const params = step.params as { outputName?: string; formulaExpression?: string };
  if (!params.outputName || !params.formulaExpression) return null;
  const translated = formulaToPandas(params.formulaExpression);
  if (!translated.ok) return null;
  return { lines: deriveColumnLines(params.outputName, translated.expression), needs: { formula: true, dates: translated.dates, text: translated.text, rows: translated.rows } };
}

/** Several formulas in one step: each line is what a Custom column of its own would write, in order, so a line can use the column above it. */
function emitDeriveColumns(step: PipelineStep): PandasStepResult | null {
  const lines = parseFormulaLines((step.params as { formulas?: unknown }).formulas);
  if (lines.length === 0 || lines.some((l) => l.name === "")) return null;
  const result: PandasStepResult = { lines: [], needs: { formula: true } };
  for (const line of lines) {
    const translated = formulaToPandas(line.expression);
    if (!translated.ok) return null;
    result.lines.push(...deriveColumnLines(line.name, translated.expression));
    result.needs = { formula: true, dates: result.needs?.dates || translated.dates, text: result.needs?.text || translated.text, rows: result.needs?.rows || translated.rows };
  }
  return result;
}

const EMITTERS: Record<string, StepEmitter> = {
  "derive-column": emitDeriveColumn,
  "derive-columns": emitDeriveColumns,
  "conditional-column": emitConditionalColumn,
  "column-select": emitColumnSelect,
  "rename-column": emitRenameColumn,
  "filter-rows": emitFilterRows,
  "sort-rows": emitSortRows,
  "drop-missing-rows": emitDropMissingRows,
  "trim-whitespace": emitTrimWhitespace,
  "normalize-case": emitNormalizeCase,
  "cast-type": emitCastType,
  "deduplicate-rows": emitDeduplicateRows,
  "aggregate-group-by": emitAggregateGroupBy,
  "reorder-columns": emitReorderColumns,
  "standardize-values": emitStandardizeValues,
};

export function isTransformPandasFoldable(transformId: string): boolean {
  return transformId in EMITTERS || transformId in TOOL_EMITTERS;
}

export interface CompilePandasResult {
  /** null when nothing generated (foldedCount === 0). */
  code: string | null;
  foldedCount: number;
  /** First step id the generator gave up at, or null if every enabled step generated. */
  blockedAtStepId: string | null;
}

/** Generates pandas source for a prefix of steps greedily, stopping at the first one it can't
 *  represent — mirroring compileSql.ts's compileSteps() exactly, but producing readable Python
 *  text instead of a nested SQL expression. Disabled steps are skipped and never block, matching
 *  PipelineRunner. `sourceExpr` is a short, already-valid pandas read expression for the base
 *  DataFrame, e.g. `pd.read_csv("data.csv")` — inserted as-is, not parsed. */
export function compilePandasSteps(steps: PipelineStep[], sourceExpr = 'pd.read_csv("data.csv")'): CompilePandasResult {
  const body: string[] = [];
  let foldedCount = 0;
  let blockedAtStepId: string | null = null;
  let needsHelpers = false;
  let needsRe = false;
  let needsFormula = false;
  let needsDates = false;
  let needsText = false;
  let needsRows = false;
  const toolGroups = new Set<string>();

  for (const step of steps) {
    if (!step.enabled) continue;
    const emitter = EMITTERS[step.transformId] as StepEmitter | undefined;
    const toolEmitter = emitter ? undefined : (TOOL_EMITTERS[step.transformId] as ToolEmitter | undefined);
    if (!emitter && !toolEmitter) {
      blockedAtStepId = step.id;
      break;
    }
    const result: PandasStepResult | null = emitter
      ? emitter(step)
      : (() => {
          const tool = toolEmitter!(step);
          if (!tool) return null;
          tool.groups.forEach((group) => toolGroups.add(group));
          return { lines: tool.lines, needs: { helpers: tool.needsHelpers, ...(tool.groups.length > 0 ? { tools: true } : {}), ...tool.runtime } };
        })();
    if (!result) {
      blockedAtStepId = step.id;
      break;
    }
    body.push(...result.lines);
    result.groups?.forEach((group) => toolGroups.add(group));
    if (result.needs?.helpers) needsHelpers = true;
    if (result.needs?.re) needsRe = true;
    if (result.needs?.formula) needsFormula = true;
    if (result.needs?.dates) needsDates = true;
    if (result.needs?.text) needsText = true;
    if (result.needs?.rows) needsRows = true;
    foldedCount++;
  }

  if (foldedCount === 0) return { code: null, foldedCount: 0, blockedAtStepId };

  const header: string[] = ["import pandas as pd"];
  if (needsRe) header.push("import re");
  // The formula helpers bring their own imports (numpy, decimal); they sit above the data so the script reads imports, helpers, then steps.
  if (needsFormula || needsDates || needsText || needsRows) header.push("", FORMULA_PYTHON_RUNTIME.trim());
  if (needsDates) header.push("", FORMULA_PYTHON_DATES.trim());
  if (needsText) header.push("", FORMULA_PYTHON_TEXT.trim());
  if (needsRows) header.push("", FORMULA_PYTHON_ROWS.trim());
  // The helpers of the other tools: the common ones once, then the groups a step called.
  if (toolGroups.size > 0) header.push("", COMMON_HELPERS.trim(), ...TOOL_GROUP_ORDER.filter((group) => toolGroups.has(group)).flatMap((group) => ["", "", TOOL_HELPERS[group].trim()]));
  header.push("", `df = ${sourceExpr}`, "");

  const prelude = needsHelpers ? [HELPERS, ""] : [];

  const code = [...header, ...prelude, ...body].join("\n");
  return { code, foldedCount, blockedAtStepId };
}
