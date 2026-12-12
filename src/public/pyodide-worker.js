// Runtime mirrors are configured by the worker URL, never by generated code. Without a mirror, `own=1` says this site serves its own
// pinned copies of some libraries (lib/net/ownCopies.ts); their CDN bases are read once from /runtime-assets/own-copies.js.
let studioOwnCopyBases = null;
function studioRuntimeAsset(url) {
  const params = typeof URL !== "undefined" && self.location?.href ? new URL(self.location.href).searchParams : null;
  const base = params ? params.get("assetBase") : null;
  if (!base) {
    if (!params || params.get("own") !== "1") return url;
    if (studioOwnCopyBases === null) {
      try {
        importScripts("/runtime-assets/own-copies.js");
        studioOwnCopyBases = Array.isArray(self.DLWAY_OWN_COPY_BASES) ? self.DLWAY_OWN_COPY_BASES : [];
      } catch {
        studioOwnCopyBases = [];
      }
    }
    if (!studioOwnCopyBases.some((b) => url.startsWith(b) || url + "/" === b)) return url;
    const own = new URL(url);
    return "/runtime-assets/" + own.hostname + own.pathname + own.search;
  }
  if (!base.startsWith("/") && !base.startsWith("https://")) throw new Error("Invalid runtime asset mirror.");
  const source = new URL(url);
  return base.replace(/\/$/, "") + "/" + source.hostname + source.pathname + source.search;
}
/* Pyodide Web Worker — runs Python code in a background thread */
importScripts(studioRuntimeAsset("https://cdn.jsdelivr.net/pyodide/v0.26.4/full/pyodide.js"));

let pyodide = null;
let interrupted = false;
let parseDatasetReady = false;
let syntaxCheckReady = false;

// Syntax-only check (no undefined-name/type checking — that's real-language-server
// territory) used to give the editor real error markers for Python instead of none.
const SYNTAX_CHECK_PY = `
import ast, json

def _check_syntax(_src):
    try:
        ast.parse(_src)
        return json.dumps(None)
    except (SyntaxError, IndentationError) as e:
        return json.dumps({"line": e.lineno or 1, "col": e.offset or 1, "message": e.msg or str(e)})
`;

const PARSE_DATASET_PACKAGES = {
  stata: ["pandas"],
  sas: ["pandas"],
  mat: ["scipy"],
  orc: ["pyarrow"],
  tfrecord: [],
};

