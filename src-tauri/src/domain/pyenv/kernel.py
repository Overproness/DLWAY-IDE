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
  jrun           {id, code}                 Jupyter mode (src-tauri/src/domain/pyenv/jupyter.rs): rich output
Replies (one JSON per line on the protocol pipe):
  ready, output, error, image, data-result, done, syntax-check-result, missing-result,
  parse-dataset-result, parse-dataset-error, find-result
  for jrun: jstream {id, name, text}, jdisplay {id, data, result, count?}, jerror {id, ename, evalue, traceback},
  then done {id, count, ok}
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
import re
import sys
import threading
import traceback

# The protocol uses a private copy of the real stdout. Anything native code writes to file descriptor 1
# goes to stderr, so it can never be mistaken for a message.
_proto = os.fdopen(os.dup(1), "w", encoding="utf-8", buffering=1)
# Plots never open a window: they come back as images.
os.environ.setdefault("MPLBACKEND", "Agg")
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


# ── Jupyter mode ──────────────────────────────────────────────────────────────────────────────
# What a Jupyter kernel would send, as plain messages: Rust (jupyter.rs) wraps them in Jupyter's envelopes.

_jcount = {"n": 0}
_jstate = {"active": False}
_PNG_LIMIT = 8 * 1024 * 1024


class _JStream(io.TextIOBase):
    """stdout and stderr during a Jupyter run: text goes out in chunks, newlines included, tied to the run."""

    def __init__(self, name):
        self.name = name
        self.pending = ""

    def writable(self):
        return True

    def write(self, text):
        if not text:
            return 0
        self.pending += text
        if "\n" in self.pending or len(self.pending) > 4096:
            self.flush()
        return len(text)

    def flush(self):
        if self.pending:
            text, self.pending = self.pending, ""
            send({"type": "jstream", "id": _current["id"], "name": self.name, "text": text})


def _mime_bundle(value):
    """The representations Jupyter front ends know, as IPython would make them."""
    data = {}
    try:
        data["text/plain"] = repr(value)
    except Exception as error:  # a broken __repr__
        data["text/plain"] = "<%s: repr failed: %s>" % (type(value).__name__, error)
    for method, mime in (("_repr_html_", "text/html"), ("_repr_markdown_", "text/markdown"), ("_repr_svg_", "image/svg+xml"), ("_repr_latex_", "text/latex"), ("_repr_json_", "application/json")):
        maker = getattr(value, method, None)
        if callable(maker):
            try:
                made = maker()
                if made is not None:
                    data[mime] = made
            except Exception:
                pass
    maker = getattr(value, "_repr_png_", None)
    png = None
    if callable(maker):
        try:
            png = maker()
        except Exception:
            png = None
    if png is None and type(value).__module__.startswith("matplotlib") and hasattr(value, "savefig"):
        buffer = io.BytesIO()
        value.savefig(buffer, format="png", bbox_inches="tight", dpi=100)
        png = buffer.getvalue()
    if isinstance(png, (bytes, bytearray)):
        if len(png) > _PNG_LIMIT:
            data["text/plain"] += "\n[image left out: larger than 8 MB]"
        else:
            data["image/png"] = base64.b64encode(bytes(png)).decode("ascii")
    return data


def _jdisplay(value, result=False):
    message = {"type": "jdisplay", "id": _current["id"], "data": _mime_bundle(value), "result": result}
    if result:
        message["count"] = _jcount["n"]
    _safe_send(message)


def display(*values, **_kwargs):
    """IPython's display(), for code written for notebooks."""
    for value in values:
        _jdisplay(value)


def _show_open_figures():
    """Figures left open at the end of a run are shown, as the notebook inline backend does."""
    if "matplotlib.pyplot" not in sys.modules:
        return
    plt = sys.modules["matplotlib.pyplot"]
    for number in plt.get_fignums():
        _jdisplay(plt.figure(number))
    plt.close("all")


