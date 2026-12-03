"""DLWAY's small Python kernel for the Studio modules.

It runs code for the Studio (PrepFlow steps, model-builder code, parsing of scientific data formats)
in a persistent namespace and speaks one JSON object per line on a private pipe: the standard library
is all it needs, so it works in any environment. The Studio's Pyodide worker had the same messages;
this is what answers them with the project's own Python.

Requests (one JSON per line on stdin):
  run            {id, code, captureVar?, dataIn?, dataInName?}
  interrupt      {}
  check-syntax   {id, code}
  missing        {id, code}                 modules the code imports that are not installed
  parse-dataset  {id, formatId, path, source}
  find           {id, names}                which module names are installed
Replies (one JSON per line on the protocol pipe):
  ready, output, error, image, data-result, done, syntax-check-result, missing-result,
  parse-dataset-result, parse-dataset-error, find-result
"""

import ast
import asyncio
import base64
import ctypes
import importlib.util
import inspect
import io
import json
import os
import queue
import sys
import threading
import traceback

# The protocol uses a private copy of the real stdout. Anything native code writes to file descriptor 1
# goes to stderr, so it can never be mistaken for a message.
_proto = os.fdopen(os.dup(1), "w", encoding="utf-8", buffering=1)
os.dup2(2, 1)
_send_lock = threading.Lock()
_current = {"id": None}
_main_thread = threading.main_thread().ident


def _fallback(value):
    """JSON for what json does not know: numpy and pandas values, dates, sets."""
    for attribute in ("to_dict", "tolist", "isoformat", "item"):
        method = getattr(value, attribute, None)
        if callable(method):
            try:
                return method("records") if attribute == "to_dict" and hasattr(value, "columns") else method()
            except Exception:
                continue
    if isinstance(value, (set, frozenset, tuple)):
        return list(value)
    return str(value)


def send(message):
    line = json.dumps(message, separators=(",", ":"), default=_fallback, allow_nan=False)
    with _send_lock:
        _proto.write(line + "\n")
        _proto.flush()


def _safe_send(message):
    try:
        send(message)
    except ValueError:
        # NaN or infinity somewhere in the data: JSON has no value for them.
        send(json.loads(json.dumps(message, default=_fallback).replace("NaN", "null").replace("Infinity", "null")))


class _Stream(io.TextIOBase):
    """sys.stdout and sys.stderr while code runs: whole lines become messages."""

    def __init__(self, kind):
        self.kind = kind
        self.pending = ""

    def writable(self):
        return True

    def write(self, text):
        if not text:
            return 0
        self.pending += text
        while "\n" in self.pending:
            line, self.pending = self.pending.split("\n", 1)
            send({"type": self.kind, "text": line})
        return len(text)

    def flush(self):
        if self.pending:
            send({"type": self.kind, "text": self.pending})
            self.pending = ""


_stdout = _Stream("output")
_stderr = _Stream("error")
sys.stdout = _stdout
sys.stderr = _stderr
sys.stdin = io.StringIO("")

_namespace = {"__name__": "__main__", "__builtins__": __builtins__}
_loop = asyncio.new_event_loop()
asyncio.set_event_loop(_loop)
_private = {"__name__": "__dlway__", "__builtins__": __builtins__}
_matplotlib_ready = False


def _patch_matplotlib():
    """Figures shown by the code go back as PNG images instead of opening a window."""
    global _matplotlib_ready
    if _matplotlib_ready or importlib.util.find_spec("matplotlib") is None:
        return
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    def show(*_args, **_kwargs):
        buffer = io.BytesIO()
        plt.savefig(buffer, format="png", bbox_inches="tight", dpi=100)
        send({"type": "image", "content": base64.b64encode(buffer.getvalue()).decode("ascii")})
        plt.clf()

    plt.show = show
    _matplotlib_ready = True


def _own_traceback(error):
    frames = traceback.extract_tb(error.__traceback__)
    # Drop the frame of this file that called exec().
    frames = [f for f in frames if not f.filename.endswith("dlway_kernel.py")] or frames
    text = "".join(traceback.format_list(frames)) if frames else ""
    return "Traceback (most recent call last):\n" + text + "".join(traceback.format_exception_only(type(error), error))