// Defines parse_dataset(fmt, path) -> dict with the same {kind, headers, rows}
// shape used by the HDF5/NetCDF parsers, so all "scientific" formats share one
// contract on the JS side regardless of which engine produced them.
const PARSE_DATASET_PY = `
import json
import numpy as np

def _ds_cell(v):
    if isinstance(v, (bytes, bytearray)):
        return v.decode("utf-8", errors="replace")
    if isinstance(v, float) and v != v:  # NaN
        return ""
    if isinstance(v, (np.integer,)):
        return int(v)
    if isinstance(v, (np.floating,)):
        return float(v)
    if isinstance(v, (np.ndarray,)):
        return json.dumps(v.tolist())
    if isinstance(v, (list, tuple)):
        return json.dumps(list(v))
    try:
        if v != v:  # pandas NaT / NaN
            return ""
    except Exception:
        pass
    return v

def _ds_df_to_result(df):
    df = df.reset_index(drop=True)
    headers = [str(c) for c in df.columns]
    rows = [[_ds_cell(v) for v in row] for row in df.itertuples(index=False, name=None)]
    return {"kind": "tabular", "headers": headers, "rows": rows}

def _ds_array_listing(arrays):
    headers = ["array_name", "dtype", "shape", "elements", "bytes"]
    rows = []
    for name, arr in arrays:
        arr = np.asarray(arr)
        rows.append([name, str(arr.dtype), json.dumps(list(arr.shape)), int(arr.size), int(arr.nbytes)])
    return {"kind": "tensor-listing", "headers": headers, "rows": rows}

def _ds_array_to_table(name, arr):
    arr = np.asarray(arr)
    if arr.ndim <= 1:
        return {"kind": "tabular", "headers": [name], "rows": [[_ds_cell(v)] for v in arr.tolist()]}
    headers = [f"col_{i}" for i in range(arr.shape[1])]
    rows = [[_ds_cell(v) for v in row] for row in arr.tolist()]
    return {"kind": "tabular", "headers": headers, "rows": rows}

def parse_dataset(fmt, path):
    if fmt == "stata":
        import pandas as pd
        return _ds_df_to_result(pd.read_stata(path, convert_categoricals=True))
    if fmt == "sas":
        import pandas as pd
        return _ds_df_to_result(pd.read_sas(path))
    if fmt == "mat":
        from scipy.io import loadmat
        mat = loadmat(path)
        arrays = [(k, v) for k, v in mat.items() if not k.startswith("__")]
        if len(arrays) == 0:
            raise ValueError("MAT file contains no variables.")
        if len(arrays) == 1 and np.asarray(arrays[0][1]).ndim <= 2:
            return _ds_array_to_table(arrays[0][0], arrays[0][1])
        return _ds_array_listing(arrays)
    if fmt == "orc":
        import pyarrow.orc as orc
        table = orc.ORCFile(path).read()
        return _ds_df_to_result(table.to_pandas())
    if fmt == "tfrecord":
        return _ds_parse_tfrecord(path)
    raise ValueError(f"Unsupported pyodide dataset format: {fmt}")

# ---- TFRecord / tf.Example decoding -----------------------------------
# Pure-Python record framing (struct) + a minimal protobuf walker for the
# tf.Example message family. No tensorflow dependency. tf.Example's wire
# layout (Features.feature is a protobuf map, i.e. repeated {key, value}
# entries) is a stable, public schema.

def _ds_tfr_varint(data, pos):
    result = 0
    shift = 0
    while True:
        b = data[pos]
        pos += 1
        result |= (b & 0x7F) << shift
        if not (b & 0x80):
            break
        shift += 7
    return result, pos

def _ds_tfr_read_fields(data):
    pos = 0
    n = len(data)
    out = []
    while pos < n:
        tag, pos = _ds_tfr_varint(data, pos)
        field = tag >> 3
        wire = tag & 0x7
        if wire == 0:
            val, pos = _ds_tfr_varint(data, pos)
            out.append((field, wire, val))
        elif wire == 2:
            length, pos = _ds_tfr_varint(data, pos)
            payload = data[pos:pos + length]
            pos += length
            out.append((field, wire, payload))
        elif wire == 5:
            pos += 4
        elif wire == 1:
            pos += 8
        else:
            raise ValueError(f"unsupported protobuf wire type: {wire}")
    return out

def _ds_tfr_decode_feature(payload):
    for field, wire, val in _ds_tfr_read_fields(payload):
        if field == 1:  # BytesList
            values = []
            for f2, w2, v2 in _ds_tfr_read_fields(val):
                if f2 == 1:
                    try:
                        values.append(v2.decode("utf-8"))
                    except Exception:
                        values.append(v2.hex())
            return values
        if field == 2:  # FloatList (packed)
            import struct
            count = len(val) // 4
            return list(struct.unpack(f"<{count}f", val))
        if field == 3:  # Int64List (packed varints)
            values = []
            pos = 0
            while pos < len(val):
                v, pos = _ds_tfr_varint(val, pos)
                values.append(v)
            return values
    return None

def _ds_tfr_decode_example(data):
    row = {}
    for field, wire, val in _ds_tfr_read_fields(data):
        if field != 1:
            continue
        for f2, w2, v2 in _ds_tfr_read_fields(val):
            if f2 != 1:
                continue
            key = None
            feat_val = None
            for f3, w3, v3 in _ds_tfr_read_fields(v2):
                if f3 == 1:
                    key = v3.decode("utf-8")
                elif f3 == 2:
                    feat_val = _ds_tfr_decode_feature(v3)
            if key is not None:
                row[key] = feat_val
    return row

def _ds_parse_tfrecord(path):
    import struct
    with open(path, "rb") as f:
        data = f.read()
    pos = 0
    n = len(data)
    records = []
    while pos + 12 <= n:
        length = struct.unpack("<Q", data[pos:pos + 8])[0]
        pos += 12  # length (8) + length_crc (4)
        record_data = data[pos:pos + length]
        pos += length + 4  # data + data_crc
        records.append(record_data)

    if not records:
        return {"kind": "tabular", "headers": [], "rows": []}

    parsed_rows = [_ds_tfr_decode_example(r) for r in records]
    headers = []
    for pr in parsed_rows:
        for k in pr.keys():
            if k not in headers:
                headers.append(k)

    rows = []
    for pr in parsed_rows:
        row = []
        for h in headers:
            v = pr.get(h)
            if v is None:
                row.append("")
            elif isinstance(v, list) and len(v) == 1:
                row.append(v[0])
            elif isinstance(v, list):
                row.append(json.dumps(v))
            else:
                row.append(v)
        rows.append(row)
    return {"kind": "tabular", "headers": headers, "rows": rows}
`;

