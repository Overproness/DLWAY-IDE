// SHAP from the Python `shap` library, on the Jupyter kernel the person connected (Kaggle, Colab, their own server), for a scikit-learn model that lives in that kernel.
//
// A model trained in the kernel is a Python object there; DLWAY does not have its numbers, so it cannot explain it itself. Instead it asks the kernel: which models and tables are
// there, then run `shap.Explainer` on this model with background rows chosen by clustering (`shap.kmeans`), and send back the values. They are shown in the same Explain views as
// the ones DLWAY works out itself, labelled with the library that made them.
//
// Names of variables go in as data and are looked up in the kernel's globals; they are never spliced into code. Values come back as one marked line (see remoteKernelSession.ts).

import type { PythonSessionLike } from "../tune/pythonSession";
import type { ExplainedRow, ShapExplanation } from "./types";

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

export interface KernelModel {
  name: string;
  /** "RandomForestClassifier". */
  type: string;
  /** The columns it was fitted on, when the model remembers them. */
  features?: string[];
  classes?: string[];
}

export interface KernelFrame {
  name: string;
  rows: number;
  columns: string[];
}

export interface KernelObjects {
  models: KernelModel[];
  frames: KernelFrame[];
  /** The version of the `shap` library on the kernel, or null when it is not installed (it can be installed from here). */
  shapVersion: string | null;
}

/** What the kernel has: fitted scikit-learn estimators and pandas tables among its variables. */
const LIST_CODE = `
import json as _j, importlib.util as _iu
_models, _frames = [], []
for _name, _obj in list(globals().items()):
    if _name.startswith("_"):
        continue
    _mod = type(_obj).__module__ or ""
    if _mod.startswith("sklearn") and hasattr(_obj, "predict") and not isinstance(_obj, type):
        _entry = {"name": _name, "type": type(_obj).__name__}
        if hasattr(_obj, "feature_names_in_"):
            _entry["features"] = [str(c) for c in _obj.feature_names_in_]
        if hasattr(_obj, "classes_"):
            _entry["classes"] = [str(c) for c in _obj.classes_]
        if hasattr(_obj, "classes_") or hasattr(_obj, "coef_") or hasattr(_obj, "tree_") or hasattr(_obj, "estimators_") or hasattr(_obj, "n_features_in_"):
            _models.append(_entry)
    elif _mod.startswith("pandas") and type(_obj).__name__ == "DataFrame":
        _frames.append({"name": _name, "rows": int(len(_obj)), "columns": [str(c) for c in _obj.columns]})
_shap = None
if _iu.find_spec("shap") is not None:
    import shap as _shap_mod
    _shap = str(getattr(_shap_mod, "__version__", "installed"))
_listing = {"models": _models, "frames": _frames, "shapVersion": _shap}
`;

/** Looks in the kernel for models and tables. */
export async function listKernelObjects(session: PythonSessionLike, signal?: AbortSignal): Promise<KernelObjects> {
  const out = (await session.run(LIST_CODE, { captureVar: "_listing", signal })) as Partial<KernelObjects> | undefined;
  return { models: out?.models ?? [], frames: out?.frames ?? [], shapVersion: out?.shapVersion ?? null };
}

export interface PythonShapJob {
  /** The kernel variable holding the fitted model, and the one holding the table of its features. */
  model: string;
  frame: string;
  /** A column of the table to leave out (the target), for a model that does not remember the columns it was fitted on. */
  leaveOut?: string;
  rows: number;
  background: number;
  /** The class a classifier's explanation is about. */
  positiveClass?: string;
  seed: number;
  signal?: AbortSignal;
}

