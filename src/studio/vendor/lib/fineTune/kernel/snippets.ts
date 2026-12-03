// The Python DLWAY runs on the attached kernel to start a LoRA run, watch it, stop it and bring its adapter back. Each snippet reads its
// parameters from a dict named `_p` (handed over as data, never spliced into the code) and leaves its answer in `_out`.
//
// What the design rests on: the run is a process of its own, started in a new session so that neither a kernel interrupt nor a kernel
// restart reaches it; it writes what it is doing to a file in its folder; DLWAY looks at that file in short calls, each of which the
// kernel answers in well under a second. So a run is not tied to the 120 to 290 seconds a call may last, or to the tab staying open.
//
// Written to work on Linux (Kaggle, Colab, a local server) and on Windows (a local server). `os.kill(pid, 0)` is how a Unix process is asked
// whether it lives; on Windows the same call ends it, so a Windows process is looked for in `tasklist` instead.

/** A run's folder name: made by DLWAY, checked again here before a path is built from it. */
export const RUN_FOLDER = /^dlway-runs\/[A-Za-z0-9_-]{6,48}$/;

const GUARD = `
import os as _os, re as _re
if not _re.match(r"^dlway-runs/[A-Za-z0-9_-]{6,48}$", _p["dir"]):
    raise ValueError("Not a DLWAY run folder.")
_d = _os.path.join(_os.getcwd(), _p["dir"])
`;

/** What the kernel is like, without importing anything heavy or touching the GPU: Python, a GPU if nvidia-smi says there is one, free disk, and whether the Hub answers. */
export const PREFLIGHT = `
import os, sys, platform, shutil, subprocess, importlib.util, importlib.metadata
_out = {"python": sys.version.split()[0], "platform": platform.system(), "cwd": os.getcwd(), "packages": {}, "gpu": None, "gpuMemoryGB": None, "freeDiskGB": None, "internet": None}
for _name, _dist in (("torch", "torch"), ("transformers", "transformers"), ("peft", "peft"), ("datasets", "datasets"), ("accelerate", "accelerate")):
    try:
        _out["packages"][_name] = importlib.metadata.version(_dist) if importlib.util.find_spec(_name) is not None else None
    except Exception:
        _out["packages"][_name] = None
try:
    _smi = subprocess.run(["nvidia-smi", "--query-gpu=name,memory.total", "--format=csv,noheader,nounits"], capture_output=True, text=True, timeout=10)
    if _smi.returncode == 0 and _smi.stdout.strip():
        _first = _smi.stdout.strip().splitlines()[0].split(",")
        _out["gpu"] = _first[0].strip()
        _out["gpuMemoryGB"] = round(float(_first[1]) / 1024, 1)
except Exception:
    pass
try:
    _out["freeDiskGB"] = round(shutil.disk_usage(os.getcwd()).free / 1e9, 1)
except Exception:
    pass
try:
    import urllib.request, urllib.error
    try:
        urllib.request.urlopen(urllib.request.Request("https://huggingface.co", method="HEAD"), timeout=6)
        _out["internet"] = True
    except urllib.error.HTTPError:
        _out["internet"] = True  # it answered
    except Exception:
        _out["internet"] = False
except Exception:
    pass
`;

/** Appends (or starts) one file of the run's folder from a base64 piece. The folder is made on the first piece. */
export const UPLOAD = `${GUARD}
import base64 as _b64
_os.makedirs(_d, exist_ok=True)
_name = _os.path.basename(_p["name"])
_path = _os.path.join(_d, _name)
with open(_path, "ab" if _p["append"] else "wb") as _f:
    _f.write(_b64.b64decode(_p["b64"]))
_out = {"size": _os.path.getsize(_path)}
`;