async function loadPyodideInstance() {
  // Absolute: Pyodide resolves each package's file name against it, and a path without an origin is not a base it can use.
  pyodide = await loadPyodide({ indexURL: new URL(studioRuntimeAsset("https://cdn.jsdelivr.net/pyodide/v0.26.4/full/"), self.location.href).href });

  // Capture stdout / stderr
  pyodide.setStdout({
    batched: (text) => self.postMessage({ type: "output", text }),
  });
  pyodide.setStderr({
    batched: (text) => self.postMessage({ type: "error", text }),
  });

  self.postMessage({ type: "ready" });
}

loadPyodideInstance().catch((err) => {
  self.postMessage({ type: "init-error", text: String(err) });
});

// ── Notebooks ───────────────────────────────────────────────────────────────────────────────────
// Each open notebook has variables of its own. Messages go back in Jupyter's shapes (stream, display_data,
// execute_result, error), so the notebook editor reads this worker and a Jupyter server the same way.
const NOTEBOOK_PY = String.raw`
import ast, asyncio, base64, builtins, inspect, io, json, re, sys, traceback
import warnings

# Pyodide's pandas prints this on its first import; nobody running a notebook here can act on it.
warnings.filterwarnings("ignore", message=r"(?s).*Pyarrow will become a required dependency.*")

_dlway_nb = {}
_dlway_count = {}

def _dlway_ns(key):
    if key not in _dlway_nb:
        _dlway_nb[key] = {"__name__": "__main__", "__builtins__": builtins}
    return _dlway_nb[key]

class _DlwayStream(io.TextIOBase):
    def __init__(self, name, emit):
        self.name, self.emit, self.pending = name, emit, ""
    def writable(self):
        return True
    def write(self, text):
        if text:
            self.pending += text
            if "\n" in self.pending or len(self.pending) > 4096:
                self.flush()
        return len(text)
    def flush(self):
        if self.pending:
            text, self.pending = self.pending, ""
            self.emit("stream", json.dumps({"name": self.name, "text": text}))

def _dlway_bundle(value):
    data = {}
    try:
        data["text/plain"] = repr(value)
    except Exception as error:
        data["text/plain"] = "<%s: repr failed: %s>" % (type(value).__name__, error)
    for method, mime in (("_repr_html_", "text/html"), ("_repr_markdown_", "text/markdown"), ("_repr_svg_", "image/svg+xml")):
        maker = getattr(value, method, None)
        if callable(maker) and not inspect.isclass(value):
            try:
                made = maker()
                if made is not None:
                    data[mime] = made
            except Exception:
                pass
    maker = getattr(value, "_repr_png_", None)
    png = None
    if callable(maker) and not inspect.isclass(value):
        try:
            png = maker()
        except Exception:
            pass
    if png is None and type(value).__module__.startswith("matplotlib") and hasattr(value, "savefig"):
        buffer = io.BytesIO()
        value.savefig(buffer, format="png", bbox_inches="tight", dpi=100)
        png = buffer.getvalue()
    if isinstance(png, (bytes, bytearray)):
        data["image/png"] = base64.b64encode(bytes(png)).decode("ascii")
    return data

def _dlway_figures(emit):
    if "matplotlib.pyplot" not in sys.modules:
        return
    plt = sys.modules["matplotlib.pyplot"]
    for number in plt.get_fignums():
        buffer = io.BytesIO()
        plt.figure(number).savefig(buffer, format="png", bbox_inches="tight", dpi=100)
        emit("display_data", json.dumps({"data": {"image/png": base64.b64encode(buffer.getvalue()).decode("ascii")}, "metadata": {}}))
    plt.close("all")

async def _dlway_pip_install(*packages):
    import micropip
    print("Installing " + " ".join(packages) + " …")
    await micropip.install([p for p in packages if not p.startswith("-")])
    print("Installed.")

def _dlway_magics(source):
    """IPython's %magics and !commands, for a cell that is not plain Python."""
    out = []
    for line in source.split("\n"):
        bare = line.lstrip()
        indent = line[: len(line) - len(bare)]
        pip = re.match(r"[%!]\s*pip3?\s+install\s+(.*)", bare)
        if pip:
            names = [n for n in pip.group(1).split() if not n.startswith("-")]
            out.append(indent + "await __dlway_pip_install(" + ", ".join(json.dumps(n.strip("'\"")) for n in names) + ")")
        elif bare.startswith("%%"):
            continue
        elif re.match(r"%(time|timeit|prun)\s+", bare):
            out.append(indent + re.sub(r"%\w+\s+", "", bare, count=1))
        elif bare.startswith("%"):
            out.append(indent + "pass")
        elif bare.startswith("!"):
            out.append(indent + "raise RuntimeError('Shell commands do not run in the browser. Use %pip install, or run this in DLWAY Desktop.')")
        else:
            out.append(line)
    return "\n".join(out)

async def _dlway_nb_run(key, source, emit):
    ns = _dlway_ns(key)
    _dlway_count[key] = _dlway_count.get(key, 0) + 1
    count = _dlway_count[key]
    out, err = _DlwayStream("stdout", emit), _DlwayStream("stderr", emit)
    saved = sys.stdout, sys.stderr
    sys.stdout, sys.stderr = out, err

    def display(*values, **_kwargs):
        out.flush()
        for value in values:
            emit("display_data", json.dumps({"data": _dlway_bundle(value), "metadata": {}}, default=str))

    ns["display"] = display
    ns["__dlway_pip_install"] = _dlway_pip_install
    try:
        if "matplotlib" in source or "plt." in source:
            try:
                import matplotlib
                matplotlib.use("Agg")
                import matplotlib.pyplot as plt
                plt.show = lambda *a, **k: _dlway_figures(emit)
            except ImportError:
                pass
        try:
            tree = ast.parse(source, "<cell>", "exec")
        except SyntaxError:
            tree = ast.parse(_dlway_magics(source), "<cell>", "exec")
        flags = ast.PyCF_ALLOW_TOP_LEVEL_AWAIT
        last = None
        if tree.body and isinstance(tree.body[-1], ast.Expr) and not source.rstrip().endswith(";"):
            last = ast.Expression(tree.body.pop().value)
        body = compile(tree, "<cell>", "exec", flags=flags)
        outcome = eval(body, ns)
        if body.co_flags & inspect.CO_COROUTINE:
            await outcome
        if last is not None:
            expression = compile(last, "<cell>", "eval", flags=flags)
            value = eval(expression, ns)
            if expression.co_flags & inspect.CO_COROUTINE:
                value = await value
            if value is not None:
                ns["_"] = value
                out.flush()
                emit("execute_result", json.dumps({"data": _dlway_bundle(value), "metadata": {}, "execution_count": count}, default=str))
        out.flush()
        _dlway_figures(emit)
    except BaseException as error:
        out.flush()
        err.flush()
        if isinstance(error, SyntaxError):
            lines = traceback.format_exception_only(type(error), error)
        else:
            frames = [f for f in traceback.extract_tb(error.__traceback__) if f.filename == "<cell>"]
            lines = (["Traceback (most recent call last):\n"] + traceback.format_list(frames) if frames else []) + traceback.format_exception_only(type(error), error)
        emit("error", json.dumps({"ename": type(error).__name__, "evalue": str(error), "traceback": "".join(lines).rstrip("\n").split("\n")}))
    finally:
        out.flush()
        err.flush()
        sys.stdout, sys.stderr = saved
        emit("execute_reply", json.dumps({"execution_count": count}))

def _dlway_nb_complete(key, code, cursor):
    ns = _dlway_ns(key)
    before = code[:cursor]
    word = re.search(r"[A-Za-z_]\w*$", before)
    start = cursor - len(word.group()) if word else cursor
    matches, types = [], []
    try:
        import jedi
        line = before.count("\n") + 1
        column = len(before) - (before.rfind("\n") + 1)
        for i, item in enumerate(jedi.Interpreter(code, [ns]).complete(line, column)[:200]):
            matches.append(item.name)
            types.append(item.type if i < 60 else "")
    except ImportError:
        import rlcompleter
        expression = re.search(r"[A-Za-z_][\w\.]*$", before)
        if expression:
            completer, state = rlcompleter.Completer(ns), 0
            text = expression.group()
            while state < 200:
                found = completer.complete(text, state)
                if found is None:
                    break
                matches.append(found.rstrip("(").split(".")[-1])
                types.append("")
                state += 1
    except Exception:
        pass
    return json.dumps({"matches": matches, "types": types, "start": start, "end": cursor})
`;