def _run(request):
    _current["id"] = request.get("id")
    code = request.get("code", "")
    try:
        if request.get("dataIn") is not None:
            _namespace[request.get("dataInName") or "df"] = request.get("dataIn")
        if "matplotlib" in code or "plt." in code:
            _patch_matplotlib()
        # Top-level await works, as it did in the Studio's Pyodide runner (generated code awaits dataset batches).
        compiled = compile(code, "<dlway>", "exec", flags=ast.PyCF_ALLOW_TOP_LEVEL_AWAIT)
        result = eval(compiled, _namespace)
        if compiled.co_flags & inspect.CO_COROUTINE:
            _loop.run_until_complete(result)
        _stdout.flush()
        capture = request.get("captureVar")
        if capture:
            if capture in _namespace:
                _safe_send({"type": "data-result", "id": request.get("id"), "data": _namespace[capture]})
            else:
                send({"type": "error", "id": request.get("id"), "text": 'Could not read back "%s": it was never set.' % capture})
    except KeyboardInterrupt:
        _stdout.flush()
        send({"type": "error", "id": request.get("id"), "text": "KeyboardInterrupt: stopped."})
    except SystemExit:
        _stdout.flush()
    except BaseException as error:  # the user's code may raise anything
        _stdout.flush()
        send({"type": "error", "id": request.get("id"), "text": _own_traceback(error)})
    finally:
        _stderr.flush()
        send({"type": "done", "id": request.get("id")})
        _current["id"] = None


def _top_level_imports(code):
    names = set()
    try:
        tree = ast.parse(code)
    except SyntaxError:
        return names
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            names.update(alias.name.split(".")[0] for alias in node.names)
        elif isinstance(node, ast.ImportFrom) and node.level == 0 and node.module:
            names.add(node.module.split(".")[0])
    return names


def _installed(name):
    try:
        return name in sys.builtin_module_names or importlib.util.find_spec(name) is not None
    except (ImportError, ValueError):
        return False


def _check_syntax(request):
    try:
        ast.parse(request.get("code", ""))
        send({"type": "syntax-check-result", "id": request.get("id"), "error": None})
    except SyntaxError as error:
        send({"type": "syntax-check-result", "id": request.get("id"), "error": {"line": error.lineno or 1, "col": error.offset or 1, "message": error.msg or str(error)}})


def _parse_dataset(request):
    _current["id"] = request.get("id")
    try:
        if "parse_dataset" not in _private:
            exec(compile(request["source"], "<parse-dataset>", "exec"), _private)
        result = _private["parse_dataset"](request["formatId"], request["path"])
        send({"type": "parse-dataset-result", "id": request.get("id"), "result": json.dumps(result, default=_fallback)})
    except BaseException as error:
        send({"type": "parse-dataset-error", "id": request.get("id"), "message": "%s: %s" % (type(error).__name__, error)})
    finally:
        _current["id"] = None


_queue = queue.Queue()


def _reader():
    """Reads requests. `interrupt` is answered here, so it works while code is running."""
    for line in iter(_stdin.readline, ""):
        line = line.strip()
        if not line:
            continue
        try:
            request = json.loads(line)
        except ValueError:
            continue
        kind = request.get("type")
        if kind == "interrupt":
            if _current["id"] is not None:
                ctypes.pythonapi.PyThreadState_SetAsyncExc(ctypes.c_ulong(_main_thread), ctypes.py_object(KeyboardInterrupt))
        elif kind == "check-syntax":
            _check_syntax(request)
        elif kind == "find":
            send({"type": "find-result", "id": request.get("id"), "installed": {name: _installed(name) for name in request.get("names", [])}})
        elif kind == "missing":
            send({"type": "missing-result", "id": request.get("id"), "missing": sorted(n for n in _top_level_imports(request.get("code", "")) if not _installed(n))})
        else:
            _queue.put(request)
    # The Studio closed the pipe (it exited or reloaded): stop, even in the middle of a run.
    os._exit(0)


_stdin = io.TextIOWrapper(sys.__stdin__.buffer, encoding="utf-8")


def main():
    sys.path.insert(0, os.getcwd())
    threading.Thread(target=_reader, daemon=True).start()
    send({"type": "ready", "python": sys.version.split()[0], "executable": sys.executable})
    while True:
        try:
            request = _queue.get()
            kind = request.get("type")
            if kind == "run":
                _run(request)
            elif kind == "parse-dataset":
                _parse_dataset(request)
        except KeyboardInterrupt:
            # An interrupt that arrived just after the code finished.
            pass


if __name__ == "__main__":
    main()