/** Starts runner.py as a process of its own. Returns its id. */
export const LAUNCH = `${GUARD}
import sys as _sys, subprocess as _sp, threading as _th
_log = open(_os.path.join(_d, "run.log"), "ab")
_kw = {}
if _os.name == "nt":
    _kw["creationflags"] = _sp.CREATE_NEW_PROCESS_GROUP | 0x00000008  # DETACHED_PROCESS
else:
    _kw["start_new_session"] = True  # not the kernel's session: an interrupt or a restart of the kernel does not reach it
_proc = _sp.Popen([_sys.executable, "-u", "runner.py"], cwd=_d, stdout=_log, stderr=_sp.STDOUT, stdin=_sp.DEVNULL, **_kw)
_log.close()  # the process has its own hold of the log; the kernel keeping one would stop the folder being removed on Windows
with open(_os.path.join(_d, "pid"), "w") as _f:
    _f.write(str(_proc.pid))
_th.Thread(target=_proc.wait, daemon=True).start()  # collects it when it ends, so a finished run is not left half-dead
globals().setdefault("_dlway_procs", {})[_p["dir"]] = _proc
_out = {"pid": _proc.pid}
`;

/** Reads what the run has written since the last look (whole lines of the metrics file, the tail of the log) and whether it still lives. */
export const POLL = `${GUARD}
import json as _json
def _alive(_pid):
    if _os.name == "nt":
        import subprocess as _sp2
        return str(_pid) in _sp2.run(["tasklist", "/FI", "PID eq %d" % _pid, "/FO", "CSV", "/NH"], capture_output=True, text=True).stdout
    try:
        _os.kill(_pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    try:
        with open("/proc/%d/stat" % _pid) as _s:
            return _s.read().rsplit(")", 1)[1].split()[0] != "Z"  # a finished process nobody collected is not alive
    except OSError:
        return True
def _read(_name, _off, _cap, _lines):
    _path = _os.path.join(_d, _name)
    try:
        _size = _os.path.getsize(_path)
    except OSError:
        return "", 0, 0
    if _off > _size:
        _off = 0
    if not _lines and _size - _off > _cap:
        _off = _size - _cap  # the log is only a tail: skip what a long run wrote in between
    with open(_path, "rb") as _f:
        _f.seek(_off)
        _data = _f.read(_cap)
    if _lines:
        _cut = _data.rfind(b"\\n")
        _data = _data[: _cut + 1] if _cut >= 0 else b""
    return _data.decode("utf-8", "replace"), _off + len(_data), _size
if not _os.path.isdir(_d):
    _out = {"missing": True}
else:
    _m, _moff, _msize = _read("metrics.jsonl", _p["offset"], 262144, True)
    _l, _loff, _lsize = _read("run.log", _p["logOffset"], 16384, False)
    _exit = None
    try:
        with open(_os.path.join(_d, "exit.json")) as _f:
            _exit = _json.load(_f)
    except Exception:
        pass
    _alive_now = False
    if _exit is None:
        _proc = globals().get("_dlway_procs", {}).get(_p["dir"])
        if _proc is not None:
            _alive_now = _proc.poll() is None
        else:
            try:
                with open(_os.path.join(_d, "pid")) as _f:
                    _alive_now = _alive(int(_f.read().strip()))
            except Exception:
                _alive_now = False
    _out = {"missing": False, "metrics": _m, "offset": _moff, "metricsSize": _msize, "log": _l, "logOffset": _loff, "alive": _alive_now, "exit": _exit}
`;

/** Asks the run to stop after its current step (a file it looks for), or, when forced, ends the process and what it started. */
export const STOP = `${GUARD}
import json as _json, time as _time
if not _os.path.isdir(_d):
    _out = {"asked": False}
elif not _p.get("force"):
    with open(_os.path.join(_d, "STOP"), "w") as _f:
        _f.write("stop")
    _out = {"asked": True}
else:
    _killed = False
    try:
        with open(_os.path.join(_d, "pid")) as _f:
            _pid = int(_f.read().strip())
        if _os.name == "nt":
            import subprocess as _sp3
            _sp3.run(["taskkill", "/PID", str(_pid), "/T", "/F"], capture_output=True)
            _killed = True
        else:
            import signal as _signal
            try:
                _group = _os.getpgid(_pid)
                _os.killpg(_group, _signal.SIGTERM)
                _time.sleep(2)
                try:
                    _os.killpg(_group, _signal.SIGKILL)
                except ProcessLookupError:
                    pass
                _killed = True
            except ProcessLookupError:
                _killed = False
    except Exception:
        pass
    if not _os.path.exists(_os.path.join(_d, "exit.json")):
        with open(_os.path.join(_d, "exit.json"), "w") as _f:
            _json.dump({"code": -9, "killed": True}, _f)
    _out = {"asked": True, "killed": _killed}
`;