let notebookReady = false;
let jediRequested = false;
async function ensureNotebook() {
  if (notebookReady) return;
  await pyodide.runPythonAsync(NOTEBOOK_PY);
  notebookReady = true;
}

async function handleNotebook(data) {
  const { type, id, key, code, cursor } = data;
  const emit = (msgType, json) => self.postMessage({ type: "nb-message", id, msgType, content: JSON.parse(json) });
  if (!pyodide) {
    if (type === "nb-run") emit("error", JSON.stringify({ ename: "Error", evalue: "Python is not ready yet.", traceback: ["Python is not ready yet."] }));
    self.postMessage({ type: "nb-done", id });
    return;
  }
  try {
    await ensureNotebook();
    if (type === "nb-reset") {
      pyodide.globals.set("_dlway_key", key);
      await pyodide.runPythonAsync("_dlway_nb.pop(_dlway_key, None); _dlway_count.pop(_dlway_key, None)");
    } else if (type === "nb-complete") {
      // Fetched once, in the background: until it is here the plainer completer answers.
      if (!jediRequested) {
        jediRequested = true;
        pyodide.loadPackage("jedi").catch(() => {});
      }
      const complete = pyodide.globals.get("_dlway_nb_complete");
      const result = complete(key, code, cursor);
      complete.destroy();
      self.postMessage({ type: "nb-done", id, result: JSON.parse(result) });
      return;
    } else {
      // The packages the cell imports are fetched before it runs.
      await pyodide.loadPackagesFromImports(code).catch((err) => emit("stream", JSON.stringify({ name: "stderr", text: `Could not load a package: ${err}\n` })));
      if (/^\s*[%!]\s*pip3?\s+install/m.test(code)) await pyodide.loadPackage("micropip");
      const run = pyodide.globals.get("_dlway_nb_run");
      try {
        await run(key, code, emit);
      } finally {
        run.destroy();
      }
    }
  } catch (err) {
    emit("error", JSON.stringify({ ename: "Error", evalue: String(err), traceback: [String(err)] }));
  }
  self.postMessage({ type: "nb-done", id });
}

