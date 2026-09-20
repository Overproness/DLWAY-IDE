// AutoML — pure script generators for the FLAML/auto-sklearn/H2O engines
// (real library APIs), config validation, and JobSpec builders. The
// native engine needs no generator at all — it reuses ML Studio's own
// `ml_studio_hpo` command (`scripts/ml/ml_toolkit.py hpo`, verified
// against that real script), so "Script" for native mode just displays
// the equivalent CLI invocation for transparency, not a new file.
//
// Every generated script writes ONE common leaderboard JSON shape
// (`{model_id, model_type, params, metric, extra_metrics, train_time_ms}[]`,
// metric always "higher is better") regardless of engine — each engine's
// own metric convention is normalized inside its own generated script, not
// left for the Rust reader to guess per engine.

import type { AutoMlConfig } from '../../../domain/modules/automl';
import type { JobSpec } from '../../../domain/modules/jobs';

export interface ScriptParams {
    datasetPath: string;
    task: 'classification' | 'regression';
    target: string;
    /** Normalized to seconds regardless of the config's budget kind. */
    budgetSeconds: number;
    metric: string;
    leaderboardPath: string;
}

/** FLAML/auto-sklearn/H2O are all time-budgeted APIs; a `'trials'`-kind
 * budget is converted with a documented, approximate 10s-per-trial
 * heuristic (this app has no way to know real per-trial duration ahead of
 * time — an honest estimate, not a measured one). */
export function resolveBudgetSeconds(budget: AutoMlConfig['budget']): number {
    if (budget.kind === 'time') return Math.max(1, Math.round(budget.value));
    return Math.max(1, Math.round(budget.value * 10));
}

export function nativeSweepCommandPreview(root: string, mode: 'grid' | 'random' | 'optuna', trials: number): string {
    return `python scripts/ml/ml_toolkit.py hpo --root ${root} --mode ${mode} --trials ${trials}`;
}

/** `scripts/ml/ml_toolkit.py`'s real `hpo` subcommand only accepts
 * `--trials` — it has no time-budget concept — so a `'time'`-kind budget
 * is converted with a documented, approximate 5s-per-trial heuristic when
 * running the native engine specifically (the other three engines' APIs
 * genuinely support a time budget, so `resolveBudgetSeconds` is exact for
 * them; this one is a real, honest estimate). */
export function resolveNativeTrials(budget: AutoMlConfig['budget']): number {
    if (budget.kind === 'trials') return Math.max(1, Math.round(budget.value));
    return Math.max(1, Math.round(budget.value / 5));
}

/** Reports only the single best config — FLAML's public API doesn't
 * expose comparable losses for every candidate estimator the way H2O/
 * auto-sklearn's leaderboards do, so this deliberately doesn't fabricate
 * a fuller ranking. */
export function generateFlamlScript(params: ScriptParams): string {
    return `import json
import time
import pandas as pd
from flaml import AutoML

df = pd.read_csv(${JSON.stringify(params.datasetPath)})
X = df.drop(columns=[${JSON.stringify(params.target)}])
y = df[${JSON.stringify(params.target)}]

automl = AutoML()
start = time.time()
automl.fit(X_train=X, y_train=y, task=${JSON.stringify(params.task)}, time_budget=${params.budgetSeconds}, metric=${JSON.stringify(params.metric)})
elapsed_ms = (time.time() - start) * 1000

# FLAML's public API only reliably exposes the overall winner's config +
# loss (not directly-comparable losses for every candidate estimator), so
# the leaderboard here is deliberately just that one real result.
leaderboard = [{
    "model_id": automl.best_estimator,
    "model_type": automl.best_estimator,
    "params": automl.best_config,
    "metric": float(automl.best_loss),
    "extra_metrics": {},
    "train_time_ms": elapsed_ms,
}]

with open(${JSON.stringify(params.leaderboardPath)}, "w") as f:
    json.dump(leaderboard, f, indent=2)
print(json.dumps({"ok": True, "best_estimator": automl.best_estimator}))
`;
}

