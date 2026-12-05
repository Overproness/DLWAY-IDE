// Classical algorithms: the website's generated training script against the native port (docs/native-port/02
// section C). Needs a test instance (scripts/real/README.md). For each dataset and setting, the page writes the script
// with the vendored classicalCodeGenerator.ts and runs it as the Model Builder's worker would; Rust trains on the same
// records (`classical_train_records`); the two `dlway.reportMetrics` payloads are compared value by value.
//
//   node scripts/parity/classical.mjs [algorithm…]
import { start } from '../real/lib.mjs';

const only = process.argv.slice(2);
const h = await start(process.env.DLWAY_SHOTS);
const result = await h.eval(`(async () => {
    const gen = await import('/studio/vendor/components/studio/builder/classicalCodeGenerator.ts');
    const invoke = window.__TAURI_INTERNALS__.invoke;
    const csv = await (await fetch('/samples/iris.csv')).text();
    const lines = csv.trim().split(/\\r?\\n/);
    const irisHeaders = lines[0].split(',');
    const iris = lines.slice(1).map((l) => Object.fromEntries(l.split(',').map((v, j) => [irisHeaders[j], j < 4 ? Number(v) : v])));
    // A mixed table: a text column, blanks, a numeric target for regression, numeric-looking class labels.
    let s = 7;
    const rand = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648);
    const colours = ['red', 'green', 'blue'];
    const mixed = Array.from({ length: 160 }, (_, i) => {
        const a = Math.round(rand() * 1000) / 10, b = Math.round(rand() * 50) / 10;
        const colour = colours[i % 3];
        return { a: i % 17 === 0 ? '' : a, b, colour, size: i % 11 === 0 ? null : (i % 4) + 1, price: Math.round((a * 2 + b * 3 + (colour === 'red' ? 5 : 0)) * 100) / 100, label: String((a > 50 ? 1 : 0) + (b > 2.5 ? 1 : 0)) };
    });
    const mixedHeaders = ['a', 'b', 'colour', 'size', 'price', 'label'];
    const withSplit = iris.map((r, i) => ({ ...r, split: i % 5 === 0 ? 'test' : i % 7 === 0 ? 'val' : 'train' }));
    const cases = [
        ['iris', irisHeaders, iris, 'linear_regression', { method: 'normal_equation' }, 'petal_width'],
        ['iris', irisHeaders, iris, 'linear_regression', { method: 'gradient_descent', learningRate: 0.01, iterations: 200 }, 'petal_width'],
        ['mixed', mixedHeaders, mixed, 'linear_regression', {}, 'price'],
        ['iris', irisHeaders, iris, 'logistic_regression', { iterations: 300 }, undefined],
        ['iris-binary', irisHeaders, iris.filter((r) => r.species !== 'virginica'), 'logistic_regression', { regularization: 'l2', regStrength: 0.5, iterations: 200 }, undefined],
        ['iris-split', [...irisHeaders, 'split'], withSplit, 'logistic_regression', { regularization: 'elasticnet', regStrength: 0.2, iterations: 100 }, 'species'],
        ['iris', irisHeaders, iris, 'decision_tree', { algorithm: 'id3' }, undefined],
        ['iris', irisHeaders, iris, 'decision_tree', { algorithm: 'c45', criterion: 'gini' }, undefined],
        ['iris', irisHeaders, iris, 'decision_tree', { algorithm: 'c45', pruning: 'off', maxDepth: 3 }, undefined],
        ['mixed', mixedHeaders, mixed, 'decision_tree', { algorithm: 'c45' }, 'label'],
        ['mixed', mixedHeaders, mixed, 'decision_tree', { algorithm: 'id3', criterion: 'gini' }, 'colour'],
        ['iris', irisHeaders, iris, 'random_forest', { numTrees: 15 }, undefined],
        ['mixed', mixedHeaders, mixed, 'random_forest', { numTrees: 10, maxFeatures: 'all', criterion: 'gini' }, 'label'],
        ['mixed', mixedHeaders, mixed, 'random_forest', { numTrees: 10, taskType: 'regression', maxFeatures: 'log2' }, 'price'],
        ['iris', irisHeaders, iris, 'knn', { k: 5 }, undefined],
        ['mixed', mixedHeaders, mixed, 'knn', { k: 7, metric: 'manhattan', weighting: 'distance' }, 'label'],
        ['mixed', mixedHeaders, mixed, 'knn', { k: 3, metric: 'cosine' }, 'colour'],
        ['iris', irisHeaders, iris, 'knn', { k: 4, metric: 'minkowski', p: 3 }, undefined],
        ['iris', irisHeaders, iris, 'kmeans', { k: 3 }, undefined],
        ['iris', irisHeaders, iris, 'kmeans', { k: 4, initMethod: 'random', numInit: 3 }, undefined],
        ['iris', irisHeaders, iris, 'naive_bayes', {}, undefined],
        ['mixed', mixedHeaders, mixed, 'naive_bayes', { variant: 'bernoulli' }, 'label'],
        ['mixed', mixedHeaders, mixed, 'naive_bayes', { variant: 'multinomial', alpha: 0.5 }, 'colour'],
        ['iris-binary', irisHeaders, iris.filter((r) => r.species !== 'setosa'), 'adaboost', { numEstimators: 20 }, undefined],
        ['mixed', mixedHeaders, mixed, 'adaboost', { numEstimators: 15 }, 'colour'],
        ['iris', irisHeaders, iris, 'gradient_boosting', { numTrees: 20 }, undefined],
        ['iris-binary', irisHeaders, iris.filter((r) => r.species !== 'setosa'), 'gradient_boosting', { numTrees: 15, maxDepth: 2, subsample: 0.7 }, undefined],
        ['mixed', mixedHeaders, mixed, 'gradient_boosting', { numTrees: 25, taskType: 'regression', earlyStopping: 5, minSamplesLeaf: 3 }, 'price'],
        ['mixed', mixedHeaders, mixed, 'gradient_boosting', { numTrees: 12, l2: 0 }, 'colour'],
        ['iris-split', [...irisHeaders, 'split'], withSplit, 'gradient_boosting', { numTrees: 30, earlyStopping: 3 }, 'species'],
        ['iris-binary', irisHeaders, iris.filter((r) => r.species !== 'setosa'), 'svm', { iterations: 300 }, undefined],
        ['iris', irisHeaders, iris, 'svm', { iterations: 200 }, undefined],
        ['iris', irisHeaders, iris, 'svm', { kernel: 'rbf', iterations: 30, gamma: 0.5 }, undefined],
        ['iris-binary', irisHeaders, iris.filter((r) => r.species !== 'setosa'), 'svm', { kernel: 'poly', iterations: 20, degree: 2 }, undefined],
        ['iris', irisHeaders, iris, 'density_estimation', {}, undefined],
        ['iris', irisHeaders, iris, 'density_estimation', { method: 'parzen', bandwidth: 0.5, epsilonPercentile: 10 }, undefined],
    ].filter((c) => ${JSON.stringify(only)}.length === 0 || ${JSON.stringify(only)}.includes(c[3]));

    const close = (a, b) => a === b || (Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b)));
    const diff = (a, b, path, out) => {
        if (out.length > 5) return;
        if (a === undefined) a = null;
        if (b === undefined) b = null;
        if (typeof a === 'number' || typeof b === 'number') {
            if (!(typeof a === 'number' && typeof b === 'number' && close(a, b))) out.push(path + ': ' + JSON.stringify(a)?.slice(0, 60) + ' vs ' + JSON.stringify(b)?.slice(0, 60));
            return;
        }
        if (Array.isArray(a) || Array.isArray(b)) {
            if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) { out.push(path + ': length ' + a?.length + ' vs ' + b?.length); return; }
            a.forEach((x, i) => diff(x, b[i], path + '[' + i + ']', out));
            return;
        }
        if (a && b && typeof a === 'object' && typeof b === 'object') {
            const keys = new Set([...Object.keys(a).filter((k) => a[k] !== undefined), ...Object.keys(b).filter((k) => b[k] !== undefined)]);
            for (const k of keys) diff(a[k], b[k], path + '.' + k, out);
            return;
        }
        if (a !== b) out.push(path + ': ' + JSON.stringify(a)?.slice(0, 60) + ' vs ' + JSON.stringify(b)?.slice(0, 60));
    };

    const rows = [];
    for (const [name, headers, records, algorithm, config, target] of cases) {
        const nodes = [{ id: 'n1', type: algorithm, x: 0, y: 0, config }];
        if (target) nodes.push({ id: 'out', type: 'output', x: 0, y: 0, config: { targetColumn: target } });
        const dataset = { name, headers, rows: records.map((r) => headers.map((h) => r[h])), records };
        const code = gen.generateClassicalCode(nodes, dataset, { seed: 42 });
        let web = null, webError = null;
        const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
        try {
            const quiet = { log() {}, error() {}, warn() {}, info() {} };
            await new AsyncFunction('console', 'dlway', 'hubData', 'dataHeaders', code)(quiet, { reportMetrics: (m) => (web = JSON.parse(JSON.stringify(m))) }, records, headers);
        } catch (e) { webError = String(e); }
        let native = null, nativeError = null;
        const at = performance.now();
        try { native = await invoke('classical_train_records', { headers, rows: records, config: { algorithm, params: config, targetColumn: target ?? null, seed: 42 } }); } catch (e) { nativeError = String(e); }
        const ms = Math.round(performance.now() - at);
        const out = [];
        if (web && native) diff(web, native, '', out);
        rows.push({ case: name + ' ' + algorithm + ' ' + JSON.stringify(config), same: !!web && !!native && out.length === 0, ms, webError, nativeError, differences: out });
    }
    return rows;
})()`);
for (const row of Array.isArray(result) ? result : [result]) {
    console.log(`${row.same ? 'SAME' : 'DIFF'}  ${row.case}  (${row.ms} ms)`);
    if (row.webError) console.log(`   web: ${row.webError}`);
    if (row.nativeError) console.log(`   native: ${row.nativeError}`);
    for (const d of row.differences ?? []) console.log(`   ${d}`);
}
if (Array.isArray(result)) console.log(`\n${result.filter((r) => r.same).length} of ${result.length} the same`);
h.close();
