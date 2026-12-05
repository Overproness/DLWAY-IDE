// Training benchmark (docs/native-port/02 step 6, docs/mvs/07-proposal-alignment.md §2): the Model Builder's design
// trained with Train on each engine, several times, in a running DLWAY window: TF.js in the window (WebGPU or WebGL,
// whichever TF.js picks; the result names it), PyTorch on the GPU (CUDA) and PyTorch on the CPU. For each run: the wall-clock time from Train to the end, the time per epoch
// (between the first and the last epoch reports, so start-up is left out), the final validation accuracy and, for
// PyTorch, the runner's own duration (run.json). Prints the medians and the CUDA/WebGL ratio the proposal asks about
// (≤ 0.70).
//
// Open the project in DLWAY with the design in Model Builder and the dataset chosen there, then, from the repository
// root (Windows):
//
//   node scripts/bench/train-engines.mjs [--runs 5] [--engines webgl,cuda,cpu] [--out results.json]
//
// It uses the window's remote debugging port (DLWAY_CDP_PORT, default 9333), so start DLWAY as a test instance
// (scripts/real/run-packaged.ps1). It changes Settings → Hardware Acceleration for the CPU runs and puts it back.
//
// The workload of the proposal's comparison (docs/mvs/spikes.md, "Training on MNIST"): make a zip of MNIST pictures
// with scripts/bench/mnist-images.py, open it in the Data Hub (one image dataset, labelled by folder), load the
// "Simple CNN (MNIST)" template in Model Builder, replace its CrossEntropy layer with an Output layer whose target is
// `label` (PyTorch needs a named target), choose the dataset (the choice does not survive a reload) and set the epochs.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { attach, sleep } from '../real/cdp.mjs';

const option = (name, fallback) => {
    const i = process.argv.indexOf(`--${name}`);
    return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};
const runs = Number(option('runs', 5));
const engines = option('engines', 'webgl,cuda,cpu').split(',').map((e) => e.trim()).filter(Boolean);
const out = option('out', null);
for (const e of engines) if (!['webgl', 'cuda', 'cpu'].includes(e)) throw new Error(`Unknown engine ${e}: use webgl, cuda or cpu.`);

const h = await attach({ port: Number(process.env.DLWAY_CDP_PORT || 9333) });
const invoke = (command, args = {}) => h.eval(`window.__TAURI_INTERNALS__.invoke(${JSON.stringify(command)}, ${JSON.stringify(args)})`);
const frame = (expression) => h.eval(`(async () => { const w = document.querySelector('iframe[title="DLWAY Studio"]')?.contentWindow; if (!w) throw new Error('The Studio is not open.'); return await (${expression})(w); })()`);
const lastRun = () => frame(`(w) => w.__dlwayStudio.lastRun()`);

await h.eval(`window.executeCommand('dlway.studio.trainOnGpu')`); // opens Model Builder
await sleep(3000);
const design = await frame(`(w) => [...w.document.querySelectorAll('[data-studio-view="model"] button')].find(b => b.getAttribute('aria-label')?.startsWith('Dataset:'))?.getAttribute('aria-label') ?? null`);
const root = await h.eval(`window.useStore.getState().activeRoot`);
console.error(`Project ${root}; ${design ?? 'no dataset chosen'}; ${runs} run(s) of ${engines.join(', ')}`);

const previousAccel = await invoke('accel_get');
const setup = {
    webgl: { engine: 'browser', accel: previousAccel === 'cpu-only' ? 'auto' : previousAccel },
    cuda: { engine: 'pytorch', accel: previousAccel === 'cpu-only' ? 'auto' : previousAccel },
    cpu: { engine: 'pytorch', accel: 'cpu-only' },
};