def _patch_matplotlib_jupyter():
    if importlib.util.find_spec("matplotlib") is None:
        return
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    def show(*_args, **_kwargs):
        if _jstate["active"]:
            _show_open_figures()
        else:
            buffer = io.BytesIO()
            plt.savefig(buffer, format="png", bbox_inches="tight", dpi=100)
            send({"type": "image", "content": base64.b64encode(buffer.getvalue()).decode("ascii")})
            plt.clf()

    plt.show = show


_install_guard = {"on": False}


def _is_pip_install(args):
    if isinstance(args, (str, bytes)):
        text = args.decode() if isinstance(args, bytes) else args
        parts = text.split()
    else:
        try:
            parts = [str(a) for a in args]
        except TypeError:
            return False
    lowered = [os.path.basename(p).lower() for p in parts]
    for i, part in enumerate(lowered):
        if part in ("pip", "pip3", "pip.exe", "pip3.exe", "conda", "conda.exe", "mamba", "micromamba", "uv", "uv.exe") or (part == "-m" and i + 1 < len(lowered) and lowered[i + 1] in ("pip", "conda")):
            rest = lowered[i + 1:]
            return "install" in rest or "add" in rest
    return False


def _guard_installs():
    """In the person's own environment, code may not install packages by itself (docs/native-port/README rule 2):
    it is told what is missing instead. Environments DLWAY made (managed) are not guarded."""
    if _install_guard["on"]:
        return
    import subprocess

    original = subprocess.Popen

    class _GuardedPopen(original):
        def __init__(self, args, *rest, **kwargs):
            if _is_pip_install(args):
                raise PermissionError(
                    "DLWAY does not install packages into this Python environment without asking. "
                    "Install what is missing from the Python view (or use an environment DLWAY manages), then run again."
                )
            super().__init__(args, *rest, **kwargs)

    subprocess.Popen = _GuardedPopen
    _install_guard["on"] = True


def _shell(command):
    """A notebook's `!command`: run in a shell, its output shown in the cell. In the person's own environment the
    install guard applies, so `!pip install` is refused there as it is from code."""
    import subprocess

    done = subprocess.Popen(command, shell=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL, text=True, errors="replace")
    for line in done.stdout:
        sys.stdout.write(line)
    done.wait()


def _magics(source):
    """IPython's %magics and !commands, for a cell that is not plain Python."""
    out = []
    for line in source.split("\n"):
        bare = line.lstrip()
        indent = line[: len(line) - len(bare)]
        pip = re.match(r"%\s*pip3?\s+(.*)", bare)
        if pip:
            out.append(indent + "__dlway_shell(%r)" % ('"%s" -m pip %s' % (sys.executable, pip.group(1))))
        elif bare.startswith("%%"):
            continue
        elif re.match(r"%(time|timeit|prun)\s+", bare):
            out.append(indent + re.sub(r"%\w+\s+", "", bare, count=1))
        elif bare.startswith("%"):
            out.append(indent + "pass")
        elif bare.startswith("!"):
            out.append(indent + "__dlway_shell(%r)" % bare[1:])
        else:
            out.append(line)
    return "\n".join(out)


def _complete(request):
    """What could complete the code at the cursor: jedi when this Python has it, else the standard completer."""
    code, cursor = request.get("code", ""), int(request.get("cursor") or 0)
    before = code[:cursor]
    word = re.search(r"[A-Za-z_]\w*$", before)
    start = cursor - len(word.group()) if word else cursor
    matches, types = [], []
    try:
        if importlib.util.find_spec("jedi") is not None:
            import jedi

            line = before.count("\n") + 1
            column = len(before) - (before.rfind("\n") + 1)
            for i, item in enumerate(jedi.Interpreter(code, [_namespace]).complete(line, column)[:200]):
                matches.append(item.name)
                types.append(item.type if i < 60 else "")
        else:
            import rlcompleter

            expression = re.search(r"[A-Za-z_][\w\.]*$", before)
            if expression:
                completer = rlcompleter.Completer(_namespace)
                for state in range(200):
                    found = completer.complete(expression.group(), state)
                    if found is None:
                        break
                    matches.append(found.rstrip("()").split(".")[-1])
                    types.append("")
    except Exception:  # completion must never disturb the kernel
        pass
    send({"type": "jcomplete-result", "id": request.get("id"), "matches": matches, "types": types, "start": start, "end": cursor})