self.onmessage = async (e) => {
  const { type, code, id, packages, dataIn, dataInName, captureVar, loadPackages } = e.data;

  if (type === "nb-run" || type === "nb-complete" || type === "nb-reset") {
    await handleNotebook(e.data);
    return;
  }

  if (type === "run") {
    interrupted = false;

    if (!pyodide) {
      self.postMessage({ type: "error", text: "Pyodide not ready yet.", id });
      self.postMessage({ type: "done", id });
      return;
    }

    try {
      // Optional data-in/data-out extension used by the preprocessing custom_code step
      // (lib/ml/preprocessing/sandboxBridge.ts) — the Copilot's run_python tool never sets
      // these, so this is a no-op for that caller.
      if (dataIn !== undefined) {
        pyodide.globals.set(dataInName || "df", pyodide.toPy(dataIn));
      }

      // A step a person wrote asks for the packages its imports need (numpy, pandas…): they are fetched before it runs.
      if (loadPackages) {
        try {
          await pyodide.loadPackagesFromImports(code);
        } catch (err) {
          self.postMessage({ type: "error", text: "Could not load a package the code imports: " + String(err), id });
          self.postMessage({ type: "done", id });
          return;
        }
      }

      // Wrap matplotlib to capture figures as base64 PNGs
      const wrappedCode = `
import sys
import io

_outputs = []

# Patch matplotlib if it's used
try:
    import matplotlib
    matplotlib.use('Agg')
    import matplotlib.pyplot as plt
    _plt_show_orig = plt.show
    def _plt_show_patched(*args, **kwargs):
        import base64
        buf = io.BytesIO()
        plt.savefig(buf, format='png', bbox_inches='tight', dpi=100)
        buf.seek(0)
        b64 = base64.b64encode(buf.read()).decode('utf-8')
        from js import postMessage, Object  # noqa
        from pyodide.ffi import to_js
        # A Python dict reaches JavaScript as a proxy, which postMessage cannot clone: it goes as a plain object.
        postMessage(to_js({'type': 'image', 'content': b64}, dict_converter=Object.fromEntries))
        plt.clf()
    plt.show = _plt_show_patched
except ImportError:
    pass

${code}
`;

      await pyodide.runPythonAsync(wrappedCode);

      if (captureVar) {
        try {
          const resultPy = pyodide.globals.get(captureVar);
          const resultJs = resultPy && typeof resultPy.toJs === "function"
            ? resultPy.toJs({ dict_converter: Object.fromEntries })
            : resultPy;
          self.postMessage({ type: "data-result", id, data: resultJs });
          if (resultPy && typeof resultPy.destroy === "function") resultPy.destroy();
        } catch (err) {
          self.postMessage({ type: "error", text: `Could not read back "${captureVar}": ${String(err)}`, id });
        }
      }
    } catch (err) {
      self.postMessage({ type: "error", text: String(err), id });
    }

    self.postMessage({ type: "done", id });
  }

  if (type === "interrupt") {
    interrupted = true;
    // Pyodide doesn't have true interrupt yet; we just flag it
  }

  if (type === "parse-dataset") {
    const { formatId, buffer, fileName } = e.data;

    if (!pyodide) {
      self.postMessage({ type: "parse-dataset-error", id, message: "Pyodide not ready yet." });
      return;
    }

    const packages = PARSE_DATASET_PACKAGES[formatId];
    if (!packages) {
      self.postMessage({ type: "parse-dataset-error", id, message: `Unsupported pyodide dataset format: "${formatId}"` });
      return;
    }

    const safeName = String(fileName || "data").replace(/[^\w.\-]/g, "_");
    const path = `/tmp_${id}_${safeName}`;

    try {
      self.postMessage({ type: "output", id, text: `Loading Python packages: ${packages.join(", ")}...` });
      await pyodide.loadPackage(packages);

      if (!parseDatasetReady) {
        await pyodide.runPythonAsync(PARSE_DATASET_PY);
        parseDatasetReady = true;
      }

      pyodide.FS.writeFile(path, new Uint8Array(buffer));
      pyodide.globals.set("_ds_path", path);
      pyodide.globals.set("_ds_fmt", formatId);

      const resultJson = await pyodide.runPythonAsync(
        "import json\njson.dumps(parse_dataset(_ds_fmt, _ds_path))"
      );
      self.postMessage({ type: "parse-dataset-result", id, result: resultJson });
    } catch (err) {
      self.postMessage({ type: "parse-dataset-error", id, message: String(err) });
    } finally {
      try {
        pyodide.FS.unlink(path);
      } catch {
        // best-effort cleanup
      }
    }

    return;
  }

  if (type === "check-syntax") {
    const { code: srcCode, id: checkId } = e.data;

    if (!pyodide) {
      self.postMessage({ type: "syntax-check-result", id: checkId, error: null });
      return;
    }

    try {
      if (!syntaxCheckReady) {
        await pyodide.runPythonAsync(SYNTAX_CHECK_PY);
        syntaxCheckReady = true;
      }
      pyodide.globals.set("_syntax_src", srcCode || "");
      const resultJson = await pyodide.runPythonAsync("_check_syntax(_syntax_src)");
      self.postMessage({ type: "syntax-check-result", id: checkId, error: JSON.parse(resultJson) });
    } catch {
      // The checker itself failed (shouldn't normally happen) — report "no
      // error" rather than crash the worker or surface a bogus marker.
      self.postMessage({ type: "syntax-check-result", id: checkId, error: null });
    }

    return;
  }

  if (type === "install") {
    if (!pyodide) {
      self.postMessage({ type: "error", text: "Pyodide not ready yet.", id });
      self.postMessage({ type: "install-done", id, installed: [] });
      return;
    }

    const packageList = Array.isArray(packages)
      ? packages
      : String(code || "")
          .split(/\r?\n/)
          .map((pkg) => pkg.trim())
          .filter(Boolean);

    if (packageList.length === 0) {
      self.postMessage({ type: "install-done", id, installed: [] });
      return;
    }

    try {
      self.postMessage({
        type: "output",
        text: `micropip: installing ${packageList.join(", ")}`,
        id,
      });
      await pyodide.loadPackage("micropip");
      const micropip = pyodide.pyimport("micropip");
      await micropip.install(packageList);
      self.postMessage({ type: "install-done", id, installed: packageList });
    } catch (err) {
      self.postMessage({ type: "error", text: String(err), id });
      self.postMessage({ type: "install-done", id, installed: [] });
    }
  }
};