// The explanation, as the library gives it. `_args` is handed in as data.
const EXPLAIN_CODE = `
import json as _j, numpy as _np, pandas as _pd, shap as _shap_lib
_m = globals()[_args["model"]]
_X = globals()[_args["frame"]]
if not isinstance(_X, _pd.DataFrame):
    raise ValueError(_args["frame"] + " is not a pandas table.")
_remembered = getattr(_m, "feature_names_in_", None)
_cols = [str(c) for c in _remembered] if _remembered is not None else [str(c) for c in _X.columns if str(c) != _args.get("leaveOut")]
_have = [str(c) for c in _X.columns]
_missing = [c for c in _cols if c not in _have]
if _missing:
    raise ValueError("The table has no column " + ", ".join(_missing) + ", which the model was fitted on.")
_X = _X[_cols]
_seed = int(_args["seed"])
_ex = _X.sample(n=min(int(_args["rows"]), len(_X)), random_state=_seed).sort_index()
_k = max(1, min(int(_args["background"]), len(_X)))
_note = ""
try:
    _km = _shap_lib.kmeans(_X, _k)
    _bg = _pd.DataFrame(_km.data, columns=_cols)
    _bg = _bg.astype({c: _X[c].dtype for c in _cols if str(_X[c].dtype) != "object"}, errors="ignore")
    _how = "clusters"
except Exception as _e:
    _bg = _X.sample(n=_k, random_state=_seed + 1)
    _how = "sample"
    _note = "The background rows are a random sample: clustering them failed (" + str(_e)[:80] + ")."
_e = _shap_lib.Explainer(_m, _bg)
_sv = _e(_ex)
_vals = _np.asarray(_sv.values)
_base = _np.asarray(_sv.base_values)
_classes = [str(c) for c in getattr(_m, "classes_", [])]
_cls = None
if _vals.ndim == 3:
    _want = _args.get("positiveClass")
    _idx = _classes.index(_want) if (_want in _classes) else _vals.shape[2] - 1
    _cls = _classes[_idx] if _classes else str(_idx)
    _vals = _vals[:, :, _idx]
    _base = _base[:, _idx] if _base.ndim == 2 else _base
_base = _np.broadcast_to(_base, (len(_ex),)).astype(float) if _base.ndim <= 1 else _base.reshape(len(_ex), -1)[:, 0]
_positions = _X.index.get_indexer(_ex.index)
_rows = []
for _i in range(len(_ex)):
    _row = _ex.iloc[_i]
    _rows.append({
        "source": int(_positions[_i]),
        "values": [None if _pd.isna(v) else (float(v) if isinstance(v, (int, float, _np.integer, _np.floating)) and not isinstance(v, bool) else str(v)) for v in _row.tolist()],
        "shap": [float(v) for v in _vals[_i]],
        "prediction": float(_base[_i] + _vals[_i].sum()),
    })
_result = {
    "features": _cols,
    "base": float(_np.mean(_base)),
    "rows": _rows,
    "explainer": type(_e).__name__,
    "positiveClass": _cls,
    "background": int(len(_bg)),
    "how": _how,
    "note": _note,
    "version": str(getattr(_shap_lib, "__version__", "")),
}
`;

/** Explainers whose values are the exact Shapley values of the model (the others estimate them). */
const EXACT_EXPLAINERS = new Set(["TreeExplainer", "Tree", "LinearExplainer", "Linear", "ExactExplainer", "Exact", "AdditiveExplainer", "Additive"]);

interface KernelResult {
  features: string[];
  base: number;
  rows: { source: number; values: (number | string | null)[]; shap: number[]; prediction: number }[];
  explainer: string;
  positiveClass: string | null;
  background: number;
  how: "clusters" | "sample";
  note: string;
  version: string;
}

/** The kernel's answer as the explanation the Explain views draw. */
export function explanationFromKernel(result: KernelResult, job: Pick<PythonShapJob, "seed" | "model">): ShapExplanation {
  const rows: ExplainedRow[] = result.rows.map((row, index) => ({ index, values: row.values, shap: row.shap, prediction: row.prediction }));
  return {
    method: "python-shap",
    exact: EXACT_EXPLAINERS.has(result.explainer),
    target: {
      label: `the output of ${job.model} as the shap library gives it${result.positiveClass ? `, for ${result.positiveClass}` : ""}`,
      scale: "value",
      ...(result.positiveClass ? { positiveClass: result.positiveClass } : {}),
    },
    features: result.features,
    baseValue: result.base,
    rows,
    settings: {
      rowsExplained: rows.length,
      backgroundRows: result.background,
      ...(result.how === "clusters" ? { backgroundClusters: result.background } : {}),
      seed: job.seed,
      note: `Worked out by the Python shap library${result.version ? ` ${result.version}` : ""} (${result.explainer}) on the connected kernel.${result.note ? ` ${result.note}` : ""}`,
    },
  };
}

/** Runs the shap library on the kernel for a model and a table that live there. Installs `shap` there first when it is missing. */
export async function explainWithPythonShap(session: PythonSessionLike, job: PythonShapJob, onStatus?: (message: string) => void): Promise<ShapExplanation> {
  for (const name of [job.model, job.frame]) {
    if (!IDENTIFIER.test(name)) throw new Error(`"${name}" is not the name of a Python variable.`);
  }
  if (job.leaveOut !== undefined && job.leaveOut !== "" && /[\u0000-\u001f]/.test(job.leaveOut)) throw new Error("That column name is not usable.");
  onStatus?.("Checking that the shap library is on the kernel…");
  await session.install(["shap"], job.signal);
  onStatus?.("The shap library is working on the kernel…");
  const out = (await session.run(EXPLAIN_CODE, {
    dataIn: { model: job.model, frame: job.frame, leaveOut: job.leaveOut || null, rows: Math.max(1, Math.floor(job.rows)), background: Math.max(1, Math.floor(job.background)), positiveClass: job.positiveClass ?? null, seed: job.seed },
    dataInName: "_args",
    captureVar: "_result",
    signal: job.signal,
  })) as KernelResult | undefined;
  if (!out || !Array.isArray(out.rows) || out.rows.length === 0) throw new Error("The kernel sent back no explanation.");
  return explanationFromKernel(out, job);
}

export { EXPLAIN_CODE as PYTHON_SHAP_CODE, LIST_CODE as PYTHON_LIST_CODE };
