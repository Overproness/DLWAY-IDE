// The real Optuna library as a sampler. Optuna runs in Python (the app's Pyodide worker); each trial's model is trained in JavaScript. They talk through
// Optuna's ask-and-tell interface: ask the study for the next trial's settings, train with them, tell the study the score.
//
// The search space is handed to Python as data (never spliced into code) and each setting is suggested the define-by-run way, so a setting that depends
// on another (gamma only for some kernels) is suggested only when it applies, exactly as in the built-in samplers. The sampler is Optuna's TPE
// (`TPESampler`) with the search's seed.
//
// Optuna 3.6.1 is pinned, with alembic 1.13.3: newer releases need a newer typing-extensions than Pyodide ships. The first use downloads Python and the
// packages; later uses are cached by the browser.

import { PythonSession, type PythonSessionLike, type PythonWorkerFactory } from "./pythonSession";
import type { Sampler } from "./samplers";
import type { Direction, Params, SearchSpace, Trial } from "./types";

export const OPTUNA_PACKAGES = ["alembic==1.13.3", "optuna==3.6.1"];

/** Defines the study and its helpers in the Python session. `_cfg` is the search's settings, handed in as data. */
export const OPTUNA_SETUP = `
import optuna
from optuna.distributions import CategoricalDistribution, FloatDistribution, IntDistribution
from optuna.trial import TrialState, create_trial

optuna.logging.set_verbosity(optuna.logging.ERROR)

_space = list(_cfg["space"])
_open = {}

def _distribution(s):
    if s["kind"] == "categorical":
        return CategoricalDistribution(list(s["choices"]))
    if s["kind"] == "int":
        log = bool(s.get("log"))
        return IntDistribution(int(s["min"]), int(s["max"]), log=log, step=1 if log else int(s.get("step") or 1))
    return FloatDistribution(float(s["min"]), float(s["max"]), log=bool(s.get("log")))

def _applies(s, chosen):
    w = s.get("when")
    return (not w) or (chosen.get(w["param"]) in list(w["in"]))

_study = optuna.create_study(direction=str(_cfg["direction"]), sampler=optuna.samplers.TPESampler(seed=int(_cfg["seed"])))

# Trials from an earlier run of the same search: replayed, so the sampler knows what was tried.
for _old in list(_cfg.get("replay") or []):
    try:
        _dists = {s["name"]: _distribution(s) for s in _space if s["name"] in _old["params"]}
        _study.add_trial(create_trial(params=dict(_old["params"]), distributions=_dists, value=float(_old["value"])))
    except Exception:
        pass

def _ask():
    t = _study.ask()
    chosen = {}
    for s in _space:
        if not _applies(s, chosen):
            continue
        name = s["name"]
        if s["kind"] == "categorical":
            chosen[name] = t.suggest_categorical(name, list(s["choices"]))
        elif s["kind"] == "int":
            log = bool(s.get("log"))
            chosen[name] = t.suggest_int(name, int(s["min"]), int(s["max"]), step=1 if log else int(s.get("step") or 1), log=log)
        else:
            chosen[name] = t.suggest_float(name, float(s["min"]), float(s["max"]), log=bool(s.get("log")))
    _open[t.number] = t
    return {"number": t.number, "params": chosen}

def _tell(r):
    t = _open.pop(int(r["number"]), None)
    if t is None:
        return
    if r["state"] == "complete":
        _study.tell(t, float(r["value"]))
    elif r["state"] == "pruned":
        _study.tell(t, state=TrialState.PRUNED)
    else:
        _study.tell(t, state=TrialState.FAIL)
`;

export interface OptunaOptions {
  space: SearchSpace;
  seed: number;
  direction: Direction;
  /** Trials from an earlier run of the same search, replayed into the new study. */
  previous?: readonly Trial[];
  signal?: AbortSignal;
  /** Said while Python starts and Optuna is installed (the first time takes a while). */
  onStatus?: (message: string) => void;
  /** Where Python runs, when not in the browser (a connected kernel). The sampler owns it and ends it with `dispose`. */
  session?: PythonSessionLike;
  /** The browser's Python worker, for tests. */
  workerFactory?: PythonWorkerFactory;
}

interface Asked {
  number: number;
  params: Params;
}

/** Starts Python, installs Optuna, and creates the study. Rejects with a message if Python or the packages cannot be loaded. */
export async function createOptunaSampler(options: OptunaOptions): Promise<Sampler> {
  const session: PythonSessionLike = options.session ?? new PythonSession(options.workerFactory);
  try {
    options.onStatus?.(options.session ? "Checking the remote kernel…" : "Starting Python (the first time downloads it)…");
    await session.start(options.signal);
    options.onStatus?.("Installing Optuna…");
    await session.install([...(session.optunaPackages ?? OPTUNA_PACKAGES)], options.signal);
    options.onStatus?.("Creating the study…");
    const replay = (options.previous ?? []).filter((t) => t.state === "complete" && t.value !== null).map((t) => ({ params: t.params, value: t.value }));
    await session.run(OPTUNA_SETUP, { dataIn: { space: options.space.params, seed: Math.trunc(options.seed), direction: options.direction, replay }, dataInName: "_cfg", signal: options.signal });
  } catch (err) {
    session.terminate();
    const message = err instanceof Error ? err.message : String(err);
    if (/Cancelled/.test(message)) throw err;
    throw new Error(`Optuna could not be set up: ${message.split("\n").filter(Boolean).slice(-2).join(" ")}`);
  }

  // Which Optuna trial each of the search's trials is.
  const open = new Map<number, number>();
  return {
    name: "optuna",
    async suggest(number) {
      const asked = (await session.run("_asked = _ask()", { captureVar: "_asked", signal: options.signal })) as Asked;
      open.set(number, asked.number);
      return asked.params;
    },
    async tell(trial) {
      const optunaNumber = open.get(trial.number);
      if (optunaNumber === undefined) return;
      open.delete(trial.number);
      await session.run("_tell(_result)", { dataIn: { number: optunaNumber, state: trial.state, value: trial.value ?? 0 }, dataInName: "_result", signal: options.signal });
    },
    dispose() {
      session.terminate();
    },
  };
}