/** The files of the finished run's adapter folder, with their sizes. */
export const LIST = `${GUARD}
_o = _os.path.join(_d, "output")
_out = {"files": []}
if _os.path.isdir(_o):
    for _n in sorted(_os.listdir(_o)):
        _fp = _os.path.join(_o, _n)
        if _os.path.isfile(_fp):
            _out["files"].append({"name": _n, "size": _os.path.getsize(_fp)})
`;

/** One piece of one adapter file, as base64. */
export const READ_CHUNK = `${GUARD}
import base64 as _b64
_fp = _os.path.join(_d, "output", _os.path.basename(_p["name"]))
with open(_fp, "rb") as _f:
    _f.seek(int(_p["offset"]))
    _data = _f.read(int(_p["length"]))
_out = {"size": _os.path.getsize(_fp), "offset": int(_p["offset"]), "b64": _b64.b64encode(_data).decode("ascii")}
`;

/** Removes the run's whole folder from the kernel. */
export const CLEANUP = `${GUARD}
import shutil as _shutil
_shutil.rmtree(_d, ignore_errors=True)
globals().get("_dlway_procs", {}).pop(_p["dir"], None)
_out = {"removed": not _os.path.exists(_d)}
`;

/** What starts the script: installs only what the kernel lacks (Kaggle and Colab have most of it), then runs it as a process of its own, and says how it ended.
 *  A script that ends with exit code 3 is asking for a restart from its last checkpoint (the GPU ran out of memory in a way a new process mends, lib/training/oom):
 *  it is run again with `--resume`, at most twice. */
export const RUNNER_PY = `import importlib, importlib.util, json, os, subprocess, sys, time, traceback

NEEDED = [("transformers", "transformers>=4.46"), ("peft", "peft>=0.12"), ("datasets", "datasets>=2.20"), ("accelerate", "accelerate>=0.33"), ("pandas", "pandas"), ("torch", "torch>=2.2")]
EXIT_RESTART = 3  # the script's way of asking to be run again from its last checkpoint
MAX_RESTARTS = 2

def note(kind, **fields):
    with open("metrics.jsonl", "a", encoding="utf-8") as handle:
        handle.write(json.dumps({"kind": kind, "t": time.time(), **fields}) + "\\n")

def run_script(resume):
    """Runs finetune.py, copies what it prints to this process's own output (the run's log), and keeps the last lines for an error note."""
    command = [sys.executable, "-u", "finetune.py"] + (["--resume"] if resume else [])
    tail = []
    process = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, bufsize=1, encoding="utf-8", errors="replace")
    for line in process.stdout:
        sys.stdout.write(line)
        sys.stdout.flush()
        tail.append(line)
        del tail[:-60]
    process.wait()
    return process.returncode, "".join(tail)

code = 0
try:
    note("stage", stage="starting", message="Started on the kernel")
    missing = [spec for module, spec in NEEDED if importlib.util.find_spec(module) is None]
    if missing:
        note("stage", stage="installing", message="Installing " + ", ".join(missing))
        try:
            subprocess.check_call([sys.executable, "-m", "pip", "install", "--quiet", *missing])
        except subprocess.CalledProcessError:
            raise RuntimeError("Could not install " + ", ".join(missing) + ". The kernel needs a way to the Python package index (on Kaggle, turn Internet on in the notebook's settings). What pip said is in what the kernel printed.")
        importlib.invalidate_caches()
    restarts = 0
    while True:
        code, _ = run_script(resume=restarts > 0)
        if code == EXIT_RESTART and restarts < MAX_RESTARTS:
            restarts += 1
            note("stage", stage="loading", message="Starting again from the last checkpoint (restart %d of %d)" % (restarts, MAX_RESTARTS))
            continue
        break  # a script that ended without saying how is reported from this exit code and the tail of the log, by the one that reads the run
except SystemExit as stop:
    code = stop.code if isinstance(stop.code, int) else (0 if stop.code is None else 1)
except BaseException as error:
    code = 1
    try:
        note("error", message=str(error)[:600] or error.__class__.__name__, detail=traceback.format_exc()[-3000:])
    except Exception:
        pass
finally:
    with open("exit.json", "w") as handle:
        json.dump({"code": code, "at": time.time()}, handle)
sys.exit(code)
`;