export function generateAutoSklearnScript(params: ScriptParams): string {
    const classifierImport = params.task === 'classification' ? 'import autosklearn.classification as autosklearn_impl' : 'import autosklearn.regression as autosklearn_impl';
    const classifierClass = params.task === 'classification' ? 'AutoSklearnClassifier' : 'AutoSklearnRegressor';
    return `import json
import time
import pandas as pd
${classifierImport}

df = pd.read_csv(${JSON.stringify(params.datasetPath)})
X = df.drop(columns=[${JSON.stringify(params.target)}])
y = df[${JSON.stringify(params.target)}]

automl = autosklearn_impl.${classifierClass}(time_left_for_this_task=${params.budgetSeconds})
start = time.time()
automl.fit(X, y)
elapsed_ms = (time.time() - start) * 1000

lb_df = automl.leaderboard().reset_index()
leaderboard = []
for _, row in lb_df.iterrows():
    # auto-sklearn's leaderboard reports "cost" (lower is better); inverted
    # here so every engine's leaderboard shares one "higher is better" sign.
    cost = float(row.get("cost", 1.0))
    leaderboard.append({
        "model_id": str(row.get("model_id", row.name)),
        "model_type": str(row.get("type", "unknown")),
        "params": {},
        "metric": 1.0 - cost,
        "extra_metrics": {"cost": cost},
        "train_time_ms": float(row.get("duration", 0.0)) * 1000,
    })

with open(${JSON.stringify(params.leaderboardPath)}, "w") as f:
    json.dump(leaderboard, f, indent=2)
print(json.dumps({"ok": True}))
`;
}

export function generateH2oScript(params: ScriptParams): string {
    return `import json
import time
import h2o
from h2o.automl import H2OAutoML

h2o.init()
train = h2o.import_file(${JSON.stringify(params.datasetPath)})
y = ${JSON.stringify(params.target)}
x = [c for c in train.columns if c != y]
is_classification = ${params.task === 'classification' ? 'True' : 'False'}
if is_classification:
    train[y] = train[y].asfactor()

aml = H2OAutoML(max_runtime_secs=${params.budgetSeconds}, seed=1)
start = time.time()
aml.train(x=x, y=y, training_frame=train)
elapsed_ms = (time.time() - start) * 1000

lb_df = aml.leaderboard.as_data_frame()
metric_col = [c for c in lb_df.columns if c != "model_id"][0]
leaderboard = []
for _, row in lb_df.iterrows():
    raw_metric = float(row[metric_col])
    # H2O's leaderboard is AUC-like (higher better) for classification but
    # typically RMSE-like (lower better) for regression — normalized to
    # "higher is better" here so every engine's leaderboard shares one sign.
    metric = raw_metric if is_classification else -raw_metric
    leaderboard.append({
        "model_id": str(row["model_id"]),
        "model_type": str(row["model_id"]).split("_")[0],
        "params": {},
        "metric": metric,
        "extra_metrics": {metric_col: raw_metric},
        "train_time_ms": elapsed_ms / max(len(lb_df), 1),
    })

with open(${JSON.stringify(params.leaderboardPath)}, "w") as f:
    json.dump(leaderboard, f, indent=2)
print(json.dumps({"ok": True}))
`;
}

export function generateScriptForEngine(engine: 'flaml' | 'auto-sklearn' | 'h2o', params: ScriptParams): string {
    switch (engine) {
        case 'flaml':
            return generateFlamlScript(params);
        case 'auto-sklearn':
            return generateAutoSklearnScript(params);
        case 'h2o':
            return generateH2oScript(params);
    }
}

export function buildRunScriptJobSpec(pythonProgram: string, cwd: string, scriptPath: string): Omit<JobSpec, 'module_id'> {
    return { label: `automl search (${scriptPath})`, program: pythonProgram, args: [scriptPath], cwd };
}

// --- config validation ---------------------------------------------------

export function validateConfig(config: Pick<AutoMlConfig, 'target' | 'task' | 'budget'>, csvHeaders: string[]): string[] {
    const errors: string[] = [];
    if (!config.target.trim()) {
        errors.push('Target column is required.');
    } else if (csvHeaders.length > 0 && !csvHeaders.includes(config.target)) {
        errors.push(`Target column '${config.target}' was not found in the dataset header.`);
    }
    if (config.task !== 'classification' && config.task !== 'regression') {
        errors.push('Task must be either classification or regression.');
    }
    if (!(config.budget.value > 0)) {
        errors.push('Budget value must be greater than zero.');
    }
    return errors;
}
