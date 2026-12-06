#!/usr/bin/env node
// Golden outputs of the web's analytics functions (docs/native-port/05 step 3): each case in analytics-cases.mjs runs
// in the vendored code (the same resolver as the build, so overrides apply), and its inputs and output are written to
// src-tauri/tests/fixtures/analytics_golden.json. The Rust port (src-tauri/src/domain/analytics/) is held to them by
// its `golden` test: the same function on the same inputs gives the same output (numbers to 1e-9, relative).
//
// Numbers JSON cannot hold are written as {"$f": "NaN" | "Infinity" | "-Infinity"}; `undefined` fields are left out,
// as JSON.stringify leaves them out.
//
//   node scripts/parity/analytics-golden.mjs            run every case, write the fixture
//   node scripts/parity/analytics-golden.mjs --check    run every case, fail when the fixture differs (web code changed)
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { studioDefines, studioResolver } from '../vite-studio.mjs';
import { CASES } from './analytics-cases.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const VENDOR = join(ROOT, 'src', 'studio', 'vendor');
const OUT = join(ROOT, 'src-tauri', 'tests', 'fixtures', 'analytics_golden.json');

const encode = (value) =>
    JSON.parse(
        JSON.stringify(value, (_key, v) => {
            if (typeof v === 'number' && !Number.isFinite(v)) return { $f: Number.isNaN(v) ? 'NaN' : v > 0 ? 'Infinity' : '-Infinity' };
            return v;
        }),
    );

// Functions a case passes as {"$fn": name} (an objective, a model, a statistic). The Rust test has the same ones
// (`callbacks` in src-tauri/src/domain/analytics/stats/mod.rs): keep the two lists alike.
const median = (xs) => {
    const s = [...xs].sort((a, b) => a - b);
    return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};
const CALLBACKS = {
    rosenbrock: (x) => (1 - x[0]) ** 2 + 100 * (x[1] - x[0] ** 2) ** 2,
    sphereShifted: (x) => x.reduce((s, v, i) => s + (v - (i + 1)) ** 2, 0),
    absSum: (x) => x.reduce((s, v) => s + Math.abs(v - 0.5), 0),
    sumAtMostTwo: (x) => x[0] + x[1] - 2,
    mean: (xs) => xs.reduce((s, v) => s + v, 0) / xs.length,
    stdev: (xs) => {
        const m = xs.reduce((s, v) => s + v, 0) / xs.length;
        return Math.sqrt(xs.reduce((s, v) => s + (v - m) ** 2, 0) / (xs.length - 1));
    },
    median,
    normalCdf: (x) => 0.5 * (1 + Math.sign(x) * Math.sqrt(1 - Math.exp((-2 * x * x) / Math.PI))),
    cubic: (x) => x ** 3 - 2 * x - 5,
    square: (x) => x * x,
    step: (x) => (x < 0 ? 0 : 1),
    product: (r, c) => r * c + r,
    profit: (i) => i.units * (i.price - i.cost) - i.fixed,
    profitBreakdown: (i) => ({ revenue: i.units * i.price, profit: i.units * (i.price - i.cost) - i.fixed }),
    naive: (history, steps) => Array.from({ length: steps }, () => history[history.length - 1]),
    drift: (history, steps) => {
        const slope = (history[history.length - 1] - history[0]) / Math.max(1, history.length - 1);
        return Array.from({ length: steps }, (_, h) => history[history.length - 1] + slope * (h + 1));
    },
    importanceByIndex: (set) => set.map((j) => ((j * 7) % 5) + j / 10),
};
const resolve = (value) => {
    if (Array.isArray(value)) return value.map(resolve);
    if (value && typeof value === 'object') {
        if (typeof value.$fn === 'string') {
            if (!CALLBACKS[value.$fn]) throw new Error(`No callback named ${value.$fn}`);
            return CALLBACKS[value.$fn];
        }
        return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, resolve(v)]));
    }
    return value;
};

const server = await createServer({
    root: ROOT,
    configFile: false,
    logLevel: 'error',
    plugins: [studioResolver()],
    define: studioDefines(),
    server: { middlewareMode: true, hmr: false, watch: null },
    appType: 'custom',
    optimizeDeps: { noDiscovery: true, include: [] },
});

try {
    const modules = new Map();
    const out = [];
    const problems = [];
    for (const [module, fn, ...args] of CASES) {
        if (!modules.has(module)) modules.set(module, await server.ssrLoadModule(join(VENDOR, 'lib', `${module}.ts`)));
        // A function of a function's result (a fit's `forecast`), which JSON cannot carry.
        const lib = modules.get(module);
        const DERIVED = {
            '$etsForecast': (y, options, steps, confidence) => lib.fitEts(y, options).forecast(steps, confidence),
            '$arimaForecast': (y, order, options, horizon, confidence) => lib.fitArima(y, order, options).forecast(horizon, confidence),
            '$ldaTopWords': (documents, options, count) => lib.topWords(lib.fitLda(documents, options), count),
            '$ldaInfer': (documents, options, words, inferOptions) => lib.inferTopics(lib.fitLda(documents, options), words, inferOptions),
            // A picture's pixels travel as a list (JSON cannot hold a Uint8ClampedArray).
            '$applyStep': (picture, step) => {
                const r = lib.applyStep({ ...picture, data: Uint8ClampedArray.from(picture.data) }, step);
                return { width: r.width, height: r.height, channels: r.channels, data: Array.from(r.data) };
            },
        };
        const f = DERIVED[fn] ?? lib[fn];
        if (typeof f !== 'function') {
            problems.push(`${module}.${fn}: not a function of the vendored module`);
            continue;
        }
        let output;
        let error = null;
        try {
            // Inputs are copied: a function that sorts in place must not change the next case's data.
            output = f(...resolve(structuredClone(args)));
        } catch (e) {
            error = String(e?.message ?? e);
        }
        out.push(error === null ? { module, fn, args: encode(args), output: encode(output === undefined ? null : output) } : { module, fn, args: encode(args), error });
    }
    const text = `${JSON.stringify({ cases: out }, null, 1)}\n`;
    if (process.argv.includes('--check')) {
        const before = readFileSync(OUT, 'utf8');
        if (before !== text) {
            console.error('analytics-golden: the web functions now give other outputs than the fixture. Run without --check, then the Rust golden test.');
            process.exit(1);
        }
        console.log(`analytics-golden: ${out.length} cases match the fixture`);
    } else {
        mkdirSync(dirname(OUT), { recursive: true });
        writeFileSync(OUT, text);
        const functions = new Set(out.map((c) => `${c.module}.${c.fn}`));
        console.log(`analytics-golden: ${out.length} cases of ${functions.size} functions written to ${OUT.slice(ROOT.length)}`);
    }
    for (const p of problems) console.log(`  ${p}`);
    if (problems.length) process.exitCode = 1;
} finally {
    await server.close();
}
