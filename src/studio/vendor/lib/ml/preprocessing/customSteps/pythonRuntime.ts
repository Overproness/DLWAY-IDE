// The Python that runs a step a person wrote inside the exported PrepFlow script, the same way the Studio runs it: the code is exec'd once, `fit` (if there is one) sees the training rows, `transform`
// gets the rows as a list of dicts (and the second table as `other`), and may return rows, a DataFrame, or { rows, notes, passed }. Added to the script's runtime (pythonCodeGenerator.ts); the
// CUSTOM_STEPS table it reads is written next to the plan, one entry for each custom step the flow uses.

export const CUSTOM_STEP_PYTHON_RUNTIME = String.raw`

# ---- Steps written for this project ------------------------------------------------------------------------------------------------------------

import inspect as _cs_inspect
import math as _cs_math

_CS_NAMESPACES = {}

def _cs_plain(value):
    if isinstance(value, float):
        return None if (_cs_math.isnan(value) or _cs_math.isinf(value)) else value
    if isinstance(value, dict):
        return {str(k): _cs_plain(v) for k, v in value.items()}
    if isinstance(value, (list, tuple, set)):
        return [_cs_plain(v) for v in value]
    if value is None or isinstance(value, (bool, int, str)):
        return value
    if hasattr(value, "item"):
        try:
            return _cs_plain(value.item())
        except Exception:
            return str(value)
    return str(value)

def _cs_call(fn, *args):
    # A function lists the arguments it wants; the ones it does not list are not passed.
    try:
        parameters = list(_cs_inspect.signature(fn).parameters.values())
    except (TypeError, ValueError):
        return fn(*args)
    if any(p.kind == p.VAR_POSITIONAL for p in parameters):
        return fn(*args)
    return fn(*args[:max(1, len(parameters))])

def _cs_params(spec, values):
    out = {}
    for p in spec["params"]:
        v = values.get(p["key"])
        if v is None:
            v = p.get("default")
        kind = p["type"]
        if kind == "column":
            v = (v[0] if v else None) if isinstance(v, list) else (v or None)
        elif kind == "columns":
            v = v if isinstance(v, list) else ([v] if v else [])
        elif kind == "number":
            v = None if v in (None, "") else v
        elif kind == "boolean":
            v = bool(v)
        elif kind == "text":
            v = "" if v is None else str(v)
        out[p["key"]] = v
    return out

def _cs_rows(frame):
    return json.loads(frame.to_json(orient="records", date_format="iso"))

def _cs_namespace(step_id):
    if step_id not in _CS_NAMESPACES:
        scope = {"__name__": "__custom__"}
        exec(compile(CUSTOM_STEPS[step_id]["code"], step_id, "exec"), scope)
        _CS_NAMESPACES[step_id] = scope
    return _CS_NAMESPACES[step_id]

def _custom_step(step_id, frames, params):
    spec = CUSTOM_STEPS[step_id]
    scope = _cs_namespace(step_id)
    values = _cs_params(spec, params)
    frame = frames[0]
    state = None
    if spec["learns"]:
        state = _cs_plain(_cs_call(scope["fit"], _cs_rows(_train(frame)), values))
    other = _cs_rows(frames[1]) if spec["twoInputs"] and len(frames) > 1 else None
    # A training-only step works on the training rows of a split table, and the other rows follow as they were.
    mask = _train_mask(frame) if spec["trainingOnly"] else None
    target = frame if mask is None else frame[mask]
    rows = _cs_rows(target)
    if spec["twoInputs"]:
        value = _cs_call(scope["transform"], rows, other, values, state)
    else:
        value = _cs_call(scope["transform"], rows, values, state)
    notes, passed = [], None
    if isinstance(value, dict) and "rows" in value:
        notes = [str(n) for n in (value.get("notes") or [])]
        passed = value.get("passed")
        value = value["rows"]
    if value is None:
        raise ValueError(step_id + " returned nothing. Return the rows (a list of dicts) or a DataFrame.")
    if passed is False:
        raise ValueError("; ".join(notes) or (step_id + " says the data did not pass its check"))
    result = value if isinstance(value, pd.DataFrame) else pd.DataFrame(_cs_plain([dict(r) for r in value]))
    if mask is not None:
        result = pd.concat([result, frame[~mask]], ignore_index=True)
    return result, notes + [step_id + " gave " + str(len(result)) + " row(s)"]
`;