def _jrun(request):
    _current["id"] = request.get("id")
    if not request.get("allowInstall"):
        _guard_installs()
    _jcount["n"] += 1
    _jstate["active"] = True
    _namespace.setdefault("display", display)
    out, err = _JStream("stdout"), _JStream("stderr")
    saved = sys.stdout, sys.stderr
    sys.stdout, sys.stderr = out, err
    ok = True
    try:
        code = request.get("code", "")
        if "matplotlib" in code or "plt." in code:
            _patch_matplotlib_jupyter()
        flags = ast.PyCF_ALLOW_TOP_LEVEL_AWAIT
        try:
            tree = ast.parse(code, "<cell>", "exec")
        except SyntaxError:
            _namespace["__dlway_shell"] = _shell
            tree = ast.parse(_magics(code), "<cell>", "exec")
        last = None
        if tree.body and isinstance(tree.body[-1], ast.Expr):
            last = ast.Expression(tree.body.pop().value)
        body = compile(tree, "<cell>", "exec", flags=flags)
        outcome = eval(body, _namespace)
        if body.co_flags & inspect.CO_COROUTINE:
            _loop.run_until_complete(outcome)
        if last is not None:
            expression = compile(last, "<cell>", "eval", flags=flags)
            value = eval(expression, _namespace)
            if expression.co_flags & inspect.CO_COROUTINE:
                value = _loop.run_until_complete(value)
            if value is not None:
                _namespace["_"] = value
                out.flush()
                _jdisplay(value, result=True)
        out.flush()
        err.flush()
        _show_open_figures()
    except KeyboardInterrupt:
        ok = False
        out.flush()
        _safe_send({"type": "jerror", "id": request.get("id"), "ename": "KeyboardInterrupt", "evalue": "", "traceback": ["KeyboardInterrupt: stopped."]})
    except SystemExit:
        out.flush()
    except BaseException as error:  # the person's code may raise anything
        ok = False
        out.flush()
        err.flush()
        text = "".join(traceback.format_exception_only(type(error), error)) if isinstance(error, SyntaxError) else _own_traceback(error)
        _safe_send({"type": "jerror", "id": request.get("id"), "ename": type(error).__name__, "evalue": str(error), "traceback": text.rstrip("\n").split("\n")})
    finally:
        out.flush()
        err.flush()
        sys.stdout, sys.stderr = saved
        _jstate["active"] = False
        send({"type": "done", "id": request.get("id"), "count": _jcount["n"], "ok": ok})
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


# Requests come on a private copy of the stdin pipe, and stdin itself becomes the null device. On Windows a thread
# waiting in a read of a pipe blocks every other use of that pipe's handle, and starting any subprocess duplicates
# the standard handles: with the pipe still on stdin, `import numpy` (which asks `platform`, which starts `cmd`)
# waited forever.
_stdin_fd = os.dup(0)
_null_fd = os.open(os.devnull, os.O_RDONLY)
os.dup2(_null_fd, 0)
os.close(_null_fd)
_stdin = io.TextIOWrapper(io.BufferedReader(io.FileIO(_stdin_fd, "r")), encoding="utf-8")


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
            elif kind == "jrun":
                _jrun(request)
            elif kind == "jcomplete":
                _complete(request)
            elif kind == "parse-dataset":
                _parse_dataset(request)
        except KeyboardInterrupt:
            # An interrupt that arrived just after the code finished.
            pass


if __name__ == "__main__":
    main()