async function trainOnce(engine) {
    const { engine: builderEngine, accel } = setup[engine];
    await invoke('accel_set', { choice: accel });
    await frame(`(w) => w.localStorage.setItem('dlway.builder.engine', ${JSON.stringify(builderEngine)})`);
    const before = (await lastRun()).runId;
    const clicked = await frame(`(w) => { const b = [...w.document.querySelectorAll('[data-studio-view="model"] button')].find(b => b.offsetParent && b.innerText.trim() === 'Train'); b?.click(); return !!b; }`);
    if (!clicked) throw new Error('No Train button in Model Builder.');
    const began = Date.now();
    let run = await lastRun();
    while (run.runId === before && Date.now() - began < 30000) {
        await sleep(200);
        // The Builder's data check can ask before training (a leak between the splits): the benchmark goes on, as
        // "Train anyway" does, and the run records that it was asked.
        await frame(`(w) => { const b = [...w.document.querySelectorAll('button')].find(b => b.offsetParent && b.innerText.trim() === 'Train anyway'); b?.click(); return !!b; }`);
        run = await lastRun();
    }
    if (run.runId === before) throw new Error('Train did not start a run.');
    while (run.running && Date.now() - began < 30 * 60000) {
        await sleep(500);
        run = await lastRun();
    }
    // When each epoch ended: as the window heard it for TF.js; from the runner's own event log for PyTorch, whose
    // events the window reads in batches.
    let times = run.epochs.map((e) => e.at).filter((t) => typeof t === 'number');
    const last = run.epochs.at(-1) ?? {};
    let runnerMs = null;
    let backend = run.runInfo?.backend ?? run.runner;
    const runId = run.runInfo?.runId;
    if (typeof runId === 'string' && root) {
        const folder = join(root, 'dlway', 'runs', runId);
        try {
            const record = JSON.parse(readFileSync(join(folder, 'run.json'), 'utf8'));
            runnerMs = record.durationMs ?? null;
            const hardware = record.hardware ?? {};
            backend = `PyTorch ${hardware.device ?? '?'}${hardware.name ? ` (${hardware.name})` : ''}`;
        } catch {
            /* the run wrote no run.json */
        }
        try {
            times = readFileSync(join(folder, 'events.jsonl'), 'utf8')
                .split('\n')
                .filter(Boolean)
                .map((line) => JSON.parse(line))
                .filter((e) => e.kind === 'epoch' && typeof e.t === 'number')
                .map((e) => e.t);
        } catch {
            /* no event log */
        }
    }
    const perEpochMs = times.length > 1 ? (times.at(-1) - times[0]) / (times.length - 1) : null;
    const result = {
        engine,
        backend,
        wallMs: run.finishedAt && run.startedAt ? run.finishedAt - run.startedAt : null,
        perEpochMs,
        runnerMs,
        epochs: run.epochs.length,
        valAccuracy: last.valAccuracy ?? null,
        valLoss: last.valLoss ?? null,
    };
    if (run.epochs.length === 0) result.error = run.tail.join(' | ').slice(0, 400);
    return result;
}

const median = (values) => {
    const v = values.filter((x) => typeof x === 'number').sort((a, b) => a - b);
    if (v.length === 0) return null;
    return v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2;
};

const all = [];
try {
    for (let i = 0; i < runs; i++) {
        for (const engine of engines) {
            const result = await trainOnce(engine);
            all.push(result);
            console.error(`${engine} #${i + 1}: ${JSON.stringify(result)}`);
            await sleep(1500);
        }
    }
} finally {
    await invoke('accel_set', { choice: previousAccel }).catch(() => {});
}

const summary = {};
for (const engine of engines) {
    const mine = all.filter((r) => r.engine === engine);
    summary[engine] = {
        runs: mine.length,
        backend: mine[0]?.backend ?? null,
        medianWallMs: median(mine.map((r) => r.wallMs)),
        medianPerEpochMs: median(mine.map((r) => r.perEpochMs)),
        medianRunnerMs: median(mine.map((r) => r.runnerMs)),
        medianValAccuracy: median(mine.map((r) => r.valAccuracy)),
    };
}
if (summary.cuda && summary.webgl) {
    const ratio = (a, b) => (typeof a === 'number' && typeof b === 'number' && b > 0 ? Math.round((a / b) * 1000) / 1000 : null);
    summary.cudaOverWebgl = { wall: ratio(summary.cuda.medianWallMs, summary.webgl.medianWallMs), perEpoch: ratio(summary.cuda.medianPerEpochMs, summary.webgl.medianPerEpochMs), target: 0.7 };
}
const report = { at: new Date().toISOString(), project: root, dataset: design, runs: all, summary };
console.log(JSON.stringify(summary, null, 1));
if (out) writeFileSync(out, JSON.stringify(report, null, 1));
h.close();
