import { describe, it, expect } from 'vitest';
import {
    resolveBudgetSeconds,
    resolveNativeTrials,
    nativeSweepCommandPreview,
    generateFlamlScript,
    generateAutoSklearnScript,
    generateH2oScript,
    generateScriptForEngine,
    buildRunScriptJobSpec,
    validateConfig,
} from '../service';
import type { ScriptParams } from '../service';

const params: ScriptParams = {
    datasetPath: '/root/data/churn.csv',
    task: 'classification',
    target: 'churned',
    budgetSeconds: 300,
    metric: 'accuracy',
    leaderboardPath: '/root/.dlway/modules/automl/runs/r1/leaderboard.json',
};

describe('resolveBudgetSeconds', () => {
    it('passes a time budget through as whole seconds', () => {
        expect(resolveBudgetSeconds({ kind: 'time', value: 120 })).toBe(120);
    });

    it('converts a trials budget with the documented 10s-per-trial heuristic', () => {
        expect(resolveBudgetSeconds({ kind: 'trials', value: 24 })).toBe(240);
    });

    it('never returns less than 1 second', () => {
        expect(resolveBudgetSeconds({ kind: 'time', value: 0 })).toBe(1);
    });
});

describe('resolveNativeTrials', () => {
    it('passes a trials budget through unchanged', () => {
        expect(resolveNativeTrials({ kind: 'trials', value: 24 })).toBe(24);
    });

    it('converts a time budget with the documented 5s-per-trial heuristic', () => {
        expect(resolveNativeTrials({ kind: 'time', value: 100 })).toBe(20);
    });

    it('never returns less than 1 trial', () => {
        expect(resolveNativeTrials({ kind: 'time', value: 0 })).toBe(1);
    });
});

describe('nativeSweepCommandPreview', () => {
    it('builds the exact real CLI invocation for transparency', () => {
        expect(nativeSweepCommandPreview('/root', 'grid', 9)).toBe('python scripts/ml/ml_toolkit.py hpo --root /root --mode grid --trials 9');
    });
});

describe('generateFlamlScript', () => {
    const code = generateFlamlScript(params);

    it('reads the dataset and drops the target column for X', () => {
        expect(code).toContain('pd.read_csv("/root/data/churn.csv")');
        expect(code).toContain('df.drop(columns=["churned"])');
    });

    it('calls the real FLAML AutoML API', () => {
        expect(code).toContain('from flaml import AutoML');
        expect(code).toContain('automl.fit(X_train=X, y_train=y, task="classification", time_budget=300, metric="accuracy")');
    });

    it('writes only the single best result — no fabricated per-estimator ranking', () => {
        expect(code).toContain('automl.best_estimator');
        expect(code).toContain('automl.best_config');
        expect(code).toContain('automl.best_loss');
    });

    it('writes the leaderboard to the given path', () => {
        expect(code).toContain('open("/root/.dlway/modules/automl/runs/r1/leaderboard.json", "w")');
    });
});

describe('generateAutoSklearnScript', () => {
    it('imports the classifier module for a classification task', () => {
        const code = generateAutoSklearnScript(params);
        expect(code).toContain('import autosklearn.classification as autosklearn_impl');
        expect(code).toContain('AutoSklearnClassifier(time_left_for_this_task=300)');
    });

    it('imports the regressor module for a regression task', () => {
        const code = generateAutoSklearnScript({ ...params, task: 'regression' });
        expect(code).toContain('import autosklearn.regression as autosklearn_impl');
        expect(code).toContain('AutoSklearnRegressor(time_left_for_this_task=300)');
    });

    it('inverts cost into a higher-is-better metric', () => {
        const code = generateAutoSklearnScript(params);
        expect(code).toContain('"metric": 1.0 - cost');
    });
});

describe('generateH2oScript', () => {
    it('uses the real H2OAutoML API and factors the target for classification', () => {
        const code = generateH2oScript(params);
        expect(code).toContain('from h2o.automl import H2OAutoML');
        expect(code).toContain('train[y] = train[y].asfactor()');
        expect(code).toContain('H2OAutoML(max_runtime_secs=300, seed=1)');
    });

    it('does not factor the target for a regression task', () => {
        const code = generateH2oScript({ ...params, task: 'regression' });
        expect(code).toContain('is_classification = False');
    });

    it('negates the metric for regression so higher is always better', () => {
        const code = generateH2oScript(params);
        expect(code).toContain('metric = raw_metric if is_classification else -raw_metric');
    });
});

describe('generateScriptForEngine', () => {
    it('dispatches to the right generator per engine', () => {
        expect(generateScriptForEngine('flaml', params)).toContain('flaml');
        expect(generateScriptForEngine('auto-sklearn', params)).toContain('autosklearn');
        expect(generateScriptForEngine('h2o', params)).toContain('h2o');
    });
});

describe('buildRunScriptJobSpec', () => {
    it('builds a job running the script with the detected python program', () => {
        const spec = buildRunScriptJobSpec('python3', '/root', '/root/.dlway/modules/automl/runs/r1/search.py');
        expect(spec.program).toBe('python3');
        expect(spec.args).toEqual(['/root/.dlway/modules/automl/runs/r1/search.py']);
        expect(spec.cwd).toBe('/root');
    });
});

describe('validateConfig', () => {
    it('passes for a valid config with a real target column', () => {
        expect(validateConfig({ target: 'churned', task: 'classification', budget: { kind: 'time', value: 60 } }, ['tenure', 'churned'])).toEqual([]);
    });

    it('flags an empty target', () => {
        expect(validateConfig({ target: '', task: 'classification', budget: { kind: 'time', value: 60 } }, ['a'])).toContain('Target column is required.');
    });

    it('flags a target not present in the dataset header', () => {
        const errors = validateConfig({ target: 'ghost', task: 'classification', budget: { kind: 'time', value: 60 } }, ['tenure', 'churned']);
        expect(errors.some((e) => e.includes('was not found'))).toBe(true);
    });

    it('skips the header check when headers are unknown (empty array)', () => {
        expect(validateConfig({ target: 'anything', task: 'classification', budget: { kind: 'time', value: 60 } }, [])).toEqual([]);
    });

    it('flags a non-positive budget value', () => {
        const errors = validateConfig({ target: 'churned', task: 'classification', budget: { kind: 'time', value: 0 } }, ['churned']);
        expect(errors.some((e) => e.includes('Budget value'))).toBe(true);
    });
});
